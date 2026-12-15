import { copyFileSync, existsSync, mkdtempSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, isAbsolute, join, resolve } from "node:path";
import { decodeMono, envelopeDb } from "./audio-measure";
import { ffmpeg, probe } from "./ffmpeg";
import { clipYouTubeAudio } from "./integrations/youtube";
import { ensureDir, run, VidError } from "./utils";

export const MUSIC_RIGHTS =
  "Use only songs the person owns or has a licence for (their own music, a royalty-free or Creative Commons licence you can name, or a platform's licensed library). Commercial songs from YouTube or elsewhere usually are not cleared for reuse; platforms may mute or block the video.";

/** How far the music should sit under the voice while it speaks, after ducking (vid audio's belowVoiceDb). */
export const TARGET_BELOW_VOICE_DB = 21;
export const BELOW_VOICE_RANGE = [18, 24] as const;
/** Level for music when there is no voice to sit under. */
export const NO_VOICE_MUSIC_LUFS = -18;

const AUDIO_EXTS = new Set([".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".aif", ".aiff", ".caf", ".mp4", ".mov", ".webm"]);
const TYPE_EXT: Record<string, string> = {
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/wave": ".wav",
  "audio/mp4": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/aac": ".aac",
  "audio/flac": ".flac",
  "audio/x-flac": ".flac",
  "audio/ogg": ".ogg",
  "audio/opus": ".opus",
  "audio/aiff": ".aiff",
  "audio/x-aiff": ".aiff",
  "audio/webm": ".webm",
};

export function youTubeId(url: string) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^(www|m|music)\./, "");
    if (host === "youtu.be") return u.pathname.slice(1) || undefined;
    if (host !== "youtube.com" && host !== "youtube-nocookie.com") return undefined;
    return u.searchParams.get("v") ?? u.pathname.match(/\/(?:shorts|embed|live)\/([\w-]+)/)?.[1];
  } catch {
    return undefined;
  }
}

export function isYouTubeUrl(input: string) {
  try {
    const host = new URL(input).hostname.replace(/^(www|m|music)\./, "");
    return host === "youtube.com" || host === "youtu.be" || host === "youtube-nocookie.com";
  } catch {
    return false;
  }
}

export function slug(name: string) {
  return (
    name
      .toLowerCase()
      .replace(/\.[a-z0-9]{1,5}$/, "")
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^[-_]+|[-_]+$/g, "")
      .slice(0, 60) || "song"
  );
}

export type SongSource = {
  file: string;
  kind: "local" | "url" | "youtube" | "trim";
  /** For kind "trim": the imported song this copy was cut from, and where in it the copy starts. */
  trimmedFrom?: { file: string; from: number };
  original?: string;
  url?: string;
  id?: string;
  title?: string;
  channel?: string;
  license?: string;
  importedAt: string;
};

async function sameFile(a: string, b: string) {
  if (statSync(a).size !== statSync(b).size) return false;
  const [x, y] = await Promise.all([Bun.file(a).arrayBuffer(), Bun.file(b).arrayBuffer()]);
  return Buffer.from(x).equals(Buffer.from(y));
}

function freePath(dir: string, base: string, ext: string) {
  if (!existsSync(join(dir, base + ext))) return join(dir, base + ext);
  for (let i = 2; ; i++) if (!existsSync(join(dir, `${base}-${i}${ext}`))) return join(dir, `${base}-${i}${ext}`);
}

async function assertAudio(path: string, label: string) {
  const info = await probe(path).catch(() => undefined);
  if (!info?.audio) throw new VidError(`${label} has no audio stream`, "pass a song file (mp3, wav, m4a, flac, ...) or a direct link to one");
  if (!(info.duration > 0.5)) throw new VidError(`${label} is too short to use as music (${info.duration}s)`);
  return info;
}

