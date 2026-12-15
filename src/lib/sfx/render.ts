import { count, fromDb, loudness, Rand, seedOf, SR, svf, truePeak, type Sig, type Stereo } from "./dsp";
import { encodeWav } from "./wav";

export const CATEGORIES = ["ui", "transition", "impact", "riser", "stinger", "glitch", "cartoon", "ambience"] as const;
export type SfxCategory = (typeof CATEGORIES)[number];

/** Spec duration range, loudness target and the window the test accepts (LUFS, measured independently with ffmpeg ebur128). */
export const CATEGORY_INFO: Record<SfxCategory, { label: string; range: [number, number]; lufs: number; window: [number, number]; about: string }> = {
  ui: { label: "UI", range: [0.05, 0.5], lufs: -20, window: [-28, -18], about: "ticks, clicks, pops, blips, toggles, notification dings, error buzz, success chime" },
  transition: { label: "Transitions", range: [0.3, 2], lufs: -20, window: [-26, -18], about: "whooshes, swooshes, swipes, zips" },
  impact: { label: "Impacts", range: [0.2, 3], lufs: -16, window: [-28, -14], about: "booms, sub drops, thuds, punches, slams, metal and glass hits" },
  riser: { label: "Risers and downers", range: [1, 8], lufs: -20, window: [-26, -18], about: "noise and synth risers, reverse swells, tension builds, power-downs, downlifters" },
  stinger: { label: "Stingers", range: [0.5, 3], lufs: -18, window: [-26, -16], about: "reveal hits, magic sparkle, level-up, coin, fail slides" },
  glitch: { label: "Glitch and tech", range: [0.2, 4], lufs: -20, window: [-27, -18], about: "digital glitches, bit-crush stutters, data beeps, typing, scanners, servos" },
  cartoon: { label: "Cartoon and comedy", range: [0.2, 2], lufs: -18, window: [-26, -16], about: "boings, slide whistles, cork pops, squeaks, honks" },
  ambience: { label: "Ambience and beds", range: [10, 30], lufs: -26, window: [-29, -23], about: "room tone, wind, rain, hum, drone pads; seamless loops" },
};

/** Loop beds: tonal parts must be periodic over the loop length (crossfaded linearly), noisy parts are crossfaded at equal power. */
export type LoopParts = { tonal?: Sig | Stereo; noisy?: Sig | Stereo };
export type Ctx = { r: Rand; d: number };
export type Rendered = Sig | Stereo | LoopParts;

export type SfxDef = {
  id: string;
  name: string;
  category: SfxCategory;
  duration: number;
  /** Seconds into the sound where the hit or climax lands; sfx add lines this up with --at / --word. */
  peakAt: number;
  loopable: boolean;
  tags: string[];
  useWhen: string;
  volume: number;
  render: (c: Ctx) => Rendered;
};

/** Beds are rendered this much longer: a pre-roll that is discarded (filters settle) and a crossfade region. */
export const LOOP_PRE = 0.5;
export const LOOP_XFADE = 1.5;
const PEAK_CEILING_DB = -1.6;

const isStereo = (x: Rendered): x is Stereo => Array.isArray(x);
const channels = (x: Sig | Stereo): Sig[] => (isStereo(x) ? [x[0], x[1]] : [x]);

function fit(x: Sig, n: number) {
  if (x.length === n) return x;
  const out = new Float32Array(n);
  out.set(x.subarray(0, n));
  return out;
}

function loopify(parts: LoopParts, n: number): Sig[] {
  const pre = count(LOOP_PRE), xf = count(LOOP_XFADE);
  const width = Math.max(parts.tonal ? channels(parts.tonal).length : 1, parts.noisy ? channels(parts.noisy).length : 1);
  const out = Array.from({ length: width }, () => new Float32Array(n));
  const layer = (src: Sig | Stereo | undefined, equalPower: boolean) => {
    if (!src) return;
    const chs = channels(src);
    for (let c = 0; c < width; c++) {
      // 10 Hz high-pass on the long render, before cutting, keeps the loop continuous.
      const a = svf(chs[Math.min(c, chs.length - 1)]!, 10, 0.707, "hp");
      if (a.length < pre + n + xf) throw new Error(`loop render too short: ${a.length} < ${pre + n + xf}`);
      const o = out[c]!;
      for (let i = 0; i < n; i++) {
        let v = a[pre + i]!;
        if (i < xf) {
          const u = i / xf;
          const wIn = equalPower ? Math.sin((Math.PI / 2) * u) : u;
          const wOut = equalPower ? Math.cos((Math.PI / 2) * u) : 1 - u;
          v = v * wIn + a[pre + n + i]! * wOut;
        }
        o[i] = o[i]! + v;
      }
    }
  };
  layer(parts.tonal, false);
  layer(parts.noisy, true);
  return out;
}

/** Render one definition to finished channels: exact length, DC-free, edge fades, category loudness, true-peak ceiling. */
export function renderSfx(def: SfxDef): Sig[] {
  const n = count(def.duration);
  const r = new Rand(seedOf(def.id));
  let chs: Sig[];
  if (def.loopable) {
    const raw = def.render({ r, d: def.duration + LOOP_PRE + LOOP_XFADE + 0.05 });
    if (raw instanceof Float32Array || isStereo(raw)) throw new Error(`${def.id}: loopable sounds must return { tonal, noisy }`);
    chs = loopify(raw, n);
    for (const c of chs) {
      let mean = 0;
      for (let i = 0; i < n; i++) mean += c[i]!;
      mean /= n;
      for (let i = 0; i < n; i++) c[i] = c[i]! - mean;
    }
  } else {
    const raw = def.render({ r, d: def.duration });
    if (!(raw instanceof Float32Array) && !isStereo(raw)) throw new Error(`${def.id}: one-shots must return a signal`);
    const inN = Math.min(count(0.0007), n >> 3);
    const builds = def.peakAt > def.duration * 0.7;
    // Sounds that build to their end get a short release; everything else gets a longer tail fade so nothing is cut off.
    const outN = Math.max(8, Math.round(builds ? count(0.006) : Math.min(n * 0.25, count(0.3))));
    const fade = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const fi = i < inN ? i / inN : 1;
      const k = n - 1 - i;
      // A release that reaches near-silence (sin^4), so sustained sounds end like a fade, not a cut.
      const fo = k < outN ? Math.sin((Math.PI / 2) * (k / outN)) ** (builds ? 2 : 4) : 1;
      fade[i] = fi * fo;
    }
    let fadeSum = 0;
    for (let i = 0; i < n; i++) fadeSum += fade[i]!;
    chs = channels(raw).map((c) => {
      const x = svf(fit(c, n), 10, 0.707, "hp");
      for (let i = 0; i < n; i++) x[i] = x[i]! * fade[i]!;
      // Remove the residual mean in the shape of the fade so the edges stay at zero.
      let mean = 0;
      for (let i = 0; i < n; i++) mean += x[i]!;
      const k = mean / fadeSum;
      for (let i = 0; i < n; i++) x[i] = x[i]! - k * fade[i]!;
      return x;
    });
  }
  const target = CATEGORY_INFO[def.category].lufs;
  const now = loudness(chs);
  if (!Number.isFinite(now)) throw new Error(`${def.id}: rendered silence`);
  let g = fromDb(target - now);
  const peak = truePeak(chs);
  g = Math.min(g, fromDb(PEAK_CEILING_DB) / peak);
  for (const c of chs) for (let i = 0; i < c.length; i++) c[i] = c[i]! * g;
  return chs;
}

export function renderWav(def: SfxDef) {
  return encodeWav(renderSfx(def), seedOf(def.id), SR);
}
