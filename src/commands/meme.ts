import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "../lib/command";
import { appendGiphyCredits, downloadGiphy, GIPHY_ATTRIBUTION, type GiphyRating } from "../lib/integrations/giphy";
import {
  fetchOriginalImage, findFormats, findWord, freezeFrame, placeMeme, resolveMeme, type AddKind, type FreeRegion, imgflipTemplates, KINDS, MEME_RIGHTS, recordMemeSource, renderMeme, resolveTemplate, searchClips,
  searchTemplates, slug, suggestBox, templateImagePath, TONES, type ClipCandidate, type FreezeLook, type MemeFormat, type MemeKind,
  type MemeStyle, type Tone,
} from "../lib/integrations/memes";
import { clipYouTube, clipYouTubeAudio, RIGHTS_NOTICE } from "../lib/integrations/youtube";
import { loadProject, probeCached, resolveTimeline } from "../lib/project";
import { loadTranscript, transcriptPath } from "../lib/transcript";
import { ensureDir, parseTime, resolveAsset, VidError } from "../lib/utils";

const USAGE = [
  'vid meme add <project> <format id|name|query> (--word "<punchline word>" | --at <timeline seconds>) [--kind image|reaction|sound] [--duration 1.5] [--box x,y,w,h] [--pick N] [--name n]',
  'vid meme find "<what you want to express>" [--tone ironic|satirical|wholesome|absurd|self-deprecating] [--kind template|reaction|sound] [--count 5] [--project p] [--refs]',
  'vid meme templates "<query>" [--count 10] [--refresh]',
  'vid meme make <project> --template <imgflip id|name|format id|image path> --text "box 1" --text "box 2" [--style classic|modern] [--name n]',
  'vid meme clip <project> "<query>" [--kind reaction|sound] [--count 6] [--pick N --from <t> --to <t>] [--name n]',
  "vid meme freeze <project> --at <t> [--zoom 1.3] [--focus 0.5,0.35] [--look none|sepia|mono] [--name n]",
].join(" | ");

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

function numFlag(flag: string | true | undefined, fallback: number, min: number, max: number, name: string) {
  if (flag === undefined) return fallback;
  const n = Number(flag);
  if (!Number.isFinite(n) || n < min || n > max) throw new VidError(`--${name} must be a number from ${min} to ${max}`);
  return n;
}

function validName(name: string) {
  if (!/^[a-z0-9][a-z0-9-_]*$/i.test(name)) throw new VidError(`invalid --name: ${name}`, "use letters, digits, - and _ (no extension)");
  return name;
}

// The shared flag parser keeps only the last value of a repeated flag, so repeated --text is read from argv directly.
function collectTexts(flags: Record<string, string | true>) {
  const raw: string[] = [];
  const argv = process.argv.slice(2);
  if (argv[0] === "meme") {
    for (let i = 1; i < argv.length; i++) {
      const a = argv[i]!;
      if (a.startsWith("--text=")) raw.push(a.slice(7));
      else if (a === "--text" && argv[i + 1] !== undefined && !argv[i + 1]!.startsWith("--")) raw.push(argv[++i]!);
    }
  }
  if (!raw.length && typeof flags.text === "string") raw.push(flags.text);
  if (!raw.length)
    for (let i = 1; i <= 9; i++) {
      const v = flags[`text${i}`];
      if (typeof v === "string") raw.push(v);
      else if (v === undefined) break;
    }
  return raw.flatMap((t) => t.split("||")).map((t) => t.trim().replace(/\\n/g, "\n"));
}

function followUp(f: MemeFormat, project: string) {
  if (f.id === "record-scratch-freeze" || f.id === "to-be-continued")
    return [`vid meme freeze ${project} --at <t>${f.id === "to-be-continued" ? " --look sepia" : ""}`, `vid meme add ${project} record-scratch --at <t>`];
  const add = `vid meme add ${project} ${f.id} --word "<punchline word>"`;
  if (f.kind !== "template") return [add];
  const texts = (f.captionPattern ?? ["top", "bottom"]).map((p) => `--text "<${p.replace(/"/g, "'")}>"`).join(" ");
  return [add, `only if the person asks for a custom caption: vid meme make ${project} --template ${f.id} ${texts}`];
}

