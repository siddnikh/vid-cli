import type { Command } from "../lib/command";
import { findRetakes, parseSilences, proposeClips, speechFromSilence, speechFromWords, untranscribedSound, wordsWithin, type Span } from "../lib/cuts";
import { loadProject, probeCached } from "../lib/project";
import { loadTranscript } from "../lib/transcript";
import { resolveAsset, run, VidError } from "../lib/utils";

function numberFlag(flags: Record<string, string | true>, name: string, fallback: number, min: number, max: number) {
  const v = flags[name];
  if (v === undefined) return fallback;
  const n = Number(v);
  if (v === true || !Number.isFinite(n) || n < min || n > max)
    throw new VidError(`--${name} must be a number between ${min} and ${max}`, `e.g. --${name} ${fallback}`);
  return n;
}

async function detectSilences(audioPath: string, minPause: number, noiseDb: number, duration: number): Promise<Span[]> {
  const res = await run([
    "ffmpeg", "-hide_banner", "-nostats", "-nostdin", "-i", audioPath, "-vn",
    "-af", `silencedetect=noise=${noiseDb}dB:d=${minPause}`, "-f", "null", "-",
  ]);
  if (res.code !== 0) {
    const tail = res.stderr.trim().split("\n").slice(-5).join("\n");
    throw new VidError(`silence detection failed:\n${tail}`, 'check the file plays, and run "vid doctor" to confirm silencedetect is available');
  }
  return parseSilences(res.stderr, duration);
}

export default {
  usage: "vid cuts <project> [--layer id] [--min-pause 0.35] [--pad 0.08] [--noise -35] [--apply]",
  summary: "propose subject clips that cut pauses (transcript + silence) and flag retakes",
  async run({ positional, flags }) {
    const [name] = positional;
    const loaded = await loadProject(name);
    const subjects = loaded.project.layers.filter((l) => l.type === "subject");
    const layer = flags.layer ? subjects.find((l) => l.id === flags.layer) : subjects[0];
    if (!layer || layer.type !== "subject")
      throw new VidError(
        flags.layer ? `no subject layer with id "${flags.layer}"` : "no subject layer found",
        subjects.length ? `subject layers: ${subjects.map((s) => s.id).join(", ")}` : 'add a layer with type "subject"',
      );

    const minPause = numberFlag(flags, "min-pause", 0.35, 0.05, 10);
    const pad = numberFlag(flags, "pad", 0.08, 0, 2);
    const noise = numberFlag(flags, "noise", -35, -90, -5);
    const videoPath = resolveAsset(loaded.dir, layer.src);
    const duration = (await probeCached(videoPath)).duration;
    const audioPath = layer.audioSrc ? resolveAsset(loaded.dir, layer.audioSrc) : videoPath;
    const audioInfo = await probeCached(audioPath);
    if (!audioInfo.audio)
      throw new VidError(`${layer.audioSrc ?? layer.src} has no audio track`, "set audioSrc on the subject layer to the separate voice recording");

    const silences = await detectSilences(audioPath, minPause, noise, duration);
    const transcript = await loadTranscript(loaded.dir, layer.src);
    const words = transcript?.words.filter((w) => w.text.trim()) ?? [];
    const method = words.length ? "transcript+silence" : "silence";
    const speech = words.length ? speechFromWords(words, silences, minPause, duration) : speechFromSilence(silences, duration);
    const within = layer.clips?.map((c) => ({ in: c.in, out: Math.min(c.out, duration) }));
    const proposal = proposeClips(speech, { pad, duration, within });
    if (!proposal.clips.length)
      throw new VidError("no speech found, so every clip would be cut", `lower --noise (now ${noise}) if the voice is quiet, or check the audio has speech`);

    const clipSpans = (within ?? [{ in: 0, out: duration }]).map((c) => ({ start: c.in, end: c.out }));
    const untranscribed = words.length
      ? untranscribedSound(words, silences, duration)
          .filter((u) => clipSpans.some((c) => u.end > c.start && u.start < c.end))
          .map((u) => ({ in: Math.round(u.start * 1000) / 1000, out: Math.round(u.end * 1000) / 1000 }))
      : [];
    const possibleRetakes = words.length ? findRetakes(wordsWithin(words, within ?? [{ in: 0, out: duration }])) : [];

    let applied = false;
    if (flags.apply) {
      const raw = await Bun.file(loaded.file).json();
      const target = raw.layers.find((l: { id?: string }) => l.id === layer.id);
      target.clips = proposal.clips;
      await Bun.write(loaded.file, JSON.stringify(raw, null, 2) + "\n");
      applied = true;
    }

    const next = [
      applied
        ? `clips written to layer "${layer.id}"; run "vid validate ${loaded.name}" then "vid preview ${loaded.name}"`
        : `run "vid cuts ${loaded.name}${flags.layer ? ` --layer ${layer.id}` : ""} --apply" to write these clips, or edit them by hand`,
      possibleRetakes.length
        ? "possibleRetakes lists phrases said twice; listen, then remove each earlier take by cutting its deleteRange (source seconds) out of clips"
        : undefined,
      untranscribed.length
        ? "untranscribedSound lists audible stretches with no transcript words; they were kept in case the transcript missed speech. Listen and cut them by hand if they are noise"
        : undefined,
      method === "silence" ? `no transcript found: run "vid transcribe ${loaded.name}" for word-accurate cuts and retake detection` : undefined,
      proposal.pauses.length === 0 ? "no pauses found: lower --min-pause or raise --noise (e.g. -30) for noisy rooms" : undefined,
    ].filter(Boolean);

    return {
      project: loaded.name,
      layer: layer.id,
      method,
      applied,
      settings: { minPause, pad, noiseDb: noise },
      rule: method === "silence" ? "cut where audio is silent" : "cut only where there are no transcript words and the audio is silent",
      timesAre: "source seconds of the recording, like clips",
      durationBefore: proposal.durationBefore,
      durationAfter: proposal.durationAfter,
      secondsSaved: proposal.secondsSaved,
      pausesCut: proposal.pauses.length,
      pauses: proposal.pauses,
      proposedClips: proposal.clips,
      possibleRetakes,
      untranscribedSound: untranscribed,
      next,
    };
  },
} satisfies Command;
