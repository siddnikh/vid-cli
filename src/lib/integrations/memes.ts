import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { createCanvas, loadImage, type SKRSContext2D } from "@napi-rs/canvas";
import { compile } from "../compile";
import { CACHE_HOME, getEnv } from "../config";
import { ffmpeg } from "../ffmpeg";
import type { Loaded } from "../project";
import { FORMATS as CANVAS } from "../schema";
import { fontFamily } from "../text";
import { toTimeline, type Word } from "../transcript";
import { ensureDir, hash, VidError } from "../utils";
import { searchGiphy, type GiphyRating, type GiphyResult } from "./giphy";
import { searchYouTube } from "./youtube";
import formatsData from "../memes/formats.json";

export const KINDS = ["template", "reaction", "sound"] as const;
export const TONES = ["ironic", "satirical", "wholesome", "absurd", "self-deprecating"] as const;
export type MemeKind = (typeof KINDS)[number];
export type Tone = (typeof TONES)[number];

export type MemeBox = { x: number; y: number; w: number; h: number; dark?: boolean; align?: "left" | "center" };

export type MemeFormat = {
  id: string;
  name: string;
  kind: MemeKind;
  tone: Tone[];
  meaning: string;
  useWhen: string;
  avoidWhen: string;
  captionPattern: string[] | null;
  timing: string;
  searchQueries: string[];
  imgflipId: string | null;
  imgflipUrl?: string;
  tags: string[];
  boxes?: MemeBox[];
  /** Know Your Meme page for the format, only where it was fetched and resolved. */
  reference?: string;
};

export const MEME_FORMATS = formatsData as MemeFormat[];

export const MEME_RIGHTS =
  "Meme images and clips are copyrighted by their owners. Reuse as commentary or parody is a judgement the person makes for their own platform and country; record every source and tell them what was used and from where.";

const STOP = new Set(
  "a an and are as at be but by for from has have i im in into is it its me my of on or our so that the their them then there they this to was we were what when where which who will with you your about just want show say saying how get got make made one way after thing things really very like dont do did does been being some any also while".split(" "),
);

function stem(word: string) {
  let w = word;
  if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
  else if (w.length > 4 && w.endsWith("es")) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
  if (w.length > 4 && w.endsWith("e")) w = w.slice(0, -1);
  return w;
}

const normalise = (s: string) => s.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const tokens = (s: string) => normalise(s).split(" ").filter((w) => w && !STOP.has(w)).map(stem);

export type FormatMatch = { format: MemeFormat; score: number; matched: string[] };

export function findFormats(intent: string, o: { tone?: Tone; kind?: MemeKind; count: number }): FormatMatch[] {
  const phrase = ` ${normalise(intent)} `;
  const query = new Set(tokens(intent));
  const toneWords = TONES.filter((t) => phrase.includes(` ${normalise(t)} `));
  const matches: FormatMatch[] = [];
  for (const f of MEME_FORMATS) {
    if (o.kind && f.kind !== o.kind) continue;
    if (o.tone && !f.tone.includes(o.tone)) continue;
    let score = 0;
    const matched = new Set<string>();
    const field = (text: string, weight: number) => {
      for (const t of new Set(tokens(text))) if (query.has(t)) {
        score += weight;
        matched.add(t);
      }
    };
    for (const tag of f.tags) {
      const n = normalise(tag);
      if (n.includes(" ") && phrase.includes(` ${n} `)) {
        score += 4;
        matched.add(n);
      }
    }
    field(f.tags.join(" "), 2);
    field(f.name, 2);
    field(f.meaning, 1.5);
    field(f.useWhen, 1);
    field(f.searchQueries.join(" "), 0.5);
    if (score === 0) continue;
    score += toneWords.filter((t) => f.tone.includes(t)).length;
    matches.push({ format: f, score: Number(score.toFixed(2)), matched: [...matched] });
  }
  return matches.sort((a, b) => b.score - a.score || a.format.id.localeCompare(b.format.id)).slice(0, o.count);
}

