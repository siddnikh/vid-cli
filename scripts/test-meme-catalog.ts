// Checks the built-in meme library (src/lib/memes/formats.json) without the network.
// CHECK_URLS=1 also fetches every imgflipUrl and reference and reports how many resolve.
import { findFormats, KINDS, MEME_FORMATS, TONES, type MemeFormat } from "../src/lib/integrations/memes";

const failures: string[] = [];
const check = (cond: unknown, msg: string) => {
  if (!cond) failures.push(msg);
};
const normalise = (s: string) => s.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const nonEmpty = (s: unknown) => typeof s === "string" && s.trim().length > 0;
const unit = (n: unknown) => typeof n === "number" && n >= 0 && n <= 1;

const ids = new Set<string>();
const names = new Map<string, string>();
const imgflipIds = new Map<string, string>();
const imgflipUrls = new Map<string, string>();
const counts: Record<string, number> = { template: 0, reaction: 0, sound: 0 };

for (const f of MEME_FORMATS as (MemeFormat & { reference?: string })[]) {
  const at = f.id ?? JSON.stringify(f).slice(0, 60);
  check(typeof f.id === "string" && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(f.id) && f.id.length <= 30, `${at}: id is lowercase-kebab, at most 30 characters`);
  check(!ids.has(f.id), `${at}: duplicate id`);
  ids.add(f.id);
  const n = normalise(f.name ?? "");
  check(n && !names.has(n), `${at}: name "${f.name}" is empty or duplicates ${names.get(n)}`);
  names.set(n, f.id);
  check((KINDS as readonly string[]).includes(f.kind), `${at}: kind "${f.kind}" is not one of ${KINDS.join(", ")}`);
  counts[f.kind] = (counts[f.kind] ?? 0) + 1;
  check(Array.isArray(f.tone) && f.tone.length > 0 && f.tone.every((t) => (TONES as readonly string[]).includes(t)), `${at}: tone must be a non-empty list of ${TONES.join(", ")}`);
  for (const k of ["meaning", "useWhen", "avoidWhen", "timing"] as const) check(nonEmpty(f[k]), `${at}: ${k} is missing or empty`);
  check(Array.isArray(f.searchQueries) && f.searchQueries.length > 0 && f.searchQueries.every(nonEmpty), `${at}: searchQueries must be a non-empty list of strings`);
  check(Array.isArray(f.tags) && f.tags.length > 0 && f.tags.every(nonEmpty), `${at}: tags must be a non-empty list of strings`);
  check(f.captionPattern === null || (Array.isArray(f.captionPattern) && f.captionPattern.every(nonEmpty)), `${at}: captionPattern is null or a list of strings`);
  // Each captionPattern entry becomes a --text placeholder; text already printed on the image is not a slot.
  check(!f.captionPattern?.some((p) => /\(baked in/i.test(p)), `${at}: captionPattern lists only blank slots, not text baked into the image`);
  if (f.reference !== undefined) check(typeof f.reference === "string" && /^https:\/\/knowyourmeme\.com\/memes\/[a-z0-9-]+$/.test(f.reference), `${at}: reference must be a https://knowyourmeme.com/memes/... URL`);

  if (f.kind === "template") {
    check(Array.isArray(f.captionPattern) && f.captionPattern.length > 0, `${at}: template needs a captionPattern`);
    check(typeof f.imgflipId === "string" && /^\d+$/.test(f.imgflipId), `${at}: template needs a numeric imgflipId`);
    check(typeof f.imgflipUrl === "string" && /^https:\/\/i\.imgflip\.com\/[a-z0-9]+\.(jpg|jpeg|png|gif)$/.test(f.imgflipUrl), `${at}: template needs an imgflipUrl at https://i.imgflip.com/<key>.<jpg|png|gif>`);
    if (f.imgflipId) {
      check(!imgflipIds.has(f.imgflipId), `${at}: imgflipId ${f.imgflipId} is also used by template ${imgflipIds.get(f.imgflipId)}`);
      imgflipIds.set(f.imgflipId, f.id);
    }
    if (f.imgflipUrl) {
      check(!imgflipUrls.has(f.imgflipUrl), `${at}: imgflipUrl ${f.imgflipUrl} is also used by ${imgflipUrls.get(f.imgflipUrl)}`);
      imgflipUrls.set(f.imgflipUrl, f.id);
    }
  } else {
    check(f.imgflipUrl === undefined, `${at}: only templates carry an imgflipUrl`);
    check(f.boxes === undefined, `${at}: only templates carry boxes`);
  }
  if (f.boxes !== undefined && f.boxes !== null) {
    check(Array.isArray(f.boxes) && f.boxes.length > 0, `${at}: boxes is a non-empty list`);
    check((f.boxes?.length ?? 0) >= (f.captionPattern?.length ?? 0), `${at}: one box per captionPattern entry`);
    for (const b of f.boxes ?? []) check(unit(b.x) && unit(b.y) && unit(b.w) && unit(b.h) && b.x + b.w <= 1.001 && b.y + b.h <= 1.001, `${at}: box ${JSON.stringify(b)} stays inside the image (fractions 0 to 1)`);
  } else if (f.kind === "template") {
    // Without boxes, classic `vid meme make` draws top and bottom text only.
    check((f.captionPattern?.length ?? 0) <= 2 || f.id === "gus-fring-not-the-same", `${at}: a template without boxes has at most 2 captionPattern entries`);
  }
}

// Ranking: plain-words intents should land on a sensible format.
const ranking: { intent: string; kind?: "template" | "reaction" | "sound"; expect: string[]; within: number }[] = [
  { intent: "everything is broken and I'm pretending it's fine", expect: ["this-is-fine"], within: 1 },
  { intent: "I prefer the new way over the old way", expect: ["drake"], within: 2 },
  { intent: "my laptop struggling and overheating while rendering", expect: ["this-is-fine"], within: 1 },
  { intent: "awkward silence after my joke", kind: "sound", expect: ["crickets"], within: 1 },
  { intent: "my code works and I don't know why", expect: ["no-idea-what-im-doing", "ancient-aliens"], within: 3 },
  { intent: "we shipped on friday", expect: ["elmo-rise", "this-is-fine"], within: 3 },
  { intent: "the whole internet depends on one unpaid open source maintainer", expect: ["xkcd-dependency"], within: 2 },
  { intent: "a quick five minute fix that took all day", expect: ["twenty-minute-adventure"], within: 3 },
  { intent: "I keep repeating the same advice, read the docs", expect: ["tap-the-sign"], within: 3 },
  { intent: "waiting forever for the export", expect: ["mr-bean-waiting", "waiting-skeleton"], within: 3 },
];
for (const r of ranking) {
  const got = findFormats(r.intent, { kind: r.kind, count: 5 }).map((m) => m.format.id);
  console.log(`  "${r.intent}"${r.kind ? ` (${r.kind})` : ""} -> ${got.join(", ")}`);
  check(got.slice(0, r.within).some((id) => r.expect.includes(id)), `ranking: one of ${r.expect.join(", ")} in top ${r.within} for "${r.intent}" (got ${got.join(", ")})`);
}

console.log(`\nlibrary: ${MEME_FORMATS.length} entries (${counts.template} templates, ${counts.reaction} reactions, ${counts.sound} sounds)`);

if (process.env.CHECK_URLS === "1") {
  const urls: { id: string; url: string; image: boolean }[] = [];
  for (const f of MEME_FORMATS as (MemeFormat & { reference?: string })[]) {
    if (f.imgflipUrl) urls.push({ id: f.id, url: f.imgflipUrl, image: true });
    if (f.reference) urls.push({ id: f.id, url: f.reference, image: false });
  }
  const headers = { "user-agent": "Mozilla/5.0 (compatible; vid-meme-catalog-check)" };
  const probe = async (u: (typeof urls)[number]) => {
    for (const method of ["HEAD", "GET"]) {
      try {
        const res = await fetch(u.url, { method, headers, redirect: "manual", signal: AbortSignal.timeout(20000) });
        const type = res.headers.get("content-type") ?? "";
        if (res.status === 200 && (!u.image || type.startsWith("image/"))) return null;
        if (method === "GET") return `${res.status} ${type}`;
      } catch (e) {
        if (method === "GET") return (e as Error).message;
      }
    }
    return "unreachable";
  };
  const bad: string[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < urls.length) {
        const u = urls[next++]!;
        const err = await probe(u);
        if (err) bad.push(`${u.id}: ${u.url} -> ${err}`);
      }
    }),
  );
  const images = urls.filter((u) => u.image).length;
  const badImages = bad.filter((b) => b.includes("i.imgflip.com")).length;
  console.log(`urls: ${urls.length - bad.length}/${urls.length} resolved (images ${images - badImages}/${images}, references ${urls.length - images - (bad.length - badImages)}/${urls.length - images})`);
  for (const b of bad) failures.push(`url: ${b}`);
} else console.log("urls: not checked (set CHECK_URLS=1 to fetch every imgflipUrl and reference)");

if (failures.length) {
  console.log(`\n${failures.length} problem(s):\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nmeme catalog OK");
