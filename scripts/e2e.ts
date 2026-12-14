import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROJECTS_DIR, ROOT } from "../src/lib/utils";

const PROJECT = "e2e-test";
const keep = process.argv.includes("--keep");
const work = mkdtempSync(join(tmpdir(), "vid-e2e-"));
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

function pixel(image: string, x: number, y: number) {
  const buf = sh(["ffmpeg", "-loglevel", "error", "-i", image, "-vf", `crop=1:1:${x}:${y}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  return [buf[0]!, buf[1]!, buf[2]!] as const;
}

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(`assertion failed: ${msg}`);
}

const isGreen = ([r, g, b]: readonly number[]) => g! > 120 && g! > r! * 1.6 && g! > b! * 1.6;

try {
  const green = join(work, "greenscreen.mp4");
  const hdr = join(work, "greenscreen-hlg.mov");
  const bg = join(work, "bg.png");
  const logo = join(work, "logo.png");
  const music = join(work, "music.wav");

  sh([
    "ffmpeg", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "color=c=0x1fb34a:s=1080x1920:r=30:d=8",
    "-f", "lavfi", "-i", "color=c=0x2b3d8f:s=520x900:r=30:d=8",
    "-f", "lavfi", "-i", "color=c=0xc68642:s=280x340:r=30:d=8",
    "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:d=8",
    "-filter_complex",
    "[0:v]noise=alls=10:allf=t,vignette=PI/6[g];[g][1:v]overlay=x='280+60*sin(t)':y=1020[a];[a][2:v]overlay=x='400+60*sin(t)':y=660,format=yuv420p[v]",
    "-map", "[v]", "-map", "3:a", "-c:v", "libx264", "-crf", "16", "-c:a", "aac", green,
  ]);
  const sideways = join(work, "sideways.mov");
  sh([
    "ffmpeg", "-loglevel", "error", "-y", "-i", green, "-t", "3", "-vf", "transpose=1",
    "-c:v", "libx265", "-pix_fmt", "yuv420p10le", "-tag:v", "hvc1",
    "-x265-params", "log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc",
    "-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc", "-c:a", "copy", sideways,
  ]);
  sh(["ffmpeg", "-loglevel", "error", "-y", "-display_rotation:v", "90", "-i", sideways, "-c", "copy", hdr]);
  sh(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1920x1080", "-frames:v", "1", bg]);
  sh([
    "ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=0xffcc00@1:s=300x300,format=rgba",
    "-vf", "geq=r='255':g='204':b='0':a='if(lt(hypot(X-150,Y-150),140),255,0)'", "-frames:v", "1", logo,
  ]);
  sh(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000:d=20", music]);

  const doctor = vid("doctor");
  assert(doctor.missingRequired.length === 0, `ffmpeg missing: ${doctor.missingRequired}`);
  vid("schema");

  const created = vid("new", PROJECT, "--format", "vertical", "--subject", green);
  assert(created.ingested.detectedKey.color, "key color detected");
  assert(created.ingested.output.fps === 30, "ingest normalized to 30fps");

  const hdrIngest = vid("ingest", PROJECT, hdr, "--name", "hdr-take");
  assert(hdrIngest.source.hdr === true, "HLG source detected as HDR");
  assert(hdrIngest.output.width === 1080 && hdrIngest.output.height === 1920, `rotated HDR clip imported upright: ${hdrIngest.output.width}x${hdrIngest.output.height}`);
  assert("color" in hdrIngest.detectedKey, "key colour detected on converted HDR clip");
  const hdrFrame = join(work, "hdr-frame.png");
  sh(["ffmpeg", "-loglevel", "error", "-y", "-ss", "1", "-i", hdrIngest.path, "-frames:v", "1", hdrFrame]);
  const low = pixel(hdrFrame, 540, 1700);
  assert(low[2] > low[1], `rotated HDR clip is upright (shirt at the bottom): ${low}`);

  const projectFile = join(projectPath, "project.json");
  const project = await Bun.file(projectFile).json();
  project.layers = [
    { type: "image", id: "bg", src: bg, fit: "cover" },
    { type: "subject", id: "me", src: "media/take1.mov", key: project.layers[1].key, clips: [{ in: 0, out: 3 }, { in: 4, out: 7 }] },
    { type: "image", id: "logo", src: logo, start: 1, end: 5, fadeIn: 0.3, fadeOut: 0.3, fit: "contain", box: { x: 0.05, y: 0.05, w: 0.25, h: 0.14 }, align: { x: "left", y: "top" } },
    { type: "text", id: "title", text: "Green screen test", start: 0.5, end: 5.5, fadeIn: 0.2, y: 0.3, background: "#000000" },
  ];
  project.audio = [{ id: "bed", src: music, volume: 0.4, duck: true, fadeOut: 1 }];
  await Bun.write(projectFile, JSON.stringify(project, null, 2));

  const info = vid("validate", PROJECT);
  assert(Math.abs(info.duration - 6) < 0.05, `duration 6s after cuts, got ${info.duration}`);

  const key = vid("keytest", PROJECT, "--at", "2");
  const [kw] = sh(["ffprobe", "-v", "error", "-show_entries", "stream=width", "-of", "csv=p=0", key.image]).toString().trim().split("\n");
  const panel = Number(kw) / 3;
  assert(!isGreen(pixel(key.image, Math.round(panel + 20), 20)), "keyed panel corner is not green");

  const analysis = vid("analyze", PROJECT);
  const subj = analysis.subjects[0];
  assert(subj.canvas.union.w > 0.2 && subj.canvas.union.w < 0.9, `subject width plausible: ${subj.canvas.union.w}`);
  assert(subj.key.warnings.length === 0, `no key warnings: ${subj.key.warnings}`);

  const snap = vid("snapshot", PROJECT, "--at", "0.2,2,5.8", "--final");
  const f1 = snap.frames[1].image;
  const corner = pixel(f1, 1000, 1800);
  assert(!isGreen(corner), `background visible where green screen was: ${corner}`);
  const shirt = pixel(f1, 540, 1500);
  assert(shirt[2] > shirt[1], `subject shirt visible in composite: ${shirt}`);

  const preview = vid("preview", PROJECT);
  const final = vid("render", PROJECT);
  const vidProbe = JSON.parse(
    sh(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", final.output]).toString(),
  );
  const v = vidProbe.streams.find((s: any) => s.codec_type === "video");
  assert(v.width === 1080 && v.height === 1920, "final is 1080x1920");
  assert(Math.abs(Number(vidProbe.format.duration) - 6) < 0.1, `final duration ~6s, got ${vidProbe.format.duration}`);
  assert(vidProbe.streams.some((s: any) => s.codec_type === "audio"), "final has audio");

  const edited = await Bun.file(projectFile).json();
  edited.layers[3].text = "Edited title";
  await Bun.write(projectFile, JSON.stringify(edited, null, 2));
  const rerender = vid("preview", PROJECT);
  assert(rerender.keyed.me.cached === true, "editing a text layer does not re-key the subject");

  const choked = vid("keytest", PROJECT, "--at", "2", "--choke", "1");
  assert(choked.settings.choke === 1, "keytest accepts choke");
  edited.layers[1].key = { ...edited.layers[1].key, choke: 1, crop: { left: 0.05, right: 0.05, top: 0.02, bottom: 0 } };
  await Bun.write(projectFile, JSON.stringify(edited, null, 2));
  const cropped = vid("snapshot", PROJECT, "--at", "2");
  assert(!isGreen(pixel(cropped.frames[0].image, 10, 400)), "cropped edge shows background, not green");
  const shirt2 = pixel(cropped.frames[0].image, 270, 750);
  assert(shirt2[2] > shirt2[1], `subject still visible with choke and crop: ${shirt2}`);

  console.log("\nE2E PASSED");
  console.log(
    JSON.stringify(
      { preview: { seconds: preview.renderSeconds, speed: preview.speed }, final: { seconds: final.renderSeconds, speed: final.speed }, cachedPreview: { seconds: rerender.renderSeconds, speed: rerender.speed }, snapshots: snap.frames.map((f: any) => f.image), keytest: key.image },
      null,
      2,
    ),
  );
} finally {
  rmSync(work, { recursive: true, force: true });
  if (!keep) rmSync(projectPath, { recursive: true, force: true });
}
