import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { captionTokens, chunkTokens, renderCaptions } from "../src/lib/captions";
import { findRetakes, parseSilences, proposeClips, speechFromWords } from "../src/lib/cuts";
import { Layer, type CaptionsLayer } from "../src/lib/schema";
import { transcriptPath, type Transcript, type Word } from "../src/lib/transcript";
import { PROJECTS_DIR, ROOT } from "../src/lib/utils";

const PROJECT = "test-captions";
const keep = process.argv.includes("--keep");
const work = mkdtempSync(join(tmpdir(), "vid-captions-"));
const projectPath = join(PROJECTS_DIR, PROJECT);
rmSync(projectPath, { recursive: true, force: true });

function sh(cmd: string[]) {
  const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")}\n${r.stderr.toString()}`);
  return r.stdout;
}

function vid(...args: string[]) {
  const started = performance.now();
  const r = Bun.spawnSync(["bun", join(ROOT, "src/cli.ts"), ...args], { stdout: "pipe", stderr: "pipe" });
  const out = r.stdout.toString();
  let json: any;
  try {
    json = JSON.parse(out);
  } catch {
    throw new Error(`vid ${args.join(" ")} did not print JSON:\n${out}\n${r.stderr.toString()}`);
  }
  if (!json.ok) throw new Error(`vid ${args.join(" ")} failed: ${json.error}\nhint: ${json.hint}`);
  console.log(`ok  vid ${args.join(" ")}  (${((performance.now() - started) / 1000).toFixed(1)}s)`);
  return json;
}

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(`assertion failed: ${msg}`);
  console.log(`  pass  ${msg}`);
}
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

type Counts = { white: number; yellow: number; black: number };
async function bandCounts(image: string, centreY: number, halfH: number): Promise<Counts> {
  const img = await loadImage(await Bun.file(image).bytes());
  const c = createCanvas(img.width, img.height);
  const g = c.getContext("2d");
  g.drawImage(img, 0, 0);
  const y0 = Math.max(0, Math.round((centreY - halfH) * img.height));
  const h = Math.min(img.height - y0, Math.round(2 * halfH * img.height));
  const d = g.getImageData(0, y0, img.width, h).data;
  const counts = { white: 0, yellow: 0, black: 0 };
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i]!, gg = d[i + 1]!, b = d[i + 2]!;
    if (r > 225 && gg > 225 && b > 225) counts.white++;
    else if (r > 200 && gg > 170 && b < 90) counts.yellow++;
    else if (r < 40 && gg < 40 && b < 40) counts.black++;
  }
  return counts;
}

const STYLES = [
  { id: "cap-pop", style: "pop", y: 0.2 },
  { id: "cap-karaoke", style: "karaoke", y: 0.4 },
  { id: "cap-clean", style: "clean", y: 0.6 },
  { id: "cap-boxed", style: "boxed", y: 0.8 },
] as const;
const BAND = 0.09;

const WORDS: Word[] = [
  { text: "Hello", start: 0.6, end: 1.0 },
  { text: "there", start: 1.1, end: 1.5 },
  { text: "friends.", start: 1.6, end: 2.2 },
  { text: "This", start: 3.4, end: 3.8 },
  { text: "is", start: 3.9, end: 4.2 },
  { text: "a", start: 4.3, end: 4.5 },
  { text: "test", start: 4.6, end: 5.2 },
  { text: "this", start: 6.0, end: 6.4 },
  { text: "is", start: 6.5, end: 6.8 },
  { text: "a", start: 6.9, end: 7.1 },
  { text: "test", start: 7.2, end: 7.6 },
  { text: "of", start: 7.7, end: 8.0 },
  { text: "captions.", start: 8.1, end: 8.8 },
];
const UNTRANSCRIBED = { start: 2.6, end: 3.0 };
const DURATION = 9.6;
const SILENCES = [
  { start: 0, end: 0.6 },
  { start: 2.2, end: 2.6 },
  { start: 3.0, end: 3.4 },
  { start: 5.2, end: 6.0 },
  { start: 8.8, end: 9.6 },
];
const PAD = 0.08;
const EXPECTED_SAVED = SILENCES.reduce((s, x) => s + (x.end - x.start) - (x.start === 0 || x.end === DURATION ? PAD : 2 * PAD), 0);