export function formatById(id: string) {
  return MEME_FORMATS.find((f) => f.id === id);
}

const layoutFor = (imgflipId: string) => MEME_FORMATS.find((f) => f.kind === "template" && f.imgflipId === imgflipId && f.boxes);

export type ImgflipTemplate = { id: string; name: string; url: string; width: number; height: number; box_count: number; captions?: number };

const DEFAULT_IMGFLIP = "https://api.imgflip.com";
const DAY = 24 * 60 * 60 * 1000;

const imgflipBase = () => (getEnv("VID_IMGFLIP_BASE_URL") ?? DEFAULT_IMGFLIP).replace(/\/+$/, "");
const imgflipCacheFile = (base: string) => join(CACHE_HOME, base === DEFAULT_IMGFLIP ? "imgflip.json" : `imgflip-${hash(base)}.json`);

type ImgflipCache = { base: string; fetchedAt: string; templates: ImgflipTemplate[] };

export async function imgflipTemplates(o: { refresh?: boolean } = {}) {
  const base = imgflipBase();
  const file = imgflipCacheFile(base);
  let cached: ImgflipCache | undefined;
  if (existsSync(file)) cached = (await Bun.file(file).json().catch(() => undefined)) as ImgflipCache | undefined;
  const age = cached ? Date.now() - Date.parse(cached.fetchedAt) : Infinity;
  if (cached && !o.refresh && age < DAY) return { templates: cached.templates, cached: true, fetchedAt: cached.fetchedAt, warning: undefined };

  let error: VidError;
  try {
    const res = await fetch(`${base}/get_memes`);
    if (!res.ok) throw new VidError(`Imgflip returned ${res.status}`, "retry later");
    const body = (await res.json()) as { success?: boolean; error_message?: string; data?: { memes?: any[] } };
    if (!body.success || !Array.isArray(body.data?.memes)) throw new VidError(`Imgflip error: ${body.error_message ?? "unexpected response"}`, "retry later");
    const templates: ImgflipTemplate[] = body.data!.memes!.map((m) => ({
      id: String(m.id),
      name: String(m.name),
      url: String(m.url),
      width: Number(m.width),
      height: Number(m.height),
      box_count: Number(m.box_count),
      captions: typeof m.captions === "number" ? m.captions : undefined,
    }));
    const fresh: ImgflipCache = { base, fetchedAt: new Date().toISOString(), templates };
    ensureDir(CACHE_HOME);
    await Bun.write(file, JSON.stringify(fresh));
    return { templates, cached: false, fetchedAt: fresh.fetchedAt, warning: undefined };
  } catch (e) {
    error = e instanceof VidError ? e : new VidError(`could not reach Imgflip: ${(e as Error).message}`, "check the network connection");
  }
  if (cached) return { templates: cached.templates, cached: true, fetchedAt: cached.fetchedAt, warning: `Imgflip unreachable (${error.message}); using the list from ${cached.fetchedAt}` };
  throw error;
}

export function searchTemplates(templates: ImgflipTemplate[], query: string, count: number) {
  const q = tokens(query);
  const phrase = normalise(query);
  const fromLibrary = new Map<string, string>();
  for (const f of MEME_FORMATS)
    if (f.kind === "template" && f.imgflipId && (normalise(f.name).includes(phrase) || f.id === phrase.replace(/ /g, "-") || f.tags.some((t) => normalise(t) === phrase)))
      fromLibrary.set(f.imgflipId, f.id);
  const scored = templates.map((t, rank) => {
    const name = normalise(t.name);
    const nameTokens = new Set(tokens(t.name));
    let score = 0;
    if (!q.length) score = 1;
    else {
      if (name === phrase) score += 10;
      else if (name.includes(phrase)) score += 5;
      for (const w of q) if (nameTokens.has(w) || name.includes(w)) score += 2;
      if (fromLibrary.has(t.id)) score += 4;
    }
    return { t, score, rank };
  });
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.rank - b.rank)
    .slice(0, count)
    .map(({ t }) => {
      const layout = layoutFor(t.id);
      return { ...t, format: layout?.id ?? fromLibrary.get(t.id), layout: Boolean(layout) };
    });
}

