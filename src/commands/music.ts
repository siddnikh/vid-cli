import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { measureLoudness } from "../lib/audio-clean";
import type { Command } from "../lib/command";
import {
  BELOW_VOICE_RANGE, detectDrop, importSong, MUSIC_RIGHTS, NO_VOICE_MUSIC_LUFS, recordSongSource, sectionLoudness, songOrigin, TARGET_BELOW_VOICE_DB, trimmedCopy, type SongSource,
} from "../lib/music";
import { loadProject, probeCached, resolveTimeline, type Loaded } from "../lib/project";
import { parseTime, resolveAsset, VidError } from "../lib/utils";
import audioCommand from "./audio";

const USAGE = [
  "vid music add <project> <file|url|youtube url> [--from <song s>] [--drop-at <timeline s>] [--start <s>] [--end <s>] [--volume v] [--no-duck] [--no-loop] [--fade-in 1] [--fade-out 2] [--name id] [--replace]",
  "vid music list <project>",
  "vid music remove <project> <id>",
  "vid music drop <project> --at <timeline s> [--id music] [--volume v] [--no-loop]",
].join(" | ");

const r2 = (v: number) => Math.round(v * 100) / 100;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const DUCK_GUESS_DB = 20; // first guess only; the stems render measures the real depth
const MAX_VOLUME = 4;
const MIN_VOLUME = 0.001;

type Track = {
  id: string;
  src: string;
  start: number;
  in: number;
  end?: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  loop: boolean;
  duck: boolean;
  effects?: unknown[];
};

function num(flags: Record<string, string | true>, key: string, min: number, max: number) {
  const v = flags[key];
  if (v === undefined) return undefined;
  const n = v === true ? NaN : Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new VidError(`--${key} must be a number from ${min} to ${max}`);
  return n;
}

const time = (flags: Record<string, string | true>, key: string) => {
  const v = flags[key];
  if (v === undefined) return undefined;
  if (v === true) throw new VidError(`--${key} needs a value`, "seconds (12.5) or mm:ss (1:02.5)");
  const t = parseTime(v);
  if (t < 0) throw new VidError(`--${key} must not be negative`);
  return t;
};

const isMusic = (a: { src: string; duck: boolean; loop: boolean }) => a.duck || a.loop || a.src.startsWith("assets/music/");

async function readSources(dir: string): Promise<SongSource[]> {
  const path = join(dir, "assets", "music", "SOURCES.json");
  if (!existsSync(path)) return [];
  return Bun.file(path).json().catch(() => []);
}

/** Writes project.json and checks it parses and resolves; on any failure the original file is restored. */
async function commit(loaded: Loaded, raw: any) {
  await Bun.write(loaded.file, JSON.stringify(raw, null, 2) + "\n");
  const fresh = await loadProject(loaded.name);
  const t = await resolveTimeline(fresh);
  return { loaded: fresh, duration: t.duration };
}

/** Loop only when the song (from `in`) is shorter than the time it has to fill; without a loop, end the track with the song so the fade-out is heard. */
function place(track: Track, songDuration: number, timeline: number, loopPolicy: "auto" | "off" | "on", userEnd?: number) {
  const end = Math.min(timeline, userEnd ?? timeline);
  const need = end - track.start;
  const available = songDuration - track.in;
  if (available <= 0.5) throw new VidError(`--from ${track.in}s is at or past the end of the song (${r2(songDuration)}s)`, "pick an earlier --from");
  const notes: string[] = [];
  track.loop = loopPolicy === "on" || (loopPolicy === "auto" && available < need - 0.05);
  if (userEnd !== undefined) track.end = userEnd;
  else delete track.end;
  if (track.loop) notes.push(`song from ${r2(track.in)}s lasts ${r2(available)}s, shorter than the ${r2(need)}s it has to fill: looped (the loop seam is not crossfaded)`);
  else if (available < need - 0.05) {
    track.end = r3(track.start + available);
    notes.push(`song ends at ${track.end}s on the timeline, before the ${r2(end)}s it could fill (--no-loop): end set so the fade-out is heard`);
  }
  const len = (track.end ?? timeline) - track.start;
  if (track.fadeIn + track.fadeOut > len) {
    const k = len / (track.fadeIn + track.fadeOut);
    track.fadeIn = r2(track.fadeIn * k * 0.9);
    track.fadeOut = r2(track.fadeOut * k * 0.9);
    notes.push(`fades shortened to fit the ${r2(len)}s track`);
  }
  return { length: r3(len), songFromIn: r3(available), notes };
}

