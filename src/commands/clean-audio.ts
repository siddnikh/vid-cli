import { basename, extname, join } from "node:path";
import { cleanAudio, type Provider, type Strength } from "../lib/audio-clean";
import type { Command } from "../lib/command";
import { loadProject } from "../lib/project";
import { ensureDir, resolveAsset, VidError } from "../lib/utils";

const PROVIDERS = ["local", "elevenlabs"] as const;
const STRENGTHS = ["light", "medium", "strong"] as const;

function pick<T extends string>(flag: string | true | undefined, allowed: readonly T[], fallback: T, name: string): T {
  if (flag === undefined) return fallback;
  if (typeof flag === "string" && (allowed as readonly string[]).includes(flag)) return flag as T;
  throw new VidError(`--${name} must be one of ${allowed.join(", ")}`);
}

export default {
  usage: "vid clean-audio <project> [--layer id] [--provider local|elevenlabs] [--strength light|medium|strong] [--target -14]",
  summary: "clean the subject's voice (denoise, compress, loudness) into media/<name>.clean.wav and use it",
  async run({ positional, flags }) {
    const started = performance.now();
    const loaded = await loadProject(positional[0]);
    const subjects = loaded.project.layers.filter((l) => l.type === "subject");
    const layer = typeof flags.layer === "string" ? subjects.find((l) => l.id === flags.layer) : subjects[0];
    if (!layer || layer.type !== "subject")
      throw new VidError(
        flags.layer ? `no subject layer with id "${flags.layer}"` : "no subject layer found",
        subjects.length ? `subject layers: ${subjects.map((l) => l.id).join(", ")}` : 'add a layer with type "subject"',
      );
    const provider = pick<Provider>(flags.provider, PROVIDERS, "local", "provider");
    const strength = pick<Strength>(flags.strength, STRENGTHS, "medium", "strength");
    const target = flags.target === undefined ? -14 : Number(flags.target);
    if (!Number.isFinite(target) || target > -5 || target < -40) throw new VidError("--target must be a LUFS value between -40 and -5", "-14 suits Shorts/Reels/TikTok, -16 suits podcasts");

    const source = resolveAsset(loaded.dir, layer.src);
    const name = basename(layer.src, extname(layer.src));
    const src = `media/${name}.clean.wav`;
    const output = join(ensureDir(join(loaded.dir, "media")), `${name}.clean.wav`);
    const report = await cleanAudio({ source, output, provider, strength, target });

    const raw = await Bun.file(loaded.file).json();
    const entry = raw.layers?.find((l: { id?: string }) => l.id === layer.id);
    if (!entry) throw new VidError(`layer "${layer.id}" disappeared from project.json while cleaning`, "run the command again");
    const previous = entry.audioSrc;
    entry.audioSrc = src;
    await Bun.write(loaded.file, JSON.stringify(raw, null, 2) + "\n");

    return {
      project: loaded.name,
      layer: layer.id,
      output,
      audioSrc: src,
      replacedAudioSrc: previous && previous !== src ? previous : undefined,
      provider,
      strength: provider === "local" ? strength : undefined,
      ...report,
      seconds: Number(((performance.now() - started) / 1000).toFixed(1)),
      next: `listen with "vid preview ${loaded.name}"; to go back to the original sound, delete "audioSrc" from layer "${layer.id}"`,
    };
  },
} satisfies Command;