export type ResolvedTemplate = { id: string; name: string; url?: string; localPath?: string; boxCount: number; format?: MemeFormat };

export async function resolveTemplate(ref: string): Promise<ResolvedTemplate> {
  if (/\.(png|jpe?g|webp)$/i.test(ref)) {
    if (!existsSync(ref)) throw new VidError(`template image not found: ${ref}`, "pass an absolute path to a .png or .jpg, an Imgflip id, or a template name");
    return { id: `file-${hash(ref)}`, name: ref.split("/").pop()!, localPath: ref, boxCount: 2 };
  }
  const libraryFormat = MEME_FORMATS.find((f) => f.kind === "template" && f.imgflipId && (f.id === ref || normalise(f.name) === normalise(ref)));
  const id = libraryFormat?.imgflipId ?? (/^\d+$/.test(ref) ? ref : undefined);
  const stored = id ? MEME_FORMATS.find((f) => f.kind === "template" && f.imgflipId === id && f.imgflipUrl) : undefined;
  const fromLibrary = (f: MemeFormat): ResolvedTemplate => ({ id: f.imgflipId!, name: f.name, url: f.imgflipUrl, boxCount: f.boxes?.length ?? f.captionPattern?.length ?? 2, format: f });
  let templates: ImgflipTemplate[];
  try {
    ({ templates } = await imgflipTemplates());
  } catch (e) {
    if (stored) return fromLibrary(stored);
    throw e;
  }
  let template = id ? templates.find((t) => t.id === id) : undefined;
  if (!template && !id) template = searchTemplates(templates, ref, 1)[0];
  if (!template && stored) return fromLibrary(stored);
  if (!template) {
    throw new VidError(
      id ? `template ${ref} is not in Imgflip's current top-100 list` : `no Imgflip template matches "${ref}"`,
      `search with: vid meme templates "${ref}" (or pass a local image file as --template /path/to/template.png)`,
    );
  }
  return { id: template.id, name: template.name, url: template.url, boxCount: template.box_count, format: layoutFor(template.id) ?? libraryFormat };
}

async function fetchImage(url: string, path: string) {
  let res: Response;
  try {
    res = await fetch(url);
  } catch (e) {
    throw new VidError(`could not download the template image: ${(e as Error).message}`, "check the network connection");
  }
  if (!res.ok) throw new VidError(`template image download failed (${res.status})`, "retry, or pick another template");
  await Bun.write(path, await res.arrayBuffer());
}

export async function templateImagePath(t: ResolvedTemplate) {
  if (t.localPath) return t.localPath;
  const dir = ensureDir(join(CACHE_HOME, "imgflip"));
  const path = join(dir, `${t.id}-${hash(t.url)}${extname(new URL(t.url!).pathname) || ".jpg"}`);
  if (!existsSync(path)) await fetchImage(t.url!, path);
  return path;
}

const firstExisting = (paths: string[]) => paths.find((p) => existsSync(p));

const IMPACT_FONTS = [
  "/System/Library/Fonts/Supplemental/Impact.ttf",
  "/Library/Fonts/Impact.ttf",
  "/usr/share/fonts/truetype/msttcorefonts/Impact.ttf",
  "/usr/share/fonts/TTF/impact.ttf",
  "/System/Library/Fonts/Supplemental/Arial Black.ttf",
  "/usr/share/fonts/truetype/msttcorefonts/Arial_Black.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
];
const SANS_BOLD_FONTS = [
  "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
  "/usr/share/fonts/truetype/msttcorefonts/Arial_Bold.ttf",
  "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
];

