import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { CACHE_HOME } from "./config";
import { ffmpeg } from "./ffmpeg";
import { ensureDir, run, VidError } from "./utils";

export type Strength = "light" | "medium" | "strong";
export type Denoise = "fft" | "neural";
export type Voice = "warm" | "clear" | "broadcast";
export type Engine = "auto" | "deepfilter" | "builtin";
export type Declip = "auto" | "force";

const RATE = 48000;

// RNNoise model "somnolent-hogwash" (recorded noise, speech signal), BSD, from github.com/GregorR/rnnoise-models.
const RNNOISE_FILE = "rnnoise-sh-2018-09-01.rnnn";
const RNNOISE_URL = "https://raw.githubusercontent.com/GregorR/rnnoise-models/3eee541a283fd3b8f81b85b1748e3b9ccbefa04d/somnolent-hogwash-2018-09-01/sh.rnnn";
const RNNOISE_SHA256 = "70bb6685eb0c2a1d18e2918dca3fbfbd39317010b1802eb1b6ea73a92f3fdec0";
// arnndn outputs 10 ms late (one 480-sample RNNoise frame, measured by cross-correlation at 48 kHz).
export const ARNNDN_DELAY_SAMPLES = 480;

const DEEPFILTER = {
  python: "3.11",
  packages: ["deepfilternet==0.5.6", "torch==2.2.2", "torchaudio==2.2.2", "numpy<2"],
  model: "DeepFilterNet3",
};

const sha256 = (buf: Uint8Array) => createHash("sha256").update(buf).digest("hex");

export async function ensureRnnoiseModel() {
  const dir = ensureDir(join(CACHE_HOME, "models"));
  const path = join(dir, RNNOISE_FILE);
  if (existsSync(path) && sha256(readFileSync(path)) === RNNOISE_SHA256) return path;
  let res: Response;
  try {
    res = await fetch(RNNOISE_URL);
  } catch (e) {
    throw new VidError(`could not download the RNNoise model: ${(e as Error).message}`, `check the network, or download ${RNNOISE_URL} to ${path}`);
  }
  if (!res.ok) throw new VidError(`RNNoise model download failed (HTTP ${res.status})`, `download ${RNNOISE_URL} to ${path} by hand`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (sha256(buf) !== RNNOISE_SHA256) throw new VidError("downloaded RNNoise model has the wrong checksum", `delete ${path} and retry; if it keeps failing the upstream file changed`);
  await Bun.write(`${path}.partial`, buf);
  renameSync(`${path}.partial`, path);
  return path;
}

export function deepFilterAvailable() {
  return Boolean(Bun.which("uv"));
}

export async function runDeepFilter(input: string, outDir: string) {
  const uv = Bun.which("uv");
  if (!uv) throw new VidError("DeepFilterNet needs uv to run", "install uv (brew install uv), or use --engine builtin");
  const extra = process.platform === "linux" ? ["--index", "https://download.pytorch.org/whl/cpu", "--index-strategy", "unsafe-best-match"] : [];
  const res = await run([
    uv, "run", "--no-project", "--quiet", "--python", DEEPFILTER.python, ...extra,
    ...DEEPFILTER.packages.flatMap((p) => ["--with", p]),
    "deepFilter", "--log-level", "error", "--no-suffix", "-o", outDir, input,
  ]);
  const out = readdirSync(outDir).find((f) => f.endsWith(".wav"));
  if (res.code !== 0 || !out)
    throw new VidError(
      `DeepFilterNet failed: ${res.stderr.trim().split("\n").filter((l) => !/UserWarning|AudioMetaData|not a git repository/.test(l)).slice(-4).join(" ")}`,
      "the first run downloads PyTorch into uv's cache (about 1.4 GB on disk) and needs the network; retry, or use --engine builtin",
    );
  return join(outDir, out);
}

export const DEEPFILTER_LABEL = `${DEEPFILTER.model} (deepfilternet 0.5.6, CPU)`;

const ECHO_DSP = {
  light: { beta: 1, floorDb: -12 },
  medium: { beta: 1.2, floorDb: -16 },
  strong: { beta: 1.5, floorDb: -20 },
};

type Gate = { belowSpeechDb: number; range: number; ratio: number; attack: number; release: number };

// The expander that follows the dereverb; the built-in dereverb leaves more tail, so its threshold sits closer to the speech.
export const ECHO_GATE: Record<"deepfilter" | "builtin", Record<Strength, Gate>> = {
  deepfilter: {
    light: { belowSpeechDb: 32, range: 0.25, ratio: 2, attack: 4, release: 120 },
    medium: { belowSpeechDb: 28, range: 0.12, ratio: 3, attack: 3, release: 80 },
    strong: { belowSpeechDb: 24, range: 0.05, ratio: 4, attack: 2, release: 40 },
  },
  builtin: {
    light: { belowSpeechDb: 26, range: 0.2, ratio: 2.5, attack: 4, release: 100 },
    medium: { belowSpeechDb: 25, range: 0.12, ratio: 3, attack: 3, release: 80 },
    strong: { belowSpeechDb: 22, range: 0.05, ratio: 4, attack: 2, release: 40 },
  },
};

function fft(re: Float64Array, im: Float64Array, inverse: boolean) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let j = 0; j < half; j++) {
        const a = i + j;
        const b = a + half;
        const vr = re[b]! * cr - im[b]! * ci;
        const vi = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - vr;
        im[b] = im[a]! - vi;
        re[a] = re[a]! + vr;
        im[a] = im[a]! + vi;
        const t = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = t;
      }
    }
  }
}

