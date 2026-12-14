#!/usr/bin/env bun
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { z } from "zod";
import { analyzeSubject } from "./lib/analyze";
import type { Command } from "./lib/command";
import { compile } from "./lib/compile";
import { ffmpeg, hasEncoder, hasFilter, probe } from "./lib/ffmpeg";
import { ingest } from "./lib/ingest";
import { keyFilter, resolveKeyColor } from "./lib/key";
import { loadProject, projectDir, resolveTimeline } from "./lib/project";
import { KeySettings, Project, FORMATS } from "./lib/schema";
import {
  ensureDir, fail, LIBRARY_DIR, LIBRARY_PREFIX, ok, parseFlags, parseTime, PROJECTS_DIR, resolveAsset, ROOT, run, SCHEMA_URL, VID_HOME, VidError,
} from "./lib/utils";

const HELP = `vid: agent-first green screen video editor. Every command prints one JSON object.

  vid doctor                                  check ffmpeg features this tool needs
  vid schema                                  print the project.json JSON Schema
  vid list                                    list projects
  vid assets [--type image|video|audio|font]  list shared library files (reference as "@lib/<path>")
  vid new <project> --format vertical|horizontal [--subject <file>]
  vid ingest <project> <file> [--name take1] [--fps 30] [--force]
  vid validate <project>                      parse project.json and print the resolved timeline
  vid keytest <project> [--layer id] [--at 2] [--similarity --blend --despill --choke --clipBlack --clipWhite --color]
  vid analyze <project> [--layer id]          where the subject is on the canvas, free regions, key warnings
  vid snapshot <project> --at 1,4.5,9 [--final]
  vid preview <project> [--from 3 --to 8]     fast half-resolution render
  vid render <project> [--from --to]          full quality render
  vid clean <project>                         delete cached keyed footage`;

const MEDIA = {
  image: [".png", ".jpg", ".jpeg", ".webp"],
  video: [".mp4", ".mov", ".webm", ".m4v"],
  audio: [".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg"],
  font: [".ttf", ".otf", ".ttc"],
};
const kindOf = (file: string) =>
  (Object.entries(MEDIA).find(([, exts]) => exts.includes(extname(file).toLowerCase()))?.[0] as keyof typeof MEDIA) ?? undefined;

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.name.startsWith(".") ? [] : e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}

const COMMANDS_DIR = join(import.meta.dir, "commands");
const pluginCommands = () =>
  existsSync(COMMANDS_DIR) ? readdirSync(COMMANDS_DIR).filter((f) => f.endsWith(".ts")).map((f) => f.slice(0, -3)).sort() : [];

const seconds = (start: number) => Number(((performance.now() - start) / 1000).toFixed(1));

