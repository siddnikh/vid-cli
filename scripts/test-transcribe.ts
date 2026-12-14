import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tokensToWords } from "../src/lib/transcribe/local";
import type { Transcript } from "../src/lib/transcript";
import { PROJECTS_DIR, ROOT } from "../src/lib/utils";

const PROJECT = "test-transcribe";
const SENTENCE = "Welcome to the video editor. Today we will turn this recording into words with accurate timestamps.";
const SPACED = ["The", "quick", "brown", "fox", "jumps", "over", "the", "lazy", "dog.", "Then", "it", "ran", "home."];
const KEY_VARS = ["GROQ_API_KEY", "OPENAI_API_KEY", "DEEPGRAM_API_KEY", "ASSEMBLYAI_API_KEY", "ELEVENLABS_API_KEY"];

const work = mkdtempSync(join(tmpdir(), "vid-test-transcribe-"));
const configDir = join(work, "config");
mkdirSync(configDir);
const projectPath = join(PROJECTS_DIR, PROJECT);
const media = join(projectPath, "media");
const results: string[] = [];
let failures = 0;

const baseEnv: Record<string, string | undefined> = { ...process.env, VID_CONFIG_DIR: configDir };
for (const k of Object.keys(baseEnv)) if (KEY_VARS.includes(k) || /^VID_.*_BASE_URL$/.test(k)) delete baseEnv[k];

function sh(cmd: string[]) {
  const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")}\n${r.stderr.toString()}`);
  return { stdout: r.stdout.toString(), stderr: r.stderr.toString() };
}

async function vid(args: string[], env: Record<string, string> = {}, expectOk = true) {
  const started = performance.now();
  const proc = Bun.spawn(["bun", join(ROOT, "src/cli.ts"), ...args], { env: { ...baseEnv, ...env }, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  let json: any;
  try {
    json = JSON.parse(out);
  } catch {
    throw new Error(`vid ${args.join(" ")} did not print JSON:\n${out}\n${err}`);
  }
  if (expectOk && !json.ok) throw new Error(`vid ${args.join(" ")} failed: ${json.error}\nhint: ${json.hint}`);
  if (!expectOk && json.ok) throw new Error(`vid ${args.join(" ")} should have failed`);
  console.log(`${expectOk ? "ok " : "err"} vid ${args.join(" ")}  (${((performance.now() - started) / 1000).toFixed(1)}s)`);
  return json;
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`assertion failed: ${msg}`);
}

async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    results.push(`PASS ${name}`);
  } catch (e) {
    failures++;
    results.push(`FAIL ${name}: ${(e as Error).message}`);
  }
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const tokens = (s: string) => s.split(/\s+/).map(norm).filter(Boolean);

function lcs(a: string[], b: string[]) {
  const dp = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) dp[i]![j] = a[i - 1] === b[j - 1] ? dp[i - 1]![j - 1]! + 1 : Math.max(dp[i - 1]![j]!, dp[i]![j - 1]!);
  return dp[a.length]![b.length]!;
}

const readTranscript = async (file: string) => (await Bun.file(file).json()) as Transcript;

function checkShape(t: Transcript, duration: number) {
  assert(t.words.length > 0, "transcript has words");
  let prev = -1;
  for (const w of t.words) {
    assert(w.text === w.text.trim() && w.text.length > 0, `word "${w.text}" is trimmed and non-empty`);
    assert(w.start <= w.end, `"${w.text}" start ${w.start} <= end ${w.end}`);
    assert(w.start >= prev, `"${w.text}" start ${w.start} is monotonic (prev ${prev})`);
    assert(w.start >= 0 && w.end <= duration + 0.01, `"${w.text}" ${w.start}-${w.end} within 0-${duration}`);
    prev = w.start;
  }
}

function speechSpans(wav: string) {
  const { stderr } = sh(["ffmpeg", "-hide_banner", "-nostats", "-i", wav, "-af", "silencedetect=n=-40dB:d=0.15", "-f", "null", "-"]);
  const marks = [...stderr.matchAll(/silence_(start|end): ([\d.]+)/g)].map((m) => ({ kind: m[1], t: Number(m[2]) }));
  const spans: { start: number; end: number }[] = [];
  let speechStart: number | undefined = 0;
  for (const m of marks) {
    if (m.kind === "start" && speechStart !== undefined) {
      if (m.t - speechStart > 0.02) spans.push({ start: speechStart, end: m.t });
      speechStart = undefined;
    } else if (m.kind === "end") speechStart = m.t;
  }
  return spans;
}

