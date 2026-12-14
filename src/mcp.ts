import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import pkg from "../package.json";
import { PROJECTS_DIR, ROOT } from "./lib/utils";

const CLI = join(ROOT, "src", "cli.ts");
const COMMANDS_DIR = join(ROOT, "src", "commands");

const INSTRUCTIONS = `vid is an agent-first green screen video editor. Each video is one project.json in $VID_HOME/projects/<name>/ (default ~/Movies/vid) (layers drawn bottom to top, audio tracks, times in seconds, positions as fractions of the canvas); every tool runs a vid command and returns its JSON ({"ok":true,...} or {"ok":false,"error","hint"}). Read "hint" and "next".

The loop:
1. vid_new (with subject = path to the green screen recording) creates the project and imports the footage.
2. vid_keytest returns a three-panel image (original, cutout over magenta, matte). Look at it, tune similarity/blend/despill/choke, then write the values into the subject layer's "key".
3. vid_analyze tells you where the person is on the canvas and returns freeRegions with ready-to-paste boxes for pictures and text.
4. Edit the project with vid_get_project and vid_write_project (it validates and rolls back invalid JSON). vid_schema has the full format.
5. vid_snapshot returns composed frames as images. Look at them: nothing over the face, text readable, no green fringe.
6. vid_preview renders a fast half-resolution video; vid_render writes projects/<name>/renders/final.mp4.
Always do steps 2 and 5. Keep text out of the face area; on vertical videos keep important text between y 0.1 and 0.75.`;

type FlagValue = string | number | boolean | string[] | number[] | undefined;
type Input = Record<string, FlagValue>;

type Spec = {
  name: string;
  command: string[];
  description: string;
  positional?: string[];
  shape: z.ZodRawShape;
  flagNames?: Record<string, string>;
  images?: (result: Record<string, unknown>) => string[];
  plugin?: string;
};

const project = z.string().describe("project name (folder under projects/)");
const num = (d: string) => z.number().optional().describe(d);
const str = (d: string) => z.string().optional().describe(d);
const bool = (d: string) => z.boolean().optional().describe(d);
const times = (d: string) => z.union([z.string(), z.array(z.number())]).describe(d);
const layer = str("subject layer id (default: the first subject layer)");

const keyFlags = {
  at: num("time in seconds of the source recording to test (default 2)"),
  similarity: num("0.01-1: raise if background stays in the matte, lower if the person gets holes"),
  blend: num("0-1: edge softness; 0.08-0.12 helps hair"),
  despill: num("0-1: removes green spill on edges"),
  choke: num("integer 0-4: shrink the matte edge by N pixels"),
  clipBlack: num("0-0.5: raise to remove faint background haze"),
  clipWhite: num("0.5-1: lower if the person is grey instead of white in the matte"),
  color: str("screen colour as #rrggbb, or auto"),
};

const imagePaths = (r: Record<string, unknown>) => {
  const frames = Array.isArray(r.frames) ? (r.frames as { image?: unknown }[]) : [];
  return [r.image, ...frames.map((f) => f.image)].filter((p): p is string => typeof p === "string");
};

