import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Command } from "../lib/command";
import { requireKey } from "../lib/config";
import { ffmpeg, hasEncoder, probe } from "../lib/ffmpeg";
import { loadProject } from "../lib/project";
import { getProvider } from "../lib/transcribe";
import { joinWords, normalizeWords } from "../lib/transcribe/words";
import { loadTranscript, transcriptPath, type Transcript } from "../lib/transcript";
import { resolveAsset, VidError } from "../lib/utils";

const str = (v: string | true | undefined) => (typeof v === "string" ? v : undefined);

function unsure(t: Transcript) {
  const low = t.words.filter((w) => w.confidence !== undefined && w.confidence < 0.5);
  if (!low.length) return {};
  const share = low.length / Math.max(1, t.words.length);
  const small = /tiny|base/.test(t.model ?? "");
  return {
    unsureWords: low.slice(0, 12).map((w) => ({ at: w.start, text: w.text, confidence: Number(w.confidence!.toFixed(2)) })),
    ...(share > 0.04 && small
      ? { hint: `${Math.round(share * 100)}% of words are uncertain: for captions people will read, run "vid setup whisper --model medium.en" once, then "vid transcribe <project> --model medium.en --force"` }
      : { hint: 'check unsureWords against the audio; fix misheard ones with the captions "replace" field' }),
  };
}

function summary(t: Transcript, file: string, project: string) {
  return {
    provider: t.provider,
    model: t.model,
    language: t.language,
    words: t.words.length,
    duration: t.duration,
    seconds: t.seconds,
    speed: `${(t.duration / Math.max(0.01, t.seconds)).toFixed(1)}x realtime`,
    file,
    preview: t.text.length > 200 ? `${t.text.slice(0, 200)}...` : t.text,
    ...unsure(t),
    next: `word times are in source seconds of the recording; use them for a captions layer, or run "vid cuts ${project}" to propose clips`,
  };
}

async function extractAudio(input: string, dir: string, forUpload: boolean) {
  if (forUpload && (await hasEncoder("libmp3lame"))) {
    const out = join(dir, "audio.mp3");
    await ffmpeg(["-i", input, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "32k", out]);
    return out;
  }
  const out = join(dir, forUpload ? "audio.flac" : "audio.wav");
  await ffmpeg(["-i", input, "-vn", "-ac", "1", "-ar", "16000", ...(forUpload ? ["-c:a", "flac"] : ["-c:a", "pcm_s16le"]), out]);
  return out;
}

const command: Command = {
  usage: "vid transcribe <project> [--provider local|groq|openai|deepgram|assemblyai|elevenlabs|<custom>] [--model] [--language] [--force]",
  summary: "word-timed transcript; also --layer --model --language --prompt --force",
  async run({ positional, flags }) {
    const [name] = positional;
    const loaded = await loadProject(name);
    const subjects = loaded.project.layers.filter((l) => l.type === "subject");
    const layer = flags.layer ? subjects.find((l) => l.id === flags.layer) : subjects[0];
    if (!layer || layer.type !== "subject")
      throw new VidError(
        flags.layer ? `no subject layer with id "${flags.layer}"` : "no subject layer found",
        subjects.length ? `subject layers: ${subjects.map((l) => l.id).join(", ")}` : 'add a layer with type "subject"',
      );
    const file = transcriptPath(loaded.dir, layer.src);
    if (!flags.force) {
      const existing = await loadTranscript(loaded.dir, layer.src);
      if (existing) return { cached: true, ...summary(existing, file, loaded.name), hint: "pass --force to transcribe again" };
    }

    const source = resolveAsset(loaded.dir, layer.audioSrc ?? layer.src);
    const info = await probe(source);
    if (!info.audio) throw new VidError(`${layer.audioSrc ?? layer.src} has no audio track`, 'set "audioSrc" on the layer to a file with the speech');
    const provider = getProvider(str(flags.provider));
    if (provider.envKey) requireKey(provider.envKey, provider.name);

    const started = performance.now();
    const work = mkdtempSync(join(tmpdir(), "vid-transcribe-"));
    try {
      const audio = await extractAudio(source, work, !provider.local);
      const duration = (await probe(audio)).duration;
      const result = await provider.transcribe(audio, { language: str(flags.language), model: str(flags.model), prompt: str(flags.prompt) });
      const words = normalizeWords(result.words, duration);
      const transcript: Transcript = {
        provider: provider.name,
        model: result.model,
        language: result.language,
        duration: Number(duration.toFixed(3)),
        text: (result.text || joinWords(words)).trim(),
        words,
        createdAt: new Date().toISOString(),
        seconds: Number(((performance.now() - started) / 1000).toFixed(2)),
      };
      await Bun.write(file, JSON.stringify(transcript, null, 2) + "\n");
      return {
        cached: false,
        layer: layer.id,
        source: layer.audioSrc ?? layer.src,
        ...summary(transcript, file, loaded.name),
        ...(words.length ? {} : { warning: "no speech found in the recording" }),
      };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
};

export default command;
