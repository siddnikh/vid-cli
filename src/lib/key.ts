import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { ffmpeg } from "./ffmpeg";
import { probeCached } from "./project";
import { FORMATS, PREVIEW_SCALE, type KeySettings, type Project, type SubjectLayer } from "./schema";
import { ensureDir, even, fileFingerprint, hash, run, VidError } from "./utils";

export type Quality = "preview" | "final";

export async function detectKeyColor(path: string, at = 1) {
  const res = await run([
    "ffmpeg", "-hide_banner", "-loglevel", "error", "-ss", String(at), "-i", path,
    "-frames:v", "1", "-vf", "scale=64:64", "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
  ]);
  if (res.code !== 0 || res.stdout.length < 64 * 64 * 3) throw new VidError(`could not sample a frame from ${path}`);
  const px: [number, number, number][] = [];
  for (let i = 0; i + 2 < 64 * 64 * 3; i += 3) px.push([res.stdout[i]!, res.stdout[i + 1]!, res.stdout[i + 2]!]);
  const green = px.filter(([r, g, b]) => g > r * 1.15 && g > b * 1.15);
  const blue = px.filter(([r, g, b]) => b > r * 1.15 && b > g * 1.15);
  const isGreen = green.length >= blue.length;
  const pool = isGreen ? green : blue;
  if (pool.length < px.length * 0.25)
    throw new VidError(
      "could not find a green or blue screen filling at least a quarter of the frame",
      'set key.color to a #rrggbb value manually, or check the footage with "vid keytest"',
    );
  const strength = ([r, g, b]: [number, number, number]) => (isGreen ? g - Math.max(r, b) : b - Math.max(r, g));
  const lit = [...pool].sort((a, b) => strength(b) - strength(a)).slice(0, Math.max(1, Math.ceil(pool.length / 3)));
  const median = (ch: number) => lit.map((p) => p[ch]!).sort((a, b) => a - b)[Math.floor(lit.length / 2)]!;
  const hex = `#${[median(0), median(1), median(2)].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
  return { color: hex, screen: isGreen ? "green" : "blue", coverage: Number((pool.length / px.length).toFixed(3)) };
}

export async function resolveKeyColor(path: string, key: KeySettings) {
  return key.color === "auto" ? (await detectKeyColor(path)).color : key.color;
}

export function keyFilter(key: KeySettings, color: string, width: number, height: number) {
  const [g, b] = [3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)) as [number, number];
  const spill = b > g ? "blue" : "green";
  const parts = [
    `chromakey=0x${color.slice(1)}:${key.similarity}:${key.blend}`,
    "format=gbrap",
    `despill=type=${spill}:mix=${key.despill}:expand=0`,
  ];
  if (key.clipBlack > 0 || key.clipWhite < 1) {
    const lo = Math.round(key.clipBlack * 255);
    const hi = Math.round(key.clipWhite * 255);
    parts.push(`lutrgb=a='clip((val-${lo})*255/${hi - lo},0,255)'`);
  }
  if (key.choke > 0) {
    parts.push(`split[kc][ka];[ka]alphaextract,${Array(key.choke).fill("erosion").join(",")}[km];[kc][km]alphamerge`);
  }
  const { left, right, top, bottom } = key.crop;
  if (left + right + top + bottom > 0) {
    const cw = even(width * (1 - left - right));
    const ch = even(height * (1 - top - bottom));
    const cx = even(width * left);
    const cy = even(height * top);
    parts.push(`crop=${cw}:${ch}:${cx}:${cy}`, `pad=${width}:${height}:${cx}:${cy}:color=black@0`);
  }
  return parts.join(",");
}

export function keySize(layer: SubjectLayer, format: Project["format"], srcW: number, srcH: number, quality: Quality) {
  const canvas = FORMATS[format];
  const bw = layer.box.w * canvas.width;
  const bh = layer.box.h * canvas.height;
  const fit = layer.fit === "contain" ? Math.min(bw / srcW, bh / srcH) : Math.max(bw / srcW, bh / srcH);
  const scale = Math.min(1, fit) * (quality === "preview" ? PREVIEW_SCALE : 1);
  return { w: even(srcW * scale), h: even(srcH * scale) };
}

export async function ensureKeyed(projectDir: string, src: string, layer: SubjectLayer, format: Project["format"], quality: Quality) {
  const info = await probeCached(src);
  if (!info.video) throw new VidError(`${src} has no video stream`);
  const { key } = layer;
  const color = await resolveKeyColor(src, key);
  const { w, h } = keySize(layer, format, info.video.displayWidth, info.video.displayHeight, quality);
  const id = hash(await fileFingerprint(src), key, color, w, h);
  const dir = ensureDir(join(projectDir, ".cache", "keyed"));
  const out = join(dir, `${id}.mov`);
  if (existsSync(out)) return { path: out, color, cached: true };
  const tmp = join(dir, `${id}.partial.mov`);
  const started = performance.now();
  await ffmpeg([
    "-i", src,
    "-filter_complex", `[0:v]scale=${w}:${h},${keyFilter(key, color, w, h)},format=yuva444p10le[v]`,
    "-map", "[v]", "-an",
    "-c:v", "prores_ks", "-profile:v", "4", "-vendor", "apl0", "-qscale:v", quality === "preview" ? "11" : "4",
    "-f", "mov", tmp,
  ]);
  renameSync(tmp, out);
  return { path: out, color, cached: false, seconds: (performance.now() - started) / 1000 };
}