/** Loops repeat from the start of the file, so a loop that starts inside the song gets a trimmed copy that begins at "in". */
async function loopFromIn(loaded: Loaded, track: Track, songPath: string, notes: string[]) {
  if (!track.loop || track.in <= 0.01) return { path: songPath, created: undefined as string | undefined };
  const copy = await trimmedCopy(loaded.dir, track.src, songPath, track.in);
  notes.push(`a loop repeats from the start of its file, so the song from ${r2(track.in)}s was copied to ${copy.src} and the track plays that from 0: every repeat skips the intro too`);
  track.src = copy.src;
  track.in = 0;
  return { path: copy.path, created: copy.created ? copy.path : undefined };
}

async function voiceLufs(loaded: Loaded) {
  const subject = loaded.project.layers.find((l) => l.type === "subject");
  if (!subject || subject.type !== "subject" || subject.volume <= 0) return undefined;
  const path = resolveAsset(loaded.dir, subject.audioSrc ?? subject.src);
  if (!(await probeCached(path)).audio) return undefined;
  const l = await measureLoudness(path);
  return l.integratedLufs !== null && Number.isFinite(l.integratedLufs) && l.integratedLufs > -70 ? l.integratedLufs + 20 * Math.log10(subject.volume) : undefined;
}

type MixReport = Record<string, any>;

/**
 * Sets the track volume so the music sits TARGET_BELOW_VOICE_DB under the voice after ducking.
 * Ducking cuts the music by an amount set by the voice alone, so belowVoiceDb moves dB for dB with the volume:
 * guess from loudness, render the stems once, correct, and check again.
 */
async function levelAndCheck(loaded: Loaded, raw: any, index: number, songPath: string, explicit: number | undefined, warnings: string[]) {
  const track = raw.audio[index] as Track;
  const t = await resolveTimeline(loaded);
  const playLen = (track.end ?? t.duration) - track.start;
  const songLufs = await sectionLoudness(songPath, track.in, Math.min(playLen, 600));
  const voice = await voiceLufs(loaded);
  const passes: { volume: number; belowVoiceDb?: number; duckDepthDb?: number }[] = [];
  let method: string;

  if (explicit !== undefined) {
    track.volume = explicit;
    method = "explicit (--volume)";
  } else if (songLufs === undefined) {
    track.volume = 0.25;
    method = "default 0.25: the song section is silent or too quiet to measure";
    warnings.push("could not measure the song's loudness; volume left at 0.25");
  } else if (voice === undefined) {
    track.volume = r3(Math.min(MAX_VOLUME, Math.max(MIN_VOLUME, 10 ** ((NO_VOICE_MUSIC_LUFS - songLufs) / 20))));
    method = `no voice in the project: music set to about ${NO_VOICE_MUSIC_LUFS} LUFS`;
  } else {
    track.volume = r3(Math.min(MAX_VOLUME, Math.max(MIN_VOLUME, 10 ** ((voice - TARGET_BELOW_VOICE_DB + (track.duck ? DUCK_GUESS_DB : 0) - songLufs) / 20))));
    method = `measured: ${TARGET_BELOW_VOICE_DB} dB under the voice while it speaks${track.duck ? ", after ducking" : ""}`;
  }

  let report: MixReport | undefined;
  let current = loaded;
  for (let pass = 0; pass < 3; pass++) {
    current = (await commit(current, raw)).loaded;
    report = (await audioCommand.run({ positional: [current.name], flags: {} })) as MixReport;
    const below = report.music?.belowVoiceDb as number | undefined;
    passes.push({ volume: track.volume, belowVoiceDb: below, duckDepthDb: report.music?.duckDepthDb });
    if (explicit !== undefined || voice === undefined || below === undefined) break;
    if (Math.abs(below - TARGET_BELOW_VOICE_DB) <= 1) break;
    const next = r3(track.volume * 10 ** ((below - TARGET_BELOW_VOICE_DB) / 20));
    const clamped = Math.min(MAX_VOLUME, Math.max(MIN_VOLUME, next));
    if (clamped === track.volume) {
      warnings.push(`volume is at its limit (${track.volume}) and the music is ${below} dB under the voice; ${below > TARGET_BELOW_VOICE_DB ? "the song is very quiet: normalise it first" : "the voice is very quiet: run vid clean-audio"}`);
      break;
    }
    track.volume = clamped;
  }
  const others = raw.audio.filter((a: Track, i: number) => i !== index && isMusic(a));
  if (others.length && explicit === undefined)
    warnings.push(`other music tracks also play (${others.map((a: Track) => a.id).join(", ")}): the level was set for all music together`);
  if (!track.duck && !track.loop && others.length)
    warnings.push("an unducked, unlooped track is measured as a sound effect by vid audio when other music plays, so its level was not checked");
  return { report: report!, songLufs, voiceLufs: voice, method, passes };
}