const SPECS: Spec[] = [
  { name: "doctor", command: ["doctor"], description: "Check that ffmpeg has the encoders and filters vid needs.", shape: {} },
  { name: "schema", command: ["schema"], description: "Return the JSON Schema of project.json (the full editing format).", shape: {} },
  { name: "list", command: ["list"], description: "List projects.", shape: {} },
  {
    name: "assets",
    command: ["assets"],
    description: 'List shared library files (reference them as "@lib/<path>" in project.json).',
    shape: { type: z.enum(["image", "video", "audio", "font"]).optional().describe("only this kind") },
  },
  {
    name: "new",
    command: ["new"],
    description: "Create a project. With subject, imports the green screen recording and detects the screen colour.",
    positional: ["project"],
    shape: {
      project,
      format: z.enum(["vertical", "horizontal"]).describe("vertical 1080x1920 or horizontal 1920x1080"),
      subject: str("absolute path to the green screen recording"),
    },
  },
  {
    name: "ingest",
    command: ["ingest"],
    description: "Import another recording into a project's media/ folder (HDR to SDR, constant frame rate).",
    positional: ["project", "file"],
    shape: {
      project,
      file: z.string().describe("absolute path to the recording"),
      name: str("media name, e.g. take2"),
      fps: num("output frame rate"),
      force: bool("overwrite an existing media file of the same name"),
    },
  },
  {
    name: "validate",
    command: ["validate"],
    description: "Parse project.json and return the resolved timeline (layer start/end, clips, audio).",
    positional: ["project"],
    shape: { project },
  },
  {
    name: "keytest",
    command: ["keytest"],
    description:
      "Render a three-panel key check (original, cutout over magenta, alpha matte) and return it as an image. Look at it before rendering.",
    positional: ["project"],
    shape: { project, layer, ...keyFlags },
    images: imagePaths,
  },
  {
    name: "analyze",
    command: ["analyze"],
    description: "Where the subject sits on the canvas, free regions with ready-to-paste boxes, and key warnings.",
    positional: ["project"],
    shape: { project, layer },
  },
  {
    name: "snapshot",
    command: ["snapshot"],
    description: "Render composed frames at the given output times and return them as images.",
    positional: ["project"],
    shape: {
      project,
      at: times('times in seconds, e.g. "1,4.5,9" or [1, 4.5, 9]'),
      final: bool("full resolution instead of preview size"),
    },
    images: imagePaths,
  },
  {
    name: "preview",
    command: ["preview"],
    description: "Fast half-resolution render. Use from/to to render one section.",
    positional: ["project"],
    shape: { project, from: num("start second"), to: num("end second") },
  },
  {
    name: "render",
    command: ["render"],
    description: "Full quality render to projects/<name>/renders/final.mp4 (or a section with from/to).",
    positional: ["project"],
    shape: { project, from: num("start second"), to: num("end second") },
  },
  {
    name: "clean",
    command: ["clean"],
    description: "Delete a project's cached keyed footage.",
    positional: ["project"],
    shape: { project },
  },
  { name: "version", command: ["version"], description: "Return the vid version.", shape: {}, plugin: "version" },
  {
    name: "transcribe",
    command: ["transcribe"],
    description: "Word-level transcript of the subject recording (local whisper.cpp or a cloud provider).",
    positional: ["project"],
    shape: {
      project,
      layer,
      provider: str("local, groq, openai, deepgram, assemblyai, elevenlabs, or a custom provider name"),
      model: str("provider model name"),
      language: str("language code, e.g. en"),
      prompt: str("vocabulary hint for the provider, e.g. names and jargon"),
      force: bool("transcribe again even if a transcript exists"),
    },
    plugin: "transcribe",
  },
  {
    name: "setup",
    command: ["setup"],
    description: "Install optional local tools (e.g. what = whisper downloads a whisper.cpp model).",
    positional: ["what"],
    shape: { what: z.string().optional().describe("e.g. whisper"), model: str("model name") },
    plugin: "setup",
  },
  {
    name: "cuts",
    command: ["cuts"],
    description: "Propose clips that remove pauses (and retakes) from the subject; apply writes them into project.json.",
    positional: ["project"],
    shape: {
      project,
      layer,
      minPause: num("shortest pause in seconds to cut (default 0.35)"),
      pad: num("seconds of padding kept around speech (default 0.08)"),
      noise: num("silence threshold in dB (default -35); lower it if the voice is quiet"),
      apply: bool("write the proposed clips into project.json"),
    },
    flagNames: { minPause: "min-pause" },
    plugin: "cuts",
  },
  {
    name: "clean_audio",
    command: ["clean-audio"],
    description: "Clean up and repair the subject's voice (noise reduction, echo removal, declick, declip, EQ, loudness). Timing is unchanged.",
    positional: ["project"],
    shape: {
      project,
      layer,
      provider: z.enum(["local", "elevenlabs"]).optional(),
      strength: z.enum(["light", "medium", "strong"]).optional(),
      target: num("loudness target in LUFS (default -14)"),
      echo: z.enum(["light", "medium", "strong"]).optional().describe("reduce room echo and reverb"),
      denoise: z.enum(["fft", "neural"]).optional().describe("noise reduction method (default fft)"),
      declick: bool("remove clicks and pops"),
      declip: z.enum(["auto", "force"]).optional().describe("repair clipped peaks: auto runs only when clipping is detected"),
      voice: z.enum(["warm", "clear", "broadcast"]).optional().describe("EQ preset for the voice"),
      engine: z.enum(["auto", "deepfilter", "builtin"]).optional().describe("auto uses DeepFilterNet through uv when available (first run downloads about 1.4 GB); builtin needs no Python"),
    },
    plugin: "clean-audio",
  },
  {
    name: "stock",
    command: ["stock"],
    description: "Search stock photos or videos and optionally download results into the project's assets/.",
    positional: ["project", "query"],
    shape: {
      project,
      query: z.string(),
      type: z.enum(["photo", "video"]).optional(),
      provider: z.enum(["pexels", "pixabay"]).optional(),
      orientation: str("landscape, portrait or square"),
      count: num("number of results"),
      download: times('result numbers to download, e.g. "1,3"').optional(),
    },
    plugin: "stock",
  },
  {
    name: "youtube_search",
    command: ["youtube", "search"],
    description: "Search YouTube videos.",
    positional: ["query"],
    shape: { query: z.string(), count: num("number of results") },
    plugin: "youtube",
  },
  {
    name: "youtube_clip",
    command: ["youtube", "clip"],
    description: "Download a section of a YouTube video into the project's assets/. Only use clips you have the rights to reuse.",
    positional: ["project", "url"],
    shape: {
      project,
      url: z.string(),
      from: z.union([z.number(), z.string()]).describe("start (seconds or mm:ss)"),
      to: z.union([z.number(), z.string()]).describe("end (seconds or mm:ss)"),
      name: str("file name for the clip"),
      maxHeight: num("maximum video height, e.g. 1080"),
    },
    flagNames: { maxHeight: "max-height" },
    plugin: "youtube",
  },
];

