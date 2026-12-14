import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Command } from "../lib/command";
import { clipYouTube, clipYouTubeAudio, recordSource, RIGHTS_NOTICE, searchYouTube } from "../lib/integrations/youtube";
import { loadProject } from "../lib/project";
import { parseTime, VidError } from "../lib/utils";

const USAGE = 'vid youtube search "<query>" [--count 5] | vid youtube clip <project> <url> --from <t> --to <t> [--name n] [--max-height 1080] [--audio-only [--loudness -16] [--trim-silence]]';

function videoId(url: string) {
  try {
    const u = new URL(url);
    if (u.hostname === "youtu.be") return u.pathname.slice(1) || undefined;
    return u.searchParams.get("v") ?? u.pathname.match(/\/(?:shorts|embed|live)\/([\w-]+)/)?.[1];
  } catch {
    return undefined;
  }
}

const stamp = (t: number) => String(Number(t.toFixed(2))).replace(".", "_");

export default {
  usage: USAGE,
  summary: "search YouTube, and download a section of a video as a 30 fps clip (or audio only) into assets/youtube",
  async run({ positional, flags }) {
    const [action, ...rest] = positional;

    if (action === "search") {
      const query = rest.join(" ").trim();
      if (!query) throw new VidError("missing search query", 'vid youtube search "big buck bunny" --count 5');
      const count = flags.count === undefined ? 5 : Number(flags.count);
      if (!Number.isInteger(count) || count < 1 || count > 50) throw new VidError("--count must be a whole number from 1 to 50");
      const { results, warnings } = await searchYouTube(query, count);
      return {
        query,
        count: results.length,
        results,
        warnings: warnings.length ? warnings : undefined,
        rights: RIGHTS_NOTICE,
        next: results.length
          ? `vid youtube clip <project> ${results[0]!.url} --from 0:30 --to 0:34`
          : "no results: try a different query",
      };
    }

    if (action === "clip") {
      const [name, url] = rest;
      const loaded = await loadProject(name);
      if (!url || !/^https?:\/\//.test(url)) throw new VidError("missing or invalid video url", `vid youtube clip ${loaded.name} https://www.youtube.com/watch?v=... --from 0:30 --to 0:34`);
      if (flags.from === undefined || flags.to === undefined) throw new VidError("--from and --to are required", "times in seconds (12.5) or mm:ss (1:02.5)");
      const from = parseTime(flags.from);
      const to = parseTime(flags.to);
      if (from < 0 || to <= from) throw new VidError(`--to (${to}s) must be after --from (${from}s)`);
      if (to - from > 600) throw new VidError("sections longer than 10 minutes are not supported", "clip a shorter section");
      const maxHeight = flags["max-height"] === undefined ? 1080 : Number(flags["max-height"]);
      if (!Number.isInteger(maxHeight) || maxHeight < 144 || maxHeight > 4320) throw new VidError("--max-height must be a whole number of pixels, e.g. 720 or 1080");

      const clipName = typeof flags.name === "string" ? flags.name : `yt-${videoId(url) ?? "clip"}-${stamp(from)}-${stamp(to)}`;
      if (!/^[a-z0-9][a-z0-9-_]*$/i.test(clipName)) throw new VidError(`invalid --name: ${clipName}`, "use letters, digits, - and _ (no extension)");
      const audioOnly = flags["audio-only"] !== undefined;
      if (audioOnly) {
        const loudness = flags.loudness === undefined ? undefined : Number(flags.loudness);
        if (loudness !== undefined && (!Number.isFinite(loudness) || loudness < -40 || loudness > -5))
          throw new VidError("--loudness must be a LUFS value from -40 to -5", "e.g. --loudness -16 for sound effects");
        const outPath = join(loaded.dir, "assets", "youtube", `${clipName}.wav`);
        const replaced = existsSync(outPath);
        const started = performance.now();
        const clip = await clipYouTubeAudio({ url, from, to, outPath, loudness, trimSilence: flags["trim-silence"] !== undefined });
        const src = `assets/youtube/${clipName}.wav`;
        const sources = await recordSource(loaded.dir, {
          file: src,
          url: clip.info.url,
          id: clip.info.id,
          title: clip.info.title,
          channel: clip.info.channel,
          license: clip.info.license,
          section: { from, to },
          downloadedAt: new Date().toISOString(),
        });
        const duration = Number(clip.output.duration.toFixed(3));
        return {
          project: loaded.name,
          src,
          path: outPath,
          replaced: replaced || undefined,
          audioOnly: true,
          duration,
          loudness: clip.loudness,
          source: { ...clip.info, section: { from, to } },
          sources,
          downloadSeconds: Number(clip.downloadSeconds.toFixed(1)),
          seconds: Number(((performance.now() - started) / 1000).toFixed(1)),
          warnings: clip.warnings.length ? clip.warnings : undefined,
          rights: RIGHTS_NOTICE,
          next: `add an audio track: { "id": "${clipName}", "src": "${src}", "start": 0, "volume": 0.7 } (sound effects: no "duck")`,
        };
      }
      const outPath = join(loaded.dir, "assets", "youtube", `${clipName}.mp4`);
      const replaced = existsSync(outPath);

      const started = performance.now();
      const clip = await clipYouTube({ url, from, to, maxHeight, fps: 30, outPath });
      const src = `assets/youtube/${clipName}.mp4`;
      const sources = await recordSource(loaded.dir, {
        file: src,
        url: clip.info.url,
        id: clip.info.id,
        title: clip.info.title,
        channel: clip.info.channel,
        license: clip.info.license,
        section: { from, to },
        downloadedAt: new Date().toISOString(),
      });
      const v = clip.output.video;
      const warnings = [...clip.warnings];
      if (clip.info.videoDuration !== undefined && to > clip.info.videoDuration)
        warnings.push(`--to ${to}s is past the end of the video (${clip.info.videoDuration}s); the clip stops at the end`);
      return {
        project: loaded.name,
        src,
        path: outPath,
        replaced: replaced || undefined,
        duration: Number(clip.output.duration.toFixed(3)),
        resolution: v ? `${v.width}x${v.height}` : undefined,
        fps: v ? Number(v.fps.toFixed(3)) : undefined,
        hasAudio: Boolean(clip.output.audio),
        source: { ...clip.info, section: { from, to }, format: clip.sourceFormat },
        sources,
        downloadSeconds: Number(clip.downloadSeconds.toFixed(1)),
        seconds: Number(((performance.now() - started) / 1000).toFixed(1)),
        warnings: warnings.length ? warnings : undefined,
        rights: RIGHTS_NOTICE,
        next: `add a layer: { "type": "video", "id": "${clipName}", "src": "${src}", "start": 0, "end": ${Number(clip.output.duration.toFixed(2))}, "loop": false, "volume": 1, "fit": "cover" }`,
      };
    }

    throw new VidError(action ? `unknown youtube action: ${action}` : "missing youtube action", `usage: ${USAGE}`);
  },
} satisfies Command;