function mixSummary(report: MixReport) {
  return {
    music: report.music,
    voice: report.voice,
    warnings: report.warnings as string[],
    good: report.good as boolean,
    howToRead: report.howToRead,
  };
}

async function withRestore<T>(loaded: Loaded, fn: (original: string) => Promise<T>, onFail?: () => void) {
  const original = await Bun.file(loaded.file).text();
  try {
    return await fn(original);
  } catch (e) {
    await Bun.write(loaded.file, original);
    onFail?.();
    const err = e instanceof VidError ? e : new VidError((e as Error).message);
    throw new VidError(`${err.message} (project.json left unchanged)`, err.hint);
  }
}

async function dropPlacement(songPath: string, at: number, start: number, trackIn: number) {
  const drop = await detectDrop(songPath);
  let newIn = drop.time - (at - start);
  let newStart = start;
  if (newIn < 0) {
    newStart = r3(at - drop.time);
    newIn = 0;
  }
  const warnings: string[] = [];
  if (drop.confidence < 0.5) warnings.push(`drop detection is unsure (confidence ${drop.confidence}): listen at ${at}s with vid preview --from ${Math.max(0, at - 3)} --to ${at + 3}, or set --from by hand`);
  return { drop: { ...drop, previousIn: trackIn }, in: r3(newIn), start: newStart, warnings };
}

async function add(rest: string[], flags: Record<string, string | true>) {
  const [projectName, input] = rest;
  const loaded = await loadProject(projectName);
  if (!input) throw new VidError("say which song to add", `vid music add ${loaded.name} ~/Music/song.mp3 (a file, a direct link, or a YouTube link; put flags after it)`);
  const id = typeof flags.name === "string" ? flags.name : "music";
  if (!/^[a-z0-9][a-z0-9-_]*$/i.test(id)) throw new VidError(`invalid --name: ${id}`, "use letters, digits, - and _ (no extension)");
  const replace = flags.replace !== undefined;
  const raw0 = JSON.parse(await Bun.file(loaded.file).text());
  const existingIdx = (raw0.audio ?? []).findIndex((a: Track) => a.id === id);
  if (existingIdx >= 0 && !replace) throw new VidError(`a track with id "${id}" already exists`, `pass --replace to swap it, or --name <id> to add a second track`);
  if (!replace && raw0.layers.some((l: { id: string }) => l.id === id)) throw new VidError(`a layer already has id "${id}"`, "pass --name <id> with a different id");

  const timeline = (await resolveTimeline(loaded)).duration;
  const start = time(flags, "start") ?? 0;
  const userEnd = time(flags, "end");
  if (start >= timeline) throw new VidError(`--start ${start}s is past the end of the video (${r2(timeline)}s)`);
  if (userEnd !== undefined && userEnd <= start) throw new VidError(`--end (${userEnd}s) must be after --start (${start}s)`);
  const from = time(flags, "from");
  const dropAt = time(flags, "drop-at");
  if (from !== undefined && dropAt !== undefined) throw new VidError("use --from or --drop-at, not both");
  const volume = num(flags, "volume", 0, MAX_VOLUME);
  const fadeIn = num(flags, "fade-in", 0, 30) ?? 1;
  const fadeOut = num(flags, "fade-out", 0, 30) ?? 2;
  const loopPolicy = flags["no-loop"] !== undefined ? "off" : flags.loop !== undefined ? "on" : "auto";
  const duck = flags["no-duck"] === undefined;

  const started = performance.now();
  const song = await importSong(loaded.dir, input, typeof flags.name === "string" ? flags.name : undefined);
  const songDuration = (await probeCached(song.path)).duration;
  const warnings = [...song.warnings];
  let trimmed: string | undefined;

  // A failed add leaves no trace: project.json is restored and a freshly imported copy is deleted.
  return withRestore(loaded, async () => {
    if (from !== undefined && from >= songDuration - 0.5) throw new VidError(`--from ${from}s is at or past the end of the song (${r2(songDuration)}s)`, "pick an earlier --from");
    const track: Track = { id, src: song.src, start, in: from ?? 0, volume: 0.25, fadeIn, fadeOut, loop: false, duck };
    let drop: Awaited<ReturnType<typeof dropPlacement>>["drop"] | undefined;
    if (dropAt !== undefined) {
      const placed = await dropPlacement(song.path, dropAt, start, 0);
      track.in = placed.in;
      track.start = placed.start;
      drop = placed.drop;
      warnings.push(...placed.warnings);
    }
    const placement = place(track, songDuration, timeline, loopPolicy, userEnd);
    const playing = await loopFromIn(loaded, track, song.path, placement.notes);
    trimmed = playing.created;
    const raw = raw0;
    raw.audio ??= [];
    let index: number;
    if (existingIdx >= 0) {
      raw.audio[existingIdx] = track;
      index = existingIdx;
    } else {
      raw.audio.push(track);
      index = raw.audio.length - 1;
    }
    const level = await levelAndCheck(loaded, raw, index, playing.path, volume, warnings);
    const mix = mixSummary(level.report);
    const sources = await recordSongSource(loaded.dir, song.source);
    return {
      project: loaded.name,
      action: existingIdx >= 0 ? "replaced" : "added",
      track,
      song: {
        src: song.src,
        path: song.path,
        reused: song.reused || undefined,
        duration: r2(songDuration),
        loudnessLufs: level.songLufs,
        source: song.source,
      },
      sources,
      drop,
      placement: { timeline: r3(timeline), ...placement },
      volume: {
        value: track.volume,
        method: level.method,
        targetBelowVoiceDb: explicitTarget(volume),
        voiceLufs: level.voiceLufs,
        passes: level.passes,
      },
      mix: mix.music,
      voice: mix.voice,
      good: mix.good && warnings.length === 0,
      warnings: [...warnings, ...mix.warnings],
      howToRead: mix.howToRead,
      seconds: r2((performance.now() - started) / 1000),
      rights: MUSIC_RIGHTS,
      next: mix.warnings.length
        ? `fix the warnings, e.g. vid music add ${loaded.name} ${song.src} --name ${id} --replace --volume <v>`
        : `listen: vid preview ${loaded.name}${drop ? ` --from ${Math.max(0, (dropAt ?? 0) - 3)} --to ${(dropAt ?? 0) + 3}` : ""}`,
    };
   }, () => {
    if (!song.reused) rmSync(song.path, { force: true });
    if (trimmed) rmSync(trimmed, { force: true });
  });
}

