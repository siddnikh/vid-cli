// Measures every generated sound effect, since nobody can listen in CI.
// Run: VID_HOME="${TMPDIR:-/tmp}/vid-test-home" bun scripts/test-sfx.ts
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CATEGORIES, CATEGORY_INFO, SFX, SFX_DIR, sfxPath, sfxRef } from "../src/lib/sfx";
import { renderWav } from "../src/lib/sfx/render";
import { decodeWav } from "../src/lib/sfx/wav";
import { PROJECTS_DIR, ROOT, run } from "../src/lib/utils";

const failures: string[] = [];
const fail = (msg: string) => failures.push(msg);
const check = (cond: unknown, msg: string) => {
  if (!cond) fail(msg);
};

async function vid(args: string[], expectOk = true) {
  const proc = Bun.spawn(["bun", join(ROOT, "src/cli.ts"), ...args], { stdout: "pipe", stderr: "pipe", env: process.env });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  let json: any;
  try {
    json = JSON.parse(out);
  } catch {
    throw new Error(`vid ${args.join(" ")} did not print JSON:\n${out}\n${err}`);
  }
  if (expectOk && !json.ok) throw new Error(`vid ${args.join(" ")} failed: ${json.error}\nhint: ${json.hint}`);
  if (!expectOk && json.ok) throw new Error(`vid ${args.join(" ")} should have failed`);
  return json;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s[Math.floor((s.length - 1) / 2)]! + s[Math.ceil((s.length - 1) / 2)]!) / 2 : NaN;
};
const dbOf = (x: number) => 20 * Math.log10(Math.max(x, 1e-12));

// ---------------------------------------------------------------- analysis helpers

function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len)
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
        const a = i + k, b = i + k + len / 2;
        const xr = re[b]! * wr - im[b]! * wi, xi = re[b]! * wi + im[b]! * wr;
        re[b] = re[a]! - xr; im[b] = im[a]! - xi;
        re[a] = re[a]! + xr; im[a] = im[a]! + xi;
      }
  }
}

/** Energy-weighted spectral centroid (Hz) and spectral flatness (0 tonal .. 1 white noise). */
function spectrum(x: Float32Array, rate: number) {
  const N = 2048, hop = 1024;
  let cNum = 0, wSum = 0, flatSum = 0;
  const win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1)));
  for (let s = 0; s < Math.max(1, x.length - N + 1); s += hop) {
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) re[i] = (x[s + i] ?? 0) * win[i]!;
    fft(re, im);
    let e = 0, fe = 0, maxP = 0;
    const bins = N / 2;
    const power = new Float64Array(bins);
    for (let k = 1; k < bins; k++) {
      const p = re[k]! * re[k]! + im[k]! * im[k]! + 1e-12;
      power[k] = p;
      e += p;
      fe += p * ((k * rate) / N);
      maxP = Math.max(maxP, p);
    }
    if (e < 1e-8) continue;
    // Local flatness: inside each 16-bin band (about 375 Hz) noise is flat (about 0.56 for a periodogram) and a tone is
    // a spike (near 0), whatever the overall spectral tilt. Bands within 60 dB of the loudest bin, weighted by energy.
    const B = 16;
    let flatNum = 0, flatDen = 0;
    for (let k0 = 1; k0 + B <= bins; k0 += B) {
      let logSum = 0, linSum = 0, top = 0;
      for (let k = k0; k < k0 + B; k++) {
        logSum += Math.log(power[k]!);
        linSum += power[k]!;
        top = Math.max(top, power[k]!);
      }
      if (top < maxP * 1e-6) continue;
      flatNum += (Math.exp(logSum / B) / (linSum / B)) * linSum;
      flatDen += linSum;
    }
    const flat = flatDen ? flatNum / flatDen : 0;
    cNum += fe;
    wSum += e;
    flatSum += flat * e;
  }
  return { centroid: wSum ? cNum / wSum : 0, flatness: wSum ? flatSum / wSum : 1 };
}