/** Brings a song into assets/music. Local files are copied (the original is never touched), links downloaded, YouTube fetched as audio only. */
export async function importSong(projectDir: string, input: string, name?: string) {
  const dir = ensureDir(join(projectDir, "assets", "music"));
  const warnings: string[] = [];

  if (isYouTubeUrl(input)) {
    const id = youTubeId(input);
    const base = name ?? `yt-${id ?? "song"}`;
    const outPath = join(dir, `${base}.wav`);
    // The whole song (up to 20 minutes): --from only sets where playback starts, so a drop can be found anywhere.
    const MAX = 1200;
    const clip = await clipYouTubeAudio({ url: input, from: 0, to: MAX, outPath });
    warnings.push(...clip.warnings.filter((w) => !/shorter than the/.test(w)));
    if (clip.info.videoDuration !== undefined && clip.info.videoDuration > MAX) warnings.push(`the video is longer than ${MAX / 60} minutes; only the first ${MAX / 60} were imported`);
    const src = `assets/music/${base}.wav`;
    return {
      src,
      path: outPath,
      source: { file: src, kind: "youtube", url: clip.info.url, id: clip.info.id, title: clip.info.title, channel: clip.info.channel, license: clip.info.license, importedAt: new Date().toISOString() } satisfies SongSource,
      duration: clip.output.duration,
      reused: false,
      warnings,
    };
  }

  if (/^https?:\/\//i.test(input)) {
    const res = await fetch(input, { redirect: "follow" }).catch((e) => {
      throw new VidError(`download failed: ${(e as Error).message}`, "check the link and the network");
    });
    if (!res.ok) throw new VidError(`download failed: HTTP ${res.status}`, "check the link; it must point straight at an audio file");
    const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (type.startsWith("text/html")) throw new VidError("the link is a web page, not an audio file", "use the direct download link of the song (it usually ends in .mp3 or .wav)");
    const urlExt = extname(new URL(res.url || input).pathname).toLowerCase();
    const ext = AUDIO_EXTS.has(urlExt) ? urlExt : TYPE_EXT[type];
    const work = mkdtempSync(join(tmpdir(), "vid-music-"));
    try {
      const tmp = join(work, `download${ext ?? ""}`);
      await Bun.write(tmp, await res.arrayBuffer());
      const info = await assertAudio(tmp, "the downloaded file");
      const base = name ?? slug(basename(new URL(res.url || input).pathname) || "song");
      let outPath: string;
      if (ext) {
        outPath = freePath(dir, base, ext);
        renameSync(tmp, outPath);
      } else {
        outPath = freePath(dir, base, ".wav");
        await ffmpeg(["-i", tmp, "-map", "0:a:0", "-vn", "-c:a", "pcm_s16le", "-ar", "48000", outPath]);
        warnings.push("unknown file type: converted to WAV");
      }
      const src = `assets/music/${basename(outPath)}`;
      return {
        src,
        path: outPath,
        source: { file: src, kind: "url", url: input, importedAt: new Date().toISOString() } satisfies SongSource,
        duration: info.duration,
        reused: false,
        warnings,
      };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }

  const local = isAbsolute(input) ? input : resolve(process.cwd(), input);
  if (!existsSync(local) || !statSync(local).isFile()) throw new VidError(`file not found: ${input}`, "pass the path to a song file, a direct link, or a YouTube link");
  const info = await assertAudio(local, input);
  const ext = extname(local).toLowerCase() || ".audio";
  const base = name ?? slug(basename(local));
  const wanted = join(dir, base + ext);
  // Re-adding the same song reuses the copy already in assets/music.
  if (existsSync(wanted) && resolve(wanted) !== resolve(local) && (await sameFile(local, wanted))) {
    const src = `assets/music/${base}${ext}`;
    return { src, path: wanted, source: { file: src, kind: "local", original: local, importedAt: new Date().toISOString() } satisfies SongSource, duration: info.duration, reused: true, warnings };
  }
  if (resolve(wanted) === resolve(local)) {
    const src = `assets/music/${base}${ext}`;
    return { src, path: wanted, source: { file: src, kind: "local", original: local, importedAt: new Date().toISOString() } satisfies SongSource, duration: info.duration, reused: true, warnings };
  }
  const outPath = freePath(dir, base, ext);
  copyFileSync(local, outPath);
  const src = `assets/music/${basename(outPath)}`;
  return { src, path: outPath, source: { file: src, kind: "local", original: local, importedAt: new Date().toISOString() } satisfies SongSource, duration: info.duration, reused: false, warnings };
}

export async function recordSongSource(projectDir: string, record: SongSource) {
  const path = join(ensureDir(join(projectDir, "assets", "music")), "SOURCES.json");
  let existing: SongSource[] = [];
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

/** Integrated loudness (LUFS) of the part of a song that will play. Returns undefined for silence. */
export async function sectionLoudness(path: string, from: number, seconds: number) {
  const res = await run([
    "ffmpeg", "-hide_banner", "-nostats", "-nostdin", "-ss", from.toFixed(3), "-t", Math.max(0.5, seconds).toFixed(3), "-i", path,
    "-map", "0:a:0", "-af", "ebur128", "-f", "null", "-",
  ]);
  if (res.code !== 0) throw new VidError(`loudness measurement failed on ${path}: ${res.stderr.trim().split("\n").slice(-3).join(" ")}`);
  const m = res.stderr.slice(res.stderr.lastIndexOf("Summary:")).match(/I:\s+(-?[\d.]+)\s+LUFS/);
  const v = m ? Number(m[1]) : NaN;
  return Number.isFinite(v) && v > -70 ? v : undefined;
}

const RATE = 16000;
const powerMean = (env: number[], a: number, b: number) => {
  let s = 0;
  let n = 0;
  for (let i = Math.max(0, a); i < Math.min(env.length, b); i++, n++) s += 10 ** (env[i]! / 10);
  return n ? 10 * Math.log10(s / n + 1e-12) : -120;
};

/**
 * Finds the drop: the biggest sustained rise in energy, comparing 2 s after each moment with the 4 s before it.
 * Rises out of near-silence (the song starting, a break of silence) are ignored. The onset is refined to 10 ms.
 */
export async function detectDrop(path: string) {
  const samples = await decodeMono(path, RATE);
  const coarse = envelopeDb(samples, RATE, 0.05);
  const fine = envelopeDb(samples, RATE, 0.01);
  const W = 20; // windows per second at 50 ms
  const before = 4 * W;
  const after = 2 * W;
  const live = coarse.filter((v) => v > -100).sort((a, b) => a - b);
  if (live.length < before + after) throw new VidError("the song is too short to find a drop (needs at least 6 seconds)");
  const loud = live[Math.floor(live.length * 0.95)]!;

  const rise: number[] = new Array(coarse.length).fill(-Infinity);
  for (let i = 2 * W; i + after <= coarse.length; i++) {
    const pre = powerMean(coarse, i - before, i);
    if (pre < loud - 30) continue;
    rise[i] = powerMean(coarse, i, i + after) - pre;
  }
  let best = -1;
  for (let i = 0; i < rise.length; i++) if (best < 0 || rise[i]! > rise[best]!) best = i;
  if (best < 0 || !Number.isFinite(rise[best]!)) throw new VidError("no drop found: the song has no clear rise in energy", "place the music with --from instead");
  let runnerUp = -Infinity;
  for (let i = 0; i < rise.length; i++) if (Math.abs(i - best) >= 4 * W && Number.isFinite(rise[i]!)) runnerUp = Math.max(runnerUp, rise[i]!);

  const preDb = powerMean(coarse, best - before, best);
  const postDb = powerMean(coarse, best, best + after);
  const mid = (preDb + postDb) / 2;
  const centre = best * 5; // 50 ms -> 10 ms windows
  let onset = centre;
  for (let j = Math.max(0, centre - 50); j < Math.min(fine.length, centre + 50); j++) {
    if (fine[j]! >= mid) {
      onset = j;
      break;
    }
  }
  const riseDb = rise[best]!;
  const margin = Number.isFinite(runnerUp) ? riseDb - runnerUp : riseDb;
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  // Confident when the rise is big (6 dB or more) and clearly bigger than any other rise (by 4 dB or more).
  const confidence = clamp01(riseDb / 6) * clamp01(margin / 4);
  const r2 = (v: number) => Math.round(v * 100) / 100;
  return {
    time: r2(onset * 0.01),
    riseDb: r2(riseDb),
    runnerUpDb: Number.isFinite(runnerUp) ? r2(runnerUp) : undefined,
    beforeDb: r2(preDb),
    afterDb: r2(postDb),
    confidence: r2(confidence),
  };
}

/**
 * A looped track repeats from the start of its file, not from "in" (ffmpeg's -stream_loop rewinds to 0, so a skipped intro
 * would come back on every repeat). For a loop that starts inside the song, write a copy that begins at "in".
 */
export async function trimmedCopy(projectDir: string, originalSrc: string, originalPath: string, from: number) {
  const base = basename(originalSrc).replace(/\.[^.]+$/, "");
  const src = `assets/music/${base}-from-${String(Number(from.toFixed(3))).replace(".", "_")}.wav`;
  const path = join(projectDir, src);
  const created = !existsSync(path);
  if (created)
    await ffmpeg(["-ss", from.toFixed(3), "-i", originalPath, "-map", "0:a:0", "-vn", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", path]);
  await recordSongSource(projectDir, { file: src, kind: "trim", trimmedFrom: { file: originalSrc, from: Number(from.toFixed(3)) }, importedAt: new Date().toISOString() });
  return { src, path, created };
}

/** The imported song behind a track's file, and how far into it the file starts (non-zero for a trimmed copy). */
export async function songOrigin(projectDir: string, src: string) {
  const path = join(projectDir, "assets", "music", "SOURCES.json");
  if (!existsSync(path)) return { src, offset: 0 };
  const records: SongSource[] = await Bun.file(path).json().catch(() => []);
  const rec = records.find((r) => r.file === src);
  if (rec?.trimmedFrom && existsSync(join(projectDir, rec.trimmedFrom.file))) return { src: rec.trimmedFrom.file, offset: rec.trimmedFrom.from };
  return { src, offset: 0 };
}
