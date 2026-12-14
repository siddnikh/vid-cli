import { existsSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, type SKRSContext2D } from "@napi-rs/canvas";
import type { CaptionsLayer, ShadowEffect } from "./schema";
import { fontString } from "./text";
import { effectPad, mix, paintRuns, type Fx } from "./text-effects";
import type { Word } from "./transcript";
import { ensureDir, hash } from "./utils";

export type CaptionContext = { W: number; H: number; fps: number; start: number; end: number; cacheDir: string };

type Token = { text: string; start: number; end: number };
type Chunk = Token[];
type Line = { words: number[] };
type Layout = { lines: Line[] };

const POP_SCALE = 1.14;
const LINE_HEIGHT = 1.16;
const SENTENCE_END = /[.?!]["'”’)\]]*$/;
const EDGE = /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/su;

function applyReplace(text: string, replace: Map<string, string>) {
  if (!replace.size) return text;
  const [, lead = "", core = "", trail = ""] = text.match(EDGE) ?? [];
  const sub = replace.get(core.toLowerCase());
  return sub === undefined ? text : `${lead}${sub}${trail}`;
}

export function captionTokens(layer: CaptionsLayer, words: Word[], ctx: Pick<CaptionContext, "start" | "end">): Token[] {
  const replace = new Map(Object.entries(layer.replace).map(([k, v]) => [k.toLowerCase(), v]));
  const upper = layer.uppercase && layer.style !== "clean";
  const out: Token[] = [];
  for (const w of words) {
    // speech models often wrap words in stray quotes or brackets; they never belong in captions
    let text = applyReplace(w.text.trim().replace(/["“”«»\[\]()]/g, ""), replace).trim();
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    if (upper) text = text.toLocaleUpperCase();
    const start = Math.max(ctx.start, w.start) - ctx.start;
    const end = Math.min(ctx.end, Math.max(w.end, w.start)) - ctx.start;
    if (end < 0 || start >= ctx.end - ctx.start) continue;
    out.push({ text, start, end: Math.max(start, end) });
  }
  return out.sort((a, b) => a.start - b.start);
}

export function chunkTokens(tokens: Token[], maxWords: number, maxGap: number): Chunk[] {
  const chunks: Chunk[] = [];
  let cur: Chunk = [];
  for (const t of tokens) {
    const prev = cur[cur.length - 1];
    if (prev && (cur.length >= maxWords || t.start - prev.end > maxGap || SENTENCE_END.test(prev.text))) {
      chunks.push(cur);
      cur = [];
    }
    cur.push(t);
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

type Style = {
  size: number;
  lineH: number;
  stroke: number;
  boxPadX: number;
  boxPadY: number;
  shadow: number;
  activeScale: number;
  css: (px: number) => string;
  fx: Fx;
  fxMargin: number;
};

const CLEAN_SHADOW: ShadowEffect = { color: "#000000", blur: 0.3, x: 0, y: 0.05, opacity: 0.6 };

function styleFor(layer: CaptionsLayer, ctx: CaptionContext): Style {
  const size = Math.round(layer.size * ctx.H);
  const boxed = layer.style === "boxed";
  const outline = layer.style === "clean" || boxed ? 0 : layer.outline;
  const stroke = outline > 0 ? Math.max(1, Math.round(outline * ctx.H)) : 0;
  const shadow = layer.shadow === false ? undefined : (layer.shadow ?? (layer.style === "clean" ? CLEAN_SHADOW : undefined));
  const fx: Fx = { size, stroke, outlineColor: layer.outlineColor, glow: layer.glow || undefined, shadow };
  const custom = Boolean(layer.glow || layer.shadow);
  return {
    size,
    lineH: Math.round(size * LINE_HEIGHT),
    stroke: outline > 0 ? Math.max(1, Math.round(outline * ctx.H)) : 0,
    boxPadX: boxed ? Math.round(size * 0.45) : 0,
    boxPadY: boxed ? Math.round(size * 0.22) : 0,
    shadow: custom ? effectPad(fx) - stroke : layer.style === "clean" ? Math.round(size * 0.3) : 0,
    activeScale: layer.style === "pop" ? POP_SCALE : 1,
    css: (px: number) => fontString(layer.font, px),
    fx,
    fxMargin: custom ? effectPad(fx) - stroke : 0,
  };
}

function measureWidths(m: SKRSContext2D, chunk: Chunk, s: Style) {
  m.font = s.css(s.size);
  const widths = chunk.map((t) => m.measureText(t.text).width);
  return { widths, space: m.measureText(" ").width };
}

function layoutChunk(m: SKRSContext2D, chunk: Chunk, s: Style, maxW: number): Layout {
  const { widths, space } = measureWidths(m, chunk, s);
  const grow = (s.activeScale - 1) * Math.max(...widths);
  const lines: Line[] = [];
  let line: number[] = [];
  let width = 0;
  chunk.forEach((_, i) => {
    const add = (line.length ? space : 0) + widths[i]!;
    if (line.length && width + add + grow > maxW) {
      lines.push({ words: line });
      line = [];
      width = 0;
    }
    width += (line.length ? space : 0) + widths[i]!;
    line.push(i);
  });
  if (line.length) lines.push({ words: line });
  return { lines };
}

function fitChunks(m: SKRSContext2D, chunks: Chunk[], s: Style, maxW: number) {
  const out: { chunk: Chunk; layout: Layout }[] = [];
  const queue = [...chunks];
  while (queue.length) {
    const chunk = queue.shift()!;
    const layout = layoutChunk(m, chunk, s, maxW);
    if (layout.lines.length > 2 && chunk.length > 1) {
      const half = Math.ceil(chunk.length / 2);
      queue.unshift(chunk.slice(0, half), chunk.slice(half));
      continue;
    }
    out.push({ chunk, layout });
  }
  return out;
}

function drawState(
  layer: CaptionsLayer,
  ctx: CaptionContext,
  s: Style,
  stripH: number,
  chunk: Chunk,
  layout: Layout,
  active: number,
) {
  const canvas = createCanvas(ctx.W, stripH);
  const g = canvas.getContext("2d");
  const { widths, space } = measureWidths(g, chunk, s);
  const highlights = layer.style === "pop" || layer.style === "karaoke";
  const upcoming = layer.style === "karaoke" ? mix(layer.color, layer.outlineColor, 0.45) : layer.color;
  const width = (i: number) => widths[i]! * (i === active ? s.activeScale : 1);
  const lineWidths = layout.lines.map((l) => l.words.reduce((sum, i, k) => sum + width(i) + (k ? space : 0), 0));
  const blockW = Math.max(...lineWidths);
  const blockH = layout.lines.length * s.lineH;
  const margin = s.stroke + s.boxPadX + 4 + s.fxMargin;
  const cx = Math.min(Math.max(layer.x * ctx.W, blockW / 2 + margin), ctx.W - blockW / 2 - margin);
  const top = (stripH - blockH) / 2;

  if (layer.style === "boxed") {
    g.fillStyle = layer.background ?? "#000000";
    g.beginPath();
    g.roundRect(cx - blockW / 2 - s.boxPadX, top - s.boxPadY, blockW + 2 * s.boxPadX, blockH + 2 * s.boxPadY, Math.round(s.size * 0.3));
    g.fill();
  }

  g.textBaseline = "middle";
  g.textAlign = "left";
  g.lineJoin = "round";
  const placed: { i: number; x: number; y: number }[] = [];
  layout.lines.forEach((line, li) => {
    let x = cx - lineWidths[li]! / 2;
    const y = top + s.lineH * li + s.lineH / 2;
    for (const i of line.words) {
      placed.push({ i, x, y });
      x += width(i) + space;
    }
  });
  const font = (i: number) => s.css(i === active ? Math.round(s.size * s.activeScale) : s.size);

  paintRuns(
    g,
    placed.map((p) => ({
      text: chunk[p.i]!.text,
      x: p.x,
      y: p.y,
      font: font(p.i),
      color: !highlights ? layer.color : p.i === active ? layer.highlight : p.i < active ? layer.color : upcoming,
    })),
    s.fx,
  );
  return canvas;
}

type Segment = { from: number; to: number; key: string };

export async function renderCaptions(
  layer: CaptionsLayer,
  words: Word[],
  ctx: CaptionContext,
): Promise<{ args: string[]; x: number; y: number } | undefined> {
  const total = ctx.end - ctx.start;
  const tokens = captionTokens(layer, words, ctx);
  if (!tokens.length || total <= 0) return undefined;

  const s = styleFor(layer, ctx);
  const measure = createCanvas(8, 8).getContext("2d");
  const maxW = layer.maxWidth * ctx.W - 2 * (s.stroke + s.boxPadX);
  const fitted = fitChunks(measure, chunkTokens(tokens, layer.maxWords, layer.maxGap), s, maxW);
  const maxLines = Math.max(...fitted.map((f) => f.layout.lines.length));
  const stripH = 2 * Math.ceil((maxLines * s.lineH + 2 * (s.boxPadY + s.stroke + s.shadow) + s.size * 0.3) / 2);

  const dir = ensureDir(join(ctx.cacheDir, "captions"));
  const base = hash(
    "captions-v1", layer.style, layer.font, layer.size, layer.x, layer.color, layer.highlight, layer.outline,
    layer.outlineColor, layer.background, layer.maxWidth, ctx.W, ctx.H, stripH, layer.glow, layer.shadow, s.css(s.size),
  );
  const highlights = layer.style === "pop" || layer.style === "karaoke";
  const jobs = new Map<string, () => ReturnType<typeof drawState>>();
  const segments: Segment[] = [];
  const blankKey = hash(base, "blank");
  jobs.set(blankKey, () => createCanvas(ctx.W, stripH));

  fitted.forEach(({ chunk, layout }, ci) => {
    const nextStart = fitted[ci + 1]?.chunk[0]!.start;
    const last = chunk[chunk.length - 1]!;
    const hold = nextStart !== undefined && nextStart - last.end <= layer.maxGap ? nextStart : Math.min(last.end + 0.2, nextStart ?? total, total);
    const end = Math.max(hold, last.end);
    const texts = chunk.map((t) => t.text);
    const states = highlights ? chunk.map((_, i) => i) : [-1];
    states.forEach((active, k) => {
      const key = hash(base, texts, layout.lines.map((l) => l.words), active);
      if (!jobs.has(key)) jobs.set(key, () => drawState(layer, ctx, s, stripH, chunk, layout, active));
      const from = active < 0 ? chunk[0]!.start : chunk[active]!.start;
      const to = active < 0 || k === states.length - 1 ? end : chunk[active + 1]!.start;
      segments.push({ from, to, key });
    });
  });

  const paths = new Map<string, string>();
  const pending = [...jobs].filter(([key]) => {
    const path = join(dir, `${key}.png`);
    paths.set(key, path);
    return !existsSync(path);
  });
  for (let i = 0; i < pending.length; i += 8) {
    await Promise.all(
      pending.slice(i, i + 8).map(async ([key, draw]) => Bun.write(paths.get(key)!, await draw().encode("png"))),
    );
  }

  const frames = Math.max(1, Math.round(total * ctx.fps));
  const toFrame = (t: number) => Math.min(frames, Math.max(0, Math.round(t * ctx.fps)));
  const timeline: { key: string; frames: number }[] = [];
  const push = (key: string, n: number) => {
    if (n <= 0) return;
    const last = timeline[timeline.length - 1];
    if (last && last.key === key) last.frames += n;
    else timeline.push({ key, frames: n });
  };
  let cursor = 0;
  for (const seg of segments) {
    const a = Math.max(cursor, toFrame(seg.from));
    const b = Math.max(a, toFrame(seg.to));
    push(blankKey, a - cursor);
    push(seg.key, b - a);
    cursor = Math.max(cursor, b);
  }
  push(blankKey, frames - cursor);

  const quote = (p: string) => `'${p.replace(/'/g, "'\\''")}'`;
  const lines = ["ffconcat version 1.0"];
  for (const t of timeline) lines.push(`file ${quote(paths.get(t.key)!)}`, `duration ${(t.frames / ctx.fps).toFixed(6)}`);
  lines.push(`file ${quote(paths.get(timeline[timeline.length - 1]!.key)!)}`);
  const body = lines.join("\n") + "\n";
  const list = join(dir, `${hash(body)}.ffconcat`);
  if (!existsSync(list)) await Bun.write(list, body);

  const y = Math.round(layer.y * ctx.H - stripH / 2);
  return { args: ["-f", "concat", "-safe", "0", "-i", list], x: 0, y };
}
