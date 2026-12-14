import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planCamera, shotsFromCuts, smoothParams, solveAxis, type Face, type Sample } from "../src/lib/reframe/camera";
import { detectSize, ensureModel } from "../src/lib/reframe/detect";
import { PROJECTS_DIR, ROOT } from "../src/lib/utils";

const PROJECT = "reframe-test";
const keep = process.argv.includes("--keep");
const snapsArg = process.argv.indexOf("--snaps");
const work = mkdtempSync(join(tmpdir(), "vid-reframe-test-"));
const downloads = join(work, "downloads");
const snaps = snapsArg > 0 ? process.argv[snapsArg + 1]! : join(work, "snaps");
mkdirSync(downloads, { recursive: true });
mkdirSync(snaps, { recursive: true });
const projectPath = join(PROJECTS_DIR, PROJECT);
rmSync(projectPath, { recursive: true, force: true });

const NASA = {
  artemis: "https://images-assets.nasa.gov/video/Artemis%20Media%20Resource-Interview%20Soundbites/Artemis%20Media%20Resource-Interview%20Soundbites~large.mp4",
  behnken: "https://images-assets.nasa.gov/video/iss063m261222124_NASA_SpaceX_Demo2_Robert_Behnken_Interviews/iss063m261222124_NASA_SpaceX_Demo2_Robert_Behnken_Interviews~large.mp4",
};

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(`assertion failed: ${msg}`);
  console.log(`  pass  ${msg}`);
}

function sh(cmd: string[], stdin?: Uint8Array) {
  const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe", stdin });
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")}\n${r.stderr.toString()}`);
  return r.stdout;
}

function vid(...args: string[]) {
  const started = performance.now();
  const r = Bun.spawnSync(["bun", join(ROOT, "src/cli.ts"), ...args], { stdout: "pipe", stderr: "pipe" });
  let json: any;
  try {
    json = JSON.parse(r.stdout.toString());
  } catch {
    throw new Error(`vid ${args.join(" ")} did not print JSON:\n${r.stdout}\n${r.stderr}`);
  }
  if (!json.ok) throw new Error(`vid ${args.join(" ")} failed: ${json.error}\nhint: ${json.hint}`);
  json.wall = Number(((performance.now() - started) / 1000).toFixed(1));
  console.log(`ok  vid ${args.slice(0, 3).join(" ")} ${args.slice(3).join(" ")}  (${json.wall}s)`);
  return json;
}

function probe(path: string) {
  const data = JSON.parse(sh(["ffprobe", "-v", "error", "-print_format", "json", "-show_streams", "-show_format", path]).toString());
  const v = data.streams.find((s: any) => s.codec_type === "video");
  const a = data.streams.find((s: any) => s.codec_type === "audio");
  return { width: v.width, height: v.height, fps: v.avg_frame_rate, codec: v.codec_name, audio: a?.codec_name, audioDuration: Number(a?.duration ?? 0), duration: Number(data.format.duration) };
}

let model: string;
function facesAt(video: string, times: number[], region?: { y: number; h: number }) {
  const info = probe(video);
  const h = region ? Math.round(info.height * region.h) : info.height;
  const size = detectSize(info.width, h);
  const crop = region ? `crop=iw:${h}:0:${Math.round(info.height * region.y)},` : "";
  const frames = times.map((t) =>
    sh(["ffmpeg", "-v", "error", "-ss", String(t), "-i", video, "-frames:v", "1", "-vf", `${crop}scale=${size.w}:${size.h},format=bgr24`, "-f", "rawvideo", "-"]),
  );
  const out = sh(
    ["uv", "run", "--no-project", "--quiet", "--with", "opencv-python-headless>=4.8,<6", "python", "-I", join(ROOT, "src/lib/reframe/detect.py"), String(size.w), String(size.h), model],
    Buffer.concat(frames),
  ).toString();
  return out
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
    .filter((m) => !m.done)
    .map((m) => (m.f as number[][]).map(([x, y, w, hh, , eyeY]) => ({ cx: x! + w! / 2, cy: y! + hh! / 2, w: w!, eyeY: eyeY! })));
}

