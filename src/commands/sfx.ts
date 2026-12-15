import { findWord } from "../lib/integrations/memes";
import type { Command } from "../lib/command";
import { loadProject, probeCached, resolveTimeline } from "../lib/project";
import { CATEGORIES, CATEGORY_INFO, describe, getSfx, installAll, installOne, rankSfx, SFX, SFX_DIR, sfxPath, sfxRef, type SfxCategory, type SfxDef } from "../lib/sfx";
import { loadTranscript, transcriptPath } from "../lib/transcript";
import { parseTime, resolveAsset, VidError } from "../lib/utils";

const USAGE = [
  "vid sfx list [--category ui|transition|impact|riser|stinger|glitch|cartoon|ambience] [--min s] [--max s]",
  'vid sfx find "<what the moment needs>" [--count 5] [--category c] [--min s] [--max s]',
  'vid sfx add <project> <id> (--at <timeline s> | --word "<word>") [--align peak|start] [--on start|end] [--volume v] [--name n] [--end s]',
  "vid sfx preview <id>",
  "vid sfx install [--category c] [--force]",
].join(" | ");

type Flags = Record<string, string | true>;
type Loaded = Awaited<ReturnType<typeof loadProject>>;

const r3 = (n: number) => Number(n.toFixed(3));

// Flag helpers in the style of meme.ts (those are private to that file).
function oneOf<T extends string>(flag: string | true | undefined, allowed: readonly T[], name: string): T | undefined {
  if (flag === undefined) return undefined;
  if (typeof flag === "string" && (allowed as readonly string[]).includes(flag)) return flag as T;
  throw new VidError(`--${name} must be one of ${allowed.join(", ")}`);
}

function intFlag(flag: string | true | undefined, fallback: number, min: number, max: number, name: string) {
  if (flag === undefined) return fallback;
  const n = Number(flag);
  if (!Number.isInteger(n) || n < min || n > max) throw new VidError(`--${name} must be a whole number from ${min} to ${max}`);
  return n;
}

function numFlag(flag: string | true | undefined, fallback: number | undefined, min: number, max: number, name: string) {
  if (flag === undefined) return fallback;
  const n = Number(flag);
  if (!Number.isFinite(n) || n < min || n > max) throw new VidError(`--${name} must be a number from ${min} to ${max}`);
  return n;
}

function validName(name: string) {
  if (!/^[a-z0-9][a-z0-9-_]*$/i.test(name)) throw new VidError(`invalid --name: ${name}`, "use letters, digits, - and _ (no extension)");
  return name;
}

function filters(flags: Flags) {
  const category = oneOf<SfxCategory>(flags.category, CATEGORIES, "category");
  const min = numFlag(flags.min, undefined, 0, 60, "min");
  const max = numFlag(flags.max, undefined, 0, 60, "max");
  if (min !== undefined && max !== undefined && min > max) throw new VidError("--min is larger than --max");
  return { category, min, max };
}

function placementNote(d: SfxDef) {
  if (d.loopable) return "loopable bed: starts at --at and loops to the end of the video (or --end) with fades";
  if (d.peakAt >= d.duration * 0.9) return `builds for ${d.peakAt}s and lands at its end: --at is the moment it should land`;
  if (d.peakAt > 0) return `peaks ${d.peakAt}s in: --at is the moment of the peak (the cut)`;
  return "hits at once: --at is the moment of the hit";
}

function list(flags: Flags) {
  const f = filters(flags);
  const items = SFX.filter((d) => (!f.category || d.category === f.category) && (f.min === undefined || d.duration >= f.min) && (f.max === undefined || d.duration <= f.max));
  const installed = SFX.filter((d) => describe(d).installed).length;
  return {
    library: SFX_DIR,
    installed: `${installed} of ${SFX.length}`,
    categories: CATEGORIES.map((c) => ({ category: c, label: CATEGORY_INFO[c].label, count: SFX.filter((d) => d.category === c).length, about: CATEGORY_INFO[c].about })),
    count: items.length,
    sounds: items.map(({ id, name, category, duration, loopable, volume, useWhen }) => ({ id, name, category, duration, loopable: loopable || undefined, volume, useWhen })),
    note: "every sound is original (synthesised by vid): no licence or credit needed",
    next: [
      'vid sfx find "<what the moment needs>" ranks these for a moment',
      `vid sfx add <project> <id> --word "<word>" places one; vid sfx install writes all ${SFX.length} files into the library`,
    ],
  };
}

