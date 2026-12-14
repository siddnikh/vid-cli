import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { audioStream, measureLevels, measureLoudness } from "../src/lib/audio-clean";
import { probe } from "../src/lib/ffmpeg";
import { PROJECTS_DIR, ROOT } from "../src/lib/utils";

const PROJECT = "test-integrations";
const projectPath = join(PROJECTS_DIR, PROJECT);
const work = mkdtempSync(join(tmpdir(), "vid-integrations-"));
const emptyConfig = join(work, "config");
mkdirSync(emptyConfig);
const FRAME = 1 / 30;
const failures: string[] = [];

function sh(cmd: string[]) {
  const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")}\n${r.stderr.toString()}`);
  return r.stdout;
}

async function vid(args: string[], env: Record<string, string> = {}, expectOk = true) {
  const started = performance.now();
  const proc = Bun.spawn(["bun", join(ROOT, "src/cli.ts"), ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, VID_CONFIG_DIR: emptyConfig, PEXELS_API_KEY: "", PIXABAY_API_KEY: "", ELEVENLABS_API_KEY: "", ...env },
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

async function timingLag(a: string, b: string) {
  const [la, lb] = await Promise.all([measureLevels(a, 0.005), measureLevels(b, 0.005)]);
  const env = (l: typeof la) => l.windows.map((d) => Math.max(0, d - (l.speechDb - 30)));
  const ea = env(la);
  const eb = env(lb);
  let best = 0;
  let bestScore = -Infinity;
  for (let lag = -40; lag <= 40; lag++) {
    let score = 0;
    for (let i = 0; i < ea.length; i++) score += ea[i]! * (eb[i + lag] ?? 0);
    if (score > bestScore) [best, bestScore] = [lag, score];
  }
  return Number((best * 0.005).toFixed(3));
}

const readProject = () => JSON.parse(readFileSync(join(projectPath, "project.json"), "utf8"));

function pixel(image: string, x: number, y: number) {
  const buf = sh(["ffmpeg", "-loglevel", "error", "-i", image, "-vf", `crop=1:1:${x}:${y}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  return [buf[0]!, buf[1]!, buf[2]!] as const;
}

async function checkCleaned(provider: string, json: any, source: string) {
  const cleaned = join(projectPath, "media", "take1.clean.wav");
  assert(json.provider === provider, `provider is ${provider}`);
  assert(json.output === cleaned && existsSync(cleaned), "cleaned wav written to media/take1.clean.wav");
  const [src, out] = await Promise.all([audioStream(source), audioStream(cleaned)]);
  assert(src && out, "both files have audio");
  const drift = Math.abs(src!.duration - out!.duration);
  assert(drift <= FRAME, `duration unchanged within 1 frame (source ${src!.duration}s, cleaned ${out!.duration}s)`);
  assert(out!.sampleRate === 48000, `cleaned audio is 48 kHz (got ${out!.sampleRate})`);
  const loud = await measureLoudness(cleaned);
  assert(Math.abs(loud.integratedLufs! - -14) <= 1, `loudness within 1 LU of -14 (got ${loud.integratedLufs})`);
  assert(loud.truePeakDb! <= -1, `true peak below -1 dBFS (got ${loud.truePeakDb})`);
  const lag = await timingLag(source, cleaned);
  assert(Math.abs(lag) <= 0.005, `speech timing unchanged within 5 ms (lag ${lag}s)`);
  const raw = readFileSync(join(projectPath, "project.json"), "utf8");
  assert(raw.endsWith("}\n") && raw.includes('\n  "layers"'), "project.json keeps 2-space indent and trailing newline");
  const layer = readProject().layers.find((l: any) => l.id === "me");
  assert(layer.audioSrc === "media/take1.clean.wav", `subject audioSrc set (got ${layer.audioSrc})`);
  console.log(`    duration ${src!.duration}s -> ${out!.duration}s, loudness ${loud.integratedLufs} LUFS, true peak ${loud.truePeakDb} dB, lag ${lag}s`);
  return cleaned;
}

const servers: { stop(force?: boolean): void }[] = [];

try {
  rmSync(projectPath, { recursive: true, force: true });
  mkdirSync(join(projectPath, "media"), { recursive: true });
  mkdirSync(join(projectPath, "assets"), { recursive: true });

  const speech = join(work, "speech.aiff");
  const speechWav = join(work, "speech.wav");
  const take = join(projectPath, "media", "take1.mov");
  sh(["say", "-o", speech, "Hello, this is a test of the voice cleanup. Three things nobody tells you about editing short videos. First, the sound matters more than the picture."]);
  sh(["ffmpeg", "-loglevel", "error", "-y", "-i", speech, "-af", "aresample=48000,loudnorm=I=-16:TP=-2", "-ar", "48000", speechWav]);
  const total = (await probe(speechWav)).duration + 2;
  sh([
    "ffmpeg", "-loglevel", "error", "-y", "-i", speechWav,
    "-f", "lavfi", "-i", `anoisesrc=color=pink:amplitude=0.03:sample_rate=48000:d=${total}`,
    "-f", "lavfi", "-i", `color=c=0x1fb34a:s=540x960:r=30:d=${total}`,
    "-filter_complex",
    "[0:a]adelay=1500:all=1[s];[1:a][s]amix=inputs=2:normalize=0:duration=first[a];[2:v]drawbox=x=170:y=300:w=200:h=600:c=0x2b3d8f:t=fill[v]",
    "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", "-t", String(total), take,
  ]);
  await Bun.write(
    join(projectPath, "project.json"),
    JSON.stringify(
      {
        name: PROJECT,
        format: "vertical",
        fps: 30,
        layers: [
          { type: "color", id: "background", color: "#101010" },
          { type: "subject", id: "me", src: "media/take1.mov", key: { color: "#1fb34a" } },
        ],
        audio: [],
      },
      null,
      2,
    ) + "\n",
  );

  await section("clean-audio local", async () => {
    const json = await vid(["clean-audio", PROJECT]);
    await checkCleaned("local", json, take);
    const before = await measureLevels(take);
    const after = await measureLevels(join(projectPath, "media", "take1.clean.wav"));
    assert(after.noiseFloorDb < before.noiseFloorDb - 6, `noise floor reduced by more than 6 dB (${before.noiseFloorDb.toFixed(1)} -> ${after.noiseFloorDb.toFixed(1)} dB)`);
    console.log(`    noise floor ${before.noiseFloorDb.toFixed(1)} -> ${after.noiseFloorDb.toFixed(1)} dB; reported ${JSON.stringify(json.noise)} (${json.noiseProfile})`);
    const preview = await vid(["preview", PROJECT]);
    assert(existsSync(preview.output), "preview rendered");
    const pv = await probe(preview.output);
    assert(pv.audio, "preview has audio");
    const bad = await vid(["clean-audio", PROJECT, "--strength", "extreme"], {}, false);
    assert(bad.error.includes("--strength"), "bad --strength explains the allowed values");
  });

  await section("clean-audio elevenlabs (mock)", async () => {
    const noKey = await vid(["clean-audio", PROJECT, "--provider", "elevenlabs"], {}, false);
    assert(noKey.error.includes("ELEVENLABS_API_KEY"), "missing key names ELEVENLABS_API_KEY");
    const calls: { key: string | null; bytes: number; name: string }[] = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (req.method !== "POST" || url.pathname !== "/v1/audio-isolation") return new Response("not found", { status: 404 });
        if (req.headers.get("xi-api-key") !== "test-eleven-key") return Response.json({ detail: { status: "invalid_api_key" } }, { status: 401 });
        const form = await req.formData();
        const audio = form.get("audio") as unknown as File | null;
        if (!audio || typeof audio === "string") return Response.json({ detail: [{ loc: ["body", "audio"], msg: "field required", type: "missing" }] }, { status: 422 });
        calls.push({ key: req.headers.get("xi-api-key"), bytes: audio.size, name: audio.name });
        const input = join(work, "eleven-in.wav");
        const output = join(work, "eleven-out.mp3");
        await Bun.write(input, audio);
        const p = Bun.spawn(["ffmpeg", "-loglevel", "error", "-y", "-i", input, "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "128k", output]);
        await p.exited;
        return new Response(Bun.file(output), { headers: { "content-type": "audio/mpeg" } });
      },
    });
    servers.push(server);
    const env = { ELEVENLABS_API_KEY: "test-eleven-key", VID_ELEVENLABS_BASE_URL: `http://localhost:${server.port}` };
    const wrongKey = await vid(["clean-audio", PROJECT, "--provider", "elevenlabs"], { ...env, ELEVENLABS_API_KEY: "wrong" }, false);
    assert(wrongKey.error.includes("401"), `wrong key reports 401 (got ${wrongKey.error})`);
    const json = await vid(["clean-audio", PROJECT, "--provider", "elevenlabs"], env);
    assert(calls.length === 1 && calls[0]!.bytes > 100_000, "mock received one multipart upload with the audio");
    await checkCleaned("elevenlabs", json, take);
  });

  await section("stock pexels + pixabay (mock)", async () => {
    const photo = join(work, "photo.jpg");
    const clip = join(work, "clip.mp4");
    sh(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1080x1920", "-frames:v", "1", photo]);
    sh(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1080x1920:r=30:d=2", "-pix_fmt", "yuv420p", "-c:v", "libx264", clip]);
    const fileHits: string[] = [];
    const problems: string[] = [];
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        const origin = url.origin;
        const q = url.searchParams;
        if (url.pathname.startsWith("/files/")) {
          if (req.headers.get("authorization")) problems.push(`API key sent to file host: ${url.pathname}`);
          fileHits.push(url.pathname + url.search);
          return new Response(Bun.file(url.pathname.endsWith(".mp4") ? clip : photo));
        }
        if (url.pathname === "/v1/search" || url.pathname === "/videos/search") {
          if (req.headers.get("authorization") !== "test-pexels-key") return Response.json({ error: "Unauthorized" }, { status: 401 });
          if (q.get("orientation") !== "portrait" || !q.get("query") || !q.get("per_page")) problems.push(`pexels params: ${url.search}`);
          if (url.pathname === "/v1/search")
            return Response.json({
              page: 1, per_page: Number(q.get("per_page")), total_results: 2, next_page: `${origin}/v1/search/?page=2`,
              photos: [1001, 1002].map((id) => ({
                id, width: 3024, height: 4032, url: `https://www.pexels.com/photo/city-${id}/`,
                photographer: "Jane Doe", photographer_url: "https://www.pexels.com/@jane", photographer_id: 7, avg_color: "#7E7E7E",
                src: {
                  original: `${origin}/files/pexels-photos/${id}/pexels-photo-${id}.jpeg`,
                  large2x: `${origin}/files/pexels-photos/${id}/pexels-photo-${id}.jpeg?auto=compress&cs=tinysrgb&dpr=2&h=650&w=940`,
                  large: `${origin}/files/pexels-photos/${id}/pexels-photo-${id}.jpeg?auto=compress&cs=tinysrgb&h=650&w=940`,
                  medium: `${origin}/files/pexels-photos/${id}/pexels-photo-${id}.jpeg?auto=compress&cs=tinysrgb&h=350`,
                  small: `${origin}/files/pexels-photos/${id}/pexels-photo-${id}.jpeg?auto=compress&cs=tinysrgb&h=130`,
                  portrait: `${origin}/files/pexels-photos/${id}/pexels-photo-${id}.jpeg?auto=compress&cs=tinysrgb&fit=crop&h=1200&w=800`,
                  landscape: `${origin}/files/pexels-photos/${id}/pexels-photo-${id}.jpeg?auto=compress&cs=tinysrgb&fit=crop&h=627&w=1200`,
                  tiny: `${origin}/files/pexels-photos/${id}/pexels-photo-${id}.jpeg?auto=compress&cs=tinysrgb&dpr=1&fit=crop&h=200&w=280`,
                },
                liked: false, alt: "City at night",
              })),
            });
          return Response.json({
            page: 1, per_page: Number(q.get("per_page")), total_results: 1, url: `${origin}/videos/search`,
            videos: [{
              id: 2001, width: 2160, height: 3840, duration: 14, url: "https://www.pexels.com/video/city-2001/",
              image: `${origin}/files/videos/2001/preview.jpeg`, full_res: null, tags: [],
              user: { id: 9, name: "John Roe", url: "https://www.pexels.com/@john" },
              video_files: [
                { id: 1, quality: "uhd", file_type: "video/mp4", width: 2160, height: 3840, fps: 30, link: `${origin}/files/video-files/2001/uhd_2160_3840_30fps.mp4` },
                { id: 2, quality: "hd", file_type: "video/mp4", width: 1080, height: 1920, fps: 30, link: `${origin}/files/video-files/2001/hd_1080_1920_30fps.mp4` },
                { id: 3, quality: "sd", file_type: "video/mp4", width: 540, height: 960, fps: 30, link: `${origin}/files/video-files/2001/sd_540_960_30fps.mp4` },
                { id: 4, quality: "hls", file_type: "video/hls", width: null, height: null, fps: null, link: `${origin}/files/hls/2001.m3u8` },
              ],
              video_pictures: [{ id: 1, nr: 0, picture: `${origin}/files/videos/2001/pictures/0.jpg` }],
            }],
          });
        }
        if (url.pathname === "/api/" || url.pathname === "/api/videos/") {
          if (q.get("key") !== "test-pixabay-key") return new Response("[ERROR 400] Invalid or missing API key", { status: 400 });
          if (!q.get("q") || Number(q.get("per_page")) < 3) problems.push(`pixabay params: ${url.search}`);
          if (url.pathname === "/api/") {
            if (q.get("orientation") !== "vertical" || q.get("image_type") !== "photo") problems.push(`pixabay photo params: ${url.search}`);
            return Response.json({
              total: 2, totalHits: 2,
              hits: [3001, 3002].map((id) => ({
                id, pageURL: `https://pixabay.com/photos/city-${id}/`, type: "photo", tags: "city, night",
                previewURL: `${origin}/files/pixabay/${id}_150.jpg`, previewWidth: 100, previewHeight: 150,
                webformatURL: `${origin}/files/pixabay/${id}_640.jpg`, webformatWidth: 427, webformatHeight: 640,
                largeImageURL: `${origin}/files/pixabay/${id}_1280.jpg`, imageWidth: 3000, imageHeight: 4500, imageSize: 2000000,
                views: 1, downloads: 1, likes: 1, comments: 0, user_id: 42, user: "pixuser", userImageURL: "",
              })),
            });
          }
          const rendition = (id: number, name: string, w: number, h: number) => ({
            url: `${origin}/files/pixabay-video/${id}_${name}.mp4`, width: w, height: h, size: 1000, thumbnail: `${origin}/files/pixabay-video/${id}_${name}.jpg`,
          });
          return Response.json({
            total: 2, totalHits: 2,
            hits: [
              { id: 4001, pageURL: "https://pixabay.com/videos/id-4001/", type: "film", tags: "city", duration: 12, user_id: 43, user: "landscaper",
                videos: { large: rendition(4001, "large", 1920, 1080), medium: rendition(4001, "medium", 1280, 720), small: rendition(4001, "small", 640, 360), tiny: rendition(4001, "tiny", 480, 270) } },
              { id: 4002, pageURL: "https://pixabay.com/videos/id-4002/", type: "film", tags: "city", duration: 9, user_id: 44, user: "verticaler",
                videos: { large: rendition(4002, "large", 2160, 3840), medium: rendition(4002, "medium", 1080, 1920), small: rendition(4002, "small", 720, 1280), tiny: rendition(4002, "tiny", 360, 640) } },
            ],
          });
        }
        return new Response("not found", { status: 404 });
      },
    });
    servers.push(server);
    const base = `http://localhost:${server.port}`;
    const env = {
      PEXELS_API_KEY: "test-pexels-key", PIXABAY_API_KEY: "test-pixabay-key",
      VID_PEXELS_BASE_URL: base, VID_PIXABAY_BASE_URL: `${base}/api`,
    };

    const noKey = await vid(["stock", PROJECT, "city night"], {}, false);
    assert(noKey.hint.includes("PEXELS_API_KEY") && noKey.hint.includes("PIXABAY_API_KEY"), "no-key hint names both env vars");

    const search = await vid(["stock", PROJECT, "city night", "--count", "2"], env);
    assert(search.provider === "pexels" && search.orientation === "portrait", "defaults to pexels and portrait for a vertical project");
    const r1 = search.results[0];
    assert(r1.index === 1 && r1.id === "1001" && r1.author === "Jane Doe" && r1.license.includes("Pexels") && r1.preview && r1.pageUrl, "pexels photo result fields");

    const photoDl = await vid(["stock", PROJECT, "city night", "--count", "2", "--download", "1"], env);
    assert(photoDl.reusedSearch === true, "download reuses the cached search");
    assert(photoDl.downloaded[0].src === "assets/stock/pexels-1001.jpg", `pexels photo src (got ${photoDl.downloaded[0].src})`);
    assert(fileHits.some((h) => h.includes("pexels-photo-1001.jpeg") && h.includes("w=1080") && h.includes("h=1440")), `pexels photo sized to 1080 wide: ${fileHits}`);

    const pv = await vid(["stock", PROJECT, "city night", "--type", "video", "--download", "1"], env);
    assert(pv.downloaded[0].src === "assets/stock/pexels-2001.mp4", "pexels video src");
    assert(fileHits.some((h) => h.includes("hd_1080_1920_30fps.mp4")) && !fileHits.some((h) => h.includes("uhd_")), "pexels video picks the 1080x1920 file, not 4K");

    const xp = await vid(["stock", PROJECT, "city night", "--provider", "pixabay", "--count", "2", "--download", "1,2"], env);
    assert(xp.downloaded.map((d: any) => d.src).join() === "assets/stock/pixabay-3001.jpg,assets/stock/pixabay-3002.jpg", "pixabay photo srcs");
    assert(fileHits.some((h) => h.includes("3001_1280.jpg")), "pixabay photo uses largeImageURL");

    const xvSearch = await vid(["stock", PROJECT, "city night", "--provider", "pixabay", "--type", "video"], env);
    assert(xvSearch.results.length === 1 && xvSearch.results[0].id === "4002" && xvSearch.results[0].duration === 9, "pixabay video landscape hit filtered out for portrait");
    const xv = await vid(["stock", PROJECT, "city night", "--provider", "pixabay", "--type", "video", "--download", "1"], env);
    assert(xv.downloaded[0].src === "assets/stock/pixabay-4002.mp4" && fileHits.some((h) => h.includes("4002_medium.mp4")), "pixabay video picks the 1080x1920 medium rendition");

    await vid(["stock", PROJECT, "city night", "--count", "2", "--download", "1"], env);
    const bad = await vid(["stock", PROJECT, "city night", "--count", "2", "--download", "9"], env, false);
    assert(bad.error.includes("out of range"), "out-of-range pick explains itself");

    for (const f of ["pexels-1001.jpg", "pexels-2001.mp4", "pixabay-3001.jpg", "pixabay-3002.jpg", "pixabay-4002.mp4"]) {
      const p = join(projectPath, "assets", "stock", f);
      assert(existsSync(p), `${f} exists`);
      assert((await probe(p)).video, `${f} is a readable image/video`);
    }
    const credits = JSON.parse(readFileSync(join(projectPath, "assets", "stock", "CREDITS.json"), "utf8"));
    assert(credits.length === 5, `CREDITS.json has 5 de-duplicated entries (got ${credits.length})`);
    assert(credits.every((c: any) => c.author && c.pageUrl && c.license && c.licenseUrl && c.file.startsWith("assets/stock/")), "credits carry author, page, licence");
    assert(problems.length === 0, problems.join("; "));

    const project = readProject();
    project.layers.splice(1, 0, { type: "video", id: "broll", src: pv.downloaded[0].src, start: 0, end: 2, fit: "cover" });
    project.layers.push({ type: "image", id: "pic", src: photoDl.downloaded[0].src, start: 2, end: 4, box: { x: 0.1, y: 0.05, w: 0.8, h: 0.3 }, fit: "contain" });
    await Bun.write(join(projectPath, "project.json"), JSON.stringify(project, null, 2) + "\n");
    await vid(["validate", PROJECT]);
  });

  await section("giphy (mock)", async () => {
    const gif = join(work, "sticker.gif");
    const mp4 = join(work, "gif.mp4");
    sh([
      "ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi",
      "-i", "color=c=black@0:s=200x200:r=15:d=2,format=rgba,geq=r='255':g='30':b='30':a='if(lt(hypot(X-100\\,Y-(100+20*sin(2*PI*T)))\\,60)\\,255\\,0)'",
      "-filter_complex", "[0:v]split[a][b];[a]palettegen=reserve_transparent=1[p];[b][p]paletteuse=alpha_threshold=128", gif,
    ]);
    sh(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x240:r=25:d=2", "-pix_fmt", "yuv420p", "-c:v", "libx264", mp4]);
    const seen: string[] = [];
    const problems: string[] = [];
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        const origin = url.origin;
        if (url.pathname.startsWith("/media/")) {
          seen.push(url.pathname);
          if (url.searchParams.get("api_key")) problems.push("api key sent to media host");
          return new Response(Bun.file(url.pathname.endsWith(".mp4") ? mp4 : gif));
        }
        const m = url.pathname.match(/^\/v1\/(stickers|gifs)\/search$/);
        if (!m) return new Response("not found", { status: 404 });
        const q = url.searchParams;
        if (q.get("api_key") !== "test-giphy-key") return Response.json({ meta: { status: 401, msg: "Unauthorized" } }, { status: 401 });
        if (!q.get("q") || q.get("rating") !== "g" || !q.get("limit")) problems.push(`giphy params: ${url.search}`);
        const kind = m[1]!;
        const item = (id: string) => ({
          type: "gif", id, url: `https://giphy.com/${kind}/thumbs-up-${id}`, slug: `thumbs-up-${id}`, bitly_url: `https://gph.is/${id}`,
          embed_url: `https://giphy.com/embed/${id}`, username: "studio", source: "", title: `Thumbs Up ${kind === "stickers" ? "Sticker" : "GIF"} ${id}`,
          rating: "g", content_url: "", source_tld: "", source_post_url: "", is_sticker: kind === "stickers" ? 1 : 0,
          import_datetime: "2024-01-01 00:00:00", trending_datetime: "0000-00-00 00:00:00",
          user: { avatar_url: "", banner_url: "", profile_url: "https://giphy.com/studio/", username: "studio", display_name: "Studio", is_verified: true },
          images: {
            original: {
              height: "200", width: "200", size: "40000", url: `${origin}/media/${id}/giphy.gif?cid=abc&rid=giphy.gif`,
              mp4_size: "30000", mp4: `${origin}/media/${id}/giphy.mp4?cid=abc&rid=giphy.mp4`, webp_size: "20000",
              webp: `${origin}/media/${id}/giphy.webp`, frames: "30", hash: "abc",
            },
            fixed_height: { height: "200", width: "200", size: "40000", url: `${origin}/media/${id}/200.gif` },
            preview_gif: { height: "100", width: "100", size: "5000", url: `${origin}/media/${id}/giphy-preview.gif` },
          },
          alt_text: "",
        });
        return Response.json({
          data: ["Abc123", "Def456"].map(item).slice(0, Number(q.get("limit"))),
          pagination: { total_count: 2, count: 2, offset: 0 },
          meta: { status: 200, msg: "OK", response_id: "resp1" },
        });
      },
    });
    servers.push(server);
    const env = { GIPHY_API_KEY: "test-giphy-key", VID_GIPHY_BASE_URL: `http://localhost:${server.port}` };

    const noKey = await vid(["giphy", PROJECT, "thumbs up"], {}, false);
    assert(noKey.error.includes("GIPHY_API_KEY") && noKey.hint.includes("developers.giphy.com"), "missing key names GIPHY_API_KEY and where to get one");
    const search = await vid(["giphy", PROJECT, "thumbs up", "--count", "2"], env);
    const r = search.results[0];
    assert(search.type === "stickers" && search.results.length === 2, "defaults to stickers");
    assert(r.index === 1 && r.id === "Abc123" && r.title && r.width === 200 && r.height === 200 && r.frames === 30 && r.pageUrl && r.preview, "giphy result fields");
    assert(search.attribution.includes("Powered by GIPHY"), "attribution reminder");

    const dl = await vid(["giphy", PROJECT, "thumbs up", "--count", "2", "--download", "1"], env);
    const d = dl.downloaded[0];
    assert(dl.reusedSearch && d.src === "assets/giphy/giphy-Abc123.mov" && d.hasAlpha, `sticker saved as alpha mov (got ${JSON.stringify(d)})`);
    assert(seen.includes("/media/Abc123/giphy.gif"), "sticker downloads the original GIF, not the mp4");
    const info = await probe(join(projectPath, d.src));
    assert(info.video!.codec === "prores" && info.video!.hasAlpha && Math.abs(info.video!.fps - 30) < 0.01, `sticker is ProRes 4444 with alpha at 30 fps (${info.video!.codec} ${info.video!.pixFmt} ${info.video!.fps})`);
    assert(Math.abs(info.duration - 2) < 0.1, `sticker keeps its 2 s length (got ${info.duration})`);

    const gifDl = await vid(["giphy", PROJECT, "thumbs up", "--type", "gifs", "--download", "2"], env);
    assert(gifDl.downloaded[0].src === "assets/giphy/giphy-Def456.mp4" && seen.includes("/media/Def456/giphy.mp4"), "gif uses the mp4 rendition");
    const gi = await probe(join(projectPath, gifDl.downloaded[0].src));
    assert(gi.video!.codec === "h264" && Math.abs(gi.video!.fps - 30) < 0.01, "gif is H.264 at 30 fps");
    const credits = JSON.parse(readFileSync(join(projectPath, "assets", "giphy", "CREDITS.json"), "utf8"));
    assert(credits.length === 2 && credits.every((c: any) => c.attribution === "Powered by GIPHY" && c.pageUrl), "CREDITS.json has both with attribution");
    assert(problems.length === 0, problems.join("; "));

    const project = readProject();
    project.duration = 8;
    project.layers.push(
      { type: "color", id: "giphy-bg", color: "#2040c0", start: 5, end: 8 },
      { type: "video", id: "sticker", src: d.src, loop: true, start: 5, end: 8, box: { x: 0.25, y: 0.1, w: 0.5, h: 0.28 }, fit: "contain" },
    );
    await Bun.write(join(projectPath, "project.json"), JSON.stringify(project, null, 2) + "\n");
    const snap = await vid(["snapshot", PROJECT, "--at", "6.5"]);
    const [w, h] = snap.resolution.split("x").map(Number);
    const size = Math.min(0.5 * w, 0.28 * h);
    const cx = Math.round(0.5 * w);
    const cy = Math.round(0.1 * h + 0.14 * h);
    const centre = pixel(snap.frames[0].image, cx, cy);
    const corner = pixel(snap.frames[0].image, Math.round(cx - size / 2 + 3), Math.round(cy - size / 2 + 3));
    console.log(`    snapshot ${snap.resolution}: sticker centre rgb(${centre}), sticker corner rgb(${corner})`);
    assert(centre[0] > 200 && centre[1] < 80 && centre[2] < 80, `sticker colour (red) at its centre, got rgb(${centre})`);
    assert(Math.abs(corner[0] - 0x20) < 25 && Math.abs(corner[1] - 0x40) < 25 && Math.abs(corner[2] - 0xc0) < 25, `background shows through the transparent corner, got rgb(${corner})`);
  });

  await section("youtube (real network)", async () => {
    let search: any;
    try {
      search = await vid(["youtube", "search", "big buck bunny", "--count", "3"]);
    } catch (e) {
      throw new Error(`REAL youtube search failed: ${(e as Error).message}`);
    }
    assert(search.results.length >= 1, "search returned results");
    for (const r of search.results) assert(r.id && r.title && r.url, "result has id, title, url");
    console.log(`    results: ${search.results.map((r: any) => `${r.title} [${r.channel}, ${r.duration}s]`).join(" | ")}`);
    const official = (results: any[]) =>
      results.find((r) => r.id === "aqz-KE-bpKQ") ?? results.find((r) => /blender/i.test(r.channel ?? "") && (r.duration ?? 0) > 60);
    let pick = official(search.results);
    if (!pick) {
      const more = await vid(["youtube", "search", "Big Buck Bunny Blender Foundation official", "--count", "5"]);
      pick = official(more.results) ?? search.results.find((r: any) => /big buck bunny/i.test(r.title) && (r.duration ?? 0) > 60) ?? search.results[0];
    }
    console.log(`    clipping ${pick.title} (${pick.url})`);
    let clip: any;
    try {
      clip = await vid(["youtube", "clip", PROJECT, pick.url, "--from", "0:30", "--to", "34", "--name", "bbb"]);
    } catch (e) {
      throw new Error(`REAL youtube clip of ${pick.url} failed: ${(e as Error).message}`);
    }
    assert(clip.src === "assets/youtube/bbb.mp4", "clip src");
    const info = await probe(join(projectPath, clip.src));
    assert(Math.abs(info.duration - 4) <= 0.1, `clip is about 4 s (got ${info.duration})`);
    assert(Math.abs(info.video!.fps - 30) < 0.01, `clip is 30 fps (got ${info.video!.fps})`);
    assert(info.video!.codec === "h264", `clip is H.264 (got ${info.video!.codec})`);
    assert(info.video!.height <= 1080, "clip is at most 1080 high");
    assert(typeof clip.rights === "string" && clip.rights.includes("rights"), "rights reminder present");
    const sources = JSON.parse(readFileSync(join(projectPath, "assets", "youtube", "SOURCES.json"), "utf8"));
    assert(sources.some((s: any) => s.file === clip.src && s.url && s.title && s.section.from === 30 && s.section.to === 34 && s.downloadedAt), "SOURCES.json records the clip");
    console.log(`    ${pick.url} -> ${info.video!.width}x${info.video!.height} ${info.video!.fps} fps ${info.video!.codec}, ${info.duration}s; licence: ${clip.source.license ?? "unknown"}`);
    if (clip.warnings) console.log(`    yt-dlp warnings: ${clip.warnings.join(" | ")}`);
  });
} catch (e) {
  console.log(`FAILED setup: ${(e as Error).message}`);
  failures.push("setup");
} finally {
  for (const s of servers) s.stop(true);
  rmSync(projectPath, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
}

console.log(failures.length ? `\n${failures.length} section(s) failed: ${failures.join(", ")}` : "\nall integration tests passed");
process.exit(failures.length ? 1 : 0);
