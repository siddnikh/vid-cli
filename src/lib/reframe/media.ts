import { VidError } from "../utils";

// Kept identical to src/lib/ingest.ts, which does not export them.
export const HDR_TO_SDR = "format=p010le,hwupload,scale_vt=color_matrix=bt709:color_primaries=bt709:color_transfer=bt709,hwdownload,format=p010le";
export const HDR_INPUT = ["-init_hw_device", "videotoolbox=vt", "-filter_hw_device", "vt", "-hwaccel", "videotoolbox"];

export function targetFps(source: number) {
  for (const f of [24, 25, 30, 60]) if (Math.abs(source - f) < 1.5) return f;
  return source > 45 ? 60 : 30;
}

export function filterPath(path: string) {
  if (/['\n]/.test(path)) throw new VidError(`path can't be used in an ffmpeg filter: ${path}`, "set TMPDIR to a folder without quotes in its name");
  return `'${path}'`;
}

export const round = (n: number, digits = 3) => Number(n.toFixed(digits));