function find(rest: string[], flags: Flags) {
  const intent = rest.join(" ").trim();
  if (!intent) throw new VidError("say what the moment needs", 'vid sfx find "background swap" or vid sfx find "money coming in"');
  const count = intFlag(flags.count, 5, 1, 50, "count");
  const ranked = rankSfx(intent, { count, ...filters(flags) });
  return {
    intent,
    count: ranked.length,
    results: ranked.map(({ def, score, matched }) => ({ ...describe(def), score, matched, placement: placementNote(def) })),
    next: ranked.length
      ? `vid sfx add <project> ${ranked[0]!.def.id} --word "<word it lands on>" (or --at <seconds>); one sound per beat, at most one per transition`
      : "nothing matched: use plainer words (whoosh, pop, hit, riser, coin, fail, glitch, rain), or browse with vid sfx list --category <c>",
  };
}

async function install(flags: Flags) {
  const { category } = filters(flags);
  const res = await installAll({ category, force: flags.force === true });
  return {
    library: SFX_DIR,
    written: res.written.length,
    skipped: res.skipped,
    seconds: res.seconds,
    writtenIds: res.written.length && res.written.length <= 20 ? res.written : undefined,
    note: res.skipped && !flags.force ? "existing files were kept; --force regenerates them" : undefined,
    next: 'vid assets --type audio lists them as @lib/sfx/<category>/<id>.wav; vid sfx find "<moment>" picks one',
  };
}

async function preview(rest: string[]) {
  if (!rest[0]) throw new VidError("say which sound", "vid sfx preview whoosh-medium (vid sfx list shows ids)");
  const d = getSfx(rest[0]);
  const installed = await installOne(d);
  const path = sfxPath(d);
  return {
    ...describe(d),
    path,
    generated: installed === "written",
    placement: placementNote(d),
    next: [`listen: afplay "${path}" (macOS) or open "${path}"`, `vid sfx add <project> ${d.id} --at <seconds>`],
  };
}