function pickFont(candidates: string[]) {
  const path = firstExisting(candidates);
  return path ? { family: fontFamily(path), path } : { family: "sans-serif", path: undefined };
}

function wrapLines(ctx: SKRSContext2D, text: string, maxWidth: number) {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(candidate).width > maxWidth) {
        lines.push(line);
        line = word;
      } else line = candidate;
    }
    lines.push(line);
  }
  return lines;
}

function fitText(ctx: SKRSContext2D, text: string, family: string, w: number, h: number, maxSize: number) {
  const lineHeight = 1.1;
  let lo = 6;
  let hi = Math.max(lo, Math.floor(maxSize));
  let best = { size: lo, lines: [text] };
  while (lo <= hi) {
    const size = Math.floor((lo + hi) / 2);
    ctx.font = `${size}px ${family}`;
    const lines = wrapLines(ctx, text, w);
    const fits = lines.length * size * lineHeight <= h && lines.every((l) => ctx.measureText(l).width <= w);
    if (fits) {
      best = { size, lines };
      lo = size + 1;
    } else hi = size - 1;
  }
  return { ...best, lineHeight };
}

export type MemeStyle = "classic" | "modern";
type PlacedBox = MemeBox & { valign: "top" | "middle" | "bottom" };

function boxesFor(texts: string[], template: ResolvedTemplate, style: MemeStyle): { bar: string[]; boxes: { text: string; box: PlacedBox }[] } {
  const layout = template.format?.boxes;
  const name = template.format?.name ?? template.name;
  if (layout) {
    if (style === "modern" && texts.length === layout.length + 1)
      return { bar: [texts[0]!], boxes: texts.slice(1).map((text, i) => ({ text, box: { ...layout[i]!, valign: "middle" as const } })).filter((b) => b.text) };
    if (texts.length > layout.length)
      throw new VidError(
        `${name} has ${layout.length} text box${layout.length === 1 ? "" : "es"}, got ${texts.length} texts`,
        style === "modern"
          ? `pass ${layout.length} texts, or ${layout.length + 1} to put the first one in the top bar`
          : `pass at most ${layout.length} --text values; captionPattern in "vid meme find" says what goes in each box`,
      );
    return { bar: [], boxes: texts.map((text, i) => ({ text, box: { ...layout[i]!, valign: "middle" as const } })).filter((b) => b.text) };
  }
  if (style === "modern") return { bar: texts.filter(Boolean), boxes: [] };
  if (texts.length > 2)
    throw new VidError(
      `vid has no box layout for "${name}", so classic style only supports top and bottom text (got ${texts.length} texts)`,
      "use --style modern (all texts go in the white bar above the image), or pick a template with a layout (\"layout\": true in vid meme templates)",
    );
  const top: PlacedBox = { x: 0.03, y: 0.02, w: 0.94, h: 0.24, valign: "top" };
  const bottom: PlacedBox = { x: 0.03, y: 0.74, w: 0.94, h: 0.24, valign: "bottom" };
  return { bar: [], boxes: texts.map((text, i) => ({ text, box: i === 0 ? top : bottom })).filter((b) => b.text) };
}