function toTimelineTime(t: number, clips: { in: number; out: number }[]) {
  let offset = 0;
  for (const c of clips) {
    if (t >= c.in && t < c.out) return offset + t - c.in;
    offset += c.out - c.in;
  }
  throw new Error(`source time ${t} is not inside any clip`);
}

try {
  console.log("unit: cuts");
  const parsed = parseSilences(
    "[silencedetect @ 0x1] silence_start: 0\n[silencedetect @ 0x1] silence_end: 0.61 | silence_duration: 0.61\n[silencedetect @ 0x1] silence_start: 9.1\n",
    9.6,
  );
  assert(parsed.length === 2 && parsed[1]!.end === 9.6, "parseSilences closes a trailing open silence at the duration");
  const unitSpeech = speechFromWords([{ text: "a", start: 1, end: 3 }], [{ start: 0, end: 1 }, { start: 1.5, end: 4 }], 0.35, 4);
  assert(unitSpeech.length === 1 && near(unitSpeech[0]!.end, 1.5, 1e-9), "a word running into silence is trimmed to its voiced part");
  const unitGap = speechFromWords(
    [{ text: "a", start: 0, end: 1 }, { text: "b", start: 3, end: 4 }],
    [{ start: 1, end: 1.6 }, { start: 2.4, end: 3 }],
    0.35,
    4,
  );
  assert(unitGap.length === 3 && near(unitGap[1]!.start, 1.6, 1e-9) && near(unitGap[1]!.end, 2.4, 1e-9), "sound with no word over it is never cut; only the silent parts of a word gap are");
  const within = proposeClips([{ start: 1, end: 2 }, { start: 5, end: 6 }], { pad: 0.1, duration: 10, within: [{ in: 1.5, out: 5.5 }] });
  assert(JSON.stringify(within.clips) === JSON.stringify([{ in: 1.5, out: 2.1 }, { in: 4.9, out: 5.5 }]), "proposals stay inside existing clips");
  const retakes = findRetakes(WORDS);
  assert(retakes.length === 1 && retakes[0]!.words === 4 && retakes[0]!.deleteRange.in === 3.4 && retakes[0]!.deleteRange.out === 6.0, "retake 'this is a test' found once, delete range 3.4-6.0");
  assert(findRetakes(WORDS, { window: 2 }).length === 0, "retakes further apart than the window are ignored");

  console.log("unit: captions");
  const capLayer = (extra: Record<string, unknown>) => Layer.parse({ type: "captions", id: "c", ...extra }) as CaptionsLayer;
  const toks = captionTokens(
    capLayer({ replace: { gonna: "going to", um: "" } }),
    [
      { text: " Um,", start: 0, end: 0.2 },
      { text: "I'm", start: 0.3, end: 0.5 },
      { text: "GONNA,", start: 0.5, end: 0.8 },
      { text: "win!", start: 0.9, end: 1.2 },
      { text: "Next", start: 1.3, end: 1.5 },
    ],
    { start: 0, end: 10 },
  );
  assert(toks.map((t) => t.text).join("|") === "I'M|GOING TO,|WIN!|NEXT", `replace keeps punctuation, drops empty words, uppercases: ${toks.map((t) => t.text).join("|")}`);
  const chunks = chunkTokens(toks, 3, 0.6).map((c) => c.map((t) => t.text).join(" "));
  assert(chunks.join("/") === "I'M GOING TO, WIN!/NEXT", `chunks break after sentence punctuation: ${chunks.join("/")}`);
  const cleanToks = captionTokens(capLayer({ style: "clean" }), [{ text: "Hello", start: 0, end: 1 }], { start: 0, end: 10 });
  assert(cleanToks[0]!.text === "Hello", "clean style keeps sentence case");

  console.log("speed: 160 words over 60 s at 1080x1920");
  const many: Word[] = [];
  const vocab = ["so", "today", "we", "are", "going", "to", "talk", "about", "green", "screen", "editing", "with", "agents."];
  for (let i = 0; i < 160; i++) {
    const t = i * 0.37 + Math.floor(i / 12) * 0.4;
    many.push({ text: `${vocab[i % vocab.length]!.replace(".", "")}${i}${i % 13 === 12 ? "." : ""}`, start: t, end: t + 0.3 });
  }
  const speedDir = (style: string) => join(work, "speed", style);
  const timings: Record<string, number> = {};
  const styles = ["pop", "karaoke", "clean", "boxed"];
  for (const style of styles) {
    const t0 = performance.now();
    const res = await renderCaptions(capLayer({ style }), many, { W: 1080, H: 1920, fps: 30, start: 0, end: 60, cacheDir: speedDir(style) });
    timings[style] = Number(((performance.now() - t0) / 1000).toFixed(2));
    assert(res, `${style} renders`);
    const dir = join(speedDir(style), "captions");
    const pngs = readdirSync(dir).filter((f) => f.endsWith(".png"));
    const sizes = new Set<string>();
    for (const f of pngs) {
      const img = await loadImage(await Bun.file(join(dir, f)).bytes());
      sizes.add(`${img.width}x${img.height}`);
    }
    assert(sizes.size === 1, `${style}: all ${pngs.length} PNGs (gap PNG included) are one size ${[...sizes].join(", ")}`);
  }
  const t1 = performance.now();
  const cachedRun = await renderCaptions(capLayer({ style: "pop" }), many, { W: 1080, H: 1920, fps: 30, start: 0, end: 60, cacheDir: speedDir("pop") });
  timings.popCached = Number(((performance.now() - t1) / 1000).toFixed(2));
  console.log(`  caption render seconds: ${JSON.stringify(timings)}`);
  assert(timings.pop! < 6, `pop captions for 160 words render in under 6 s (${timings.pop}s)`);
  const durations = async (args: string[]) =>
    [...(await Bun.file(args[args.length - 1]!).text()).matchAll(/^duration (\S+)$/gm)].map((m) => Number(m[1]));
  const total = (await durations(cachedRun!.args)).reduce((a, b) => a + b, 0);
  assert(near(total, 60, 1e-3), `ffconcat durations sum to the layer length (${total.toFixed(4)})`);

  const offset = await renderCaptions(
    capLayer({ style: "pop" }),
    [{ text: "one", start: 1.3, end: 1.7 }, { text: "two", start: 2.0, end: 2.4 }],
    { W: 540, H: 960, fps: 30, start: 1, end: 5, cacheDir: join(work, "offset") },
  );
  const od = await durations(offset!.args);
  assert(
    near(od[0]!, 0.3, 1e-6) && near(od[1]!, 0.7, 1e-6) && near(od[2]!, 0.6, 1e-6) && near(od.reduce((a, b) => a + b, 0), 4, 1e-6),
    `layer starting at 1 s: blank 0.3 s, "one" 0.7 s, "two" until 0.2 s after it ends, total 4 s (${od.map((d) => d.toFixed(3)).join(", ")})`,
  );

  console.log("footage");
  const footage = join(work, "greenscreen.mov");
  const bursts = [...WORDS, UNTRANSCRIBED].map((w) => `between(t,${w.start},${w.end})`).join("+");
  sh([
    "ffmpeg", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `color=c=0x1fb34a:s=1080x1920:r=30:d=${DURATION}`,
    "-f", "lavfi", "-i", `color=c=0x2b3d8f:s=520x900:r=30:d=${DURATION}`,
    "-f", "lavfi", "-i", `color=c=0xc68642:s=280x340:r=30:d=${DURATION}`,
    "-f", "lavfi", "-i", `aevalsrc='if(gt(${bursts},0),0.5*sin(2*PI*440*t),0)':s=48000:d=${DURATION}`,
    "-filter_complex",
    "[0:v]noise=alls=10:allf=t[g];[g][1:v]overlay=x=280:y=1020[a];[a][2:v]overlay=x=400:y=660,format=yuv420p[v]",
    "-map", "[v]", "-map", "3:a", "-c:v", "libx264", "-crf", "18", "-c:a", "pcm_s16le", footage,
  ]);

  const created = vid("new", PROJECT, "--format", "vertical", "--subject", footage);
  const projectFile = join(projectPath, "project.json");
  const project = await Bun.file(projectFile).json();
  const subject = project.layers.find((l: any) => l.type === "subject");
  project.layers = [
    { type: "color", id: "bg", color: "#3050a0" },
    subject,
    ...STYLES.map((s) => ({ type: "captions", id: s.id, style: s.style, y: s.y })),
  ];
  await Bun.write(projectFile, JSON.stringify(project, null, 2) + "\n");
  assert(created.ingested.output.fps === 30, "footage ingested");

  console.log("cuts without a transcript");
  const silenceOnly = vid("cuts", PROJECT);
  assert(silenceOnly.method === "silence", "method is silence when there is no transcript");
  assert(silenceOnly.pausesCut === SILENCES.length, `pausesCut ${silenceOnly.pausesCut} = ${SILENCES.length}`);
  assert(near(silenceOnly.secondsSaved, EXPECTED_SAVED, 0.1), `secondsSaved ${silenceOnly.secondsSaved} ≈ ${EXPECTED_SAVED.toFixed(2)}`);

  const transcript: Transcript = {
    provider: "fixture",
    duration: DURATION,
    text: WORDS.map((w) => w.text).join(" "),
    words: WORDS,
    createdAt: new Date().toISOString(),
    seconds: 0,
  };
  await Bun.write(transcriptPath(projectPath, subject.src), JSON.stringify(transcript, null, 2));

  console.log("captions before cuts");
  const times = { word: 1.3, gap1: 2.8, gap2: 5.6, lead: 0.25, retake: 7.4 };
  const snap = vid("snapshot", PROJECT, "--at", Object.values(times).sort((a, b) => a - b).join(","));
  const frameAt = (t: number) => snap.frames.find((f: any) => f.t === t).image as string;
  const keepFrame = (t: number, name: string) => {
    const dest = join(work, name);
    sh(["cp", frameAt(t), dest]);
    return dest;
  };
  const wordFrame = keepFrame(times.word, "word.png");
  const retakeFrame = keepFrame(times.retake, "retake.png");
  const gapFrames = [keepFrame(times.gap1, "gap1.png"), keepFrame(times.gap2, "gap2.png"), keepFrame(times.lead, "lead.png")];

  const before: Record<string, Counts> = {};
  for (const s of STYLES) {
    const c = await bandCounts(wordFrame, s.y, BAND);
    before[s.id] = c;
    console.log(`  ${s.style} at ${times.word}s: ${JSON.stringify(c)}`);
    assert(c.white > 150, `${s.style}: caption text visible while a word is spoken`);
    if (s.style === "pop" || s.style === "karaoke") assert(c.yellow > 100, `${s.style}: spoken word drawn in the highlight colour`);
    else assert(c.yellow < 10, `${s.style}: no highlight colour`);
    if (s.style === "boxed") assert(c.black > 2000, "boxed: background box drawn");
    for (const [i, gf] of gapFrames.entries()) {
      const g = await bandCounts(gf, s.y, BAND);
      assert(g.white < 20 && g.yellow < 10 && g.black < 200, `${s.style}: strip empty during silence #${i + 1} ${JSON.stringify(g)}`);
    }
  }
  const retakeBefore = await bandCounts(retakeFrame, STYLES[0].y, BAND);
  assert(retakeBefore.yellow > 100, "pop: highlighted word during the retake phrase");

  console.log("preview");
  const preview = vid("preview", PROJECT);
  assert(near(preview.duration, DURATION, 0.1), `preview duration ${preview.duration}`);

  console.log("cuts with a transcript");
  const rawBefore = await Bun.file(projectFile).text();
  const dry = vid("cuts", PROJECT);
  assert((await Bun.file(projectFile).text()) === rawBefore, "without --apply project.json is unchanged");
  assert(dry.method === "transcript+silence", "method is transcript+silence");
  assert(dry.pausesCut === SILENCES.length, `pausesCut ${dry.pausesCut} = ${SILENCES.length}`);
  assert(near(dry.secondsSaved, EXPECTED_SAVED, 0.1), `secondsSaved ${dry.secondsSaved} ≈ ${EXPECTED_SAVED.toFixed(2)}`);
  assert(near(dry.durationBefore, DURATION, 0.1) && near(dry.durationAfter, DURATION - EXPECTED_SAVED, 0.1), `duration ${dry.durationBefore} -> ${dry.durationAfter}`);
  assert(
    dry.proposedClips.some((c: { in: number; out: number }) => c.in <= UNTRANSCRIBED.start && c.out >= UNTRANSCRIBED.end),
    `untranscribed burst ${UNTRANSCRIBED.start}-${UNTRANSCRIBED.end} kept: ${JSON.stringify(dry.proposedClips)}`,
  );
  assert(
    dry.untranscribedSound.length === 1 && near(dry.untranscribedSound[0].in, UNTRANSCRIBED.start, 0.05) && near(dry.untranscribedSound[0].out, UNTRANSCRIBED.end, 0.05),
    `untranscribed burst reported: ${JSON.stringify(dry.untranscribedSound)}`,
  );
  assert(dry.possibleRetakes.length === 1 && /this is a test/i.test(dry.possibleRetakes[0].text), `retake reported: ${JSON.stringify(dry.possibleRetakes[0])}`);

  const applied = vid("cuts", PROJECT, "--apply");
  const rawAfter = await Bun.file(projectFile).text();
  const after = JSON.parse(rawAfter);
  assert(rawAfter.endsWith("}\n") && rawAfter.includes('\n  "layers": ['), "project.json keeps 2-space indent and trailing newline");
  assert(JSON.stringify(after.layers[1].clips) === JSON.stringify(applied.proposedClips), "clips written to the subject layer");
  assert(after.layers[2].maxWords === undefined, "no schema defaults injected into other layers");
  const again = vid("cuts", PROJECT);
  assert(again.pausesCut === 0 && near(again.secondsSaved, 0, 0.01) && JSON.stringify(again.proposedClips) === JSON.stringify(applied.proposedClips), "re-running cuts on cut clips changes nothing");
  const info = vid("validate", PROJECT);
  assert(near(info.duration, applied.durationAfter, 0.02) && near(info.duration, DURATION - EXPECTED_SAVED, 0.1), `validate reports the shorter duration ${info.duration}`);

  console.log("captions after cuts");
  const clips = applied.proposedClips as { in: number; out: number }[];
  const newWord = Number(toTimelineTime(times.word, clips).toFixed(3));
  const newA = Number(toTimelineTime(7.0, clips).toFixed(3));
  const newRetake = Number(toTimelineTime(times.retake, clips).toFixed(3));
  const snap2 = vid("snapshot", PROJECT, "--at", `${newWord},${newA},${newRetake}`);
  const wordAfter = await bandCounts(snap2.frames[0].image, STYLES[0].y, BAND);
  const aAfter = await bandCounts(snap2.frames[1].image, STYLES[0].y, BAND);
  const retakeAfter = await bandCounts(snap2.frames[2].image, STYLES[0].y, BAND);
  const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(15, 0.08 * Math.max(a, b));
  assert(close(wordAfter.white, before["cap-pop"]!.white) && close(wordAfter.yellow, before["cap-pop"]!.yellow), `"there" still highlighted at its new time ${newWord}s ${JSON.stringify(wordAfter)}`);
  assert(aAfter.yellow > 20 && retakeAfter.yellow > 2 * aAfter.yellow, `highlight moves from "a" (${newA}s, ${aAfter.yellow}px) to "test" (${newRetake}s, ${retakeAfter.yellow}px) at the cut timeline times`);
  const preview2 = vid("preview", PROJECT);
  assert(near(preview2.duration, info.duration, 0.1), "preview after cuts renders");

  if (keep) {
    const look = vid("snapshot", PROJECT, "--at", `${newWord}`, "--final");
    console.log(`  look at: ${look.frames[0].image}`);
  }
  console.log("\nCAPTIONS + CUTS PASSED");
  console.log(JSON.stringify({ captionRenderSeconds: timings, preview: preview.renderSeconds, cuts: { pausesCut: dry.pausesCut, secondsSaved: dry.secondsSaved } }, null, 2));
} finally {
  rmSync(work, { recursive: true, force: true });
  if (!keep) rmSync(projectPath, { recursive: true, force: true });
}
