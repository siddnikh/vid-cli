import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { CACHE_HOME, getEnv } from "../config";
import type { TranscribeProvider, Word } from "../transcript";
import { run, VidError } from "../utils";
import { joinWords } from "./words";

export const DEFAULT_LOCAL_MODEL = "base.en";
export const WHISPER_VERSION = "v1.9.6";
export const WHISPER_SRC = join(CACHE_HOME, "src", "whisper.cpp");
export const MODELS_DIR = join(CACHE_HOME, "models");

export function findWhisperBin() {
  const candidates = [
    getEnv("VID_WHISPER_BIN"),
    Bun.which("whisper-cli") ?? undefined,
    join(CACHE_HOME, "bin", "whisper-cli"),
    join(WHISPER_SRC, "build", "bin", "whisper-cli"),
  ];
  return candidates.find((c): c is string => !!c && existsSync(c));
}

export const modelPath = (model: string) => join(MODELS_DIR, `ggml-${model}.bin`);

const DTW_PRESETS = new Set(["tiny", "tiny.en", "base", "base.en", "small", "small.en", "medium", "medium.en", "large.v1", "large.v2", "large.v3", "large.v3.turbo"]);

export function dtwPreset(model: string) {
  const name = model.replace(/-q\d.*$/, "").replace(/-v(\d)/g, ".v$1").replace(/-turbo$/, ".turbo");
  return DTW_PRESETS.has(name) ? name : undefined;
}

let cores: number | undefined;
async function physicalCores() {
  if (cores) return cores;
  if (process.platform === "darwin") {
    const n = Number((await run(["sysctl", "-n", "hw.physicalcpu"])).stdout.toString().trim());
    if (n > 0) return (cores = n);
  }
  return (cores = Math.max(1, Math.round(availableParallelism() / 2)));
}

type Silence = { start: number; end: number };

async function detectSilences(audioPath: string): Promise<Silence[]> {
  const res = await run(["ffmpeg", "-hide_banner", "-nostats", "-nostdin", "-i", audioPath, "-af", "silencedetect=n=-35dB:d=0.15", "-f", "null", "-"]);
  const out: Silence[] = [];
  let open: number | undefined;
  for (const m of res.stderr.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
    const t = Number(m[2]);
    if (m[1] === "start") open = Math.max(0, t);
    else if (open !== undefined) {
      out.push({ start: open, end: t });
      open = undefined;
    }
  }
  if (open !== undefined) out.push({ start: open, end: Infinity });
  return out;
}

type RawWord = { text: string; from: number; to: number; anchor?: number; probs: number[] };
type Token = { text: string; offsets: { from: number; to: number }; t_dtw?: number; p?: number };

export function tokensToWords(segments: { tokens?: Token[] }[]): RawWord[] {
  const words: RawWord[] = [];
  for (const seg of segments) {
    let cur: RawWord | undefined;
    for (const tok of seg.tokens ?? []) {
      if (tok.text.startsWith("[_")) continue;
      const from = tok.offsets.from / 1000;
      const to = tok.offsets.to / 1000;
      const anchor = tok.t_dtw !== undefined && tok.t_dtw >= 0 ? tok.t_dtw / 100 : undefined;
      if (!cur || tok.text.startsWith(" ")) {
        cur = { text: tok.text, from, to, anchor, probs: [] };
        words.push(cur);
      } else {
        cur.text += tok.text;
        cur.to = Math.max(cur.to, to);
        cur.anchor ??= anchor;
      }
      if (tok.p !== undefined && /[\p{L}\p{N}]/u.test(tok.text)) cur.probs.push(tok.p);
    }
  }
  return dropNonSpeech(words);
}

function dropNonSpeech(words: RawWord[]) {
  const kept: RawWord[] = [];
  let depth = 0;
  for (const w of words) {
    const text = w.text.replace(/[♪♫]/g, "");
    const inside = depth > 0 || /^\s*[\[(]/.test(text);
    depth = Math.max(0, depth + (text.match(/[\[(]/g)?.length ?? 0) - (text.match(/[\])]/g)?.length ?? 0));
    if (inside) continue;
    if (text.trim()) kept.push({ ...w, text });
  }
  return kept;
}

// whisper.cpp token offsets often start a word early (a whole word early after a pause, or at 0 when
// speech starts late), while the DTW time reliably falls inside the spoken word ~0.1-0.3 s after onset.
// So the DTW time anchors each word, offsets are trusted only near it, and real silences trim the edges.
function refine(raw: RawWord[], silences: Silence[]): Word[] {
  const anchors = raw.map((w) => w.anchor ?? (w.from + w.to) / 2);
  const starts = raw.map((w, i) => {
    const a = anchors[i]!;
    let s = Math.min(Math.max(w.from, a - 0.3), a);
    for (const sil of silences) if (sil.end > s && sil.end <= a) s = sil.end;
    return s;
  });
  for (let i = 1; i < starts.length; i++) starts[i] = Math.max(starts[i]!, anchors[i - 1]!);
  return raw.map((w, i) => {
    const a = anchors[i]!;
    const next = starts[i + 1] ?? Infinity;
    let e = Math.min(Math.max(w.to, a + 0.05), next);
    for (const sil of silences) if (sil.start >= a && sil.start < e) e = sil.start;
    const confidence = w.probs.length ? w.probs.reduce((x, y) => x + y, 0) / w.probs.length : undefined;
    return { text: w.text.trim(), start: starts[i]!, end: Math.max(e, starts[i]!), confidence };
  });
}

const provider: TranscribeProvider = {
  name: "local",
  description: "whisper.cpp on this machine (free, private, offline)",
  local: true,
  async transcribe(audioPath, opts) {
    const bin = findWhisperBin();
    if (!bin) throw new VidError("whisper-cli not found", 'run "vid setup whisper" to build it, or set VID_WHISPER_BIN');
    const model = opts.model ?? DEFAULT_LOCAL_MODEL;
    const modelFile = modelPath(model);
    if (!existsSync(modelFile)) throw new VidError(`whisper model ${model} is not downloaded`, `run "vid setup whisper --model ${model}"`);
    const englishOnly = /\.en(\b|-)/.test(model);
    if (englishOnly && opts.language && opts.language !== "en")
      throw new VidError(`model ${model} only understands English`, `use a multilingual model, e.g. "--model small" (download it with "vid setup whisper --model small")`);
    const language = englishOnly ? "en" : (opts.language ?? "auto");

    const work = mkdtempSync(join(tmpdir(), "vid-whisper-"));
    try {
      const outBase = join(work, "out");
      const preset = dtwPreset(model);
      const args = [bin, "-m", modelFile, "-f", audioPath, "-t", String(await physicalCores()), "-l", language, "-ojf", "-of", outBase, "-np"];
      if (preset) args.push("-dtw", preset, "-nfa");
      if (opts.prompt) args.push("--prompt", opts.prompt);
      const [res, silences] = await Promise.all([run(args), detectSilences(audioPath)]);
      const outFile = Bun.file(`${outBase}.json`);
      if (res.code !== 0 || !(await outFile.exists())) {
        const tail = res.stderr.trim().split("\n").slice(-6).join("\n");
        throw new VidError(`whisper-cli failed:\n${tail}`, 'run "vid setup whisper" to rebuild, or re-download the model');
      }
      const json = JSON.parse(await outFile.text());
      const words = refine(tokensToWords(json.transcription ?? []), silences);
      return { model, language: json.result?.language ?? language, text: joinWords(words), words };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
};

export default provider;