type Form = Awaited<ReturnType<Request["formData"]>>;
type Seen = { path: string; headers: Headers; form?: Form; query?: URLSearchParams; body?: ArrayBuffer; json?: any };
const seen: Record<string, Seen[]> = {};
const mockErrors: string[] = [];
const FAKE = { groq: "gsk_fake_groq", openai: "sk-fake-openai", deepgram: "dg_fake", assemblyai: "aai_fake", elevenlabs: "el_fake" };

function expect(cond: unknown, msg: string) {
  if (!cond) mockErrors.push(msg);
  return !!cond;
}

function checkWhisperForm(label: string, form: Form, model: string) {
  const file = form.get("file");
  expect(file instanceof File && file.size > 0 && file.name.endsWith(".mp3"), `${label}: file is a non-empty mp3`);
  expect(form.get("model") === model, `${label}: model=${form.get("model")}`);
  expect(form.get("response_format") === "verbose_json", `${label}: response_format=verbose_json`);
  expect(form.getAll("timestamp_granularities[]").includes("word"), `${label}: timestamp_granularities[]=word`);
}

const whisperWords = [
  { word: "Welcome", start: 1.02, end: 1.4 },
  { word: "to", start: 1.4, end: 1.52 },
  { word: "the", start: 1.52, end: 1.64 },
  { word: "video", start: 1.64, end: 1.98 },
  { word: "editor", start: 1.98, end: 2.46 },
];
let assemblyPolls = 0;

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    const record = (s: Partial<Seen>) => (seen[url.pathname.split("/")[1]!] ??= []).push({ path: url.pathname, headers: req.headers, ...s });
    const bad = (msg: string) => new Response(JSON.stringify({ error: { message: msg } }), { status: 400 });

    if (url.pathname === "/groq/openai/v1/audio/transcriptions" && req.method === "POST") {
      const form = await req.formData();
      record({ form });
      if (!expect(req.headers.get("authorization") === `Bearer ${FAKE.groq}`, "groq: bearer auth")) return bad("auth");
      checkWhisperForm("groq", form, "whisper-large-v3-turbo");
      return Response.json({
        task: "transcribe",
        language: "English",
        duration: 7.1,
        text: " Welcome to the video editor.",
        segments: [{ id: 0, seek: 0, start: 1.0, end: 2.5, text: " Welcome to the video editor.", tokens: [50365, 4044], temperature: 0, avg_logprob: -0.12, compression_ratio: 0.9, no_speech_prob: 0.01 }],
        words: whisperWords,
        x_groq: { id: "req_mock" },
      });
    }
    if (url.pathname === "/openai/v1/audio/transcriptions" && req.method === "POST") {
      const form = await req.formData();
      record({ form });
      if (!expect(req.headers.get("authorization") === `Bearer ${FAKE.openai}`, "openai: bearer auth")) return bad("auth");
      checkWhisperForm("openai", form, "whisper-1");
      return Response.json({ task: "transcribe", language: "english", duration: 7.1, text: "Welcome to the video editor.", words: whisperWords, usage: { type: "duration", seconds: 8 } });
    }
    if (url.pathname === "/deepgram/v1/listen" && req.method === "POST") {
      const body = await req.arrayBuffer();
      record({ body, query: url.searchParams });
      if (!expect(req.headers.get("authorization") === `Token ${FAKE.deepgram}`, "deepgram: token auth")) return bad("auth");
      expect(url.searchParams.get("model") === "nova-3", "deepgram: model=nova-3");
      expect(url.searchParams.get("smart_format") === "true" && url.searchParams.get("punctuate") === "true", "deepgram: smart_format and punctuate");
      expect(req.headers.get("content-type") === "audio/mpeg", `deepgram: content-type ${req.headers.get("content-type")}`);
      expect(body.byteLength > 1000, "deepgram: raw audio body");
      return Response.json({
        metadata: { request_id: "mock", created: "2026-12-14T00:00:00.000Z", duration: 7.1, channels: 1, models: ["mock-model"] },
        results: {
          channels: [{
            alternatives: [{
              transcript: "Welcome to the video editor.",
              confidence: 0.99,
              words: [
                { word: "welcome", start: 1.02, end: 1.4, confidence: 0.99, punctuated_word: "Welcome" },
                { word: "to", start: 1.4, end: 1.52, confidence: 0.98, punctuated_word: "to" },
                { word: "the", start: 1.52, end: 1.64, confidence: 0.99, punctuated_word: "the" },
                { word: "video", start: 1.64, end: 1.98, confidence: 0.99, punctuated_word: "video" },
                { word: "editor", start: 1.98, end: 2.46, confidence: 0.97, punctuated_word: "editor." },
              ],
            }],
          }],
        },
      });
    }
    if (url.pathname.startsWith("/assemblyai/")) {
      if (!expect(req.headers.get("authorization") === FAKE.assemblyai, "assemblyai: raw key in authorization")) return bad("auth");
      if (url.pathname === "/assemblyai/v2/upload" && req.method === "POST") {
        const body = await req.arrayBuffer();
        record({ body });
        expect(body.byteLength > 1000, "assemblyai: upload body is the audio");
        return Response.json({ upload_url: "https://cdn.assemblyai.com/upload/mock-123" });
      }
      if (url.pathname === "/assemblyai/v2/transcript" && req.method === "POST") {
        const json = (await req.json()) as { audio_url?: string };
        record({ json });
        expect(json.audio_url === "https://cdn.assemblyai.com/upload/mock-123", "assemblyai: audio_url from upload");
        return Response.json({ id: "tx-mock", status: "queued", audio_url: json.audio_url });
      }
      if (url.pathname === "/assemblyai/v2/transcript/tx-mock" && req.method === "GET") {
        record({});
        if (assemblyPolls++ === 0) return Response.json({ id: "tx-mock", status: "processing" });
        return Response.json({
          id: "tx-mock",
          status: "completed",
          language_code: "en_us",
          audio_duration: 7,
          speech_model_used: "universal-2",
          text: "Welcome to the video editor.",
          words: [
            { text: "Welcome", start: 1020, end: 1400, confidence: 0.99, speaker: null },
            { text: "to", start: 1400, end: 1520, confidence: 0.98, speaker: null },
            { text: "the", start: 1520, end: 1640, confidence: 0.99, speaker: null },
            { text: "video", start: 1640, end: 1980, confidence: 0.99, speaker: null },
            { text: "editor.", start: 1980, end: 2460, confidence: 0.97, speaker: null },
          ],
        });
      }
    }
    if (url.pathname === "/elevenlabs/v1/speech-to-text" && req.method === "POST") {
      const form = await req.formData();
      record({ form });
      if (!expect(req.headers.get("xi-api-key") === FAKE.elevenlabs, "elevenlabs: xi-api-key")) return bad("auth");
      const file = form.get("file");
      expect(file instanceof File && file.size > 0, "elevenlabs: file");
      expect(form.get("model_id") === "scribe_v2", `elevenlabs: model_id=${form.get("model_id")}`);
      expect(form.get("timestamps_granularity") === "word", "elevenlabs: timestamps_granularity=word");
      const w = (text: string, start: number, end: number, type = "word") => ({ text, start, end, type, speaker_id: "speaker_0", logprob: -0.05 });
      return Response.json({
        language_code: "eng",
        language_probability: 0.98,
        text: "Welcome to the video editor.",
        words: [
          w("Welcome", 1.02, 1.4), w(" ", 1.4, 1.4, "spacing"), w("to", 1.4, 1.52), w(" ", 1.52, 1.52, "spacing"),
          w("the", 1.52, 1.64), w(" ", 1.64, 1.64, "spacing"), w("video", 1.64, 1.98), w(" ", 1.98, 1.98, "spacing"),
          w("editor.", 1.98, 2.46), w("(laughs)", 2.5, 3.0, "audio_event"),
        ],
        transcription_id: "mock",
      });
    }
    mockErrors.push(`unexpected request ${req.method} ${url.pathname}`);
    return new Response("not found", { status: 404 });
  },
});
const mockBase = `http://127.0.0.1:${server.port}`;
const BASE_ENV = {
  VID_GROQ_BASE_URL: `${mockBase}/groq/openai/v1`,
  VID_OPENAI_BASE_URL: `${mockBase}/openai/v1`,
  VID_DEEPGRAM_BASE_URL: `${mockBase}/deepgram`,
  VID_ASSEMBLYAI_BASE_URL: `${mockBase}/assemblyai`,
  VID_ELEVENLABS_BASE_URL: `${mockBase}/elevenlabs`,
  VID_ASSEMBLYAI_POLL_MS: "20",
};

