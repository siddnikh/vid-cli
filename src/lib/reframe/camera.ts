export type Face = { x: number; y: number; w: number; h: number; score: number; eyeY: number; act: number };
export type Sample = { t: number; faces: Face[] };
export type Shot = { start: number; end: number };
export type Size = { w: number; h: number };

export type SmoothParams = {
  deadZone: number;
  omega: number;
  maxSpeed: number;
  median: number;
  lead: number;
};

export type Look = "track" | "group" | "center" | "blur" | "split";

export type ShotPlan = Shot & {
  look: Look;
  coverage: number;
  maxFaces: number;
  switches: number;
  eyeLine?: number;
};

export type Path = { x: number[]; y: number[] };

export type Plan = {
  frames: number;
  cam: Path;
  panel?: Size;
  top?: Path;
  bottom?: Path;
  shots: ShotPlan[];
};

const lerp = (a: number, b: number, s: number) => a + (b - a) * s;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function smoothParams(smooth: number): SmoothParams {
  const s = clamp(smooth, 0, 1);
  const omega = lerp(6, 1.5, s);
  return { deadZone: lerp(0.04, 0.16, s), omega, maxSpeed: lerp(1.2, 0.3, s), median: lerp(0.4, 1.6, s), lead: 1 / omega };
}

export function shotsFromCuts(cuts: number[], duration: number, minShot = 0.5): Shot[] {
  const bounds = [0];
  for (const c of [...cuts].sort((a, b) => a - b)) {
    if (c - bounds[bounds.length - 1]! >= minShot && duration - c >= minShot) bounds.push(c);
  }
  bounds.push(duration);
  return bounds.slice(0, -1).map((start, i) => ({ start, end: bounds[i + 1]! }));
}

