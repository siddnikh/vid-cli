import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CACHE_HOME } from "../config";
import type { Probe } from "../ffmpeg";
import { ensureDir, even, VidError } from "../utils";
import type { Face, Sample } from "./camera";
import { filterPath, HDR_INPUT, HDR_TO_SDR } from "./media";

const MODEL_FILE = "face_detection_yunet_2023mar.onnx";
const MODEL_URL = `https://github.com/opencv/opencv_zoo/raw/f12e12798e8314f7c074a6656816c048dcc95b7a/models/face_detection_yunet/${MODEL_FILE}`;
const MODEL_SHA256 = "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4";
const OPENCV = "opencv-python-headless>=4.8,<6";
const DETECT_WIDTH = 480;

export const DETECTOR = "YuNet 2023mar (OpenCV FaceDetectorYN, CPU)";

const sha256 = (buf: Uint8Array) => createHash("sha256").update(buf).digest("hex");

export async function ensureModel() {
  const dir = ensureDir(join(CACHE_HOME, "models"));
  const path = join(dir, MODEL_FILE);
  if (existsSync(path) && sha256(readFileSync(path)) === MODEL_SHA256) return path;
  let res: Response;
  try {
    res = await fetch(MODEL_URL);
  } catch (e) {
    throw new VidError(`could not download the face detection model: ${(e as Error).message}`, `check the network, or download ${MODEL_URL} to ${path}`);
  }
  if (!res.ok) throw new VidError(`face model download failed (HTTP ${res.status})`, `download ${MODEL_URL} to ${path} by hand`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (sha256(buf) !== MODEL_SHA256) throw new VidError("downloaded face model has the wrong checksum", `delete ${path} and retry; if it keeps failing the upstream file changed`);
  await Bun.write(`${path}.partial`, buf);
  renameSync(`${path}.partial`, path);
  return path;
}

export function detectSize(width: number, height: number) {
  return width >= height
    ? { w: DETECT_WIDTH, h: even((DETECT_WIDTH * height) / width) }
    : { w: even((DETECT_WIDTH * width) / height), h: DETECT_WIDTH };
}

export type Analysis = {
  samples: Sample[];
  cuts: number[];
  sampleRate: number;
  frames: number;
  inferSeconds: number;
  seconds: number;
};

export async function analyze(opts: {
  input: string;
  info: Probe;
  from: number;
  duration: number;
  sampleRate: number;
  sceneThreshold: number;
}): Promise<Analysis> {
  const uv = Bun.which("uv");
  if (!uv) throw new VidError("face tracking needs uv to run the local detector", "install uv (brew install uv, or curl -LsSf https://astral.sh/uv/install.sh | sh), or use --mode center or --mode blur");
  const model = await ensureModel();
  const video = opts.info.video!;
  const { w, h } = detectSize(video.displayWidth, video.displayHeight);
  const work = mkdtempSync(join(tmpdir(), "vid-reframe-"));
  const scenes = join(work, "scenes.txt");
  const started = performance.now();
  try {
    const pre = video.hdr ? `${HDR_TO_SDR},` : "";
    const graph =
      `[0:v]${pre}setpts=PTS-STARTPTS,scale=${w}:${h},split=2[sc][det];` +
      `[sc]scdet=threshold=${opts.sceneThreshold},metadata=mode=print:key=lavfi.scd.time:file=${filterPath(scenes)},nullsink;` +
      `[det]fps=${opts.sampleRate},format=bgr24[out]`;
    const ff = Bun.spawn(
      [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin",
        ...(video.hdr ? HDR_INPUT : []),
        "-ss", String(opts.from), "-t", String(opts.duration), "-i", opts.input,
        "-filter_complex", graph, "-map", "[out]", "-f", "rawvideo", "pipe:1",
      ],
      { stdout: "pipe", stderr: "pipe", stdin: "ignore" },
    );
    const py = Bun.spawn(
      [uv, "run", "--no-project", "--quiet", "--with", OPENCV, "python", "-I", join(import.meta.dir, "detect.py"), String(w), String(h), model],
      { stdin: ff.stdout, stdout: "pipe", stderr: "pipe" },
    );
    const [pyOut, pyErr, ffErr, pyCode, ffCode] = await Promise.all([
      new Response(py.stdout).text(),
      new Response(py.stderr).text(),
      new Response(ff.stderr).text(),
      py.exited,
      ff.exited,
    ]);
    if (ffCode !== 0) throw new VidError(`ffmpeg failed while sampling frames:\n${ffErr.trim().split("\n").slice(-6).join("\n")}`, 'run "vid doctor" to check ffmpeg');
    if (pyCode !== 0)
      throw new VidError(`face detector failed:\n${pyErr.trim().split("\n").slice(-6).join("\n")}`, "check that uv can install opencv-python-headless (needs network the first time), or use --mode center or --mode blur");

    const samples: Sample[] = [];
    let done: { frames: number; inferSeconds: number } | undefined;
    for (const line of pyOut.split("\n")) {
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.done) done = msg;
      else
        samples.push({
          t: msg.i / opts.sampleRate,
          faces: (msg.f as number[][]).map(([x, y, fw, fh, score, eyeY, act]): Face => ({ x: x!, y: y!, w: fw!, h: fh!, score: score!, eyeY: eyeY!, act: act! })),
        });
    }
    if (!done) throw new VidError("face detector stopped early", pyErr.trim().split("\n").slice(-3).join(" "));

    const cuts = existsSync(scenes)
      ? [...readFileSync(scenes, "utf8").matchAll(/lavfi\.scd\.time=([\d.]+)/g)].map((m) => Number(m[1]))
      : [];
    return {
      samples,
      cuts,
      sampleRate: opts.sampleRate,
      frames: done.frames,
      inferSeconds: done.inferSeconds,
      seconds: (performance.now() - started) / 1000,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
