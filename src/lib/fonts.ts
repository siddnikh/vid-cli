import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import { GlobalFonts } from "@napi-rs/canvas";
import { ensureDir, hash, VID_HOME, VidError } from "./utils";

export type FontFace = {
  name: string;
  family: string;
  style: string;
  weight: number;
  italic: boolean;
  path: string;
  index: number;
  collection: boolean;
};

export type ResolvedFont = { family: string; weight: number; italic: boolean; path?: string; name: string };

const FONT_EXT = new Set([".ttf", ".otf", ".ttc", ".otc"]);

export function fontDirs() {
  const home = homedir();
  return process.platform === "darwin"
    ? [join(home, "Library/Fonts"), "/Library/Fonts", "/System/Library/Fonts", "/System/Library/Fonts/Supplemental"]
    : [join(home, ".local/share/fonts"), join(home, ".fonts"), "/usr/local/share/fonts", "/usr/share/fonts"];
}

function read(fd: number, offset: number, length: number) {
  const buf = Buffer.alloc(length);
  const got = readSync(fd, buf, 0, length, offset);
  return buf.subarray(0, got);
}

function decodeName(buf: Buffer, platform: number) {
  if (platform === 0 || platform === 3) {
    let s = "";
    for (let i = 0; i + 1 < buf.length; i += 2) s += String.fromCharCode(buf.readUInt16BE(i));
    return s;
  }
  return buf.toString("latin1");
}

function parseFace(fd: number, offset: number) {
  const head = read(fd, offset, 12);
  if (head.length < 12) return undefined;
  const numTables = head.readUInt16BE(4);
  const dir = read(fd, offset + 12, numTables * 16);
  const tables = new Map<string, { offset: number; length: number }>();
  for (let i = 0; i + 16 <= dir.length; i += 16)
    tables.set(dir.toString("latin1", i, i + 4), { offset: dir.readUInt32BE(i + 8), length: dir.readUInt32BE(i + 12) });

  const nameT = tables.get("name");
  if (!nameT) return undefined;
  const nt = read(fd, nameT.offset, Math.min(nameT.length, 65536));
  const count = nt.readUInt16BE(2);
  const strings = nt.readUInt16BE(4);
  const names = new Map<number, { rank: number; value: string }>();
  for (let i = 0; i < count; i++) {
    const r = 6 + i * 12;
    if (r + 12 > nt.length) break;
    const platform = nt.readUInt16BE(r);
    const lang = nt.readUInt16BE(r + 4);
    const id = nt.readUInt16BE(r + 6);
    const len = nt.readUInt16BE(r + 8);
    const off = strings + nt.readUInt16BE(r + 10);
    if (![1, 2, 4, 6, 16, 17].includes(id) || off + len > nt.length) continue;
    const rank = platform === 3 && lang === 0x409 ? 0 : platform === 3 ? 2 : platform === 1 && lang === 0 ? 1 : platform === 0 ? 3 : 9;
    if (rank === 9) continue;
    const prev = names.get(id);
    if (!prev || rank < prev.rank) names.set(id, { rank, value: decodeName(nt.subarray(off, off + len), platform).trim() });
  }
  const get = (id: number) => names.get(id)?.value;

  let weight = 400;
  let italic = false;
  const os2 = tables.get("OS/2");
  if (os2) {
    const o = read(fd, os2.offset, 64);
    if (o.length >= 6) weight = o.readUInt16BE(4) || 400;
    if (o.length >= 64) italic = (o.readUInt16BE(62) & 1) === 1;
  }
  const family = get(16) ?? get(1);
  if (!family) return undefined;
  const style = get(17) ?? get(2) ?? "Regular";
  if (/italic|oblique/i.test(style)) italic = true;
  const full = get(4) ?? `${family} ${style}`;
  return { family, style, weight, italic, name: full, postscript: get(6) };
}