async function renderCommand(name: string | undefined, flags: Record<string, string | true>, quality: "preview" | "final") {
  const loaded = await loadProject(name);
  const outDir = ensureDir(join(loaded.dir, "renders"));
  const from = flags.from !== undefined ? parseTime(flags.from) : undefined;
  const to = flags.to !== undefined ? parseTime(flags.to) : undefined;
  const suffix = from !== undefined || to !== undefined ? `-${from ?? 0}-${to ?? "end"}` : "";
  const path = join(outDir, `${quality}${suffix}.mp4`);
  const started = performance.now();
  const job = await compile(loaded, quality, { kind: "video", path, from, to });
  const keyedAt = seconds(started);
  await ffmpeg(job.args);
  const took = seconds(started);
  const length = (to ?? job.duration) - (from ?? 0);
  ok({
    output: path,
    quality,
    resolution: `${job.width}x${job.height}`,
    duration: Number(length.toFixed(2)),
    renderSeconds: took,
    keyingSeconds: keyedAt,
    speed: `${(length / Math.max(0.1, took)).toFixed(2)}x realtime`,
    keyed: job.keyed,
    next: quality === "preview" ? `inspect frames with "vid snapshot ${name} --at <t>", then "vid render ${name}"` : undefined,
  });
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { positional, flags } = parseFlags(rest);
  const [name] = positional;

  switch (cmd) {
    case undefined:
    case "help":
    case "--help": {
      const extra = await Promise.all(
        pluginCommands().map(async (c) => {
          const mod = (await import(join(COMMANDS_DIR, `${c}.ts`))).default as Command;
          return `  ${mod.usage.padEnd(44)} ${mod.summary}`;
        }),
      );
      console.log([HELP, ...extra].join("\n"));
      return;
    }

    case "doctor": {
      const encoders = Object.fromEntries(
        await Promise.all(["libx264", "h264_videotoolbox", "prores_ks", "aac"].map(async (e) => [e, await hasEncoder(e)])),
      );
      const filters = Object.fromEntries(
        await Promise.all(
          ["chromakey", "despill", "alphaextract", "alphamerge", "erosion", "scale_vt", "sidechaincompress", "silencedetect"].map(
            async (f) => [f, await hasFilter(f)],
          ),
        ),
      );
      const version = (await run(["ffmpeg", "-version"])).stdout.toString().split("\n")[0];
      const required = ["chromakey", "despill", "alphaextract", "alphamerge", "erosion", "sidechaincompress"].filter((f) => !filters[f]);
      if (!encoders.libx264) required.push("libx264");
      if (!encoders.prores_ks) required.push("prores_ks");
      ok({
        ffmpeg: version,
        encoders,
        filters,
        missingRequired: required,
        notes: [
          filters.scale_vt ? undefined : "no scale_vt: HDR iPhone footage cannot be converted; turn off HDR Video on the phone",
          encoders.h264_videotoolbox ? undefined : "no hardware encoder: previews use libx264 ultrafast",
        ].filter(Boolean),
      });
    }

    case "schema": {
      const schema = z.toJSONSchema(Project, { io: "input", unrepresentable: "any" });
      const file = join(ROOT, "schema", "project.schema.json");
      await Bun.write(file, JSON.stringify(schema, null, 2) + "\n");
      ok({ file, schema });
    }

    case "list": {
      const projects = existsSync(PROJECTS_DIR)
        ? readdirSync(PROJECTS_DIR).filter((p) => existsSync(join(PROJECTS_DIR, p, "project.json")))
        : [];
      ok({ home: VID_HOME, projectsDir: PROJECTS_DIR, projects: projects.map((p) => ({ name: p, modified: statSync(join(PROJECTS_DIR, p, "project.json")).mtime.toISOString() })) });
    }

    case "assets": {
      const files = walk(LIBRARY_DIR)
        .map((f) => ({ ref: LIBRARY_PREFIX + relative(LIBRARY_DIR, f), kind: kindOf(f), path: f }))
        .filter((f) => f.kind && (!flags.type || f.kind === flags.type));
      const detailed = await Promise.all(
        files.map(async (f) => {
          if (f.kind === "font") return { ref: f.ref, kind: f.kind, path: f.path };
          const p = await probe(f.path).catch(() => undefined);
          return {
            ref: f.ref,
            kind: f.kind,
            ...(p?.video && f.kind !== "audio" ? { width: p.video.displayWidth, height: p.video.displayHeight } : {}),
            ...(f.kind !== "image" && p ? { duration: Number(p.duration.toFixed(2)) } : {}),
          };
        }),
      );
      ok({ library: LIBRARY_DIR, count: detailed.length, assets: detailed });
    }

    case "new": {
      if (!name) throw new VidError("missing project name", "vid new <project> --format vertical");
      const format = flags.format;
      if (format !== "vertical" && format !== "horizontal") throw new VidError("--format must be vertical or horizontal");
      const dir = projectDir(name);
      const file = join(dir, "project.json");
      if (existsSync(file)) throw new VidError(`project ${name} already exists`, `edit ${file} instead`);
      for (const sub of ["media", "assets", "renders"]) ensureDir(join(dir, sub));
      const layers: unknown[] = [{ type: "color", id: "background", color: "#101010" }];
      let ingested;
      if (typeof flags.subject === "string") {
        ingested = await ingest(dir, flags.subject, { name: "take1" });
        const key = "color" in ingested.detectedKey ? { color: ingested.detectedKey.color } : {};
        layers.push({ type: "subject", id: "me", src: ingested.src, key });
      }
      const project = {
        $schema: SCHEMA_URL,
        name,
        format,
        fps: ingested?.output.fps ?? 30,
        ...(ingested ? {} : { duration: 10 }),
        layers,
        audio: [],
      };
      Project.parse(project);
      await Bun.write(file, JSON.stringify(project, null, 2) + "\n");
      ok({ project: name, file, ingested, next: `edit ${file}, then "vid keytest ${name}" and "vid preview ${name}"` });
    }

    case "ingest": {
      const input = positional[1];
      if (!name || !input) throw new VidError("usage: vid ingest <project> <file>");
      await loadProject(name);
      const result = await ingest(projectDir(name), input, {
        name: typeof flags.name === "string" ? flags.name : undefined,
        fps: typeof flags.fps === "string" ? Number(flags.fps) : undefined,
        force: flags.force === true,
      });
      ok({ ...result, next: `reference it in a subject layer as "src": "${result.src}"` });
    }

    case "validate":
    case "info": {
      const loaded = await loadProject(name);
      const t = await resolveTimeline(loaded);
      const { width, height } = FORMATS[loaded.project.format];
      ok({
        project: loaded.name,
        file: loaded.file,
        canvas: `${width}x${height}`,
        fps: loaded.project.fps,
        duration: Number(t.duration.toFixed(3)),
        layersBottomToTop: t.layers.map((l) => ({
          id: l.layer.id,
          type: l.layer.type,
          start: Number(l.start.toFixed(3)),
          end: Number(l.end.toFixed(3)),
          ...(l.clips ? { clips: l.clips } : {}),
        })),
        audio: loaded.project.audio.map((a) => ({ id: a.id, start: a.start, end: a.end ?? t.duration, duck: a.duck })),
      });
    }

    case "keytest": {
      const loaded = await loadProject(name);
      const subjects = loaded.project.layers.filter((l) => l.type === "subject");
      const layer = flags.layer ? subjects.find((l) => l.id === flags.layer) : subjects[0];
      if (!layer || layer.type !== "subject") throw new VidError("no subject layer found", "add a layer with type \"subject\"");
      const src = resolveAsset(loaded.dir, layer.src);
      const key = KeySettings.parse({
        ...layer.key,
        ...(typeof flags.similarity === "string" ? { similarity: Number(flags.similarity) } : {}),
        ...(typeof flags.blend === "string" ? { blend: Number(flags.blend) } : {}),
        ...(typeof flags.despill === "string" ? { despill: Number(flags.despill) } : {}),
        ...(typeof flags.color === "string" ? { color: flags.color } : {}),
        ...(typeof flags.choke === "string" ? { choke: Number(flags.choke) } : {}),
        ...(typeof flags.clipBlack === "string" ? { clipBlack: Number(flags.clipBlack) } : {}),
        ...(typeof flags.clipWhite === "string" ? { clipWhite: Number(flags.clipWhite) } : {}),
      });
      const info = await probe(src);
      const at = parseTime(flags.at, Math.min(2, info.duration / 2));
      const color = await resolveKeyColor(src, key);
      const h = 960;
      const w = Math.round((info.video!.displayWidth / info.video!.displayHeight) * h / 2) * 2;
      const out = join(ensureDir(join(loaded.dir, "renders")), `keytest-${layer.id}-${at}.png`);
      await ffmpeg([
        "-ss", String(at), "-i", src, "-frames:v", "1",
        "-filter_complex",
        [
          `[0:v]scale=${w}:${h},split=2[orig][tokey]`,
          `[tokey]${keyFilter(key, color, w, h)},split=2[k1][k2]`,
          `color=c=0xff00ff:s=${w}x${h}:d=1[mag]`,
          `[mag][k1]overlay=format=auto,format=rgb24[onmag]`,
          `[k2]alphaextract,format=rgb24[matte]`,
          `[orig]format=rgb24[o]`,
          `[o][onmag][matte]hstack=inputs=3[out]`,
        ].join(";"),
        "-map", "[out]", out,
      ]);
      ok({
        image: out,
        panels: ["original", "keyed over magenta (any green fringe or holes show clearly)", "alpha matte (white = kept, black = removed, grey = partial)"],
        at,
        settings: { ...key, color },
        howToRead:
          "Good key: matte is solid white on the person and solid black elsewhere, with soft grey only at hair edges; magenta panel has no green outline. Grey patches in the background: raise similarity. Holes or grey inside the person: lower similarity. Green edge: raise despill or add choke 1.",
        next: "copy the settings that look right into the layer's key field in project.json",
      });
    }

    case "analyze": {
      const loaded = await loadProject(name);
      const subjects = loaded.project.layers.filter((l) => l.type === "subject");
      const targets = flags.layer ? subjects.filter((l) => l.id === flags.layer) : subjects;
      if (!targets.length) throw new VidError("no subject layer found");
      const started = performance.now();
      const results = [];
      for (const layer of targets) {
        if (layer.type !== "subject") continue;
        const r = await analyzeSubject(loaded, layer, resolveAsset(loaded.dir, layer.src));
        await Bun.write(r.trackFile, JSON.stringify(r, null, 2));
        const { track, headTrack: _h, ...summary } = r;
        results.push({ ...summary, trackSamples: track.length });
      }
      ok({ seconds: seconds(started), subjects: results });
    }

    case "snapshot": {
      const loaded = await loadProject(name);
      if (flags.at === undefined || flags.at === true) throw new VidError("--at is required", "e.g. --at 1,4.5,9");
      const times = String(flags.at).split(",").map((t) => parseTime(t)).sort((a, b) => a - b);
      const quality = flags.final ? "final" : "preview";
      const dir = ensureDir(join(loaded.dir, "renders", "snapshots"));
      for (const f of readdirSync(dir)) if (f.startsWith("frame-")) rmSync(join(dir, f));
      const started = performance.now();
      const job = await compile(loaded, quality, { kind: "frames", dir, times });
      const late = times.filter((t) => t >= job.duration);
      if (late.length) throw new VidError(`times past the end of the timeline (${job.duration.toFixed(2)}s): ${late.join(", ")}`);
      await ffmpeg(job.args);
      ok({
        seconds: seconds(started),
        resolution: `${job.width}x${job.height}`,
        frames: times.map((t, i) => ({ t, image: join(dir, `frame-${String(i + 1).padStart(3, "0")}.png`) })),
        next: "open the images to check placement, key edges and text before rendering",
      });
    }

    case "preview":
      return renderCommand(name, flags, "preview");

    case "render":
      return renderCommand(name, flags, "final");

    case "clean": {
      const loaded = await loadProject(name);
      rmSync(join(loaded.dir, ".cache"), { recursive: true, force: true });
      ok({ removed: join(loaded.dir, ".cache") });
    }

    default: {
      if (cmd && pluginCommands().includes(cmd)) {
        const mod = (await import(join(COMMANDS_DIR, `${cmd}.ts`))).default as Command;
        ok(await mod.run({ positional, flags }));
      }
      throw new VidError(`unknown command: ${cmd}`, 'run "vid help"');
    }
  }
}

main().catch(fail);
