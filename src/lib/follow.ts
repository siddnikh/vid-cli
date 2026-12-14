import { existsSync } from "node:fs";
import { join } from "node:path";
import { analyzeSubject } from "./analyze";
import type { Loaded } from "./project";
import { smoothParams, solveAxis } from "./reframe/camera";
import type { SubjectLayer } from "./schema";
import { ensureDir, even, fileFingerprint, hash } from "./utils";

type TrackSample = { t: number; x?: number };

const ALIGN_Y = { top: 0, center: 0.5, bottom: 1 } as const;

async function subjectTrack(loaded: Loaded, layer: SubjectLayer, srcPath: string): Promise<TrackSample[]> {
  const id = hash(await fileFingerprint(srcPath), layer.key);
  const file = join(ensureDir(join(loaded.dir, ".cache")), `follow2-${id}.json`);
  if (existsSync(file)) return Bun.file(file).json();
  const result = await analyzeSubject(loaded, layer, srcPath);
  await Bun.write(file, JSON.stringify(result.headTrack));
  return result.headTrack;
}

export async function followCrop(opts: {
  loaded: Loaded;
  layer: SubjectLayer;
  srcPath: string;
  clips: { in: number; out: number }[];
  keyedW: number;
  keyedH: number;
  W: number;
  H: number;
  fps: number;
  label: string;
  flags: string;
}) {
  const { loaded, layer, srcPath, clips, keyedW, keyedH, W, H, fps, label, flags } = opts;
  const bw = even(layer.box.w * W);
  const bh = even(layer.box.h * H);
  const s = Math.max(bw / keyedW, bh / keyedH);
  const sw = Math.max(bw, even(keyedW * s));
  const sh = Math.max(bh, even(keyedH * s));
  const maxX = sw - bw;
  const y = Math.round((sh - bh) * ALIGN_Y[layer.align.y]);

  const track = await subjectTrack(loaded, layer, srcPath);
  const times: number[] = [];
  const values: (number | undefined)[] = [];
  let offset = 0;
  for (const c of clips) {
    for (const sample of track) {
      if (sample.t < c.in || sample.t >= c.out) continue;
      times.push(offset + sample.t - c.in);
      values.push(sample.x === undefined ? undefined : sample.x * sw - bw / 2);
    }
    offset += c.out - c.in;
  }
  const frames = Math.max(1, Math.round(offset * fps));
  const path =
    solveAxis({
      times,
      values,
      firstFrame: 0,
      lastFrame: frames,
      fps,
      size: bw,
      lo: 0,
      hi: maxX,
      params: smoothParams(layer.follow?.smooth ?? 0.6),
    }) ?? Array(frames).fill(maxX / 2);

  const lines: string[] = [];
  let last = -1;
  path.forEach((x, i) => {
    const px = Math.round(x);
    if (px === last) return;
    lines.push(`${(i / fps).toFixed(4)} crop@${label} x ${px};`);
    last = px;
  });
  const cmdFile = join(ensureDir(join(loaded.dir, ".cache", "follow")), `${hash(lines)}.cmd`);
  await Bun.write(cmdFile, lines.join("\n") + "\n");
  const first = Math.round(path[0] ?? maxX / 2);
  return {
    filter: `scale=${sw}:${sh}:flags=${flags},sendcmd=f='${cmdFile}',crop@${label}=w=${bw}:h=${bh}:x=${first}:y=${y}:exact=1`,
    x: String(Math.round(layer.box.x * W)),
    y: String(Math.round(layer.box.y * H)),
    panPx: Math.round(Math.max(...path) - Math.min(...path)),
  };
}
