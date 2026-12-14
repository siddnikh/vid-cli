import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { PROJECTS_DIR } from "../src/lib/utils";
const ROOT = resolve(import.meta.dir, "..");
const NAME = "test-mcp";
const DIR = join(PROJECTS_DIR, NAME);
const FILE = join(DIR, "project.json");

let failures = 0;
function check(label: string, cond: unknown, detail?: unknown) {
  if (cond) console.log(`ok    ${label}`);
  else {
    failures++;
    console.log(`FAIL  ${label}${detail === undefined ? "" : `\n      ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 800)}`}`);
  }
}

type Content = { type: string; text?: string; data?: string; mimeType?: string }[];
const textOf = (r: unknown) => ((r as { content: Content }).content).find((c) => c.type === "text")?.text ?? "";
const jsonOf = (r: unknown) => {
  try {
    return JSON.parse(textOf(r));
  } catch {
    return undefined;
  }
};

rmSync(DIR, { recursive: true, force: true });

const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
const transport = new StdioClientTransport({ command: process.execPath, args: [join(ROOT, "src", "cli.ts"), "mcp"], cwd: ROOT, env, stderr: "inherit" });
const client = new Client({ name: "vid-test", version: "0.0.0" });

try {
  await client.connect(transport);
  check("server reports instructions", (client.getInstructions() ?? "").includes("project.json"));

  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  console.log(`      tools: ${names.join(", ")}`);
  const builtins = ["doctor", "schema", "list", "assets", "new", "ingest", "validate", "keytest", "analyze", "snapshot", "preview", "render", "clean", "version"];
  for (const b of [...builtins.map((b) => `vid_${b}`), "vid_get_project", "vid_write_project"]) check(`tool ${b} listed`, names.includes(b));
  check("no vid_mcp tool", !names.includes("vid_mcp"));

  const doctor = await client.callTool({ name: "vid_doctor", arguments: {} });
  check("vid_doctor ok", jsonOf(doctor)?.ok === true && !doctor.isError, textOf(doctor));

  const version = await client.callTool({ name: "vid_version", arguments: {} });
  check("vid_version returns package version", jsonOf(version)?.version === (await Bun.file(new URL("../package.json", import.meta.url)).json()).version, textOf(version));

  const created = await client.callTool({ name: "vid_new", arguments: { project: NAME, format: "vertical" } });
  check("vid_new creates project", jsonOf(created)?.ok === true && existsSync(FILE), textOf(created));

  const list = await client.callTool({ name: "vid_list", arguments: {} });
  check("vid_list includes project", (jsonOf(list)?.projects ?? []).some((p: { name: string }) => p.name === NAME), textOf(list));

  const got = await client.callTool({ name: "vid_get_project", arguments: { project: NAME } });
  const original = textOf(got);
  check("vid_get_project returns project.json", JSON.parse(original).name === NAME, original);

  const before = await Bun.file(FILE).bytes();
  const bad = await client.callTool({
    name: "vid_write_project",
    arguments: { project: NAME, json: JSON.stringify({ ...JSON.parse(original), format: "square" }) },
  });
  const after = await Bun.file(FILE).bytes();
  check("invalid write is rejected", bad.isError === true && textOf(bad).includes("restored"), textOf(bad));
  check("invalid write restores the file byte for byte", Buffer.from(before).equals(Buffer.from(after)));

  const notJson = await client.callTool({ name: "vid_write_project", arguments: { project: NAME, json: "{ nope" } });
  check("malformed JSON is rejected", notJson.isError === true && Buffer.from(before).equals(Buffer.from(await Bun.file(FILE).bytes())), textOf(notJson));

  const edited = JSON.parse(original);
  edited.duration = 2;
  edited.layers.push({ type: "text", id: "hello", text: "MCP test", y: 0.3, size: 0.06, background: "#000000" });
  const good = await client.callTool({ name: "vid_write_project", arguments: { project: NAME, json: edited } });
  const saved = JSON.parse(await Bun.file(FILE).text());
  check("valid write is accepted", !good.isError && jsonOf(good)?.ok === true, textOf(good));
  check("valid write is on disk", saved.duration === 2 && saved.layers.some((l: { id: string }) => l.id === "hello"));

  const snap = await client.callTool({ name: "vid_snapshot", arguments: { project: NAME, at: [0.5] } });
  const images = (snap.content as Content).filter((c) => c.type === "image");
  check("vid_snapshot returns an image", !snap.isError && images.length === 1 && images[0]!.mimeType === "image/png", textOf(snap));
  const png = images[0]?.data ? Buffer.from(images[0].data, "base64") : Buffer.alloc(0);
  check("snapshot image is a PNG", png.subarray(1, 4).toString() === "PNG", png.length);

  const clip = join(tmpdir(), `vid-test-mcp-${process.pid}.mp4`);
  const gen = Bun.spawnSync([
    "ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0x2fa84f:s=540x960:d=2:r=30",
    "-vf", "drawbox=x=170:y=300:w=200:h=500:color=0xc08060:t=fill", "-pix_fmt", "yuv420p", clip,
  ]);
  check("generated a green screen clip", gen.exitCode === 0, gen.stderr.toString());
  const ingested = await client.callTool({ name: "vid_ingest", arguments: { project: NAME, file: clip, name: "take1" } });
  rmSync(clip, { force: true });
  check("vid_ingest imports the clip", jsonOf(ingested)?.ok === true, textOf(ingested));
  const withSubject = JSON.parse(await Bun.file(FILE).text());
  withSubject.layers.splice(1, 0, { type: "subject", id: "me", src: jsonOf(ingested)?.src ?? "media/take1.mov" });
  const wrote = await client.callTool({ name: "vid_write_project", arguments: { project: NAME, json: withSubject } });
  check("subject layer written", !wrote.isError, textOf(wrote));
  const key = await client.callTool({ name: "vid_keytest", arguments: { project: NAME, at: 1, similarity: 0.14, clipBlack: 0.1 } });
  const keyImages = (key.content as Content).filter((c) => c.type === "image");
  check("vid_keytest returns an image", !key.isError && keyImages.length === 1, textOf(key));
  check("vid_keytest passes camelCase key flags", jsonOf(key)?.settings?.similarity === 0.14 && jsonOf(key)?.settings?.clipBlack === 0.1, jsonOf(key)?.settings);

  const missing = await client.callTool({ name: "vid_validate", arguments: { project: "does-not-exist-xyz" } });
  check("failing command sets isError with the JSON error", missing.isError === true && jsonOf(missing)?.ok === false, textOf(missing));
} catch (e) {
  failures++;
  console.log(`FAIL  ${(e as Error).stack ?? e}`);
} finally {
  await client.close().catch(() => {});
  rmSync(DIR, { recursive: true, force: true });
}

console.log(failures ? `\n${failures} check(s) failed` : "\nall MCP checks passed");
process.exit(failures ? 1 : 0);
