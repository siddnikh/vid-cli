import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { audioStream, measureLoudness } from "../src/lib/audio-clean";
import { probe } from "../src/lib/ffmpeg";
import { PROJECTS_DIR, ROOT } from "../src/lib/utils";

const PROJECT = "test-memes";
const projectPath = join(PROJECTS_DIR, PROJECT);
const ADD = "test-memes-add";
const addPath = join(PROJECTS_DIR, ADD);
const work = mkdtempSync(join(tmpdir(), "vid-memes-"));
const emptyConfig = join(work, "config");
const cacheDir = join(work, "cache");
mkdirSync(emptyConfig);
mkdirSync(cacheDir);
const failures: string[] = [];
const blocked: string[] = [];
const keep = process.env.KEEP_MEMES_TEST === "1";

let baseEnv: Record<string, string> = {};

async function vid(args: string[], env: Record<string, string> = {}, expectOk = true) {
  const started = performance.now();
  const proc = Bun.spawn(["bun", join(ROOT, "src/cli.ts"), ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, VID_CONFIG_DIR: emptyConfig, VID_CACHE_DIR: cacheDir, GIPHY_API_KEY: "", ...baseEnv, ...env },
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
  console.log(`\n== ${name}`);
  try {
    await fn();
    console.log(`PASS ${name}`);
  } catch (e) {
    console.log(`FAILED ${name}: ${(e as Error).message}`);
    failures.push(name);
  }
}

type Pixels = { width: number; height: number; data: Uint8ClampedArray };

async function pixels(path: string): Promise<Pixels> {
  const img = await loadImage(readFileSync(path));
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext("2d");
  ctx.drawImage(img, 0, 0);
  return { width: img.width, height: img.height, data: ctx.getImageData(0, 0, img.width, img.height).data };
}

function count(p: Pixels, region: { x: number; y: number; w: number; h: number }, test: (r: number, g: number, b: number) => boolean) {
  const x0 = Math.round(region.x * p.width);
  const y0 = Math.round(region.y * p.height);
  const x1 = Math.round((region.x + region.w) * p.width);
  const y1 = Math.round((region.y + region.h) * p.height);
  let n = 0;
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      const i = (y * p.width + x) * 4;
      if (test(p.data[i]!, p.data[i + 1]!, p.data[i + 2]!)) n++;
    }
  return n;
}

const white = (r: number, g: number, b: number) => r > 235 && g > 235 && b > 235;
const black = (r: number, g: number, b: number) => r < 30 && g < 30 && b < 30;

async function solidPng(width: number, height: number, color: string) {
  const c = createCanvas(width, height);
  const ctx = c.getContext("2d");
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  return Buffer.from(await c.encode("png"));
}

async function greyPng(width: number, height: number) {
  const c = createCanvas(width, height);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#808080";
  ctx.fillRect(0, 0, width, height);
  return Buffer.from(await c.encode("png"));
}

let server: ReturnType<typeof Bun.serve> | undefined;
let made: string | undefined;
let sound: string | undefined;

