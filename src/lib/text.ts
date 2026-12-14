import { existsSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, type Canvas, type SKRSContext2D } from "@napi-rs/canvas";
import { fontCss, resolveFont, type ResolvedFont } from "./fonts";
import type { GlowEffect, ShadowEffect, TextLayer } from "./schema";
import {
  animPad, animState, effectPad, paintRuns, paintShadow, rgba, type Animation, type Fx, type FrameState, type Run,
} from "./text-effects";
import { ensureDir, hash } from "./utils";

export function fontFamily(spec: string) {
  return resolveFont(spec).family;
}

export function fontString(spec: string | string[], px: number) {
  return fontCss(resolveFont(spec), px);
}

export const ACCENT = "#ffd400";

const FONTS = {
  regular: ["/System/Library/Fonts/Supplemental/Arial Bold.ttf", "Arial Bold", "Helvetica Bold", "DejaVu Sans Bold", "Liberation Sans Bold"],
  heavy: ["Arial Black", "Helvetica Neue Condensed Black", "Impact", "DejaVu Sans Bold", "Liberation Sans Bold"],
  medium: ["Helvetica Neue Medium", "SF Pro Display Medium", "Avenir Next Medium", "Arial", "DejaVu Sans", "Liberation Sans"],
  bold: ["Helvetica Neue Bold", "SF Pro Display Bold", "Arial Bold", "DejaVu Sans Bold", "Liberation Sans Bold"],
  serif: ["Georgia Bold Italic", "Georgia Italic", "Times New Roman Bold Italic", "DejaVu Serif Bold Italic", "Liberation Serif Bold Italic"],
  rounded: ["Arial Rounded MT Bold", "Avenir Next Bold", "Arial Black", "DejaVu Sans Bold"],
  meme: ["Impact", "Anton", "Arial Black", "DejaVu Sans Bold"],
};

type Style = {
  x: number;
  y: number;
  anchor: NonNullable<TextLayer["anchor"]>;
  size: number;
  color: string;
  font: string | string[];
  outline: number;
  outlineColor: string;
  background?: string;
  backgroundOpacity: number;
  padding: number;
  radius: number;
  maxWidth: number;
  textAlign: "left" | "center" | "right";
  lineHeight: number;
  uppercase: boolean;
  glow?: GlowEffect;
  shadow?: ShadowEffect;
  animateIn: Animation;
  animateOut: Animation;
  accentBar?: string;
  quoteMark?: string;
  subColor: string;
  subScale: number;
  subGap: number;
  subFont?: string | string[];
};

const BASE: Style = {
  x: 0.5,
  y: 0.15,
  anchor: "center",
  size: 0.05,
  color: "#ffffff",
  font: FONTS.regular,
  outline: 0.004,
  outlineColor: "#000000",
  backgroundOpacity: 1,
  padding: 0.012,
  radius: 0.25,
  maxWidth: 0.9,
  textAlign: "center",
  lineHeight: 1.2,
  uppercase: false,
  animateIn: "none",
  animateOut: "none",
  subColor: "#d6d6d6",
  subScale: 0.62,
  subGap: 0.12,
};

const shadow = (blur: number, y: number, opacity: number): ShadowEffect => ({ color: "#000000", blur, x: 0, y, opacity });