function sheet(video: string, times: number[], name: string, width = 240) {
  const path = join(snaps, `${name}.jpg`);
  const inputs = times.flatMap((t) => ["-ss", String(t), "-i", video]);
  const filter = times.map((_, i) => `[${i}:v]scale=${width}:-2,trim=end_frame=1[s${i}]`).join(";") + `;${times.map((_, i) => `[s${i}]`).join("")}hstack=inputs=${times.length}`;
  sh(["ffmpeg", "-v", "error", "-y", ...inputs, "-filter_complex", times.length > 1 ? filter : `[0:v]scale=${width}:-2`, "-frames:v", "1", path]);
  return path;
}

function unitTests() {
  console.log("camera solver (synthetic)");
  const fps = 30;
  const params = smoothParams(0.5);
  const size = 0.3;
  const rate = 5;
  const times = Array.from({ length: 50 }, (_, i) => i / rate);
  const frames = 10 * fps;

  const jitterAmp = params.deadZone * size * 0.8;
  const jitter = solveAxis({ times, values: times.map((t) => 0.5 + jitterAmp * Math.sin(t * 7) * Math.cos(t * 3)), firstFrame: 0, lastFrame: frames, fps, size, lo: 0.15, hi: 0.85, params })!;
  assert(Math.max(...jitter) - Math.min(...jitter) < 1e-9, `dead zone: jitter of ±${jitterAmp.toFixed(3)} leaves the camera still`);

  const step = solveAxis({ times, values: times.map((t) => (t < 3 ? 0.3 : 0.7)), firstFrame: 0, lastFrame: frames, fps, size, lo: 0.15, hi: 0.85, params })!;
  const speeds = step.slice(1).map((x, i) => Math.abs(x - step[i]!) * fps);
  const vmax = params.maxSpeed * size;
  assert(Math.max(...speeds) <= vmax + 1e-9, `max speed: peak ${Math.max(...speeds).toFixed(3)}/s <= limit ${vmax.toFixed(3)}/s`);
  assert(Math.abs(step[step.length - 1]! - 0.7) < 0.005, `step: camera settles on the new target (${step[step.length - 1]!.toFixed(4)})`);
  const overshoot = Math.max(...step) - 0.7;
  assert(overshoot < 0.005, `step: no visible overshoot (${overshoot.toFixed(4)})`);
  const eased = speeds.findIndex((s) => s > 0);
  assert(eased >= 0 && speeds[eased]! < vmax * 0.5, "step: pan eases in instead of jumping to full speed");

  const clamped = solveAxis({ times, values: times.map(() => 0.02), firstFrame: 0, lastFrame: frames, fps, size, lo: 0.15, hi: 0.85, params })!;
  assert(clamped.every((x) => x === 0.15), "bounds: a face at the frame edge clamps the crop inside the source");

  assert(shotsFromCuts([0.1, 4, 4.2, 9.8], 10).map((s) => s.start).join(",") === "0,4", "shots: cuts closer than 0.5 s to another cut or the ends are merged");

  const face = (cx: number, w = 0.08, act = 0): Face => ({ x: cx - w / 2, y: 0.3, w, h: w * 1.6, score: 0.9, eyeY: 0.36, act });
  const samples: Sample[] = Array.from({ length: 60 }, (_, i) => ({ t: i / rate, faces: [face(i / rate < 6 ? 0.25 : 0.75)] }));
  const src = { w: 1920, h: 1080 };
  const crop = { w: 606, h: 1080 };
  const plan = planCamera({ samples, shots: shotsFromCuts([6], 12), fps, duration: 12, sampleRate: rate, src, crop, mode: "track", fallback: "center", params });
  const cut = 6 * fps;
  const before = new Set(plan.cam.x.slice(0, cut));
  const after = new Set(plan.cam.x.slice(cut));
  assert(before.size === 1 && after.size === 1, `cut: camera is still within each shot (${[...before]} then ${[...after]})`);
  assert(Math.abs(plan.cam.x[cut]! + crop.w / 2 - 0.75 * src.w) <= 1, "cut: the first frame after the cut is already on the new face (no pan across the cut)");
  const noCut = planCamera({ samples, shots: [{ start: 0, end: 12 }], fps, duration: 12, sampleRate: rate, src, crop, mode: "track", fallback: "center", params });
  assert(new Set(noCut.cam.x).size > 10, "control: without the cut the same move is a gradual pan");

  const pairSamples: Sample[] = Array.from({ length: 50 }, (_, i) => ({ t: i / rate, faces: [face(0.3 + (i % 2) * 0.004), face(0.7 - (i % 3) * 0.004)] }));
  const pair = planCamera({ samples: pairSamples, shots: [{ start: 0, end: 10 }], fps, duration: 10, sampleRate: rate, src, crop, mode: "track", fallback: "center", params });
  assert(pair.shots[0]!.switches === 0, "subject: two similar faces don't make the camera ping-pong");
  const talking: Sample[] = Array.from({ length: 50 }, (_, i) => ({ t: i / rate, faces: [face(0.3, 0.08, i / rate < 5 ? 0.03 : 0), face(0.7, 0.08, i / rate < 5 ? 0 : 0.03)] }));
  const talk = planCamera({ samples: talking, shots: [{ start: 0, end: 10 }], fps, duration: 10, sampleRate: rate, src, crop, mode: "track", fallback: "center", params });
  const centre = (n: number) => (talk.cam.x[n]! + crop.w / 2) / src.w;
  assert(centre(2 * fps) < 0.4 && centre(9.5 * fps) > 0.6, `subject: camera moves to whoever is talking (${centre(2 * fps).toFixed(2)} then ${centre(9.5 * fps).toFixed(2)})`);
  const close: Sample[] = Array.from({ length: 50 }, (_, i) => ({ t: i / rate, faces: [face(0.45), face(0.56)] }));
  assert(planCamera({ samples: close, shots: [{ start: 0, end: 10 }], fps, duration: 10, sampleRate: rate, src, crop, mode: "track", fallback: "center", params }).shots[0]!.look === "group", "group: two faces that fit in the crop are framed together");
  const empty: Sample[] = Array.from({ length: 50 }, (_, i) => ({ t: i / rate, faces: [] }));
  assert(planCamera({ samples: empty, shots: [{ start: 0, end: 10 }], fps, duration: 10, sampleRate: rate, src, crop, mode: "track", fallback: "blur", params }).shots[0]!.look === "blur", "fallback: a shot with no faces uses the fallback look");
}

