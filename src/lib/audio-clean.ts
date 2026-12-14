import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { getEnv, requireKey } from "./config";
import { ffmpeg, hasFilter } from "./ffmpeg";
import { run, VidError } from "./utils";

export type Strength = "light" | "medium" | "strong";
export type Provider = "local" | "elevenlabs";

const SAMPLE_RATE = 48000;
const ROOM_TONE = { from: 0.1, to: 1.4 };

const round = (n: number, d = 1) => (Number.isFinite(n) ? Number(n.toFixed(d)) : null);

export async function audioStream(path: string) {
  const res = await run([
    "ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=duration,channels,sample_rate:format=duration",
    "-of", "json", path,
  ]);
  if (res.code !== 0) throw new VidError(`ffprobe failed on ${path}: ${res.stderr.trim()}`);
  const data = JSON.parse(res.stdout.toString());
  const s = data.streams?.[0];
  if (!s) return undefined;
  const duration = Number(s.duration ?? data.format?.duration ?? 0);
  return { duration, channels: Number(s.channels ?? 1), sampleRate: Number(s.sample_rate ?? 0) };
}

export async function measureLoudness(path: string) {
  const res = await run(["ffmpeg", "-hide_banner", "-nostats", "-nostdin", "-i", path, "-map", "0:a:0", "-af", "ebur128=peak=true", "-f", "null", "-"]);
  if (res.code !== 0) throw new VidError(`loudness measurement failed on ${path}: ${res.stderr.trim().split("\n").slice(-3).join(" ")}`);
  const summary = res.stderr.slice(res.stderr.lastIndexOf("Summary:"));
  const num = (re: RegExp) => {
    const m = summary.match(re)?.[1];
    return m === undefined ? null : m === "-inf" ? -Infinity : Number(m);
  };
  return { integratedLufs: num(/I:\s+(-?[\d.]+|-inf)\s+LUFS/), truePeakDb: num(/Peak:\s+(-?[\d.]+|-inf)\s+dBFS/) };
}

export async function measureLevels(path: string, windowSeconds = 0.05) {
  const rate = 16000;
  const res = await run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-i", path, "-map", "0:a:0", "-ac", "1", "-ar", String(rate), "-f", "f32le", "-"]);
  if (res.code !== 0) throw new VidError(`could not decode audio from ${path}: ${res.stderr.trim()}`);
  const samples = new Float32Array(res.stdout.buffer, res.stdout.byteOffset, Math.floor(res.stdout.byteLength / 4));
  const size = Math.round(rate * windowSeconds);
  const db: number[] = [];
  for (let i = 0; i + size <= samples.length; i += size) {
    let sum = 0;
    for (let j = i; j < i + size; j++) sum += samples[j]! * samples[j]!;
    db.push(10 * Math.log10(sum / size + 1e-12));
  }
  if (!db.length) throw new VidError(`audio in ${path} is too short to measure`);
  const sorted = [...db].sort((a, b) => a - b);
  const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
  const floor = pct(0.1);
  const speech = pct(0.95);
  const threshold = floor + (speech - floor) / 2;
  const onsetIndex = db.findIndex((v) => v > threshold);
  return { windows: db, windowSeconds, noiseFloorDb: floor, speechDb: speech, snrDb: speech - floor, onset: onsetIndex < 0 ? null : onsetIndex * windowSeconds };
}

function hasRoomTone(levels: Awaited<ReturnType<typeof measureLevels>>) {
  const end = Math.floor(ROOM_TONE.to / levels.windowSeconds);
  const lead = levels.windows.slice(Math.ceil(ROOM_TONE.from / levels.windowSeconds), end);
  if (lead.length < 10 || levels.snrDb < 10) return false;
  return Math.max(...lead) < levels.noiseFloorDb + 6;
}

const dbToLinear = (db: number) => Math.min(1, Math.max(0.001, 10 ** (db / 20))).toFixed(5);

// afftdn outputs 25 ms late (measured with a single-sample click at 48 kHz); trim it so speech stays in sync with the picture.
const AFFTDN_DELAY_SAMPLES = 1200;