function median(values: number[]) {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function solveAxis(input: {
  times: number[];
  values: (number | undefined)[];
  firstFrame: number;
  lastFrame: number;
  fps: number;
  size: number;
  lo: number;
  hi: number;
  params: SmoothParams;
}): number[] | undefined {
  const { times, values, firstFrame, lastFrame, fps, size, params } = input;
  const lo = Math.min(input.lo, input.hi);
  const hi = Math.max(input.lo, input.hi);
  const known = values.flatMap((v, i) => (v === undefined ? [] : [i]));
  if (!known.length || lastFrame <= firstFrame) return undefined;

  const filled = values.map((v, i) => {
    if (v !== undefined) return v;
    const next = known.find((k) => k > i);
    const prev = known.findLast((k) => k < i);
    if (prev === undefined) return values[next!]!;
    if (next === undefined) return values[prev]!;
    return lerp(values[prev]!, values[next]!, (times[i]! - times[prev]!) / (times[next]! - times[prev]!));
  });

  const step = times.length > 1 ? (times[times.length - 1]! - times[0]!) / (times.length - 1) : 1;
  const radius = Math.max(0, Math.round(params.median / step / 2));
  const smoothed = filled.map((_, i) => clamp(median(filled.slice(Math.max(0, i - radius), i + radius + 1)), lo, hi));

  const dz = params.deadZone * size;
  const opening = smoothed.filter((_, i) => times[i]! - times[0]! <= 1);
  let goal = clamp(median(opening), lo, hi);
  const goals = smoothed.map((v) => {
    if (Math.abs(v - goal) > dz) goal = v;
    return goal;
  });

  const goalAt = (t: number) => {
    let i = 0;
    while (i + 1 < times.length && times[i + 1]! <= t + 1e-9) i++;
    return goals[i]!;
  };

  const end = times[times.length - 1]!;
  const dt = 1 / fps;
  const vmax = params.maxSpeed * size;
  const w = params.omega;
  const amax = 2 * w * vmax;
  const out: number[] = [];
  let x = goals[0]!;
  let v = 0;
  for (let n = firstFrame; n < lastFrame; n++) {
    if (n > firstFrame) {
      const g = goalAt(Math.min(n * dt + params.lead, end));
      v = clamp(v + clamp(w * w * (g - x) - 2 * w * v, -amax, amax) * dt, -vmax, vmax);
      x += v * dt;
      if (x <= lo || x >= hi) {
        x = clamp(x, lo, hi);
        v = 0;
      }
    }
    out.push(x);
  }
  return out;
}

type Track = { points: Map<number, Face> };

const cx = (f: Face) => f.x + f.w / 2;
const cy = (f: Face) => f.y + f.h / 2;
const area = (f: Face) => f.w * f.h;

export function buildTracks(samples: Sample[], maxGap = 1.5): Track[] {
  const tracks: (Track & { last: Face; lastT: number })[] = [];
  samples.forEach((s, i) => {
    const used = new Set<number>();
    for (const face of [...s.faces].sort((a, b) => area(b) - area(a))) {
      let best = -1;
      let bestD = 1;
      tracks.forEach((tr, k) => {
        if (used.has(k) || s.t - tr.lastT > maxGap) return;
        const d = ((cx(face) - cx(tr.last)) / Math.max(face.w, tr.last.w)) ** 2 + ((cy(face) - cy(tr.last)) / Math.max(face.h, tr.last.h)) ** 2;
        if (d < bestD) {
          bestD = d;
          best = k;
        }
      });
      if (best < 0) {
        tracks.push({ points: new Map(), last: face, lastT: s.t });
        best = tracks.length - 1;
      }
      used.add(best);
      const tr = tracks[best]!;
      tr.points.set(i, face);
      tr.last = face;
      tr.lastT = s.t;
    }
  });
  return tracks;
}

export function chooseSubject(tracks: Track[], count: number, sampleRate: number) {
  const subject: (Face | undefined)[] = new Array(count).fill(undefined);
  if (!tracks.length) return { subject, switches: 0 };
  let maxAct = 0;
  for (const tr of tracks) for (const f of tr.points.values()) maxAct = Math.max(maxAct, f.act);
  const useAct = maxAct > 0.004;
  const raw = tracks.map((tr) =>
    Array.from({ length: count }, (_, i) => {
      const f = tr.points.get(i);
      return f ? area(f) * (1 + (useAct ? (2 * f.act) / maxAct : 0)) : 0;
    }),
  );
  const r = Math.max(1, Math.round(0.75 * sampleRate));
  const score = raw.map((row) => row.map((_, i) => {
    const win = row.slice(Math.max(0, i - r), i + r + 1);
    return win.reduce((a, b) => a + b, 0) / win.length;
  }));
  const argmax = (i: number) => score.reduce((best, row, k) => (row[i]! > score[best]![i]! ? k : best), 0);
  const hold = Math.max(1, Math.round(sampleRate));
  let current = argmax(0);
  let pending = 0;
  let switches = 0;
  for (let i = 0; i < count; i++) {
    const best = argmax(i);
    if (best !== current && (score[current]![i] === 0 || score[best]![i]! > 1.3 * score[current]![i]!)) {
      pending++;
      if (pending >= hold || score[current]![i] === 0) {
        current = best;
        pending = 0;
        switches++;
      }
    } else pending = 0;
    subject[i] = tracks[current]!.points.get(i);
  }
  return { subject, switches };
}

export function planCamera(input: {
  samples: Sample[];
  shots: Shot[];
  fps: number;
  duration: number;
  sampleRate: number;
  src: Size;
  crop: Size;
  panelAspect?: number;
  mode: "track" | "split";
  fallback: "center" | "blur";
  params: SmoothParams;
}): Plan {
  const { samples, fps, src, crop, params } = input;
  const frames = Math.round(input.duration * fps);
  const cropW = crop.w / src.w;
  const cropH = crop.h / src.h;
  const toPx = (c: number, size: number, full: number) => clamp(Math.round(c * full - size / 2), 0, full - size);
  const cam: Path = { x: new Array(frames).fill(toPx(0.5, crop.w, src.w)), y: new Array(frames).fill(toPx(0.5, crop.h, src.h)) };

  const perShot = input.shots.map((shot) => {
    const idx = samples.flatMap((s, i) => (s.t >= shot.start - 1e-6 && s.t < shot.end - 1e-6 ? [i] : []));
    const shotSamples = idx.map((i) => samples[i]!);
    const tracks = buildTracks(shotSamples);
    return { shot, shotSamples, tracks };
  });

  const pairs = (tracks: Track[], n: number) => {
    const ranked = tracks.filter((t) => t.points.size >= Math.max(2, 0.6 * n)).sort((a, b) => b.points.size - a.points.size);
    if (ranked.length < 2) return undefined;
    const [a, b] = ranked as [Track, Track];
    const meanX = (t: Track) => [...t.points.values()].reduce((s, f) => s + cx(f), 0) / t.points.size;
    return meanX(a) <= meanX(b) ? [a, b] : [b, a];
  };

  let panel: Size | undefined;
  if (input.mode === "split" && input.panelAspect) {
    const heights = perShot.flatMap(({ tracks, shotSamples }) => pairs(tracks, shotSamples.length)?.flatMap((t) => [...t.points.values()].map((f) => f.h * src.h)) ?? []);
    if (heights.length) {
      let h = clamp(median(heights) * 3.5, src.h * 0.35, src.h);
      let w = h * input.panelAspect;
      if (w > src.w / 2) {
        w = src.w / 2;
        h = w / input.panelAspect;
      }
      panel = { w: Math.floor(w / 2) * 2, h: Math.floor(h / 2) * 2 };
    }
  }
  const top: Path | undefined = panel && { x: new Array(frames).fill(0), y: new Array(frames).fill(0) };
  const bottom: Path | undefined = panel && { x: new Array(frames).fill(0), y: new Array(frames).fill(0) };

  const shots: ShotPlan[] = perShot.map(({ shot, shotSamples, tracks }) => {
    const firstFrame = Math.round(shot.start * fps);
    const lastFrame = Math.min(frames, Math.round(shot.end * fps));
    const times = shotSamples.map((s) => s.t);
    const n = shotSamples.length;
    const withFace = shotSamples.filter((s) => s.faces.length).length;
    const coverage = n ? withFace / n : 0;
    const maxFaces = Math.max(0, ...shotSamples.map((s) => s.faces.length));
    const base = { ...shot, coverage: Number(coverage.toFixed(3)), maxFaces, switches: 0 };

    const solve = (values: (number | undefined)[], size: number, lo: number, hi: number) =>
      solveAxis({ times, values, firstFrame, lastFrame, fps, size, lo, hi, params });
    const write = (path: Path, xs: number[], ys: number[], w: number, h: number) => {
      xs.forEach((v, k) => (path.x[firstFrame + k] = toPx(v, w, src.w)));
      ys.forEach((v, k) => (path.y[firstFrame + k] = toPx(v, h, src.h)));
    };

    const pair = panel ? pairs(tracks, n) : undefined;
    if (panel && pair) {
      const pw = panel.w / src.w;
      const ph = panel.h / src.h;
      for (const [track, path] of [[pair[0]!, top!], [pair[1]!, bottom!]] as const) {
        const faces = shotSamples.map((_, i) => track.points.get(i));
        const xs = solve(faces.map((f) => f && cx(f)), pw, pw / 2, 1 - pw / 2)!;
        const ys = solve(faces.map((f) => f && f.eyeY + ph / 6), ph, ph / 2, 1 - ph / 2)!;
        write(path, xs, ys, panel.w, panel.h);
      }
      return { ...base, look: "split" as const };
    }

    if (coverage < 0.2) return { ...base, look: input.fallback };

    const lo = { x: cropW / 2, y: cropH / 2 };
    const hi = { x: 1 - cropW / 2, y: 1 - cropH / 2 };
    const twoFaced = shotSamples.filter((s) => s.faces.length >= 2);
    const fits = (s: Sample) => {
      const [a, b] = [...s.faces].sort((p, q) => area(q) - area(p)) as [Face, Face];
      const left = Math.min(a.x - 0.3 * a.w, b.x - 0.3 * b.w);
      const right = Math.max(a.x + 1.3 * a.w, b.x + 1.3 * b.w);
      return right - left <= cropW;
    };
    const group = twoFaced.length >= 0.5 * n && twoFaced.filter(fits).length >= 0.7 * twoFaced.length;

    let targetX: (number | undefined)[];
    let targetY: (number | undefined)[];
    let switches = 0;
    if (group) {
      const pairsAt = shotSamples.map((s) => [...s.faces].sort((p, q) => area(q) - area(p)).slice(0, 2));
      targetX = pairsAt.map((fs) => (fs.length ? (Math.min(...fs.map((f) => f.x)) + Math.max(...fs.map((f) => f.x + f.w))) / 2 : undefined));
      targetY = pairsAt.map((fs) => (fs.length ? fs.reduce((s, f) => s + f.eyeY, 0) / fs.length + cropH / 6 : undefined));
    } else {
      const chosen = chooseSubject(tracks, n, input.sampleRate);
      switches = chosen.switches;
      targetX = chosen.subject.map((f) => f && cx(f));
      targetY = chosen.subject.map((f) => f && f.eyeY + cropH / 6);
    }
    const xs = solve(targetX, cropW, lo.x, hi.x);
    const ys = solve(targetY, cropH, lo.y, hi.y);
    if (!xs || !ys) return { ...base, look: input.fallback };
    write(cam, xs, ys, crop.w, crop.h);

    const eyes = targetY.flatMap((v, i) => (v === undefined ? [] : [{ eye: v - cropH / 6, frame: Math.min(lastFrame - 1, Math.round(times[i]! * fps)) }]));
    const eyeLine = eyes.length ? median(eyes.map(({ eye, frame }) => (eye * src.h - cam.y[frame]!) / crop.h)) : undefined;
    return { ...base, look: group ? ("group" as const) : ("track" as const), switches, eyeLine: eyeLine === undefined ? undefined : Number(eyeLine.toFixed(3)) };
  });

  return { frames, cam, panel, top, bottom, shots };
}
