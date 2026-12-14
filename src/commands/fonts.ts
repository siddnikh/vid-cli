import type { Command } from "../lib/command";
import { fontDirs, resolveFont, searchFonts } from "../lib/fonts";
import { VidError } from "../lib/utils";

export default {
  usage: "vid fonts [query] [--resolve <name>] [--limit 50]",
  summary: "list installed fonts by name (use the name as a text or captions font)",
  async run({ positional, flags }) {
    if (typeof flags.resolve === "string") {
      const r = resolveFont(flags.resolve);
      return { query: flags.resolve, resolved: { name: r.name, family: r.family.startsWith("vidfont-") ? undefined : r.family, weight: r.weight, italic: r.italic, path: r.path } };
    }
    const limit = flags.limit === undefined ? 50 : Number(flags.limit);
    if (!Number.isInteger(limit) || limit < 1) throw new VidError("--limit must be a whole number above 0");
    const query = positional.join(" ").trim();
    const all = searchFonts(query, Number.MAX_SAFE_INTEGER);
    return {
      query,
      count: all.length,
      fonts: all.slice(0, limit).map((f) => ({ name: f.name, family: f.family, style: f.style, weight: f.weight, path: f.path })),
      truncated: all.length > limit || undefined,
      searched: fontDirs(),
      next: all.length
        ? `set "font": "${all[0]!.name}" on a text or captions layer`
        : 'no match: try a shorter query, e.g. "vid fonts helvetica"',
    };
  },
} satisfies Command;
