import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { VidError } from "./utils";

export const CONFIG_DIR = process.env.VID_CONFIG_DIR ?? join(homedir(), ".config", "vid");
export const CACHE_HOME = process.env.VID_CACHE_DIR ?? join(homedir(), ".cache", "vid");

let fileEnv: Record<string, string> | undefined;
function loadFileEnv() {
  if (fileEnv) return fileEnv;
  fileEnv = {};
  const path = join(CONFIG_DIR, ".env");
  if (!existsSync(path)) return fileEnv;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) fileEnv[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
  return fileEnv;
}

export function getEnv(name: string) {
  return process.env[name] ?? loadFileEnv()[name];
}

export function requireKey(name: string, service: string) {
  const v = getEnv(name);
  if (!v) throw new VidError(`${service} needs ${name}`, `add ${name}=... to ${join(CONFIG_DIR, ".env")} or export it in the shell`);
  return v;
}

export type UserConfig = {
  transcribe?: { default?: string; providers?: Record<string, { command: string[]; description?: string }> };
};

export function loadUserConfig(): UserConfig {
  const path = join(CONFIG_DIR, "config.json");
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new VidError(`${path} is not valid JSON: ${(e as Error).message}`);
  }
}
