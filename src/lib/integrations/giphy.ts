import { existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { CONFIG_DIR, getEnv } from "../config";
import { ffmpeg, probe } from "../ffmpeg";
import { ensureDir, VidError } from "../utils";

export type GiphyType = "stickers" | "gifs";
export type GiphyRating = "g" | "pg" | "pg-13" | "r";

export type GiphyRendition = { url?: string; mp4?: string; width: number; height: number; frames?: number };

export type GiphyResult = {
  index: number;
  id: string;
  title: string;
  type: GiphyType;
  width: number;
  height: number;
  frames?: number;
  rating?: string;
  pageUrl: string;
  preview?: string;
  username?: string;
  original: GiphyRendition;
};

export const GIPHY_ATTRIBUTION =
  'Show "Powered by GIPHY" where the platform or GIPHY\'s terms require it. Content belongs to its creators; check the rating fits your audience.';

const KEY_HINT = `get a free key at https://developers.giphy.com/dashboard/ and add GIPHY_API_KEY=... to ${join(CONFIG_DIR, ".env")} or export it in the shell`;

function apiKey() {
  const key = getEnv("GIPHY_API_KEY");
  if (!key) throw new VidError("GIPHY needs GIPHY_API_KEY", KEY_HINT);
  return key;
}

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

export async function searchGiphy(o: { query: string; type: GiphyType; count: number; rating: GiphyRating }): Promise<GiphyResult[]> {
  const base = (getEnv("VID_GIPHY_BASE_URL") ?? "https://api.giphy.com").replace(/\/+$/, "");
  const params = new URLSearchParams({ api_key: apiKey(), q: o.query.slice(0, 50), limit: String(o.count), rating: o.rating, lang: "en" });
  let res: Response;
  try {
    res = await fetch(`${base}/v1/${o.type}/search?${params}`);
  } catch (e) {
    throw new VidError(`could not reach GIPHY: ${(e as Error).message}`, "check the network connection");
  }
  if (res.status === 401 || res.status === 403) throw new VidError(`GIPHY rejected the API key (${res.status})`, KEY_HINT);
  if (res.status === 429) throw new VidError("GIPHY rate limit reached (beta keys allow about 100 searches an hour)", "wait and retry, or apply for a production key");
  if (!res.ok) throw new VidError(`GIPHY search failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { data?: any[] };
  return (body.data ?? []).slice(0, o.count).map((g, i) => {
    const orig = g.images?.original ?? {};
    const width = num(orig.width) ?? 0;
    const height = num(orig.height) ?? 0;
    return {
      index: i + 1,
      id: String(g.id),
      title: g.title || g.slug || String(g.id),
      type: o.type,
      width,
      height,
      frames: num(orig.frames),
      rating: g.rating,
      pageUrl: g.url,
      preview: g.images?.fixed_height?.url ?? g.images?.preview_gif?.url ?? orig.url,
      username: g.username || g.user?.username || undefined,
      original: { url: orig.url, mp4: orig.mp4, width, height, frames: num(orig.frames) },
    };
  });
}

export type GiphyCredit = {
  file: string;
  id: string;
  type: GiphyType;
  title: string;
  username?: string;
  pageUrl: string;
  rating?: string;
  query: string;
  attribution: string;
  downloadedAt: string;
};

async function fetchTo(url: string, path: string) {
  let res: Response;
  try {
    res = await fetch(url);
  } catch (e) {
    throw new VidError(`GIPHY download failed: ${(e as Error).message}`, "check the network and retry");
  }
  if (!res.ok) throw new VidError(`GIPHY download failed (${res.status})`, "retry, or pick another result");
  const sink = Bun.file(path).writer();
  try {
    if (res.body) for await (const chunk of res.body) sink.write(chunk);
  } finally {
    await sink.end();
  }
}

export async function downloadGiphy(projectDir: string, r: GiphyResult, query: string, fps = 30) {
  const sticker = r.type === "stickers";
  const sourceUrl = sticker ? r.original.url : (r.original.mp4 ?? r.original.url);
  if (!sourceUrl) throw new VidError(`GIPHY result ${r.index} (id ${r.id}) has no original rendition`, "pick another result");
  const dir = ensureDir(join(projectDir, "assets", "giphy"));
  const ext = sticker ? ".mov" : ".mp4";
  const name = `giphy-${r.id}${ext}`;
  const path = join(dir, name);
  const work = mkdtempSync(join(tmpdir(), "vid-giphy-"));
  try {
    const input = join(work, `source${extname(new URL(sourceUrl).pathname) || (sticker ? ".gif" : ".mp4")}`);
    await fetchTo(sourceUrl, input);
    const tmpOut = join(work, `out${ext}`);
    const even = "scale=trunc(iw/2)*2:trunc(ih/2)*2";
    await ffmpeg(
      sticker
        ? ["-i", input, "-vf", `fps=${fps},${even},format=yuva444p10le`, "-c:v", "prores_ks", "-profile:v", "4", "-pix_fmt", "yuva444p10le", "-an", tmpOut]
        : ["-i", input, "-vf", `fps=${fps},${even},format=yuv420p`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-an", "-movflags", "+faststart", tmpOut],
    );
    renameSync(tmpOut, path);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  const info = await probe(path);
  const credit: GiphyCredit = {
    file: `assets/giphy/${name}`,
    id: r.id,
    type: r.type,
    title: r.title,
    username: r.username,
    pageUrl: r.pageUrl,
    rating: r.rating,
    query,
    attribution: "Powered by GIPHY",
    downloadedAt: new Date().toISOString(),
  };
  return {
    src: credit.file,
    path,
    width: info.video?.width,
    height: info.video?.height,
    duration: Number(info.duration.toFixed(3)),
    hasAlpha: Boolean(info.video?.hasAlpha),
    credit,
  };
}

export async function appendGiphyCredits(projectDir: string, credits: GiphyCredit[]) {
  const path = join(ensureDir(join(projectDir, "assets", "giphy")), "CREDITS.json");
  let existing: GiphyCredit[] = [];
  if (existsSync(path)) {
    try {
      existing = await Bun.file(path).json();
    } catch {
      throw new VidError(`${path} is not valid JSON`, "fix or delete it, then retry");
    }
  }
  const files = new Set(credits.map((c) => c.file));
  await Bun.write(path, JSON.stringify([...existing.filter((c) => !files.has(c.file)), ...credits], null, 2) + "\n");
  return path;
}