async function find(rest: string[], flags: Record<string, string | true>) {
  const intent = rest.join(" ").trim();
  if (!intent) throw new VidError("say what you want to express", 'vid meme find "I chose the hard way on purpose" --tone self-deprecating');
  const tone = oneOf<Tone>(flags.tone, TONES, "tone");
  const kind = oneOf<MemeKind>(flags.kind, KINDS, "kind");
  const count = intFlag(flags.count, 5, 1, 30, "count");
  const project = typeof flags.project === "string" ? flags.project : "<project>";
  const refs = flags.refs !== undefined;
  const matches = findFormats(intent, { tone, kind, count });
  return {
    intent,
    tone,
    kind,
    count: matches.length,
    results: matches.map(({ format: f, score, matched }) => ({
      id: f.id,
      name: f.name,
      kind: f.kind,
      tone: f.tone,
      score,
      matched,
      meaning: f.meaning,
      useWhen: f.useWhen,
      avoidWhen: f.avoidWhen,
      captionPattern: f.captionPattern ?? undefined,
      timing: f.timing,
      imgflipId: f.imgflipId ?? undefined,
      ...(refs ? { imageUrl: f.imgflipUrl, reference: f.reference, searchQueries: f.searchQueries } : {}),
      next: followUp(f, project),
    })),
    next: matches.length
      ? "pick the format whose meaning matches the joke (read avoidWhen), then run its first next command: vid meme add drops the original meme in just after the word, out of the face; see docs/agents/memes.md"
      : "no format matched: rephrase with plainer words (e.g. 'fail', 'choice', 'awkward', 'reveal'), drop --tone, or search directly with vid meme templates or vid meme clip",
  };
}

async function templates(rest: string[], flags: Record<string, string | true>) {
  const query = rest.join(" ").trim();
  const count = intFlag(flags.count, 10, 1, 100, "count");
  const list = await imgflipTemplates({ refresh: flags.refresh !== undefined });
  const results = searchTemplates(list.templates, query, count);
  return {
    query,
    count: results.length,
    total: list.templates.length,
    cached: list.cached,
    fetchedAt: list.fetchedAt,
    warning: list.warning,
    results,
    note: "\"layout\": true means vid knows where each text box sits; others get top/bottom text (classic) or a white caption bar (modern)",
    next: results.length
      ? `vid meme make <project> --template ${results[0]!.id} --text "..." --text "..."`
      : `nothing matched "${query}" in Imgflip's top ${list.templates.length}; try fewer words, search vid's own library (more templates than the top 100) with vid meme find "${query}" --kind template --refs, or use a local image with --template /path/to/image.png`,
  };
}

async function make(rest: string[], flags: Record<string, string | true>) {
  const loaded = await loadProject(rest[0]);
  if (typeof flags.template !== "string") throw new VidError("--template is required", `vid meme make ${loaded.name} --template drake --text "the old way" --text "the new way"`);
  const texts = collectTexts(flags);
  if (!texts.some(Boolean))
    throw new VidError("at least one --text is required", 'repeat --text once per box (--text "top" --text "bottom"), or separate boxes with "||"; text starting with "--" is read as a flag');
  const style = oneOf<MemeStyle>(flags.style, ["classic", "modern"], "style") ?? "classic";
  const template = await resolveTemplate(flags.template);
  const imagePath = await templateImagePath(template);
  const name = typeof flags.name === "string" ? validName(flags.name) : `${slug(template.format?.id ?? template.name, 30)}-${slug(texts.find(Boolean)!, 30)}`;
  const outPath = join(loaded.dir, "assets", "memes", `${name}.png`);
  const replaced = existsSync(outPath);
  const rendered = await renderMeme({ imagePath, texts, style, template, outPath });
  const src = `assets/memes/${name}.png`;
  const sources = await recordMemeSource(loaded.dir, {
    file: src,
    kind: "image",
    source: template.localPath ? "local" : "imgflip",
    url: template.url ?? template.localPath,
    template: { id: template.id, name: template.name },
    format: template.format?.id,
    texts,
    createdAt: new Date().toISOString(),
  });
  const box = suggestBox(loaded.project.format, rendered.width, rendered.height);
  return {
    project: loaded.name,
    src,
    path: outPath,
    replaced: replaced || undefined,
    template: { id: template.id, name: template.name, url: template.url, format: template.format?.id, boxCount: template.boxCount },
    style,
    ...rendered,
    sources,
    rights: MEME_RIGHTS,
    next: `open ${outPath} to check it, then add a layer: { "type": "image", "id": "${name}", "src": "${src}", "start": <t>, "end": <t + 2.5>, "box": ${JSON.stringify(box)}, "fit": "contain", "fadeIn": 0.1, "fadeOut": 0.15 } (check vid analyze freeRegions so it doesn't cover the face)`,
  };
}

