import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { audioStream } from "../src/lib/audio-clean";
import { decodeMono, echoTail, envelopeDb, findWordEnds, MEASURE_RATE } from "../src/lib/audio-measure";
import { deepFilterAvailable } from "../src/lib/audio-repair";
import { probe } from "../src/lib/ffmpeg";
import { PROJECTS_DIR, ROOT, VID_HOME } from "../src/lib/utils";

if (!process.env.VID_HOME || VID_HOME.startsWith(join(homedir(), "Movies"))) {
  console.log('set VID_HOME to a temporary folder: VID_HOME="${TMPDIR:-/tmp}/vid-test-home" bun scripts/test-audio.ts');
  process.exit(1);
}

const RATE = 48000;
const work = mkdtempSync(join(tmpdir(), "vid-audio-"));
const emptyConfig = join(work, "config");
mkdirSync(emptyConfig);
const failures: string[] = [];
const speeds: { option: string; seconds: number; realtime: number }[] = [];
const PROJECTS = ["test-audio-echo", "test-audio-noise", "test-audio-clip", "test-audio-fx"];
const CLICK_PERIOD = 17760;
const CLICK_OFFSET = 500;
const DF = deepFilterAvailable();

function sh(cmd: string[]) {
  const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")}\n${r.stderr.toString()}`);
  return r.stdout;
}

async function vid(args: string[], expectOk = true) {
  const started = performance.now();
  const proc = Bun.spawn(["bun", join(ROOT, "src/cli.ts"), ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, VID_CONFIG_DIR: emptyConfig, ELEVENLABS_API_KEY: "" },
  });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  let json: any;
  try {
    json = JSON.parse(out);
  } catch {
    throw new Error(`vid ${args.join(" ")} did not print JSON:\n${out}\n${err}`);
  }
  if (expectOk && !json.ok) throw new Error(`vid ${args.join(" ")} failed: ${json.error}\nhint: ${json.hint}`);
  if (!expectOk && json.ok) throw new Error(`vid ${args.join(" ")} should have failed`);
  const secs = (performance.now() - started) / 1000;
  console.log(`${expectOk ? "ok " : "ok (expected error)"}  vid ${args.join(" ")}  (${secs.toFixed(1)}s)`);
  return json;
}

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(`assertion failed: ${msg}`);
}

async function section(name: string, fn: () => Promise<void>) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
  console.log(`\n== ${name}`);
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (e) {
    console.log(`FAILED ${name}: ${(e as Error).message}`);
    failures.push(name);
  }
}

// Sample-accurate lag of b against a (positive: b is late), from cross-correlation over speech.
async function lagMs(a: string, b: string) {
  const [x, y] = await Promise.all([decodeMono(a, RATE), decodeMono(b, RATE)]);
  const from = Math.round(2 * RATE);
  const to = Math.min(x.length, y.length, from + 4 * RATE);
  const max = Math.round(0.025 * RATE);
  let best = 0;
  let bestScore = -Infinity;
  for (let lag = -max; lag <= max; lag++) {
    let s = 0;
    for (let i = from; i < to; i++) s += x[i]! * (y[i + lag] ?? 0);
    if (s > bestScore) [best, bestScore] = [lag, s];
  }
  return (best / RATE) * 1000;
}

const dbOf = (v: number) => 10 * Math.log10(v + 1e-20);

function meanPowerDb(x: Float32Array, from = 0, to = x.length) {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i]! * x[i]!;
  return dbOf(s / Math.max(1, to - from));
}

async function bandDb(path: string, lo: number, hi: number, from?: number, to?: number) {
  const range = from !== undefined ? ["-ss", String(from), "-t", String((to ?? from + 1) - from)] : [];
  const filtered = sh(["ffmpeg", "-loglevel", "error", ...range, "-i", path, "-ac", "1", "-af", `highpass=f=${lo}:p=2,highpass=f=${lo}:p=2,lowpass=f=${hi}:p=2,lowpass=f=${hi}:p=2`, "-f", "f32le", "-ar", String(RATE), "-"]);
  const f = new Float32Array(filtered.buffer, filtered.byteOffset, Math.floor(filtered.byteLength / 4));
  return meanPowerDb(f);
}