export async function renderMeme(o: { imagePath: string; texts: string[]; style: MemeStyle; template: ResolvedTemplate; outPath: string }) {
  const img = await loadImage(await Bun.file(o.imagePath).arrayBuffer());
  const scale = img.width < 800 ? 800 / img.width : img.width > 1600 ? 1600 / img.width : 1;
  const W = Math.round(img.width * scale);
  const H = Math.round(img.height * scale);
  const plan = boxesFor(o.texts, o.template, o.style);
  const impact = pickFont(IMPACT_FONTS);
  const sans = pickFont(SANS_BOLD_FONTS);
  const font = o.style === "classic" ? impact : sans;

  const measure = createCanvas(8, 8).getContext("2d");
  const barPad = Math.round(W * 0.04);
  const barSize = Math.round(W * 0.052);
  const barLineHeight = 1.25;
  let barLines: string[] = [];
  if (plan.bar.length) {
    measure.font = `${barSize}px ${sans.family}`;
    barLines = wrapLines(measure, plan.bar.join("\n"), W - 2 * barPad);
  }
  const barH = barLines.length ? Math.round(barLines.length * barSize * barLineHeight + 2 * barPad) : 0;

  const canvas = createCanvas(W, H + barH);
  const ctx = canvas.getContext("2d");
  if (barH) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, W, barH);
    ctx.fillStyle = "#111111";
    ctx.font = `${barSize}px ${sans.family}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    barLines.forEach((line, i) => ctx.fillText(line, barPad, barPad + barSize * barLineHeight * (i + 0.5)));
  }
  ctx.drawImage(img, 0, barH, W, H);

  const sized = plan.boxes.map(({ text, box }) => {
    const content = o.style === "classic" ? text.toUpperCase() : text;
    const bw = box.w * W;
    const bh = box.h * H;
    const pad = Math.max(2, Math.round(Math.min(bw, bh) * 0.04));
    const maxSize = Math.min(bh, W * (o.style === "classic" ? 0.11 : 0.075));
    return { content, box, bw, bh, pad, maxSize, fit: fitText(ctx, content, font.family, bw - 2 * pad, bh - 2 * pad, maxSize) };
  });
  const smallest = Math.min(...sized.map((s) => s.fit.size));
  const placed = [];
  for (const s of sized) {
    const { content, box, bw, bh, pad } = s;
    const bx = box.x * W;
    const by = barH + box.y * H;
    const fit = s.fit.size > smallest * 1.6 ? fitText(ctx, content, font.family, bw - 2 * pad, bh - 2 * pad, Math.floor(smallest * 1.6)) : s.fit;
    const blockH = fit.lines.length * fit.size * fit.lineHeight;
    const top = box.valign === "top" ? by + pad : box.valign === "bottom" ? by + bh - pad - blockH : by + (bh - blockH) / 2;
    const left = box.align === "left";
    ctx.font = `${fit.size}px ${font.family}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = left ? "left" : "center";
    ctx.lineJoin = "round";
    const x = left ? bx + pad : bx + bw / 2;
    fit.lines.forEach((line, i) => {
      const y = top + fit.size * fit.lineHeight * (i + 0.5);
      if (box.dark) {
        ctx.fillStyle = "#111111";
        ctx.fillText(line, x, y);
        return;
      }
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = Math.max(2, fit.size * (o.style === "classic" ? 0.16 : 0.12));
      ctx.strokeText(line, x, y);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(line, x, y);
    });
    placed.push({ text: content, x: Math.round(bx), y: Math.round(by), w: Math.round(bw), h: Math.round(bh), fontSize: fit.size, lines: fit.lines.length, dark: Boolean(box.dark) });
  }
  ensureDir(join(o.outPath, ".."));
  await Bun.write(o.outPath, await canvas.encode("png"));
  return {
    width: W,
    height: H + barH,
    bar: barH ? { height: barH, lines: barLines.length } : undefined,
    boxes: placed,
    font: font.path ?? "system sans-serif",
    fontFallback: o.style === "classic" && !font.path?.includes("Impact") ? "Impact not found; used a bold fallback" : undefined,
  };
}

export type MemeSource = {
  file: string;
  kind: "image" | "reaction" | "sound" | "freeze";
  source: "imgflip" | "local" | "giphy" | "youtube" | "project";
  url?: string;
  pageUrl?: string;
  title?: string;
  creator?: string;
  license?: string;
  template?: { id: string; name: string };
  format?: string;
  texts?: string[];
  query?: string;
  section?: { from: number; to: number };
  attribution?: string;
  createdAt: string;
};