const PRESETS: Record<NonNullable<TextLayer["preset"]>, (v: boolean) => Partial<Style>> = {
  title: (v) => ({
    font: FONTS.heavy, size: v ? 0.058 : 0.085, y: v ? 0.165 : 0.14, anchor: "top", uppercase: true, outline: 0, lineHeight: 1.05,
    maxWidth: 0.86, subFont: FONTS.medium, subScale: 0.6, subColor: "#ffffff", subGap: 0.4,
    shadow: shadow(0.35, 0.05, 0.55), animateIn: "pop", animateOut: "fade",
  }),
  subtitle: (v) => ({
    font: FONTS.medium, size: v ? 0.036 : 0.048, y: v ? 0.27 : 0.3, outline: 0, lineHeight: 1.25, maxWidth: 0.8,
    shadow: shadow(0.4, 0.04, 0.65), animateIn: "slide-up", animateOut: "fade",
  }),
  "lower-third": (v) => ({
    font: FONTS.bold, size: v ? 0.036 : 0.046, x: 0.06, y: v ? 0.72 : 0.88, anchor: "bottom-left", textAlign: "left",
    outline: 0, background: "#111111", backgroundOpacity: 0.9, padding: v ? 0.014 : 0.022, radius: 0.14, lineHeight: 1.15,
    maxWidth: v ? 0.84 : 0.6, accentBar: ACCENT, subColor: "#cfcfcf", subScale: 0.66, subFont: FONTS.medium,
    shadow: shadow(0.5, 0.08, 0.35), animateIn: "slide-right", animateOut: "slide-left",
  }),
  callout: (v) => ({
    font: FONTS.bold, size: v ? 0.04 : 0.05, y: 0.4, color: "#111111", outline: 0, background: ACCENT, padding: v ? 0.012 : 0.018,
    radius: 0.3, maxWidth: 0.8, lineHeight: 1.15, shadow: shadow(0.45, 0.1, 0.4), animateIn: "pop", animateOut: "fade",
  }),
  label: (v) => ({
    font: FONTS.bold, size: v ? 0.035 : 0.04, y: 0.12, uppercase: true, outline: 0, background: "#111111", backgroundOpacity: 0.78,
    padding: v ? 0.009 : 0.013, radius: 1, lineHeight: 1.15, animateIn: "fade", animateOut: "fade",
  }),
  quote: (v) => ({
    font: FONTS.serif, size: v ? 0.042 : 0.055, y: v ? 0.32 : 0.45, outline: 0, lineHeight: 1.3, maxWidth: 0.8, quoteMark: ACCENT,
    shadow: shadow(0.4, 0.04, 0.6), animateIn: "blur-in", animateOut: "fade",
  }),
  neon: (v) => ({
    font: FONTS.rounded, size: v ? 0.06 : 0.085, y: v ? 0.3 : 0.35, uppercase: true, outline: 0, color: "#fff6cc", lineHeight: 1.1,
    maxWidth: 0.84, glow: { color: ACCENT, radius: 0.4, strength: 0.9 }, animateIn: "fade", animateOut: "fade",
  }),
  "meme-top": (v) => ({
    font: FONTS.meme, size: v ? 0.058 : 0.08, y: v ? 0.11 : 0.04, anchor: "top", uppercase: true, outline: v ? 0.0045 : 0.006,
    lineHeight: 1.05, maxWidth: 0.9,
  }),
  "meme-bottom": (v) => ({
    font: FONTS.meme, size: v ? 0.058 : 0.08, y: v ? 0.75 : 0.95, anchor: "bottom", uppercase: true, outline: v ? 0.0045 : 0.006,
    lineHeight: 1.05, maxWidth: 0.9,
  }),
  kinetic: (v) => ({
    font: FONTS.heavy, size: v ? 0.075 : 0.11, y: v ? 0.42 : 0.5, uppercase: true, outline: 0, lineHeight: 0.98, maxWidth: 0.84,
    shadow: shadow(0.3, 0.05, 0.6), animateIn: "pop", animateOut: "fade",
  }),
};

