import type { SKRSContext2D } from "@napi-rs/canvas";
import type { GlowEffect, ShadowEffect } from "./schema";

export type Run = { text: string; x: number; y: number; font: string; color: string };
export type Fx = { size: number; stroke: number; outlineColor: string; glow?: GlowEffect; shadow?: ShadowEffect };

const OFFSCREEN = 20000;

export function rgba(hex: string, alpha: number) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

export function mix(a: string, b: string, t: number) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return `#${pa.map((v, i) => Math.round(v + (pb[i]! - v) * t).toString(16).padStart(2, "0")).join("")}`;
}

function glowPasses(glow: GlowEffect, size: number) {
  const r = glow.radius * size;
  const s = glow.strength;
  return [
    { blur: r * 2.6, alpha: 0.6 * s },
    { blur: r * 2.2, alpha: 0.6 * s },
    { blur: r, alpha: 0.75 * s },
    { blur: r * 0.4, alpha: 0.9 * s },
    { blur: Math.max(1, r * 0.12), alpha: s },
  ];
}

export function effectPad(fx: Fx) {
  const glow = fx.glow ? fx.glow.radius * fx.size * 3.4 : 0;
  const shadow = fx.shadow
    ? fx.shadow.blur * fx.size * 1.6 + Math.max(Math.abs(fx.shadow.x), Math.abs(fx.shadow.y)) * fx.size
    : 0;
  return Math.ceil(Math.max(glow, shadow) + fx.stroke + 2);
}

export function shadowOnly(g: SKRSContext2D, color: string, blur: number, dx: number, dy: number, draw: (shift: number) => void) {
  g.save();
  g.shadowColor = color;
  g.shadowBlur = blur;
  g.shadowOffsetX = OFFSCREEN + dx;
  g.shadowOffsetY = dy;
  draw(-OFFSCREEN);
  g.restore();
}

function silhouette(g: SKRSContext2D, runs: Run[], fx: Fx, color: string, shift: number) {
  g.fillStyle = color;
  g.strokeStyle = color;
  g.lineWidth = fx.stroke * 2;
  for (const r of runs) {
    g.font = r.font;
    if (fx.stroke) g.strokeText(r.text, r.x + shift, r.y);
    g.fillText(r.text, r.x + shift, r.y);
  }
}

export function paintShadow(g: SKRSContext2D, shadow: ShadowEffect, size: number, draw: (shift: number) => void) {
  shadowOnly(g, rgba(shadow.color, shadow.opacity), shadow.blur * size, shadow.x * size, shadow.y * size, draw);
}

export function paintRuns(g: SKRSContext2D, runs: Run[], fx: Fx, opts: { shadow?: boolean } = {}) {
  const live = runs.filter((r) => r.text.length);
  if (!live.length) return;
  g.textBaseline = "middle";
  g.textAlign = "left";
  g.lineJoin = "round";
  if (fx.shadow && opts.shadow !== false) paintShadow(g, fx.shadow, fx.size, (shift) => silhouette(g, live, fx, "#000000", shift));
  if (fx.glow) {
    const color = fx.glow.color;
    for (const p of glowPasses(fx.glow, fx.size)) shadowOnly(g, rgba(color, p.alpha), p.blur, 0, 0, (shift) => silhouette(g, live, fx, color, shift));
  }
  if (fx.stroke) {
    g.strokeStyle = fx.outlineColor;
    g.lineWidth = fx.stroke * 2;
    for (const r of live) {
      g.font = r.font;
      g.strokeText(r.text, r.x, r.y);
    }
  }
  for (const r of live) {
    g.font = r.font;
    g.fillStyle = r.color;
    g.fillText(r.text, r.x, r.y);
  }
}

export type Animation = "none" | "fade" | "pop" | "slide-up" | "slide-down" | "slide-left" | "slide-right" | "typewriter" | "blur-in" | "wipe";

export type FrameState = { alpha: number; scale: number; dx: number; dy: number; blur: number; reveal: number; chars: number };

export const REST: FrameState = { alpha: 1, scale: 1, dx: 0, dy: 0, blur: 0, reveal: 1, chars: Infinity };

const easeOut = (t: number) => 1 - (1 - t) ** 3;
const easeOutBack = (t: number) => {
  const c1 = 1.9;
  const c3 = c1 + 1;
  return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
};
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));

const SLIDES: Record<string, [number, number]> = {
  "slide-up": [0, -1],
  "slide-down": [0, 1],
  "slide-left": [-1, 0],
  "slide-right": [1, 0],
};

export const POP_FROM = 0.55;
export const POP_PEAK = 1.09;
export const BLUR_MAX = 0.35;
export const slideDistance = (size: number) => Math.round(size * 1.1);

export function animState(kind: Animation, phase: "in" | "out", t: number, size: number, totalChars: number): FrameState {
  const q = clamp01(phase === "in" ? t : 1 - t);
  const e = easeOut(q);
  switch (kind) {
    case "none":
      return REST;
    case "fade":
      return { ...REST, alpha: q };
    case "pop":
      return { ...REST, alpha: clamp01(q * 2.5), scale: POP_FROM + (1 - POP_FROM) * easeOutBack(q) };
    case "typewriter":
      return { ...REST, chars: Math.round(totalChars * q) };
    case "blur-in":
      return { ...REST, alpha: clamp01(q * 1.6), blur: (1 - e) * BLUR_MAX * size };
    case "wipe":
      return { ...REST, reveal: e };
    default: {
      const [dirX, dirY] = SLIDES[kind]!;
      const sign = phase === "in" ? -1 : 1;
      const d = slideDistance(size) * (1 - e);
      return { ...REST, alpha: clamp01(q * 1.4), dx: sign * dirX * d, dy: sign * dirY * d };
    }
  }
}

export function animPad(kinds: Animation[], size: number, w: number, h: number) {
  let x = 0;
  let y = 0;
  for (const k of kinds) {
    if (k === "pop") {
      x = Math.max(x, ((POP_PEAK - 1) / 2) * w + 2);
      y = Math.max(y, ((POP_PEAK - 1) / 2) * h + 2);
    } else if (k === "blur-in") {
      x = Math.max(x, BLUR_MAX * size * 2);
      y = Math.max(y, BLUR_MAX * size * 2);
    } else if (k === "slide-left" || k === "slide-right") x = Math.max(x, slideDistance(size));
    else if (k === "slide-up" || k === "slide-down") y = Math.max(y, slideDistance(size));
  }
  return { x: Math.ceil(x), y: Math.ceil(y) };
}
