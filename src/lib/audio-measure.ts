import { run, VidError } from "./utils";

export const MEASURE_RATE = 16000;
const WIN = 0.01;
const TAIL = { from: 0.05, lateFrom: 0.12, to: 0.3 };
const MIN_GAP = 0.35;

export async function decodeMono(path: string, rate = MEASURE_RATE) {
  const res = await run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-i", path, "-map", "0:a:0", "-ac", "1", "-ar", String(rate), "-f", "f32le", "-"]);
  if (res.code !== 0) throw new VidError(`could not decode audio from ${path}: ${res.stderr.trim()}`);
  return new Float32Array(res.stdout.buffer.slice(res.stdout.byteOffset, res.stdout.byteOffset + Math.floor(res.stdout.byteLength / 4) * 4));
}

export function envelopeDb(samples: Float32Array, rate: number, win = WIN) {
  const size = Math.max(1, Math.round(rate * win));
  const out: number[] = [];
  for (let i = 0; i + size <= samples.length; i += size) {
    let sum = 0;
    for (let j = i; j < i + size; j++) sum += samples[j]! * samples[j]!;
    out.push(10 * Math.log10(sum / size + 1e-12));
  }
  return out;
}

const percentile = (vals: number[], p: number) => {
  const s = [...vals].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
};

const powerMeanDb = (env: number[], a: number, b: number) => {
  const slice = env.slice(Math.max(0, a), Math.max(0, b));
  if (!slice.length) return NaN;
  return 10 * Math.log10(slice.reduce((s, v) => s + 10 ** (v / 10), 0) / slice.length);
};

export function findWordEnds(env: number[], wordEnds?: { end: number; next: number }[]) {
  const live = env.filter((v) => v > -100);
  const floor = live.length ? percentile(live, 0.1) : -100;
  const speech = live.length ? percentile(live, 0.95) : -100;
  const quiet = floor + 0.3 * (speech - floor);
  const look = Math.round(0.4 / WIN);
  const refine = (from: number, to: number) => {
    let peak = -Infinity;
    for (let i = Math.max(0, from); i < Math.min(env.length, to); i++) peak = Math.max(peak, env[i]!);
    if (peak < speech - 25) return undefined;
    for (let i = Math.min(env.length, to) - 1; i >= Math.max(0, from); i--) if (env[i]! >= peak - 6) return i + 1;
    return undefined;
  };
  const ends: number[] = [];
  if (wordEnds?.length) {
    for (const w of wordEnds) {
      if (w.next - w.end < MIN_GAP) continue;
      const e = Math.round(w.end / WIN);
      const i = refine(e - look, e + Math.round(0.1 / WIN));
      if (i !== undefined && (i * WIN + MIN_GAP <= w.next + 0.1)) ends.push(i);
    }
  } else {
    const minRun = Math.round(0.2 / WIN);
    let runStart = -1;
    for (let i = 0; i <= env.length; i++) {
      const isQuiet = i < env.length && env[i]! < quiet;
      if (isQuiet && runStart < 0) runStart = i;
      if (!isQuiet && runStart >= 0) {
        if (i - runStart >= minRun && runStart > 0) {
          const end = refine(runStart - look, runStart);
          if (end !== undefined && i - end >= Math.round(MIN_GAP / WIN)) ends.push(end);
        }
        runStart = -1;
      }
    }
  }
  return { ends: [...new Set(ends)], floor, speech };
}

export function echoTail(env: number[], ends: number[]) {
  const early: number[] = [];
  const late: number[] = [];
  const decays: number[] = [];
  const w = (sec: number) => Math.round(sec / WIN);
  for (const e of ends) {
    const body = powerMeanDb(env, e - 10, e);
    const a = powerMeanDb(env, e + w(TAIL.from), e + w(TAIL.to));
    const b = powerMeanDb(env, e + w(TAIL.lateFrom), e + w(TAIL.to));
    if (![body, a, b].every(Number.isFinite)) continue;
    early.push(a - body);
    late.push(b - body);
    const drop = env.slice(e, e + w(TAIL.to)).findIndex((v) => v <= body - 30);
    decays.push(drop < 0 ? TAIL.to * 1000 : drop * WIN * 1000);
  }
  if (!late.length) return undefined;
  return {
    lateTailDb: percentile(late, 0.5),
    tailDb: percentile(early, 0.5),
    decay30Ms: percentile(decays, 0.5),
    rt60Ms: estimateRt60(env, ends),
    wordEnds: late.length,
  };
}

function estimateRt60(env: number[], ends: number[]) {
  const live = env.filter((v) => v > -100);
  const floor = live.length ? percentile(live, 0.1) : -100;
  const pts: [number, number][] = [];
  for (let o = 5; o <= 25; o++) {
    const vals = ends.map((e) => env[e + o]! - powerMeanDb(env, e - 10, e)).filter(Number.isFinite);
    const floorRel = percentile(ends.map((e) => floor - powerMeanDb(env, e - 10, e)), 0.5);
    if (!vals.length) continue;
    const v = percentile(vals, 0.5);
    if (v < floorRel + 6) break;
    pts.push([o * WIN, v]);
  }
  if (pts.length < 4) return undefined;
  const mx = pts.reduce((s, [x]) => s + x, 0) / pts.length;
  const my = pts.reduce((s, [, y]) => s + y, 0) / pts.length;
  const slope = pts.reduce((s, [x, y]) => s + (x - mx) * (y - my), 0) / pts.reduce((s, [x]) => s + (x - mx) ** 2, 0);
  return slope < 0 ? Math.round((-60 / slope) * 1000) : undefined;
}

export function clippingRatio(samples: Float32Array) {
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  if (peak < 0.01) return { peak, clippedRatio: 0 };
  const level = peak * 0.999;
  let clipped = 0;
  let runLen = 0;
  for (const v of samples) {
    if (Math.abs(v) >= level) runLen++;
    else {
      if (runLen >= 3) clipped += runLen;
      runLen = 0;
    }
  }
  if (runLen >= 3) clipped += runLen;
  return { peak, clippedRatio: clipped / samples.length };
}
