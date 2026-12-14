import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const B = process.env.BENCH_DIR ?? `${process.env.TMPDIR ?? "/tmp"}/vid-bench`;

function sh(cmd: string[]) {
  const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
  return r.stdout;
}

function frame(video: string, t: number, w = 108, h = 192) {
  const buf = sh(["ffmpeg", "-loglevel", "error", "-ss", String(t), "-i", video, "-frames:v", "1", "-vf", `scale=${w}:${h}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  return { buf, w, h };
}

function count(f: { buf: Buffer; w: number; h: number }, region: [number, number, number, number], test: (r: number, g: number, b: number) => boolean) {
  const [x0, y0, x1, y1] = region.map((v, i) => Math.round(v * (i % 2 === 0 ? f.w : f.h))) as [number, number, number, number];
  let n = 0, total = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const i = (y * f.w + x) * 3;
    total++;
    if (test(f.buf[i]!, f.buf[i + 1]!, f.buf[i + 2]!)) n++;
  }
  return total ? n / total : 0;
}

const green = (r: number, g: number, b: number) => g > 90 && g > r * 1.4 && g > b * 1.4;
const orange = (r: number, g: number, b: number) => r > 200 && g > 50 && g < 140 && b < 80;
const white = (r: number, g: number, b: number) => r > 225 && g > 225 && b > 225;
const navy = (r: number, g: number, b: number) => b > 90 && b > r * 1.6 && b > g * 1.3;

function captionBlockPct(video: string) {
  const W = 1080, H = 1920;
  const heights: number[] = [];
  for (const t of [1.5, 4.5, 8, 11]) {
    const b = sh(["ffmpeg", "-loglevel", "error", "-ss", String(t), "-i", video, "-frames:v", "1", "-vf", `scale=${W}:${H}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    let top = -1, bot = -1;
    for (let y = Math.round(H * 0.5); y < Math.round(H * 0.97); y++) {
      let n = 0;
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 3;
        if (white(b[i]!, b[i + 1]!, b[i + 2]!) || (b[i]! > 220 && b[i + 1]! > 180 && b[i + 2]! < 60)) n++;
      }
      if (n > 3) { if (top < 0) top = y; bot = y; }
    }
    if (top >= 0) heights.push(bot - top);
  }
  return heights.length ? Math.round((Math.max(...heights) / H) * 1000) / 10 : 0;
}

const rows = [];
for (const dir of readdirSync(join(B, "runs")).sort()) {
  const W = join(B, "runs", dir);
  const out = join(W, "out.mp4");
  const res = existsSync(join(W, "result.json")) ? JSON.parse((await Bun.file(join(W, "result.json")).text()) || "{}") : {};
  const timeTxt = existsSync(join(W, "time.txt")) ? await Bun.file(join(W, "time.txt")).text() : "";
  const rss = Number(timeTxt.match(/(\d+)\s+maximum resident set size/)?.[1] ?? 0);
  const u = res.usage ?? {};
  const row: Record<string, unknown> = {
    run: dir,
    wallS: Number((await Bun.file(join(W, "wall.txt")).text().catch(() => "0")).trim()),
    turns: res.num_turns,
    costUsd: res.total_cost_usd && Number(res.total_cost_usd.toFixed(2)),
    inputTok: u.input_tokens,
    cacheReadTok: u.cache_read_input_tokens,
    cacheWriteTok: u.cache_creation_input_tokens,
    outputTok: u.output_tokens,
    claudeMaxRssMB: rss ? Math.round(rss / 1024 / 1024) : undefined,
    error: res.is_error ? res.subtype ?? "error" : undefined,
  };
  if (existsSync(out)) {
    const p = JSON.parse(sh(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", out]).toString());
    const v = p.streams.find((s: any) => s.codec_type === "video");
    const dur = Number(p.format.duration);
    row.dims = `${v.width}x${v.height}`;
    row.durationS = Number(dur.toFixed(2));
    row.audio = p.streams.some((s: any) => s.codec_type === "audio");
    const times = [0.5, 1.5, 3, 4.5, dur * 0.55, dur * 0.7, dur * 0.85, dur - 0.5].map((t) => Number(t.toFixed(2)));
    const frames = times.map((t) => frame(out, t));
    row.greenPct = Number((100 * Math.max(...frames.map((f) => count(f, [0, 0, 1, 1], green)))).toFixed(2));
    row.subjectVisible = frames.filter((f) => count(f, [0.2, 0.5, 0.8, 1], navy) > 0.05).length + `/${frames.length}`;
    const logoAt3 = count(frame(out, 3.5), [0, 0, 0.4, 0.25], orange);
    const logoLate = dur > 7.5 ? count(frame(out, Math.min(dur - 0.5, 7.5)), [0, 0, 0.4, 0.25], orange) : 0;
    row.logoAt3_5 = logoAt3 > 0.01;
    row.logoGoneAt7_5 = logoLate < 0.002;
    row.captionBlockPct = captionBlockPct(out);
    const checks = [
      row.dims === "1080x1920",
      row.audio === true,
      row.greenPct === 0,
      row.subjectVisible === `${frames.length}/${frames.length}`,
      row.logoAt3_5 === true,
      row.logoGoneAt7_5 === true,
      dur >= 13 && dur <= 16,
      (row.captionBlockPct as number) > 0,
    ];
    row.checksPassed = checks.filter(Boolean).length;
    row.checksTotal = checks.length;
    const sheet = join(B, `sheet-${dir}.png`);
    sh([
      "ffmpeg", "-loglevel", "error", "-y",
      ...times.flatMap((t) => ["-ss", String(t), "-i", out]),
      "-filter_complex", times.map((_, i) => `[${i}:v]scale=180:320,setsar=1[f${i}]`).join(";") + ";" + times.map((_, i) => `[f${i}]`).join("") + `hstack=inputs=${times.length}`,
      "-frames:v", "1", sheet,
    ]);
    row.sheet = sheet;
  } else row.output = "MISSING";
  rows.push(row);
}
console.log(JSON.stringify(rows, null, 2));