function parseFile(path: string): (FontFace & { postscript?: string })[] {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const tag = read(fd, 0, 16);
    if (tag.length < 12) return [];
    const collection = tag.toString("latin1", 0, 4) === "ttcf";
    const table = collection ? read(fd, 12, 4 * Math.min(tag.readUInt32BE(8), 64)) : undefined;
    const offsets = table ? Array.from({ length: table.length / 4 }, (_, i) => table.readUInt32BE(i * 4)) : [0];
    const faces: (FontFace & { postscript?: string })[] = [];
    offsets.forEach((off, index) => {
      const f = parseFace(fd!, off);
      if (f && !f.family.startsWith(".")) faces.push({ ...f, path, index, collection });
    });
    return faces;
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function walk(dir: string, depth: number, out: string[]) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (depth > 0 && !e.name.startsWith(".")) walk(p, depth - 1, out);
    } else if (FONT_EXT.has(extname(e.name).toLowerCase())) out.push(p);
  }
}

let index: (FontFace & { postscript?: string })[] | undefined;
export function installedFonts(): (FontFace & { postscript?: string })[] {
  if (index) return index;
  const files: string[] = [];
  for (const d of fontDirs()) walk(d, process.platform === "darwin" ? 0 : 4, files);
  const unique = [...new Set(files)];
  const stamp = hash("fonts-v1", unique);
  const cacheFile = join(VID_HOME, ".cache", "fonts.json");
  try {
    const cached = JSON.parse(readFileSync(cacheFile, "utf8"));
    if (cached.stamp === stamp) return (index = cached.faces);
  } catch {}
  index = unique.flatMap(parseFile);
  try {
    ensureDir(join(VID_HOME, ".cache"));
    writeFileSync(cacheFile, JSON.stringify({ stamp, faces: index }));
  } catch {}
  return index!;
}

export const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

const STYLE_WEIGHTS: [RegExp, number][] = [
  [/(ultra|extra)?black|heavy/, 900],
  [/(extra|ultra)bold/, 800],
  [/(semi|demi)bold/, 600],
  [/bold/, 700],
  [/medium/, 500],
  [/(extra|ultra)light/, 200],
  [/thin|hairline/, 100],
  [/light/, 300],
];

function styleFromWords(words: string) {
  const w = norm(words);
  const weight = STYLE_WEIGHTS.find(([re]) => re.test(w))?.[1] ?? 400;
  return { weight, italic: /italic|oblique/.test(w) };
}

const SYSTEM_ALIASES: Record<string, string> = {
  sfpro: "System Font",
  sfprodisplay: "System Font",
  sfprotext: "System Font",
  sanfrancisco: "System Font",
  systemui: "System Font",
};

function canvasFamilies() {
  return new Map(GlobalFonts.families.filter((f) => !f.family.startsWith(".")).map((f) => [norm(f.family), f.family]));
}

function pickFace(faces: FontFace[], weight: number, italic: boolean) {
  return [...faces].sort(
    (a, b) => Number(a.italic !== italic) - Number(b.italic !== italic) || Math.abs(a.weight - weight) - Math.abs(b.weight - weight),
  )[0];
}

function editDistance(a: string, b: string) {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j]!;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length]!;
}

export function searchFonts(query = "", limit = 50) {
  const q = query.toLowerCase().split(/\s+/).filter(Boolean).map(norm);
  const faces = installedFonts();
  const matches = q.length ? faces.filter((f) => q.every((t) => norm(`${f.name} ${f.family} ${f.style} ${basename(f.path)}`).includes(t))) : faces;
  const unique = new Map<string, FontFace>();
  for (const f of matches) if (!unique.has(f.name)) unique.set(f.name, f);
  return [...unique.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, limit);
}

export function closestFonts(query: string, n = 5) {
  const q = norm(query);
  const names = [...new Set(installedFonts().map((f) => f.name))];
  const score = (name: string) => {
    const k = norm(name);
    if (k.includes(q) || q.includes(k)) return Math.abs(k.length - q.length) * 0.1;
    return editDistance(q, k);
  };
  return names.map((name) => ({ name, s: score(name) })).sort((a, b) => a.s - b.s).slice(0, n).map((x) => x.name);
}