export function resolveStyle(layer: TextLayer, vertical: boolean): Style {
  const preset = layer.preset ? PRESETS[layer.preset](vertical) : {};
  const s: Style = { ...BASE, ...preset };
  const set = <K extends keyof Style>(k: K, v: Style[K] | undefined) => {
    if (v !== undefined) s[k] = v;
  };
  set("x", layer.x);
  set("y", layer.y);
  set("anchor", layer.anchor);
  set("size", layer.size);
  set("color", layer.color);
  set("font", layer.font);
  set("outline", layer.outline);
  set("outlineColor", layer.outlineColor);
  set("backgroundOpacity", layer.backgroundOpacity);
  set("padding", layer.padding);
  set("radius", layer.radius);
  set("maxWidth", layer.maxWidth);
  set("textAlign", layer.textAlign);
  set("lineHeight", layer.lineHeight);
  set("uppercase", layer.uppercase);
  set("animateIn", layer.animateIn);
  set("animateOut", layer.animateOut);
  if (layer.background !== undefined) s.background = layer.background === "none" ? undefined : layer.background;
  if (layer.glow !== undefined) s.glow = layer.glow || undefined;
  if (layer.shadow !== undefined) s.shadow = layer.shadow || undefined;
  if (layer.font !== undefined) s.subFont = layer.font;
  if (!s.background) s.accentBar = undefined;
  return s;
}

type Word = { text: string; w: number; hl: boolean };
type Line = { words: Word[]; width: number };

const EDGE = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
const core = (w: string) => w.replace(EDGE, "").toLocaleLowerCase();

function wrap(g: SKRSContext2D, text: string, maxWidth: number, highlight?: string[][]): Line[] {
  const paragraphs = text.split("\n").map((p) => p.split(/\s+/).filter(Boolean));
  const flat = paragraphs.flat();
  const marked = new Set<number>();
  for (const phrase of highlight ?? []) {
    for (let i = 0; i + phrase.length <= flat.length; i++) {
      if (phrase.every((p, k) => core(flat[i + k]!) === p)) for (let k = 0; k < phrase.length; k++) marked.add(i + k);
    }
  }
  const space = g.measureText(" ").width;
  const lines: Line[] = [];
  let idx = 0;
  for (const para of paragraphs) {
    const words = para.map((t) => ({ text: t, w: g.measureText(t).width, hl: marked.has(idx++) }));
    const greedy = (limit: number) => {
      const out: Line[] = [];
      let line: Line = { words: [], width: 0 };
      for (const word of words) {
        const width = line.words.length ? line.width + space + word.w : word.w;
        if (line.words.length && width > limit) {
          out.push(line);
          line = { words: [word], width: word.w };
        } else line = { words: [...line.words, word], width };
      }
      out.push(line);
      return out;
    };
    let best = greedy(maxWidth);
    if (best.length > 1) {
      let lo = Math.max(...words.map((w) => w.w));
      let hi = maxWidth;
      for (let i = 0; i < 14 && hi - lo > 1; i++) {
        const mid = (lo + hi) / 2;
        const tryLines = greedy(mid);
        if (tryLines.length <= best.length) {
          hi = mid;
          best = tryLines;
        } else lo = mid;
      }
    }
    lines.push(...best);
  }
  for (const l of lines) l.width = g.measureText(l.words.map((w) => w.text).join(" ")).width;
  return lines;
}

function lineRuns(g: SKRSContext2D, line: Line, x: number, y: number, font: string, color: string, hlColor: string): Run[] {
  const runs: Run[] = [];
  let start = 0;
  for (let i = 1; i <= line.words.length; i++) {
    if (i < line.words.length && line.words[i]!.hl === line.words[start]!.hl) continue;
    const prefix = line.words.slice(0, start).map((w) => w.text).join(" ");
    const offset = start ? g.measureText(`${prefix} `).width : 0;
    runs.push({
      text: line.words.slice(start, i).map((w) => w.text).join(" "),
      x: x + offset,
      y,
      font,
      color: line.words[start]!.hl ? hlColor : color,
    });
    start = i;
  }
  return runs;
}

function truncate(runs: Run[], chars: number) {
  if (!Number.isFinite(chars)) return runs;
  let left = chars;
  return runs.map((r) => {
    const n = Math.max(0, Math.min(r.text.length, left));
    left -= r.text.length + 1;
    return { ...r, text: [...r.text].slice(0, n).join("") };
  });
}

