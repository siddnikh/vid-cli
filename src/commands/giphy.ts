import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "../lib/command";
import {
  appendGiphyCredits, downloadGiphy, GIPHY_ATTRIBUTION, searchGiphy, type GiphyRating, type GiphyResult, type GiphyType,
} from "../lib/integrations/giphy";
import { loadProject } from "../lib/project";
import { ensureDir, VidError } from "../lib/utils";

function oneOf<T extends string>(flag: string | true | undefined, allowed: readonly T[], name: string): T | undefined {
  if (flag === undefined) return undefined;
  if (typeof flag === "string" && (allowed as readonly string[]).includes(flag)) return flag as T;
  throw new VidError(`--${name} must be one of ${allowed.join(", ")}`);
}

type Options = { query: string; type: GiphyType; count: number; rating: GiphyRating };

export default {
  usage: 'vid giphy <project> "<query>" [--type stickers|gifs] [--count 8] [--rating g|pg|pg-13] [--download 1,3]',
  summary: "search GIPHY stickers (transparent) or GIFs and download picks as loopable clips into assets/giphy",
  async run({ positional, flags }) {
    const [name, ...words] = positional;
    const loaded = await loadProject(name);
    const query = words.join(" ").trim();
    if (!query) throw new VidError("missing search query", `vid giphy ${loaded.name} "thumbs up"`);
    const type = oneOf<GiphyType>(flags.type, ["stickers", "gifs"], "type") ?? "stickers";
    const rating = oneOf<GiphyRating>(flags.rating, ["g", "pg", "pg-13"], "rating") ?? "g";
    const count = flags.count === undefined ? 8 : Number(flags.count);
    if (!Number.isInteger(count) || count < 1 || count > 50) throw new VidError("--count must be a whole number from 1 to 50");
    const options: Options = { query, type, count, rating };

    const cacheFile = join(loaded.dir, ".cache", "giphy-search.json");
    let results: GiphyResult[] | undefined;
    let reusedSearch = false;
    if (flags.download !== undefined && existsSync(cacheFile)) {
      const cached = (await Bun.file(cacheFile).json().catch(() => undefined)) as { options: Options; results: GiphyResult[] } | undefined;
      if (cached && JSON.stringify(cached.options) === JSON.stringify(options)) {
        results = cached.results;
        reusedSearch = true;
      }
    }
    results ??= await searchGiphy(options);
    ensureDir(join(loaded.dir, ".cache"));
    await Bun.write(cacheFile, JSON.stringify({ options, results }));

    if (flags.download === undefined) {
      return {
        project: loaded.name,
        type,
        rating,
        query,
        count: results.length,
        results: results.map(({ original, ...r }) => r),
        attribution: GIPHY_ATTRIBUTION,
        next: results.length
          ? `open preview urls to choose, then: vid giphy ${loaded.name} "${query}" --type ${type} --rating ${rating} --count ${count} --download 1`
          : "no results: try a simpler query, or --type gifs",
      };
    }

    if (flags.download === true) throw new VidError("--download needs result numbers", "e.g. --download 1,3 (numbers from the search results)");
    const picks = String(flags.download).split(",").map((s) => Number(s.trim()));
    const bad = picks.filter((n) => !Number.isInteger(n) || n < 1 || n > results.length);
    if (bad.length) throw new VidError(`--download numbers out of range: ${bad.join(", ")}`, `pick from 1 to ${results.length} (the "index" of each search result)`);

    const downloads = [];
    for (const index of [...new Set(picks)]) downloads.push(await downloadGiphy(loaded.dir, results[index - 1]!, query, loaded.project.fps));
    const credits = await appendGiphyCredits(loaded.dir, downloads.map((d) => d.credit));
    const first = downloads[0]!;
    return {
      project: loaded.name,
      type,
      query,
      reusedSearch,
      downloaded: downloads.map(({ credit, ...d }) => ({ ...d, title: credit.title, pageUrl: credit.pageUrl })),
      credits,
      attribution: GIPHY_ATTRIBUTION,
      next: `add a layer: { "type": "video", "id": "giphy1", "src": "${first.src}", "loop": true, "start": 0, "end": 3, "box": { "x": 0.6, "y": 0.1, "w": 0.3, "h": 0.2 }, "fit": "contain" } and place it with "vid analyze" freeRegions`,
    };
  },
} satisfies Command;
