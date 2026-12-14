import { existsSync } from "node:fs";
import { join } from "node:path";
import { probe, type Probe } from "./ffmpeg";
import { Project, type Layer } from "./schema";
import { PROJECTS_DIR, resolveAsset, VidError } from "./utils";

export type Loaded = { name: string; dir: string; file: string; project: Project };

export function projectDir(name: string) {
  if (!/^[a-z0-9][a-z0-9-_]*$/i.test(name)) throw new VidError(`invalid project name: ${name}`, "use letters, digits, - and _");
  return join(PROJECTS_DIR, name);
}

export async function loadProject(name: string | undefined): Promise<Loaded> {
  if (!name) throw new VidError("missing project name", 'pass the project name first, e.g. "vid preview my-video"; "vid list" shows projects');
  const dir = projectDir(name);
  const file = join(dir, "project.json");
  if (!existsSync(file)) throw new VidError(`project not found: ${name}`, `create it with "vid new ${name} --format vertical"`);
  let raw: unknown;
  try {
    raw = await Bun.file(file).json();
  } catch (e) {
    throw new VidError(`project.json is not valid JSON: ${(e as Error).message}`);
  }
  const parsed = Project.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    throw new VidError(`project.json is invalid: ${issues}`, 'run "vid schema" to see the allowed fields');
  }
  return { name, dir, file, project: parsed.data };
}

const probeCache = new Map<string, Promise<Probe>>();
export function probeCached(path: string) {
  if (!probeCache.has(path)) probeCache.set(path, probe(path));
  return probeCache.get(path)!;
}

export type Resolved = {
  duration: number;
  layers: { layer: Layer; path?: string; start: number; end: number; clips?: { in: number; out: number }[] }[];
};

export async function resolveTimeline({ dir, project }: Loaded): Promise<Resolved> {
  const layers: Resolved["layers"] = [];
  let subjectEnd = 0;
  for (const layer of project.layers) {
    if (layer.type !== "subject") continue;
    const path = resolveAsset(dir, layer.src);
    const info = await probeCached(path);
    const clips = layer.clips ?? [{ in: 0, out: info.duration }];
    for (const c of clips) {
      if (c.out > info.duration + 0.05)
        throw new VidError(
          `layer "${layer.id}": clip out ${c.out}s is past the end of ${layer.src} (${info.duration.toFixed(2)}s)`,
        );
    }
    const length = clips.reduce((s, c) => s + (Math.min(c.out, info.duration) - c.in), 0);
    subjectEnd = Math.max(subjectEnd, layer.start + length);
  }
  const duration = project.duration ?? subjectEnd;
  if (duration <= 0) throw new VidError("timeline has zero length", "set duration or add a subject layer");

  for (const layer of project.layers) {
    const path = "src" in layer ? resolveAsset(dir, layer.src) : undefined;
    if (layer.type === "subject") {
      const info = await probeCached(path!);
      const clips = (layer.clips ?? [{ in: 0, out: info.duration }]).map((c) => ({
        in: c.in,
        out: Math.min(c.out, info.duration),
      }));
      const length = clips.reduce((s, c) => s + c.out - c.in, 0);
      layers.push({ layer, path, start: layer.start, end: Math.min(duration, layer.start + length), clips });
    } else {
      const end = Math.min(duration, layer.end ?? duration);
      if (end <= layer.start) throw new VidError(`layer "${layer.id}" ends before it starts (start ${layer.start}, end ${end})`);
      layers.push({ layer, path, start: layer.start, end });
    }
  }
  for (const a of project.audio) resolveAsset(dir, a.src);
  return { duration, layers };
}