function rmsWindows(x: Float32Array, size: number) {
  const out: number[] = [];
  for (let i = 0; i + size <= x.length; i += size) {
    let s = 0;
    for (let j = i; j < i + size; j++) s += x[j]! * x[j]!;
    out.push(Math.sqrt(s / size));
  }
  return out;
}

function rms(x: Float32Array, from = 0, to = x.length) {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i]! * x[i]!;
  return Math.sqrt(s / Math.max(1, to - from));
}

async function ebur128(path: string, duration: number) {
  // Integrated loudness needs at least one 400 ms block; sounds under 1 s are looped (not padded with silence,
  // which would dilute them) so the reading is the sound's own average loudness, as the generator defines it.
  const loops = duration < 1 ? Math.ceil(3 / duration) : 0;
  const res = await run(["ffmpeg", "-hide_banner", "-nostats", "-nostdin", ...(loops ? ["-stream_loop", String(loops)] : []), "-i", path, "-af", "ebur128=peak=true", "-f", "null", "-"]);
  const summary = res.stderr.slice(res.stderr.lastIndexOf("Summary:"));
  const num = (re: RegExp) => {
    const m = summary.match(re)?.[1];
    return m === undefined ? NaN : m === "-inf" ? -Infinity : Number(m);
  };
  return { lufs: num(/I:\s+(-?[\d.]+|-inf)\s+LUFS/), truePeak: num(/Peak:\s+(-?[\d.]+|-inf)\s+dBFS/) };
}

async function ffprobeDuration(path: string) {
  const res = await run(["ffprobe", "-v", "error", "-show_entries", "stream=duration,sample_rate", "-of", "json", path]);
  const s = JSON.parse(res.stdout.toString()).streams[0];
  return { duration: Number(s.duration), rate: Number(s.sample_rate) };
}

// ---------------------------------------------------------------- 1. catalog

console.log("== catalog");
const ids = SFX.map((d) => d.id);
check(SFX.length >= 100, `only ${SFX.length} sounds (need at least 100)`);
check(new Set(ids).size === ids.length, `duplicate ids: ${ids.filter((id, i) => ids.indexOf(id) !== i).join(", ")}`);
for (const d of SFX) {
  check(/^[a-z0-9]+(-[a-z0-9]+)*$/.test(d.id), `${d.id}: id is not kebab-case`);
  const [lo, hi] = CATEGORY_INFO[d.category].range;
  check(d.duration >= lo && d.duration <= hi, `${d.id}: duration ${d.duration}s outside the ${d.category} range ${lo}-${hi}s`);
  check(d.loopable === (d.category === "ambience"), `${d.id}: loopable must be set exactly on ambience beds`);
  if (d.loopable) check(d.volume > 0 && d.volume < 0.5, `${d.id}: bed volume ${d.volume} should be under 0.5`);
  else check(d.volume >= 0.5 && d.volume <= 0.8, `${d.id}: effect volume ${d.volume} outside 0.5-0.8`);
  check(d.tags.length >= 4 && d.useWhen.length > 10 && d.name, `${d.id}: needs a name, 4+ tags and a useWhen`);
  check(d.peakAt >= 0 && d.peakAt <= d.duration, `${d.id}: peakAt ${d.peakAt} outside the sound`);
}
for (const c of CATEGORIES) check(SFX.filter((d) => d.category === c).length >= 10, `category ${c} has fewer than 10 sounds`);
console.log(`${SFX.length} sounds in ${CATEGORIES.length} categories`);

// ---------------------------------------------------------------- 2. install (fresh, then idempotent)

console.log("== install");
rmSync(SFX_DIR, { recursive: true, force: true });
const first = await vid(["sfx", "install"]);
check(first.written === SFX.length && first.skipped === 0, `first install wrote ${first.written}, skipped ${first.skipped} (expected ${SFX.length}, 0)`);
const second = await vid(["sfx", "install"]);
check(second.written === 0 && second.skipped === SFX.length, `second install wrote ${second.written} (expected 0: install must not overwrite)`);
console.log(`installed ${first.written} files in ${first.seconds}s; second run wrote ${second.written}`);
for (const d of SFX) check(existsSync(sfxPath(d)), `${d.id}: missing at ${sfxPath(d)}`);

