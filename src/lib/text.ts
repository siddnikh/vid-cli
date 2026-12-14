import { existsSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, GlobalFonts, type SKRSContext2D } from "@napi-rs/canvas";
import type { Layer } from "./schema";
import { ensureDir, hash, VidError } from "./utils";

type TextLayer = Extract<Layer, { type: "text" }>;

const registered = new Map<string, string>();
export function fontFamily(path: string) {
  if (!registered.has(path)) {
    if (!existsSync(path)) throw new VidError(`font not found: ${path}`, "use an absolute .ttf/.otf path, e.g. from \"vid assets --type font\"");
    const family = `vidfont-${hash(path)}`;
    if (!GlobalFonts.registerFromPath(path, family)) throw new VidError(`could not load font: ${path}`);
    registered.set(path, family);
  }
  return registered.get(path)!;
}

function wrap(ctx: SKRSContext2D, text: string, maxWidth: number) {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(candidate).width > maxWidth) {
        lines.push(line);
        line = word;
      } else line = candidate;
    }
    lines.push(line);
  }
  return lines;
}

export async function renderText(layer: TextLayer, W: number, H: number, cacheDir: string) {
  const size = Math.round(layer.size * H);
  const pad = layer.background ? Math.round(layer.padding * H) : 0;
  const stroke = layer.outline > 0 ? Math.max(1, Math.round(layer.outline * H)) : 0;
  const family = fontFamily(layer.font);
  const id = hash(layer.text, layer.font, size, pad, stroke, layer.color, layer.outlineColor, layer.background, layer.maxWidth, layer.textAlign, W);
  const path = join(ensureDir(join(cacheDir, "text")), `${id}.png`);

  const measure = createCanvas(8, 8).getContext("2d");
  measure.font = `${size}px ${family}`;
  const lines = wrap(measure, layer.text, layer.maxWidth * W - 2 * pad);
  const lineHeight = Math.round(size * 1.2);
  const textW = Math.ceil(Math.max(...lines.map((l) => measure.measureText(l).width)));
  const w = textW + 2 * pad + 2 * stroke;
  const h = lineHeight * lines.length + 2 * pad + 2 * stroke;

  if (!existsSync(path)) {
    const canvas = createCanvas(w, h);
    const ctx = canvas.getContext("2d");
    if (layer.background) {
      ctx.fillStyle = layer.background;
      ctx.beginPath();
      ctx.roundRect(0, 0, w, h, Math.round(layer.radius * size));
      ctx.fill();
    }
    ctx.font = `${size}px ${family}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = layer.textAlign;
    ctx.lineJoin = "round";
    const x = layer.textAlign === "left" ? pad + stroke : layer.textAlign === "right" ? w - pad - stroke : w / 2;
    lines.forEach((line, i) => {
      const y = pad + stroke + lineHeight * i + lineHeight / 2;
      if (stroke) {
        ctx.strokeStyle = layer.outlineColor;
        ctx.lineWidth = stroke * 2;
        ctx.strokeText(line, x, y);
      }
      ctx.fillStyle = layer.color;
      ctx.fillText(line, x, y);
    });
    await Bun.write(path, await canvas.encode("png"));
  }

  const px = layer.x * W;
  const py = layer.y * H;
  const x = Math.round(layer.anchor === "top-left" ? px : px - w / 2);
  const y = Math.round(layer.anchor === "center" ? py - h / 2 : layer.anchor === "bottom" ? py - h : py);
  return { path, x, y, w, h, lines: lines.length };
}
