import { existsSync } from "node:fs";
import { join } from "node:path";
import { probe } from "../ffmpeg";
import { ensureDir, VidError } from "../utils";
import { planCamera, shotsFromCuts, smoothParams, type Look, type Plan, type Size } from "./camera";
import { analyze, DETECTOR, type Analysis } from "./detect";
import { round, targetFps } from "./media";
import { renderReframe } from "./render";

export const TARGETS = { vertical: { w: 1080, h: 1920 }, square: { w: 1080, h: 1080 }, horizontal: { w: 1920, h: 1080 } } as const;
export type Target = keyof typeof TARGETS;
export const MODES = ["track", "center", "blur", "split"] as const;
export type Mode = (typeof MODES)[number];

export function cropSize(src: Size, out: Size): Size {
  const aspect = out.w / out.h;
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  return src.w / src.h > aspect ? { w: Math.min(src.w, even(src.h * aspect)), h: even(src.h) } : { w: even(src.w), h: Math.min(src.h, even(src.w / aspect)) };
}

function staticPlan(frames: number, duration: number, src: Size, crop: Size, look: Look): Plan {
  const x = Math.round((src.w - crop.w) / 2);
  const y = Math.round((src.h - crop.h) / 2);
  return {
    frames,
    cam: { x: new Array(frames).fill(x), y: new Array(frames).fill(y) },
    shots: [{ start: 0, end: duration, look, coverage: 0, maxFaces: 0, switches: 0 }],
  };
}

export async function reframe(
  projectDir: string,
  input: string,
  opts: { name: string; target: Target; mode: Mode; from: number; to?: number; smooth: number; fallback: "center" | "blur"; sceneThreshold: number; force: boolean },
) {
  const started = performance.now();
  const info = await probe(input);
  if (!info.video) throw new VidError(`${input} has no video stream`);
  const src = { w: info.video.displayWidth, h: info.video.displayHeight };
  const out = TARGETS[opts.target];
  const end = Math.min(opts.to ?? info.duration, info.duration);
  const duration = end - opts.from;
  if (opts.from < 0 || duration <= 0.1) throw new VidError(`nothing to reframe between ${opts.from}s and ${end}s`, `the file is ${info.duration.toFixed(2)}s long; check --from and --to-time`);
  if (opts.mode === "split" && opts.target !== "vertical") throw new VidError("--mode split stacks two people top and bottom, so it needs --to vertical", "use --mode track for square or horizontal output");

  const mediaDir = ensureDir(join(projectDir, "media"));
  const output = join(mediaDir, `${opts.name}.mov`);
  const sidecar = join(mediaDir, `${opts.name}.reframe.json`);
  if (existsSync(output) && !opts.force) throw new VidError(`media/${opts.name}.mov already exists`, "pass --name to save under another name, or --force to replace it");

  const fps = targetFps(info.video.fps);
  const frames = Math.round(duration * fps);
  const crop = cropSize(src, out);
  const params = smoothParams(opts.smooth);
  const warnings: string[] = [];

  let analysis: Analysis | undefined;
  let plan: Plan;
  if (opts.mode === "center" || opts.mode === "blur") {
    plan = staticPlan(frames, duration, src, crop, opts.mode);
  } else {
    analysis = await analyze({ input, info, from: opts.from, duration, sampleRate: 5, sceneThreshold: opts.sceneThreshold });
    const shots = shotsFromCuts(analysis.cuts, duration);
    plan = planCamera({
      samples: analysis.samples,
      shots,
      fps,
      duration,
      sampleRate: analysis.sampleRate,
      src,
      crop,
      panelAspect: out.w / (out.h / 2),
      mode: opts.mode,
      fallback: opts.fallback,
      params,
    });
    if (opts.mode === "split" && !plan.shots.some((s) => s.look === "split"))
      warnings.push("no shot had two people visible most of the time, so split fell back to track");
  }

  const rendered = await renderReframe({ input, info, from: opts.from, duration, fps, out, crop, plan, output });
  const after = await probe(output);

  const looks: Partial<Record<Look, number>> = {};
  for (const s of plan.shots) looks[s.look] = (looks[s.look] ?? 0) + 1;
  const withFace = analysis ? analysis.samples.filter((s) => s.faces.length).length : 0;
  const coverage = analysis && analysis.samples.length ? round(withFace / analysis.samples.length) : undefined;
  if (analysis && coverage !== undefined && coverage < 0.5) warnings.push(`faces were found in only ${Math.round(coverage * 100)}% of sampled frames; check the output, or use --mode blur`);
  const fallbackShots = plan.shots.filter((s) => s.look === opts.fallback && opts.mode !== opts.fallback).length;
  if (fallbackShots) warnings.push(`${fallbackShots} shot(s) had no face and used ${opts.fallback}`);

  const shots = plan.shots.map((s) => ({ ...s, start: round(s.start), end: round(s.end) }));
  await Bun.write(
    sidecar,
    JSON.stringify({
      version: 1,
      source: { path: input, width: src.w, height: src.h, fps: round(info.video.fps), hdr: info.video.hdr },
      section: { from: opts.from, to: round(end) },
      target: opts.target,
      mode: opts.mode,
      smooth: opts.smooth,
      fallback: opts.fallback,
      output: { width: out.w, height: out.h, fps, frames },
      crop,
      panel: plan.panel,
      detector: analysis ? { name: DETECTOR, sampleRate: analysis.sampleRate, frames: analysis.frames, coverage } : undefined,
      cuts: analysis?.cuts.map((c) => round(c)),
      shots,
      camera: { note: "per output frame, top-left of the crop in source pixels", x: plan.cam.x, y: plan.cam.y },
      split: plan.panel ? { top: plan.top, bottom: plan.bottom } : undefined,
      detections: analysis?.samples.map((s) => ({ t: round(s.t), faces: s.faces.map((f) => [f.x, f.y, f.w, f.h, f.score]) })),
    }),
  );

  const outDuration = round(after.duration);
  return {
    output,
    sidecar,
    resolution: `${after.video?.width}x${after.video?.height}`,
    fps,
    duration: outDuration,
    hasAudio: Boolean(after.audio),
    sourceHasAudio: Boolean(info.audio),
    crop: `${crop.w}x${crop.h}`,
    panel: plan.panel && `${plan.panel.w}x${plan.panel.h}`,
    shots: shots.length,
    looks,
    shotList: shots.length <= 12 ? shots.map((s) => ({ start: s.start, end: s.end, look: s.look, coverage: s.coverage, eyeLine: s.eyeLine })) : undefined,
    detection: analysis && {
      detector: DETECTOR,
      sampledFrames: analysis.frames,
      sampleRate: analysis.sampleRate,
      coverage,
      detectFps: analysis.inferSeconds > 0 ? round(analysis.frames / analysis.inferSeconds, 1) : undefined,
      seconds: round(analysis.seconds, 2),
    },
    timings: { analyzeSeconds: analysis ? round(analysis.seconds, 1) : 0, renderSeconds: round(rendered.seconds, 1), totalSeconds: round((performance.now() - started) / 1000, 1) },
    warnings: warnings.length ? warnings : undefined,
  };
}
