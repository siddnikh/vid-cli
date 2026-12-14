import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { renderCaptions } from "../src/lib/captions";
import { resolveFont } from "../src/lib/fonts";
import { Layer, TEXT_PRESETS, type CaptionsLayer, type TextLayer } from "../src/lib/schema";
import { renderText, resolveStyle } from "../src/lib/text";
import { PROJECTS_DIR, ROOT } from "../src/lib/utils";

const keep = process.argv.includes("--keep");
const work = mkdtempSync(join(tmpdir(), "vid-text-"));
const PROJECTS = ["test-text", "test-text-anim"];
for (const p of PROJECTS) rmSync(join(PROJECTS_DIR, p), { recursive: true, force: true });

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
  const seconds = (performance.now() - started) / 1000;
  console.log(`ok  vid ${args.join(" ")}  (${seconds.toFixed(1)}s)`);
  return { ...json, wallSeconds: Number(seconds.toFixed(2)) };
}

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(`assertion failed: ${msg}`);
  console.log(`  pass  ${msg}`);
}

type Pixels = { w: number; h: number; d: Uint8ClampedArray };
async function pixels(path: string): Promise<Pixels> {
  const img = await loadImage(await Bun.file(path).bytes());
  const c = createCanvas(img.width, img.height);
  const g = c.getContext("2d");
  g.drawImage(img, 0, 0);
  return { w: img.width, h: img.height, d: g.getImageData(0, 0, img.width, img.height).data };
}

