// Builds benchmarks/frames.png: the same moment from a plain run and a vid run, side by side, labelled.
// Usage: BENCH_DIR=<dir with runs/> bun benchmarks/frames.ts [plainRun] [vidRun] [seconds]
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { join } from "node:path";
import { tmpdir } from "node:os";

const BENCH = process.env.BENCH_DIR ?? join(tmpdir(), "vid-bench");
const [plainRun = "plain-2", vidRun = "vid-next1", at = "3.5"] = process.argv.slice(2);
const runs = (await Bun.file(join(import.meta.dir, "results.json")).json()).runs as { run: string; captionBlockPct: number }[];
const pct = (run: string) => runs.find((r) => r.run === run)?.captionBlockPct ?? NaN;

async function frame(run: string) {
  const out = join(tmpdir(), `vid-bench-frame-${run}.png`);
  const p = Bun.spawnSync(["ffmpeg", "-v", "error", "-y", "-ss", at, "-i", join(BENCH, "runs", run, "out.mp4"), "-frames:v", "1", "-vf", "scale=540:-1", out]);
  if (p.exitCode !== 0) throw new Error(`ffmpeg failed for ${run}: ${p.stderr.toString()}`);
  return loadImage(out);
}

const [a, b] = await Promise.all([frame(plainRun), frame(vidRun)]);
const FW = 540, FH = 960, PAD = 56, GAP = 64, TOP = 150, NOTES = 150;
const W = PAD * 2 + FW * 2 + GAP, H = TOP + 48 + FH + NOTES;
const c = createCanvas(W, H);
const g = c.getContext("2d");
const SANS = "Helvetica Neue, Helvetica, Arial, sans-serif";

g.fillStyle = "#ffffff";
g.fillRect(0, 0, W, H);
g.fillStyle = "#191919";
g.font = `600 34px ${SANS}`;
g.fillText(`The same moment (${at} s) from two finished videos`, PAD, 64);
g.fillStyle = "#666666";
g.font = `22px ${SANS}`;
g.fillText("Test footage is synthetic: the flat figure stands in for a person, the orange dot is the logo.", PAD, 104);

const cols = [
  { img: a, label: "Claude Code alone", notes: ["Captions: one small line", `covers ${pct(plainRun).toFixed(0)}% of the frame`] },
  { img: b, label: "Claude Code + vid", notes: ["Captions: two large lines, spoken word highlighted", `covers ${pct(vidRun).toFixed(0)}% of the frame`] },
];
cols.forEach((col, i) => {
  const x = PAD + i * (FW + GAP);
  g.fillStyle = "#191919";
  g.font = `600 26px ${SANS}`;
  g.fillText(col.label, x, TOP + 26);
  const y = TOP + 48;
  g.save();
  g.beginPath();
  g.roundRect(x, y, FW, FH, 14);
  g.clip();
  g.drawImage(col.img, x, y, FW, FH);
  g.restore();
  g.fillStyle = "#191919";
  g.font = `22px ${SANS}`;
  col.notes.forEach((n, j) => {
    g.fillStyle = j === 0 ? "#191919" : "#666666";
    g.fillText(n, x, y + FH + 44 + j * 34);
  });
});

await Bun.write(join(import.meta.dir, "frames.png"), await c.encode("png"));
console.log(JSON.stringify({ ok: true, out: "benchmarks/frames.png", plainRun, vidRun, at }));