function uniqueId(raw: { layers: { id: string }[]; audio?: { id: string }[] }, base: string) {
  const taken = new Set([...raw.layers.map((l) => l.id), ...(raw.audio ?? []).map((a) => a.id)]);
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

async function wordTiming(loaded: Loaded, word: string) {
  const subject = loaded.project.layers.find((l) => l.type === "subject");
  if (!subject || subject.type !== "subject") throw new VidError("--word needs a subject layer with a transcript", "use --at <timeline seconds> instead");
  const transcript = await loadTranscript(loaded.dir, subject.src);
  if (!transcript) throw new VidError(`no transcript for ${subject.src}`, `run vid transcribe ${loaded.name}, or use --at <timeline seconds>`);
  const clips = subject.clips ?? [{ in: 0, out: (await probeCached(resolveAsset(loaded.dir, subject.src))).duration }];
  const found = findWord(transcript.words, clips, subject.start, word, 0);
  if (!found.hits.length)
    throw new VidError(
      found.inSource ? `"${word}" is only spoken in parts that were cut from the timeline` : `"${word}" is not in the transcript of ${subject.src}`,
      found.inSource ? "pick a word from a kept clip, or use --at" : `check the spelling: jq -r .text ${transcriptPath(loaded.dir, subject.src)}; captions replace does not change the transcript`,
    );
  return found.hits;
}

async function writeValidated(loaded: Loaded, mutate: (raw: any) => Record<string, unknown>, at: number) {
  const original = await Bun.file(loaded.file).text();
  const raw = JSON.parse(original);
  raw.audio ??= [];
  const entry = mutate(raw);
  await Bun.write(loaded.file, JSON.stringify(raw, null, 2) + "\n");
  try {
    const t = await resolveTimeline(await loadProject(loaded.name));
    // Check the landing moment, not the file start: a whoosh starting inside the video but peaking after the end is still wrong.
    if (at >= t.duration) throw new VidError(`--at ${at}s is past the end of the timeline (${r3(t.duration)}s)`, "use an --at inside the timeline (vid validate prints the duration)");
    return { entry, duration: r3(t.duration) };
  } catch (e) {
    await Bun.write(loaded.file, original);
    const err = e instanceof VidError ? e : new VidError((e as Error).message);
    throw new VidError(`not added, project.json left unchanged: ${err.message}`, err.hint);
  }
}

function rebuild(project: string, id: string, flags: Flags, at: number) {
  const keep = ["align", "volume", "name", "end"];
  const parts = [`vid sfx add ${project} ${id}`];
  for (const k of keep) if (flags[k] !== undefined) parts.push(flags[k] === true ? `--${k}` : `--${k} ${flags[k]}`);
  parts.push(`--at ${at}`);
  return parts.join(" ");
}

async function addSfx(rest: string[], flags: Flags) {
  const [projectName, ref] = rest;
  const loaded = await loadProject(projectName);
  if (!ref) throw new VidError("say which sound to add", `vid sfx add ${loaded.name} whoosh-medium --at 4.2 (vid sfx find "<moment>" suggests ids)`);
  const d = getSfx(ref);
  const hasAt = flags.at !== undefined && flags.at !== true;
  const word = typeof flags.word === "string" ? flags.word : undefined;
  if (hasAt === Boolean(word)) throw new VidError(hasAt ? "pass --at or --word, not both" : 'say when: --word "<word>" or --at <timeline seconds>', `vid sfx add ${loaded.name} ${d.id} --word "boom"`);
  const align = oneOf(flags.align, ["peak", "start"] as const, "align") ?? (d.loopable ? "start" : "peak");
  const on = oneOf(flags.on, ["start", "end"] as const, "on") ?? "start";
  const volume = numFlag(flags.volume, d.volume, 0, 2, "volume")!;
  const endFlag = numFlag(flags.end, undefined, 0, 36000, "end");

  let at: number;
  let spoken: Record<string, unknown> | undefined;
  if (word) {
    const hits = await wordTiming(loaded, word);
    const pick = (h: (typeof hits)[number]) => r3(on === "start" ? h.wordStart : h.wordEnd);
    if (hits.length > 1)
      return {
        project: loaded.name,
        added: false,
        sfx: d.id,
        word,
        occurrences: hits.map((h, i) => ({ n: i + 1, at: pick(h), wordStart: h.wordStart, wordEnd: h.wordEnd, context: h.context })),
        note: `"${word}" is spoken ${hits.length} times; nothing was written. Pick the occurrence that carries the moment and run its next command`,
        next: hits.map((h) => rebuild(loaded.name, d.id, flags, pick(h))),
      };
    const h = hits[0]!;
    at = pick(h);
    spoken = { text: word, on, wordStart: h.wordStart, wordEnd: h.wordEnd, context: h.context };
  } else at = parseTime(flags.at);
  if (at < 0) throw new VidError("--at must be 0 or later");
  at = r3(at);

  // Line the sound's peak up with the moment: a riser ends on it, a whoosh peaks on it, a hit starts on it.
  const lead = align === "peak" ? d.peakAt : 0;
  let start = r3(at - lead);
  let trimIn = 0;
  if (start < 0) {
    trimIn = r3(-start);
    start = 0;
  }
  if (trimIn >= d.duration - 0.05)
    throw new VidError(`${d.id} builds for ${d.peakAt}s, so landing it at ${at}s would trim all of it`, `use a later --at (at least ${r3(d.peakAt - d.duration + 0.3)}s), a shorter sound, or --align start`);
  const warnings: string[] = [];
  if (trimIn > 0) warnings.push(`the sound would start before 0 s, so its first ${trimIn}s is trimmed (audio "in"); move --at later to hear the full build`);
  const near = (loaded.project.audio ?? []).filter((a) => a.id.startsWith("sfx-") && Math.abs(a.start - start) < 0.4).map((a) => `${a.id} at ${a.start}s`);
  if (near.length) warnings.push(`another sound effect starts within 0.4 s (${near.join(", ")}); one sound per beat usually reads better`);

  const installed = await installOne(d);
  const src = sfxRef(d);
  const name = typeof flags.name === "string" ? validName(flags.name) : d.id;
  const written = await writeValidated(loaded, (raw) => {
    const track: Record<string, unknown> = { id: uniqueId(raw, `sfx-${name}`), src, start };
    if (trimIn > 0) track.in = trimIn;
    track.volume = volume;
    if (d.loopable) {
      track.loop = true;
      track.fadeIn = 1;
      track.fadeOut = 2;
      if (endFlag !== undefined) track.end = endFlag;
    }
    raw.audio.push(track);
    return track;
  }, at);

  return {
    project: loaded.name,
    added: true,
    sfx: { id: d.id, name: d.name, category: d.category, duration: d.duration, peakAt: d.peakAt },
    at,
    align,
    word: spoken,
    audio: written.entry,
    path: sfxPath(d),
    generated: installed === "written",
    validated: { duration: written.duration },
    warnings: warnings.length ? warnings : undefined,
    next: [
      `vid audio ${loaded.name} checks the mix; vid preview ${loaded.name} --from ${r3(Math.max(0, at - 3))} --to ${r3(at + 3)} to hear the timing`,
      "nudge --at by 0.05 to 0.1 s if it feels late or early; change volume in project.json (0.5 to 0.8 for effects, lower for beds)",
    ],
  };
}

export default {
  usage: USAGE,
  summary: `${SFX.length} original sound effects generated locally (UI, whooshes, impacts, risers, stingers, glitch, cartoon, ambience beds): list, find one for a moment, add it to a project on a word or time`,
  async run({ positional, flags }) {
    const [action, ...rest] = positional;
    if (action === "list") return list(flags);
    if (action === "find") return find(rest, flags);
    if (action === "add") return addSfx(rest, flags);
    if (action === "preview") return preview(rest);
    if (action === "install") return install(flags);
    throw new VidError(action ? `unknown sfx action: ${action}` : "missing sfx action", `usage: ${USAGE}`);
  },
} satisfies Command;