const explicitTarget = (volume: number | undefined) => (volume === undefined ? { aim: TARGET_BELOW_VOICE_DB, range: BELOW_VOICE_RANGE } : undefined);

async function list(rest: string[]) {
  const loaded = await loadProject(rest[0]);
  const timeline = (await resolveTimeline(loaded)).duration;
  const sources = await readSources(loaded.dir);
  const tracks = await Promise.all(
    loaded.project.audio.filter(isMusic).map(async (a) => {
      const path = resolveAsset(loaded.dir, a.src);
      const info = await probeCached(path);
      const end = Math.min(timeline, a.end ?? timeline);
      const s = sources.find((r) => r.file === a.src);
      return {
        id: a.id,
        src: a.src,
        start: a.start,
        end: r3(end),
        in: a.in,
        volume: a.volume,
        duck: a.duck,
        loop: a.loop,
        fadeIn: a.fadeIn,
        fadeOut: a.fadeOut,
        effects: a.effects?.length ? a.effects : undefined,
        songDuration: r2(info.duration),
        source: s ? { kind: s.kind, url: s.url, title: s.title, channel: s.channel, license: s.license } : undefined,
      };
    }),
  );
  const other = loaded.project.audio.filter((a) => !isMusic(a)).map((a) => a.id);
  return {
    project: loaded.name,
    timeline: r3(timeline),
    count: tracks.length,
    music: tracks,
    soundEffects: other.length ? other : undefined,
    rights: MUSIC_RIGHTS,
    next: tracks.length ? `vid audio ${loaded.name} checks the mix` : `vid music add ${loaded.name} <song file|url>`,
  };
}

async function remove(rest: string[]) {
  const [projectName, id] = rest;
  const loaded = await loadProject(projectName);
  if (!id) throw new VidError("say which track to remove", `vid music list ${loaded.name} shows the ids`);
  const raw = JSON.parse(await Bun.file(loaded.file).text());
  const idx = (raw.audio ?? []).findIndex((a: Track) => a.id === id);
  if (idx < 0) throw new VidError(`no audio track with id "${id}"`, `vid music list ${loaded.name} shows the ids`);
  const [removed] = raw.audio.splice(idx, 1);
  return withRestore(loaded, async () => {
    await commit(loaded, raw);
    return {
      project: loaded.name,
      removed,
      remaining: raw.audio.map((a: Track) => a.id),
      note: `the file ${removed.src} stays in the project; delete it yourself if it is no longer needed`,
      next: `vid audio ${loaded.name}`,
    };
  });
}

