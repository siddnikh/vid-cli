// End-to-end test for vid music: add (file, link), list, replace, remove, auto volume, loop, drop detection.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { decodeMono } from "../src/lib/audio-measure";
import { probe } from "../src/lib/ffmpeg";
import { PROJECTS_DIR, ROOT, VID_HOME } from "../src/lib/utils";

if (!process.env.VID_HOME || VID_HOME.startsWith(join(homedir(), "Movies"))) {
  console.log('set VID_HOME to a temporary folder: VID_HOME="${TMPDIR:-/tmp}/vid-test-home" bun scripts/test-music.ts');
  process.exit(1);
}

const RATE = 48000;
const DROP_AT = 63.437;
const PROJECT = "test-music";
const work = mkdtempSync(join(tmpdir(), "vid-music-"));
const emptyConfig = join(work, "config");
mkdirSync(emptyConfig);
const failures: string[] = [];
const numbers: Record<string, unknown> = {};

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
    env: { ...process.env, VID_CONFIG_DIR: emptyConfig },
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
  console.log(`${expectOk ? "ok " : "ok (expected error)"}  vid ${args.join(" ")}  (${((performance.now() - started) / 1000).toFixed(1)}s)`);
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

const musicWarnings = (warnings: string[] = []) => warnings.filter((w) => /music|duck/i.test(w));
const readProject = () => JSON.parse(readFileSync(join(PROJECTS_DIR, PROJECT, "project.json"), "utf8"));
const sha = (path: string) => new Bun.CryptoHasher("sha256").update(readFileSync(path)).digest("hex");

// A 3-minute "song": a soft chord intro (peaks -22 dBFS), a 3 dB decoy lift at 30 s, then a loud drop (pink noise, bass, a pulse) at 63.437 s.
function synthSong(out: string) {
  // ffmpeg's sine source peaks at 1/8 (-18 dBFS); db is the peak level wanted.
  const tone = (f: string, d: number, db: number) => `sine=f=${f}:r=${RATE}:d=${d},volume=${db + 18}dB`;
  const a = 30;
  const b = DROP_AT - a;
  const c = 180 - DROP_AT;
  const graph = [
    `${tone("220", a, -22)}[a1]`, `${tone("330", a, -24)}[a2]`, `[a1][a2]amix=inputs=2:normalize=0[A]`,
    `${tone("220", b, -19)}[b1]`, `${tone("277", b, -21)}[b2]`, `[b1][b2]amix=inputs=2:normalize=0[B]`,
    `anoisesrc=color=pink:r=${RATE}:a=0.5:d=${c}[c1]`,
    `${tone("55", c, -6)}[c2]`,
    `sine=f=110:r=${RATE}:d=${c},volume='0.3*lt(mod(t,0.5),0.08)':eval=frame[c3]`,
    `[c1][c2][c3]amix=inputs=3:normalize=0,alimiter=limit=0.95:level=false[C]`,
    `[A][B][C]concat=n=3:v=0:a=1,aformat=channel_layouts=stereo[out]`,
  ].join(";");
  sh(["ffmpeg", "-loglevel", "error", "-y", "-filter_complex", graph, "-map", "[out]", "-ar", String(RATE), "-c:a", "pcm_s16le", out]);
}

function synthShortSong(out: string) {
  sh([
    "ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=f=392:r=${RATE}:d=5`, "-f", "lavfi", "-i", `sine=f=523:r=${RATE}:d=5`,
    "-filter_complex", "[0][1]amix=inputs=2:normalize=0,volume=6dB,aformat=channel_layouts=stereo", "-c:a", "libmp3lame", "-b:a", "192k", out,
  ]);
}

