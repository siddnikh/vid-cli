import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ffmpeg, type Probe } from "../ffmpeg";
import { even } from "../utils";
import type { Look, Path, Plan, Size } from "./camera";
import { filterPath, HDR_INPUT, HDR_TO_SDR } from "./media";

type Branch = "cam" | "blur" | "split";
const BRANCH: Record<Look, Branch> = { track: "cam", group: "cam", center: "cam", blur: "blur", split: "split" };

function commands(fps: number, targets: [string, Path][]) {
  const lines: string[] = [];
  const frames = targets[0]?.[1].x.length ?? 0;
  for (let n = 1; n < frames; n++) {
    const parts: string[] = [];
    for (const [name, path] of targets) {
      if (path.x[n] !== path.x[n - 1]) parts.push(`${name} x ${path.x[n]}`);
      if (path.y[n] !== path.y[n - 1]) parts.push(`${name} y ${path.y[n]}`);
    }
    if (parts.length) lines.push(`${((n - 0.5) / fps).toFixed(4)} ${parts.join(", ")};`);
  }
  return lines;
}

export async function renderReframe(opts: {
  input: string;
  info: Probe;
  from: number;
  duration: number;
  fps: number;
  out: Size;
  crop: Size;
  plan: Plan;
  output: string;
}) {
  const { plan, fps, out, crop } = opts;
  const video = opts.info.video!;
  const frameLooks: Branch[] = new Array(plan.frames).fill("cam");
  for (const s of plan.shots) {
    const a = Math.round(s.start * fps);
    const b = Math.min(plan.frames, Math.round(s.end * fps));
    for (let n = a; n < b; n++) frameLooks[n] = BRANCH[s.look];
  }
  const counts = new Map<Branch, number>();
  for (const b of frameLooks) counts.set(b, (counts.get(b) ?? 0) + 1);
  const branches = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([b]) => b);

  const targets: [string, Path][] = [];
  if (counts.has("cam")) targets.push(["crop@cam", plan.cam]);
  if (counts.has("split") && plan.panel) targets.push(["crop@top", plan.top!], ["crop@bot", plan.bottom!]);

  const work = mkdtempSync(join(tmpdir(), "vid-reframe-"));
  try {
    const lines = commands(fps, targets);
    const cmdFile = join(work, "camera.cmd");
    await Bun.write(cmdFile, lines.join("\n") + "\n");

    const head = [video.hdr ? HDR_TO_SDR : "", "setpts=PTS-STARTPTS", `fps=${fps}`, "format=yuv420p", lines.length ? `sendcmd=f=${filterPath(cmdFile)}` : ""]
      .filter(Boolean)
      .join(",");
    const graph: string[] = [];
    graph.push(branches.length > 1 ? `[0:v]${head},split=${branches.length}${branches.map((b) => `[in_${b}]`).join("")}` : `[0:v]${head}[in_${branches[0]}]`);

    const fit = `scale=${out.w}:${out.h}:flags=lanczos,setsar=1`;
    for (const b of branches) {
      if (b === "cam") {
        graph.push(`[in_cam]crop@cam=w=${crop.w}:h=${crop.h}:x=${plan.cam.x[0]}:y=${plan.cam.y[0]}:exact=1,${fit}[cam]`);
      } else if (b === "blur") {
        const bw = even(out.w / 6);
        const bh = even(out.h / 6);
        graph.push(
          `[in_blur]split[blur_bg][blur_fg]`,
          `[blur_bg]scale=${bw}:${bh}:force_original_aspect_ratio=increase,crop=${bw}:${bh},boxblur=8:2,eq=brightness=-0.12:saturation=0.85,scale=${out.w}:${out.h},setsar=1[blur_back]`,
          `[blur_fg]scale=${out.w}:${out.h}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,setsar=1[blur_front]`,
          `[blur_back][blur_front]overlay=(W-w)/2:(H-h)/2[blur]`,
        );
      } else {
        const p = plan.panel!;
        const half = even(out.h / 2);
        const at = (path: Path) => `x=${path.x[0]}:y=${path.y[0]}`;
        graph.push(
          `[in_split]split[split_a][split_b]`,
          `[split_a]crop@top=w=${p.w}:h=${p.h}:${at(plan.top!)}:exact=1,scale=${out.w}:${half}:flags=lanczos,setsar=1[split_top]`,
          `[split_b]crop@bot=w=${p.w}:h=${p.h}:${at(plan.bottom!)}:exact=1,scale=${out.w}:${out.h - half}:flags=lanczos,setsar=1[split_bot]`,
          `[split_top][split_bot]vstack[split]`,
        );
      }
    }

    let last: string = branches[0]!;
    branches.slice(1).forEach((b, i) => {
      const spans: string[] = [];
      let start = -1;
      for (let n = 0; n <= plan.frames; n++) {
        const inside = n < plan.frames && frameLooks[n] === b;
        if (inside && start < 0) start = n;
        if (!inside && start >= 0) {
          spans.push(`between(t,${((start - 0.5) / fps).toFixed(4)},${((n - 0.5) / fps).toFixed(4)})`);
          start = -1;
        }
      }
      const label = `mix${i}`;
      graph.push(`[${last}][${b}]overlay=0:0:enable='${spans.join("+")}'[${label}]`);
      last = label;
    });
    graph.push(`[${last}]format=yuv420p[vout]`);

    const partial = opts.output.replace(/\.mov$/, ".partial.mov");
    const started = performance.now();
    await ffmpeg([
      ...(video.hdr ? HDR_INPUT : []),
      "-ss", String(opts.from), "-t", String(opts.duration), "-i", opts.input,
      "-filter_complex", graph.join(";"),
      "-map", "[vout]", "-map", "0:a:0?",
      "-fps_mode", "cfr", "-frames:v", String(plan.frames),
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "12", "-g", String(Math.round(fps / 2)), "-bf", "0",
      "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
      "-c:a", "pcm_s16le", "-ar", "48000", "-t", String(opts.duration),
      "-f", "mov", partial,
    ]);
    renameSync(partial, opts.output);
    return { seconds: (performance.now() - started) / 1000, commands: lines.length, branches };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