type ClipKind = "reaction" | "sound";
type Loaded = Awaited<ReturnType<typeof loadProject>>;

async function clipSearch(loaded: Loaded, query: string, kind: ClipKind, flags: Record<string, string | true>) {
  const count = intFlag(flags.count, 6, 1, 20, "count");
  const rating = oneOf<GiphyRating>(flags.rating, ["g", "pg", "pg-13"], "rating") ?? "pg";
  const options = { query, kind, count, rating };
  const cacheFile = join(ensureDir(join(loaded.dir, ".cache")), "meme-clip-search.json");
  if (flags.pick !== undefined && existsSync(cacheFile)) {
    const cached = (await Bun.file(cacheFile).json().catch(() => undefined)) as { options: typeof options; candidates: ClipCandidate[]; searched: string } | undefined;
    if (cached && JSON.stringify(cached.options) === JSON.stringify(options))
      return { candidates: cached.candidates, searched: cached.searched, notes: [] as string[], count, reusedSearch: true };
  }
  const { candidates, notes, query: searched } = await searchClips(options);
  await Bun.write(cacheFile, JSON.stringify({ options, candidates, searched }));
  return { candidates, searched, notes, count, reusedSearch: false };
}

function pickCandidate(candidates: ClipCandidate[], flags: Record<string, string | true>, retry: string) {
  const pick = intFlag(flags.pick, 1, 1, Math.max(1, candidates.length), "pick");
  const c = candidates[pick - 1];
  if (!c) throw new VidError("there are no candidates to pick from", `search again: ${retry}`);
  return c;
}