function denoiseChain(strength: Strength, levels: { noiseFloorDb: number; speechDb: number }, roomTone: boolean, deesser: boolean) {
  const s = {
    light: { nr: 12, nfOffset: 4, gateRange: 0.5 },
    medium: { nr: 24, nfOffset: 8, gateRange: 0.3 },
    strong: { nr: 40, nfOffset: 12, gateRange: 0.15 },
  }[strength];
  // afftdn's nf is a per-band level, not our windowed RMS: with a sampled profile it only bites when set above the RMS floor (measured on generated pink noise).
  const nf = Math.max(-80, Math.min(-20, Math.round(levels.noiseFloorDb + s.nfOffset)));
  const chain = ["highpass=f=80"];
  if (roomTone)
    chain.push(
      `asendcmd=c='${ROOM_TONE.from} afftdn@nr sample_noise start;${ROOM_TONE.to} afftdn@nr sample_noise stop'`,
      `afftdn@nr=nr=${s.nr}:nf=${nf}`,
    );
  else chain.push(`afftdn=nr=${s.nr}:nf=${Math.round(levels.noiseFloorDb)}:tn=1`);
  chain.push(`atrim=start_sample=${AFFTDN_DELAY_SAMPLES}`, "asetpts=PTS-STARTPTS");
  const gate = Math.min(levels.noiseFloorDb + 10, levels.speechDb - 20);
  chain.push(
    `agate=threshold=${dbToLinear(gate)}:ratio=2:range=${s.gateRange}:attack=5:release=250`,
    `acompressor=threshold=${dbToLinear(levels.speechDb - 6)}:ratio=2:attack=20:release=250`,
  );
  if (deesser) chain.push("deesser=i=0.3");
  return chain;
}

const TRUE_PEAK = -1.5;

async function loudnormMeasure(input: string, head: string[], target: number) {
  const res = await run([
    "ffmpeg", "-hide_banner", "-nostats", "-nostdin", "-i", input, "-map", "0:a:0",
    "-af", [...head, `loudnorm=I=${target}:TP=${TRUE_PEAK}:LRA=11:print_format=json`].join(","), "-f", "null", "-",
  ]);
  const json = res.stderr.slice(res.stderr.lastIndexOf("{"), res.stderr.lastIndexOf("}") + 1);
  if (res.code !== 0 || !json) throw new VidError(`loudness analysis failed: ${res.stderr.trim().split("\n").slice(-4).join(" ")}`, 'run "vid doctor" to check ffmpeg filters');
  return JSON.parse(json) as Record<string, string>;
}

async function loudnormTwoPass(input: string, output: string, chain: string[], target: number, totalSamples: number, channels: number) {
  const head = [`aresample=${SAMPLE_RATE}:first_pts=0`, ...chain];
  let m = await loudnormMeasure(input, head, target);
  // Without a limiter, loudnorm drops out of linear mode on peaky speech and lands short of the target.
  // alimiter caps sample peaks, not true peaks, so tighten until the measured true peak leaves room for the gain.
  const base = head.length;
  let ceiling = TRUE_PEAK - 0.5;
  for (let attempt = 0; attempt < 4; attempt++) {
    const excess = Number(m.input_tp) + (target - Number(m.input_i)) - TRUE_PEAK;
    if (!Number.isFinite(excess) || excess <= 0) break;
    const gain = attempt === 0 ? target - Number(m.input_i) : 0;
    if (attempt > 0) ceiling -= excess + 0.3;
    const pre = attempt === 0 ? [`volume=${gain.toFixed(2)}dB`] : [head[base]!];
    head.splice(base, head.length - base, ...pre, `alimiter=limit=${Math.max(0.0625, 10 ** (ceiling / 20)).toFixed(5)}:attack=5:release=50:level=false:latency=1`);
    m = await loudnormMeasure(input, head, target);
  }
  const measured = Number(m.input_i);
  const loudnorm = Number.isFinite(measured)
    ? `loudnorm=I=${target}:TP=${TRUE_PEAK}:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`
    : `loudnorm=I=${target}:TP=${TRUE_PEAK}:LRA=11`;
  await ffmpeg([
    "-i", input, "-map", "0:a:0",
    "-af", [...head, loudnorm, `aresample=${SAMPLE_RATE}`, `apad=whole_len=${totalSamples}`, `atrim=end_sample=${totalSamples}`].join(","),
    "-ac", String(channels), "-ar", String(SAMPLE_RATE), "-c:a", "pcm_s16le", output,
  ]);
}