const assetsStarted = performance.now();
const assets = await vid(["assets", "--type", "audio"]);
const assetSeconds = (performance.now() - assetsStarted) / 1000;
const listedAssets = new Map((assets.assets as { ref: string; duration?: number }[]).map((a) => [a.ref, a.duration]));
for (const d of SFX) {
  const dur = listedAssets.get(sfxRef(d));
  if (!listedAssets.has(sfxRef(d))) fail(`vid assets --type audio does not list ${sfxRef(d)}`);
  else check(dur !== undefined && Math.abs(dur - d.duration) <= d.duration * 0.02 + 0.01, `vid assets reports ${sfxRef(d)} as ${dur}s, catalog says ${d.duration}s`);
}
console.log(`vid assets --type audio listed ${listedAssets.size} files in ${assetSeconds.toFixed(1)}s`);

// Determinism: rendering again gives the same bytes as the installed file.
for (const id of ["glitch-long", "magic-sparkle", "rain-light"]) {
  const d = SFX.find((x) => x.id === id)!;
  const again = renderWav(d);
  const disk = new Uint8Array(readFileSync(sfxPath(d)));
  check(again.length === disk.length && again.every((b, i) => b === disk[i]), `${id}: rendering is not deterministic`);
}

// ---------------------------------------------------------------- 3. per-sound measurements

console.log("== measuring every sound");
type M = { id: string; category: string; duration: number; lufs: number; tp: number; centroid: number; flatness: number; peakPos: number; env: number[]; steadiness: number; roughness: number; crest: number };
const measured: M[] = [];
const peakLimited: string[] = [];