function siSdr(ref: Float32Array, est: Float32Array) {
  const n = Math.min(ref.length, est.length);
  let rr = 0;
  let re = 0;
  for (let i = 0; i < n; i++) {
    rr += ref[i]! * ref[i]!;
    re += ref[i]! * est[i]!;
  }
  const a = re / rr;
  let sig = 0;
  let err = 0;
  for (let i = 0; i < n; i++) {
    const t = a * ref[i]!;
    sig += t * t;
    err += (est[i]! - t) ** 2;
  }
  return dbOf(sig / err);
}

// Median level change of soft syllables (20-30 dB under the dry speech peak), after matching the loud parts.
function softSpeechChange(dryEnv: number[], env: number[]) {
  const sorted = dryEnv.filter((v) => v > -100).sort((a, b) => a - b);
  const peak = sorted[Math.floor(sorted.length * 0.95)]!;
  const diffs = (lo: number, hi: number) =>
    dryEnv.flatMap((v, i) => (v > peak - hi && v <= peak - lo && env[i] !== undefined ? [env[i]! - v] : [])).sort((a, b) => a - b);
  const loud = diffs(0, 10);
  const soft = diffs(20, 30);
  return soft[Math.floor(soft.length / 2)]! - loud[Math.floor(loud.length / 2)]!;
}

function zeroCrossHz(x: Float32Array, from: number, to: number) {
  let crossings = 0;
  for (let i = from + 1; i < to; i++) if ((x[i - 1]! < 0 && x[i]! >= 0) || (x[i - 1]! >= 0 && x[i]! < 0)) crossings++;
  return crossings / 2 / ((to - from) / RATE);
}

async function makeTake(project: string, audio: string, extra: Record<string, unknown> = {}) {
  const dir = join(PROJECTS_DIR, project);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "media"), { recursive: true });
  mkdirSync(join(dir, "assets"), { recursive: true });
  const take = join(dir, "media", "take1.mov");
  const d = (await probe(audio)).duration;
  sh([
    "ffmpeg", "-loglevel", "error", "-y", "-i", audio, "-f", "lavfi", "-i", `color=c=0x1fb34a:s=270x480:r=30:d=${d}`,
    "-map", "1:v", "-map", "0:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-t", String(d), take,
  ]);
  await writeProject(project, [{ type: "color", id: "bg", color: "#101010" }, { type: "subject", id: "me", src: "media/take1.mov", key: { color: "#1fb34a" } }], [], extra);
  return take;
}

async function writeProject(project: string, layers: unknown[], audio: unknown[], extra: Record<string, unknown> = {}) {
  const dir = join(PROJECTS_DIR, project);
  mkdirSync(dir, { recursive: true });
  await Bun.write(join(dir, "project.json"), JSON.stringify({ name: project, format: "vertical", fps: 30, ...extra, layers, audio }, null, 2) + "\n");
}

const cleaned = (project: string) => join(PROJECTS_DIR, project, "media", "take1.clean.wav");

async function cleanRun(project: string, flags: string[], label: string, source: string) {
  const json = await vid(["clean-audio", project, ...flags]);
  const out = join(work, `${project}-${label}.wav`);
  sh(["cp", cleaned(project), out]);
  const [src, dst] = await Promise.all([audioStream(source), audioStream(out)]);
  assert(Math.abs(src!.duration - dst!.duration) <= 1 / RATE + 1e-6 || Math.round(src!.duration * RATE) === Math.round(dst!.duration * RATE), `${label}: length unchanged (${src!.duration}s -> ${dst!.duration}s)`);
  const lag = await lagMs(source, out);
  assert(Math.abs(lag) <= 1, `${label}: timing in sync within 1 ms (lag ${lag.toFixed(3)} ms)`);
  speeds.push({ option: `clean-audio ${flags.join(" ") || "(default)"}`, seconds: json.seconds, realtime: Number((src!.duration / json.seconds).toFixed(1)) });
  console.log(`    ${label}: lag ${lag.toFixed(3)} ms, ${json.seconds}s (${(src!.duration / json.seconds).toFixed(1)}x realtime) timings ${JSON.stringify(json.timings)}`);
  return { json, out };
}