const ANCHOR: Record<Style["anchor"], [number, number]> = {
  "top-left": [0, 0], top: [0.5, 0], "top-right": [1, 0],
  left: [0, 0.5], center: [0.5, 0.5], right: [1, 0.5],
  "bottom-left": [0, 1], bottom: [0.5, 1], "bottom-right": [1, 1],
};

type Layout = ReturnType<typeof layout>;

function layout(layer: TextLayer, s: Style, W: number, H: number) {
  const px = Math.round(s.size * H);
  const font = fontString(s.font, px);
  const subPx = Math.round(px * s.subScale);
  const subFont = fontString(s.subFont ?? s.font, subPx);
  const pad = s.background ? Math.round(s.padding * H) : 0;
  const stroke = s.outline > 0 ? Math.max(1, Math.round(s.outline * H)) : 0;
  const bar = s.accentBar ? Math.max(3, Math.round(px * 0.16)) : 0;
  const barGap = bar ? Math.round(pad * 0.9) : 0;
  const text = s.uppercase ? layer.text.toLocaleUpperCase() : layer.text;
  const subtext = layer.subtext;
  const highlight = layer.highlight?.words.map((w) => w.split(/\s+/).map(core).filter(Boolean)).filter((p) => p.length);

  const m = createCanvas(8, 8).getContext("2d");
  const innerMax = s.maxWidth * W - 2 * pad - 2 * stroke - bar - barGap;
  m.font = font;
  const lines = wrap(m, text, innerMax, highlight);
  m.font = subFont;
  const subLines = subtext ? wrap(m, subtext, innerMax) : [];

  const lineH = Math.round(px * s.lineHeight);
  const subLineH = Math.round(subPx * 1.3);
  const subGap = subLines.length ? Math.round(px * s.subGap) : 0;
  const quoteH = s.quoteMark ? Math.round(px * 1.15) : 0;
  const blockW = Math.ceil(Math.max(...lines.map((l) => l.width), ...subLines.map((l) => l.width)));
  const w = blockW + 2 * pad + 2 * stroke + bar + barGap;
  const h = quoteH + lineH * lines.length + subGap + subLineH * subLines.length + 2 * pad + 2 * stroke;

  const fx: Fx = { size: px, stroke, outlineColor: s.outlineColor, glow: s.glow, shadow: s.shadow };
  const effects = effectPad(fx);
  const kinds = [s.animateIn, s.animateOut];
  const motion = animPad(kinds, px, w, h);
  const padX = effects + motion.x;
  const padY = effects + motion.y;
  const totalChars = [...lines, ...subLines].reduce((n, l) => n + l.words.map((w) => w.text).join(" ").length + 1, 0);
  return { px, font, subPx, subFont, pad, stroke, bar, barGap, lines, subLines, lineH, subLineH, subGap, quoteH, blockW, w, h, fx, padX, padY, totalChars };
}