for (const d of SFX) {
  const path = sfxPath(d);
  const { rate, channels } = decodeWav(new Uint8Array(readFileSync(path)));
  const n = channels[0]!.length;
  const mono = new Float32Array(n);
  for (const c of channels) for (let i = 0; i < n; i++) mono[i] = mono[i]! + c[i]! / channels.length;
  const probe = await ffprobeDuration(path);
  const { lufs, truePeak: tp } = await ebur128(path, d.duration);

  check(rate === 48000 && probe.rate === 48000, `${d.id}: sample rate ${rate}/${probe.rate}, expected 48000`);
  check(Math.abs(probe.duration - d.duration) <= d.duration * 0.02, `${d.id}: duration ${probe.duration}s vs catalog ${d.duration}s (more than 2% off)`);
  const level = dbOf(rms(mono));
  check(Number.isFinite(lufs) && lufs > -50 && level > -60, `${d.id}: silent or nearly (I ${lufs} LUFS, RMS ${level.toFixed(1)} dBFS)`);
  check(Number.isFinite(tp) && tp <= -1.0, `${d.id}: true peak ${tp} dBTP is above -1`);
  for (const [ci, c] of channels.entries()) {
    let mean = 0;
    for (let i = 0; i < n; i++) mean += c[i]!;
    mean /= n;
    check(Math.abs(mean) <= 0.001, `${d.id}: DC offset ${mean.toExponential(2)} on channel ${ci}`);
  }
  const [wLo, wHi] = CATEGORY_INFO[d.category].window;
  check(lufs >= wLo && lufs <= wHi, `${d.id}: loudness ${lufs} LUFS outside the ${d.category} window ${wLo}..${wHi}`);
  if (lufs < CATEGORY_INFO[d.category].lufs - 1) peakLimited.push(`${d.id} (${lufs})`);

  const w20 = rmsWindows(mono, Math.round(rate * 0.02));
  const maxW = Math.max(...w20);
  const peakPos = w20.length ? (w20.indexOf(maxW) * 0.02) / d.duration : 0;
  const bins = 16;
  const env = Array.from({ length: bins }, (_, b) => rms(mono, Math.floor((b * n) / bins), Math.floor(((b + 1) * n) / bins)));
  const envMax = Math.max(...env, 1e-9);
  const w400 = rmsWindows(mono, Math.round(rate * 0.4)).map(dbOf);
  const meanW = w400.reduce((a, b) => a + b, 0) / Math.max(1, w400.length);
  const steadiness = w400.length > 1 ? Math.sqrt(w400.reduce((a, b) => a + (b - meanW) ** 2, 0) / w400.length) : NaN;
  const w10 = rmsWindows(mono, Math.round(rate * 0.01)).map(dbOf).filter((v) => v > dbOf(maxW) - 40);
  const roughness = w10.length > 1 ? w10.slice(1).reduce((a, v, i) => a + Math.abs(v - w10[i]!), 0) / (w10.length - 1) : 0;
  let peakAbs = 0;
  for (let i = 0; i < n; i++) peakAbs = Math.max(peakAbs, Math.abs(mono[i]!));
  const { centroid, flatness } = spectrum(mono, rate);
  measured.push({ id: d.id, category: d.category, duration: d.duration, lufs, tp, centroid, flatness, peakPos, env: env.map((e) => e / envMax), steadiness, roughness, crest: dbOf(peakAbs) - dbOf(rms(mono)) });

  if (d.loopable) {
    // Seam: a discontinuity shows up as a spike in the second difference (curvature) across the wrap.
    // It must look like any other point in the file: at or below the file's own 99th percentile.
    const curv: number[] = [];
    let seam = 0;
    for (const c of channels) {
      for (let i = 2; i < n; i += 7) curv.push(Math.abs(c[i]! - 2 * c[i - 1]! + c[i - 2]!));
      seam = Math.max(seam, Math.abs(c[0]! - 2 * c[n - 1]! + c[n - 2]!), Math.abs(c[1]! - 2 * c[0]! + c[n - 1]!));
    }
    curv.sort((a, b) => a - b);
    const p99 = curv[Math.floor(curv.length * 0.99)]!;
    check(seam <= p99, `${d.id}: loop seam curvature ${seam.toFixed(5)} above the file's 99th percentile ${p99.toFixed(5)}`);
    const win = Math.round(rate * 0.2);
    const seamDiff = Math.abs(dbOf(rms(mono, n - win, n)) - dbOf(rms(mono, 0, win)));
    const w200 = rmsWindows(mono, win).map(dbOf);
    const diffs = w200.slice(1).map((v, i) => Math.abs(v - w200[i]!)).sort((a, b) => a - b);
    const p95 = diffs[Math.floor(diffs.length * 0.95)] ?? 0;
    check(seamDiff <= Math.max(1.5, p95), `${d.id}: level jumps ${seamDiff.toFixed(2)} dB across the loop seam (inside the file adjacent windows differ up to ${p95.toFixed(2)} dB)`);
    check(steadiness <= 3, `${d.id}: bed is not steady (400 ms level spread ${steadiness.toFixed(2)} dB)`);
  } else if (d.peakAt < d.duration * 0.7) {
    // Nothing should be cut off: the tail must have decayed well below the loudest moment.
    const tailN = Math.max(Math.round(rate * 0.01), Math.round(n * 0.05));
    const tail = dbOf(rms(mono, n - tailN, n));
    check(tail <= dbOf(maxW) - 30, `${d.id}: tail ${tail.toFixed(1)} dB is less than 30 dB under the peak ${dbOf(maxW).toFixed(1)} dB (cut off?)`);
  }
  // Risers rise and downers fall.
  if (d.category === "riser") {
    const q = Math.floor(n / 4);
    const firstQ = dbOf(rms(mono, 0, q)), lastQ = dbOf(rms(mono, n - q, n));
    if (d.peakAt >= d.duration * 0.9) check(lastQ - firstQ >= 6, `${d.id}: riser's last quarter is only ${(lastQ - firstQ).toFixed(1)} dB louder than its first`);
    else check(firstQ - lastQ >= 6, `${d.id}: downer's first quarter is only ${(firstQ - lastQ).toFixed(1)} dB louder than its last`);
  }
  if (d.category === "impact") check(peakPos <= 0.1, `${d.id}: impact peaks at ${(peakPos * 100).toFixed(0)}% of its length (should hit in the first 10%)`);
}