type Stats = { n: number; cx: number; cy: number; minX: number; maxX: number; minY: number; maxY: number };
function stats(p: Pixels, test: (r: number, g: number, b: number, a: number) => boolean, box = { x0: 0, y0: 0, x1: p.w, y1: p.h }): Stats {
  const s = { n: 0, cx: 0, cy: 0, minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (let y = Math.max(0, box.y0); y < Math.min(p.h, box.y1); y++) {
    for (let x = Math.max(0, box.x0); x < Math.min(p.w, box.x1); x++) {
      const i = (y * p.w + x) * 4;
      if (!test(p.d[i]!, p.d[i + 1]!, p.d[i + 2]!, p.d[i + 3]!)) continue;
      s.n++;
      s.cx += x;
      s.cy += y;
      s.minX = Math.min(s.minX, x);
      s.maxX = Math.max(s.maxX, x);
      s.minY = Math.min(s.minY, y);
      s.maxY = Math.max(s.maxY, y);
    }
  }
  if (s.n) {
    s.cx /= s.n;
    s.cy /= s.n;
  }
  return s;
}
const white = (r: number, g: number, b: number, a = 255) => a > 200 && r > 225 && g > 225 && b > 225;
const yellow = (r: number, g: number, b: number, a = 255) => a > 60 && r > 150 && g > 110 && b < 0.55 * g;
const red = (r: number, g: number, b: number, a = 255) => a > 200 && r > 200 && g < 60 && b < 60;

const T = (o: Record<string, unknown>) => Layer.parse({ type: "text", id: "t", text: "x", ...o }) as TextLayer;
const W = 1080;
const H = 1920;

try {
  console.log("unit: presets and overrides");
  const plain = resolveStyle(T({}), true);
  assert(plain.size === 0.05 && plain.y === 0.15 && plain.outline === 0.004 && plain.anchor === "center" && !plain.background && plain.animateIn === "none", "no preset resolves to the old defaults");
  const title = resolveStyle(T({ preset: "title" }), true);
  const titleBig = resolveStyle(T({ preset: "title", size: 0.07, shadow: false, animateIn: "none" }), true);
  assert(title.animateIn === "pop" && title.uppercase && title.shadow, "title preset fills animation, case and shadow");
  assert(titleBig.size === 0.07 && !titleBig.shadow && titleBig.animateIn === "none" && titleBig.uppercase, "explicit fields win over the preset; false turns an effect off");
  const lt = resolveStyle(T({ preset: "lower-third" }), true);
  assert(lt.x >= 0.06 && lt.y <= 0.75 && lt.anchor === "bottom-left", `vertical lower-third inside the safe zone (x ${lt.x}, y ${lt.y})`);
  const ltNoBox = resolveStyle(T({ preset: "lower-third", background: "none" }), true);
  assert(!ltNoBox.background && !ltNoBox.accentBar, '"background": "none" removes the box and accent bar');
  for (const p of TEXT_PRESETS) {
    const v = resolveStyle(T({ preset: p }), true);
    assert(v.size >= 0.035 && v.x >= 0.06 && v.x <= 0.94 && v.y >= 0.1 && v.y <= 0.75, `${p}: vertical defaults obey size >= 0.035 and the safe zone (size ${v.size}, y ${v.y})`);
  }

  console.log("unit: fonts by name");
  for (const name of ["Arial Black", "Helvetica Neue Bold", "SF Pro Display Bold"]) {
    const f = resolveFont(name);
    assert(f.family && f.weight >= 700, `"${name}" -> family ${f.family.startsWith("vidfont-") ? f.path : f.family}, weight ${f.weight}`);
  }
  let hint = "";
  try {
    resolveFont("Helvetca Nue Bld");
  } catch (e) {
    hint = (e as { hint?: string }).hint ?? "";
  }
  assert(hint.includes("Helvetica Neue Bold"), `unknown font lists the closest names: ${hint}`);
  const fonts = vid("fonts", "arial");
  assert(fonts.ok && fonts.fonts.some((f: any) => f.name === "Arial Black" && f.path.endsWith(".ttf")), `vid fonts arial lists ${fonts.count} fonts incl. Arial Black`);

  console.log("unit: effects on rendered PNGs");
  const cache = join(work, "cache");
  const neonOn = await renderText(T({ preset: "neon", text: "Open late", animateIn: "none", animateOut: "none" }), W, H, cache);
  const neonOff = await renderText(T({ preset: "neon", text: "Open late", animateIn: "none", animateOut: "none", glow: false }), W, H, cache);
  const on = await pixels(neonOn.path);
  const off = await pixels(neonOff.path);
  const glyph = stats(off, (_r, _g, _b, a) => a > 0);
  let halo = 0;
  for (let y = 0; y < on.h; y++) {
    for (let x = 0; x < on.w; x++) {
      const i = (y * on.w + x) * 4;
      const fx = x + neonOn.x - neonOff.x;
      const fy = y + neonOn.y - neonOff.y;
      const inside = fx >= 0 && fy >= 0 && fx < off.w && fy < off.h && off.d[(fy * off.w + fx) * 4 + 3]! > 0;
      if (!inside && yellow(on.d[i]!, on.d[i + 1]!, on.d[i + 2]!, on.d[i + 3]!)) halo++;
    }
  }
  assert(glyph.n > 1000 && halo > glyph.n * 0.5, `glow: ${halo} accent halo pixels outside the ${glyph.n} glyph pixels`);
  assert(neonOn.w > neonOff.w + 40 && neonOn.h > neonOff.h + 40, `glow canvas padded so the halo is not clipped (${neonOn.w}x${neonOn.h} vs ${neonOff.w}x${neonOff.h})`);
  const edge = stats(on, (_r, _g, _b, a) => a > 8, { x0: 0, y0: 0, x1: on.w, y1: 2 });
  assert(edge.n === 0, "glow fades out before the canvas edge");

  const sh = await renderText(
    T({ text: "SHADOW", size: 0.06, outline: 0, shadow: { color: "#ff0000", blur: 0, x: 0.12, y: 0.12, opacity: 1 } }),
    W, H, cache,
  );
  const shp = await pixels(sh.path);
  const sWhite = stats(shp, white);
  const sRed = stats(shp, red);
  const px = Math.round(0.06 * H);
  assert(sRed.n > 500, `shadow drawn (${sRed.n} red pixels)`);
  assert(Math.abs(sRed.maxX - sWhite.maxX - 0.12 * px) <= 3 && Math.abs(sRed.maxY - sWhite.maxY - 0.12 * px) <= 3, `shadow offset ${sRed.maxX - sWhite.maxX},${sRed.maxY - sWhite.maxY}px = 0.12 x ${px}px text`);

  const hl = await renderText(T({ text: "make it free!", size: 0.06, highlight: { words: ["FREE"] } }), W, H, cache);
  const hlp = await pixels(hl.path);
  const hlY = stats(hlp, yellow);
  const hlW = stats(hlp, white);
  assert(hlY.n > 800 && hlY.minX > hlW.maxX - 5, `highlight colours only the last word (yellow x ${hlY.minX}-${hlY.maxX}, white x ${hlW.minX}-${hlW.maxX})`);
  const phrase = await renderText(T({ text: "green screen in 60 seconds", size: 0.05, highlight: { words: ["60 seconds"], color: "#ff0000" } }), W, H, cache);
  const ph = stats(await pixels(phrase.path), red);
  assert(ph.n > 800, "highlight phrases spanning two words");

  const compat = T({ text: "Green screen test", y: 0.3, background: "#000000" });
  const c = await renderText(compat, W, H, cache);
  const cp = await pixels(c.path);
  const box = stats(cp, (r, g, b, a) => a > 250 && r < 10 && g < 10 && b < 10);
  const boxX = c.x + box.minX;
  const boxW = box.maxX - box.minX + 1;
  const boxH = box.maxY - box.minY + 1;
  assert(Math.abs(boxX - Math.round(0.5 * W - boxW / 2)) <= 1 && Math.abs(c.y + box.minY - Math.round(0.3 * H - boxH / 2)) <= 1, `layer without preset lands where it did before effects padding (box at ${boxX},${c.y + box.minY})`);

  console.log("unit: presets stacked at default positions");
  const stack = [
    T({ preset: "label", text: "Step 2" }),
    T({ preset: "title", text: "How to light a green screen at home for cheap", subtext: "Two lamps, one sheet, no spill on your hair." }),
    T({ preset: "lower-third", text: "Siddharth Nikhil", subtext: "Founder, vid" }),
  ];
  const boxes = [];
  for (const l of stack) {
    const r = await renderText(l, W, H, join(work, "stack"));
    const o = stats(await pixels(r.path), (_r, _g, _b, a) => a > 200);
    boxes.push({ id: l.preset!, lines: r.lines, x0: r.x + o.minX, x1: r.x + o.maxX, y0: r.y + o.minY, y1: r.y + o.maxY });
  }
  assert(boxes[1]!.lines >= 4, `title wraps to several lines plus its subtext (${boxes[1]!.lines} lines)`);
  for (const b of boxes) assert(b.y0 >= 0.1 * H && b.y1 <= 0.75 * H && b.x0 >= 0.06 * W - 1 && b.x1 <= 0.94 * W, `${b.id}: inside the vertical safe zone (y ${(b.y0 / H).toFixed(3)}-${(b.y1 / H).toFixed(3)})`);
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]!;
      const b = boxes[j]!;
      assert(a.y1 < b.y0 || b.y1 < a.y0 || a.x1 < b.x0 || b.x1 < a.x0, `${a.id} and ${b.id} do not overlap at default positions`);
    }

  console.log("unit: animation frames");
  const anim = await renderText(T({ preset: "title", text: "Five second title", animateOut: "slide-left" }), W, H, join(work, "anim"), { fps: 30, duration: 5 });
  const dir = join(work, "anim", "text");
  const pngs = readdirSync(dir).filter((f) => f.endsWith(".png"));
  const sizes = new Set<string>();
  for (const f of pngs) {
    const img = await loadImage(await Bun.file(join(dir, f)).bytes());
    sizes.add(`${img.width}x${img.height}`);
  }
  assert(anim.animated && pngs.length === anim.pngs && pngs.length <= 20, `5 s title with 0.3 s pop in and slide out renders ${pngs.length} PNGs, not 150`);
  assert(sizes.size === 1, `all frames one size: ${[...sizes].join(", ")}`);
  const list = anim.input[anim.input.length - 1]!;
  const durs = [...(await Bun.file(list).text()).matchAll(/^duration (\S+)$/gm)].map((m) => Number(m[1]));
  const total = durs.reduce((a, b) => a + b, 0);
  assert(Math.abs(total - 5) < 1e-3, `ffconcat durations sum to the layer length (${total.toFixed(4)})`);
  const fadeOnly = await renderText(T({ preset: "label", text: "fade only" }), W, H, join(work, "fade"), { fps: 30, duration: 5 });
  assert(!fadeOnly.animated && fadeOnly.pngs === 1 && fadeOnly.fadeIn === 0.3 && fadeOnly.fadeOut === 0.3, "fade in/out uses one PNG and the alpha fade");
  const short = await renderText(T({ text: "short", animateIn: "pop", animateOut: "pop" }), W, H, join(work, "short"), { fps: 30, duration: 0.3 });
  const sd = [...(await Bun.file(short.input[short.input.length - 1]!).text()).matchAll(/^duration (\S+)$/gm)].map((m) => Number(m[1]));
  assert(Math.abs(sd.reduce((a, b) => a + b, 0) - 0.3) < 1e-3, "a layer shorter than its animations still fills exactly its length");

  console.log("unit: captions effects");
  const capLayer = (extra: Record<string, unknown>) => Layer.parse({ type: "captions", id: "c", style: "clean", ...extra }) as CaptionsLayer;
  const capWords = [{ text: "glowing", start: 0, end: 1 }, { text: "words", start: 1, end: 2 }];
  const capGlow = await renderCaptions(capLayer({ glow: { color: "#ffd400", radius: 0.4 } }), capWords, { W, H, fps: 30, start: 0, end: 2, cacheDir: join(work, "capglow") });
  const capPng = readdirSync(join(work, "capglow", "captions")).filter((f) => f.endsWith(".png"));
  let capHalo = 0;
  for (const f of capPng) capHalo += stats(await pixels(join(work, "capglow", "captions", f)), yellow).n;
  assert(capGlow && capHalo > 2000, `captions accept glow (${capHalo} halo pixels)`);

  console.log("project: presets sheet");
  const sheet = vid("new", "test-text", "--format", "vertical");
  assert(sheet.ok, "project created");
  const sheetFile = join(PROJECTS_DIR, "test-text", "project.json");
  const sp = await Bun.file(sheetFile).json();
  sp.duration = 12;
  const A = { start: 0, end: 4 };
  const B = { start: 4, end: 8 };
  const C = { start: 8, end: 12 };
  sp.layers = [
    { type: "color", id: "bg", color: "#16181d" },
    { type: "text", id: "label", preset: "label", text: "New video", ...A },
    { type: "text", id: "title", preset: "title", text: "Green screen in 60 seconds", subtext: "No editing app. Just an agent and one JSON file.", highlight: { words: ["60 seconds"] }, ...A },
    { type: "text", id: "neon", preset: "neon", text: "Open late", y: 0.52, ...A },
    { type: "text", id: "lower", preset: "lower-third", text: "Siddharth Nikhil", subtext: "Founder, vid", ...A },
    { type: "text", id: "meme-top", preset: "meme-top", text: "nobody:", ...B },
    { type: "text", id: "callout", preset: "callout", text: "Saves 3 hours a week", y: 0.33, ...B },
    { type: "text", id: "kinetic", preset: "kinetic", text: "Ship it", y: 0.47, highlight: { words: ["it"] }, ...B },
    { type: "text", id: "meme", preset: "meme-bottom", text: "when it renders first try", ...B },
    { type: "text", id: "quote", preset: "quote", ...C, text: "Make it once, then make it fast." },
    { type: "text", id: "subtitle", preset: "subtitle", text: "A standalone supporting line", y: 0.5, ...C },
  ];
  await Bun.write(sheetFile, JSON.stringify(sp, null, 2) + "\n");
  assert(vid("validate", "test-text").ok, "presets project validates");
  const sheetSnap = vid("snapshot", "test-text", "--at", "0.1,2,6,10", "--final");
  const settled = await pixels(sheetSnap.frames[1].image);
  const early = await pixels(sheetSnap.frames[0].image);
  assert(stats(settled, yellow).n > stats(early, yellow).n, "presets visible after their in-animations");
  const titleBand = { x0: 0, x1: W, y0: Math.round(0.16 * H), y1: Math.round(0.3 * H) };
  assert(stats(settled, yellow, titleBand).n > 3000 && stats(settled, white, titleBand).n > 3000, "title band shows white text with the highlighted phrase");
  const memes = await pixels(sheetSnap.frames[2].image);
  assert(stats(memes, yellow, { x0: 0, x1: W, y0: Math.round(0.28 * H), y1: Math.round(0.38 * H) }).n > 20000, "callout box drawn in the accent colour");

  console.log("project: animations");
  const kinds = ["pop", "slide-up", "slide-down", "slide-left", "slide-right", "typewriter", "blur-in", "wipe", "fade"] as const;
  const rowY = (i: number) => 0.1 + i * 0.085;
  vid("new", "test-text-anim", "--format", "vertical");
  const animFile = join(PROJECTS_DIR, "test-text-anim", "project.json");
  const ap = await Bun.file(animFile).json();
  ap.duration = 5;
  ap.layers = [
    { type: "color", id: "bg", color: "#16181d" },
    ...kinds.map((k, i) => ({
      type: "text", id: `a-${k}`, text: `Animate ${k}`, start: 1, end: 4, y: rowY(i), size: 0.04, outline: 0,
      animateIn: k, animateOut: k, animDuration: 0.6,
    })),
  ];
  await Bun.write(animFile, JSON.stringify(ap, null, 2) + "\n");
  const times = { before: 0.5, first: 1.04, early: 1.2, mid: 1.4, rest: 2.5, out: 3.7, after: 4.5 };
  const snap = vid("snapshot", "test-text-anim", "--at", Object.values(times).join(","), "--final");
  const frame = async (t: number) => pixels(snap.frames.find((f: any) => f.t === t).image);
  const F = Object.fromEntries(await Promise.all(Object.entries(times).map(async ([k, t]) => [k, await frame(t)]))) as Record<keyof typeof times, Pixels>;
  const lit = (r: number, g: number, b: number) => r > 70 && g > 70 && b > 70;
  const band = (i: number) => ({ x0: 0, x1: W, y0: Math.round((rowY(i) - 0.04) * H), y1: Math.round((rowY(i) + 0.04) * H) });
  for (const [i, k] of kinds.entries()) {
    const b = band(i);
    const s = Object.fromEntries((Object.keys(times) as (keyof typeof times)[]).map((key) => [key, stats(F[key], lit, b)])) as Record<keyof typeof times, Stats>;
    assert(s.before.n === 0 && s.after.n === 0 && s.rest.n > 1500, `${k}: hidden before and after, visible at rest (${s.rest.n} px)`);
    assert(s.early.n > 50 && s.mid.n > 50 && s.out.n > 50, `${k}: on screen during the in and out animations (${s.early.n}, ${s.mid.n}, ${s.out.n} px)`);
    if (k === "slide-left") assert(s.mid.cx < s.early.cx - 5 && s.mid.cx > s.rest.cx - 2, `${k}: moves left during the animation (${s.early.cx.toFixed(0)} -> ${s.mid.cx.toFixed(0)} -> ${s.rest.cx.toFixed(0)})`);
    if (k === "slide-right") assert(s.mid.cx > s.early.cx + 5 && s.mid.cx < s.rest.cx + 2, `${k}: moves right (${s.early.cx.toFixed(0)} -> ${s.mid.cx.toFixed(0)} -> ${s.rest.cx.toFixed(0)})`);
    if (k === "slide-up") assert(s.mid.cy < s.early.cy - 3, `${k}: moves up (${s.early.cy.toFixed(0)} -> ${s.mid.cy.toFixed(0)})`);
    if (k === "slide-down") assert(s.mid.cy > s.early.cy + 3, `${k}: moves down (${s.early.cy.toFixed(0)} -> ${s.mid.cy.toFixed(0)})`);
    if (k === "typewriter") assert(s.early.n < s.mid.n && s.mid.n < s.rest.n * 0.8 && s.mid.maxX < s.rest.maxX - 50 && s.out.n < s.rest.n, `${k}: fewer characters early (${s.early.n} < ${s.mid.n} < ${s.rest.n} px)`);
    if (k === "pop") {
      const faint = stats(F.first, (r, g, bl) => r > 38 && g > 38 && bl > 38, b);
      assert(faint.n > 0 && faint.maxX - faint.minX < 0.8 * (s.rest.maxX - s.rest.minX), `${k}: smaller while popping in (${faint.maxX - faint.minX} vs ${s.rest.maxX - s.rest.minX} px wide)`);
    }
    if (k === "wipe") assert(s.early.maxX < s.rest.maxX - 50, `${k}: revealed left to right (right edge ${s.early.maxX} vs ${s.rest.maxX})`);
    if (k === "blur-in" || k === "fade") assert(stats(F.early, white, b).n < stats(F.rest, white, b).n * 0.6, `${k}: not yet crisp early`);
  }

  console.log("render cost");
  const coldStart = performance.now();
  const loaded = await import("../src/lib/project").then((m) => m.loadProject("test-text-anim"));
  let pngCount = 0;
  for (const l of loaded.project.layers) {
    if (l.type !== "text") continue;
    const r = await renderText(l, W / 2, H / 2, join(work, "cold"), { fps: 30, duration: 3 });
    pngCount += r.pngs;
  }
  const coldTextSeconds = (performance.now() - coldStart) / 1000;
  const sheetLoaded = await import("../src/lib/project").then((m) => m.loadProject("test-text"));
  const sheetStart = performance.now();
  let sheetPngs = 0;
  for (const l of sheetLoaded.project.layers) {
    if (l.type !== "text") continue;
    sheetPngs += (await renderText(l, W, H, join(work, "cold-sheet"), { fps: 30, duration: 4 })).pngs;
  }
  const sheetSeconds = (performance.now() - sheetStart) / 1000;
  const animatedPreview = vid("preview", "test-text-anim");
  const cachedPreview = vid("preview", "test-text-anim");
  ap.layers = ap.layers.map((l: any) => (l.type === "text" ? { ...l, animateIn: "none", animateOut: "none" } : l));
  await Bun.write(animFile, JSON.stringify(ap, null, 2) + "\n");
  const staticPreview = vid("preview", "test-text-anim");
  const timings = {
    animatedTextPngsPreviewScale: { layers: kinds.length, pngs: pngCount, seconds: Number(coldTextSeconds.toFixed(2)) },
    presetSheetPngsFullScale: { layers: sheetLoaded.project.layers.length - 1, pngs: sheetPngs, seconds: Number(sheetSeconds.toFixed(2)) },
    preview5s: {
      animatedColdCache: { renderSeconds: animatedPreview.renderSeconds, wall: animatedPreview.wallSeconds },
      animatedWarmCache: { renderSeconds: cachedPreview.renderSeconds, wall: cachedPreview.wallSeconds },
      noAnimation: { renderSeconds: staticPreview.renderSeconds, wall: staticPreview.wallSeconds },
    },
  };
  console.log(JSON.stringify(timings, null, 2));
  assert(coldTextSeconds < 10, `all animated text PNGs render in under 10 s (${coldTextSeconds.toFixed(2)} s)`);

  console.log("\nTEXT PASSED");
  if (keep) console.log(JSON.stringify({ presetsSheet: sheetSnap.frames.slice(1).map((f: any) => f.image), animationFrames: snap.frames.map((f: any) => f.image) }, null, 2));
} finally {
  rmSync(work, { recursive: true, force: true });
  if (!keep) for (const p of PROJECTS) rmSync(join(PROJECTS_DIR, p), { recursive: true, force: true });
}