async function downloadClip(loaded: Loaded, c: ClipCandidate, o: { kind: ClipKind; query: string; flags: Record<string, string | true> }) {
  const { kind, query, flags } = o;
  const createdAt = new Date().toISOString();
  if (c.source === "giphy") {
    const d = await downloadGiphy(loaded.dir, c.giphy!, query, loaded.project.fps);
    await appendGiphyCredits(loaded.dir, [d.credit]);
    const sources = await recordMemeSource(loaded.dir, {
      file: d.src, kind: "reaction", source: "giphy", pageUrl: c.url, title: c.title, creator: c.creator, query, attribution: "Powered by GIPHY", createdAt,
    });
    return { src: d.src, path: d.path, name: slug(c.title, 24), duration: d.duration, width: d.width ?? 480, height: d.height ?? 270, hasAudio: false, giphy: true, out: { duration: d.duration, width: d.width, height: d.height, sources, attribution: GIPHY_ATTRIBUTION } };
  }

  const duration = typeof c.duration === "number" ? c.duration : undefined;
  const from = flags.from === undefined ? 0 : parseTime(flags.from);
  const defaultLength = kind === "sound" ? 2 : 3;
  const to = flags.to === undefined ? Math.min(from + defaultLength, duration ?? from + defaultLength) : parseTime(flags.to);
  if (from < 0 || to <= from) throw new VidError(`--to (${to}s) must be after --from (${from}s)`);
  if (to - from > (kind === "sound" ? 15 : 30)) throw new VidError(`meme ${kind}s should be short; got ${to - from}s`, kind === "sound" ? "keep sounds under 15 s" : "keep reactions under 30 s, or use vid youtube clip for longer footage");
  const name = typeof flags.name === "string" ? validName(flags.name) : `${slug(c.title, 32)}-${c.id}`;
  const defaulted = flags.from === undefined || flags.to === undefined ? [`no --from/--to given: used ${from}s to ${to}s; check it and re-run with --from/--to if the moment is elsewhere`] : [];

  if (kind === "sound") {
    const outPath = join(loaded.dir, "assets", "memes", "sfx", `${name}.wav`);
    const a = await clipYouTubeAudio({ url: c.url, from, to, outPath, loudness: -16, trimSilence: true });
    const src = `assets/memes/sfx/${name}.wav`;
    const sources = await recordMemeSource(loaded.dir, {
      file: src, kind: "sound", source: "youtube", url: a.info.url, title: a.info.title, creator: a.info.channel, license: a.info.license, query, section: { from, to }, createdAt,
    });
    const warnings = [...defaulted, ...a.warnings];
    const seconds = Number(a.output.duration.toFixed(3));
    return { src, path: outPath, name, duration: seconds, width: 0, height: 0, hasAudio: true, giphy: false, out: { duration: seconds, loudness: a.loudness, source: a.info, sources, warnings: warnings.length ? warnings : undefined, rights: RIGHTS_NOTICE } };
  }

  const outPath = join(loaded.dir, "assets", "memes", `${name}.mp4`);
  const v = await clipYouTube({ url: c.url, from, to, maxHeight: 1080, fps: loaded.project.fps, outPath });
  const src = `assets/memes/${name}.mp4`;
  const sources = await recordMemeSource(loaded.dir, {
    file: src, kind: "reaction", source: "youtube", url: v.info.url, title: v.info.title, creator: v.info.channel, license: v.info.license, query, section: { from, to }, createdAt,
  });
  const video = v.output.video;
  const warnings = [...defaulted, ...v.warnings];
  const seconds = Number(v.output.duration.toFixed(3));
  return {
    src, path: outPath, name, duration: seconds, width: video?.width ?? 1920, height: video?.height ?? 1080, hasAudio: Boolean(v.output.audio), giphy: false,
    out: { duration: seconds, resolution: video ? `${video.width}x${video.height}` : undefined, hasAudio: Boolean(v.output.audio), source: v.info, sources, warnings: warnings.length ? warnings : undefined, rights: RIGHTS_NOTICE },
  };
}

async function clip(rest: string[], flags: Record<string, string | true>) {
  const [projectName, ...words] = rest;
  const loaded = await loadProject(projectName);
  const query = words.join(" ").trim();
  if (!query) throw new VidError("missing search query", `vid meme clip ${loaded.name} "vine boom" --kind sound`);
  const kind = oneOf<ClipKind>(flags.kind, ["reaction", "sound"], "kind") ?? "reaction";
  const { candidates, searched, notes, count, reusedSearch } = await clipSearch(loaded, query, kind, flags);
  const kindFlag = `--kind ${kind}`;
  if (flags.pick === undefined) {
    return {
      project: loaded.name,
      kind,
      query,
      searched,
      count: candidates.length,
      candidates: candidates.map(({ giphy, ...c }) => c),
      notes: notes.length ? notes : undefined,
      rights: MEME_RIGHTS,
      next: candidates.length
        ? kind === "sound"
          ? `vid meme clip ${loaded.name} "${query}" ${kindFlag} --count ${count} --pick 1 --from 0 --to 1.5 (sound effects are trimmed of leading silence and normalised to -16 LUFS); or place it straight away with vid meme add ${loaded.name} "${query}" ${kindFlag} --pick 1 --word "<punchline word>"`
          : `open preview urls or YouTube links to choose, then: vid meme clip ${loaded.name} "${query}" ${kindFlag} --count ${count} --pick 1 (YouTube picks also take --from/--to); or vid meme add ${loaded.name} "${query}" ${kindFlag} --pick 1 --word "<punchline word>" to place it too`
        : "no results: try a simpler query or the format's searchQueries from vid meme find",
    };
  }
  const c = pickCandidate(candidates, flags, `vid meme clip ${loaded.name} "${query}" ${kindFlag}`);
  const d = await downloadClip(loaded, c, { kind, query, flags });
  const common = { project: loaded.name, kind, query, picked: { index: c.index, source: c.source, title: c.title, url: c.url }, reusedSearch: reusedSearch || undefined, src: d.src, path: d.path };
  const placeHint = `or let vid place it: vid meme add ${loaded.name} "${query}" ${kindFlag} --pick ${c.index} --word "<punchline word>"`;
  if (kind === "sound")
    return { ...common, ...d.out, next: `add an audio track: { "id": "${d.name}", "src": "${d.src}", "start": <t>, "volume": 0.6 } with <t> on the beat right after the punchline word; no "duck" on sound effects (${placeHint})` };
  const box = JSON.stringify(suggestBox(loaded.project.format, d.width, d.height));
  return {
    ...common,
    ...d.out,
    next: d.giphy
      ? `add a layer: { "type": "video", "id": "${d.name}", "src": "${d.src}", "start": <t>, "end": <t + 1.2>, "loop": false, "box": ${box}, "fit": "contain" } where <t> is the beat right after the punchline word (${placeHint})`
      : `add a layer: { "type": "video", "id": "${d.name}", "src": "${d.src}", "start": <t>, "end": <t + 1.2>, "loop": false, "volume": 0.8, "box": ${box}, "fit": "contain" } (${placeHint})`,
  };
}