// ---------------------------------------------------------------- 4. categories are measurably different

console.log("== category character");
const by = (c: string) => measured.filter((m) => m.category === c);
const stat = (c: string, k: keyof M) => median(by(c).map((m) => m[k] as number));
console.log("category    n   dur(s)        centroid Hz (median, range)   flatness  peakPos  roughness  steadiness  LUFS median");
for (const c of CATEGORIES) {
  const ms = by(c);
  const cents = ms.map((m) => m.centroid);
  console.log(
    `${c.padEnd(11)} ${String(ms.length).padStart(2)}  ${Math.min(...ms.map((m) => m.duration))}-${Math.max(...ms.map((m) => m.duration))}`.padEnd(30) +
      `${Math.round(median(cents))} (${Math.round(Math.min(...cents))}-${Math.round(Math.max(...cents))})`.padEnd(30) +
      `${stat(c, "flatness").toFixed(3)}     ${stat(c, "peakPos").toFixed(2)}     ${stat(c, "roughness").toFixed(2)}       ${c === "ambience" ? stat(c, "steadiness").toFixed(2) : "-"}         ${stat(c, "lufs").toFixed(1)}`,
  );
}
const flatOf = (id: string) => measured.find((m) => m.id === id)!.flatness;
console.log(`bed flatness: rain-light ${flatOf("rain-light").toFixed(3)}, wind-soft ${flatOf("wind-soft").toFixed(3)}, room-tone ${flatOf("room-tone").toFixed(3)}, drone-pad-warm ${flatOf("drone-pad-warm").toFixed(3)}, hum-electrical ${flatOf("hum-electrical").toFixed(3)}`);
check(Math.min(flatOf("rain-light"), flatOf("wind-soft"), flatOf("rain-heavy")) > 2 * Math.max(flatOf("drone-pad-warm"), flatOf("hum-electrical")), "noise beds (rain, wind) should measure far noisier than tonal beds (drone, hum): the flatness metric is not discriminating");
const cImpact = stat("impact", "centroid");
check(cImpact < stat("ui", "centroid") && cImpact < stat("transition", "centroid") && cImpact < stat("glitch", "centroid"), "impacts should have a lower median centroid than UI, transitions and glitch");
check(stat("ui", "centroid") >= 1500, `UI median centroid ${Math.round(stat("ui", "centroid"))} Hz should be at least 1500 Hz`);
check(by("ui").every((m) => m.duration <= 0.5), "UI sounds must be 0.5 s or shorter");
check(stat("cartoon", "flatness") <= stat("transition", "flatness") * 0.5, "cartoon sounds should be far more tonal (lower flatness) than whooshes");
check(stat("stinger", "flatness") <= stat("transition", "flatness") * 0.5, "stingers should be far more tonal than whooshes");
check(stat("glitch", "roughness") > stat("transition", "roughness") * 1.5, "glitch sounds should be choppier than whooshes (10 ms level roughness)");
check(stat("riser", "peakPos") > 0.5 && stat("impact", "peakPos") < 0.1, "risers should peak late and impacts early");
check(stat("ambience", "crest") < median(measured.filter((m) => m.category !== "ambience").map((m) => m.crest)), "beds should have a lower crest factor than one-shots");

// No near-duplicates anywhere in the library.
const corr = (a: number[], b: number[]) => {
  const ma = a.reduce((x, y) => x + y, 0) / a.length, mb = b.reduce((x, y) => x + y, 0) / b.length;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i]! - ma) * (b[i]! - mb);
    da += (a[i]! - ma) ** 2;
    db += (b[i]! - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 1;
};
let dupes = 0;
for (let i = 0; i < measured.length; i++)
  for (let j = i + 1; j < measured.length; j++) {
    const a = measured[i]!, b = measured[j]!;
    const close =
      Math.abs(a.duration - b.duration) <= 0.05 * Math.max(a.duration, b.duration) &&
      Math.abs(a.centroid - b.centroid) <= 0.08 * Math.max(a.centroid, b.centroid) &&
      Math.abs(a.flatness - b.flatness) <= 0.05 &&
      corr(a.env, b.env) > 0.97;
    if (close) {
      dupes++;
      fail(`${a.id} and ${b.id} measure as near-duplicates (duration, centroid, flatness and envelope all match)`);
    }
  }