const isPath = (spec: string) => /[\\/]/.test(spec) || FONT_EXT.has(extname(spec).toLowerCase());

const registered = new Map<string, string>();
function aliasFor(path: string) {
  if (!registered.has(path)) {
    const family = `vidfont-${hash(path)}`;
    if (!GlobalFonts.registerFromPath(path, family)) throw new VidError(`could not load font: ${path}`, "use a .ttf or .otf file, or a font name from \"vid fonts\"");
    registered.set(path, family);
  }
  return registered.get(path)!;
}

function fromFace(face: FontFace): ResolvedFont {
  if (face.collection) {
    if (!canvasFamilies().has(norm(face.family))) GlobalFonts.registerFromPath(face.path);
    return { family: face.family, weight: face.weight, italic: face.italic, path: face.path, name: face.name };
  }
  return { family: aliasFor(face.path), weight: face.weight, italic: face.italic, path: face.path, name: face.name };
}

const cache = new Map<string, ResolvedFont>();

export function resolveFont(spec: string | string[]): ResolvedFont {
  const specs = Array.isArray(spec) ? spec : [spec];
  const key = specs.join("|");
  const hit = cache.get(key);
  if (hit) return hit;
  let first: VidError | undefined;
  for (const s of specs) {
    try {
      const r = resolveOne(s);
      cache.set(key, r);
      return r;
    } catch (e) {
      first ??= e as VidError;
    }
  }
  throw first!;
}

function resolveOne(spec: string): ResolvedFont {
  const raw = spec.trim();
  if (isPath(raw)) {
    const path = raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw;
    if (!existsSync(path) || !statSync(path).isFile())
      throw new VidError(`font not found: ${raw}`, 'use an absolute .ttf/.otf path or a font name such as "Arial Black"; "vid fonts <query>" lists installed fonts');
    const faces = parseFile(path);
    if (faces[0]?.collection) return fromFace(faces[0]);
    return { family: aliasFor(path), weight: faces[0]?.weight ?? 400, italic: faces[0]?.italic ?? false, path, name: faces[0]?.name ?? basename(path) };
  }

  const q = norm(raw);
  if (!q) throw new VidError("font name is empty", 'e.g. "Arial Black"; "vid fonts" lists installed fonts');
  const faces = installedFonts();
  const exact =
    faces.find((f) => norm(f.name) === q) ??
    faces.find((f) => f.postscript && norm(f.postscript) === q) ??
    faces.find((f) => norm(`${f.family} ${f.style}`) === q);
  if (exact) return fromFace(exact);

  const families = canvasFamilies();
  const byFamily = new Map<string, FontFace[]>();
  for (const f of faces) {
    const k = norm(f.family);
    byFamily.set(k, [...(byFamily.get(k) ?? []), f]);
  }
  const candidates = [...new Set([...byFamily.keys(), ...families.keys(), ...Object.keys(SYSTEM_ALIASES)])]
    .filter((k) => q.startsWith(k))
    .sort((a, b) => b.length - a.length);
  for (const k of candidates) {
    const { weight, italic } = styleFromWords(q.slice(k.length));
    const fam = byFamily.get(k);
    if (fam?.length) return { ...fromFace(pickFace(fam, weight, italic)!), weight, italic, name: raw };
    const family = SYSTEM_ALIASES[k] ?? families.get(k);
    if (family && families.has(norm(family))) return { family, weight, italic, name: raw };
  }

  const byFile = faces.find((f) => norm(basename(f.path, extname(f.path))) === q);
  if (byFile) return fromFace(byFile);

  throw new VidError(`font not found: ${raw}`, `closest installed fonts: ${closestFonts(raw).map((n) => `"${n}"`).join(", ")}; "vid fonts <query>" lists more`);
}

export function fontCss(font: ResolvedFont, px: number) {
  return `${font.italic ? "italic " : ""}${font.weight} ${Math.round(px)}px "${font.family}"`;
}