async function lateTail(path: string, ends: number[]) {
  return echoTail(envelopeDb(await decodeMono(path), MEASURE_RATE), ends)!;
}

try {
  const speech = join(work, "speech.aiff");
  sh([
    "say", "-o", speech,
    "Hello, this is a test of the voice cleanup. [[slnc 500]] Three things nobody tells you about editing short videos. [[slnc 400]] First, [[slnc 400]] the sound matters more than the picture. [[slnc 500]] Second, [[slnc 400]] cut every pause. [[slnc 500]] Third, keep it short. [[slnc 400]] That is all.",
  ]);
  const dry = join(work, "dry.wav");
  sh([
    "ffmpeg", "-loglevel", "error", "-y", "-i", speech, "-f", "lavfi", "-i", `anoisesrc=color=white:amplitude=0.0003:sample_rate=${RATE}:d=40:seed=11`,
    "-filter_complex", `[0:a]aresample=${RATE},loudnorm=I=-18:TP=-3,adelay=1500:all=1,apad=pad_dur=1[d];[d][1:a]amix=inputs=2:normalize=0:duration=first`,
    "-ac", "1", "-ar", String(RATE), dry,
  ]);
  const ir = join(work, "ir.wav");
  sh([
    "ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `anoisesrc=color=white:amplitude=1:sample_rate=${RATE}:d=1.2:seed=7`,
    "-af", "aeval='if(lt(t\\,0.005)\\,0\\,val(0)*0.018*exp(-6.91*t/0.6))',aeval='if(eq(n\\,0)\\,1\\,val(0))'", "-ac", "1", ir,
  ]);
  const reverberant = join(work, "reverberant.wav");
  sh(["ffmpeg", "-loglevel", "error", "-y", "-i", dry, "-i", ir, "-filter_complex", "[0:a][1:a]afir=dry=1:wet=1:irnorm=-1:irgain=1", "-ac", "1", reverberant]);
  const noisy = join(work, "noisy.wav");
  sh([
    "ffmpeg", "-loglevel", "error", "-y", "-i", dry,
    "-f", "lavfi", "-i", `anoisesrc=color=pink:amplitude=0.02:sample_rate=${RATE}:d=40:seed=3`,
    "-f", "lavfi", "-i", `aevalsrc='0.01*sin(2*PI*50*t)+0.005*sin(2*PI*100*t)+0.003*sin(2*PI*150*t)':s=${RATE}:d=40`,
    "-f", "lavfi", "-i", `aevalsrc='0.6*(eq(mod(n\\,${CLICK_PERIOD})\\,${CLICK_OFFSET})-0.7*eq(mod(n\\,${CLICK_PERIOD})\\,${CLICK_OFFSET + 1})+0.4*eq(mod(n\\,${CLICK_PERIOD})\\,${CLICK_OFFSET + 2}))':s=${RATE}:d=40`,
    "-filter_complex", "[0:a][1:a][2:a][3:a]amix=inputs=4:normalize=0:duration=first", "-ac", "1", "-ar", String(RATE), noisy,
  ]);
  const clippedAudio = join(work, "clipped.wav");
  sh(["ffmpeg", "-loglevel", "error", "-y", "-i", dry, "-af", "asoftclip=type=hard:threshold=0.2", "-c:a", "pcm_s16le", clippedAudio]);
  console.log(`material: ${(await probe(dry)).duration.toFixed(2)} s of speech; DeepFilterNet ${DF ? "available (uv found)" : "not available (no uv): neural runs use the built-in engine"}`);

  await section("echo: --echo shortens the reverb tail (A/B against the default chain)", async () => {
    const take = await makeTake("test-audio-echo", reverberant);
    const env = envelopeDb(await decodeMono(take), MEASURE_RATE);
    const { ends } = findWordEnds(env);
    assert(ends.length >= 4, `found word ends to measure (${ends.length})`);
    const inputTail = await lateTail(take, ends);
    const input = inputTail.lateTailDb;
    const dryEnv = envelopeDb(await decodeMono(dry), MEASURE_RATE);
    const base = await cleanRun("test-audio-echo", [], "default", take);
    const baseFull = await lateTail(base.out, ends);
    const baseTail = baseFull.lateTailDb;
    assert(base.json.echo.before && base.json.echo.after, "report has echo before/after");
    console.log(`    late tail: input ${input.toFixed(1)} dB, default chain ${baseTail.toFixed(1)} dB`);
    for (const engine of process.env.ENGINES?.split(",") ?? (DF ? ["deepfilter", "builtin"] : ["builtin"])) {
      const tails: number[] = [];
      for (const strength of ["light", "medium", "strong"]) {
        const r = await cleanRun("test-audio-echo", ["--echo", strength, "--engine", engine], `echo-${strength}-${engine}`, take);
        const t = await lateTail(r.out, ends);
        tails.push(t.lateTailDb);
        assert(r.json.repairs.echo.strength === strength, "report names the echo strength");
        assert(r.json.echo.after.lateTailDb < base.json.echo.after.lateTailDb - 2, "report shows a shorter tail than the default chain");
        console.log(`    ${engine} ${strength}: late tail ${t.lateTailDb.toFixed(1)} dB (${(t.lateTailDb - baseTail).toFixed(1)} dB vs default), decay to -30 dB ${t.decay30Ms} ms, rt60 ${t.rt60Ms ?? "n/a"} ms`);
        assert(t.lateTailDb < baseTail - 2, `${engine} ${strength}: late tail at least 2 dB below the default chain`);
        assert(r.json.echo.after.lateTailDb < r.json.echo.before.lateTailDb - 1, `${engine} ${strength}: reported tail below the input's (${r.json.echo.before.lateTailDb} -> ${r.json.echo.after.lateTailDb})`);
        const soft = softSpeechChange(dryEnv, envelopeDb(await decodeMono(r.out), MEASURE_RATE));
        assert(soft > -3, `${engine} ${strength}: soft syllables keep their level (median change ${soft.toFixed(1)} dB)`);
        console.log(`      tail 50-300 ms ${t.tailDb.toFixed(1)} dB (input ${inputTail.tailDb.toFixed(1)}, default ${baseFull.tailDb.toFixed(1)}); soft syllables ${soft >= 0 ? "+" : ""}${soft.toFixed(1)} dB`);
      }
      assert(tails[2]! < tails[0]! - 6, `${engine}: strong removes at least 6 dB more tail than light (${tails.map((t) => t.toFixed(1)).join(", ")})`);
      assert(tails[1]! <= tails[0]! + 0.5 && tails[2]! <= tails[1]! + 0.5, `${engine}: light >= medium >= strong`);
    }
    const transcript = join(PROJECTS_DIR, "test-audio-echo", "media", "take1.transcript.json");
    const words = ends.map((e, i) => ({ text: `w${i}`, start: e * 0.01 - 0.4, end: e * 0.01 + 0.03 }));
    await Bun.write(transcript, JSON.stringify({ provider: "test", duration: 19, text: "", words, createdAt: "", seconds: 0 }));
    const withWords = await vid(["clean-audio", "test-audio-echo", "--echo", "light", "--engine", "builtin"]);
    assert(withWords.echo.measuredAt.includes("from the transcript"), `echo measured at transcript word ends (${withWords.echo.measuredAt})`);
    rmSync(transcript);
    const bad = await vid(["clean-audio", "test-audio-echo", "--echo", "huge"], false);
    assert(bad.error.includes("--echo"), "bad --echo explains the allowed values");
  });

  await section("denoise: neural lowers the noise floor below fft (A/B)", async () => {
    const take = await makeTake("test-audio-noise", noisy);
    const base = await cleanRun("test-audio-noise", [], "fft", take);
    const floors: Record<string, number> = { fft: base.json.noise.floorDbAfter };
    const runs = DF ? [["deepfilter"], ["builtin"]] : [["builtin"]];
    for (const [engine] of runs) {
      const r = await cleanRun("test-audio-noise", ["--denoise", "neural", "--engine", engine!], `neural-${engine}`, take);
      floors[engine!] = r.json.noise.floorDbAfter;
      assert(r.json.noise.floorDbAfter < r.json.noise.floorDbBefore - 10, `${engine}: noise floor at least 10 dB lower than the input`);
    }
    console.log(`    noise floor before ${base.json.noise.floorDbBefore} dB; after: ${JSON.stringify(floors)}`);
    if (DF) assert(floors.deepfilter! < floors.fft! - 6, `DeepFilterNet floor at least 6 dB below afftdn (${floors.deepfilter} vs ${floors.fft})`);
  });

  await section("declick removes the clicks (A/B)", async () => {
    const take = join(PROJECTS_DIR, "test-audio-noise", "media", "take1.mov");
    const residual = async (path: string) => {
      const x = await decodeMono(path, RATE);
      let at = 0;
      let count = 0;
      for (let p = CLICK_OFFSET; p + 8 < x.length; p += CLICK_PERIOD) {
        for (let i = p - 2; i < p + 6; i++) at += x[i]! * x[i]!;
        count += 8;
      }
      let around = 0;
      let n = 0;
      for (let p = CLICK_OFFSET; p + 400 < x.length; p += CLICK_PERIOD) {
        for (let i = p + 100; i < p + 400; i++) around += x[i]! * x[i]!;
        n += 300;
      }
      return dbOf(at / count) - dbOf(around / n);
    };
    const without = await residual(join(work, "test-audio-noise-fft.wav"));
    const r = await cleanRun("test-audio-noise", ["--declick"], "declick", take);
    const withDeclick = await residual(r.out);
    console.log(`    energy at the click positions relative to the 2-8 ms after: input ${(await residual(take)).toFixed(1)} dB, default ${without.toFixed(1)} dB, --declick ${withDeclick.toFixed(1)} dB`);
    assert(withDeclick < without - 6, "--declick lowers the clicks by at least 6 dB");
    assert(withDeclick < 3, "clicks no louder than the surrounding sound after --declick");
  });

  await section("declip repairs clipped speech only when needed", async () => {
    const take = await makeTake("test-audio-clip", clippedAudio);
    const base = await cleanRun("test-audio-clip", [], "noclip", take);
    assert(base.json.clipping.clippedPercentBefore > 1, `clipping detected (${base.json.clipping.clippedPercentBefore}%)`);
    assert(base.json.warnings.some((w: string) => w.includes("--declip")), "default run warns and suggests --declip");
    const r = await cleanRun("test-audio-clip", ["--declip"], "declip", take);
    assert(r.json.repairs.declip === "applied", "declip applied on clipped audio");
    const ref = await makeTake("test-audio-clip", dry);
    const truth = await cleanRun("test-audio-clip", [], "unclipped", ref);
    const [t, a, b] = await Promise.all([decodeMono(truth.out, RATE), decodeMono(base.out, RATE), decodeMono(r.out, RATE)]);
    const sa = siSdr(t, a);
    const sb = siSdr(t, b);
    console.log(`    SI-SDR against the same chain run on the unclipped speech: clipped ${sa.toFixed(1)} dB, with --declip ${sb.toFixed(1)} dB`);
    assert(sb > sa + 2, "--declip brings the result at least 2 dB closer to the unclipped speech");
    const skipped = await vid(["clean-audio", "test-audio-clip", "--declip"]);
    assert(skipped.repairs.declip === "skipped: no clipping detected", "--declip skips audio that is not clipped");
    const forced = await cleanRun("test-audio-clip", ["--declip", "force"], "declip-force", ref);
    assert(forced.json.repairs.declip === "applied", "--declip force always applies");
  });

  await section("voice presets change the tone", async () => {
    const take = join(PROJECTS_DIR, "test-audio-echo", "media", "take1.mov");
    const base = join(work, "test-audio-echo-default.wav");
    const bands = async (p: string) => ({ low: await bandDb(p, 80, 250), mud: await bandDb(p, 250, 500), presence: await bandDb(p, 2500, 5000), air: await bandDb(p, 8000, 16000) });
    const b = await bands(base);
    for (const voice of ["warm", "clear", "broadcast"]) {
      const r = await cleanRun("test-audio-echo", ["--voice", voice], `voice-${voice}`, take);
      const v = await bands(r.out);
      const d = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, Number((x - b[k as keyof typeof b]).toFixed(1))]));
      console.log(`    ${voice}: band change vs default (dB) ${JSON.stringify(d)}`);
      if (voice === "warm") assert(d.low! - d.presence! >= 2, "warm: lows up relative to presence by 2 dB or more");
      if (voice === "clear") assert(d.presence! - d.mud! >= 3, "clear: presence up relative to mud by 3 dB or more");
      if (voice === "broadcast") assert(d.low! - d.mud! >= 2 && d.presence! - d.mud! >= 2, "broadcast: lows and presence up relative to mud");
    }
  });

  await section("effects on audio tracks and the subject voice", async () => {
    const project = "test-audio-fx";
    const dir = join(PROJECTS_DIR, project);
    const take = await makeTake(project, join(work, "dry.wav"));
    const tone = join(dir, "assets", "tone.wav");
    sh(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=f=440:r=${RATE}:d=0.5`, "-af", "afade=t=in:d=0.01,afade=t=out:st=0.49:d=0.01,volume=-6dB", "-ac", "2", tone]);
    const layers = [{ type: "color", id: "bg", color: "#101010" }];
    sh(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=f=1000:r=${RATE}:d=0.5`, "-af", "afade=t=in:d=0.01,afade=t=out:st=0.49:d=0.01,volume=-6dB", "-ac", "2", join(dir, "assets", "tone1k.wav")]);
    const track = (effects?: unknown[], src = "tone") => [{ id: "sfx", src: `assets/${src}.wav`, start: 1, ...(effects ? { effects } : {}) }];
    const stem = async (effects?: unknown[], src = "tone") => {
      await writeProject(project, layers, track(effects, src), { duration: 4 });
      const j = await vid(["audio", project]);
      const out = join(work, `fx-${src}-${effects ? JSON.stringify(effects).replace(/[^a-z0-9]+/gi, "-") : "none"}.wav`);
      sh(["cp", j.stems.music, out]);
      return out;
    };
    const dry = await stem();
    const dry1k = await stem(undefined, "tone1k");
    const x0 = await decodeMono(dry, RATE);
    const win = (x: Float32Array, a: number, b: number) => meanPowerDb(x, Math.round(a * RATE), Math.round(b * RATE));
    const toneDb = win(x0, 1.05, 1.45);
    const tail0 = win(x0, 1.6, 2.5);
    const checks: Record<string, (x: Float32Array, path: string) => Promise<string>> = {
      echo: async (x) => {
        const t = win(x, 1.6, 2.5);
        assert(t > tail0 + 30 && t > toneDb - 20, `echo adds repeats after the sound (${t.toFixed(1)} vs ${tail0.toFixed(1)} dB)`);
        return `tail 1.6-2.5 s ${tail0.toFixed(1)} -> ${t.toFixed(1)} dB`;
      },
      reverb: async (x) => {
        const t = win(x, 1.52, 1.9);
        assert(t > tail0 + 30, `reverb adds a decaying tail (${t.toFixed(1)} dB)`);
        return `tail 1.52-1.9 s ${tail0.toFixed(1)} -> ${t.toFixed(1)} dB`;
      },
      pitch: async (x) => {
        const f = zeroCrossHz(x, Math.round(1.1 * RATE), Math.round(1.4 * RATE));
        const want = 440 * 2 ** (-3 / 12);
        assert(Math.abs(f - want) < 6, `pitch -3 semitones: ${f.toFixed(1)} Hz (want ${want.toFixed(1)})`);
        return `440 Hz -> ${f.toFixed(1)} Hz`;
      },
      speed: async (x) => {
        const f = zeroCrossHz(x, Math.round(1.05 * RATE), Math.round(1.3 * RATE));
        assert(Math.abs(f - 660) < 8, `speed 1.5: ${f.toFixed(1)} Hz (want 660)`);
        const after = win(x, 1.36, 1.45);
        assert(after < toneDb - 30, "speed 1.5 shortens the 0.5 s sound to about 0.33 s");
        return `440 Hz -> ${f.toFixed(1)} Hz, sound ends by 1.34 s`;
      },
      eq: async (x) => {
        const d = win(x, 1.05, 1.45) - win(await decodeMono(dry1k, RATE), 1.05, 1.45);
        assert(d > 8, `eq mid +10 dB raises a 1 kHz tone by more than 8 dB (${d.toFixed(1)})`);
        return `1 kHz level +${d.toFixed(1)} dB`;
      },
      lowpass: async (x) => {
        const d = win(x, 1.05, 1.45) - toneDb;
        assert(d < -20, `lowpass 150 Hz cuts the 440 Hz tone by more than 20 dB (${d.toFixed(1)})`);
        return `440 Hz level ${d.toFixed(1)} dB`;
      },
      highpass: async (x) => {
        const d = win(x, 1.05, 1.45) - toneDb;
        assert(d < -20, `highpass 2000 Hz cuts the 440 Hz tone by more than 20 dB (${d.toFixed(1)})`);
        return `440 Hz level ${d.toFixed(1)} dB`;
      },
      bitcrush: async (_, p) => {
        const d = (await bandDb(p, 3000, 20000, 1.05, 1.45)) - (await bandDb(dry, 3000, 20000, 1.05, 1.45));
        assert(d > 20, `bitcrush adds distortion above 3 kHz (${d.toFixed(1)} dB)`);
        return `energy above 3 kHz +${d.toFixed(1)} dB`;
      },
    };
    const effects: Record<string, unknown> = {
      echo: { type: "echo", delay: 0.25, decay: 0.4 },
      reverb: { type: "reverb", room: "hall", mix: 0.4 },
      pitch: { type: "pitch", semitones: -3 },
      speed: { type: "speed", factor: 1.5 },
      eq: { type: "eq", mid: 10 },
      lowpass: { type: "lowpass", hz: 150 },
      highpass: { type: "highpass", hz: 2000 },
      bitcrush: { type: "bitcrush", bits: 4 },
    };
    for (const [name, effect] of Object.entries(effects)) {
      const started = performance.now();
      const p = await stem([effect], name === "eq" ? "tone1k" : "tone");
      const x = await decodeMono(p, RATE);
      assert(Math.abs(x.length - x0.length) <= 1, `${name}: stem length unchanged (${x.length} vs ${x0.length} samples)`);
      console.log(`    ${name}: ${await checks[name]!(x, p)}`);
      speeds.push({ option: `effect ${name} (vid audio, 4 s project)`, seconds: Number(((performance.now() - started) / 1000).toFixed(1)), realtime: Number((4 / ((performance.now() - started) / 1000)).toFixed(1)) });
    }

    const subject = { type: "subject", id: "me", src: "media/take1.mov", key: { color: "#1fb34a" } };
    const voiceStem = async (effects?: unknown[]) => {
      await writeProject(project, [...layers, { ...subject, ...(effects ? { effects } : {}) }], []);
      const j = await vid(["audio", project]);
      const out = join(work, `voice-${effects ? "fx" : "dry"}.wav`);
      sh(["cp", j.stems.voice, out]);
      return out;
    };
    const v0 = await voiceStem();
    const v1 = await voiceStem([{ type: "reverb", room: "small", mix: 0.3 }, { type: "eq", high: 4 }, { type: "echo", delay: 0.12, decay: 0.3 }]);
    const lag = await lagMs(v0, v1);
    assert(Math.abs(lag) <= 1, `subject effects keep the voice in sync (lag ${lag.toFixed(3)} ms)`);
    const env0 = envelopeDb(await decodeMono(v0), MEASURE_RATE);
    const { ends } = findWordEnds(env0);
    const [t0, t1] = [echoTail(env0, ends)!, echoTail(envelopeDb(await decodeMono(v1), MEASURE_RATE), ends)!];
    assert(t1.lateTailDb > t0.lateTailDb + 6, `subject reverb/echo audibly lengthens the tail (${t0.lateTailDb.toFixed(1)} -> ${t1.lateTailDb.toFixed(1)} dB)`);
    const [a0, a1] = [await decodeMono(v0, RATE), await decodeMono(v1, RATE)];
    assert(a0.length === a1.length, "voice stem length unchanged");
    console.log(`    subject reverb+eq+echo: lag ${lag.toFixed(3)} ms, late tail ${t0.lateTailDb.toFixed(1)} -> ${t1.lateTailDb.toFixed(1)} dB`);

    await writeProject(project, [...layers, { ...subject, effects: [{ type: "speed", factor: 1.2 }] }], []);
    const badSpeed = await vid(["validate", project], false);
    assert(/speed/.test(badSpeed.error + badSpeed.hint), "speed on the subject is rejected");
    await writeProject(project, [...layers, { ...subject, effects: [{ type: "pitch", semitones: 2 }] }], []);
    const badPitch = await vid(["validate", project], false);
    assert(/pitch/.test(badPitch.error + badPitch.hint), "pitch on the subject is rejected");

    await writeProject(
      project,
      [...layers, { ...subject, effects: [{ type: "reverb", room: "small", mix: 0.2 }] }],
      [
        { id: "sfx", src: "assets/tone.wav", start: 2, effects: [{ type: "echo" }, { type: "speed", factor: 0.8 }, { type: "bitcrush" }] },
        { id: "bed", src: "assets/tone.wav", start: 0, loop: true, volume: 0.2, duck: true, fadeOut: 1, effects: [{ type: "reverb", room: "hall", mix: 0.3 }, { type: "lowpass", hz: 2000 }, { type: "pitch", semitones: 3 }] },
      ],
    );
    const v = await vid(["validate", project]);
    const preview = await vid(["preview", project]);
    assert(existsSync(preview.output), "preview rendered");
    const info = await probe(preview.output);
    const src = (await probe(take)).duration;
    assert(info.audio, "preview has audio");
    assert(Math.abs(info.duration - src) <= 1 / 30 + 0.03, `preview duration unchanged (${info.duration} vs ${src})`);
    const mix = await vid(["audio", project]);
    console.log(`    preview with effects: ${info.duration.toFixed(2)} s (source ${src.toFixed(2)} s), validate duration ${v.duration ?? "?"}; mix: ${JSON.stringify(mix.music)}`);
  });
} catch (e) {
  console.log(`FAILED setup: ${(e as Error).message}`);
  failures.push("setup");
} finally {
  for (const p of PROJECTS) rmSync(join(PROJECTS_DIR, p), { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
}

console.log("\nspeed on this machine (x realtime = audio seconds per wall-clock second, including startup):");
for (const s of speeds) console.log(`  ${s.option.padEnd(62)} ${String(s.seconds).padStart(6)} s  ${String(s.realtime).padStart(6)}x`);
console.log(failures.length ? `\n${failures.length} section(s) failed: ${failures.join(", ")}` : "\nall audio tests passed");
process.exit(failures.length ? 1 : 0);