console.log(`pairwise near-duplicate check: ${dupes} pairs flagged out of ${(measured.length * (measured.length - 1)) / 2}`);

// ---------------------------------------------------------------- 5. find

console.log("== find");
const intents: [string, string][] = [
  ["background swap", "whoosh-medium"],
  ["money coming in", "coin"],
  ["epic fail", "fail-trombone"],
  ["typing on a keyboard", "typing-burst"],
  ["rain ambience bed", "rain-light"],
  ["new message notification", "ui-ding-notify"],
  ["glitch cut", "glitch-short"],
  ["cartoon bounce", "boing"],
  ["big dramatic boom", "boom-cinematic"],
  ["suspense build before the reveal", "tension-build-4s"],
];
for (const [intent, expect] of intents) {
  const r = await vid(["sfx", "find", intent, "--count", "3"]);
  const got = (r.results as { id: string }[]).map((x) => x.id);
  check(got.includes(expect), `find "${intent}": expected ${expect} in the top 3, got ${got.join(", ")}`);
}
const short = await vid(["sfx", "find", "whoosh", "--max", "0.5", "--count", "10"]);
check((short.results as { duration: number }[]).every((x) => x.duration <= 0.5) && short.count > 0, "find --max did not filter by duration");
const listed = await vid(["sfx", "list", "--category", "riser", "--min", "3"]);
check(listed.count > 0 && (listed.sounds as { category: string; duration: number }[]).every((s) => s.category === "riser" && s.duration >= 3), "list --category/--min did not filter");
await vid(["sfx", "find", ""], false);
await vid(["sfx", "list", "--category", "nope"], false);

// ---------------------------------------------------------------- 6. sfx add on a temp project

