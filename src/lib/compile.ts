import { join } from "node:path";
import { effectsGraph, speedFactor } from "./audio-effects";
import { hasEncoder } from "./ffmpeg";
import { ensureKeyed, keySize, type Quality } from "./key";
import { followCrop } from "./follow";
import { probeCached, resolveTimeline, type Loaded } from "./project";
import { FORMATS, PREVIEW_SCALE, type Layer } from "./schema";
import { loadTranscript, toTimeline } from "./transcript";
import { ensureDir, even, resolveAsset, VidError } from "./utils";

type Output =
  | { kind: "video"; path: string; from?: number; to?: number }
  | { kind: "frames"; dir: string; times: number[] }
  | { kind: "stems"; dir: string };

const ALIGN = { left: 0, top: 0, center: 0.5, right: 1, bottom: 1 } as const;
const n = (v: number) => Number(v.toFixed(4)).toString();
const hex = (c: string) => `0x${c.slice(1)}`;

function alphaEnvelope(start: number, end: number, fadeIn: number, fadeOut: number) {
  const parts: string[] = [];
  if (fadeIn > 0) parts.push(`fade=t=in:st=0:d=${n(fadeIn)}:alpha=1`);
  if (fadeOut > 0) parts.push(`fade=t=out:st=${n(Math.max(0, end - start - fadeOut))}:d=${n(fadeOut)}:alpha=1`);
  return parts;
}

function placement(layer: Extract<Layer, { box: unknown }>, W: number, H: number, flags: string) {
  const bw = even(layer.box.w * W);
  const bh = even(layer.box.h * H);
  const bx = Math.round(layer.box.x * W);
  const by = Math.round(layer.box.y * H);
  const fit =
    layer.fit === "cover"
      ? `scale=${bw}:${bh}:force_original_aspect_ratio=increase:flags=${flags},crop=${bw}:${bh}:(iw-${bw})*${ALIGN[layer.align.x]}:(ih-${bh})*${ALIGN[layer.align.y]}`
      : `scale=${bw}:${bh}:force_original_aspect_ratio=decrease:flags=${flags}`;
  const x = `${bx}+(${bw}-w)*${ALIGN[layer.align.x]}`;
  const y = `${by}+(${bh}-h)*${ALIGN[layer.align.y]}`;
  const opacity = layer.opacity < 1 ? [`colorchannelmixer=aa=${n(layer.opacity)}`] : [];
  return { fit, x, y, opacity };
}

