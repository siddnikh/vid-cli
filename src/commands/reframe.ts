import { existsSync } from "node:fs";
import { basename, extname, resolve } from "node:path";
import type { Command } from "../lib/command";
import { loadProject } from "../lib/project";
import { MODES, reframe, TARGETS, type Mode, type Target } from "../lib/reframe";
import { parseTime, resolveAsset, VidError } from "../lib/utils";

const USAGE =
  "vid reframe <project> <file> [--to vertical|horizontal|square] [--mode track|center|blur|split] [--name n] [--from t --to-time t] [--smooth 0.5] [--fallback center|blur] [--scene-threshold 10] [--force]";

function choice<T extends string>(value: string | true | undefined, allowed: readonly T[], fallback: T, flag: string): T {
  if (value === undefined) return fallback;
  if (value === true || !allowed.includes(value as T)) throw new VidError(`--${flag} must be one of ${allowed.join(", ")}`, USAGE);
  return value as T;
}

function number(value: string | true | undefined, fallback: number, flag: string, min: number, max: number) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (value === true || Number.isNaN(n) || n < min || n > max) throw new VidError(`--${flag} must be a number from ${min} to ${max}`, USAGE);
  return n;
}

export default {
  usage: USAGE,
  summary: "reframe ordinary footage to another aspect (e.g. 16:9 to 9:16) by tracking faces, with a smooth virtual camera",
  async run({ positional, flags }) {
    const [name, file] = positional;
    const loaded = await loadProject(name);
    if (!file) throw new VidError("missing file to reframe", `vid reframe ${loaded.name} ~/Downloads/podcast.mp4 --to vertical`);
    const input = existsSync(file) ? resolve(file) : resolveAsset(loaded.dir, file);

    const target = choice(flags.to, Object.keys(TARGETS) as Target[], "vertical", "to");
    const mode = choice(flags.mode, MODES, "track" as Mode, "mode");
    const fallback = choice(flags.fallback, ["center", "blur"] as const, "center", "fallback");
    const smooth = number(flags.smooth, 0.5, "smooth", 0, 1);
    const sceneThreshold = number(flags["scene-threshold"], 10, "scene-threshold", 1, 100);
    const from = parseTime(flags.from, 0);
    const to = flags["to-time"] === undefined ? undefined : parseTime(flags["to-time"]);
    if (to !== undefined && to <= from) throw new VidError(`--to-time (${to}s) must be after --from (${from}s)`);

    const clipName =
      typeof flags.name === "string" ? flags.name : `${basename(input, extname(input)).toLowerCase().replace(/[^a-z0-9-_]+/g, "-").replace(/^-+|-+$/g, "") || "clip"}-${target}`;
    if (!/^[a-z0-9][a-z0-9-_]*$/i.test(clipName)) throw new VidError(`invalid --name: ${clipName}`, "use letters, digits, - and _ (no extension)");

    const result = await reframe(loaded.dir, input, { name: clipName, target, mode, from, to, smooth, fallback, sceneThreshold, force: flags.force === true });
    const src = `media/${clipName}.mov`;
    return {
      project: loaded.name,
      src,
      reframe: `media/${clipName}.reframe.json`,
      target,
      mode,
      ...result,
      output: undefined,
      sidecar: undefined,
      path: result.output,
      next: `add a layer: { "type": "video", "id": "${clipName}", "src": "${src}", "start": 0, "end": ${result.duration}, "loop": false, "volume": 1, "fit": "cover" }, then check frames with ffmpeg or "vid snapshot"`,
    };
  },
} satisfies Command;