async function drop(rest: string[], flags: Record<string, string | true>) {
  const loaded = await loadProject(rest[0]);
  const at = time(flags, "at");
  if (at === undefined) throw new VidError("--at is required: the timeline second where the drop should land", `vid music drop ${loaded.name} --at 3.2`);
  const raw = JSON.parse(await Bun.file(loaded.file).text());
  const music = (raw.audio ?? []).filter((a: Track) => isMusic({ ...a, duck: Boolean(a.duck), loop: Boolean(a.loop) }));
  const id = typeof flags.id === "string" ? flags.id : music.length === 1 ? music[0].id : "music";
  const index = (raw.audio ?? []).findIndex((a: Track) => a.id === id);
  if (index < 0) throw new VidError(`no music track with id "${id}"`, music.length ? `pass --id (${music.map((a: Track) => a.id).join(", ")})` : `add one first: vid music add ${loaded.name} <song>`);
  const timeline = (await resolveTimeline(loaded)).duration;
  if (at >= timeline) throw new VidError(`--at ${at}s is past the end of the video (${r2(timeline)}s)`);
  const volume = num(flags, "volume", 0, MAX_VOLUME);
  const track = raw.audio[index] as Track;
  track.start ??= 0;
  track.in ??= 0;
  track.fadeIn ??= 0;
  track.fadeOut ??= 0;
  track.duck ??= false;
  // Work on the imported song, not on a trimmed loop copy, so the whole song is searched.
  const origin = await songOrigin(loaded.dir, track.src);
  if (origin.src !== track.src) {
    track.src = origin.src;
    track.in = r3(origin.offset + track.in);
  }
  const songPath = resolveAsset(loaded.dir, track.src);
  const songDuration = (await probeCached(songPath)).duration;
  const started = performance.now();
  let trimmed: string | undefined;
  return withRestore(loaded, async () => {
    // An end that music add set only because the song ran out is recomputed; an end the person chose is kept.
    const autoEnd = track.end !== undefined && Math.abs(track.end - (track.start + songDuration - track.in)) < 0.01;
    const userEnd = autoEnd ? undefined : track.end;
    const placed = await dropPlacement(songPath, at, track.start, track.in);
    const warnings = [...placed.warnings];
    track.in = placed.in;
    if (placed.start !== track.start) {
      warnings.push(`the drop comes ${placed.drop.time}s into the song, sooner than ${at}s: the music now starts at ${placed.start}s`);
      track.start = placed.start;
    }
    const placement = place(track, songDuration, timeline, flags["no-loop"] !== undefined ? "off" : "auto", userEnd);
    const playing = await loopFromIn(loaded, track, songPath, placement.notes);
    trimmed = playing.created;
    const level = await levelAndCheck(loaded, raw, index, playing.path, volume, warnings);
    const mix = mixSummary(level.report);
    return {
      project: loaded.name,
      track,
      drop: placed.drop,
      placement: { timeline: r3(timeline), ...placement },
      volume: { value: track.volume, method: level.method, passes: level.passes },
      mix: mix.music,
      good: mix.good && warnings.length === 0,
      warnings: [...warnings, ...mix.warnings],
      howToRead: mix.howToRead,
      seconds: r2((performance.now() - started) / 1000),
      rights: MUSIC_RIGHTS,
      next: `listen: vid preview ${loaded.name} --from ${Math.max(0, at - 3)} --to ${Math.min(timeline, at + 3)}`,
    };
  }, () => {
    if (trimmed) rmSync(trimmed, { force: true });
  });
}

export default {
  usage: USAGE,
  summary: "add a song as background music in one step (import, auto volume under the voice, ducking, fades, loop), list or remove it, or line up its drop with a moment",
  async run({ positional, flags }) {
    const [action, ...rest] = positional;
    if (action === "add") return add(rest, flags);
    if (action === "list") return list(rest);
    if (action === "remove") return remove(rest);
    if (action === "drop") return drop(rest, flags);
    throw new VidError(action ? `unknown music action: ${action}` : "missing music action", `usage: ${USAGE}`);
  },
} satisfies Command;
