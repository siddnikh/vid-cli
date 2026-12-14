import { existsSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Command } from "../lib/command";
import { CACHE_HOME, CONFIG_DIR, getEnv, loadUserConfig } from "../lib/config";
import { allProviders, defaultProviderName } from "../lib/transcribe";
import { DEFAULT_LOCAL_MODEL, findWhisperBin, MODELS_DIR, modelPath, WHISPER_SRC, WHISPER_VERSION } from "../lib/transcribe/local";
import { ensureDir, run, VidError } from "../lib/utils";

const mb = (bytes: number) => Number((bytes / 1024 / 1024).toFixed(1));

async function firstLine(cmd: string[]) {
  const bin = Bun.which(cmd[0]!);
  if (!bin) return undefined;
  const res = await run([bin, ...cmd.slice(1)]).catch(() => undefined);
  return { path: bin, version: (res?.stdout.toString() || res?.stderr || "").trim().split("\n")[0] };
}

function installedModels() {
  if (!existsSync(MODELS_DIR)) return [];
  return readdirSync(MODELS_DIR)
    .filter((f) => /^ggml-.+\.bin$/.test(f))
    .map((f) => ({ model: f.slice(5, -4), sizeMB: mb(statSync(join(MODELS_DIR, f)).size) }));
}

async function status() {
  const providers = allProviders();
  const whisper = findWhisperBin();
  return {
    ffmpeg: (await firstLine(["ffmpeg", "-version"])) ?? null,
    whisper: whisper ? { path: whisper } : null,
    models: installedModels(),
    modelsDir: MODELS_DIR,
    ytDlp: (await firstLine(["yt-dlp", "--version"])) ?? null,
    keys: Object.fromEntries(providers.filter((p) => p.envKey).map((p) => [p.envKey!, !!getEnv(p.envKey!)])),
    transcribe: {
      default: defaultProviderName(),
      providers: providers.map((p) => ({
        name: p.name,
        description: p.description,
        ready: p.envKey ? !!getEnv(p.envKey) : p.name === "local" ? !!whisper && installedModels().length > 0 : true,
      })),
      custom: Object.keys(loadUserConfig().transcribe?.providers ?? {}),
    },
    configDir: CONFIG_DIR,
    next: whisper && installedModels().length ? undefined : 'run "vid setup whisper" for free local transcription',
  };
}

async function sh(cmd: string[], cwd?: string) {
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [stderr, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited, new Response(proc.stdout).text()]);
  if (code !== 0) throw new VidError(`${cmd.slice(0, 3).join(" ")} failed:\n${stderr.trim().split("\n").slice(-8).join("\n")}`);
}

async function buildWhisper() {
  for (const tool of ["git", "cmake"])
    if (!Bun.which(tool)) throw new VidError(`${tool} is needed to build whisper.cpp`, `install it with "brew install ${tool}", or "brew install whisper-cpp"`);
  if (!existsSync(join(WHISPER_SRC, "CMakeLists.txt"))) {
    rmSync(WHISPER_SRC, { recursive: true, force: true });
    ensureDir(dirname(WHISPER_SRC));
    await sh(["git", "clone", "--depth", "1", "--branch", WHISPER_VERSION, "https://github.com/ggml-org/whisper.cpp", WHISPER_SRC]);
  }
  await sh(["cmake", "-B", "build", "-DCMAKE_BUILD_TYPE=Release"], WHISPER_SRC);
  await sh(["cmake", "--build", "build", "--config", "Release", "-j", "--target", "whisper-cli"], WHISPER_SRC);
  const bin = findWhisperBin();
  if (!bin) throw new VidError("whisper.cpp built but whisper-cli was not found", `look in ${join(WHISPER_SRC, "build", "bin")}`);
  return bin;
}

async function downloadModel(model: string) {
  const dest = modelPath(model);
  const partial = `${dest}.partial`;
  ensureDir(MODELS_DIR);
  const url = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${model}.bin`;
  let res: Response;
  try {
    res = await fetch(url);
  } catch (e) {
    throw new VidError(`download failed: ${(e as Error).message}`, "check the network connection, then retry");
  }
  if (!res.ok || !res.body) throw new VidError(`model ${model} not found (HTTP ${res.status})`, "model names look like base.en, small.en, small, medium.en, large-v3-turbo");
  // Bun.write(path, response) can leave the event loop empty and exit silently mid-download, so stream explicitly.
  const writer = Bun.file(partial).writer();
  try {
    for await (const chunk of res.body) writer.write(chunk);
    await writer.end();
    const expected = Number(res.headers.get("content-length") ?? 0);
    if (expected && Bun.file(partial).size !== expected) throw new Error(`got ${Bun.file(partial).size} of ${expected} bytes`);
  } catch (e) {
    rmSync(partial, { force: true });
    throw new VidError(`download of ${model} interrupted: ${(e as Error).message}`, "run the command again");
  }
  renameSync(partial, dest);
  return dest;
}

const command: Command = {
  usage: "vid setup [whisper] [--model base.en]",
  summary: "show what is installed; \"setup whisper\" installs local transcription",
  async run({ positional, flags }) {
    const [what] = positional;
    if (!what) return status();
    if (what !== "whisper") throw new VidError(`unknown setup target: ${what}`, 'use "vid setup" or "vid setup whisper"');
    const model = typeof flags.model === "string" ? flags.model : DEFAULT_LOCAL_MODEL;
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(model)) throw new VidError(`invalid model name: ${model}`, "e.g. base.en, small.en, large-v3-turbo");
    const started = performance.now();
    let bin = findWhisperBin();
    const built = !bin;
    if (!bin) bin = await buildWhisper();
    const path = modelPath(model);
    const downloaded = !existsSync(path);
    if (downloaded) await downloadModel(model);
    return {
      whisper: bin,
      built,
      model,
      modelPath: path,
      sizeMB: mb(statSync(path).size),
      downloaded,
      seconds: Number(((performance.now() - started) / 1000).toFixed(1)),
      cacheDir: CACHE_HOME,
      next: `transcribe with "vid transcribe <project> --provider local${model === DEFAULT_LOCAL_MODEL ? "" : ` --model ${model}`}"`,
    };
  },
};

export default command;