export async function compile(loaded: Loaded, quality: Quality, output: Output) {
  const { project, dir } = loaded;
  const timeline = await resolveTimeline(loaded);
  const { duration } = timeline;
  const scale = quality === "preview" ? PREVIEW_SCALE : 1;
  const W = even(FORMATS[project.format].width * scale);
  const H = even(FORMATS[project.format].height * scale);
  const fps = project.fps;
  const flags = quality === "preview" ? "fast_bilinear" : "bicubic";
  const cacheDir = ensureDir(join(dir, ".cache"));

  const inputs: string[][] = [];
  const addInput = (args: string[]) => inputs.push(args) - 1;
  const baseFormat = quality === "preview" ? "yuv420p" : "yuv444p";
  const graph: string[] = [`color=c=black:s=${W}x${H}:r=${fps}:d=${n(duration)},format=${baseFormat}[base]`];
  const agraph: string[] = [];
  const voices: string[] = [];
  const keyed: Record<string, { color: string; cached: boolean }> = {};
  const followed: Record<string, { panPx: number }> = {};
  let current = "base";
  let k = 0;

  for (const item of timeline.layers) {
    const { layer, start, end } = item;
    const len = end - start;
    const label = `L${k++}`;
    const next = `C${k}`;

    if (layer.type === "text") {
      const { renderText } = await import("./text");
      const t = await renderText(layer, W, H, cacheDir, { fps, duration: len });
      const idx = addInput(t.input);
      const head = t.animated ? `fps=${fps},format=rgba` : "format=rgba";
      graph.push(`[${idx}:v]${[head, ...alphaEnvelope(start, end, t.fadeIn, t.fadeOut), `setpts=PTS-STARTPTS+${n(start)}/TB`].join(",")}[${label}]`);
      graph.push(`[${current}][${label}]overlay=x=${t.x}:y=${t.y}:eof_action=pass:format=auto[${next}]`);
      current = next;
      continue;
    }

    if (layer.type === "captions") {
      const subjects = timeline.layers.filter((l) => l.layer.type === "subject" && (!layer.source || l.layer.id === layer.source));
      if (!subjects.length)
        throw new VidError(`captions layer "${layer.id}" has no subject layer to caption`, "add a subject layer or set source to its id");
      // Without a source, every subject layer is captioned, so one person split into several shots keeps one caption track.
      const words: ReturnType<typeof toTimeline> = [];
      for (const subject of subjects) {
        if (subject.layer.type !== "subject") continue;
        const transcript = await loadTranscript(dir, subject.layer.src);
        if (!transcript) throw new VidError(`no transcript for ${subject.layer.src}`, `run "vid transcribe ${loaded.name}"`);
        words.push(...toTimeline(transcript.words, subject.clips!, subject.start));
      }
      words.sort((a, b) => a.start - b.start);
      const inRange = words.filter((w) => w.end > start && w.start < end);
      const { renderCaptions } = await import("./captions");
      const cap = await renderCaptions(layer, inRange, { W, H, fps, start, end, cacheDir });
      if (cap) {
        const idx = addInput(cap.args);
        graph.push(`[${idx}:v]fps=${fps},format=rgba,setpts=PTS-STARTPTS+${n(start)}/TB[${label}]`);
        graph.push(`[${current}][${label}]overlay=x=${cap.x}:y=${cap.y}:eof_action=pass:format=auto[${next}]`);
        current = next;
      }
      continue;
    }

    let chain: string;
    let x = "0";
    let y = "0";

    if (layer.type === "color") {
      chain = [`color=c=${hex(layer.color)}:s=${W}x${H}:r=${fps}:d=${n(len)}`, "format=rgba", ...alphaEnvelope(start, end, layer.fadeIn, layer.fadeOut)].join(",");
    } else if (layer.type === "image") {
      const idx = addInput(["-i", item.path!]);
      const p = placement(layer, W, H, flags);
      chain = [
        `[${idx}:v]${p.fit}`,
        "format=rgba",
        ...p.opacity,
        // decode and scale once, then repeat the finished frame
        `loop=loop=-1:size=1:start=0,setpts=N/${fps}/TB,trim=duration=${n(len)}`,
        ...alphaEnvelope(start, end, layer.fadeIn, layer.fadeOut),
      ].join(",");
      ({ x, y } = p);
    } else if (layer.type === "video") {
      const loop = layer.loop ? ["-stream_loop", "-1"] : [];
      const idx = addInput([...loop, "-ss", n(layer.in), "-t", n(len), "-i", item.path!]);
      const p = placement(layer, W, H, flags);
      chain = [`[${idx}:v]fps=${fps}`, p.fit, "format=rgba", ...p.opacity, ...alphaEnvelope(start, end, layer.fadeIn, layer.fadeOut)].join(",");
      ({ x, y } = p);
      if (layer.volume > 0) {
        const info = await probeCached(item.path!);
        if (info.audio) {
          agraph.push(`[${idx}:a]volume=${n(layer.volume)},adelay=${Math.round(start * 1000)}:all=1[va${k}]`);
          voices.push(`va${k}`);
        }
      }
    } else {
      const k2 = await ensureKeyed(dir, item.path!, layer, project.format, quality);
      keyed[layer.id] = { color: k2.color, cached: k2.cached };
      const clips = item.clips!;
      clips.forEach((c, i) => {
        const idx = addInput(["-ss", n(c.in), "-t", n(c.out - c.in), "-i", k2.path]);
        graph.push(`[${idx}:v]setpts=PTS-STARTPTS[s${k}v${i}]`);
      });
      const p = placement(layer, W, H, flags);
      let fit = p.fit;
      ({ x, y } = p);
      if (layer.follow && layer.fit === "cover") {
        const info = await probeCached(item.path!);
        const ks = keySize(layer, project.format, info.video!.displayWidth, info.video!.displayHeight, quality);
        const f = await followCrop({ loaded, layer, srcPath: item.path!, clips, keyedW: ks.w, keyedH: ks.h, W, H, fps, label: `follow${k}`, flags });
        fit = f.filter;
        ({ x, y } = f);
        followed[layer.id] = { panPx: f.panPx };
      }
      chain = [
        `${clips.map((_, i) => `[s${k}v${i}]`).join("")}concat=n=${clips.length}:v=1:a=0`,
        `fps=${fps}`,
        fit,
        "format=rgba",
        ...p.opacity,
      ].join(",");
      const audioPath = layer.audioSrc ? resolveAsset(dir, layer.audioSrc) : item.path!;
      const info = await probeCached(audioPath);
      if (info.audio && layer.volume > 0) {
        clips.forEach((c, i) => {
          const aIdx = addInput(["-ss", n(c.in), "-t", n(c.out - c.in), "-i", audioPath]);
          agraph.push(
            `[${aIdx}:a]asetpts=PTS-STARTPTS,afade=t=in:d=0.012,afade=t=out:st=${n(Math.max(0, c.out - c.in - 0.012))}:d=0.012[s${k}a${i}]`,
          );
        });
        const joined = `${clips.map((_, i) => `[s${k}a${i}]`).join("")}concat=n=${clips.length}:v=0:a=1`;
        const tail = `volume=${n(layer.volume)},adelay=${Math.round(start * 1000)}:all=1[voice${k}]`;
        if (layer.effects?.length) {
          agraph.push(`${joined},aresample=48000,aformat=channel_layouts=stereo[sfx${k}]`);
          agraph.push(`[${effectsGraph(layer.effects, `sfx${k}`, `sfx${k}`, (l) => agraph.push(l))}]${tail}`);
        } else agraph.push(`${joined},${tail}`);
        voices.push(`voice${k}`);
      }
    }

    graph.push(`${chain},setpts=PTS-STARTPTS+${n(start)}/TB[${label}]`);
    graph.push(`[${current}][${label}]overlay=x='${x}':y='${y}':eof_action=pass:format=auto[${next}]`);
    current = next;
  }

  graph.push(`[${current}]format=yuv420p,trim=0:${n(duration)}[vout]`);
  const videoGraph = graph.join(";\n");

  if (output.kind === "frames") {
    const select = output.times.map((t) => `eq(n\\,${Math.round(t * fps)})`).join("+");
    const framesFilter = videoGraph.replace(/\[vout\]$/, "[vsel]") + `;\n[vsel]select='${select}'[vout]`;
    const pattern = join(output.dir, "frame-%03d.png");
    return {
      args: [...inputs.flat(), "-filter_complex", framesFilter, "-map", "[vout]", "-fps_mode", "passthrough", "-frames:v", String(output.times.length), pattern],
      width: W, height: H, duration, keyed, pattern,
    };
  }


  const music: string[] = [];
  const ducked: string[] = [];
  // Unducked, unlooped tracks are sound effects: the stems check measures music without them.
  const effectsOnly = new Set<string>();
  for (const [i, a] of project.audio.entries()) {
    const path = resolveAsset(dir, a.src);
    const end = Math.min(duration, a.end ?? duration);
    const len = Math.max(0.01, end - a.start);
    const need = len * speedFactor(a.effects);
    // -stream_loop repeats from the start of the file, so a looped track with an `in` would replay the skipped
    // intro on every repeat. Instead seek once and loop the part after `in` with aloop.
    const loopFromIn = a.loop && a.in > 0;
    const rest = loopFromIn ? (await probeCached(path)).duration - a.in : 0;
    const idx = loopFromIn
      ? addInput(["-ss", n(a.in), "-i", path])
      : addInput([...(a.loop ? ["-stream_loop", "-1"] : []), "-ss", n(a.in), "-t", n(need), "-i", path]);
    const head = loopFromIn && rest > 0.01
      ? [`aloop=loop=-1:size=${Math.round(rest * 48000)}`, `atrim=end=${n(need)}`, "asetpts=N/SR/TB"]
      : [];
    const fades = [
      a.fadeIn > 0 ? `afade=t=in:d=${n(a.fadeIn)}` : "",
      a.fadeOut > 0 ? `afade=t=out:st=${n(Math.max(0, len - a.fadeOut))}:d=${n(a.fadeOut)}` : "",
    ].filter(Boolean);
    const tail = [`volume=${n(a.volume)}`, ...fades, `adelay=${Math.round(a.start * 1000)}:all=1`];
    if (a.effects?.length) {
      agraph.push([`[${idx}:a]aresample=48000`, "aformat=channel_layouts=stereo", ...head].join(",") + `[mfx${i}]`);
      const fx = effectsGraph(a.effects, `mfx${i}`, `mfx${i}`, (l) => agraph.push(l));
      agraph.push(`[${fx}]atrim=end=${n(len)},${tail.join(",")}[m${i}]`);
    } else agraph.push([`[${idx}:a]aresample=48000`, "aformat=channel_layouts=stereo", ...head, ...tail].join(",") + `[m${i}]`);
    (a.duck ? ducked : music).push(`m${i}`);
    if (!a.duck && !a.loop) effectsOnly.add(`m${i}`);
  }

  const voiceLabels = voices.map((v, i) => {
    agraph.push(`[${v}]aresample=48000,aformat=channel_layouts=stereo[vn${i}]`);
    return `vn${i}`;
  });
  let voiceBus: string | undefined;
  if (voiceLabels.length) {
    voiceBus = "voicebus";
    agraph.push(
      voiceLabels.length === 1
        ? `[${voiceLabels[0]}]anull[voicebus]`
        : `${voiceLabels.map((v) => `[${v}]`).join("")}amix=inputs=${voiceLabels.length}:normalize=0:duration=longest[voicebus]`,
    );
  }
  if (ducked.length) {
    agraph.push(
      ducked.length === 1
        ? `[${ducked[0]}]anull[duckbus]`
        : `${ducked.map((d) => `[${d}]`).join("")}amix=inputs=${ducked.length}:normalize=0:duration=longest[duckbus]`,
    );
    if (voiceBus) {
      agraph.push(`[voicebus]asplit=2[voicemix][voicesc]`);
      agraph.push(`[duckbus][voicesc]sidechaincompress=threshold=0.02:ratio=10:attack=15:release=350:makeup=1[ducked]`);
      voiceBus = "voicemix";
      music.push("ducked");
    } else music.push("duckbus");
  }
  if (output.kind === "stems") {
    const stems: string[] = [];
    const sil = (l: string) => `anullsrc=r=48000:cl=stereo,atrim=0:${n(duration)}[${l}]`;
    agraph.push(sil("s0"), sil("s1"));
    agraph.push(`[s0]${voiceBus ? `[${voiceBus}]` : ""}amix=inputs=${voiceBus ? 2 : 1}:normalize=0:duration=first[vstem]`);
    const beds = music.filter((m) => !effectsOnly.has(m));
    const measured = beds.length ? beds : music;
    for (const m of music) if (!measured.includes(m)) agraph.push(`[${m}]anullsink`);
    agraph.push(`[s1]${measured.map((m) => `[${m}]`).join("")}amix=inputs=${measured.length + 1}:normalize=0:duration=first[mstem]`);
    for (const [label, file] of [["vstem", "voice.wav"], ["mstem", "music.wav"]] as const) {
      stems.push("-map", `[${label}]`, "-c:a", "pcm_s16le", "-ar", "48000", join(output.dir, file));
    }
    return {
      args: [...inputs.flat(), "-filter_complex", agraph.join(";\n"), ...stems],
      width: W, height: H, duration, keyed,
    };
  }
  const allAudio = [...(voiceBus ? [voiceBus] : []), ...music];
  agraph.push(`anullsrc=r=48000:cl=stereo,atrim=0:${n(duration)}[silence]`);
  agraph.push(
    `[silence]${allAudio.map((a) => `[${a}]`).join("")}amix=inputs=${allAudio.length + 1}:normalize=0:duration=first,alimiter=limit=0.95[aout]`,
  );

  const inputArgs = inputs.flat();
  const filter = [videoGraph, ...agraph].join(";\n");

  const vt = await hasEncoder("h264_videotoolbox");
  const bitrate = quality === "preview" ? "3M" : project.format === "vertical" ? "14M" : "12M";
  const video =
    quality === "preview"
      ? vt
        ? ["-c:v", "h264_videotoolbox", "-b:v", bitrate, "-realtime", "1"]
        : ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "26"]
      : ["-c:v", "libx264", "-preset", "fast", "-crf", "18", "-profile:v", "high"];
  const range = [
    ...(output.from !== undefined ? ["-ss", n(output.from)] : []),
    ...(output.to !== undefined ? ["-to", n(output.to)] : []),
  ];
  return {
    args: [
      ...inputArgs,
      "-filter_complex", filter,
      "-map", "[vout]", "-map", "[aout]",
      ...range,
      ...video,
      "-pix_fmt", "yuv420p", "-r", String(fps),
      "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
      "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
      "-movflags", "+faststart",
      output.path,
    ],
    width: W, height: H, duration, keyed,
  };
}