async function makeProject() {
  const dir = join(PROJECTS_DIR, PROJECT);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "media"), { recursive: true });
  mkdirSync(join(dir, "assets"), { recursive: true });
  const speech = join(work, "speech.aiff");
  sh([
    "say", "-o", speech,
    "Here is the plan for today. [[slnc 400]] Three things make a short video work. [[slnc 500]] A strong first line, [[slnc 300]] a reason to keep watching, [[slnc 300]] and music that sits under the voice instead of fighting it. [[slnc 500]] Let me show you how that sounds. [[slnc 400]] That is the whole trick.",
  ]);
  const voice = join(work, "speech.wav");
  sh(["ffmpeg", "-loglevel", "error", "-y", "-i", speech, "-af", "loudnorm=I=-14:TP=-1.5:LRA=11", "-ar", String(RATE), "-ac", "1", voice]);
  const d = (await probe(voice)).duration;
  const take = join(dir, "media", "take1.mov");
  sh([
    "ffmpeg", "-loglevel", "error", "-y", "-i", voice, "-f", "lavfi", "-i", `color=c=0x1fb34a:s=270x480:r=30:d=${d}`,
    "-map", "1:v", "-map", "0:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-t", String(d), take,
  ]);
  await Bun.write(
    join(dir, "project.json"),
    JSON.stringify({ name: PROJECT, format: "vertical", fps: 30, layers: [{ type: "color", id: "bg", color: "#101010" }, { type: "subject", id: "me", src: "media/take1.mov", key: { color: "#1fb34a" } }], audio: [] }, null, 2) + "\n",
  );
  return { take, duration: d };
}