export async function recordMemeSource(projectDir: string, record: MemeSource) {
  const path = join(ensureDir(join(projectDir, "assets", "memes")), "SOURCES.json");
  let existing: MemeSource[] = [];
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

export function slug(s: string, max = 40) {
  return normalise(s).replace(/ /g, "-").slice(0, max).replace(/-+$/, "") || "meme";
}

export function suggestBox(format: keyof typeof CANVAS, width: number, height: number) {
  const canvas = CANVAS[format];
  const w = format === "vertical" ? 0.84 : 0.5;
  const h = Math.min(format === "vertical" ? 0.5 : 0.8, (w * canvas.width * height) / width / canvas.height);
  const r = (n: number) => Number(n.toFixed(3));
  return { x: r((1 - w) / 2), y: format === "vertical" ? 0.1 : r((1 - h) / 2), w: r(w), h: r(h) };
}

export type FreezeLook = "none" | "sepia" | "mono";

export async function freezeFrame(loaded: Loaded, o: { at: number; zoom: number; focus: { x: number; y: number }; look: FreezeLook; outPath: string }) {
  const work = mkdtempSync(join(tmpdir(), "vid-freeze-"));
  try {
    const job = await compile(loaded, "final", { kind: "frames", dir: work, times: [o.at] });
    if (o.at >= job.duration) throw new VidError(`--at ${o.at}s is past the end of the timeline (${job.duration.toFixed(2)}s)`);
    await ffmpeg(job.args);
    const img = await loadImage(await Bun.file(join(work, "frame-001.png")).arrayBuffer());
    const W = img.width;
    const H = img.height;
    const sw = W / o.zoom;
    const sh = H / o.zoom;
    const sx = Math.min(W - sw, Math.max(0, o.focus.x * W - sw / 2));
    const sy = Math.min(H - sh, Math.max(0, o.focus.y * H - sh / 2));
    const canvas = createCanvas(W, H);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, W, H);
    if (o.look !== "none") {
      const data = ctx.getImageData(0, 0, W, H);
      const p = data.data;
      for (let i = 0; i < p.length; i += 4) {
        const r = p[i]!;
        const g = p[i + 1]!;
        const b = p[i + 2]!;
        if (o.look === "mono") {
          const l = 0.299 * r + 0.587 * g + 0.114 * b;
          p[i] = p[i + 1] = p[i + 2] = l;
        } else {
          p[i] = Math.min(255, 0.393 * r + 0.769 * g + 0.189 * b);
          p[i + 1] = Math.min(255, 0.349 * r + 0.686 * g + 0.168 * b);
          p[i + 2] = Math.min(255, 0.272 * r + 0.534 * g + 0.131 * b);
        }
      }
      ctx.putImageData(data, 0, 0);
    }
    ensureDir(join(o.outPath, ".."));
    await Bun.write(o.outPath, await canvas.encode("png"));
    return { width: W, height: H, duration: job.duration, crop: { x: Math.round(sx), y: Math.round(sy), w: Math.round(sw), h: Math.round(sh) } };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export type ClipCandidate = {
  index: number;
  source: "giphy" | "youtube";
  id: string;
  title: string;
  url: string;
  preview?: string;
  duration?: number | null;
  channel?: string | null;
  creator?: string;
  giphy?: GiphyResult;
};

export async function searchClips(o: { query: string; kind: "reaction" | "sound"; count: number; rating: GiphyRating }) {
  const notes: string[] = [];
  const found: Omit<ClipCandidate, "index">[] = [];
  if (o.kind === "reaction") {
    if (getEnv("GIPHY_API_KEY")) {
      try {
        for (const g of await searchGiphy({ query: o.query, type: "gifs", count: o.count, rating: o.rating }))
          found.push({ source: "giphy", id: g.id, title: g.title, url: g.pageUrl, preview: g.preview, creator: g.username, giphy: g });
      } catch (e) {
        notes.push(`GIPHY search failed: ${(e as Error).message}`);
      }
    } else notes.push("GIPHY skipped: no GIPHY_API_KEY (free key at https://developers.giphy.com/dashboard/); showing YouTube only");
  }
  const ytQuery = o.kind === "sound" && !/\b(sound|sfx|effect)\b/i.test(o.query) ? `${o.query} sound effect` : o.query;
  try {
    const { results, warnings } = await searchYouTube(ytQuery, o.count);
    const usable = results.filter((r) => r.duration === null || r.duration <= 1200);
    const ordered = o.kind === "sound" ? [...usable.filter((r) => (r.duration ?? 61) <= 60), ...usable.filter((r) => (r.duration ?? 61) > 60)] : usable;
    for (const r of ordered) found.push({ source: "youtube", id: r.id, title: r.title, url: r.url, duration: r.duration, channel: r.channel });
    notes.push(...warnings);
  } catch (e) {
    if (!found.length) throw e;
    notes.push(`YouTube search failed: ${(e as Error).message}`);
  }
  return { query: ytQuery, candidates: found.map((c, i) => ({ index: i + 1, ...c })) as ClipCandidate[], notes };
}

export type AddKind = "image" | "reaction" | "sound";
export type ResolvedMeme = { format?: MemeFormat; kind: AddKind; query: string; matchedBy: "id" | "name" | "find" | "query" };

const FREEZE_FORMATS = new Set(["record-scratch-freeze", "to-be-continued"]);
const kindOf = (f: MemeFormat): AddKind => (f.kind === "template" ? "image" : f.kind);

export function resolveMeme(ref: string, kind?: AddKind): ResolvedMeme {
  const n = normalise(ref);
  const id = n.replace(/ /g, "-");
  const exact = MEME_FORMATS.filter((f) => f.id === id || normalise(f.name) === n);
  const format = exact.find((f) => !kind || kindOf(f) === kind) ?? exact[0];
  let resolved: ResolvedMeme | undefined;
  if (format) resolved = { format, kind: kind ?? kindOf(format), query: format.searchQueries[0] ?? format.name, matchedBy: format.id === id ? "id" : "name" };
  else if (kind === "reaction" || kind === "sound") return { kind, query: ref, matchedBy: "query" };
  else {
    const best = findFormats(ref, { kind: kind === "image" ? "template" : undefined, count: 1 })[0]?.format;
    resolved = best ? { format: best, kind: kind ?? kindOf(best), query: best.searchQueries[0] ?? best.name, matchedBy: "find" } : { kind: "image", query: ref, matchedBy: "query" };
  }
  const f = resolved.format;
  if (f && FREEZE_FORMATS.has(f.id) && resolved.kind !== "sound")
    throw new VidError(`${f.name} is made from your own frame, not a downloaded meme`, `use vid meme freeze <project> --at <t>${f.id === "to-be-continued" ? " --look sepia" : ""}, then vid meme add <project> record-scratch --at <t>`);
  if (f && resolved.kind === "image" && !f.imgflipId)
    throw new VidError(`${f.name} has no meme image (it is a ${f.kind})`, `add it with --kind ${f.kind === "sound" ? "sound" : "reaction"}, or pick an image meme from vid meme find --kind template`);
  return resolved;
}

export async function fetchOriginalImage(t: ResolvedTemplate, projectDir: string, name: string) {
  const cached = await templateImagePath(t);
  const ext = (extname(cached) || ".jpg").toLowerCase();
  const src = `assets/memes/${name}${ext}`;
  const path = join(ensureDir(join(projectDir, "assets", "memes")), `${name}${ext}`);
  copyFileSync(cached, path);
  const img = await loadImage(await Bun.file(path).arrayBuffer());
  return { src, path, width: img.width, height: img.height };
}

export type Occurrence = { at: number; wordStart: number; wordEnd: number; sourceStart: number; context: string };

const flatTokens = (words: Word[]) => words.flatMap((w, i) => normalise(w.text).split(" ").filter(Boolean).map((t) => ({ t, i })));

function occurrences(words: Word[], phrase: string[]) {
  const toks = flatTokens(words);
  const found: { first: number; last: number }[] = [];
  for (let k = 0; k + phrase.length <= toks.length; k++) {
    const end = k + phrase.length;
    const whole = (k === 0 || toks[k - 1]!.i !== toks[k]!.i) && (end === toks.length || toks[end]!.i !== toks[end - 1]!.i);
    if (whole && phrase.every((p, j) => toks[k + j]!.t === p)) found.push({ first: toks[k]!.i, last: toks[k + phrase.length - 1]!.i });
  }
  return found;
}

export function findWord(words: Word[], clips: { in: number; out: number }[], start: number, word: string, lead = 0.05) {
  const phrase = normalise(word).split(" ").filter(Boolean);
  if (!phrase.length) throw new VidError("--word is empty", 'pass the punchline word as spoken, e.g. --word "fine"');
  const timeline = toTimeline(words.map((w) => ({ ...w, sourceStart: w.start })), clips, start) as (Word & { sourceStart: number })[];
  const r = (v: number) => Number(v.toFixed(3));
  const hits: Occurrence[] = occurrences(timeline, phrase).map(({ first, last }) => ({
    at: r(timeline[last]!.end + lead),
    wordStart: r(timeline[first]!.start),
    wordEnd: r(timeline[last]!.end),
    sourceStart: timeline[first]!.sourceStart,
    context: timeline.slice(Math.max(0, first - 5), last + 3).map((w) => w.text.trim()).join(" "),
  }));
  return { hits, inSource: occurrences(words, phrase).length };
}

export type FreeRegion = { name: string; box: { x: number; y: number; w: number; h: number } };

const SAFE = { vertical: { x0: 0.06, x1: 0.94, y0: 0.1, y1: 0.62 }, horizontal: { x0: 0.04, x1: 0.96, y0: 0.06, y1: 0.78 } };
const MAX_SIZE = { vertical: { w: 0.6, h: 0.3 }, horizontal: { w: 0.4, h: 0.45 } };
const DEFAULT_AREA = { vertical: { x: 0.06, y: 0.1, w: 0.38, h: 0.24 }, horizontal: { x: 0.66, y: 0.08, w: 0.3, h: 0.4 } };

function fitBox(format: keyof typeof CANVAS, area: { x: number; y: number; w: number; h: number }, width: number, height: number) {
  const c = CANVAS[format];
  const aspect = (width / height) * (c.height / c.width);
  let w = Math.min(area.w, MAX_SIZE[format].w);
  let h = w / aspect;
  const maxH = Math.min(area.h, MAX_SIZE[format].h);
  if (h > maxH) {
    h = maxH;
    w = h * aspect;
  }
  const r = (n: number) => Number(n.toFixed(3));
  return { x: r(area.x + (area.w - w) / 2), y: r(area.y), w: r(w), h: r(h) };
}

export function placeMeme(format: keyof typeof CANVAS, width: number, height: number, regions?: FreeRegion[]) {
  const safe = SAFE[format];
  let best: { box: ReturnType<typeof fitBox>; region: string } | undefined;
  for (const reg of regions ?? []) {
    const x0 = Math.max(reg.box.x, safe.x0), x1 = Math.min(reg.box.x + reg.box.w, safe.x1);
    const y0 = Math.max(reg.box.y, safe.y0), y1 = Math.min(reg.box.y + reg.box.h, safe.y1);
    if (x1 - x0 < 0.2 || y1 - y0 < 0.1) continue;
    const box = fitBox(format, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, width, height);
    if (!best || box.w * box.h > best.box.w * best.box.h) best = { box, region: reg.name };
  }
  if (best) return { box: best.box, placement: `free region "${best.region}" from the cached vid analyze` };
  return {
    box: fitBox(format, DEFAULT_AREA[format], width, height),
    placement: regions
      ? "no cached free region was big enough; used the default upper-side box"
      : "default upper-side box (no cached vid analyze); run vid analyze and re-add, or pass --box, if it touches the face",
  };
}
