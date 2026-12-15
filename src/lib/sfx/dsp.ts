// Small deterministic DSP toolkit for the built-in sound-effects library.
// Everything is mono Float32Array at 48 kHz unless a function says otherwise; all randomness goes through Rand.

export const SR = 48000;
export type Sig = Float32Array;
export type Stereo = [Sig, Sig];
/** A constant or a function of time in seconds. */
export type Curve = number | ((t: number) => number);

const TAU = Math.PI * 2;
const val = (c: Curve, t: number) => (typeof c === "number" ? c : c(t));

export class Rand {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0;
  }
  /** mulberry32: uniform in [0, 1). */
  next() {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a: number, b: number) {
    return a + (b - a) * this.next();
  }
  bi() {
    return this.next() * 2 - 1;
  }
  int(a: number, b: number) {
    return Math.floor(this.range(a, b + 1));
  }
  pick<T>(items: readonly T[]): T {
    return items[Math.min(items.length - 1, Math.floor(this.next() * items.length))]!;
  }
  fork() {
    return new Rand(Math.floor(this.next() * 4294967296));
  }
}

/** FNV-1a: a stable 32-bit seed from a string, so each sound's randomness depends only on its own id. */
export function seedOf(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export const count = (sec: number) => Math.max(1, Math.round(sec * SR));
export const zeros = (sec: number) => new Float32Array(count(sec));

/** Build a signal sample by sample from f(t, i). */
export function gen(sec: number, f: (t: number, i: number) => number): Sig {
  const out = zeros(sec);
  for (let i = 0; i < out.length; i++) out[i] = f(i / SR, i);
  return out;
}

export function noise(sec: number, r: Rand, color: "white" | "pink" | "brown" = "white"): Sig {
  const out = zeros(sec);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, brown = 0;
  for (let i = 0; i < out.length; i++) {
    const w = r.bi();
    if (color === "white") out[i] = w;
    else if (color === "pink") {
      // Paul Kellet's refined pink filter.
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.18;
      b6 = w * 0.115926;
    } else {
      brown = (brown + w * 0.02) * 0.998;
      out[i] = brown * 3.5;
    }
  }
  return out;
}

function polyBlep(p: number, dt: number) {
  if (p < dt) {
    const x = p / dt;
    return x + x - x * x - 1;
  }
  if (p > 1 - dt) {
    const x = (p - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

export type Shape = "sine" | "saw" | "square" | "tri" | "pulse";

/** Band-limited (polyBLEP) oscillator with a time-varying frequency. */
export function osc(sec: number, freq: Curve, shape: Shape = "sine", opts: { phase?: number; width?: number } = {}): Sig {
  const out = zeros(sec);
  let p = opts.phase ?? 0;
  const width = opts.width ?? 0.5;
  for (let i = 0; i < out.length; i++) {
    const dt = Math.min(0.45, Math.max(0, val(freq, i / SR) / SR));
    let v: number;
    if (shape === "sine") v = Math.sin(TAU * p);
    else if (shape === "saw") v = 2 * p - 1 - polyBlep(p, dt);
    else if (shape === "tri") v = 4 * Math.abs(p - 0.5) - 1;
    else {
      const w = shape === "square" ? 0.5 : width;
      v = (p < w ? 1 : -1) + polyBlep(p, dt) - polyBlep((p + 1 - w) % 1, dt);
    }
    out[i] = v;
    p += dt;
    if (p >= 1) p -= 1;
  }
  return out;
}

/** Two-operator FM: sin(carrier + index * sin(modulator)), modulator = carrier * ratio. */
export function fm(sec: number, carrier: Curve, ratio: number, index: Curve): Sig {
  const out = zeros(sec);
  let pc = 0, pm = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    const f = val(carrier, t);
    out[i] = Math.sin(TAU * pc + val(index, t) * Math.sin(TAU * pm));
    pc = (pc + f / SR) % 1;
    pm = (pm + (f * ratio) / SR) % 1;
  }
  return out;
}

/** Sum of exponentially decaying sine partials: bells, metal, glass. */
export function partials(sec: number, base: number, ratios: number[], decays: number[], gains?: number[], bend?: (t: number) => number): Sig {
  const out = zeros(sec);
  ratios.forEach((ratio, k) => {
    const tau = decays[k] ?? decays[decays.length - 1]!;
    const g = gains?.[k] ?? 1 / (k + 1);
    let p = (k * 0.37) % 1;
    for (let i = 0; i < out.length; i++) {
      const t = i / SR;
      const f = base * ratio * (bend ? bend(t) : 1);
      if (f < SR * 0.45) out[i] = out[i]! + g * Math.exp(-t / tau) * Math.sin(TAU * p);
      p += f / SR;
      if (p >= 1) p -= 1;
    }
  });
  return out;
}

export type FilterMode = "lp" | "hp" | "bp" | "notch";

/** Topology-preserving state variable filter (Zavalishin); cutoff and Q may move per sample. */
export function svf(x: Sig, cutoff: Curve, q: Curve = 0.707, mode: FilterMode = "lp"): Sig {
  const out = new Float32Array(x.length);
  let ic1 = 0, ic2 = 0;
  const constant = typeof cutoff === "number" && typeof q === "number";
  let g = 0, k = 0, a1 = 0, a2 = 0, a3 = 0;
  const coeffs = (t: number) => {
    const fc = Math.min(SR * 0.45, Math.max(10, val(cutoff, t)));
    g = Math.tan((Math.PI * fc) / SR);
    k = 1 / Math.max(0.1, val(q, t));
    a1 = 1 / (1 + g * (g + k));
    a2 = g * a1;
    a3 = g * a2;
  };
  coeffs(0);
  for (let i = 0; i < x.length; i++) {
    if (!constant && (i & 15) === 0) coeffs(i / SR);
    const v0 = x[i]!;
    const v3 = v0 - ic2;
    const v1 = a1 * ic1 + a2 * v3;
    const v2 = ic2 + a2 * ic1 + a3 * v3;
    ic1 = 2 * v1 - ic1;
    ic2 = 2 * v2 - ic2;
    out[i] = mode === "lp" ? v2 : mode === "bp" ? v1 : mode === "hp" ? v0 - k * v1 - v2 : v0 - k * v1;
  }
  return out;
}

/** Multiply in place by an envelope f(t, u) where u = t / duration. */
export function shape(x: Sig, f: (t: number, u: number) => number): Sig {
  const dur = x.length / SR;
  for (let i = 0; i < x.length; i++) {
    const t = i / SR;
    x[i] = x[i]! * f(t, t / dur);
  }
  return x;
}

export const env = {
  /** Linear attack then exponential decay. */
  ad: (t: number, attack: number, tau: number) => (t < attack ? t / attack : Math.exp(-(t - attack) / tau)),
  /** Hann-like bump peaking at u = peak. */
  bump: (u: number, peak = 0.5, sharp = 1) => {
    const v = u < peak ? u / peak : (1 - u) / (1 - peak);
    return Math.pow(Math.sin((Math.PI / 2) * Math.max(0, Math.min(1, v))), 2 * sharp);
  },
  /** Exponential glide from a to b as u goes 0 to 1. */
  glide: (a: number, b: number, u: number) => a * Math.pow(b / a, Math.max(0, Math.min(1, u))),
  lerp: (a: number, b: number, u: number) => a + (b - a) * Math.max(0, Math.min(1, u)),
  gate: (t: number, start: number, end: number, ramp = 0.004) =>
    t < start || t > end ? 0 : Math.min(1, (t - start) / ramp, (end - t) / ramp),
};

export function gain(x: Sig, g: number): Sig {
  for (let i = 0; i < x.length; i++) x[i] = x[i]! * g;
  return x;
}

/** Add src into dst starting at offset seconds; extra samples are dropped. */
export function add(dst: Sig, src: Sig, offset = 0, g = 1): Sig {
  const o = Math.round(offset * SR);
  for (let i = 0; i < src.length; i++) {
    const j = i + o;
    if (j >= 0 && j < dst.length) dst[j] = dst[j]! + src[i]! * g;
  }
  return dst;
}

export function mix(sec: number, ...parts: [Sig, number?, number?][]): Sig {
  const out = zeros(sec);
  for (const [sig, g, offset] of parts) add(out, sig, offset ?? 0, g ?? 1);
  return out;
}

export function reverse(x: Sig): Sig {
  return Float32Array.from(x).reverse();
}

export function softclip(x: Sig, drive = 2): Sig {
  const norm = Math.tanh(drive);
  for (let i = 0; i < x.length; i++) x[i] = Math.tanh(drive * x[i]!) / norm;
  return x;
}

/** Reduce bit depth and hold every `hold` samples (sample-rate reduction). */
export function bitcrush(x: Sig, bits: number, hold = 1): Sig {
  const steps = Math.pow(2, bits - 1);
  const out = new Float32Array(x.length);
  let held = 0;
  for (let i = 0; i < x.length; i++) {
    if (i % hold === 0) held = Math.round(x[i]! * steps) / steps;
    out[i] = held;
  }
  return out;
}

/** Feedback delay with a damped (low-passed) feedback path. */
export function echo(x: Sig, time: number, feedback: number, wet: number, damp = 0.3): Sig {
  const d = Math.max(1, Math.round(time * SR));
  const line = new Float32Array(d);
  const out = new Float32Array(x.length);
  let lp = 0;
  for (let i = 0; i < x.length; i++) {
    const delayed = line[i % d]!;
    lp = lp + (1 - damp) * (delayed - lp);
    line[i % d] = x[i]! + lp * feedback;
    out[i] = x[i]! + delayed * wet;
  }
  return out;
}

const COMBS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASSES = [556, 441, 341, 225];

/** Freeverb-style stereo reverb (8 damped combs + 4 allpasses per side). */
export function reverb(x: Sig | Stereo, o: { size?: number; damp?: number; wet?: number; dry?: number; width?: number } = {}): Stereo {
  const size = o.size ?? 0.6, damp = o.damp ?? 0.4, wet = o.wet ?? 0.3, dry = o.dry ?? 1, width = o.width ?? 1;
  const feedback = 0.7 + 0.28 * size;
  const scale = SR / 44100;
  const inL = Array.isArray(x) ? x[0] : x;
  const inR = Array.isArray(x) ? x[1] : x;
  const side = (input: Sig, spread: number) => {
    const out = new Float32Array(input.length);
    const combs = COMBS.map((n) => ({ buf: new Float32Array(Math.round((n + spread) * scale)), idx: 0, store: 0 }));
    const aps = ALLPASSES.map((n) => ({ buf: new Float32Array(Math.round((n + spread) * scale)), idx: 0 }));
    for (let i = 0; i < input.length; i++) {
      const v = input[i]! * 0.015;
      let s = 0;
      for (const c of combs) {
        const y = c.buf[c.idx]!;
        c.store = y * (1 - damp) + c.store * damp;
        c.buf[c.idx] = v + c.store * feedback;
        c.idx = (c.idx + 1) % c.buf.length;
        s += y;
      }
      for (const a of aps) {
        const y = a.buf[a.idx]!;
        a.buf[a.idx] = s + y * 0.5;
        a.idx = (a.idx + 1) % a.buf.length;
        s = y - s;
      }
      out[i] = s;
    }
    return out;
  };
  const wl = side(inL, 0), wr = side(inR, 23);
  const w1 = wet * (width / 2 + 0.5), w2 = wet * ((1 - width) / 2);
  const L = new Float32Array(inL.length), R = new Float32Array(inL.length);
  for (let i = 0; i < L.length; i++) {
    L[i] = inL[i]! * dry + wl[i]! * w1 + wr[i]! * w2;
    R[i] = inR[i]! * dry + wr[i]! * w1 + wl[i]! * w2;
  }
  return [L, R];
}

/** Equal-power pan; p = -1 (left) to 1 (right), may move over time. */
export function pan(x: Sig, p: Curve): Stereo {
  const L = new Float32Array(x.length), R = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const a = ((Math.max(-1, Math.min(1, val(p, i / SR))) + 1) * Math.PI) / 4;
    L[i] = x[i]! * Math.cos(a);
    R[i] = x[i]! * Math.sin(a);
  }
  return [L, R];
}

export function stereoAdd(dst: Stereo, src: Sig | Stereo, offset = 0, g = 1): Stereo {
  const [a, b] = Array.isArray(src) ? src : [src, src];
  add(dst[0], a, offset, g);
  add(dst[1], b, offset, g);
  return dst;
}

/** Karplus-Strong plucked string. */
export function pluck(sec: number, freq: number, r: Rand, decay = 0.996, bright = 0.5): Sig {
  const out = zeros(sec);
  const n = Math.max(2, Math.round(SR / freq));
  const line = new Float32Array(n);
  for (let i = 0; i < n; i++) line[i] = r.bi();
  let idx = 0;
  for (let i = 0; i < out.length; i++) {
    const cur = line[idx]!;
    const next = line[(idx + 1) % n]!;
    const v = decay * (bright * cur + (1 - bright) * (cur + next) * 0.5);
    line[idx] = v;
    out[i] = cur;
    idx = (idx + 1) % n;
  }
  return out;
}

/** Snap a frequency to a whole number of cycles over `period` seconds, so periodic material loops seamlessly. */
export function loopHz(f: number, period: number) {
  return Math.max(1, Math.round(f * period)) / period;
}

// ---------- loudness and peaks (ITU-R BS.1770 K-weighting at 48 kHz) ----------

function biquad(x: Sig, b: [number, number, number], a: [number, number, number]): Sig {
  const out = new Float32Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const x0 = x[i]!;
    const y0 = b[0] * x0 + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2;
    x2 = x1; x1 = x0; y2 = y1; y1 = y0;
    out[i] = y0;
  }
  return out;
}

const kWeight = (x: Sig) =>
  biquad(
    biquad(x, [1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585]),
    [1, -2, 1],
    [1, -1.99004745483398, 0.99007225036621],
  );

/** Integrated loudness (LUFS). Short sounds (under 1 s) use the ungated mean over their whole length. */
export function loudness(chs: Sig[]): number {
  const k = chs.map(kWeight);
  const n = k[0]!.length;
  const ms = (from: number, to: number) => {
    let s = 0;
    for (const c of k) for (let i = from; i < to; i++) s += c[i]! * c[i]!;
    return s / Math.max(1, to - from);
  };
  const lufs = (m: number) => -0.691 + 10 * Math.log10(m + 1e-20);
  if (n < SR) return lufs(ms(0, n));
  const block = Math.round(0.4 * SR), hop = Math.round(0.1 * SR);
  const blocks: number[] = [];
  for (let s = 0; s + block <= n; s += hop) blocks.push(ms(s, s + block));
  const abs = blocks.filter((m) => lufs(m) > -70);
  if (!abs.length) return -Infinity;
  const rel = lufs(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const gated = abs.filter((m) => lufs(m) > rel);
  return lufs(gated.reduce((a, b) => a + b, 0) / gated.length);
}

const TP_TAPS = 12;
const TP_PHASES = [0.25, 0.5, 0.75].map((frac) => {
  const h: number[] = [];
  for (let k = -TP_TAPS + 1; k <= TP_TAPS; k++) {
    const x = k - frac;
    const w = 0.5 + 0.5 * Math.cos((Math.PI * x) / TP_TAPS);
    h.push((x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * w);
  }
  return h;
});

/** 4x-oversampled peak estimate (linear). */
export function truePeak(chs: Sig[]): number {
  let peak = 0;
  for (const x of chs)
    for (let i = 0; i < x.length; i++) {
      peak = Math.max(peak, Math.abs(x[i]!));
      for (const h of TP_PHASES) {
        let s = 0;
        for (let j = 0; j < h.length; j++) {
          const idx = i + j - TP_TAPS + 1;
          if (idx >= 0 && idx < x.length) s += h[j]! * x[idx]!;
        }
        peak = Math.max(peak, Math.abs(s));
      }
    }
  return peak;
}

export const db = (lin: number) => 20 * Math.log10(Math.max(lin, 1e-12));
export const fromDb = (d: number) => Math.pow(10, d / 20);
