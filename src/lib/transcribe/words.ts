import type { Word } from "../transcript";

const NO_LETTERS = /^[^\p{L}\p{N}]+$/u;
const round = (n: number) => Math.round(n * 1000) / 1000;

export function normalizeWords(raw: Word[], duration: number): Word[] {
  const out: Word[] = [];
  let prefix = "";
  for (const w of raw) {
    const text = String(w.text ?? "").trim();
    if (!text || !Number.isFinite(w.start) || !Number.isFinite(w.end)) continue;
    if (NO_LETTERS.test(text)) {
      const prev = out.at(-1);
      if (prev && !/^[¿¡"'“‘(\[]+$/.test(text)) prev.text += text;
      else prefix += text;
      continue;
    }
    const prev = out.at(-1);
    let start = Math.min(Math.max(0, w.start), duration);
    let end = Math.min(Math.max(start, w.end), duration);
    if (prev) {
      start = Math.max(start, prev.start);
      end = Math.max(end, start);
      if (start < prev.end) prev.end = start;
    }
    const word: Word = { text: prefix + text, start, end };
    prefix = "";
    if (w.confidence !== undefined && Number.isFinite(w.confidence)) word.confidence = round(w.confidence);
    if (w.speaker !== undefined && w.speaker !== null) word.speaker = String(w.speaker);
    out.push(word);
  }
  for (const w of out) {
    w.start = round(w.start);
    w.end = Math.max(w.start, round(w.end));
  }
  return out;
}

export const joinWords = (words: Word[]) => words.map((w) => w.text).join(" ");

const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export function punctuateFrom(words: Word[], text: string): Word[] {
  const parts = text.split(/\s+/).filter(Boolean);
  let j = 0;
  return words.map((w) => {
    const key = bare(w.text);
    for (let k = j; k < Math.min(parts.length, j + 4); k++) {
      if (key && bare(parts[k]!) === key) {
        j = k + 1;
        return { ...w, text: parts[k]! };
      }
    }
    return w;
  });
}