console.log("== sfx add");
const PROJECT = "test-sfx-add";
const dir = join(PROJECTS_DIR, PROJECT);
rmSync(dir, { recursive: true, force: true });
mkdirSync(join(dir, "media"), { recursive: true });
Bun.spawnSync(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=180x320:rate=30:duration=8", "-pix_fmt", "yuv420p", join(dir, "media/take1.mp4")]);
const w = (text: string, start: number, end: number) => ({ text, start, end });
const words = [
  w("So", 0.6, 0.8), w("this", 0.8, 1.0), w("is", 1.0, 1.1), w("fine,", 1.1, 1.5),
  w("skipped", 2.2, 2.6),
  w("my", 3.1, 3.3), w("laptop", 3.3, 3.8), w("is", 3.8, 3.9), w("overheating.", 3.9, 4.6), w("boom", 5.0, 5.4),
];
await Bun.write(join(dir, "media/take1.transcript.json"), JSON.stringify({ provider: "test", duration: 8, text: words.map((x) => x.text).join(" "), words, createdAt: new Date().toISOString(), seconds: 0 }));
const file = join(dir, "project.json");
await Bun.write(file, JSON.stringify({
  name: PROJECT, format: "vertical", fps: 30,
  layers: [
    { type: "color", id: "bg", color: "#1d3557" },
    { type: "subject", id: "me", src: "media/take1.mp4", clips: [{ in: 0.5, out: 2 }, { in: 3, out: 6 }] },
  ],
  audio: [],
}, null, 2) + "\n");
// Timeline: clip 1 maps source 0.5-2 to 0-1.5; clip 2 maps source 3-6 to 1.5-4.5.

try {
  rmSync(sfxPath(SFX.find((d) => d.id === "boom-short")!), { force: true });
  const hit = await vid(["sfx", "add", PROJECT, "boom-short", "--word", "boom"]);
  check(hit.added && hit.audio.start === 3.5, `--word boom should land at 3.5 s, got ${hit.audio?.start}`);
  check(hit.generated === true && existsSync(sfxPath(SFX.find((d) => d.id === "boom-short")!)), "sfx add should install a missing sound");
  check(hit.audio.src === "@lib/sfx/impact/boom-short.wav" && hit.audio.volume === 0.7, "sfx add wrote the wrong src or volume");

  const wh = await vid(["sfx", "add", PROJECT, "whoosh-medium", "--at", "3"]);
  check(wh.audio.start === 2.6, `a whoosh should be placed so its peak (0.4 s in) lands on --at 3: start 2.6, got ${wh.audio.start}`);

  const rise = await vid(["sfx", "add", PROJECT, "noise-riser-2s", "--at", "1", "--volume", "0.5"]);
  check(rise.audio.start === 0 && rise.audio.in === 1 && rise.audio.volume === 0.5 && rise.warnings?.length, "a riser landing at 1 s should start at 0 with in 1 and warn");

  const bed = await vid(["sfx", "add", PROJECT, "room-tone", "--at", "0", "--name", "bed"]);
  check(bed.audio.id === "sfx-bed" && bed.audio.loop === true && bed.audio.fadeIn === 1 && bed.audio.fadeOut === 2, "a bed should loop with fades");

  const again = await vid(["sfx", "add", PROJECT, "boom-short", "--at", "4"]);
  check(again.audio.id === "sfx-boom-short-2", `a second copy needs a unique id, got ${again.audio.id}`);

  const multi = await vid(["sfx", "add", PROJECT, "ui-pop-bubble", "--word", "is"]);
  check(multi.added === false && multi.occurrences.length === 2 && multi.next.length === 2, "a word spoken twice should list occurrences and write nothing");

  const before = readFileSync(file, "utf8");
  await vid(["sfx", "add", PROJECT, "ui-pop-bubble", "--word", "skipped"], false);
  await vid(["sfx", "add", PROJECT, "ui-pop-bubble", "--at", "99"], false);
  await vid(["sfx", "add", PROJECT, "not-a-sound", "--at", "1"], false);
  await vid(["sfx", "add", PROJECT, "ui-pop-bubble"], false);
  // Landing after the end (the whoosh would start at 4.4 s inside the 4.5 s timeline, but peak at 4.8 s).
  await vid(["sfx", "add", PROJECT, "whoosh-medium", "--at", "4.8"], false);
  // A riser landing at 0 would be trimmed to nothing.
  await vid(["sfx", "add", PROJECT, "noise-riser-2s", "--at", "0"], false);
  check(readFileSync(file, "utf8") === before, "failed adds must leave project.json byte-identical");

  const project = JSON.parse(readFileSync(file, "utf8"));
  check(project.audio.length === 5, `expected 5 audio tracks, got ${project.audio.length}`);
  check(project.audio.every((a: Record<string, unknown>) => !("duck" in a)), "sfx add must never write duck");
  const validated = await vid(["validate", PROJECT]);
  check(validated.ok, "vid validate failed after sfx add");
  const pv = await vid(["sfx", "preview", "coin"]);
  check(existsSync(pv.path), "sfx preview did not return an existing path");
} catch (e) {
  fail(`sfx add: ${(e as Error).message}`);
} finally {
  if (process.env.KEEP_SFX_TEST !== "1") rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------- report

const counts = CATEGORIES.map((c) => `${c} ${by(c).length}`).join(", ");
const durs = SFX.map((d) => d.duration);
console.log(`\n${SFX.length} sounds (${counts}); durations ${Math.min(...durs)}-${Math.max(...durs)} s`);
console.log(`true peak max ${Math.max(...measured.map((m) => m.tp)).toFixed(2)} dBTP; loudness ${Math.min(...measured.map((m) => m.lufs))}..${Math.max(...measured.map((m) => m.lufs))} LUFS`);
if (peakLimited.length) console.log(`quieter than the category target because the true-peak ceiling came first (${peakLimited.length}): ${peakLimited.join(", ")}`);
if (failures.length) {
  console.log(`\nFAILED (${failures.length}):\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("\nPASS test-sfx");