const ADD_KINDS = ["image", "reaction", "sound"] as const;
const r3 = (n: number) => Number(n.toFixed(3));

function parseBox(flag: string | true) {
  const parts = typeof flag === "string" ? flag.split(",").map(Number) : [];
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n)) || parts[2]! <= 0 || parts[3]! <= 0)
    throw new VidError("--box must be x,y,w,h fractions of the canvas", "e.g. --box 0.06,0.12,0.4,0.22 (paste a freeRegions box from vid analyze)");
  const [x, y, w, h] = parts as [number, number, number, number];
  return { x, y, w, h };
}

async function cachedFreeRegions(loaded: Loaded): Promise<FreeRegion[] | undefined> {
  const subject = loaded.project.layers.find((l) => l.type === "subject");
  if (!subject) return undefined;
  const file = join(loaded.dir, ".cache", `track-${subject.id}.json`);
  if (!existsSync(file)) return undefined;
  const cached = (await Bun.file(file).json().catch(() => undefined)) as { canvas?: { freeRegions?: FreeRegion[] } } | undefined;
  return cached?.canvas?.freeRegions;
}

async function wordTiming(loaded: Loaded, word: string) {
  const subject = loaded.project.layers.find((l) => l.type === "subject");
  if (!subject || subject.type !== "subject") throw new VidError("--word needs a subject layer with a transcript", "use --at <timeline seconds> instead");
  const transcript = await loadTranscript(loaded.dir, subject.src);
  if (!transcript) throw new VidError(`no transcript for ${subject.src}`, `run vid transcribe ${loaded.name}, or use --at <timeline seconds>`);
  const clips = subject.clips ?? [{ in: 0, out: (await probeCached(resolveAsset(loaded.dir, subject.src))).duration }];
  const found = findWord(transcript.words, clips, subject.start, word);
  if (!found.hits.length)
    throw new VidError(
      found.inSource ? `"${word}" is only spoken in parts that were cut from the timeline` : `"${word}" is not in the transcript of ${subject.src}`,
      found.inSource ? "pick a word from a kept clip, or use --at" : `check the spelling: jq -r .text ${transcriptPath(loaded.dir, subject.src)}; captions replace does not change the transcript`,
    );
  return found.hits;
}

function rebuild(project: string, ref: string, flags: Record<string, string | true>, extra: Record<string, string | number>) {
  const keep = ["kind", "duration", "box", "pick", "count", "rating", "from", "to", "name", "volume"];
  const parts = [`vid meme add ${project} "${ref}"`];
  for (const k of keep) if (flags[k] !== undefined && !(k in extra)) parts.push(flags[k] === true ? `--${k}` : `--${k} ${flags[k]}`);
  for (const [k, v] of Object.entries(extra)) parts.push(`--${k} ${v}`);
  return parts.join(" ");
}

