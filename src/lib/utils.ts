import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dir, "../..");
export const VID_HOME = process.env.VID_HOME ?? join(homedir(), process.platform === "darwin" ? "Movies" : "Videos", "vid");
export const PROJECTS_DIR = join(VID_HOME, "projects");
export const LIBRARY_DIR = join(VID_HOME, "library");
export const SCHEMA_URL = "https://raw.githubusercontent.com/siddnikh/vid-cli/main/schema/project.schema.json";
export const LIBRARY_PREFIX = "@lib/";

export class VidError extends Error {
  constructor(
    message: string,
    public hint?: string,
  ) {
    super(message);
  }
}

export function ok(result: Record<string, unknown>): never {
  console.log(JSON.stringify({ ok: true, ...result }, null, 2));
  process.exit(0);
}

export function fail(err: unknown): never {
  const e = err instanceof VidError ? err : new VidError(err instanceof Error ? err.message : String(err));
  console.log(JSON.stringify({ ok: false, error: e.message, hint: e.hint }, null, 2));
  process.exit(1);
}

export function ensureDir(path: string) {
  mkdirSync(path, { recursive: true });
  return path;
}

export function hash(...parts: unknown[]) {
  return createHash("sha1").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
}

export async function fileFingerprint(path: string) {
  const f = Bun.file(path);
  return `${path}:${f.size}:${f.lastModified}`;
}

export function resolveAsset(projectDir: string, src: string) {
  const path = src.startsWith(LIBRARY_PREFIX)
    ? join(LIBRARY_DIR, src.slice(LIBRARY_PREFIX.length))
    : isAbsolute(src)
      ? src
      : join(projectDir, src);
  if (!existsSync(path)) throw new VidError(`file not found: ${src}`, `run "vid assets" to list library files, or check the path relative to ${projectDir}`);
  return path;
}

export async function run(cmd: string[], opts: { stdin?: "ignore" } = {}) {
  const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "pipe", stdin: opts.stdin ?? "ignore" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout: Buffer.from(stdout), stderr };
}

export function parseFlags(argv: string[]) {
  const positional: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=", 2) as [string, string | undefined];
      const next = argv[i + 1];
      if (v !== undefined) flags[k] = v;
      else if (next !== undefined && !next.startsWith("--")) {
        flags[k] = next;
        i++;
      } else flags[k] = true;
    } else positional.push(a);
  }
  return { positional, flags };
}

export function parseTime(value: string | true | undefined, fallback = 0) {
  if (value === undefined || value === true) return fallback;
  if (value.includes(":")) {
    return value
      .split(":")
      .map(Number)
      .reduce((acc, n) => acc * 60 + n, 0);
  }
  const n = Number(value);
  if (Number.isNaN(n)) throw new VidError(`invalid time: ${value}`, "use seconds (12.5) or mm:ss (0:12.5)");
  return n;
}

export function even(n: number) {
  return Math.max(2, Math.round(n / 2) * 2);
}

export function parentDir(path: string) {
  return ensureDir(dirname(path));
}
