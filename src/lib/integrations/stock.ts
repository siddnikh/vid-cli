import { existsSync, renameSync } from "node:fs";
import { extname, join } from "node:path";
import { CONFIG_DIR, getEnv } from "../config";
import { ensureDir, VidError } from "../utils";

export type StockProvider = "pexels" | "pixabay";
export type StockType = "photo" | "video";
export type Orientation = "portrait" | "landscape" | "square";

export type StockFile = { url: string; width: number; height: number };

export type StockResult = {
  index: number;
  id: string;
  provider: StockProvider;
  type: StockType;
  width: number;
  height: number;
  duration?: number;
  preview: string;
  pageUrl: string;
  author: string;
  authorUrl?: string;
  license: string;
  files: StockFile[];
};

export type SearchOptions = { query: string; type: StockType; provider: StockProvider; orientation: Orientation; count: number };

const LICENSES: Record<StockProvider, { text: string; url: string }> = {
  pexels: {
    text: "Pexels License: free to use, including commercially, no attribution required (credit appreciated). Don't sell unaltered copies or imply endorsement.",
    url: "https://www.pexels.com/license/",
  },
  pixabay: {
    text: "Pixabay Content License: free to use, including commercially, no attribution required. Don't sell unaltered copies or imply endorsement.",
    url: "https://pixabay.com/service/license-summary/",
  },
};

const KEY_ENV: Record<StockProvider, string> = { pexels: "PEXELS_API_KEY", pixabay: "PIXABAY_API_KEY" };
const KEY_HINT = `set PEXELS_API_KEY (free key: https://www.pexels.com/api/new/) or PIXABAY_API_KEY (free key: https://pixabay.com/api/docs/ after signing up) in ${join(CONFIG_DIR, ".env")} or the shell`;

export function defaultProvider(): StockProvider {
  if (getEnv("PEXELS_API_KEY")) return "pexels";
  if (getEnv("PIXABAY_API_KEY")) return "pixabay";
  throw new VidError("no stock media API key found", KEY_HINT);
}

function apiKey(provider: StockProvider) {
  const key = getEnv(KEY_ENV[provider]);
  if (!key) throw new VidError(`${provider} needs ${KEY_ENV[provider]}`, KEY_HINT);
  return key;
}

const orientationOf = (w: number, h: number): Orientation => (Math.abs(w / h - 1) < 0.1 ? "square" : w > h ? "landscape" : "portrait");

