#!/usr/bin/env bun
// Pre-publish check for the npm package. Run from the repo root:
//   bun scripts/release-check.ts            full check, prints one JSON object
//   bun scripts/release-check.ts --notes    prints the top CHANGELOG section (release notes)
//   bun scripts/release-check.ts --notes 0.2.0
//
// The full check packs the real tarball, checks its contents, checks versions,
// installs the tarball into a temp prefix and runs the installed `vid` from
// outside the repo. Exit code 0 only when every check passes.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const args = process.argv.slice(2);

type Section = { version: string; heading: string; body: string };

function changelogSections(): Section[] {
  const text = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8");
  const lines = text.split("\n");
  const sections: Section[] = [];
  let current: Section | null = null;
  for (const line of lines) {
    const m = line.match(/^## \[([^\]]+)\](.*)$/);
    if (m) {
      if (current) sections.push(current);
      current = { version: m[1]!, heading: line, body: "" };
    } else if (current) {
      current.body += line + "\n";
    }
  }
  if (current) sections.push(current);
  for (const s of sections) s.body = s.body.trim();
  return sections;
}

// --notes mode: used by the release workflow for the GitHub release body.
if (args[0] === "--notes") {
  const sections = changelogSections();
  const want = args[1]?.replace(/^v/, "");
  const section = want ? sections.find((s) => s.version === want) : sections[0];
  if (!section) {
    console.error(`no CHANGELOG section for ${want ?? "(top)"}`);
    process.exit(1);
  }
  console.log(section.body);
  process.exit(0);
}

type Check = { name: string; ok: boolean; detail?: unknown };
const checks: Check[] = [];
const warnings: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => checks.push({ name, ok, ...(detail === undefined ? {} : { detail }) });

function sh(cmd: string[], opts: { cwd?: string; env?: Record<string, string | undefined> } = {}) {
  const p = Bun.spawnSync(cmd, { cwd: opts.cwd ?? ROOT, env: { ...process.env, ...opts.env }, stdout: "pipe", stderr: "pipe" });
  return { code: p.exitCode, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}

function parseJson(s: string): any {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const work = mkdtempSync(join(tmpdir(), "vid-release-check-"));
let pack: { filename?: string; size?: number; unpackedSize?: number; entryCount?: number } = {};

try {
  // 1. Pack the real tarball.
  const packOut = sh(["npm", "pack", "--json", "--pack-destination", work]);
  const packJson = parseJson(packOut.stdout)?.[0];
  check("npm pack", packOut.code === 0 && !!packJson, packOut.code === 0 ? undefined : packOut.stderr.trim().slice(-500));
  if (!packJson) throw new Error("npm pack failed");

  pack = { filename: packJson.filename, size: packJson.size, unpackedSize: packJson.unpackedSize, entryCount: packJson.entryCount };
  const files: { path: string; mode: number; size: number }[] = packJson.files;
  const paths = files.map((f) => f.path);
  const has = (p: string | RegExp) => paths.some((x) => (typeof p === "string" ? x === p : p.test(x)));

  // 2. Required contents.
  const required: [string, string | RegExp][] = [
    ["bin/vid", "bin/vid"],
    ["src/cli.ts", "src/cli.ts"],
    ["src/mcp.ts", "src/mcp.ts"],
    ["src/commands/*", /^src\/commands\/.+\.ts$/],
    ["src/lib/*", /^src\/lib\/.+/],
    ["schema/project.schema.json", "schema/project.schema.json"],
    ["AGENTS.md", "AGENTS.md"],
    ["docs/agents/*", /^docs\/agents\/.+\.md$/],
    [".claude/skills/*", /^\.claude\/skills\/.+\/SKILL\.md$/],
    ["README.md", "README.md"],
    ["LICENSE", "LICENSE"],
    ["package.json", "package.json"],
  ];
  const missing = required.filter(([, p]) => !has(p)).map(([n]) => n);
  check("tarball has required files", missing.length === 0, missing.length ? { missing } : undefined);

  // 3. Forbidden contents.
  const forbidden: [string, RegExp][] = [
    ["scripts/", /^scripts\//],
    ["benchmarks/", /^benchmarks\//],
    ["docs/launch-video", /^docs\/launch-video/],
    ["docs/PLAN.md", /^docs\/PLAN\.md$/],
    ["node_modules", /(^|\/)node_modules\//],
    [".env*", /(^|\/)\.env/],
    ["projects/", /^projects\//],
    ["media files", /\.(mov|mp4|m4v|mkv|webm|avi|wav|mp3|m4a|aac|flac|ogg|png|jpe?g|gif|webp|heic|psd)$/i],
  ];
  const found = forbidden.map(([n, re]) => ({ rule: n, files: paths.filter((p) => re.test(p)) })).filter((x) => x.files.length);
  check("tarball has no excluded files", found.length === 0, found.length ? found : undefined);

  // 4. Executable bit on bin/vid (Homebrew runs it straight from the extracted tarball).
  const binEntry = files.find((f) => f.path === "bin/vid");
  check("bin/vid is executable in tarball", !!binEntry && (binEntry.mode & 0o111) !== 0, binEntry ? { mode: "0" + binEntry.mode.toString(8) } : undefined);

  // 5. Versions agree.
  const top = changelogSections()[0];
  check("CHANGELOG top entry matches package.json", top?.version === pkg.version, { packageJson: pkg.version, changelog: top?.version });
  if (top && /unreleased/i.test(top.heading)) {
    const msg = `CHANGELOG entry ${top.version} is still marked Unreleased: put the release date in before tagging`;
    // In the release workflow (a tag build) this is an error; locally it is a warning.
    if (process.env.GITHUB_REF_TYPE === "tag") check("CHANGELOG top entry is dated", false, msg);
    else warnings.push(msg);
  }

  const local = sh([join(ROOT, "bin/vid"), "version"]);
  const localVersion = parseJson(local.stdout)?.version;
  check("bin/vid version matches package.json", localVersion === pkg.version, { binVid: localVersion ?? local.stderr.trim().slice(-300) });

  // 6. Install the tarball into a temp prefix and run it from outside the repo.
  const prefix = join(work, "prefix");
  const home = join(work, "vid-home");
  const outside = join(work, "cwd");
  sh(["mkdir", "-p", prefix, home, outside]);
  const tgz = join(work, packJson.filename);
  const inst = sh(["npm", "install", "-g", "--prefix", prefix, "--no-audit", "--no-fund", tgz], { cwd: outside });
  check("npm install -g --prefix <tmp> <tgz>", inst.code === 0, inst.code === 0 ? undefined : inst.stderr.trim().slice(-800));

  const installedBin = join(prefix, "bin", "vid");
  const env = { VID_HOME: home, PATH: `${join(prefix, "bin")}:${process.env.PATH}` };
  const iv = sh([installedBin, "version"], { cwd: outside, env });
  const ivJson = parseJson(iv.stdout);
  check("installed vid version", ivJson?.ok === true && ivJson?.version === pkg.version, ivJson ?? { stdout: iv.stdout.slice(-300), stderr: iv.stderr.slice(-300) });

  const doc = sh([installedBin, "doctor"], { cwd: outside, env });
  const docJson = parseJson(doc.stdout);
  check("installed vid doctor", docJson?.ok === true, docJson?.ok === true ? undefined : docJson ?? { stdout: doc.stdout.slice(-500), stderr: doc.stderr.slice(-500) });

  const schema = sh([installedBin, "schema"], { cwd: outside, env });
  check("installed vid schema", schema.code === 0 && parseJson(schema.stdout) !== null, schema.code === 0 ? undefined : schema.stderr.slice(-300));

  const list = sh([installedBin, "list"], { cwd: outside, env });
  const listJson = parseJson(list.stdout);
  check("installed vid list uses VID_HOME", listJson?.ok === true && JSON.stringify(listJson).includes(home), listJson ?? list.stderr.slice(-300));
} catch (e) {
  if (!checks.some((c) => !c.ok)) check("release-check ran", false, String(e));
} finally {
  rmSync(work, { recursive: true, force: true });
}

const ok = checks.every((c) => c.ok);
const out = {
  ok,
  package: pkg.name,
  version: pkg.version,
  tarball: pack.filename,
  packedBytes: pack.size,
  packedKB: pack.size ? +(pack.size / 1024).toFixed(1) : undefined,
  unpackedBytes: pack.unpackedSize,
  fileCount: pack.entryCount,
  checks,
  warnings,
  ...(ok ? { next: `git tag v${pkg.version} && git push origin v${pkg.version}` } : { hint: "fix the failing checks above, then run bun scripts/release-check.ts again" }),
};
console.log(JSON.stringify(out, null, 2));
process.exit(ok ? 0 : 1);