export function toArgs(spec: Pick<Spec, "command" | "positional" | "flagNames">, input: Input) {
  const args = [...spec.command];
  const positional = spec.positional ?? [];
  for (const key of positional) {
    const v = input[key];
    if (v !== undefined) args.push(String(v));
  }
  for (const [key, v] of Object.entries(input)) {
    if (positional.includes(key) || v === undefined || v === false) continue;
    const flag = `--${spec.flagNames?.[key] ?? key}`;
    if (v === true) args.push(flag);
    else args.push(flag, Array.isArray(v) ? v.join(",") : String(v));
  }
  return args;
}

export async function runCli(args: string[]) {
  const proc = Bun.spawn([process.execPath, CLI, ...args], {
    cwd: ROOT,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? "/usr/bin:/bin"}` },
  });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  let json: Record<string, unknown> | undefined;
  try {
    json = JSON.parse(stdout);
  } catch {}
  const text = json ? stdout.trim() : [stdout.trim(), stderr.trim() && `stderr:\n${stderr.trim().slice(-4000)}`].filter(Boolean).join("\n\n");
  return { ok: code === 0 && json?.ok !== false, json, text };
}

async function toolResult(args: string[], images?: Spec["images"]): Promise<CallToolResult> {
  const r = await runCli(args);
  const content: CallToolResult["content"] = [{ type: "text", text: r.text || `vid exited without output` }];
  if (r.ok && r.json && images) {
    for (const path of images(r.json)) {
      if (!existsSync(path)) continue;
      content.push({ type: "image", mimeType: "image/png", data: Buffer.from(await Bun.file(path).arrayBuffer()).toString("base64") });
    }
  }
  return { content, isError: !r.ok };
}

const errorResult = (error: string, hint?: string): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify({ ok: false, error, hint }, null, 2) }],
  isError: true,
});

function projectFile(name: string) {
  if (!/^[a-z0-9][a-z0-9-_]*$/i.test(name)) return undefined;
  return join(PROJECTS_DIR, name, "project.json");
}

const pluginCommands = () =>
  existsSync(COMMANDS_DIR) ? readdirSync(COMMANDS_DIR).filter((f) => f.endsWith(".ts")).map((f) => f.slice(0, -3)) : [];

export async function createServer() {
  const server = new McpServer({ name: "vid", version: (pkg as { version?: string }).version ?? "0.0.0" }, { instructions: INSTRUCTIONS });
  const plugins = pluginCommands();

  for (const spec of SPECS) {
    if (spec.plugin && !plugins.includes(spec.plugin)) continue;
    server.registerTool(`vid_${spec.name}`, { description: spec.description, inputSchema: spec.shape }, async (input) =>
      toolResult(toArgs(spec, input as Input), spec.images),
    );
  }

  const known = new Set(["mcp", ...SPECS.flatMap((s) => (s.plugin ? [s.plugin] : []))]);
  for (const name of plugins.filter((p) => !known.has(p))) {
    let description = `Run "vid ${name}".`;
    try {
      const mod = (await import(join(COMMANDS_DIR, `${name}.ts`))).default as { usage?: string; summary?: string };
      if (mod?.summary) description = `${mod.summary}. Usage: ${mod.usage ?? `vid ${name}`}`;
    } catch {}
    server.registerTool(
      `vid_${name.replace(/[^a-z0-9_]/gi, "_")}`,
      { description, inputSchema: { args: z.array(z.string()).default([]).describe("arguments after the command name, e.g. [\"my-video\", \"--flag\", \"value\"]") } },
      async ({ args }) => toolResult([name, ...args]),
    );
  }

  server.registerTool(
    "vid_get_project",
    { description: "Return the text of projects/<project>/project.json.", inputSchema: { project } },
    async ({ project: name }) => {
      const file = projectFile(name);
      if (!file || !existsSync(file)) return errorResult(`project ${name} not found`, "vid_list shows projects; vid_new creates one");
      return { content: [{ type: "text", text: await Bun.file(file).text() }] };
    },
  );

  server.registerTool(
    "vid_write_project",
    {
      description:
        "Replace projects/<project>/project.json with the given full JSON, then validate it. If validation fails the previous file is restored and the error is returned.",
      inputSchema: {
        project,
        json: z.union([z.string(), z.record(z.string(), z.unknown())]).describe("the complete project.json, as a JSON string or object"),
      },
    },
    async ({ project: name, json }) => {
      const file = projectFile(name);
      if (!file || !existsSync(file)) return errorResult(`project ${name} not found`, "create it with vid_new first");
      let parsed: unknown;
      try {
        parsed = typeof json === "string" ? JSON.parse(json) : json;
      } catch (e) {
        return errorResult(`invalid JSON: ${(e as Error).message}`, "nothing was written");
      }
      const previous = await Bun.file(file).bytes();
      await Bun.write(file, JSON.stringify(parsed, null, 2) + "\n");
      const r = await runCli(["validate", name]);
      if (!r.ok) {
        await Bun.write(file, previous);
        return {
          content: [{ type: "text", text: `${r.text}\n\nThe previous project.json was restored; nothing was changed.` }],
          isError: true,
        };
      }
      return { content: [{ type: "text", text: r.text }] };
    },
  );

  return server;
}

export async function serve() {
  const server = await createServer();
  const transport = new StdioServerTransport();
  transport.onclose = () => process.exit(0);
  process.stdin.on("end", () => process.exit(0));
  await server.connect(transport);
}
