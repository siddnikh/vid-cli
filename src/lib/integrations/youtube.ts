import { existsSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { getEnv } from "../config";
import { ffmpeg, probe } from "../ffmpeg";
import { ensureDir, run, VidError } from "../utils";

const INSTALL_HINT = 'install yt-dlp with "uv tool install yt-dlp" or "brew install yt-dlp", or set VID_YTDLP_BIN to its path';

export const RIGHTS_NOTICE =
  "You must have the rights to reuse this clip (your own video, a licence such as Creative Commons, or a fair use you can defend). Downloading may be against YouTube's Terms of Service; check before publishing.";

export function ytDlpBin() {
  const fromEnv = getEnv("VID_YTDLP_BIN");
  if (fromEnv) {
    if (!existsSync(fromEnv)) throw new VidError(`VID_YTDLP_BIN points to a missing file: ${fromEnv}`, INSTALL_HINT);
    return fromEnv;
  }
  const onPath = Bun.which("yt-dlp");
  if (onPath) return onPath;
  const local = join(homedir(), ".local", "bin", "yt-dlp");
  if (existsSync(local)) return local;
  throw new VidError("yt-dlp is not installed", INSTALL_HINT);
}

function ytDlpError(stderr: string) {
  const lines = stderr.trim().split("\n");
  const errors = lines.filter((l) => l.startsWith("ERROR"));
  const message = (errors.length ? errors : lines.slice(-3)).join(" ").slice(0, 600);
  const hint = /Sign in to confirm|bot/i.test(message)
    ? "YouTube is asking yt-dlp to sign in (bot check): retry later, or pass browser cookies with VID_YTDLP_BIN pointing at a wrapper that adds --cookies-from-browser"
    : /Private video|unavailable|removed/i.test(message)
      ? "the video is private, removed or region-locked: pick another result"
      : /HTTP Error 403|nsig|challenge|JavaScript/i.test(message)
        ? "update yt-dlp (\"uv tool upgrade yt-dlp\" or \"brew upgrade yt-dlp\"), or install deno (\"brew install deno\"), which yt-dlp uses by default to solve YouTube JavaScript challenges"
        : "check the url and network; update yt-dlp if this keeps happening";
  return new VidError(`yt-dlp failed: ${message}`, hint);
}

const warningsOf = (stderr: string) =>
  [...new Set(stderr.split("\n").filter((l) => l.startsWith("WARNING")).map((l) => l.replace(/^WARNING:\s*/, "").slice(0, 600)))];

export async function searchYouTube(query: string, count: number) {
  const bin = ytDlpBin();
  const res = await run([bin, "--flat-playlist", "--dump-json", "--no-progress", `ytsearch${count}:${query}`]);
  if (res.code !== 0) throw ytDlpError(res.stderr);
  const results = res.stdout
    .toString()
    .split("\n")
    .filter((l) => l.trim().startsWith("{"))
    .map((l, i) => {
      const v = JSON.parse(l);
      return {
        index: i + 1,
        id: v.id as string,
        title: v.title as string,
        channel: (v.channel ?? v.uploader ?? null) as string | null,
        duration: typeof v.duration === "number" ? v.duration : null,
        url: (v.webpage_url ?? v.url ?? `https://www.youtube.com/watch?v=${v.id}`) as string,
        viewCount: typeof v.view_count === "number" ? v.view_count : undefined,
      };
    });
  return { results, warnings: warningsOf(res.stderr) };
}

export type ClipOptions = { url: string; from: number; to: number; maxHeight: number; fps: number; outPath: string };

export async function clipYouTube(o: ClipOptions) {
  const bin = ytDlpBin();
  const ffmpegPath = Bun.which("ffmpeg");
  const work = mkdtempSync(join(tmpdir(), "vid-yt-"));
  try {
    const h = o.maxHeight;
    const started = performance.now();
    const res = await run([
      bin,
      "--no-playlist", "--no-progress", "--no-simulate", "--quiet",
      "--print", "after_move:%()j",
      "-f", `bv*[height<=${h}][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=${h}]+ba/b[height<=${h}]/b`,
      "--merge-output-format", "mp4",
      "--download-sections", `*${o.from}-${o.to}`,
      "--force-keyframes-at-cuts",
      ...(ffmpegPath ? ["--ffmpeg-location", ffmpegPath] : []),
      "-o", join(work, "clip.%(ext)s"),
      o.url,
    ]);
    if (res.code !== 0) throw ytDlpError(res.stderr);
    const line = res.stdout.toString().split("\n").reverse().find((l) => l.trim().startsWith("{"));
    const info = line ? JSON.parse(line) : {};
    const downloaded = readdirSync(work).find((f) => f.startsWith("clip.") && !f.endsWith(".part"));
    if (!downloaded) throw new VidError("yt-dlp finished but produced no file", "retry; update yt-dlp if it keeps happening");
    if (typeof info.duration === "number" && o.from >= info.duration)
      throw new VidError(`--from ${o.from}s is past the end of the video (${info.duration}s)`, "pick a section inside the video");
    const downloadSeconds = (performance.now() - started) / 1000;

    const length = Math.min(o.to, typeof info.duration === "number" ? info.duration : o.to) - o.from;
    const src = await probe(join(work, downloaded));
    const tmpOut = join(work, "normalised.mp4");
    await ffmpeg([
      "-i", join(work, downloaded),
      "-map", "0:v:0", "-map", "0:a:0?",
      "-t", length.toFixed(3),
      "-vf", `scale=-2:'min(${h},trunc(ih/2)*2)',fps=${o.fps},format=yuv420p`,
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-r", String(o.fps),
      "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
      "-movflags", "+faststart",
      tmpOut,
    ]);
    ensureDir(join(o.outPath, ".."));
    renameSync(tmpOut, o.outPath);
    const out = await probe(o.outPath);
    return {
      info: {
        id: info.id as string | undefined,
        title: info.title as string | undefined,
        channel: (info.channel ?? info.uploader) as string | undefined,
        url: (info.webpage_url ?? o.url) as string,
        videoDuration: typeof info.duration === "number" ? info.duration : undefined,
        license: info.license as string | undefined,
      },
      sourceFormat: src.video ? `${src.video.width}x${src.video.height}@${Number(src.video.fps.toFixed(2))} ${src.video.codec}` : undefined,
      output: out,
      downloadSeconds,
      warnings: warningsOf(res.stderr),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export type SourceRecord = {
  file: string;
  url: string;
  id?: string;
  title?: string;
  channel?: string;
  license?: string;
  section: { from: number; to: number };
  downloadedAt: string;
};

export async function recordSource(projectDir: string, record: SourceRecord) {
  const path = join(ensureDir(join(projectDir, "assets", "youtube")), "SOURCES.json");
  let existing: SourceRecord[] = [];
  if (existsSync(path)) {
    try {
      existing = await Bun.file(path).json();
    } catch {
      throw new VidError(`${path} is not valid JSON`, "fix or delete it, then retry");
    }
  }
  await Bun.write(path, JSON.stringify([...existing.filter((r) => r.file !== record.file), record], null, 2) + "\n");
  return path;
}