function uniqueId(raw: { layers: { id: string }[]; audio?: { id: string }[] }, base: string) {
  const taken = new Set([...raw.layers.map((l) => l.id), ...(raw.audio ?? []).map((a) => a.id)]);
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

async function writeValidated(loaded: Loaded, mutate: (raw: any) => Record<string, unknown>, start: number) {
  const original = await Bun.file(loaded.file).text();
  const raw = JSON.parse(original);
  raw.audio ??= [];
  const entry = mutate(raw);
  await Bun.write(loaded.file, JSON.stringify(raw, null, 2) + "\n");
  try {
    const t = await resolveTimeline(await loadProject(loaded.name));
    if (start >= t.duration) throw new VidError(`start ${start}s is past the end of the timeline (${r3(t.duration)}s)`, "use an --at inside the timeline (vid validate prints the duration)");
    return { entry, duration: r3(t.duration) };
  } catch (e) {
    await Bun.write(loaded.file, original);
    const err = e instanceof VidError ? e : new VidError((e as Error).message);
    throw new VidError(`not added, project.json left unchanged: ${err.message}`, err.hint);
  }
}

async function add(rest: string[], flags: Record<string, string | true>) {
  const [projectName, ...words] = rest;
  const loaded = await loadProject(projectName);
  const ref = words.join(" ").trim();
  if (!ref) throw new VidError("say which meme to add", `vid meme add ${loaded.name} this-is-fine --word "fine" (vid meme find "<the joke>" suggests ids)`);
  const kindFlag = oneOf<AddKind>(flags.kind, ADD_KINDS, "kind");
  const meme = resolveMeme(ref, kindFlag);
  const kind = meme.kind;
  const f = meme.format;
  const hasAt = flags.at !== undefined && flags.at !== true;
  const word = typeof flags.word === "string" ? flags.word : undefined;
  if (hasAt === Boolean(word)) throw new VidError(hasAt ? "pass --at or --word, not both" : "say when: --word \"<punchline word>\" or --at <timeline seconds>", `vid meme add ${loaded.name} "${ref}" --word "fine"`);
  const length = numFlag(flags.duration, kind === "image" ? 1.5 : 1.2, 0.3, 10, "duration");
  const box = flags.box !== undefined ? parseBox(flags.box) : undefined;

  let start: number;
  let spoken: Record<string, unknown> | undefined;
  if (word) {
    const hits = await wordTiming(loaded, word);
    if (hits.length > 1)
      return {
        project: loaded.name,
        added: false,
        word,
        occurrences: hits.map((h, i) => ({ n: i + 1, ...h })),
        note: `"${word}" is spoken ${hits.length} times; nothing was written. Pick the occurrence that carries the punchline (read context) and run its next command; each --at is already just after the word ends`,
        next: hits.map((h) => rebuild(loaded.name, ref, flags, { at: h.at })),
      };
    const h = hits[0]!;
    start = h.at;
    spoken = { text: word, wordStart: h.wordStart, wordEnd: h.wordEnd, sourceStart: h.sourceStart, context: h.context };
  } else start = parseTime(flags.at);
  if (start < 0) throw new VidError("--at must be 0 or later");
  start = r3(start);

  const memeInfo = { id: f?.id, name: f?.name ?? ref, matchedBy: meme.matchedBy, meaning: f?.meaning, avoidWhen: f?.avoidWhen };
  const nearby = loaded.project.layers.filter((l) => l.id.startsWith("meme-") && "start" in l && Math.abs(l.start - start) < 8).map((l) => `${l.id} at ${(l as { start: number }).start}s`);
  const warnings: string[] = [];
  if (nearby.length && kind !== "sound") warnings.push(`another meme is within 8 s (${nearby.join(", ")}); in a short, keep about one meme every 8 to 10 s`);

  let src: string;
  let path: string;
  let sources: string;
  let extra: Record<string, unknown> = {};
  let placement: string | undefined;
  let written: { entry: Record<string, unknown>; duration: number };

  if (kind === "image") {
    const template = await resolveTemplate(f ? f.imgflipId! : ref);
    const name = typeof flags.name === "string" ? validName(flags.name) : slug(f?.id ?? template.name, 30);
    const img = await fetchOriginalImage(template, loaded.dir, name);
    ({ src, path } = img);
    sources = await recordMemeSource(loaded.dir, {
      file: src, kind: "image", source: template.localPath ? "local" : "imgflip", url: template.url ?? template.localPath,
      template: { id: template.id, name: template.name }, format: f?.id, createdAt: new Date().toISOString(),
    });
    const placed = box ? { box, placement: "--box" } : placeMeme(loaded.project.format, img.width, img.height, await cachedFreeRegions(loaded));
    placement = placed.placement;
    extra = { image: { width: img.width, height: img.height, original: true } };
    written = await writeValidated(loaded, (raw) => {
      const layer = { type: "image", id: uniqueId(raw, `meme-${name}`), src, start, end: r3(start + length), box: placed.box, fit: "contain", fadeIn: 0.15, fadeOut: 0.15 };
      let i = raw.layers.length;
      while (i > 0 && raw.layers[i - 1].type === "captions") i--;
      raw.layers.splice(i, 0, layer);
      return layer;
    }, start);
  } else {
    const { candidates, searched, notes, count, reusedSearch } = await clipSearch(loaded, meme.query, kind, flags);
    if (flags.pick === undefined)
      return {
        project: loaded.name,
        added: false,
        kind,
        meme: memeInfo,
        at: start,
        word: spoken,
        searched,
        count: candidates.length,
        candidates: candidates.map(({ giphy, ...c }) => c),
        notes: notes.length ? notes : undefined,
        rights: MEME_RIGHTS,
        note: "nothing was written yet: choose a candidate (open preview urls or YouTube links), then re-run with --pick",
        next: candidates.length
          ? rebuild(loaded.name, ref, flags, { at: start, count, pick: 1, ...(kind === "sound" && flags.to === undefined ? { from: 0, to: 1.5 } : {}) })
          : `no results: try a simpler query with --kind ${kind}, or another format from vid meme find`,
      };
    const c = pickCandidate(candidates, flags, rebuild(loaded.name, ref, flags, { at: start }));
    const d = await downloadClip(loaded, c, { kind, query: meme.query, flags });
    ({ src, path } = d);
    const { sources: s, ...out } = d.out;
    sources = s;
    extra = { picked: { index: c.index, source: c.source, title: c.title, url: c.url }, reusedSearch: reusedSearch || undefined, ...out };
    const name = typeof flags.name === "string" ? validName(flags.name) : slug(f?.id ?? meme.query, 24);
    if (kind === "sound") {
      const volume = numFlag(flags.volume, 0.6, 0, 2, "volume");
      written = await writeValidated(loaded, (raw) => {
        const track = { id: uniqueId(raw, `sfx-${name}`), src, start, volume };
        raw.audio.push(track);
        return track;
      }, start);
    } else {
      const placed = box ? { box, placement: "--box" } : placeMeme(loaded.project.format, d.width, d.height, await cachedFreeRegions(loaded));
      placement = placed.placement;
      const loop = d.giphy && d.duration !== undefined && d.duration < length;
      const end = r3(start + (loop || d.duration === undefined ? length : Math.min(length, d.duration)));
      written = await writeValidated(loaded, (raw) => {
        const layer = {
          type: "video", id: uniqueId(raw, `meme-${name}`), src, start, end, loop, ...(d.hasAudio ? { volume: numFlag(flags.volume, 0.8, 0, 2, "volume") } : {}),
          box: placed.box, fit: "contain", fadeIn: 0.15, fadeOut: 0.15,
        };
        let i = raw.layers.length;
        while (i > 0 && raw.layers[i - 1].type === "captions") i--;
        raw.layers.splice(i, 0, layer);
        return layer;
      }, start);
    }
  }

  const entry = written.entry as { id: string; end?: number };
  const visual = kind !== "sound";
  return {
    project: loaded.name,
    added: true,
    kind,
    meme: memeInfo,
    at: start,
    word: spoken,
    [visual ? "layer" : "audio"]: entry,
    placement,
    src,
    path,
    ...extra,
    sources,
    rights: MEME_RIGHTS,
    validated: { duration: written.duration },
    warnings: warnings.length ? warnings : undefined,
    next: visual
      ? [
          `vid snapshot ${loaded.name} --at ${r3(start + 0.3)},${r3(Math.max(start + 0.3, entry.end! - 0.2))} and open the PNGs: meme recognisable, face not covered`,
          `optional pop on the cut (one sound per beat): vid meme add ${loaded.name} "pop" --kind sound --at ${start} (vine-boom or record-scratch for a harder hit)`,
        ]
      : [`vid preview ${loaded.name} --from ${r3(Math.max(0, start - 3))} --to ${r3(start + 3)} and judge the hit; nudge --at by 0.07 to 0.13 s if it feels late`],
  };
}

async function freeze(rest: string[], flags: Record<string, string | true>) {
  const loaded = await loadProject(rest[0]);
  if (flags.at === undefined || flags.at === true) throw new VidError("--at is required", `vid meme freeze ${loaded.name} --at 4.2 (timeline seconds)`);
  const at = parseTime(flags.at);
  const zoom = numFlag(flags.zoom, 1, 1, 3, "zoom");
  let focus = { x: 0.5, y: 0.35 };
  if (typeof flags.focus === "string") {
    const [x, y] = flags.focus.split(",").map(Number);
    if (!(x! >= 0 && x! <= 1 && y! >= 0 && y! <= 1)) throw new VidError("--focus must be x,y fractions of the canvas", "e.g. --focus 0.5,0.3 (use canvas.union and headTop from vid analyze)");
    focus = { x: x!, y: y! };
  }
  const look = oneOf<FreezeLook>(flags.look, ["none", "sepia", "mono"], "look") ?? "none";
  const name = typeof flags.name === "string" ? validName(flags.name) : `freeze-${String(Number(at.toFixed(2))).replace(".", "_")}${zoom > 1 ? `-z${String(zoom).replace(".", "_")}` : ""}${look !== "none" ? `-${look}` : ""}`;
  const outPath = join(loaded.dir, "assets", "memes", `${name}.png`);
  const result = await freezeFrame(loaded, { at, zoom, focus, look, outPath });
  const src = `assets/memes/${name}.png`;
  const sources = await recordMemeSource(loaded.dir, { file: src, kind: "freeze", source: "project", title: `frame at ${at}s`, createdAt: new Date().toISOString() });
  const end = Number((at + 1.5).toFixed(2));
  return {
    project: loaded.name,
    src,
    path: outPath,
    at,
    zoom,
    focus,
    look,
    width: result.width,
    height: result.height,
    sources,
    note: "this is a still of the rendered frame at --at; layers added later will not appear in it, so make freezes last. The voice keeps playing underneath unless you cut the clips around it.",
    next: `add a full-canvas layer near the top of the stack: { "type": "image", "id": "${name}", "src": "${src}", "start": ${at}, "end": ${end}, "fit": "cover" }, plus a record scratch: vid meme clip ${loaded.name} "record scratch" --kind sound`,
  };
}

export default {
  usage: USAGE,
  summary: "insert recognisable memes at the right beat: find the meme that fits a line, add the original image, reaction clip or meme sound on a spoken word; also caption templates, freeze frames",
  async run({ positional, flags }) {
    const [action, ...rest] = positional;
    if (action === "add") return add(rest, flags);
    if (action === "find") return find(rest, flags);
    if (action === "templates") return templates(rest, flags);
    if (action === "make") return make(rest, flags);
    if (action === "clip") return clip(rest, flags);
    if (action === "freeze") return freeze(rest, flags);
    throw new VidError(action ? `unknown meme action: ${action}` : "missing meme action", `usage: ${USAGE}`);
  },
} satisfies Command;
