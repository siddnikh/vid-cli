import { run, VidError } from "./utils";

export type Probe = {
  duration: number;
  video?: {
    width: number;
    height: number;
    displayWidth: number;
    displayHeight: number;
    fps: number;
    variableFrameRate: boolean;
    codec: string;
    pixFmt: string;
    transfer?: string;
    hdr: boolean;
    rotation: number;
    hasAlpha: boolean;
  };
  audio?: { codec: string; sampleRate: number; channels: number };
};

const HDR_TRANSFERS = new Set(["arib-std-b67", "smpte2084"]);

function ratio(r?: string) {
  if (!r) return 0;
  const [n, d] = r.split("/").map(Number);
  return d ? n! / d : n!;
}

export async function probe(path: string): Promise<Probe> {
  const res = await run(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path]);
  if (res.code !== 0) throw new VidError(`ffprobe failed on ${path}: ${res.stderr.trim()}`);
  const data = JSON.parse(res.stdout.toString());
  const v = data.streams.find((s: any) => s.codec_type === "video" && !s.disposition?.attached_pic);
  const a = data.streams.find((s: any) => s.codec_type === "audio");
  const rotation = Number(
    v?.side_data_list?.find((d: any) => d.rotation !== undefined)?.rotation ?? v?.tags?.rotate ?? 0,
  );
  const sideways = Math.abs(rotation) % 180 === 90;
  const avg = ratio(v?.avg_frame_rate);
  const nominal = ratio(v?.r_frame_rate);
  return {
    duration: Number(data.format?.duration ?? v?.duration ?? 0),
    video: v && {
      width: v.width,
      height: v.height,
      displayWidth: sideways ? v.height : v.width,
      displayHeight: sideways ? v.width : v.height,
      fps: avg || nominal,
      variableFrameRate: avg > 0 && nominal > 0 && Math.abs(avg - nominal) > 0.01,
      codec: v.codec_name,
      pixFmt: v.pix_fmt,
      transfer: v.color_transfer,
      hdr: HDR_TRANSFERS.has(v.color_transfer),
      rotation,
      hasAlpha: /a/.test(v.pix_fmt?.replace(/^(gray|nv|p0)/, "") ?? "") || v.tags?.alpha_mode === "1",
    },
    audio: a && { codec: a.codec_name, sampleRate: Number(a.sample_rate), channels: a.channels },
  };
}

export async function ffmpeg(args: string[]) {
  const res = await run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...args]);
  if (res.code !== 0) {
    const tail = res.stderr.trim().split("\n").slice(-8).join("\n");
    throw new VidError(`ffmpeg failed:\n${tail}`, "if a filter is missing, run \"vid doctor\"");
  }
  return res;
}

let encoderCache: string | undefined;
export async function hasEncoder(name: string) {
  encoderCache ??= (await run(["ffmpeg", "-hide_banner", "-encoders"])).stdout.toString();
  return new RegExp(`\\s${name}\\s`).test(encoderCache);
}

let filterCache: string | undefined;
export async function hasFilter(name: string) {
  filterCache ??= (await run(["ffmpeg", "-hide_banner", "-filters"])).stdout.toString();
  return new RegExp(`\\s${name}\\s`).test(filterCache);
}