function drawRest(L: Layout, s: Style, layer: TextLayer, chars: number): Canvas {
  const canvas = createCanvas(L.w + 2 * L.padX, L.h + 2 * L.padY);
  const g = canvas.getContext("2d");
  const left = L.padX;
  const top = L.padY;

  if (s.background) {
    const r = Math.min(Math.round(s.radius * L.px), L.h / 2, L.w / 2);
    const box = (shift: number) => {
      g.beginPath();
      g.roundRect(left + shift, top, L.w, L.h, r);
      g.fill();
    };
    if (s.shadow) paintShadow(g, s.shadow, L.px, (shift) => {
      g.fillStyle = "#000000";
      box(shift);
    });
    g.fillStyle = rgba(s.background, s.backgroundOpacity);
    box(0);
    if (L.bar) {
      g.save();
      g.beginPath();
      g.roundRect(left, top, L.w, L.h, r);
      g.clip();
      g.fillStyle = s.accentBar!;
      g.fillRect(left, top, L.bar, L.h);
      g.restore();
    }
  }

  const textLeft = left + L.pad + L.stroke + L.bar + L.barGap;
  const alignX = (width: number) =>
    s.textAlign === "left" ? textLeft : s.textAlign === "right" ? textLeft + L.blockW - width : textLeft + (L.blockW - width) / 2;
  const m = createCanvas(8, 8).getContext("2d");
  let y = top + L.pad + L.stroke + L.quoteH;

  if (s.quoteMark) {
    const qPx = Math.round(L.px * 2.4);
    g.font = fontString(FONTS.serif, qPx);
    g.textBaseline = "top";
    g.textAlign = "left";
    const qw = g.measureText("“").width;
    g.fillStyle = s.quoteMark;
    g.fillText("“", alignX(qw), top + L.pad + L.stroke - qPx * 0.1);
  }

  const hl = layer.highlight?.color ?? ACCENT;
  m.font = L.font;
  const runs: Run[] = [];
  for (const line of L.lines) {
    runs.push(...lineRuns(m, line, alignX(line.width), y + L.lineH / 2, L.font, s.color, hl));
    y += L.lineH;
  }
  y += L.subGap;
  m.font = L.subFont;
  const subRuns: Run[] = [];
  for (const line of L.subLines) {
    subRuns.push(...lineRuns(m, line, alignX(line.width), y + L.subLineH / 2, L.subFont, s.subColor, hl));
    y += L.subLineH;
  }
  const visible = truncate([...runs, ...subRuns], chars);
  const noBoxShadow = { shadow: !s.background };
  paintRuns(g, visible.slice(0, runs.length), L.fx, noBoxShadow);
  paintRuns(g, visible.slice(runs.length), { ...L.fx, size: L.subPx, stroke: L.stroke ? Math.max(1, Math.round(L.stroke * 0.7)) : 0 }, noBoxShadow);
  return canvas;
}