async function getJson(provider: StockProvider, url: string, headers: Record<string, string> = {}) {
  let res: Response;
  try {
    res = await fetch(url, { headers });
  } catch (e) {
    throw new VidError(`could not reach ${provider}: ${(e as Error).message}`, "check the network connection");
  }
  if (res.status === 401 || res.status === 403)
    throw new VidError(`${provider} rejected the API key (${res.status})`, `check ${KEY_ENV[provider]}; ${KEY_HINT}`);
  if (res.status === 429) throw new VidError(`${provider} rate limit reached`, "wait a minute and retry, or switch with --provider");
  if (!res.ok) throw new VidError(`${provider} search failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  return res.json() as Promise<any>;
}

async function searchPexels(o: SearchOptions): Promise<Omit<StockResult, "index">[]> {
  const base = (getEnv("VID_PEXELS_BASE_URL") ?? "https://api.pexels.com").replace(/\/+$/, "");
  const path = o.type === "photo" ? "/v1/search" : "/videos/search";
  const params = new URLSearchParams({ query: o.query, orientation: o.orientation, per_page: String(Math.min(80, o.count)) });
  const data = await getJson("pexels", `${base}${path}?${params}`, { Authorization: apiKey("pexels") });
  if (o.type === "photo")
    return (data.photos ?? []).map((p: any) => ({
      id: String(p.id),
      provider: "pexels",
      type: "photo",
      width: p.width,
      height: p.height,
      preview: p.src?.medium ?? p.src?.small,
      pageUrl: p.url,
      author: p.photographer,
      authorUrl: p.photographer_url,
      license: LICENSES.pexels.text,
      files: pexelsPhotoFiles(p),
    }));
  return (data.videos ?? []).map((v: any) => ({
    id: String(v.id),
    provider: "pexels",
    type: "video",
    width: v.width,
    height: v.height,
    duration: v.duration,
    preview: v.image,
    pageUrl: v.url,
    author: v.user?.name ?? "unknown",
    authorUrl: v.user?.url,
    license: LICENSES.pexels.text,
    files: (v.video_files ?? [])
      .filter((f: any) => f.link && f.width && f.height && (f.file_type ?? "video/mp4") === "video/mp4")
      .map((f: any) => ({ url: f.link, width: f.width, height: f.height })),
  }));
}

function pexelsPhotoFiles(p: any): StockFile[] {
  const files: StockFile[] = [];
  const original: string | undefined = p.src?.original;
  if (original && p.width && p.height) {
    const scale = Math.min(1, 1080 / Math.min(p.width, p.height));
    const w = Math.round(p.width * scale);
    const h = Math.round(p.height * scale);
    const sep = original.includes("?") ? "&" : "?";
    files.push({ url: `${original}${sep}auto=compress&cs=tinysrgb&w=${w}&h=${h}&fit=crop`, width: w, height: h });
  }
  if (p.src?.large2x) files.push({ url: p.src.large2x, width: 0, height: 0 });
  return files;
}

async function searchPixabay(o: SearchOptions): Promise<Omit<StockResult, "index">[]> {
  const base = (getEnv("VID_PIXABAY_BASE_URL") ?? "https://pixabay.com/api").replace(/\/+$/, "");
  const filterLocally = o.type === "video" || o.orientation === "square";
  const params = new URLSearchParams({
    key: apiKey("pixabay"),
    q: o.query.slice(0, 100),
    safesearch: "true",
    per_page: String(Math.max(3, Math.min(200, filterLocally ? o.count * 4 : o.count))),
  });
  if (o.type === "photo") {
    params.set("image_type", "photo");
    if (o.orientation !== "square") params.set("orientation", o.orientation === "portrait" ? "vertical" : "horizontal");
  }
  const data = await getJson("pixabay", `${base}/${o.type === "video" ? "videos/" : ""}?${params}`);
  const results: Omit<StockResult, "index">[] = (data.hits ?? []).map((h: any) => {
    const author = h.user ?? "unknown";
    const authorUrl = h.user && h.user_id ? `https://pixabay.com/users/${h.user}-${h.user_id}/` : undefined;
    if (o.type === "photo") {
      const files: StockFile[] = [];
      const ratio = h.imageWidth && h.imageHeight ? h.imageWidth / h.imageHeight : 1;
      const sized = (url: string | undefined, long: number) => {
        if (!url) return;
        const w = ratio >= 1 ? long : Math.round(long * ratio);
        const hh = ratio >= 1 ? Math.round(long / ratio) : long;
        files.push({ url, width: w, height: hh });
      };
      sized(h.fullHDURL, Math.min(1920, Math.max(h.imageWidth ?? 0, h.imageHeight ?? 0)));
      sized(h.largeImageURL, Math.min(1280, Math.max(h.imageWidth ?? 0, h.imageHeight ?? 0)));
      sized(h.webformatURL, 640);
      return {
        id: String(h.id),
        provider: "pixabay",
        type: "photo",
        width: h.imageWidth,
        height: h.imageHeight,
        preview: h.webformatURL ?? h.previewURL,
        pageUrl: h.pageURL,
        author,
        authorUrl,
        license: LICENSES.pixabay.text,
        files,
      };
    }
    const files: StockFile[] = Object.values(h.videos ?? {})
      .filter((f: any) => f?.url && f.width && f.height)
      .map((f: any) => ({ url: f.url, width: f.width, height: f.height }));
    const biggest = files.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a), { url: "", width: 0, height: 0 });
    return {
      id: String(h.id),
      provider: "pixabay",
      type: "video",
      width: biggest.width,
      height: biggest.height,
      duration: h.duration,
      preview: h.videos?.medium?.thumbnail ?? h.videos?.small?.thumbnail ?? "",
      pageUrl: h.pageURL,
      author,
      authorUrl,
      license: LICENSES.pixabay.text,
      files,
    };
  });
  return filterLocally ? results.filter((r) => !r.width || orientationOf(r.width, r.height) === o.orientation) : results;
}