function elevenLabsError(status: number, body: string) {
  const detail = body.slice(0, 300);
  if (status === 401 || status === 403) return new VidError(`ElevenLabs rejected the API key (${status}): ${detail}`, "check ELEVENLABS_API_KEY, or use --provider local");
  if (status === 413) return new VidError("ElevenLabs: audio file too large", "trim the recording or use --provider local");
  if (status === 429) return new VidError("ElevenLabs rate limit or quota reached", "wait and retry, or use --provider local");
  return new VidError(`ElevenLabs audio isolation failed (${status}): ${detail}`, "retry, or use --provider local");
}

async function isolateWithElevenLabs(source: string, work: string) {
  const key = requireKey("ELEVENLABS_API_KEY", "ElevenLabs voice isolation");
  const base = (getEnv("VID_ELEVENLABS_BASE_URL") ?? "https://api.elevenlabs.io").replace(/\/+$/, "");
  const upload = join(work, "upload.wav");
  await ffmpeg(["-i", source, "-map", "0:a:0", "-ar", String(SAMPLE_RATE), "-c:a", "pcm_s16le", upload]);
  const form = new FormData();
  form.append("audio", new Blob([await Bun.file(upload).arrayBuffer()], { type: "audio/wav" }), "audio.wav");
  form.append("file_format", "other");
  let res: Response;
  try {
    res = await fetch(`${base}/v1/audio-isolation`, { method: "POST", headers: { "xi-api-key": key }, body: form });
  } catch (e) {
    throw new VidError(`could not reach ElevenLabs: ${(e as Error).message}`, "check the network, or use --provider local");
  }
  if (!res.ok) throw elevenLabsError(res.status, await res.text());
  const type = res.headers.get("content-type") ?? "";
  const ext = type.includes("wav") ? "wav" : type.includes("ogg") ? "ogg" : type.includes("pcm") ? "raw" : "mp3";
  const out = join(work, `isolated.${ext}`);
  await Bun.write(out, await res.arrayBuffer());
  if (ext === "raw") throw new VidError("ElevenLabs returned raw PCM, which vid cannot decode without a format", "use --provider local");
  return out;
}

export async function cleanAudio(opts: {
  source: string;
  output: string;
  provider: Provider;
  strength: Strength;
  target: number;
}) {
  const info = await audioStream(opts.source);
  if (!info || info.duration <= 0) throw new VidError(`${basename(opts.source)} has no audio track`, "record with sound, or set the subject layer's audioSrc to a separate audio file");
  const totalSamples = Math.round(info.duration * SAMPLE_RATE);
  const channels = Math.min(2, Math.max(1, info.channels));
  const work = mkdtempSync(join(tmpdir(), "vid-clean-"));
  try {
    const [before, levelsBefore] = await Promise.all([measureLoudness(opts.source), measureLevels(opts.source)]);
    const roomTone = hasRoomTone(levelsBefore);
    const tmpOut = join(work, `out${extname(opts.output) || ".wav"}`);
    let chain: string[];
    let input = opts.source;
    if (opts.provider === "elevenlabs") {
      input = await isolateWithElevenLabs(opts.source, work);
      chain = [];
    } else chain = denoiseChain(opts.strength, levelsBefore, roomTone, await hasFilter("deesser"));
    await loudnormTwoPass(input, tmpOut, chain, opts.target, totalSamples, channels);
    renameSync(tmpOut, opts.output);
    const [after, levelsAfter, outInfo] = await Promise.all([measureLoudness(opts.output), measureLevels(opts.output), audioStream(opts.output)]);
    return {
      duration: { source: round(info.duration, 3), cleaned: round(outInfo?.duration ?? 0, 3) },
      noiseProfile:
        opts.provider === "elevenlabs" ? "ElevenLabs voice isolation" : roomTone ? `learned from room tone ${ROOM_TONE.from}-${ROOM_TONE.to}s` : "adaptive (no quiet lead-in found)",
      loudness: {
        before: { integratedLufs: round(before.integratedLufs ?? NaN), truePeakDb: round(before.truePeakDb ?? NaN) },
        after: { integratedLufs: round(after.integratedLufs ?? NaN), truePeakDb: round(after.truePeakDb ?? NaN) },
        target: opts.target,
      },
      noise: {
        floorDbBefore: round(levelsBefore.noiseFloorDb),
        floorDbAfter: round(levelsAfter.noiseFloorDb),
        snrDbBefore: round(levelsBefore.snrDb),
        snrDbAfter: round(levelsAfter.snrDb),
      },
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
