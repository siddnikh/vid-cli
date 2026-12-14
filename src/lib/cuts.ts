import type { Word } from "./transcript";

export type Span = { start: number; end: number };
export type Clip = { in: number; out: number };

export type Retake = {
  text: string;
  words: number;
  first: Clip & { text: string };
  second: Clip & { text: string };
  deleteRange: Clip;
};

const round = (v: number) => Math.round(v * 1000) / 1000;

export function parseSilences(stderr: string, duration: number): Span[] {
  const out: Span[] = [];
  let open: number | undefined;
  for (const line of stderr.split("\n")) {
    const s = line.match(/silence_start:\s*(-?[\d.]+)/);
    if (s) open = Math.max(0, Number(s[1]));
    const e = line.match(/silence_end:\s*(-?[\d.]+)/);
    if (e) {
      out.push({ start: open ?? 0, end: Math.min(duration, Number(e[1])) });
      open = undefined;
    }
  }
  if (open !== undefined && open < duration) out.push({ start: open, end: duration });
  return out.filter((s) => s.end > s.start);
}

export function mergeSpans(spans: Span[], maxGap = 0): Span[] {
  const sorted = spans.filter((s) => s.end > s.start).sort((a, b) => a.start - b.start);
  const out: Span[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.start - last.end <= maxGap) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

export function subtractSpans(from: Span, remove: Span[]): Span[] {
  let pieces: Span[] = [{ ...from }];
  for (const r of remove) {
    pieces = pieces.flatMap((p) => {
      if (r.end <= p.start || r.start >= p.end) return [p];
      return [
        { start: p.start, end: r.start },
        { start: r.end, end: p.end },
      ].filter((x) => x.end - x.start > 1e-6);
    });
  }
  return pieces;
}

export function complement(spans: Span[], start: number, end: number): Span[] {
  return subtractSpans({ start, end }, mergeSpans(spans));
}

export function intersectSpans(a: Span[], b: Span[]): Span[] {
  const out: Span[] = [];
  for (const x of a)
    for (const y of b) {
      const start = Math.max(x.start, y.start);
      const end = Math.min(x.end, y.end);
      if (end > start) out.push({ start, end });
    }
  return out.sort((p, q) => p.start - q.start);
}

export const totalLength = (spans: Span[]) => spans.reduce((s, x) => s + x.end - x.start, 0);

export function speechFromSilence(silences: Span[], duration: number): Span[] {
  return complement(silences, 0, duration);
}

// Only audio that is both free of transcript words and silent may be cut: recognisers miss words, so sound with
// no word over it is kept. Word timings often run into the following silence, so each word is trimmed to its
// voiced part; a word lying wholly inside detected silence is kept whole (probably spoken quietly).
export function speechFromWords(words: Word[], silences: Span[], minPause: number, duration: number): Span[] {
  const spans = words.flatMap((w) => {
    const word = { start: w.start, end: Math.max(w.end, w.start + 0.01) };
    const voiced = subtractSpans(word, silences);
    return totalLength(voiced) >= 0.03 ? voiced : [word];
  });
  return mergeSpans([...spans, ...speechFromSilence(silences, duration)], minPause);
}

export function untranscribedSound(words: Word[], silences: Span[], duration: number, minLength = 0.1): Span[] {
  return speechFromSilence(silences, duration).filter(
    (s) => s.end - s.start >= minLength && !words.some((w) => w.end > s.start && w.start < s.end),
  );
}

export type Proposal = {
  clips: Clip[];
  pauses: (Clip & { seconds: number })[];
  durationBefore: number;
  durationAfter: number;
  secondsSaved: number;
};

export function proposeClips(
  speech: Span[],
  opts: { pad: number; duration: number; within?: Clip[]; minClip?: number },
): Proposal {
  const within = (opts.within ?? [{ in: 0, out: opts.duration }]).map((c) => ({ start: c.in, end: Math.min(c.out, opts.duration) }));
  const padded = mergeSpans(
    speech.map((s) => ({ start: Math.max(0, s.start - opts.pad), end: Math.min(opts.duration, s.end + opts.pad) })),
    2 * opts.pad,
  );
  const minClip = opts.minClip ?? 0.05;
  const kept: Span[] = [];
  const pauses: Span[] = [];
  for (const w of within) {
    const inside = intersectSpans(padded, [w]).filter((s) => s.end - s.start >= minClip);
    kept.push(...inside);
    pauses.push(...complement(inside, w.start, w.end).filter((p) => p.end - p.start > 0.01));
  }
  const durationBefore = totalLength(within);
  const durationAfter = totalLength(kept);
  return {
    clips: kept.map((s) => ({ in: round(s.start), out: round(s.end) })),
    pauses: pauses.map((p) => ({ in: round(p.start), out: round(p.end), seconds: round(p.end - p.start) })),
    durationBefore: round(durationBefore),
    durationAfter: round(durationAfter),
    secondsSaved: round(durationBefore - durationAfter),
  };
}

export const normalizeWord = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, "").replace(/^'+|'+$/g, "");

export function wordsWithin(words: Word[], clips: Clip[]) {
  return words.filter((w) => {
    const mid = (w.start + w.end) / 2;
    return clips.some((c) => mid >= c.in && mid < c.out);
  });
}

export function findRetakes(words: Word[], opts: { minWords?: number; window?: number } = {}): Retake[] {
  const minWords = opts.minWords ?? 3;
  const window = opts.window ?? 15;
  const ws = words.map((w) => ({ ...w, norm: normalizeWord(w.text) })).filter((w) => w.norm);
  const text = (a: number, b: number) => ws.slice(a, b).map((w) => w.text.trim()).join(" ");
  const out: Retake[] = [];
  const covered = new Set<string>();
  for (let i = 0; i < ws.length; i++) {
    for (let j = i + 1; j < ws.length; j++) {
      if (ws[j]!.start - ws[i]!.start > window) break;
      if (covered.has(`${i}:${j}`)) continue;
      let len = 0;
      while (i + len < j && j + len < ws.length && ws[i + len]!.norm === ws[j + len]!.norm) len++;
      if (len < minWords) continue;
      for (let k = 0; k < len; k++) covered.add(`${i + k}:${j + k}`);
      const first = { in: round(ws[i]!.start), out: round(ws[i + len - 1]!.end), text: text(i, i + len) };
      const second = { in: round(ws[j]!.start), out: round(ws[j + len - 1]!.end), text: text(j, j + len) };
      out.push({
        text: second.text,
        words: len,
        first,
        second,
        deleteRange: { in: first.in, out: second.in },
      });
    }
  }
  return out;
}