try {
  const song = join(work, "Long Song (demo).wav");
  const short = join(work, "short-jingle.mp3");
  synthSong(song);
  synthShortSong(short);
  const songHash = sha(song);
  const { take, duration } = await makeProject();
  const takeHash = sha(take);
  console.log(`video ${duration.toFixed(2)}s, song ${(await probe(song)).duration}s, short song ${(await probe(short)).duration.toFixed(2)}s`);

  await section("add a local song with auto volume", async () => {
    const r = await vid(["music", "add", PROJECT, song]);
    const t = r.track;
    assert(t.id === "music", `id music (${t.id})`);
    assert(t.src === "assets/music/long-song-demo.wav", `copied into assets/music (${t.src})`);
    assert(existsSync(join(PROJECTS_DIR, PROJECT, t.src)), "file copied");
    assert(sha(song) === songHash, "original song untouched");
    assert(t.duck === true && t.loop === false && t.fadeIn === 1 && t.fadeOut === 2 && t.in === 0, `defaults ${JSON.stringify(t)}`);
    assert(t.end === undefined, "track runs to the video end so the fade-out ends there");
    assert(typeof r.rights === "string" && r.rights.length > 20, "rights note");
    assert(musicWarnings(r.warnings).length === 0, `no music warnings: ${JSON.stringify(r.warnings)}`);
    const below = r.mix.belowVoiceDb;
    assert(below >= 18 && below <= 24, `music 18-24 dB under the voice (${below})`);
    assert(r.mix.duckDepthDb >= 3, `ducking audible (${r.mix.duckDepthDb} dB)`);
    numbers.add = { volume: t.volume, songLufs: r.song.loudnessLufs, voiceLufs: r.volume.voiceLufs, passes: r.volume.passes, belowVoiceDb: below, duckDepthDb: r.mix.duckDepthDb, seconds: r.seconds };
    console.log(`    volume ${t.volume}, song ${r.song.loudnessLufs} LUFS, voice ${r.volume.voiceLufs} LUFS, passes ${JSON.stringify(r.volume.passes)}`);
    const sources = JSON.parse(readFileSync(join(PROJECTS_DIR, PROJECT, "assets", "music", "SOURCES.json"), "utf8"));
    assert(sources.some((s: any) => s.file === t.src && s.kind === "local"), "source recorded");
  });

  await section("validate and vid audio agree", async () => {
    const v = await vid(["validate", PROJECT]);
    assert(Math.abs(v.duration - duration) < 0.1, `duration ${v.duration}`);
    const a = await vid(["audio", PROJECT]);
    assert(musicWarnings(a.warnings).length === 0, `vid audio: no music-level warning (${JSON.stringify(a.warnings)})`);
    numbers.vidAudio = { music: a.music, warnings: a.warnings };
    console.log(`    vid audio: ${JSON.stringify(a.music)} warnings ${JSON.stringify(a.warnings)}`);
  });

  await section("list", async () => {
    const l = await vid(["music", "list", PROJECT]);
    assert(l.count === 1 && l.music[0].id === "music" && l.music[0].source.kind === "local", JSON.stringify(l.music));
  });

  await section("a second add needs --replace or --name", async () => {
    const r = await vid(["music", "add", PROJECT, short], false);
    assert(/--replace/.test(r.hint), `hint mentions --replace: ${r.hint}`);
    assert(readProject().audio.length === 1, "project unchanged");
  });

  await section("replace with a short song: loops", async () => {
    const r = await vid(["music", "add", PROJECT, short, "--replace"]);
    assert(r.action === "replaced", r.action);
    const p = readProject();
    assert(p.audio.length === 1, `still one track (${p.audio.length})`);
    assert(p.audio[0].src === "assets/music/short-jingle.mp3" && p.audio[0].loop === true, JSON.stringify(p.audio[0]));
    assert(musicWarnings(r.warnings).length === 0, `no music warnings: ${JSON.stringify(r.warnings)}`);
    numbers.shortSong = { volume: p.audio[0].volume, belowVoiceDb: r.mix.belowVoiceDb, duckDepthDb: r.mix.duckDepthDb };
    const a = await vid(["audio", PROJECT]);
    assert(musicWarnings(a.warnings).length === 0, `vid audio after replace: ${JSON.stringify(a.warnings)}`);
  });

  await section("--no-loop with a short song ends the track with the song", async () => {
    const r = await vid(["music", "add", PROJECT, short, "--replace", "--no-loop", "--start", "2"]);
    const t = r.track;
    assert(t.loop === false && t.start === 2 && Math.abs(t.end - 7) < 0.1, `end at song end: ${JSON.stringify(t)}`);
  });

  await section("a looped song with --from repeats from in, not from the intro", async () => {
    // 2 s at 300 Hz (the intro to skip), then 3 s at 900 Hz. Every repeat in the rendered stem must be 900 Hz.
    const seam = join(work, "seam.wav");
    sh([
      "ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=f=300:r=${RATE}:d=2,volume=18dB`, "-f", "lavfi", "-i", `sine=f=900:r=${RATE}:d=3,volume=18dB`,
      "-filter_complex", "[0][1]concat=n=2:v=0:a=1,volume=-6dB,aformat=channel_layouts=stereo", seam,
    ]);
    const r = await vid(["music", "add", PROJECT, seam, "--replace", "--from", "2"]);
    assert(r.track.loop === true && r.track.in === 0 && r.track.src === "assets/music/seam-from-2.wav", `loop plays a copy that starts at 2 s: ${JSON.stringify(r.track)}`);
    assert(sha(seam) === sha(join(work, "seam.wav")) && existsSync(join(PROJECTS_DIR, PROJECT, "assets", "music", "seam.wav")), "imported original kept");
    const a = await vid(["audio", PROJECT]);
    const x = await decodeMono(a.stems.music, 16000);
    const hz: number[] = [];
    for (let t = 1.5; t + 0.25 < duration - 2.5; t += 0.25) {
      const i0 = Math.round(t * 16000);
      const i1 = Math.round((t + 0.25) * 16000);
      let e = 0;
      let zc = 0;
      for (let i = i0 + 1; i < i1; i++) {
        e += x[i]! * x[i]!;
        if ((x[i - 1]! < 0) !== (x[i]! < 0)) zc++;
      }
      if (10 * Math.log10(e / (i1 - i0) + 1e-12) > -70) hz.push(zc / 2 / 0.25);
    }
    const intro = hz.filter((f) => f < 600).length;
    numbers.loopSeam = { windows: hz.length, introWindows: intro, minHz: Math.round(Math.min(...hz)), maxHz: Math.round(Math.max(...hz)) };
    console.log(`    loop seam: ${JSON.stringify(numbers.loopSeam)}`);
    assert(hz.length > 20, `music heard across the video (${hz.length} windows)`);
    assert(intro === 0, `no repeat plays the skipped intro (${intro} windows at 300 Hz)`);
  });

  await section("add a second track by name, then remove it", async () => {
    await vid(["music", "add", PROJECT, song, "--name", "bed2", "--volume", "0.05", "--from", "10"]);
    let p = readProject();
    const bed = p.audio.find((a: any) => a.id === "bed2");
    assert(bed && bed.in === 10 && bed.volume === 0.05, `bed2 placed with --from and --volume: ${JSON.stringify(bed)}`);
    const l = await vid(["music", "list", PROJECT]);
    assert(l.count === 2, `two tracks (${l.count})`);
    const r = await vid(["music", "remove", PROJECT, "bed2"]);
    assert(r.remaining.length === 1 && r.remaining[0] === "music", JSON.stringify(r.remaining));
    p = readProject();
    assert(p.audio.length === 1, "removed");
    await vid(["music", "remove", PROJECT, "nope"], false);
    await vid(["validate", PROJECT]);
  });

  await section("drop detection lines the drop up with a moment", async () => {
    const back = await vid(["music", "add", PROJECT, song, "--replace"]);
    assert(back.song.reused === true, "same song reused, not copied twice");
    const at = 5;
    const r = await vid(["music", "drop", PROJECT, "--at", String(at)]);
    const err = Math.abs(r.drop.time - DROP_AT);
    numbers.drop = { detected: r.drop.time, truth: DROP_AT, errorS: Number(err.toFixed(3)), confidence: r.drop.confidence, riseDb: r.drop.riseDb, runnerUpDb: r.drop.runnerUpDb, in: r.track.in, volume: r.track.volume, belowVoiceDb: r.mix?.belowVoiceDb };
    console.log(`    drop ${JSON.stringify(numbers.drop)}`);
    assert(err <= 0.25, `drop within 0.25 s (detected ${r.drop.time}, true ${DROP_AT})`);
    assert(r.drop.confidence >= 0.5, `confident (${r.drop.confidence})`);
    assert(Math.abs(r.track.in - (r.drop.time - at)) < 0.01, `in = drop - at (${r.track.in})`);
    assert(musicWarnings(r.warnings).length === 0, `no music warnings after drop: ${JSON.stringify(r.warnings)}`);
    const a = await vid(["audio", PROJECT]);
    assert(musicWarnings(a.warnings).length === 0, `vid audio after drop: ${JSON.stringify(a.warnings)}`);
    const tail = await vid(["music", "add", PROJECT, song, "--replace", "--from", "170"]);
    assert(tail.track.loop === true && /-from-170\.wav$/.test(tail.track.src), `short tail loops from a trimmed copy: ${tail.track.src}`);
    const back2 = await vid(["music", "drop", PROJECT, "--at", "5"]);
    assert(back2.track.src === "assets/music/long-song-demo.wav" && back2.track.loop === false && Math.abs(back2.drop.time - DROP_AT) <= 0.25, `drop works from the original behind a trimmed copy: ${JSON.stringify(back2.track)}`);
    const one = await vid(["music", "add", PROJECT, song, "--replace", "--drop-at", "3"]);
    assert(Math.abs(one.track.in - (one.drop.time - 3)) < 0.01 && Math.abs(one.drop.time - DROP_AT) <= 0.25, `add --drop-at: in ${one.track.in}`);
  });

  await section("add from a direct link", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: (req) =>
        new URL(req.url).pathname === "/files/jingle.mp3"
          ? new Response(Bun.file(short), { headers: { "content-type": "audio/mpeg" } })
          : new Response("<html>nope</html>", { status: 200, headers: { "content-type": "text/html" } }),
    });
    try {
      const r = await vid(["music", "add", PROJECT, `http://localhost:${server.port}/files/jingle.mp3`, "--name", "linked"]);
      assert(r.track.src === "assets/music/linked.mp3" && r.song.source.kind === "url", JSON.stringify(r.track));
      await vid(["music", "add", PROJECT, `http://localhost:${server.port}/page`, "--name", "page"], false);
      await vid(["music", "remove", PROJECT, "linked"]);
    } finally {
      server.stop(true);
    }
  });

  await section("bad input leaves project.json alone", async () => {
    const before = readFileSync(join(PROJECTS_DIR, PROJECT, "project.json"), "utf8");
    await vid(["music", "add", PROJECT, join(work, "missing.mp3"), "--name", "x"], false);
    await vid(["music", "add", PROJECT, song, "--name", "y", "--from", "500"], false);
    await vid(["music", "add", PROJECT, song, "--name", "z", "--start", "999"], false);
    assert(readFileSync(join(PROJECTS_DIR, PROJECT, "project.json"), "utf8") === before, "unchanged");
    assert(!existsSync(join(PROJECTS_DIR, PROJECT, "assets", "music", "y.wav")), "copy from a failed add removed");
  });

  await section("media untouched", async () => {
    assert(sha(take) === takeHash, "media/take1.mov unchanged");
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\nnumbers: ${JSON.stringify(numbers, null, 2)}`);
if (failures.length) {
  console.log(`\nFAILED: ${failures.join(", ")}`);
  process.exit(1);
}
console.log("\nall music tests passed");
