import { existsSync, renameSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { ffmpeg, hasFilter, probe } from "./ffmpeg";
import { detectKeyColor } from "./key";
import { ensureDir, VidError } from "./utils";

const HDR_TO_SDR = "format=p010le,hwupload,scale_vt=color_matrix=bt709:color_primaries=bt709:color_transfer=bt709,hwdownload,format=p010le";
const HDR_INPUT = ["-init_hw_device", "videotoolbox=vt", "-filter_hw_device", "vt", "-hwaccel", "videotoolbox"];

function targetFps(source: number) {
  for (const f of [24, 25, 30, 60]) if (Math.abs(source - f) < 1.5) return f;
  return source > 45 ? 60 : 30;
}

export async function ingest(projectDir: string, input: string, opts: { name?: string; fps?: number; force?: boolean }) {
  if (!existsSync(input)) throw new VidError(`file not found: ${input}`);
  const info = await probe(input);
  if (!info.video) throw new VidError(`${input} has no video stream`);
  const name = opts.name ?? basename(input, extname(input)).toLowerCase().replace(/[^a-z0-9-_]+/g, "-");
  const mediaDir = ensureDir(join(projectDir, "media"));
  const out = join(mediaDir, `${name}.mov`);
  const rel = `media/${name}.mov`;
  if (existsSync(out) && !opts.force)
    throw new VidError(`${rel} already exists`, "pass --name to import under another name, or --force to replace it");

  const fps = opts.fps ?? targetFps(info.video.fps);
  const filters: string[] = [];
  if (info.video.hdr) {
    if (!(await hasFilter("scale_vt")))
      throw new VidError("footage is HDR but this ffmpeg has no scale_vt filter to convert it", "turn off HDR Video in iPhone Settings > Camera > Record Video");
    filters.push(HDR_TO_SDR);
  }
  filters.push(`fps=${fps}`, "format=yuv420p");

  const tmp = join(mediaDir, `${name}.partial.mov`);
  const started = performance.now();
  await ffmpeg([
    ...(info.video.hdr ? HDR_INPUT : []),
    "-i", input,
    "-map", "0:v:0", "-map", "0:a:0?",
    "-vf", filters.join(","),
    "-fps_mode", "cfr",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "12", "-g", String(Math.round(fps / 2)), "-bf", "0",
    "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
    "-c:a", "pcm_s16le", "-ar", "48000",
    "-f", "mov", tmp,
  ]);
  renameSync(tmp, out);
  const after = await probe(out);
  let key: Awaited<ReturnType<typeof detectKeyColor>> | { error: string };
  try {
    key = await detectKeyColor(out, Math.min(1, after.duration / 2));
  } catch (e) {
    key = { error: (e as Error).message };
  }
  return {
    src: rel,
    path: out,
    seconds: Number(((performance.now() - started) / 1000).toFixed(1)),
    source: {
      width: info.video.displayWidth,
      height: info.video.displayHeight,
      fps: Number(info.video.fps.toFixed(3)),
      variableFrameRate: info.video.variableFrameRate,
      hdr: info.video.hdr,
      transfer: info.video.transfer,
      codec: info.video.codec,
      rotation: info.video.rotation,
    },
    output: { width: after.video!.width, height: after.video!.height, fps, duration: Number(after.duration.toFixed(3)), audio: !!after.audio },
    detectedKey: key,
  };
}
