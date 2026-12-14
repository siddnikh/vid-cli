import { join } from "node:path";
import type { Command } from "../lib/command";
import { compile } from "../lib/compile";
import { loadProject } from "../lib/project";
import { ensureDir, run, VidError } from "../lib/utils";

const RATE = 8000;
const WIN = 0.1;

async function rmsWindows(path: string) {
  const res = await run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", path, "-ac", "1", "-ar", String(RATE), "-f", "f32le", "-"]);
  if (res.code !== 0) throw new VidError(`could not read ${path}: ${res.stderr.trim()}`);
  const buf = new Float32Array(res.stdout.buffer, res.stdout.byteOffset, Math.floor(res.stdout.byteLength / 4));
  const size = Math.round(RATE * WIN);
  const out: number[] = [];
  for (let i = 0; i + size <= buf.length; i += size) {
    let sum = 0;
    for (let j = i; j < i + size; j++) sum += buf[j]! * buf[j]!;
    out.push(Math.sqrt(sum / size));
  }
  return out;
}

async function loudness(path: string) {
  const res = await run(["ffmpeg", "-hide_banner", "-nostats", "-i", path, "-af", "ebur128=peak=true", "-f", "null", "-"]);
  const tail = res.stderr.slice(res.stderr.lastIndexOf("Summary:"));
  const num = (re: RegExp) => {
    const m = tail.match(re);
    return m ? Number(m[1]) : undefined;
  };
  return { integratedLufs: num(/I:\s+(-?[\d.]+) LUFS/), truePeakDb: num(/Peak:\s+(-?[\d.]+) dBFS/) };
}

const db = (v: number) => (v > 0 ? 20 * Math.log10(v) : -120);
const r1 = (v: number) => Math.round(v * 10) / 10;
const meanDb = (vals: number[]) => (vals.length ? db(Math.sqrt(vals.reduce((a, v) => a + v * v, 0) / vals.length)) : undefined);

export default {
  usage: "vid audio <project>",
  summary: "check the mix: voice loudness, music level under speech and in gaps, ducking depth",
  async run({ positional }) {
    const loaded = await loadProject(positional[0]);
    const dir = ensureDir(join(loaded.dir, "renders", "stems"));
    const started = performance.now();
    const job = await compile(loaded, "preview", { kind: "stems", dir });
    const res = await run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", ...job.args]);
    if (res.code !== 0) throw new VidError(`stem render failed: ${res.stderr.trim().split("\n").slice(-3).join(" ")}`);
    const voicePath = join(dir, "voice.wav");
    const musicPath = join(dir, "music.wav");
    const [voice, music, voiceLoud] = await Promise.all([rmsWindows(voicePath), rmsWindows(musicPath), loudness(voicePath)]);

    const voicePeak = [...voice].sort((a, b) => a - b)[Math.floor(voice.length * 0.95)] ?? 0;
    const speaking = voice.map((v) => db(v) > db(voicePeak) - 22);
    const hasMusic = music.some((m) => db(m) > -60);
    const under = music.filter((_, i) => speaking[i] && db(music[i]!) > -80);
    const gaps = music.filter((m, i) => !speaking[i] && db(m) > -80);
    const voiceDb = meanDb(voice.filter((_, i) => speaking[i]));
    const underDb = meanDb(under);
    const gapsDb = meanDb(gaps);

    const report: Record<string, unknown> = {
      project: loaded.name,
      seconds: r1((performance.now() - started) / 1000),
      voice: { ...voiceLoud, speakingSeconds: r1(speaking.filter(Boolean).length * WIN) },
      stems: { voice: voicePath, music: musicPath },
    };
    const warnings: string[] = [];
    if (!hasMusic) {
      report.music = null;
    } else {
      const duckDepth = underDb !== undefined && gapsDb !== undefined ? r1(gapsDb - underDb) : undefined;
      const musicVsVoice = underDb !== undefined && voiceDb !== undefined ? r1(underDb - voiceDb) : undefined;
      report.music = {
        underSpeechDb: underDb === undefined ? undefined : r1(underDb),
        inGapsDb: gapsDb === undefined ? undefined : r1(gapsDb),
        duckDepthDb: duckDepth,
        belowVoiceDb: musicVsVoice === undefined ? undefined : -musicVsVoice,
      };
      if (musicVsVoice !== undefined && musicVsVoice > -12) warnings.push("music is within 12 dB of the voice while speaking: lower its volume");
      if (musicVsVoice !== undefined && musicVsVoice < -32) warnings.push("music is barely audible under speech: raise its volume");
      const ducks = loaded.project.audio.some((a) => a.duck);
      if (ducks && duckDepth !== undefined && duckDepth < 3) warnings.push("ducking is under 3 dB: it will be hard to hear the music dip");
    }
    if (voiceLoud.truePeakDb !== undefined && voiceLoud.truePeakDb > -0.5) warnings.push("voice peaks near 0 dBFS: it may clip; run clean-audio or lower the subject volume");
    if (voiceLoud.integratedLufs !== undefined && voiceLoud.integratedLufs < -20)
      warnings.push(`voice is quiet (${voiceLoud.integratedLufs} LUFS): run "vid clean-audio" to normalise it to about -14 LUFS`);
    report.warnings = warnings;
    report.good = warnings.length === 0;
    report.howToRead =
      "duckDepthDb: how far the music dips while the person speaks (6 to 12 is typical). belowVoiceDb: how far the music sits under the voice during speech (15 to 25 is typical).";
    return report;
  },
} satisfies Command;