try {
  rmSync(projectPath, { recursive: true, force: true });
  mkdirSync(join(projectPath, "assets"), { recursive: true });
  await Bun.write(
    join(projectPath, "project.json"),
    JSON.stringify({ name: PROJECT, format: "vertical", fps: 30, duration: 4, layers: [{ type: "color", id: "background", color: "#1d3557" }], audio: [] }, null, 2) + "\n",
  );

  await section("meme find ranks formats for intents", async () => {
    const cases: { intent: string; flags?: string[]; expect: string; within: number }[] = [
      { intent: "everything is broken and I'm pretending it's fine", expect: "this-is-fine", within: 1 },
      { intent: "I prefer the new way over the old way", expect: "drake", within: 2 },
      { intent: "awkward silence after my joke", flags: ["--kind", "sound"], expect: "crickets", within: 1 },
      { intent: "my plan backfired", flags: ["--tone", "self-deprecating"], expect: "grus-plan", within: 1 },
      { intent: "my laptop struggling and overheating while rendering", expect: "this-is-fine", within: 1 },
    ];
    for (const c of cases) {
      const r = await vid(["meme", "find", c.intent, "--count", "5", "--project", PROJECT, ...(c.flags ?? [])]);
      const ids = r.results.map((x: any) => x.id);
      console.log(`    "${c.intent}" -> ${ids.join(", ")}`);
      assert(ids.slice(0, c.within).includes(c.expect), `${c.expect} in top ${c.within} for "${c.intent}" (got ${ids.join(", ")})`);
      assert(r.results[0].next[0].startsWith("vid meme "), "results carry a ready follow-up command");
      if (!["record-scratch-freeze", "to-be-continued"].includes(r.results[0].id)) assert(r.results[0].next[0].startsWith("vid meme add "), "find suggests vid meme add first");
    }
    const sounds = await vid(["meme", "find", "dramatic reveal", "--kind", "sound"]);
    assert(sounds.results.every((x: any) => x.kind === "sound"), "--kind filters");
    const toned = await vid(["meme", "find", "fail", "--tone", "wholesome"]);
    assert(toned.results.every((x: any) => x.tone.includes("wholesome")), "--tone filters");
    const lib = JSON.parse(readFileSync(join(ROOT, "src/lib/memes/formats.json"), "utf8"));
    assert(lib.length >= 40, `format library has 40+ entries (${lib.length})`);
    const ids = new Set();
    for (const f of lib) {
      assert(!ids.has(f.id), `unique id ${f.id}`);
      ids.add(f.id);
      for (const k of ["id", "name", "kind", "tone", "meaning", "useWhen", "avoidWhen", "timing", "searchQueries"]) assert(f[k] !== undefined, `${f.id} has ${k}`);
      if (f.kind === "template") assert(Array.isArray(f.captionPattern) && f.imgflipId, `${f.id} template has captionPattern and imgflipId`);
      if (f.boxes) assert(f.boxes.length >= f.captionPattern.length, `${f.id} has a box per captionPattern entry`);
    }
    await vid(["meme", "find", "x", "--tone", "angry"], {}, false);
  });

  await section("templates and make against a mock Imgflip", async () => {
    let listCalls = 0;
    const plain = await greyPng(1000, 800);
    const drake = await greyPng(1200, 1200);
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        const base = `http://localhost:${server!.port}`;
        if (url.pathname === "/get_memes") {
          listCalls++;
          return Response.json({
            success: true,
            data: {
              memes: [
                { id: "181913649", name: "Drake Hotline Bling", url: `${base}/img/drake.png`, width: 1200, height: 1200, box_count: 2, captions: 1 },
                { id: "999001", name: "Test Plain Template", url: `${base}/img/plain.png`, width: 1000, height: 800, box_count: 2, captions: 1 },
              ],
            },
          });
        }
        if (url.pathname === "/img/plain.png") return new Response(plain, { headers: { "content-type": "image/png" } });
        if (url.pathname === "/img/drake.png") return new Response(drake, { headers: { "content-type": "image/png" } });
        return new Response("not found", { status: 404 });
      },
    });
    baseEnv = { VID_IMGFLIP_BASE_URL: `http://localhost:${server.port}` };

    const t = await vid(["meme", "templates", "drake"]);
    assert(t.results[0].id === "181913649" && t.results[0].layout === true && t.results[0].format === "drake", "drake found with layout");
    for (const k of ["id", "name", "url", "width", "height", "box_count"]) assert(t.results[0][k] !== undefined, `template has ${k}`);
    const again = await vid(["meme", "templates", "plain"]);
    assert(again.cached === true && listCalls === 1, `second search served from the 24h cache (list fetched ${listCalls}x)`);
    assert(readdirSync(cacheDir).some((f) => /^imgflip-[0-9a-f]+\.json$/.test(f)) && !existsSync(join(cacheDir, "imgflip.json")), "mock list cached apart from the live list");

    const classic = await vid(["meme", "make", PROJECT, "--template", "999001", "--text", "top words here", "--text", "bottom words", "--name", "classic"]);
    made = classic.path;
    assert(classic.src === "assets/memes/classic.png" && existsSync(classic.path), "classic meme written");
    assert(classic.boxes.length === 2 && classic.boxes[0].text === "TOP WORDS HERE" && classic.boxes[1].text === "BOTTOM WORDS", "two different texts in two boxes, uppercased");
    const p = await pixels(classic.path);
    const topWhite = count(p, { x: 0.03, y: 0.02, w: 0.94, h: 0.24 }, white);
    const topBlack = count(p, { x: 0.03, y: 0.02, w: 0.94, h: 0.24 }, black);
    const botWhite = count(p, { x: 0.03, y: 0.74, w: 0.94, h: 0.24 }, white);
    const midInk = count(p, { x: 0, y: 0.32, w: 1, h: 0.36 }, (r, g, b) => white(r, g, b) || black(r, g, b));
    console.log(`    classic ${p.width}x${p.height}: top white ${topWhite}, top black ${topBlack}, bottom white ${botWhite}, middle ink ${midInk}`);
    assert(topWhite > 2000 && topBlack > 2000, "white text with black outline in the top box");
    assert(botWhite > 2000, "text in the bottom box");
    assert(midInk === 0, "nothing drawn in the middle of the image");

    const layout = await vid(["meme", "make", PROJECT, "--template", "drake", "--text", "rejected thing", "--text", "preferred thing", "--name", "layout"]);
    const q = await pixels(layout.path);
    const box1 = count(q, { x: 0.5, y: 0.02, w: 0.48, h: 0.46 }, black);
    const box2 = count(q, { x: 0.5, y: 0.52, w: 0.48, h: 0.46 }, black);
    const leftInk = count(q, { x: 0, y: 0, w: 0.48, h: 1 }, (r, g, b) => white(r, g, b) || black(r, g, b));
    console.log(`    drake layout: box1 ink ${box1}, box2 ink ${box2}, left half ink ${leftInk}`);
    assert(layout.boxes[0].text === "REJECTED THING" && layout.boxes[1].text === "PREFERRED THING", "repeated --text fills both boxes in order");
    assert(box1 > 1500 && box2 > 1500 && leftInk === 0, "dark text only in Drake's right-hand boxes");

    const split = await vid(["meme", "make", PROJECT, "--template", "999001", "--text", "one||two", "--name", "split"]);
    assert(split.boxes.length === 2 && split.boxes[1].text === "TWO", '"||" separates boxes');
    const numbered = await vid(["meme", "make", PROJECT, "--template", "999001", "--text1", "first", "--text2", "second", "--name", "numbered"]);
    assert(numbered.boxes.length === 2 && numbered.boxes[0].text === "FIRST", "--text1/--text2 fallback works");

    const modern = await vid(["meme", "make", PROJECT, "--template", "999001", "--style", "modern", "--text", "when the agent picks the meme for you", "--name", "modern"]);
    const m = await pixels(modern.path);
    const barFrac = modern.bar.height / modern.height;
    const barWhite = count(m, { x: 0, y: 0, w: 1, h: barFrac }, white);
    const barDark = count(m, { x: 0, y: 0, w: 1, h: barFrac }, (r, g, b) => r < 60 && g < 60 && b < 60);
    console.log(`    modern ${m.width}x${m.height}, bar ${modern.bar.height}px: white ${barWhite}, dark ${barDark}`);
    assert(modern.height > 800 && barWhite > barDark && barDark > 1000, "white bar with dark text above the image");

    await vid(["meme", "make", PROJECT, "--template", "999001", "--text", "a", "--text", "b", "--text", "c"], {}, false);
    await vid(["meme", "make", PROJECT, "--template", "no such template at all"], {}, false);
    const sources = JSON.parse(readFileSync(join(projectPath, "assets/memes/SOURCES.json"), "utf8"));
    assert(sources.some((s: any) => s.file === "assets/memes/classic.png" && s.source === "imgflip" && s.texts.length === 2), "SOURCES.json records the template and texts");
    console.log(`    open these to check: ${classic.path} ${layout.path} ${modern.path}`);
  });
  server?.stop(true);
  baseEnv = {};

  await section("meme add: the original image, placed on the spoken word", async () => {
    const fine = await solidPng(600, 400, "#e0409a");
    const addServer = Bun.serve({
      port: 0,
      fetch(req): Response {
        const url = new URL(req.url);
        if (url.pathname === "/get_memes")
          return Response.json({ success: true, data: { memes: [{ id: "55311130", name: "This Is Fine", url: `http://localhost:${addServer.port}/img/fine.png`, width: 600, height: 400, box_count: 2 }] } });
        if (url.pathname === "/img/fine.png") return new Response(fine, { headers: { "content-type": "image/png" } });
        return new Response("not found", { status: 404 });
      },
    });
    baseEnv = { VID_IMGFLIP_BASE_URL: `http://localhost:${addServer.port}` };
    try {
      rmSync(addPath, { recursive: true, force: true });
      mkdirSync(join(addPath, "media"), { recursive: true });
      Bun.spawnSync(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=180x320:rate=30:duration=8", "-pix_fmt", "yuv420p", join(addPath, "media/take1.mp4")]);
      const w = (text: string, start: number, end: number) => ({ text, start, end });
      const words = [
        w("So", 0.6, 0.8), w("this", 0.8, 1.0), w("is", 1.0, 1.1), w("fine,", 1.1, 1.5),
        w("skipped", 2.2, 2.6),
        w("my", 3.1, 3.3), w("laptop", 3.3, 3.8), w("is", 3.8, 3.9), w("overheating.", 3.9, 4.6), w("Fine!", 5.0, 5.4),
      ];
      await Bun.write(join(addPath, "media/take1.transcript.json"), JSON.stringify({ provider: "test", duration: 8, text: words.map((x) => x.text).join(" "), words, createdAt: new Date().toISOString(), seconds: 0 }));
      await Bun.write(join(addPath, "project.json"), JSON.stringify({
        name: ADD, format: "vertical", fps: 30,
        layers: [
          { type: "color", id: "bg", color: "#1d3557" },
          { type: "subject", id: "me", src: "media/take1.mp4", clips: [{ in: 0.5, out: 2 }, { in: 3, out: 6 }] },
          { type: "captions", id: "captions" },
        ],
        audio: [],
      }, null, 2) + "\n");
      const file = join(addPath, "project.json");
      const pristine = readFileSync(file, "utf8");

      const listing = await vid(["meme", "add", ADD, "this-is-fine", "--word", "fine"]);
      console.log(`    "fine" occurrences: ${listing.occurrences.map((o: any) => `${o.at}s (${o.context})`).join(" | ")}`);
      assert(listing.added === false && listing.occurrences.length === 2, "a word spoken twice is listed, not placed");
      assert(listing.occurrences[0].at === 1.05 && listing.occurrences[1].at === 3.95, "occurrences mapped through both clips (1.0 + 0.05, 1.5 + 2.4 + 0.05)");
      assert(listing.next.length === 2 && listing.next[1].includes("--at 3.95") && !listing.next[1].includes("--word"), "each occurrence has a ready --at command");
      assert(readFileSync(file, "utf8") === pristine, "listing leaves project.json untouched");

      await vid(["meme", "add", ADD, "this-is-fine", "--word", "skipped"], {}, false);
      await vid(["meme", "add", ADD, "this-is-fine", "--word", "nowhere"], {}, false);
      const late = await vid(["meme", "add", ADD, "this-is-fine", "--at", "99"], {}, false);
      assert(late.error.startsWith("not added") && readFileSync(file, "utf8") === pristine, `failed validation rolls project.json back (${late.error})`);

      const added = await vid(["meme", "add", ADD, "this-is-fine", "--word", "overheating"]);
      const layer = added.layer;
      console.log(`    added ${layer.id} at ${layer.start}-${layer.end}, box ${JSON.stringify(layer.box)} (${added.placement})`);
      assert(added.added === true && layer.type === "image" && layer.start === 3.15 && layer.end === 4.65, "lands 0.05 s after the word, past the clip gap (1.5 + 1.6 + 0.05), for 1.5 s");
      assert(layer.fadeIn === 0.15 && layer.fadeOut === 0.15 && layer.fit === "contain" && layer.id === "meme-this-is-fine", "fades, fit and id");
      assert(Buffer.compare(readFileSync(join(addPath, layer.src)), fine) === 0, "the image is the original file, byte for byte (no text drawn on it)");
      assert(layer.box.y >= 0.1 && layer.box.y + layer.box.h <= 0.62 && layer.box.x >= 0.06 && layer.box.x + layer.box.w <= 0.5, "default box sits in the upper side of the safe zone");
      assert(Math.abs(layer.box.w * 1080 / (layer.box.h * 1920) - 1.5) < 0.02, "box keeps the image aspect");
      assert(added.next.some((n: string) => n.includes("--kind sound")), "next suggests a sound on the cut");
      const written = JSON.parse(readFileSync(file, "utf8"));
      assert(written.layers.map((l: any) => l.id).join(",") === "bg,me,meme-this-is-fine,captions", "inserted under the captions");
      assert(written.layers[1].key === undefined, "project.json is not expanded with schema defaults");
      const sources = JSON.parse(readFileSync(join(addPath, "assets/memes/SOURCES.json"), "utf8"));
      assert(sources.some((x: any) => x.file === layer.src && x.source === "imgflip" && x.format === "this-is-fine" && !x.texts), "SOURCES.json records the original");
      const v = await vid(["validate", ADD]);
      assert(v.layersBottomToTop.some((l: any) => l.id === "meme-this-is-fine" && l.start === 3.15), "the written project validates");

      await Bun.write(join(addPath, ".cache/track-me.json"), JSON.stringify({ canvas: { freeRegions: [{ name: "left", box: { x: 0, y: 0, w: 0.15, h: 1 } }, { name: "above", box: { x: 0, y: 0, w: 1, h: 0.32 } }] } }));
      const second = await vid(["meme", "add", ADD, "my laptop is overheating", "--kind", "image", "--at", "0.3", "--duration", "1"]);
      console.log(`    query -> ${second.meme.id} (${second.meme.matchedBy}), box ${JSON.stringify(second.layer.box)} (${second.placement})`);
      assert(second.meme.id === "this-is-fine" && second.layer.id === "meme-this-is-fine-2", "a plain query resolves through find, and ids stay unique");
      assert(second.placement.includes("above") && second.layer.box.y >= 0.1 && second.layer.box.y + second.layer.box.h <= 0.32, "uses the cached free region above the head");

      const pd = await vid(["meme", "add", PROJECT, "this-is-fine", "--at", "2.8", "--duration", "1", "--box", "0.2,0.2,0.6,0.225"]);
      const box = pd.layer.box;
      const snap = await vid(["snapshot", PROJECT, "--at", "2.5,3.3"]);
      const pink = (r: number, g: number, b: number) => Math.abs(r - 224) < 30 && Math.abs(g - 64) < 30 && Math.abs(b - 154) < 30;
      const before = count(await pixels(snap.frames[0].image), box, pink);
      const shown = await pixels(snap.frames[1].image);
      const inBox = count(shown, box, pink);
      const total = Math.round(box.w * shown.width) * Math.round(box.h * shown.height);
      const outside = count(shown, { x: 0, y: 0.7, w: 1, h: 0.3 }, pink);
      console.log(`    snapshot: pink in box before ${before}, during ${inBox}/${total}, outside ${outside}`);
      assert(before === 0 && inBox > total * 0.6 && outside === 0, "snapshot shows the meme inside its box while it is on screen");
      const p = JSON.parse(readFileSync(join(projectPath, "project.json"), "utf8"));
      p.layers = p.layers.filter((l: any) => l.id !== pd.layer.id);
      await Bun.write(join(projectPath, "project.json"), JSON.stringify(p, null, 2) + "\n");
    } finally {
      addServer.stop(true);
      baseEnv = {};
    }
  });

  await section("meme clip --kind reaction via a mock GIPHY", async () => {
    const mp4 = join(work, "reaction.mp4");
    Bun.spawnSync(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=15:duration=1", "-pix_fmt", "yuv420p", mp4]);
    let origin = "";
    const giphy = Bun.serve({
      port: 0,
      fetch(req): Response {
        const url = new URL(req.url);
        if (url.pathname === "/v1/gifs/search")
          return Response.json({
            data: [{
              id: "Pika1", title: "Surprised Pikachu GIF", url: "https://giphy.com/gifs/pika-Pika1", username: "studio", rating: "pg",
              images: { original: { width: "320", height: "240", frames: "15", url: `${origin}/media/Pika1/giphy.gif`, mp4: `${origin}/media/Pika1/giphy.mp4` }, fixed_height: { url: `${origin}/media/Pika1/preview.gif` } },
            }],
          });
        if (url.pathname === "/media/Pika1/giphy.mp4") return new Response(Bun.file(mp4));
        return new Response("not found", { status: 404 });
      },
    });
    origin = `http://localhost:${giphy.port}`;
    try {
      const env = { GIPHY_API_KEY: "test-key", VID_GIPHY_BASE_URL: `http://localhost:${giphy.port}`, VID_YTDLP_BIN: join(work, "no-yt-dlp") };
      const list = await vid(["meme", "clip", PROJECT, "surprised pikachu", "--count", "2"], env);
      assert(list.candidates.length === 1 && list.candidates[0].source === "giphy" && list.candidates[0].giphy === undefined, "GIPHY candidate listed without internal fields");
      assert(list.notes.some((n: string) => n.startsWith("YouTube search failed")), "YouTube failure reported as a note, GIPHY results kept");
      const got = await vid(["meme", "clip", PROJECT, "surprised pikachu", "--count", "2", "--pick", "1"], env);
      assert(got.reusedSearch && got.src === "assets/giphy/giphy-Pika1.mp4" && existsSync(join(projectPath, got.src)), "GIPHY pick downloaded");
      const credits = JSON.parse(readFileSync(join(projectPath, "assets/giphy/CREDITS.json"), "utf8"));
      const sources = JSON.parse(readFileSync(join(projectPath, "assets/memes/SOURCES.json"), "utf8"));
      assert(credits.some((c: any) => c.id === "Pika1") && sources.some((s: any) => s.file === got.src && s.attribution === "Powered by GIPHY"), "credited in giphy CREDITS.json and memes SOURCES.json");
      const listed = await vid(["meme", "add", PROJECT, "surprised-pikachu", "--kind", "reaction", "--at", "3"], env);
      assert(listed.added === false && listed.candidates.length === 1 && listed.next.includes("--pick 1") && listed.next.includes("--at 3"), "reaction add lists candidates first");
      const reaction = await vid(["meme", "add", PROJECT, "surprised-pikachu", "--kind", "reaction", "--at", "3", "--pick", "1", "--duration", "0.8"], env);
      const rl = reaction.layer;
      console.log(`    reaction layer ${rl.id} ${rl.src} ${rl.start}-${rl.end} loop ${rl.loop}`);
      assert(rl.type === "video" && rl.src === "assets/giphy/giphy-Pika1.mp4" && rl.start === 3 && rl.end === 3.8 && rl.fadeIn === 0.15, "reaction written as a video layer at --at");
    } finally {
      giphy.stop(true);
    }
  });

  await section("real Imgflip API (no key)", async () => {
    let res: Response;
    try {
      res = await fetch("https://api.imgflip.com/get_memes");
    } catch (e) {
      blocked.push(`Imgflip unreachable: ${(e as Error).message}`);
      throw e;
    }
    const body = (await res.json()) as any;
    assert(body.success === true && Array.isArray(body.data.memes) && body.data.memes.length > 0, "success with a memes array");
    const first = body.data.memes[0];
    for (const k of ["id", "name", "url", "width", "height", "box_count"]) assert(first[k] !== undefined, `live template has ${k}`);
    console.log(`    live: ${body.data.memes.length} templates, first "${first.name}" (${first.id})`);
    const t = await vid(["meme", "templates", "distracted boyfriend", "--count", "3"]);
    assert(t.results[0].id === "112126428" && t.results[0].layout, `vid finds Distracted Boyfriend live (got ${t.results[0]?.name})`);
    assert(existsSync(join(cacheDir, "imgflip.json")), "live list cached in imgflip.json");
  });

  await section("meme clip --kind sound from YouTube", async () => {
    const list = await vid(["meme", "clip", PROJECT, "vine boom", "--kind", "sound", "--count", "5"]);
    console.log(`    candidates: ${list.candidates.map((c: any) => `${c.index}. ${c.title} (${c.duration}s)`).join(" | ")}`);
    assert(list.candidates.length > 0 && list.searched === "vine boom sound effect", "YouTube candidates listed");
    const got = await vid(["meme", "clip", PROJECT, "vine boom", "--kind", "sound", "--count", "5", "--pick", "1", "--from", "0", "--to", "1.5"]);
    sound = got.src;
    const path = join(projectPath, got.src);
    assert(got.src.startsWith("assets/memes/sfx/") && got.src.endsWith(".wav") && existsSync(path), "sound saved in assets/memes/sfx");
    assert(got.reusedSearch === true, "--pick reused the cached candidate list");
    const info = await probe(path);
    const a = await audioStream(path);
    assert(!info.video && a, "audio only");
    assert(Math.abs(a!.duration - 1.5) <= 0.05, `1.5 s long (got ${a!.duration})`);
    const loud = await measureLoudness(path);
    console.log(`    ${got.src}: ${a!.duration}s, ${loud.integratedLufs} LUFS, peak ${loud.truePeakDb} dB, source ${got.picked.url}`);
    assert(loud.integratedLufs !== null && Math.abs(loud.integratedLufs - -16) <= 2, `loudness near -16 LUFS (got ${loud.integratedLufs})`);
    const audioOnly = await vid(["youtube", "clip", PROJECT, got.picked.url, "--from", "0", "--to", "1", "--audio-only", "--loudness", "-16", "--name", "yt-audio"]);
    const b = await audioStream(join(projectPath, audioOnly.src));
    assert(audioOnly.src === "assets/youtube/yt-audio.wav" && Math.abs(b!.duration - 1) <= 0.05, `vid youtube clip --audio-only gives a 1 s wav (got ${b?.duration})`);
    const placed = await vid(["meme", "add", PROJECT, "vine-boom", "--kind", "sound", "--at", "1", "--count", "5", "--pick", "1", "--from", "0", "--to", "1.5"]);
    const track = placed.audio;
    console.log(`    sound track ${JSON.stringify(track)}`);
    assert(track.id.startsWith("sfx-") && track.start === 1 && track.volume === 0.6 && track.duck === undefined && existsSync(join(projectPath, track.src)), "meme add --kind sound writes an un-ducked audio track");
    await vid(["validate", PROJECT]);
  });

  await section("meme and sound in a project: validate, snapshot, preview, freeze", async () => {
    if (!sound) {
      blocked.push("YouTube sound download failed, so the project test uses a generated tone instead");
      const sfx = join(projectPath, "assets/memes/sfx/tone.wav");
      mkdirSync(join(projectPath, "assets/memes/sfx"), { recursive: true });
      Bun.spawnSync(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=220:duration=1.5", "-ar", "48000", sfx]);
      sound = "assets/memes/sfx/tone.wav";
    }
    if (!made) throw new Error("no meme was made earlier");
    const project = JSON.parse(readFileSync(join(projectPath, "project.json"), "utf8"));
    project.layers.push({ type: "image", id: "meme", src: "assets/memes/classic.png", start: 0.5, end: 3, box: { x: 0.08, y: 0.1, w: 0.84, h: 0.4 }, fit: "contain", fadeIn: 0.1 });
    project.audio.push({ id: "boom", src: sound, start: 1, volume: 0.7 });
    await Bun.write(join(projectPath, "project.json"), JSON.stringify(project, null, 2) + "\n");
    await vid(["validate", PROJECT]);
    const snap = await vid(["snapshot", PROJECT, "--at", "0.2,1.5"]);
    const before = await pixels(snap.frames[0].image);
    const during = await pixels(snap.frames[1].image);
    const region = { x: 0.1, y: 0.15, w: 0.8, h: 0.3 };
    const memeInk = (px: Pixels) => count(px, region, (r, g, b) => white(r, g, b) || black(r, g, b) || Math.abs(r - 128) < 12 && Math.abs(g - 128) < 12 && Math.abs(b - 128) < 12);
    console.log(`    snapshot meme pixels: before ${memeInk(before)}, during ${memeInk(during)}`);
    assert(memeInk(before) === 0 && memeInk(during) > 10000, "meme visible only during its time range");
    const preview = await vid(["preview", PROJECT]);
    const pv = await probe(preview.output);
    assert(pv.audio && Math.abs(pv.duration - 4) < 0.1, `preview has audio and lasts 4 s (got ${pv.duration})`);
    const frz = await vid(["meme", "freeze", PROJECT, "--at", "1.5", "--zoom", "1.4", "--look", "mono"]);
    const f = await pixels(join(projectPath, frz.src));
    assert(f.width === 1080 && f.height === 1920, "freeze frame is full canvas size");
    console.log(`    freeze: ${frz.src} (open ${join(projectPath, frz.src)})`);
  });
} finally {
  server?.stop(true);
  if (!keep) {
    rmSync(projectPath, { recursive: true, force: true });
    rmSync(addPath, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
}

if (blocked.length) console.log(`\nnetwork notes:\n  ${blocked.join("\n  ")}`);
console.log(failures.length ? `\n${failures.length} section(s) failed: ${failures.join(", ")}` : "\nall meme sections passed");
process.exit(failures.length ? 1 : 0);
