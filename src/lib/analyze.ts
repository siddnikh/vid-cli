import { join } from "node:path";
import { ensureKeyed } from "./key";
import { probeCached, type Loaded } from "./project";
import { FORMATS, type SubjectLayer } from "./schema";
import { run, VidError } from "./utils";

const SAMPLE_FPS = 4;
const GRID_W = 72;

type Bbox = { x: number; y: number; w: number; h: number };
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const roundBox = (b: Bbox): Bbox => ({ x: r3(b.x), y: r3(b.y), w: r3(b.w), h: r3(b.h) });

function frameStats(buf: Uint8Array, gw: number, gh: number) {
  let minX = gw, minY = gh, maxX = -1, maxY = -1, opaque = 0, partial = 0, edge = 0;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const a = buf[y * gw + x]!;
      if (a > 24 && a < 232) partial++;
      if (a < 128) continue;
      opaque++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (y === 0 || x === 0 || x === gw - 1) edge++;
    }
  }
  const bbox = maxX < 0 ? undefined : { x: minX / gw, y: minY / gh, w: (maxX - minX + 1) / gw, h: (maxY - minY + 1) / gh };
  let headX: number | undefined;
  if (bbox) {
    const band = minY + Math.max(2, Math.round((maxY - minY + 1) * 0.18));
    let sum = 0, cnt = 0;
    for (let y = minY; y < band; y++) for (let x = 0; x < gw; x++) if (buf[y * gw + x]! >= 128) { sum += x; cnt++; }
    if (cnt) headX = (sum / cnt + 0.5) / gw;
  }
  return { bbox, headX, coverage: opaque / (gw * gh), partial: partial / (gw * gh), edgeTouch: edge / (2 * gh + gw) };
}

function toCanvas(b: Bbox, layer: SubjectLayer, srcW: number, srcH: number, W: number, H: number): Bbox {
  const bw = layer.box.w * W, bh = layer.box.h * H;
  const s = layer.fit === "contain" ? Math.min(bw / srcW, bh / srcH) : Math.max(bw / srcW, bh / srcH);
  const pw = srcW * s, ph = srcH * s;
  const ax = { left: 0, center: 0.5, right: 1 }[layer.align.x];
  const ay = { top: 0, center: 0.5, bottom: 1 }[layer.align.y];
  const ox = layer.box.x * W + (bw - pw) * ax;
  const oy = layer.box.y * H + (bh - ph) * ay;
  const x0 = Math.max(0, (ox + b.x * pw) / W), y0 = Math.max(0, (oy + b.y * ph) / H);
  const x1 = Math.min(1, (ox + (b.x + b.w) * pw) / W), y1 = Math.min(1, (oy + (b.y + b.h) * ph) / H);
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

export async function analyzeSubject(loaded: Loaded, layer: SubjectLayer, srcPath: string) {
  const info = await probeCached(srcPath);
  if (!info.video) throw new VidError(`${layer.src} has no video`);
  const keyed = await ensureKeyed(loaded.dir, srcPath, layer, loaded.project.format, "preview");
  const gw = GRID_W;
  const gh = Math.round((GRID_W * info.video.displayHeight) / info.video.displayWidth);
  const res = await run([
    "ffmpeg", "-hide_banner", "-loglevel", "error", "-i", keyed.path,
    "-vf", `fps=${SAMPLE_FPS},alphaextract,scale=${gw}:${gh}:flags=area`,
    "-f", "rawvideo", "-pix_fmt", "gray", "-",
  ]);
  if (res.code !== 0) throw new VidError(`alpha analysis failed: ${res.stderr.trim()}`);
  const frameSize = gw * gh;
  const frames = Math.floor(res.stdout.length / frameSize);
  const samples: ({ t: number } & ReturnType<typeof frameStats>)[] = [];
  for (let i = 0; i < frames; i++) {
    samples.push({ t: i / SAMPLE_FPS, ...frameStats(res.stdout.subarray(i * frameSize, (i + 1) * frameSize), gw, gh) });
  }
  const seen = samples.filter((s) => s.bbox);
  if (!seen.length)
    throw new VidError("no subject found after keying: the whole frame became transparent", "lower key.similarity, or check key.color with \"vid keytest\"");

  const union = seen.reduce(
    (u, s) => {
      const b = s.bbox!;
      return { x0: Math.min(u.x0, b.x), y0: Math.min(u.y0, b.y), x1: Math.max(u.x1, b.x + b.w), y1: Math.max(u.y1, b.y + b.h) };
    },
    { x0: 1, y0: 1, x1: 0, y1: 0 },
  );
  const unionBox = { x: union.x0, y: union.y0, w: union.x1 - union.x0, h: union.y1 - union.y0 };
  const avg = (f: (s: (typeof samples)[number]) => number) => samples.reduce((a, s) => a + f(s), 0) / samples.length;

  const { width: W, height: H } = FORMATS[loaded.project.format];
  const canvasUnion = toCanvas(unionBox, layer, info.video.displayWidth, info.video.displayHeight, W, H);
  const margin = 0.03;
  const free = [
    { name: "left", x: 0, y: 0, w: canvasUnion.x - margin, h: 1 },
    { name: "right", x: canvasUnion.x + canvasUnion.w + margin, y: 0, w: 1 - (canvasUnion.x + canvasUnion.w + margin), h: 1 },
    { name: "above", x: 0, y: 0, w: 1, h: canvasUnion.y - margin },
  ]
    .filter((r) => r.w > 0.12 && r.h > 0.08)
    .map((r) => ({ name: r.name, box: roundBox(r), areaPct: Math.round(r.w * r.h * 100) }));

  const partial = avg((s) => s.partial);
  const edgeTouch = avg((s) => s.edgeTouch);
  const warnings: string[] = [];
  if (edgeTouch > 0.05)
    warnings.push("opaque pixels touch the top or side edges of the frame: probably unkeyed screen edges or room; set key.crop to trim them");
  if (partial > 0.04) warnings.push("many semi-transparent pixels: noisy key; raise key.similarity slightly or improve screen lighting");
  if (avg((s) => s.coverage) > 0.7) warnings.push("subject covers over 70% of the frame: key may be missing large parts of the screen; check key.color");

  return {
    layer: layer.id,
    keyColor: keyed.color,
    sampleFps: SAMPLE_FPS,
    sourceFrame: { union: roundBox(unionBox), note: "fractions of the source video frame" },
    canvas: {
      union: roundBox(canvasUnion),
      headTop: r3(canvasUnion.y),
      freeRegions: free,
      note: "fractions of the output canvas; freeRegions boxes can be pasted into a layer's box field",
    },
    key: { avgCoverage: r3(avg((s) => s.coverage)), avgPartialEdge: r3(partial), edgeTouch: r3(edgeTouch), warnings },
    track: samples.filter((_, i) => i % 2 === 0).map((s) => ({ t: s.t, bbox: s.bbox && roundBox(s.bbox) })),
    headTrack: samples.map((s) => ({ t: s.t, x: s.headX === undefined ? undefined : r3(s.headX) })),
    trackFile: join(loaded.dir, ".cache", `track-${layer.id}.json`),
  };
}