function drawFrame(rest: Canvas, st: FrameState, L: Layout): Canvas {
  const canvas = createCanvas(rest.width, rest.height);
  const g = canvas.getContext("2d");
  if (st.alpha <= 0.001 || st.scale <= 0.01 || st.reveal <= 0.001) return canvas;
  g.globalAlpha = st.alpha;
  if (st.blur > 0.3) g.filter = `blur(${st.blur.toFixed(1)}px)`;
  const cx = L.padX + L.w / 2;
  const cy = L.padY + L.h / 2;
  g.translate(cx + st.dx, cy + st.dy);
  g.scale(st.scale, st.scale);
  g.drawImage(rest, -cx, -cy);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.filter = "none";
  g.globalAlpha = 1;
  if (st.reveal < 1) {
    const feather = Math.max(8, L.w * 0.18);
    const span = L.w + 2 * L.padX + feather;
    const edge = st.reveal * span;
    const grad = g.createLinearGradient(edge - feather, 0, edge, 0);
    grad.addColorStop(0, "rgba(0,0,0,1)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    g.globalCompositeOperation = "destination-in";
    g.fillStyle = grad;
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.globalCompositeOperation = "source-over";
  }
  return canvas;
}

export type TextRender = {
  path: string;
  x: number;
  y: number;
  w: number;
  h: number;
  lines: number;
  input: string[];
  animated: boolean;
  frames: number;
  pngs: number;
  fadeIn: number;
  fadeOut: number;
};

export async function renderText(
  layer: TextLayer,
  W: number,
  H: number,
  cacheDir: string,
  opts: { fps?: number; duration?: number } = {},
): Promise<TextRender> {
  const fps = opts.fps ?? 30;
  const duration = opts.duration ?? 5;
  const s = resolveStyle(layer, H > W);
  const L = layout(layer, s, W, H);
  const dir = ensureDir(join(cacheDir, "text"));
  const base = hash("text-v2", layer.text, layer.subtext ?? "", layer.highlight ?? null, s, L.font, L.subFont, L.w, L.h, L.padX, L.padY, W, H);

  const [ax, ay] = ANCHOR[s.anchor];
  const x = Math.round(s.x * W - ax * L.w) - L.padX;
  const y = Math.round(s.y * H - ay * L.h) - L.padY;

  const frames = Math.max(1, Math.round(duration * fps));
  const animIn = s.animateIn === "fade" ? "none" : s.animateIn;
  const animOut = s.animateOut === "fade" ? "none" : s.animateOut;
  const durFor = (kind: Animation) =>
    layer.animDuration ?? (kind === "typewriter" ? Math.min(2.5, Math.max(0.4, L.totalChars * 0.04)) : 0.3);
  let nIn = animIn === "none" ? 0 : Math.max(1, Math.round(durFor(animIn) * fps));
  let nOut = animOut === "none" ? 0 : Math.max(1, Math.round(durFor(animOut) * fps));
  if (nIn + nOut > frames - 1) {
    const k = Math.max(0, frames - 1) / (nIn + nOut);
    nIn = Math.floor(nIn * k);
    nOut = Math.floor(nOut * k);
  }
  const fadeIn = layer.fadeIn > 0 ? layer.fadeIn : s.animateIn === "fade" ? durFor("fade") : 0;
  const fadeOut = layer.fadeOut > 0 ? layer.fadeOut : s.animateOut === "fade" ? durFor("fade") : 0;

  const restKey = hash(base, "rest");
  const restPath = join(dir, `${restKey}.png`);
  let restCanvas: Canvas | undefined;
  const rest = () => (restCanvas ??= drawRest(L, s, layer, Infinity));
  const jobs = new Map<string, () => Canvas>();
  jobs.set(restKey, rest);

  const timeline: { key: string; frames: number }[] = [];
  const push = (key: string, n: number) => {
    if (n <= 0) return;
    const last = timeline[timeline.length - 1];
    if (last && last.key === key) last.frames += n;
    else timeline.push({ key, frames: n });
  };
  const addState = (kind: Animation, phase: "in" | "out", t: number) => {
    const st = animState(kind, phase, t, L.px, L.totalChars);
    const key = hash(base, st);
    if (!jobs.has(key))
      jobs.set(key, kind === "typewriter" ? () => drawRest(L, s, layer, st.chars) : () => drawFrame(rest(), st, L));
    push(key, 1);
  };
  for (let i = 0; i < nIn; i++) addState(animIn, "in", i / nIn);
  push(restKey, frames - nIn - nOut);
  for (let i = 0; i < nOut; i++) addState(animOut, "out", (i + 1) / nOut);

  const paths = new Map([...jobs.keys()].map((k) => [k, join(dir, `${k}.png`)]));
  const pending = [...jobs].filter(([k]) => !existsSync(paths.get(k)!));
  if (pending.some(([k]) => k === restKey)) await Bun.write(restPath, await rest().encode("png"));
  const others = pending.filter(([k]) => k !== restKey);
  for (let i = 0; i < others.length; i += 8) {
    await Promise.all(others.slice(i, i + 8).map(async ([k, draw]) => Bun.write(paths.get(k)!, await draw().encode("png"))));
  }

  const common = { path: restPath, x, y, w: L.w + 2 * L.padX, h: L.h + 2 * L.padY, lines: L.lines.length + L.subLines.length, frames, pngs: jobs.size, fadeIn, fadeOut };
  if (nIn + nOut === 0) {
    return { ...common, animated: false, input: ["-loop", "1", "-framerate", String(fps), "-t", (frames / fps).toFixed(6), "-i", restPath] };
  }

  const quote = (p: string) => `'${p.replace(/'/g, "'\\''")}'`;
  const body = ["ffconcat version 1.0"];
  for (const t of timeline) body.push(`file ${quote(paths.get(t.key)!)}`, `duration ${(t.frames / fps).toFixed(6)}`);
  body.push(`file ${quote(paths.get(timeline[timeline.length - 1]!.key)!)}`);
  const text = body.join("\n") + "\n";
  const list = join(dir, `${hash(text)}.ffconcat`);
  if (!existsSync(list)) await Bun.write(list, text);
  return { ...common, animated: true, input: ["-f", "concat", "-safe", "0", "-i", list] };
}