function checkOutput(json: any, expect: { w: number; h: number; duration: number }) {
  const p = probe(json.path);
  assert(p.width === expect.w && p.height === expect.h, `${json.src}: ${p.width}x${p.height}`);
  assert(Math.abs(p.duration - expect.duration) < 0.1, `${json.src}: duration ${p.duration.toFixed(2)}s (expected ${expect.duration}s)`);
  assert(p.fps === "30/1" && p.codec === "h264", `${json.src}: CFR 30 fps H.264`);
  assert(p.audio === "pcm_s16le" && Math.abs(p.audioDuration - p.duration) < 0.1, `${json.src}: PCM audio, ${p.audioDuration.toFixed(2)}s`);
}

const report: Record<string, unknown>[] = [];
function record(name: string, json: any) {
  report.push({ name, wall: json.wall, shots: json.shots, looks: json.looks, detection: json.detection, timings: json.timings });
}

try {
  unitTests();
  model = await ensureModel();

  console.log("downloading NASA test footage (public domain)");
  const art = join(downloads, "artemis.mp4");
  const beh = join(downloads, "behnken.mp4");
  sh(["ffmpeg", "-v", "error", "-y", "-ss", "16.2", "-t", "16", "-i", NASA.artemis, "-c", "copy", art]);
  sh(["ffmpeg", "-v", "error", "-y", "-ss", "700", "-t", "8", "-i", NASA.behnken, "-c", "copy", beh]);

  const walk = join(downloads, "walk.mp4");
  sh([
    "ffmpeg", "-v", "error", "-y", "-i", art, "-t", "12",
    "-filter_complex", "color=c=0x3a3f47:s=1920x1080:r=30[bg];[bg][0:v]overlay=x='-620+50*t':y=0:shortest=1,format=yuv420p[v]",
    "-map", "[v]", "-map", "0:a", "-c:v", "libx264", "-crf", "18", "-c:a", "aac", walk,
  ]);
  const cutClip = join(downloads, "cut.mp4");
  sh([
    "ffmpeg", "-v", "error", "-y", "-i", beh, "-i", art,
    "-filter_complex",
    "[0:v]trim=0:7.5,setpts=PTS-STARTPTS,scale=1920:1080,fps=30,setsar=1[a];[1:v]trim=0:6,setpts=PTS-STARTPTS,crop=1400:1080:0:0,pad=1920:1080:520:0:color=0x3a3f47,fps=30,setsar=1[b];" +
      "[0:a]atrim=0:7.5,asetpts=PTS-STARTPTS,aresample=48000[aa];[1:a]atrim=0:6,asetpts=PTS-STARTPTS,aresample=48000[ab];[a][aa][b][ab]concat=n=2:v=1:a=1[v][au]",
    "-map", "[v]", "-map", "[au]", "-c:v", "libx264", "-crf", "18", "-c:a", "aac", cutClip,
  ]);
  const two = join(downloads, "two.mp4");
  sh([
    "ffmpeg", "-v", "error", "-y", "-i", beh, "-i", art,
    "-filter_complex", "[0:v]scale=1920:1080,crop=960:1080:180:0,fps=30[l];[1:v]crop=960:1080:350:0,fps=30[r];[l][r]hstack,format=yuv420p[v]",
    "-map", "[v]", "-map", "1:a", "-t", "8", "-c:v", "libx264", "-crf", "18", "-c:a", "aac", two,
  ]);

  const len = (path: string, from = 0) => Number((probe(path).duration - from).toFixed(3));
  vid("new", PROJECT, "--format", "vertical");
  const V = { w: 1080, h: 1920 };

  console.log("real footage: unmodified interview");
  const track = vid("reframe", PROJECT, art, "--name", "art-track");
  record("track", track);
  checkOutput(track, { ...V, duration: len(art) });
  const center = vid("reframe", PROJECT, art, "--mode", "center", "--name", "art-center");
  record("center", center);
  checkOutput(center, { ...V, duration: len(art) });
  const blur = vid("reframe", PROJECT, art, "--mode", "blur", "--name", "art-blur");
  record("blur", blur);
  checkOutput(blur, { ...V, duration: len(art) });
  const sq = vid("reframe", PROJECT, art, "--to", "square", "--from", "2", "--to-time", "8", "--name", "art-square");
  record("square", sq);
  checkOutput(sq, { w: 1080, h: 1080, duration: 6 });
  assert(track.detection.coverage > 0.9, `track: faces found in ${Math.round(track.detection.coverage * 100)}% of samples`);
  assert(track.shotList[0].eyeLine > 0.2 && track.shotList[0].eyeLine < 0.45, `track: eyes at ${track.shotList[0].eyeLine} of the frame height`);
  const at = [1, 8, 14.5];
  for (const [i, faces] of facesAt(track.path, at).entries())
    assert(faces.length === 1 && Math.abs(faces[0]!.cx - 0.5) < 0.12, `track @${at[i]}s: face centred (x ${faces[0]?.cx.toFixed(2)})`);
  console.log(`  sheets: ${sheet(track.path, at, "track")} ${sheet(center.path, at, "center")} ${sheet(blur.path, at, "blur")} ${sheet(sq.path, [1, 5], "square", 320)}`);

  console.log("the output as a video layer");
  const layerJson = JSON.parse(track.next.match(/add a layer: (\{.*?\})/)![1]);
  const projectFile = join(projectPath, "project.json");
  const proj = await Bun.file(projectFile).json();
  proj.duration = layerJson.end;
  proj.layers.push(layerJson);
  await Bun.write(projectFile, JSON.stringify(proj, null, 2));
  vid("validate", PROJECT);
  const snap = vid("snapshot", PROJECT, "--at", "2");
  const snapFaces = facesAt(snap.frames[0].image, [0]);
  assert(snapFaces[0]!.length === 1, `video layer: "next" snippet validates and the snapshot shows the face (${snap.frames[0].image})`);
  console.log(`  snapshot: ${sheet(snap.frames[0].image, [0], "layer-snapshot", 270)}`);

  console.log("vertical source: eyes placed at the upper third");
  for (const to of ["square", "horizontal"]) {
    const r = vid("reframe", PROJECT, "media/art-track.mov", "--to", to, "--name", `eyes-${to}`);
    record(`eyes ${to}`, r);
    const eye = r.shotList[0].eyeLine;
    assert(eye > 0.28 && eye < 0.42, `${to} from vertical: eyes at ${eye} of the frame height`);
    const f = facesAt(r.path, [3])[0]!;
    assert(f.length === 1 && f[0]!.eyeY > 0.25 && f[0]!.eyeY < 0.45, `${to} from vertical: eyes measured in the output frame at ${f[0]?.eyeY.toFixed(2)} of the height`);
    console.log(`  sheet: ${sheet(r.path, [3], `eyes-${to}`, 360)}`);
  }

  console.log("iPhone-style HDR (HLG, HEVC 10-bit) with a rotation flag");
  const sidewaysHdr = join(downloads, "sideways-hdr.mov");
  const hdr = join(downloads, "hdr-rotated.mov");
  sh([
    "ffmpeg", "-v", "error", "-y", "-i", art, "-t", "4", "-vf", "transpose=1",
    "-c:v", "libx265", "-pix_fmt", "yuv420p10le", "-tag:v", "hvc1",
    "-x265-params", "log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc",
    "-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc", "-c:a", "aac", sidewaysHdr,
  ]);
  sh(["ffmpeg", "-v", "error", "-y", "-display_rotation:v", "90", "-i", sidewaysHdr, "-c", "copy", hdr]);
  const hdrLen = len(hdr);
  for (const mode of ["track", "center"]) {
    const r = vid("reframe", PROJECT, hdr, "--mode", mode, "--name", `hdr-${mode}`);
    record(`hdr ${mode}`, r);
    checkOutput(r, { ...V, duration: hdrLen });
    const f = facesAt(r.path, [2])[0]!;
    assert(f.length === 1, `hdr ${mode}: face detected, so the picture is upright`);
    console.log(`  sheet: ${sheet(r.path, [2], `hdr-${mode}`)}`);
  }

  console.log("real footage: subject moving across the frame, starting far left");
  const wt = vid("reframe", PROJECT, walk, "--from", "1", "--name", "walk-track");
  record("walk track", wt);
  checkOutput(wt, { ...V, duration: len(walk, 1) });
  const wc = vid("reframe", PROJECT, walk, "--from", "1", "--mode", "center", "--name", "walk-center");
  const wat = [0.5, 5, 10.5];
  for (const [i, faces] of facesAt(wt.path, wat).entries())
    assert(faces.length === 1 && Math.abs(faces[0]!.cx - 0.5) < 0.2, `walk track @${wat[i]}s: face kept in frame (x ${faces[0]?.cx.toFixed(2)})`);
  const lost = facesAt(wc.path, [0.5])[0]!;
  assert(lost.length === 0 || lost.every((f) => f.cx < 0.1), "walk center @0.5s: a centre crop loses the off-centre face, so tracking is doing the work");
  const side = await Bun.file(wt.path.replace(/\.mov$/, ".reframe.json")).json();
  const xs: number[] = side.camera.x;
  const speeds = xs.slice(1).map((x, i) => Math.abs(x - xs[i]!) * 30);
  assert(xs[xs.length - 1]! - xs[0]! > 300, `walk track: camera pans ${xs[xs.length - 1]! - xs[0]!} px to follow`);
  assert(Math.max(...speeds) <= 0.75 * 606 + 31, `walk track: peak pan speed ${Math.max(...speeds)} px/s within the limit`);
  console.log(`  sheets: ${sheet(wt.path, wat, "walk-track")} ${sheet(wc.path, wat, "walk-center")}`);

  console.log("real footage: hard cut between two interviews (faces on opposite sides)");
  const ct = vid("reframe", PROJECT, cutClip, "--from", "1", "--name", "cut-track");
  record("cut", ct);
  checkOutput(ct, { ...V, duration: len(cutClip, 1) });
  const cs = await Bun.file(ct.path.replace(/\.mov$/, ".reframe.json")).json();
  const boundary = 6.5;
  assert(ct.shots === 2, `cut: 2 shots detected (cuts at ${cs.cuts.join(", ")})`);
  assert(Math.abs(cs.shots[1].start - boundary) <= 1 / 30 + 1e-6, `cut: detected at ${cs.shots[1].start}s, within 1 frame of ${boundary}s`);
  const n = boundary * 30;
  const cx: number[] = cs.camera.x;
  assert(new Set(cx.slice(n - 15, n)).size === 1 && new Set(cx.slice(n, n + 15)).size === 1 && cx[n - 1] !== cx[n], `cut: camera jumps ${cx[n - 1]} -> ${cx[n]} at the cut with no pan around it`);
  const around = facesAt(ct.path, [boundary - 0.05, boundary + 0.05]);
  for (const [i, faces] of around.entries())
    assert(faces.length === 1 && Math.abs(faces[0]!.cx - 0.5) < 0.12, `cut: face centred ${i ? "just after" : "just before"} the cut (x ${faces[0]?.cx.toFixed(2)}); camera commands line up with frames`);
  console.log(`  sheet: ${sheet(ct.path, [boundary - 0.5, boundary - 0.04, boundary + 0.04, boundary + 0.5], "cut")}`);

  console.log("shot with no face inside a track render: per-shot blur fallback");
  const gapClip = join(downloads, "gap.mp4");
  sh([
    "ffmpeg", "-v", "error", "-y", "-i", beh, "-i", art,
    "-filter_complex",
    "[0:v]trim=0:4,setpts=PTS-STARTPTS,scale=1920:1080,fps=30,setsar=1[a];" +
      "color=c=0x335577:s=1920x1080:r=30:d=3,noise=alls=8:allf=t,format=yuv420p,setsar=1[g];" +
      "[1:v]trim=0:4,setpts=PTS-STARTPTS,crop=1400:1080:0:0,pad=1920:1080:520:0:color=0x3a3f47,fps=30,setsar=1[b];" +
      "[0:a]atrim=0:4,asetpts=PTS-STARTPTS,aresample=48000[aa];anullsrc=r=48000:cl=stereo,atrim=0:3[ag];[1:a]atrim=0:4,asetpts=PTS-STARTPTS,aresample=48000[ab];" +
      "[a][aa][g][ag][b][ab]concat=n=3:v=1:a=1[v][au]",
    "-map", "[v]", "-map", "[au]", "-c:v", "libx264", "-crf", "18", "-c:a", "aac", gapClip,
  ]);
  const gp = vid("reframe", PROJECT, gapClip, "--fallback", "blur", "--name", "gap-track");
  record("gap fallback", gp);
  checkOutput(gp, { ...V, duration: len(gapClip) });
  assert(gp.looks.track === 2 && gp.looks.blur === 1, `fallback: looks ${JSON.stringify(gp.looks)} (shots ${gp.shotList.map((x: any) => `${x.start}-${x.end} ${x.look}`).join(", ")})`);
  for (const [t, label] of [[3.8, "before the gap"], [7.2, "after the gap"]] as const) {
    const f = facesAt(gp.path, [t])[0]!;
    assert(f.length === 1 && Math.abs(f[0]!.cx - 0.5) < 0.12, `fallback: face centred just ${label} (x ${f[0]?.cx.toFixed(2)})`);
  }
  console.log(`  sheet: ${sheet(gp.path, [3.9, 4.1, 5.5, 6.9, 7.1], "gap")}`);

  console.log("two-person shot: split");
  const sp = vid("reframe", PROJECT, two, "--mode", "split", "--name", "two-split");
  record("split", sp);
  checkOutput(sp, { ...V, duration: len(two) });
  assert(sp.looks.split === 1, `split: shot stacked top/bottom (panel ${sp.panel})`);
  for (const [label, region] of [["top", { y: 0, h: 0.5 }], ["bottom", { y: 0.5, h: 0.5 }]] as const) {
    const faces = facesAt(sp.path, [4], region)[0]!;
    assert(faces.length === 1 && Math.abs(faces[0]!.cx - 0.5) < 0.15, `split: one face in the ${label} panel (x ${faces[0]?.cx.toFixed(2)})`);
  }
  console.log(`  sheet: ${sheet(sp.path, [1, 4, 7], "split")}`);

  console.log("\ntimings");
  for (const r of report) console.log(`  ${JSON.stringify(r)}`);
  console.log("\nall reframe tests passed");
} finally {
  if (!keep) {
    rmSync(projectPath, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  } else console.log(`kept ${work} and ${projectPath}`);
}