// Late-reverberation suppression after Lebart et al. (2001): the reverb tail at frame t is predicted as the
// power 50 ms earlier decayed by the room's RT60, and removed by spectral subtraction. Zero latency offline.
function dereverbChannel(x: Float32Array, rt60: number, beta: number, floorDb: number) {
  const N = 1024;
  const HOP = 256;
  const bins = N / 2 + 1;
  const lagFrames = Math.round((0.05 * RATE) / HOP);
  const decay = Math.exp((-2 * 3 * Math.LN10 * 0.05) / rt60);
  const gmin = 10 ** (floorDb / 20);
  const win = Float64Array.from({ length: N }, (_, i) => Math.sqrt(0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)));
  const pad = N;
  const len = x.length + 2 * pad;
  const y = new Float32Array(len);
  const ring = Array.from({ length: lagFrames + 1 }, () => new Float64Array(bins));
  const smooth = new Float64Array(bins);
  const prevGain = new Float64Array(bins).fill(1);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const at = (i: number) => (i >= pad && i < pad + x.length ? x[i - pad]! : 0);
  const frames = Math.floor((len - N) / HOP) + 1;
  for (let f = 0; f < frames; f++) {
    const o = f * HOP;
    for (let i = 0; i < N; i++) {
      re[i] = at(o + i) * win[i]!;
      im[i] = 0;
    }
    fft(re, im, false);
    const now = ring[f % ring.length]!;
    const past = f >= lagFrames ? ring[(f - lagFrames) % ring.length]! : undefined;
    for (let k = 0; k < bins; k++) {
      smooth[k] = 0.5 * smooth[k]! + 0.5 * (re[k]! * re[k]! + im[k]! * im[k]!);
      let g = 1;
      if (past) g = Math.max(gmin, 1 - (beta * decay * past[k]!) / (smooth[k]! + 1e-20));
      g = Math.max(g, 0.3 * prevGain[k]!);
      prevGain[k] = g;
      re[k] = re[k]! * g;
      im[k] = im[k]! * g;
      if (k > 0 && k < N / 2) {
        re[N - k] = re[k]!;
        im[N - k] = -im[k]!;
      }
    }
    now.set(smooth);
    fft(re, im, true);
    for (let i = 0; i < N; i++) y[o + i] = y[o + i]! + ((re[i]! / N) * win[i]!) / 2;
  }
  return y.subarray(pad, pad + x.length);
}

export async function dereverbFile(input: string, output: string, channels: number, strength: Strength, rt60Ms: number | undefined) {
  const res = await run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-i", input, "-map", "0:a:0", "-ac", String(channels), "-ar", String(RATE), "-f", "f32le", "-"]);
  if (res.code !== 0) throw new VidError(`could not decode ${input}: ${res.stderr.trim()}`);
  const all = new Float32Array(res.stdout.buffer.slice(res.stdout.byteOffset, res.stdout.byteOffset + Math.floor(res.stdout.byteLength / 4) * 4));
  const frames = Math.floor(all.length / channels);
  const rt60 = Math.min(1.2, Math.max(0.3, (rt60Ms ?? 500) / 1000));
  const { beta, floorDb } = ECHO_DSP[strength];
  const out = new Float32Array(frames * channels);
  for (let c = 0; c < channels; c++) {
    const ch = new Float32Array(frames);
    for (let i = 0; i < frames; i++) ch[i] = all[i * channels + c]!;
    const y = dereverbChannel(ch, rt60, beta, floorDb);
    for (let i = 0; i < frames; i++) out[i * channels + c] = y[i]!;
  }
  const raw = `${output}.f32`;
  await Bun.write(raw, out);
  await ffmpeg(["-f", "f32le", "-ar", String(RATE), "-ac", String(channels), "-i", raw, "-c:a", "pcm_f32le", output]);
  return { rt60Ms: Math.round(rt60 * 1000) };
}

export const VOICE_PRESETS: Record<Voice, { eq: string[]; compressor?: { ratio: number; knee: number } }> = {
  warm: { eq: ["lowshelf=f=180:g=2.5:t=s:w=0.7", "equalizer=f=3500:t=q:w=1.2:g=-1", "highshelf=f=9000:g=-1.5:t=s:w=0.7"] },
  clear: { eq: ["equalizer=f=300:t=q:w=1.1:g=-3", "equalizer=f=3500:t=q:w=1:g=3", "highshelf=f=10000:g=2:t=s:w=0.7"] },
  broadcast: {
    eq: ["lowshelf=f=120:g=3:t=s:w=0.7", "equalizer=f=400:t=q:w=1.2:g=-2.5", "equalizer=f=3000:t=q:w=1:g=2.5", "highshelf=f=9000:g=1.5:t=s:w=0.7"],
    compressor: { ratio: 3, knee: 4 },
  },
};

export const DECLICK = "adeclick";
export const DECLIP = "adeclip=w=30:o=50";
