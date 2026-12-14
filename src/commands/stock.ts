import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "../lib/command";
import {
  appendCredits, bestFile, defaultProvider, downloadStock, searchStock,
  type Orientation, type SearchOptions, type StockProvider, type StockResult, type StockType,
} from "../lib/integrations/stock";
import { loadProject } from "../lib/project";
import { ensureDir, VidError } from "../lib/utils";

function oneOf<T extends string>(flag: string | true | undefined, allowed: readonly T[], name: string): T | undefined {
  if (flag === undefined) return undefined;
  if (typeof flag === "string" && (allowed as readonly string[]).includes(flag)) return flag as T;
  throw new VidError(`--${name} must be one of ${allowed.join(", ")}`);
}

const sameSearch = (a: SearchOptions, b: SearchOptions) =>
  a.query === b.query && a.type === b.type && a.provider === b.provider && a.orientation === b.orientation && a.count === b.count;

export default {
  usage: 'vid stock <project> "<query>" [--type photo|video] [--provider pexels|pixabay] [--orientation portrait|landscape|square] [--count 8] [--download 1,3]',
  summary: "search free stock photos/videos (Pexels, Pixabay) and download picks into assets/stock",
  async run({ positional, flags }) {
    const [name, ...words] = positional;
    const loaded = await loadProject(name);
    const query = words.join(" ").trim();
    if (!query) throw new VidError("missing search query", `vid stock ${loaded.name} "city skyline at night" --type video`);
    const type = oneOf<StockType>(flags.type, ["photo", "video"], "type") ?? "photo";
    const provider = oneOf<StockProvider>(flags.provider, ["pexels", "pixabay"], "provider") ?? defaultProvider();
    const orientation =
      oneOf<Orientation>(flags.orientation, ["portrait", "landscape", "square"], "orientation") ??
      (loaded.project.format === "vertical" ? "portrait" : "landscape");
    const count = flags.count === undefined ? 8 : Number(flags.count);
    if (!Number.isInteger(count) || count < 1 || count > 50) throw new VidError("--count must be a whole number from 1 to 50");
    const options: SearchOptions = { query, type, provider, orientation, count };

    const cacheFile = join(loaded.dir, ".cache", "stock-search.json");
    let results: StockResult[] | undefined;
    let reusedSearch = false;
    if (flags.download !== undefined && existsSync(cacheFile)) {
      const cached = (await Bun.file(cacheFile).json().catch(() => undefined)) as { options: SearchOptions; results: StockResult[] } | undefined;
      if (cached && sameSearch(cached.options, options)) {
        results = cached.results;
        reusedSearch = true;
      }
    }
    results ??= await searchStock(options);
    ensureDir(join(loaded.dir, ".cache"));
    await Bun.write(cacheFile, JSON.stringify({ options, results }));

    const listed = results.map(({ files, ...r }) => {
      const best = bestFile({ files, ...r }, orientation);
      return { ...r, downloadSize: best?.width ? `${best.width}x${best.height}` : undefined };
    });

    if (flags.download === undefined) {
      return {
        project: loaded.name,
        provider,
        type,
        orientation,
        query,
        count: listed.length,
        results: listed,
        next: listed.length
          ? `open preview urls to choose, then: vid stock ${loaded.name} "${query}" --type ${type} --provider ${provider} --orientation ${orientation} --count ${count} --download 1,2`
          : "no results: try a broader query, another --orientation, or the other --provider",
      };
    }

    if (flags.download === true) throw new VidError("--download needs result numbers", "e.g. --download 1,3 (numbers from the search results)");
    const picks = String(flags.download)
      .split(",")
      .map((s) => Number(s.trim()));
    const bad = picks.filter((n) => !Number.isInteger(n) || n < 1 || n > results.length);
    if (bad.length)
      throw new VidError(`--download numbers out of range: ${bad.join(", ")}`, `pick from 1 to ${results.length} (the "index" of each search result)`);

    const downloads = [];
    for (const index of [...new Set(picks)]) downloads.push(await downloadStock(loaded.dir, results[index - 1]!, orientation, query));
    const creditsFile = await appendCredits(loaded.dir, downloads.map((d) => d.credit));
    return {
      project: loaded.name,
      provider,
      type,
      query,
      reusedSearch,
      downloaded: downloads.map((d) => ({
        src: d.src,
        path: d.path,
        width: d.width,
        height: d.height,
        bytes: d.bytes,
        author: d.credit.author,
        pageUrl: d.credit.pageUrl,
      })),
      credits: creditsFile,
      next:
        type === "video"
          ? `add a layer: { "type": "video", "id": "broll1", "src": "${downloads[0]!.src}", "start": 0, "end": 4, "fit": "cover" }`
          : `add a layer: { "type": "image", "id": "pic1", "src": "${downloads[0]!.src}", "start": 0, "end": 4, "fit": "cover" }`,
    };
  },
} satisfies Command;