try {
  rmSync(projectPath, { recursive: true, force: true });
  mkdirSync(media, { recursive: true });

  sh(["say", "-o", join(work, "speech.aiff"), SENTENCE]);
  sh(["ffmpeg", "-loglevel", "error", "-y", "-i", join(work, "speech.aiff"), "-af", "adelay=1000:all=1,apad=pad_dur=1", "-ar", "48000", "-ac", "1", join(work, "speech.wav")]);
  const speechDur = Number(sh(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", join(work, "speech.wav")]).stdout);
  sh([
    "ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=c=0x1fb34a:s=540x960:r=30:d=${speechDur}`, "-i", join(work, "speech.wav"),
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", join(media, "take1.mp4"),
  ]);

  sh(["say", "-o", join(work, "spaced.aiff"), SPACED.join(" [[slnc 350]] ")]);
  sh(["ffmpeg", "-loglevel", "error", "-y", "-i", join(work, "spaced.aiff"), "-af", "adelay=1200:all=1,apad=pad_dur=1", "-ar", "16000", "-ac", "1", join(media, "spaced-clean.wav")]);
  const spacedDur = Number(sh(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", join(media, "spaced-clean.wav")]).stdout);
  sh([
    "ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=c=0x1fb34a:s=540x960:r=30:d=${spacedDur}`,
    "-f", "lavfi", "-i", `anullsrc=r=48000:cl=mono:d=${spacedDur}`, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", join(media, "spaced.mp4"),
  ]);

  sh([
    "ffmpeg", "-loglevel", "error", "-y", "-i", join(media, "spaced-clean.wav"), "-f", "lavfi", "-i", `anoisesrc=color=pink:amplitude=0.03:sample_rate=16000:d=${spacedDur}`,
    "-filter_complex", "[0:a][1:a]amix=inputs=2:normalize=0:duration=first", "-ac", "1", join(media, "spaced-noisy.wav"),
  ]);
  writeFileSync(join(work, "list.txt"), Array(8).fill(`file '${join(work, "speech.wav")}'`).join("\n"));
  sh(["ffmpeg", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", join(work, "list.txt"), "-c:a", "pcm_s16le", join(media, "long.wav")]);

  await Bun.write(
    join(projectPath, "project.json"),
    JSON.stringify({
      name: PROJECT,
      format: "vertical",
      fps: 30,
      layers: [
        { type: "color", id: "background", color: "#101010" },
        { type: "subject", id: "me", src: "media/take1.mp4" },
        { type: "subject", id: "spaced", src: "media/spaced.mp4", audioSrc: "media/spaced-clean.wav" },
        { type: "subject", id: "long", src: "media/long.wav" },
        { type: "subject", id: "noisy", src: "media/spaced-noisy.wav" },
      ],
      audio: [],
    }, null, 2),
  );

  await test("setup status hides key values", async () => {
    const r = await vid(["setup"], { GROQ_API_KEY: "gsk_secret_must_not_print" });
    assert(r.keys.GROQ_API_KEY === true && r.keys.OPENAI_API_KEY === false, "keys are booleans");
    assert(!JSON.stringify(r).includes("gsk_secret_must_not_print"), "key value not printed");
    assert(r.whisper?.path, "whisper-cli found");
    assert(r.models.some((m: { model: string }) => m.model === "base.en"), "base.en model installed");
  });

  await test("setup whisper is a no-op when installed", async () => {
    const r = await vid(["setup", "whisper"]);
    assert(r.built === false && r.downloaded === false, "nothing rebuilt or downloaded");
  });

  await test("local transcription of a known sentence (base.en)", async () => {
    const r = await vid(["transcribe", PROJECT, "--provider", "local", "--force"]);
    assert(r.cached === false && r.provider === "local" && r.model === "base.en", "provider and model reported");
    const t = await readTranscript(r.file);
    assert(r.file.endsWith("media/take1.transcript.json"), "saved next to the recording");
    checkShape(t, speechDur);
    const expected = tokens(SENTENCE);
    const got = tokens(t.text);
    const score = lcs(expected, got) / expected.length;
    assert(score >= 0.85, `word match ${score.toFixed(2)} >= 0.85 (got "${t.text}")`);
    assert(t.words[0]!.start >= 0.85, `first word starts after the 1 s lead-in silence (got ${t.words[0]!.start})`);
    results.push(`INFO local base.en: ${r.duration}s audio in ${r.seconds}s (${r.speed}), ${r.words} words, match ${(score * 100).toFixed(0)}%`);
  });

  await test("local speed on about a minute of speech (base.en)", async () => {
    const r = await vid(["transcribe", PROJECT, "--layer", "long", "--provider", "local", "--force"]);
    checkShape(await readTranscript(r.file), r.duration);
    results.push(`INFO local base.en: ${r.duration}s audio in ${r.seconds}s (${r.speed}), ${r.words} words`);
  });

  await test("cached transcript is returned without --force", async () => {
    const r = await vid(["transcribe", PROJECT, "--provider", "local"]);
    assert(r.cached === true && r.words > 0, "cached:true");
  });

  const max = (a: number[]) => Math.max(...a);
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  for (const [layer, file, maxStartErr] of [["spaced", "spaced.transcript.json", 0.25], ["noisy", "spaced-noisy.transcript.json", 0.3]] as const) {
    await test(`word timing against ground truth (${layer})`, async () => {
      const r = await vid(["transcribe", PROJECT, "--layer", layer, "--provider", "local", "--force"]);
      assert(r.file.endsWith(`media/${file}`), `transcript saved as ${file} (keyed to the layer src, not audioSrc)`);
      const t = await readTranscript(r.file);
      checkShape(t, spacedDur);
      const truth = speechSpans(join(media, "spaced-clean.wav"));
      assert(truth.length === SPACED.length, `ground truth has ${truth.length} spans, expected ${SPACED.length}`);
      assert(t.words.length === SPACED.length, `got ${t.words.length} words: ${t.text}`);
      const startErr: number[] = [];
      const endErr: number[] = [];
      t.words.forEach((w, i) => {
        const g = truth[i]!;
        assert(norm(w.text) === norm(SPACED[i]!), `word ${i} "${w.text}" = "${SPACED[i]}"`);
        assert(w.start < g.end && w.end > g.start, `"${w.text}" ${w.start}-${w.end} overlaps true ${g.start.toFixed(2)}-${g.end.toFixed(2)}`);
        startErr.push(Math.abs(w.start - g.start));
        endErr.push(Math.abs(w.end - g.end));
      });
      results.push(
        `INFO timing (${layer}): start error mean ${mean(startErr).toFixed(3)}s max ${max(startErr).toFixed(3)}s; end error mean ${mean(endErr).toFixed(3)}s max ${max(endErr).toFixed(3)}s`,
      );
      assert(max(startErr) < maxStartErr, `max start error ${max(startErr).toFixed(3)} < ${maxStartErr}`);
    });
  }

  await test("whisper non-speech labels are dropped", async () => {
    const tok = (text: string, ms: number) => ({ text, offsets: { from: ms, to: ms + 200 }, t_dtw: ms / 10 + 5, p: 0.9 });
    const words = tokensToWords([
      { tokens: [tok("[_BEG_]", 0), tok(" (", 0), tok("up", 100), tok("beat", 200), tok(" music", 300), tok(")", 400), tok(" ♪", 450)] },
      { tokens: [tok(" Hello", 1000), tok(",", 1200), tok(" [", 1300), tok("BLANK_AUDIO", 1300), tok("]", 1300), tok(" world", 1500), tok(".", 1700)] },
    ]);
    assert(JSON.stringify(words.map((w) => w.text.trim())) === '["Hello,","world."]', `got ${JSON.stringify(words.map((w) => w.text))}`);
  });

  const expectedMock = ["Welcome", "to", "the", "video", "editor."];
  for (const [provider, key] of Object.entries(FAKE)) {
    await test(`${provider} provider against mock`, async () => {
      const before = mockErrors.length;
      const envKey = KEY_VARS.find((k) => k.toLowerCase().startsWith(provider))!;
      const r = await vid(["transcribe", PROJECT, "--provider", provider, "--force"], { ...BASE_ENV, [envKey]: key });
      assert(mockErrors.length === before, `mock assertions: ${mockErrors.slice(before).join("; ")}`);
      const t = await readTranscript(r.file);
      checkShape(t, speechDur);
      const texts = t.words.map((w) => w.text);
      assert(JSON.stringify(texts) === JSON.stringify(expectedMock), `words ${JSON.stringify(texts)}`);
      assert(t.words[0]!.start === 1.02 && t.words.at(-1)!.end === 2.46, "times in seconds");
      assert(t.provider === provider, "provider recorded");
    });
  }

  await test("local stays the default even when GROQ_API_KEY is set", async () => {
    const r = await vid(["transcribe", PROJECT, "--force"], { ...BASE_ENV, GROQ_API_KEY: FAKE.groq });
    assert(r.provider === "local", `provider ${r.provider}`);
  });

  await test("missing key and unknown provider fail with hints", async () => {
    const a = await vid(["transcribe", PROJECT, "--provider", "openai", "--force"], {}, false);
    assert(String(a.error).includes("OPENAI_API_KEY") && a.hint, "names the key and gives a hint");
    const b = await vid(["transcribe", PROJECT, "--provider", "nope", "--force"], {}, false);
    assert(String(b.hint).includes("local"), "lists available providers");
    const c = await vid(["transcribe", PROJECT, "--provider", "local", "--language", "de", "--force"], {}, false);
    assert(String(c.error).includes("English"), "english-only model rejects other languages");
  });

  await test("custom command providers (file and stdout output)", async () => {
    const tool = join(work, "mytool.ts");
    writeFileSync(
      tool,
      `const [audio, , out] = process.argv.slice(2);
if (!audio || !(await Bun.file(audio).exists()) || !audio.endsWith(".wav")) process.exit(3);
const data = { language: "en", words: [{ text: " Hello", start: 0.5, end: 0.9 }, { word: "world", start: 0.9, end: 1.3 }, { text: "!", start: 1.3, end: 1.35 }, { text: "  ", start: 1.4, end: 1.5 }] };
if (out) await Bun.write(out, JSON.stringify(data)); else console.log(JSON.stringify(data));
`,
    );
    writeFileSync(
      join(configDir, "config.json"),
      JSON.stringify({
        transcribe: {
          default: "mytool",
          providers: { mytool: { command: ["bun", tool, "{audio}", "--out", "{out}"] }, stdouttool: { command: ["bun", tool, "{audio}"] } },
        },
      }),
    );
    for (const p of ["mytool", "stdouttool"]) {
      const r = await vid(["transcribe", PROJECT, "--provider", p, "--force"]);
      const t = await readTranscript(r.file);
      assert(JSON.stringify(t.words.map((w) => w.text)) === '["Hello","world!"]', `${p} words ${JSON.stringify(t.words)}`);
    }
    const d = await vid(["transcribe", PROJECT, "--force"]);
    assert(d.provider === "mytool", "transcribe.default from config is used");
    const s = await vid(["setup"]);
    assert(s.transcribe.custom.includes("mytool"), "setup lists custom providers");
    rmSync(join(configDir, "config.json"));
  });
} catch (e) {
  failures++;
  results.push(`FAIL setup: ${(e as Error).message}`);
} finally {
  server.stop(true);
  rmSync(projectPath, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
}

console.log(`\n${results.join("\n")}`);
console.log(failures ? `\n${failures} failed` : "\nall transcribe tests passed");
process.exit(failures ? 1 : 0);