export async function searchStock(o: SearchOptions): Promise<StockResult[]> {
  const raw = o.provider === "pexels" ? await searchPexels(o) : await searchPixabay(o);
  return raw.slice(0, o.count).map((r, i) => ({ index: i + 1, ...r }));
}

export function bestFile(result: StockResult, orientation: Orientation): StockFile | undefined {
  const files = result.files.filter((f) => f.url);
  if (!files.length) return undefined;
  const known = files.filter((f) => f.width && f.height);
  const fits = known.filter((f) => Math.min(f.width, f.height) <= 1080);
  const pool = fits.length ? fits : known.length ? [known.reduce((a, b) => (a.width * a.height < b.width * b.height ? a : b))] : files;
  const matching = pool.filter((f) => !f.width || orientationOf(f.width, f.height) === orientation);
  return (matching.length ? matching : pool).reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a));
}

function extensionFor(url: string, contentType: string | null, type: StockType) {
  const fromUrl = extname(new URL(url).pathname).toLowerCase();
  if ([".jpg", ".jpeg", ".png", ".webp", ".mp4", ".mov", ".webm"].includes(fromUrl)) return fromUrl === ".jpeg" ? ".jpg" : fromUrl;
  if (contentType?.includes("png")) return ".png";
  if (contentType?.includes("webp")) return ".webp";
  if (contentType?.includes("webm")) return ".webm";
  return type === "video" ? ".mp4" : ".jpg";
}

export type Credit = {
  file: string;
  provider: StockProvider;
  id: string;
  type: StockType;
  author: string;
  authorUrl?: string;
  pageUrl: string;
  license: string;
  licenseUrl: string;
  query: string;
  downloadedAt: string;
};

export async function downloadStock(projectDir: string, result: StockResult, orientation: Orientation, query: string) {
  const file = bestFile(result, orientation);
  if (!file) throw new VidError(`${result.provider} result ${result.index} (id ${result.id}) has no downloadable file`, "pick another result");
  const dir = ensureDir(join(projectDir, "assets", "stock"));
  let res: Response;
  try {
    res = await fetch(file.url);
  } catch (e) {
    throw new VidError(`download failed for ${result.provider} ${result.id}: ${(e as Error).message}`, "check the network and retry");
  }
  if (!res.ok) throw new VidError(`download failed for ${result.provider} ${result.id} (${res.status})`, "retry, or pick another result");
  const ext = extensionFor(file.url, res.headers.get("content-type"), result.type);
  const name = `${result.provider}-${result.id}${ext}`;
  const path = join(dir, name);
  const partial = `${path}.part`;
  const sink = Bun.file(partial).writer();
  try {
    if (res.body) for await (const chunk of res.body) sink.write(chunk);
  } finally {
    await sink.end();
  }
  renameSync(partial, path);
  const credit: Credit = {
    file: `assets/stock/${name}`,
    provider: result.provider,
    id: result.id,
    type: result.type,
    author: result.author,
    authorUrl: result.authorUrl,
    pageUrl: result.pageUrl,
    license: result.license,
    licenseUrl: LICENSES[result.provider].url,
    query,
    downloadedAt: new Date().toISOString(),
  };
  return { path, src: credit.file, width: file.width || undefined, height: file.height || undefined, bytes: Bun.file(path).size, credit };
}

export async function appendCredits(projectDir: string, credits: Credit[]) {
  const path = join(ensureDir(join(projectDir, "assets", "stock")), "CREDITS.json");
  let existing: Credit[] = [];
  if (existsSync(path)) {
    try {
      existing = await Bun.file(path).json();
    } catch {
      throw new VidError(`${path} is not valid JSON`, "fix or delete it, then retry");
    }
  }
  const keyOf = (c: Credit) => `${c.provider}:${c.type}:${c.id}`;
  const fresh = new Set(credits.map(keyOf));
  const merged = [...existing.filter((c) => !fresh.has(keyOf(c))), ...credits];
  await Bun.write(path, JSON.stringify(merged, null, 2) + "\n");
  return path;
}
