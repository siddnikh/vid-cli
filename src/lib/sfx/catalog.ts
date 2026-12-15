// The built-in sound-effects catalog: metadata and the recipe that synthesises each sound live together,
// so the list agents search and the files on disk can never drift apart. Every sound is original
// (synthesised from oscillators and noise), so there is no licence to track.
import {
  add, bitcrush, count, env, fm, gain, gen, loopHz, mix, noise, osc, pan, partials, pluck, reverb, reverse, shape, softclip, SR, stereoAdd, svf, zeros,
  type Sig, type Stereo,
} from "./dsp";
import type { Ctx, LoopParts, Rendered, SfxCategory, SfxDef } from "./render";

type Def = Omit<SfxDef, "category" | "loopable" | "peakAt"> & { peakAt?: number };

const { ad, bump, glide, lerp, gate } = env;
const TAU = Math.PI * 2;
const note = (semis: number) => 440 * Math.pow(2, semis / 12);

// ---------------------------------------------------------------- building blocks

/** Band-passed noise whoosh: cutoff glides lo -> hi at the peak -> end, amplitude bumps at the peak. */
function whoosh(c: Ctx, o: { peak: number; lo: number; hi: number; end?: number; q?: number; color?: "white" | "pink" | "brown"; sharp?: number; pan?: [number, number]; mode?: "bp" | "lp" }): Stereo {
  const d = c.d;
  const fc = (t: number) => {
    const u = t / d;
    return u < o.peak ? glide(o.lo, o.hi, Math.pow(u / o.peak, 1.4)) : glide(o.hi, o.end ?? o.lo, (u - o.peak) / (1 - o.peak));
  };
  const one = () => shape(svf(noise(d, c.r, o.color ?? "pink"), fc, o.q ?? 1.2, o.mode ?? "bp"), (_t, u) => bump(u, o.peak, o.sharp ?? 1));
  if (o.pan) {
    const [a, b] = o.pan;
    return pan(one(), (t) => lerp(a, b, t / d));
  }
  const L = one(), R = one();
  return [mix(d, [L, 0.8], [R, 0.2]), mix(d, [R, 0.8], [L, 0.2])];
}

/** A short filtered-noise click with a tonal body. */
function click(sec: number, r: Ctx["r"], o: { f: number; q?: number; tau: number; tone?: number; toneTau?: number; toneGain?: number }): Sig {
  const n = shape(svf(noise(sec, r), o.f, o.q ?? 2, "bp"), (t) => Math.exp(-t / o.tau));
  if (!o.tone) return n;
  const s = shape(osc(sec, o.tone), (t) => Math.exp(-t / (o.toneTau ?? o.tau * 2)));
  return mix(sec, [n, 1], [s, o.toneGain ?? 0.5]);
}

/** Pitched blip with a decaying envelope; freq may glide. */
function blip(sec: number, f: number | ((t: number) => number), shapeName: "sine" | "square" | "tri" | "saw", attack: number, tau: number, lp = 6000): Sig {
  const x = shape(osc(sec, f, shapeName), (t) => ad(t, attack, tau));
  return shapeName === "sine" ? x : svf(x, lp, 0.7, "lp");
}

/** Bell from inharmonic partials. */
function bell(sec: number, f: number, decay: number, bright = 1): Sig {
  return partials(sec, f, [1, 2.0, 2.76, 4.07, 5.4], [decay, decay * 0.6, decay * 0.45, decay * 0.25, decay * 0.15], [1, 0.35 * bright, 0.5 * bright, 0.2 * bright, 0.12 * bright]);
}

/** Pitch-dropping sine body: kicks, booms, thuds. */
function body(sec: number, f0: number, f1: number, glideTime: number, tau: number, attack = 0.002): Sig {
  return shape(osc(sec, (t) => glide(f0, f1, t / glideTime)), (t) => ad(t, attack, tau));
}

/** Detuned saw stack. */
function supersaw(sec: number, f: number | ((t: number) => number), voices = 5, spread = 0.012): Sig {
  const out = zeros(sec);
  for (let v = 0; v < voices; v++) {
    const det = 1 + spread * (voices === 1 ? 0 : (v / (voices - 1)) * 2 - 1);
    add(out, osc(sec, typeof f === "number" ? f * det : (t) => f(t) * det, "saw", { phase: (v * 0.29) % 1 }), 0, 1 / voices);
  }
  return out;
}

function sequence(sec: number, events: { at: number; sig: Sig; g?: number }[]): Sig {
  const out = zeros(sec);
  for (const e of events) add(out, e.sig, e.at, e.g ?? 1);
  return out;
}

const verb = (x: Sig | Stereo, size: number, wet: number, damp = 0.4) => reverb(x, { size, wet, damp });

// ---------------------------------------------------------------- UI (0.05 to 0.5 s)

const ui: Def[] = [
  {
    id: "ui-tick-soft", name: "Soft tick", duration: 0.05, volume: 0.6, tags: ["tick", "click", "soft", "subtle", "ui", "cursor", "select"],
    useWhen: "a quiet tick when a small item, bullet or number appears",
    render: (c) => click(c.d, c.r, { f: 2600, q: 3, tau: 0.004, tone: 1800, toneTau: 0.006, toneGain: 0.6 }),
  },
  {
    id: "ui-tick-hard", name: "Hard tick", duration: 0.06, volume: 0.55, tags: ["tick", "click", "sharp", "crisp", "ui", "clock"],
    useWhen: "a crisp tick for counters, timers or fast list items",
    render: (c) => click(c.d, c.r, { f: 5200, q: 2, tau: 0.0022, tone: 3300, toneTau: 0.004, toneGain: 0.4 }),
  },
  {
    id: "ui-click-mouse", name: "Mouse click", duration: 0.09, volume: 0.6, tags: ["click", "mouse", "press", "button", "ui", "computer", "tap"],
    useWhen: "a cursor clicks a button in a screen recording or mock UI",
    render: (c) => sequence(c.d, [
      { at: 0, sig: click(0.04, c.r, { f: 3600, q: 2.5, tau: 0.0025, tone: 2200, toneTau: 0.004 }) },
      { at: 0.045, sig: click(0.04, c.r, { f: 4400, q: 2.5, tau: 0.002, tone: 2600, toneTau: 0.003 }), g: 0.55 },
    ]),
  },
  {
    id: "ui-click-deep", name: "Deep click", duration: 0.12, volume: 0.65, tags: ["click", "deep", "wood", "button", "confirm", "ui", "thock"],
    useWhen: "a weighty click for a confirm button or a card snapping into place",
    render: (c) => mix(c.d, [body(c.d, 620, 360, 0.03, 0.018), 1], [click(c.d, c.r, { f: 1300, q: 1.5, tau: 0.003 }), 0.5]),
  },
  {
    id: "ui-pop-bubble", name: "Bubble pop", duration: 0.14, volume: 0.65, tags: ["pop", "bubble", "appear", "ui", "emoji", "sticker", "cute"],
    useWhen: "an emoji, sticker or speech bubble pops onto the screen",
    render: (c) => blip(c.d, (t) => glide(380, 1250, t / 0.045), "sine", 0.003, 0.03),
  },
  {
    id: "ui-pop-small", name: "Small pop", duration: 0.08, volume: 0.6, tags: ["pop", "small", "appear", "ui", "bubble", "light"],
    useWhen: "a small icon or label appears; lighter than the bubble pop",
    render: (c) => blip(c.d, (t) => glide(950, 2300, t / 0.02), "sine", 0.002, 0.012),
  },
  {
    id: "ui-blip-up", name: "Blip up", duration: 0.12, volume: 0.55, tags: ["blip", "up", "rise", "positive", "ui", "beep", "add"],
    useWhen: "something is added, opened or increased",
    render: (c) => blip(c.d, (t) => glide(620, 1500, t / 0.08), "square", 0.004, 0.05, 4500),
  },
  {
    id: "ui-blip-down", name: "Blip down", duration: 0.12, volume: 0.55, tags: ["blip", "down", "fall", "close", "ui", "beep", "remove"],
    useWhen: "something is removed, closed or decreased",
    render: (c) => blip(c.d, (t) => glide(1500, 620, t / 0.08), "square", 0.004, 0.05, 4500),
  },
  {
    id: "ui-toggle-on", name: "Toggle on", duration: 0.16, volume: 0.6, tags: ["toggle", "switch", "on", "enable", "ui", "checkbox", "check"],
    useWhen: "a switch flips on or a checkbox is ticked",
    render: (c) => sequence(c.d, [
      { at: 0, sig: blip(0.06, 1180, "sine", 0.001, 0.012) },
      { at: 0.065, sig: blip(0.08, 1770, "sine", 0.001, 0.016) },
      { at: 0, sig: click(0.03, c.r, { f: 4000, tau: 0.0015 }), g: 0.4 },
    ]),
  },
  {
    id: "ui-toggle-off", name: "Toggle off", duration: 0.16, volume: 0.6, tags: ["toggle", "switch", "off", "disable", "ui", "uncheck"],
    useWhen: "a switch flips off or an option is unticked",
    render: (c) => sequence(c.d, [
      { at: 0, sig: blip(0.06, 1770, "sine", 0.001, 0.012) },
      { at: 0.065, sig: blip(0.08, 1180, "sine", 0.001, 0.016) },
      { at: 0, sig: click(0.03, c.r, { f: 3000, tau: 0.0015 }), g: 0.4 },
    ]),
  },
  {
    id: "ui-ding-notify", name: "Notification ding", duration: 0.5, volume: 0.6, tags: ["ding", "notification", "bell", "alert", "message", "ui", "ping"],
    useWhen: "a message, notification or comment appears on screen",
    render: (c) => verb(bell(c.d, 1320, 0.16), 0.3, 0.18),
  },
  {
    id: "ui-ding-double", name: "Double ding", duration: 0.5, volume: 0.6, tags: ["ding", "double", "notification", "chime", "message", "ui", "two-tone"],
    useWhen: "a friendlier two-note notification, a new DM or a reminder",
    render: (c) => verb(sequence(c.d, [{ at: 0, sig: bell(0.3, 988, 0.08) }, { at: 0.11, sig: bell(0.39, 1319, 0.12) }]), 0.3, 0.18),
  },
  {
    id: "ui-error-buzz", name: "Error buzz", duration: 0.35, volume: 0.55, tags: ["error", "buzz", "wrong", "denied", "invalid", "ui", "no", "fail"],
    useWhen: "something is wrong, rejected or invalid; a wrong answer on screen",
    render: (c) => svf(mix(c.d, [osc(c.d, 140, "square"), 0.5], [osc(c.d, 147.5, "square"), 0.5]), 2400, 0.8, "lp").map((v, i) => v * gate(i / SR, 0, 0.3, 0.008)) as Sig,
  },
  {
    id: "ui-error-double", name: "Double error", duration: 0.42, volume: 0.55, tags: ["error", "double", "denied", "wrong", "ui", "buzz", "access"],
    useWhen: "access denied, a form rejection, a stern no",
    render: (c) => {
      const b = svf(osc(c.d, 196, "saw"), 1800, 1.2, "lp");
      return shape(b, (t) => gate(t, 0, 0.14, 0.006) + gate(t, 0.2, 0.36, 0.006));
    },
  },
  {
    id: "ui-success-chime", name: "Success chime", duration: 0.5, volume: 0.6, tags: ["success", "chime", "done", "complete", "correct", "ui", "positive", "yes"],
    useWhen: "a task completes, a correct answer, a check mark appears",
    render: (c) => verb(sequence(c.d, [1047, 1319, 1568].map((f, k) => ({ at: k * 0.07, sig: mix(0.36, [blip(0.36, f, "sine", 0.002, 0.11), 1], [blip(0.36, f * 2, "sine", 0.002, 0.05), 0.25]) }))), 0.35, 0.2),
  },
  {
    id: "ui-hover-swish", name: "Hover swish", duration: 0.1, volume: 0.5, tags: ["hover", "swish", "tiny", "slide", "ui", "menu", "air"],
    useWhen: "a menu slides open or a small panel moves; the smallest whoosh",
    render: (c) => shape(svf(noise(c.d, c.r), (t) => glide(2200, 7000, t / c.d), 2.5, "bp"), (_t, u) => bump(u, 0.45)),
  },
  {
    id: "ui-keypress", name: "Key press", duration: 0.07, volume: 0.55, tags: ["key", "keyboard", "press", "type", "single", "ui", "tap"],
    useWhen: "a single key press, a letter appearing, a typed character",
    render: (c) => sequence(c.d, [
      { at: 0, sig: click(0.04, c.r, { f: 1900, q: 4, tau: 0.003, tone: 700, toneTau: 0.006, toneGain: 0.5 }) },
      { at: 0.028, sig: click(0.04, c.r, { f: 2600, q: 3, tau: 0.002 }), g: 0.4 },
    ]),
  },
  {
    id: "ui-shutter", name: "Camera shutter", duration: 0.28, volume: 0.6, tags: ["camera", "shutter", "photo", "screenshot", "snap", "picture", "ui"],
    useWhen: "a photo or screenshot is taken, a picture freezes",
    render: (c) => {
      const hit = () => mix(0.12, [click(0.12, c.r, { f: 3800, q: 1.5, tau: 0.004 }), 1], [shape(svf(noise(0.12, c.r), 5200, 12, "bp"), (t) => Math.exp(-t / 0.02)), 0.6]);
      return sequence(c.d, [{ at: 0, sig: hit() }, { at: 0.11, sig: hit(), g: 0.8 }]);
    },
  },
  {
    id: "ui-pluck-notify", name: "Pluck notification", duration: 0.3, volume: 0.6, tags: ["pluck", "notification", "soft", "ping", "ui", "marimba", "gentle"],
    useWhen: "a soft, warm notification that is less bright than a ding",
    render: (c) => shape(fm(c.d, 784, 3.5, (t) => 2.5 * Math.exp(-t / 0.03)), (t) => ad(t, 0.002, 0.07)),
  },
];

// ---------------------------------------------------------------- Transitions (0.3 to 2 s)

const transition: Def[] = [
  {
    id: "whoosh-short", name: "Whoosh, short", duration: 0.4, peakAt: 0.18, volume: 0.65, tags: ["whoosh", "short", "transition", "cut", "fast", "swoosh", "move"],
    useWhen: "a quick cut, a picture sliding in, a fast background swap",
    render: (c) => whoosh(c, { peak: 0.45, lo: 450, hi: 2600, end: 900, q: 1.3 }),
  },
  {
    id: "whoosh-medium", name: "Whoosh, medium", duration: 0.8, peakAt: 0.4, volume: 0.65, tags: ["whoosh", "medium", "transition", "swoosh", "move", "pass"],
    useWhen: "the everyday background swap or b-roll transition",
    render: (c) => whoosh(c, { peak: 0.5, lo: 320, hi: 2100, end: 600, q: 1.1 }),
  },
  {
    id: "whoosh-long", name: "Whoosh, long", duration: 1.5, peakAt: 0.85, volume: 0.6, tags: ["whoosh", "long", "transition", "slow", "sweep", "pass", "fly"],
    useWhen: "a slow scene change, a long camera move, a chapter change",
    render: (c) => {
      const w = whoosh(c, { peak: 0.57, lo: 220, hi: 1700, end: 380, q: 1.0 });
      const tone = shape(osc(c.d, (t) => glide(180, 420, Math.min(1, t / (c.d * 0.57)))), (_t, u) => bump(u, 0.57) * 0.08);
      return stereoAdd(w, tone);
    },
  },
  {
    id: "whoosh-heavy", name: "Heavy whoosh", duration: 1.2, peakAt: 0.6, volume: 0.65, tags: ["whoosh", "heavy", "low", "deep", "transition", "big", "rumble"],
    useWhen: "a weighty transition into a serious or dramatic section",
    render: (c) => {
      const w = whoosh(c, { peak: 0.5, lo: 110, hi: 750, end: 140, q: 0.8, color: "brown", mode: "lp" });
      const sub = shape(osc(c.d, (t) => glide(65, 40, t / c.d)), (_t, u) => bump(u, 0.5) * 0.5);
      return stereoAdd(w, sub);
    },
  },
  {
    id: "swoosh-fast", name: "Fast swoosh", duration: 0.3, peakAt: 0.1, volume: 0.6, tags: ["swoosh", "fast", "whip", "flick", "transition", "airy", "quick"],
    useWhen: "a whip pan, a flick of text, a very fast element entrance",
    render: (c) => whoosh(c, { peak: 0.35, lo: 1500, hi: 6500, end: 2600, q: 1.8, color: "white", sharp: 1.3 }),
  },
  {
    id: "swoosh-bright", name: "Bright swoosh", duration: 0.6, peakAt: 0.27, volume: 0.6, tags: ["swoosh", "bright", "airy", "light", "transition", "sparkle", "slide"],
    useWhen: "a light, airy transition for upbeat or clean explainers",
    render: (c) => whoosh(c, { peak: 0.45, lo: 2800, hi: 9500, end: 4200, q: 1.4, color: "white" }),
  },
  {
    id: "swipe-left", name: "Swipe left", duration: 0.35, peakAt: 0.15, volume: 0.6, tags: ["swipe", "left", "slide", "pan", "transition", "phone", "stereo"],
    useWhen: "an element slides off to the left, or a phone-style swipe left",
    render: (c) => whoosh(c, { peak: 0.42, lo: 700, hi: 3800, end: 1400, q: 1.6, pan: [0.85, -0.85] }),
  },
  {
    id: "swipe-right", name: "Swipe right", duration: 0.35, peakAt: 0.15, volume: 0.6, tags: ["swipe", "right", "slide", "pan", "transition", "phone", "stereo"],
    useWhen: "an element slides off to the right, or a phone-style swipe right",
    render: (c) => whoosh(c, { peak: 0.42, lo: 650, hi: 3500, end: 1300, q: 1.6, pan: [-0.85, 0.85] }),
  },
  {
    id: "zip-up", name: "Zip up", duration: 0.4, peakAt: 0.3, volume: 0.6, tags: ["zip", "zipper", "up", "close", "transition", "fast", "texture"],
    useWhen: "something closes or packs up quickly; a zipper-like ratchet rising",
    render: (c) => {
      let p = 0;
      const teeth = gen(c.d, (t) => {
        p += glide(45, 140, t / c.d) / SR;
        const ph = p % 1;
        return Math.exp(-ph * 9);
      });
      const n = svf(noise(c.d, c.r), (t) => glide(1500, 4600, t / c.d), 2.5, "bp");
      return shape(mix(c.d, [n.map((v, i) => v * teeth[i]!) as Sig, 1]), (_t, u) => bump(u, 0.75, 0.6));
    },
  },
  {
    id: "zip-down", name: "Zip down", duration: 0.45, peakAt: 0.1, volume: 0.6, tags: ["zip", "zipper", "down", "open", "transition", "texture", "unzip"],
    useWhen: "something opens or unpacks; a zipper-like ratchet falling",
    render: (c) => {
      let p = 0;
      const teeth = gen(c.d, (t) => {
        p += glide(150, 40, t / c.d) / SR;
        return Math.exp(-(p % 1) * 9);
      });
      const n = svf(noise(c.d, c.r), (t) => glide(4800, 1300, t / c.d), 2.5, "bp");
      return shape(n.map((v, i) => v * teeth[i]!) as Sig, (_t, u) => bump(u, 0.25, 0.6));
    },
  },
  {
    id: "whoosh-doppler", name: "Doppler fly-by", duration: 1.0, peakAt: 0.5, volume: 0.6, tags: ["doppler", "flyby", "pass", "car", "plane", "transition", "zoom", "whoosh"],
    useWhen: "something zooms past the camera; a fly-by between two scenes",
    render: (c) => {
      const d = c.d;
      const pitch = (t: number) => 230 * (1 + 0.28 * Math.tanh(-(t - d / 2) * 7));
      const tone = svf(osc(d, pitch, "saw"), 1400, 0.9, "lp");
      const air = svf(noise(d, c.r, "pink"), 1600, 0.9, "bp");
      const m = shape(mix(d, [tone, 0.5], [air, 0.8]), (_t, u) => bump(u, 0.5, 1.6));
      return pan(m, (t) => Math.tanh((t - d / 2) * 5));
    },
  },
  {
    id: "whoosh-reverse-in", name: "Reverse whoosh in", duration: 0.9, peakAt: 0.88, volume: 0.6, tags: ["reverse", "whoosh", "suck", "in", "transition", "build", "inhale"],
    useWhen: "sucks into a hard cut; place so it ends exactly on the cut",
    render: (c) => {
      const burst = shape(svf(noise(c.d, c.r, "pink"), 2400, 0.8, "bp"), (t) => ad(t, 0.002, 0.03));
      const [L, R] = verb(burst, 0.75, 0.9, 0.5);
      return [reverse(L), reverse(R)];
    },
  },
  {
    id: "wind-gust", name: "Wind gust", duration: 2.0, peakAt: 0.9, volume: 0.55, tags: ["wind", "gust", "air", "transition", "outdoor", "breeze", "nature"],
    useWhen: "an outdoor transition, a dramatic gust, a soft scene change with air",
    render: (c) => {
      const d = c.d;
      const mod = (t: number) => 0.75 + 0.25 * Math.sin(TAU * 1.3 * t) * Math.sin(TAU * 0.4 * t + 1);
      const one = () => shape(svf(noise(d, c.r, "pink"), (t) => glide(300, 1300, bump(t / d, 0.45)) * mod(t), 3, "bp"), (_t, u) => bump(u, 0.45, 0.8));
      return [one(), one()];
    },
  },
  {
    id: "swish-double", name: "Double swish", duration: 0.6, peakAt: 0.08, volume: 0.6, tags: ["swish", "double", "whip", "transition", "two", "flick", "nunchuck"],
    useWhen: "two quick elements in a row, a playful double flick",
    render: (c) => {
      const s = () => whoosh({ r: c.r, d: 0.22 }, { peak: 0.4, lo: 1200, hi: 5500, end: 2000, q: 1.6, color: "white", sharp: 1.2 });
      return stereoAdd(stereoAdd([zeros(c.d), zeros(c.d)], s(), 0), s(), 0.24, 0.85);
    },
  },
  {
    id: "whoosh-scifi", name: "Sci-fi whoosh", duration: 1.2, peakAt: 0.55, volume: 0.6, tags: ["scifi", "whoosh", "tech", "futuristic", "transition", "laser", "space", "warp"],
    useWhen: "a futuristic or tech transition, a hologram appearing, a warp",
    render: (c) => {
      const d = c.d;
      const w = whoosh(c, { peak: 0.45, lo: 400, hi: 3000, end: 700, q: 2 });
      const sweep = shape(fm(d, (t) => (t < d * 0.45 ? glide(220, 1300, t / (d * 0.45)) : glide(1300, 300, (t - d * 0.45) / (d * 0.55))), 1.5, 1.8), (_t, u) => bump(u, 0.45) * 0.35);
      return stereoAdd(w, pan(sweep, (t) => Math.sin(TAU * 1.5 * t) * 0.6));
    },
  },
  {
    id: "page-flip", name: "Page flip", duration: 0.32, peakAt: 0.12, volume: 0.6, tags: ["page", "flip", "paper", "book", "turn", "transition", "document", "card"],
    useWhen: "turning to the next point, a document or book page, flipping a card",
    render: (c) => {
      const crackle = gen(c.d, () => (c.r.next() < 0.08 ? c.r.bi() * 2 : 0));
      const rustle = svf(mix(c.d, [noise(c.d, c.r), 0.4], [crackle, 1]), 3200, 0.9, "bp");
      return shape(svf(rustle, 900, 0.7, "hp"), (_t, u) => bump(u, 0.38, 0.9));
    },
  },
];

// ---------------------------------------------------------------- Impacts (0.2 to 3 s)

const impact: Def[] = [
  {
    id: "boom-cinematic", name: "Cinematic boom", duration: 3.0, volume: 0.7, tags: ["boom", "cinematic", "trailer", "impact", "huge", "big", "hit", "dramatic", "bass"],
    useWhen: "the biggest moment: a title slam, a dramatic reveal, the hook landing",
    render: (c) => {
      const d = c.d;
      const b = softclip(mix(d, [body(d, 58, 34, 1.2, 0.55, 0.004), 1], [shape(svf(noise(d, c.r, "brown"), 380, 0.7), (t) => ad(t, 0.002, 0.16)), 0.9]), 1.6);
      return verb(shape(b, (t) => Math.exp(-t / 1.4)), 0.88, 0.25, 0.6);
    },
  },
  {
    id: "boom-short", name: "Short boom", duration: 1.2, volume: 0.7, tags: ["boom", "short", "impact", "hit", "bass", "drop", "punchy"],
    useWhen: "a punchy low hit when a word or graphic lands",
    render: (c) => softclip(mix(c.d, [body(c.d, 75, 44, 0.35, 0.22), 1], [shape(svf(noise(c.d, c.r, "brown"), 500, 0.7), (t) => ad(t, 0.001, 0.06)), 0.7]), 1.5),
  },
  {
    id: "sub-drop", name: "Sub drop", duration: 2.0, volume: 0.7, tags: ["sub", "drop", "bass", "low", "impact", "808", "beat", "drop"],
    useWhen: "the beat drops, a switch to a new section, under a big statement",
    render: (c) => shape(osc(c.d, (t) => glide(95, 31, t / 1.6)), (t) => ad(t, 0.01, 0.75)),
  },
  {
    id: "sub-drop-long", name: "Sub drop, long", duration: 3.0, volume: 0.7, tags: ["sub", "drop", "long", "bass", "low", "impact", "rumble", "deep"],
    useWhen: "a slow, heavy drop that lets a moment sink in",
    render: (c) => {
      const s = osc(c.d, (t) => glide(130, 27, t / 2.6));
      const h = softclip(osc(c.d, (t) => glide(130, 27, t / 2.6)), 3);
      return shape(mix(c.d, [s, 0.8], [h, 0.25]), (t) => ad(t, 0.02, 1.0));
    },
  },
  {
    id: "thud-soft", name: "Soft thud", duration: 0.4, volume: 0.65, tags: ["thud", "soft", "drop", "land", "impact", "low", "body", "place"],
    useWhen: "a picture or box lands gently; a soft drop",
    render: (c) => mix(c.d, [body(c.d, 120, 62, 0.06, 0.06), 1], [shape(svf(noise(c.d, c.r), 320, 0.8), (t) => ad(t, 0.001, 0.02)), 0.8]),
  },
  {
    id: "thud-heavy", name: "Heavy thud", duration: 0.8, volume: 0.7, tags: ["thud", "heavy", "drop", "land", "impact", "floor", "weight"],
    useWhen: "something heavy lands; a weighty full stop",
    render: (c) => softclip(mix(c.d, [body(c.d, 85, 46, 0.12, 0.14), 1], [shape(svf(noise(c.d, c.r), 520, 0.8), (t) => ad(t, 0.001, 0.035)), 0.9]), 2),
  },
  {
    id: "punch", name: "Punch", duration: 0.3, volume: 0.65, tags: ["punch", "hit", "fight", "smack", "impact", "comedy", "slap"],
    useWhen: "a punchline that hits like a punch, a fight gag",
    render: (c) => softclip(mix(c.d, [body(c.d, 160, 72, 0.04, 0.05), 1], [click(c.d, c.r, { f: 1500, q: 0.9, tau: 0.008 }), 0.9]), 2.5),
  },
  {
    id: "punch-heavy", name: "Heavy punch", duration: 0.5, volume: 0.7, tags: ["punch", "heavy", "hit", "fight", "impact", "knockout", "body"],
    useWhen: "a knockout moment; a harder punch",
    render: (c) => softclip(mix(c.d, [body(c.d, 130, 52, 0.06, 0.09), 1.1], [click(c.d, c.r, { f: 1100, q: 0.8, tau: 0.012 }), 1], [shape(svf(noise(c.d, c.r, "brown"), 300), (t) => ad(t, 0.001, 0.08)), 0.6]), 3),
  },
  {
    id: "slam-door", name: "Door slam", duration: 0.8, volume: 0.65, tags: ["slam", "door", "close", "shut", "impact", "wood", "room"],
    useWhen: "shutting something down, an ending, a door closing on an idea",
    render: (c) => {
      const modes = partials(c.d, 95, [1, 1.9, 2.55, 3.4], [0.18, 0.12, 0.09, 0.06], [1, 0.6, 0.5, 0.3]);
      const hit = shape(svf(noise(c.d, c.r), 900, 0.8), (t) => ad(t, 0.001, 0.04));
      return verb(softclip(mix(c.d, [modes, 0.8], [hit, 1]), 1.8), 0.4, 0.22, 0.6);
    },
  },
  {
    id: "metal-hit", name: "Metal hit", duration: 1.5, volume: 0.6, tags: ["metal", "hit", "clang", "impact", "steel", "anvil", "industrial", "ring"],
    useWhen: "an industrial or tough moment; a steel clang that rings out",
    render: (c) => {
      const ring = partials(c.d, 310, [1, 1.47, 2.31, 3.17, 4.53, 5.92, 7.1], [0.6, 0.45, 0.35, 0.25, 0.18, 0.12, 0.08], [1, 0.8, 0.7, 0.5, 0.45, 0.3, 0.2]);
      const tr = shape(svf(noise(c.d, c.r), 3000, 0.7, "hp"), (t) => ad(t, 0.0005, 0.006));
      return verb(mix(c.d, [ring, 0.7], [tr, 0.8]), 0.5, 0.2);
    },
  },
  {
    id: "metal-clang-small", name: "Small metal clang", duration: 0.8, volume: 0.6, tags: ["metal", "clang", "small", "pan", "tool", "impact", "tin", "ring"],
    useWhen: "a lighter metallic hit: a tool, a pan, a can",
    render: (c) => {
      const ring = partials(c.d, 720, [1, 1.59, 2.14, 2.83, 3.9], [0.22, 0.16, 0.12, 0.08, 0.05], [1, 0.7, 0.6, 0.4, 0.3]);
      return mix(c.d, [ring, 0.8], [click(c.d, c.r, { f: 5000, tau: 0.003 }), 0.6]);
    },
  },
  {
    id: "glass-tink", name: "Glass tink", duration: 0.6, volume: 0.55, tags: ["glass", "tink", "clink", "cheers", "impact", "bright", "crystal", "toast"],
    useWhen: "a toast, a crisp idea, a small bright accent",
    render: (c) => verb(mix(c.d, [partials(c.d, 2750, [1, 2.32, 4.25, 6.6], [0.12, 0.06, 0.035, 0.02], [1, 0.5, 0.3, 0.15]), 1], [click(c.d, c.r, { f: 8000, tau: 0.0015 }), 0.3]), 0.3, 0.2, 0.2),
  },
  {
    id: "glass-tink-double", name: "Double glass clink", duration: 0.8, volume: 0.55, tags: ["glass", "clink", "double", "cheers", "toast", "celebrate", "crystal"],
    useWhen: "cheers, a celebration, two glasses touching",
    render: (c) => verb(sequence(c.d, [
      { at: 0, sig: partials(0.5, 2600, [1, 2.4, 4.4], [0.1, 0.05, 0.03], [1, 0.5, 0.3]) },
      { at: 0.09, sig: partials(0.6, 3050, [1, 2.3, 4.1], [0.13, 0.06, 0.03], [1, 0.5, 0.3]), g: 0.8 },
    ]), 0.3, 0.2, 0.2),
  },
  {
    id: "wood-knock", name: "Wood knock", duration: 0.25, volume: 0.65, tags: ["wood", "knock", "block", "tap", "impact", "percussion", "hollow"],
    useWhen: "a dry, woody accent on a list item or a beat",
    render: (c) => mix(c.d, [body(c.d, 440, 410, 0.02, 0.028, 0.0005), 1], [shape(svf(noise(c.d, c.r), 950, 8, "bp"), (t) => ad(t, 0.0005, 0.02)), 1.2]),
  },
  {
    id: "trailer-hit", name: "Trailer hit", duration: 2.5, volume: 0.7, tags: ["trailer", "hit", "epic", "cinematic", "impact", "braam", "big", "dramatic"],
    useWhen: "an epic title card, a 'this changes everything' moment",
    render: (c) => {
      const d = c.d;
      const low = body(d, 62, 38, 0.6, 0.6, 0.003);
      const braam = shape(svf(supersaw(d, 55, 5, 0.01), (t) => glide(2200, 300, t / 1.5), 1.2), (t) => ad(t, 0.004, 0.55));
      const metal = partials(d, 410, [1, 1.47, 2.31, 3.17], [0.4, 0.3, 0.2, 0.15], [0.6, 0.5, 0.4, 0.3]);
      const n = shape(noise(d, c.r, "pink"), (t) => ad(t, 0.001, 0.05));
      return verb(softclip(mix(d, [low, 1], [braam, 0.5], [metal, 0.25], [n, 0.5]), 1.5), 0.85, 0.3, 0.5);
    },
  },
  {
    id: "kick-808", name: "808 kick", duration: 1.0, volume: 0.65, tags: ["kick", "808", "bass", "drum", "beat", "impact", "hiphop", "boom"],
    useWhen: "a beat accent under a cut or a punchline in a music-led edit",
    render: (c) => mix(c.d, [body(c.d, 160, 50, 0.05, 0.32, 0.001), 1], [click(c.d, c.r, { f: 3000, q: 1, tau: 0.002 }), 0.3]),
  },
];

// ---------------------------------------------------------------- Risers and downers (1 to 8 s)

function noiseRiser(c: Ctx, tremolo: boolean): Stereo {
  const d = c.d;
  const one = () => {
    const x = svf(noise(d, c.r), (t) => glide(250, 9000, t / d), (t) => lerp(1, 3.5, t / d), "bp");
    let ph = 0;
    return shape(x, (t, u) => {
      ph += glide(3, 22, u) / SR;
      const trem = tremolo ? 0.65 + 0.35 * Math.sin(TAU * ph) : 1;
      return Math.pow(u, 1.8) * trem;
    });
  };
  return [one(), one()];
}

function synthRiser(c: Ctx, top: number): Stereo {
  const d = c.d;
  const f = (t: number) => glide(110, top, Math.pow(t / d, 1.3));
  const s = svf(supersaw(d, f, 5, 0.015), (t) => glide(400, 7000, t / d), 1.5, "lp");
  const n = svf(noise(d, c.r), (t) => glide(1000, 10000, t / d), 1, "bp");
  const m = shape(mix(d, [s, 1], [n, 0.25]), (_t, u) => Math.pow(u, 1.5));
  return pan(m, (t) => 0.4 * Math.sin(TAU * 0.5 * t) * (t / d));
}

function reverseSwell(c: Ctx, root: number): Stereo {
  const d = c.d;
  const chord = [1, 1.25, 1.5, 2].map((k) => osc(d, root * k, "saw"));
  const stab = shape(svf(mix(d, ...chord.map((x) => [x, 0.25] as [Sig, number])), 2600, 0.8), (t) => ad(t, 0.003, 0.12));
  const [L, R] = reverb(stab, { size: 0.9, wet: 1, dry: 0.3, damp: 0.3 });
  const env = (x: Sig) => shape(reverse(x), (_t, u) => Math.pow(u, 0.7));
  return [env(L), env(R)];
}

function tensionBuild(c: Ctx): Stereo {
  const d = c.d;
  let ph = 0;
  const drone = mix(d, [svf(osc(d, (t) => 55 * glide(1, 1.5, t / d), "saw"), 700, 1), 0.5], [svf(osc(d, (t) => 58.3 * glide(1, 1.5, t / d), "saw"), 700, 1), 0.5], [osc(d, (t) => 110 * glide(1, 1.5, t / d), "square"), 0.12]);
  const trem = shape(drone, (t, u) => {
    ph += glide(2, 16, u) / SR;
    return (0.55 + 0.45 * Math.sin(TAU * ph)) * glide(0.15, 1, u);
  });
  const hiss = shape(svf(noise(d, c.r), (t) => glide(800, 7000, t / d), 1.2, "bp"), (_t, u) => Math.pow(u, 2.5) * 0.6);
  return stereoAdd(pan(trem, 0), [hiss, svf(noise(d, c.r), (t) => glide(800, 7000, t / d), 1.2, "bp").map((v, i) => v * Math.pow(i / (d * SR), 2.5) * 0.6) as Sig]);
}

function powerDown(c: Ctx): Sig {
  const d = c.d;
  const f = (t: number) => glide(520, 38, Math.pow(t / d, 0.8));
  const tone = mix(d, [osc(d, f, "saw"), 0.6], [osc(d, (t) => f(t) * 1.5, "square"), 0.25]);
  return shape(svf(tone, (t) => glide(5000, 200, t / d), 1.3), (t, u) => ad(t, 0.01, 10) * Math.pow(1 - u, 1.2));
}

const riserDefs: (Def & { peakAt: number })[] = [
  ...[2, 4, 8].map((s) => ({
    id: `noise-riser-${s}s`, name: `Noise riser, ${s} s`, duration: s, peakAt: s, volume: 0.55,
    tags: ["riser", "noise", "build", "rise", "transition", "tension", "sweep", "up", `${s}s`],
    useWhen: s === 8 ? "a long build into a drop or reveal, with a speeding tremolo; end it exactly on the hit" : `a ${s}-second build of white noise into a cut, drop or reveal; end it on the hit`,
    render: (c: Ctx) => noiseRiser(c, s === 8),
  })),
  ...[2, 4, 6].map((s) => ({
    id: `synth-riser-${s}s`, name: `Synth riser, ${s} s`, duration: s, peakAt: s, volume: 0.55,
    tags: ["riser", "synth", "build", "rise", "edm", "pitch", "up", "hype", `${s}s`],
    useWhen: `a pitched ${s}-second build for hype moments, countdowns and drops`,
    render: (c: Ctx) => synthRiser(c, s === 2 ? 660 : s === 4 ? 880 : 1100),
  })),
  ...[1, 2, 3].map((s) => ({
    id: `reverse-swell-${s}s`, name: `Reverse swell, ${s} s`, duration: s, peakAt: s, volume: 0.55,
    tags: ["reverse", "swell", "build", "suck", "cinematic", "rise", "reveal", `${s}s`],
    useWhen: `a ${s}-second reversed chord swelling into a cut or a title`,
    render: (c: Ctx) => reverseSwell(c, s === 1 ? 220 : s === 2 ? 196 : 174.6),
  })),
  ...[4, 8].map((s) => ({
    id: `tension-build-${s}s`, name: `Tension build, ${s} s`, duration: s, peakAt: s, volume: 0.55,
    tags: ["tension", "build", "suspense", "drone", "rise", "dramatic", "anticipation", "countdown", `${s}s`],
    useWhen: `${s} seconds of suspense before a reveal, a result or a twist`,
    render: tensionBuild,
  })),
  ...[1, 2].map((s) => ({
    id: `power-down-${s}s`, name: `Power down, ${s} s`, duration: s, peakAt: 0, volume: 0.6,
    tags: ["power", "down", "shutdown", "off", "fail", "downer", "battery", "die", `${s}s`],
    useWhen: s === 1 ? "something switches off or dies; a quick failure" : "a slow shutdown, an idea dying, the energy draining out",
    render: powerDown,
  })),
  {
    id: "downlifter-noise-2s", name: "Noise downlifter, 2 s", duration: 2, peakAt: 0, volume: 0.55,
    tags: ["downlifter", "downer", "fall", "noise", "sweep", "down", "release", "after", "2s"],
    useWhen: "right after a drop or big hit, to release the energy",
    render: (c) => {
      const one = () => shape(svf(noise(c.d, c.r), (t) => glide(9000, 200, t / c.d), 1.5, "bp"), (t, u) => ad(t, 0.01, 10) * Math.pow(1 - u, 1.6));
      return [one(), one()];
    },
  },
  {
    id: "downlifter-deep-4s", name: "Deep downlifter, 4 s", duration: 4, peakAt: 0, volume: 0.55,
    tags: ["downlifter", "downer", "fall", "deep", "sub", "cinematic", "descend", "4s"],
    useWhen: "a long, deep descent after a reveal or into a calmer section",
    render: (c) => {
      const d = c.d;
      const n = svf(noise(d, c.r, "pink"), (t) => glide(5000, 120, t / d), 1.2, "bp");
      const sub = osc(d, (t) => glide(110, 32, t / d));
      return verb(shape(mix(d, [n, 0.7], [sub, 0.6]), (t, u) => ad(t, 0.02, 10) * Math.pow(1 - u, 1.4)), 0.7, 0.25);
    },
  },
  {
    id: "riser-shepard-6s", name: "Endless riser, 6 s", duration: 6, peakAt: 6, volume: 0.5,
    tags: ["shepard", "riser", "endless", "tension", "rise", "anxiety", "build", "6s"],
    useWhen: "an anxious, seemingly endless climb; rising stakes",
    render: (c) => {
      const d = c.d;
      const out = zeros(d);
      for (let k = 0; k < 5; k++) {
        let p = 0;
        add(out, gen(d, (t) => {
          const pos = ((k + (t / d) * 1.6) % 5) / 5;
          const f = 55 * Math.pow(2, pos * 5);
          p += f / SR;
          const g = Math.pow(Math.sin(Math.PI * pos), 2);
          return Math.sin(TAU * p) * g;
        }), 0, 0.3);
      }
      return verb(shape(out, (_t, u) => glide(0.25, 1, u)), 0.6, 0.25);
    },
  },
  {
    id: "tape-stop-1s", name: "Tape stop", duration: 1, peakAt: 0, volume: 0.6,
    tags: ["tape", "stop", "slow", "down", "record", "halt", "downer", "music", "1s"],
    useWhen: "the music grinds to a halt; a 'wait, what?' moment",
    render: (c) => {
      const d = c.d;
      const rate = (t: number) => Math.pow(Math.max(0, 1 - t / (d * 0.95)), 1.6);
      const chord = [220, 277.2, 329.6, 110].map((f) => osc(d, (t) => f * rate(t) + 0.5, "saw"));
      const m = mix(d, ...chord.map((x) => [x, 0.25] as [Sig, number]));
      return shape(svf(m, (t) => 300 + 3000 * rate(t), 0.8), (t) => ad(t, 0.005, 10) * Math.min(1, rate(t) * 3));
    },
  },
];

// ---------------------------------------------------------------- Stingers (0.5 to 3 s)

function arpeggio(sec: number, freqs: number[], step: number, voice: (f: number, len: number) => Sig): Sig {
  return sequence(sec, freqs.map((f, k) => ({ at: k * step, sig: voice(f, Math.max(0.05, sec - k * step)) })));
}

const chip = (f: number, len: number, tau = 0.08) => svf(shape(osc(len, f, "pulse", { width: 0.25 }), (t) => ad(t, 0.002, tau)), 7000, 0.7);

const stinger: Def[] = [
  {
    id: "reveal-hit", name: "Reveal hit", duration: 2.5, volume: 0.65, tags: ["reveal", "hit", "stinger", "chord", "dramatic", "big", "announce", "title"],
    useWhen: "the moment the answer, product or result is revealed",
    render: (c) => {
      const d = c.d;
      const chord = [note(-21), note(-14), note(-9), note(-2)].map((f) => supersaw(d, f, 3, 0.008));
      const pad = shape(svf(mix(d, ...chord.map((x) => [x, 0.3] as [Sig, number])), (t) => glide(5000, 900, t / d), 0.9), (t) => ad(t, 0.004, 0.8));
      return verb(mix(d, [pad, 1], [body(d, 70, 42, 0.2, 0.25), 0.9]), 0.8, 0.3);
    },
  },
  {
    id: "reveal-shimmer", name: "Shimmer reveal", duration: 3.0, volume: 0.6, tags: ["reveal", "shimmer", "bright", "magic", "glow", "stinger", "dreamy", "angelic"],
    useWhen: "a soft, glowing reveal of something beautiful or new",
    render: (c) => {
      const d = c.d;
      const bells = sequence(d, [note(15), note(19), note(22), note(27), note(31)].map((f, k) => ({ at: k * 0.035, sig: bell(d, f, 0.9, 0.6) })));
      const air = shape(svf(noise(d, c.r), 7000, 1, "bp"), (t) => ad(t, 0.05, 0.6) * 0.15);
      return verb(mix(d, [bells, 0.6], [air, 1]), 0.92, 0.45, 0.2);
    },
  },
  {
    id: "magic-sparkle", name: "Magic sparkle", duration: 1.5, volume: 0.55, tags: ["magic", "sparkle", "glitter", "fairy", "wand", "shine", "twinkle", "stinger"],
    useWhen: "something becomes perfect, clean or magical; a before and after",
    render: (c) => {
      const d = c.d;
      const out: Stereo = [zeros(d), zeros(d)];
      for (let k = 0; k < 42; k++) {
        const at = Math.pow(c.r.next(), 1.6) * d * 0.7;
        const f = c.r.range(2400, 8500);
        stereoAdd(out, pan(blip(0.12, f, "sine", 0.001, 0.03), c.r.bi() * 0.8), at, 0.5 * (1 - at / d));
      }
      return reverb(out, { size: 0.7, wet: 0.35, damp: 0.2 });
    },
  },
  {
    id: "magic-sparkle-short", name: "Short sparkle", duration: 0.8, volume: 0.55, tags: ["magic", "sparkle", "short", "twinkle", "shine", "clean", "stinger"],
    useWhen: "a quick shine on a logo, a clean result, a tiny bit of magic",
    render: (c) => {
      const d = c.d;
      const freqs = [note(24), note(28), note(31), note(36), note(40)];
      const run = arpeggio(d, freqs, 0.04, (f, len) => blip(len, f, "sine", 0.001, 0.06));
      return reverb(run, { size: 0.6, wet: 0.35, damp: 0.2 });
    },
  },
  {
    id: "level-up", name: "Level up", duration: 1.0, volume: 0.55, tags: ["level", "up", "game", "8bit", "chiptune", "win", "achievement", "progress", "retro"],
    useWhen: "a milestone, an upgrade, a skill unlocked; retro game energy",
    render: (c) => arpeggio(c.d, [0, 4, 7, 12, 16, 19, 24].map((s) => note(s + 3)), 0.06, (f, len) => chip(f, Math.min(len, 0.5), 0.07)),
  },
  {
    id: "level-up-long", name: "Level up, with chord", duration: 1.8, volume: 0.55, tags: ["level", "up", "game", "8bit", "fanfare", "achievement", "win", "retro", "complete"],
    useWhen: "a bigger achievement; a level complete with a held final chord",
    render: (c) => {
      const d = c.d;
      const run = arpeggio(0.6, [0, 4, 7, 12, 16].map((s) => note(s + 5)), 0.07, (f, len) => chip(f, Math.min(len, 0.3), 0.05));
      const vib = (f: number) => (t: number) => f * (1 + 0.006 * Math.sin(TAU * 6 * t));
      const held = shape(mix(1.2, ...[note(17), note(21), note(24)].map((f) => [svf(osc(1.2, vib(f), "pulse", { width: 0.3 }), 6000), 0.3] as [Sig, number])), (t) => ad(t, 0.005, 0.5));
      return sequence(d, [{ at: 0, sig: run }, { at: 0.38, sig: held }]);
    },
  },
  {
    id: "coin", name: "Coin", duration: 0.5, volume: 0.55, tags: ["coin", "money", "collect", "pickup", "game", "cash", "earn", "retro"],
    useWhen: "money, earnings, a reward collected; one coin",
    render: (c) => sequence(c.d, [
      { at: 0, sig: svf(shape(osc(0.07, 988, "square"), (t) => gate(t, 0, 0.068, 0.002)), 7000) },
      { at: 0.07, sig: svf(shape(osc(0.43, 1319, "square"), (t) => ad(t, 0.002, 0.11)), 7000) },
    ]),
  },
  {
    id: "coin-double", name: "Double coin", duration: 0.7, volume: 0.55, tags: ["coin", "double", "money", "collect", "cash", "game", "earn", "profit"],
    useWhen: "more money, a bonus, two rewards in a row",
    render: (c) => {
      const one = () => sequence(0.45, [
        { at: 0, sig: svf(shape(osc(0.06, 1047, "square"), (t) => gate(t, 0, 0.058, 0.002)), 7000) },
        { at: 0.06, sig: svf(shape(osc(0.39, 1568, "square"), (t) => ad(t, 0.002, 0.08)), 7000) },
      ]);
      return sequence(c.d, [{ at: 0, sig: one() }, { at: 0.17, sig: one(), g: 0.8 }]);
    },
  },
  {
    id: "fail-trombone", name: "Sad trombone slide", duration: 2.0, volume: 0.6, tags: ["fail", "sad", "trombone", "wah", "lose", "comedy", "oops", "flop", "disappointed"],
    useWhen: "an epic fail, a flop, a disappointing result (comedic)",
    render: (c) => {
      const d = c.d;
      const steps = [note(-14), note(-15), note(-16)];
      const f = (t: number) => {
        if (t < 0.3) return steps[0]!;
        if (t < 0.6) return steps[1]!;
        if (t < 0.9) return steps[2]!;
        return note(-17.5) * (1 + 0.02 * Math.sin(TAU * 5.5 * (t - 0.9))) * glide(1, 0.94, (t - 0.9) / 1.1);
      };
      const wah = (t: number) => (t < 0.9 ? 400 + 1200 * Math.sin((Math.PI * ((t % 0.3) / 0.3))) : 500 + 900 * Math.abs(Math.sin(TAU * 2.75 * (t - 0.9))));
      const tone = svf(osc(d, f, "saw"), wah, 2.5, "lp");
      return shape(tone, (t) => (t < 0.9 ? 0.45 + 0.55 * Math.sin(Math.PI * ((t % 0.3) / 0.3)) : Math.exp(-(t - 0.9) / 0.6)));
    },
  },
  {
    id: "fail-buzzer", name: "Wrong-answer buzzer", duration: 1.2, volume: 0.55, tags: ["fail", "buzzer", "wrong", "answer", "gameshow", "lose", "error", "nope"],
    useWhen: "a game-show style wrong answer; a loud no",
    render: (c) => softclip(svf(mix(c.d, [osc(c.d, 92, "square"), 0.5], [osc(c.d, 97, "saw"), 0.5]), 1600, 1, "lp"), 2).map((v, i) => v * gate(i / SR, 0, 0.95, 0.01)) as Sig,
  },
  {
    id: "tada-fanfare", name: "Ta-da fanfare", duration: 1.5, volume: 0.6, tags: ["tada", "fanfare", "win", "brass", "celebrate", "announce", "success", "stinger"],
    useWhen: "a proud 'ta-da' when a result or finished thing is shown",
    render: (c) => {
      const d = c.d;
      const brass = (len: number, notes: number[]) => shape(mix(len, ...notes.map((n) => [svf(supersaw(len, note(n), 3, 0.004), (t) => 600 + 3500 * Math.exp(-t / 0.15), 1.2), 0.35] as [Sig, number])), (t) => ad(t, 0.012, 0.25));
      const held = (len: number, notes: number[]) => shape(mix(len, ...notes.map((n) => [svf(supersaw(len, note(n), 3, 0.004), (t) => 900 + 2500 * Math.exp(-t / 0.4), 1), 0.35] as [Sig, number])), (t) => ad(t, 0.02, 0.5));
      return verb(sequence(d, [{ at: 0, sig: brass(0.18, [-5, -1, 2]) }, { at: 0.2, sig: held(1.3, [0, 4, 7, 12]) }]), 0.6, 0.2);
    },
  },
  {
    id: "win-arpeggio", name: "Win arpeggio", duration: 1.2, volume: 0.55, tags: ["win", "arpeggio", "success", "happy", "bright", "pluck", "positive", "stinger"],
    useWhen: "a cheerful win, a good outcome, a happy moment",
    render: (c) => verb(arpeggio(c.d, [0, 4, 7, 11, 12, 16, 19, 23].map((s) => note(s + 3)), 0.055, (f, len) => shape(fm(len, f, 3, (t) => 2 * Math.exp(-t / 0.05)), (t) => ad(t, 0.002, 0.18))), 0.5, 0.25),
  },
  {
    id: "suspense-sting", name: "Suspense sting", duration: 2.5, volume: 0.6, tags: ["suspense", "sting", "horror", "dissonant", "twist", "shock", "dramatic", "creepy"],
    useWhen: "a twist, a shocking fact, a creepy or ominous turn",
    render: (c) => {
      const d = c.d;
      const freqs = [note(-12), note(-11), note(-6), note(1)];
      const strings = freqs.map((f, k) => svf(osc(d, (t) => f * (1 + 0.004 * Math.sin(TAU * (5 + k) * t)), "saw"), 2200, 0.8));
      const m = shape(mix(d, ...strings.map((x) => [x, 0.28] as [Sig, number])), (t) => ad(t, 0.006, 0.7) * (0.7 + 0.3 * Math.sin(TAU * 9 * t)));
      return verb(mix(d, [m, 1], [body(d, 60, 40, 0.3, 0.3), 0.6]), 0.85, 0.35);
    },
  },
];

// ---------------------------------------------------------------- Glitch and tech (0.2 to 4 s)

function glitch(c: Ctx, density: number): Sig {
  const d = c.d;
  const out = zeros(d);
  let t = 0;
  while (t < d - 0.01) {
    const len = c.r.range(0.008, 0.045) / density;
    const kind = c.r.int(0, 4);
    let seg: Sig;
    if (kind === 0) seg = osc(len, c.r.range(200, 3000), "square");
    else if (kind === 1) seg = svf(noise(len, c.r), c.r.range(1000, 9000), 2, "bp");
    else if (kind === 2) seg = bitcrush(osc(len, c.r.range(80, 600), "saw"), 3, 6);
    else if (kind === 3) seg = zeros(len);
    else seg = bitcrush(noise(len, c.r), 2, c.r.int(8, 40));
    shape(seg, (tt) => gate(tt, 0, len, 0.0008));
    add(out, seg, t, c.r.range(0.3, 0.9));
    t += len;
  }
  return out;
}

function stutter(src: Sig, slices: number[]): Sig {
  // slices: lengths (s) of the repeated grain, played back to back from the source start.
  const total = src.length;
  const out = new Float32Array(total);
  let o = 0;
  for (const s of slices) {
    const n = count(s);
    for (let i = 0; i < n && o < total; i++, o++) out[o] = src[i]! * Math.min(1, i / 48, (n - i) / 48);
  }
  return out;
}

function beeps(c: Ctx, rate: number, lo: number, hi: number, shapeName: "sine" | "square"): Sig {
  const d = c.d;
  const out = zeros(d);
  for (let t = 0; t < d - 0.06; t += 1 / rate) {
    if (c.r.next() < 0.15) continue;
    const len = (1 / rate) * c.r.range(0.4, 0.8);
    add(out, shape(osc(len, Math.round(c.r.range(lo, hi) / 100) * 100, shapeName), (tt) => gate(tt, 0, len, 0.002)), t, 0.6);
  }
  return shapeName === "sine" ? out : svf(out, 6000);
}

function typing(c: Ctx, cps: number): Sig {
  const d = c.d;
  const out = zeros(d);
  let t = 0.01;
  // The burst stops a little before the end so the last key press is not inside the release.
  while (t < d - Math.min(0.35, d * 0.2)) {
    const f = c.r.range(1500, 3600);
    const k = click(0.06, c.r, { f, q: 3, tau: 0.003, tone: c.r.range(500, 900), toneTau: 0.006, toneGain: 0.5 });
    add(out, k, t, c.r.range(0.5, 1));
    if (c.r.next() < 0.5) add(out, click(0.04, c.r, { f: f * 1.3, tau: 0.002 }), t + 0.025, 0.3);
    t += (1 / cps) * c.r.range(0.5, 1.6) + (c.r.next() < 0.08 ? 0.25 : 0);
  }
  // Key clicks are very peaky; a soft clip evens out the transients so the burst reads at a normal level.
  let peak = 0;
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]!));
  return softclip(gain(out, 1 / peak), 3);
}

function servo(c: Ctx, f: (t: number) => number): Sig {
  const d = c.d;
  const motor = mix(d, [osc(d, f, "saw"), 0.6], [osc(d, (t) => f(t) * 2.01, "square"), 0.2], [noise(d, c.r), 0.15]);
  const res = mix(d, [svf(motor, 900, 4, "bp"), 1], [svf(motor, 2300, 5, "bp"), 0.7], [svf(motor, 300, 1), 0.4]);
  return shape(res, (t) => gate(t, 0, d, 0.04) * (0.85 + 0.15 * Math.sin(TAU * 13 * t)));
}

const glitchDefs: Def[] = [
  {
    id: "glitch-short", name: "Digital glitch, short", duration: 0.4, volume: 0.55, tags: ["glitch", "digital", "error", "corrupt", "tech", "short", "cut", "data"],
    useWhen: "a glitch cut, a corrupted screen, a jump between takes",
    render: (c) => glitch(c, 1),
  },
  {
    id: "glitch-long", name: "Digital glitch, long", duration: 1.5, volume: 0.55, tags: ["glitch", "digital", "corrupt", "malfunction", "tech", "long", "hack", "data"],
    useWhen: "a longer malfunction, a hacked screen, a broken signal",
    render: (c) => glitch(c, 1.3),
  },
  {
    id: "bitcrush-stutter", name: "Bit-crush stutter", duration: 1.0, volume: 0.55, tags: ["stutter", "bitcrush", "glitch", "repeat", "lofi", "tech", "chop", "8bit"],
    useWhen: "a stuttering, chopped moment; a repeated word effect; lofi tech",
    render: (c) => {
      const src = bitcrush(svf(mix(c.d, [osc(c.d, 220, "saw"), 0.5], [osc(c.d, 330, "square"), 0.3], [noise(c.d, c.r), 0.1]), 3000), 4, 4);
      return stutter(src, [0.08, 0.08, 0.08, 0.08, 0.05, 0.05, 0.05, 0.05, 0.03, 0.03, 0.03, 0.03, 0.02, 0.02, 0.02, 0.02, 0.015, 0.015, 0.015, 0.015, 0.2]);
    },
  },
  {
    id: "stutter-buzz", name: "Stutter buzz", duration: 0.6, volume: 0.55, tags: ["stutter", "buzz", "electric", "glitch", "short", "zap", "malfunction"],
    useWhen: "an electrical stutter; a device misbehaving",
    render: (c) => {
      let p = 0;
      const buzz = svf(osc(c.d, 120, "saw"), 2500, 1.5);
      return shape(buzz, (t, u) => {
        p += glide(8, 40, u) / SR;
        return (p % 1 < 0.5 ? 1 : 0.05) * gate(t, 0, c.d, 0.002);
      });
    },
  },
  {
    id: "data-beeps", name: "Data beeps", duration: 1.5, volume: 0.5, tags: ["data", "beeps", "computer", "processing", "tech", "robot", "calculate", "terminal"],
    useWhen: "a computer processing, calculating or loading; numbers on screen",
    render: (c) => beeps(c, 12, 900, 3200, "sine"),
  },
  {
    id: "data-beeps-fast", name: "Fast data beeps", duration: 0.8, volume: 0.5, tags: ["data", "beeps", "fast", "computer", "retro", "robot", "processing", "chirp"],
    useWhen: "rapid data transfer, a retro computer, quick analysis",
    render: (c) => beeps(c, 28, 1500, 4200, "square"),
  },
  {
    id: "typing-burst", name: "Typing burst", duration: 1.5, volume: 0.6, tags: ["typing", "keyboard", "type", "computer", "write", "text", "keys", "burst"],
    useWhen: "text being typed on screen, a short message being written",
    render: (c) => typing(c, 11),
  },
  {
    id: "typing-long", name: "Typing, long", duration: 4.0, volume: 0.55, tags: ["typing", "keyboard", "long", "work", "coding", "write", "computer", "keys"],
    useWhen: "someone working at a keyboard, coding, a long typed paragraph",
    render: (c) => typing(c, 9),
  },
  {
    id: "scanner-sweep", name: "Scanner sweep", duration: 2.0, volume: 0.5, tags: ["scan", "scanner", "sweep", "laser", "analyze", "tech", "beam", "search", "detect"],
    useWhen: "something being scanned, analysed or detected; a hologram sweep",
    render: (c) => {
      const d = c.d;
      const tone = shape(osc(d, (t) => 1200 + 900 * Math.sin(Math.PI * (t / d))), (t) => 0.5 + 0.5 * Math.sin(TAU * 26 * t));
      const beam = svf(noise(d, c.r), (t) => 1500 + 3000 * Math.sin(Math.PI * (t / d)), 6, "bp");
      const m = shape(mix(d, [tone, 0.35], [beam, 0.9]), (t) => gate(t, 0, d, 0.08));
      return pan(m, (t) => Math.sin(Math.PI * (t / d) * 2) * 0.7);
    },
  },
  {
    id: "servo-short", name: "Servo, short", duration: 0.6, volume: 0.55, tags: ["servo", "motor", "robot", "mechanical", "move", "short", "whirr", "machine"],
    useWhen: "a robot arm or mechanism moves once; a gadget adjusts",
    render: (c) => servo(c, (t) => glide(110, 260, t / 0.3)),
  },
  {
    id: "servo-long", name: "Servo, long", duration: 1.5, volume: 0.55, tags: ["servo", "motor", "robot", "mechanical", "long", "whirr", "machine", "drive"],
    useWhen: "a longer robotic movement, a camera rig, machinery working",
    render: (c) => servo(c, (t) => 190 + 50 * Math.sin(TAU * 0.9 * t) + 30 * Math.sin(TAU * 2.3 * t)),
  },
  {
    id: "modem-chatter", name: "Modem chatter", duration: 2.5, volume: 0.5, tags: ["modem", "data", "dialup", "retro", "internet", "connect", "transfer", "computer"],
    useWhen: "connecting, transmitting, old-internet nostalgia",
    render: (c) => {
      const d = c.d;
      const tones = [1070, 1270, 2025, 2225, 1650, 1850];
      let f = 1270;
      const fsk = osc(d, (t) => {
        if (((t * SR) | 0) % 480 === 0) f = c.r.pick(tones);
        return f;
      });
      const hiss = svf(noise(d, c.r), 2000, 0.8, "bp");
      return shape(mix(d, [fsk, 0.4], [hiss, 0.25]), (t) => (0.7 + 0.3 * Math.sign(Math.sin(TAU * 3 * t))) * gate(t, 0, d - 0.3, 0.12));
    },
  },
  {
    id: "static-burst", name: "Static burst", duration: 0.3, volume: 0.5, tags: ["static", "noise", "burst", "radio", "tv", "glitch", "interference", "crackle"],
    useWhen: "a TV or radio cutting in or out; a channel change",
    render: (c) => {
      const crackle = gen(c.d, () => (c.r.next() < 0.3 ? c.r.bi() : 0));
      return shape(bitcrush(svf(mix(c.d, [noise(c.d, c.r), 0.6], [crackle, 1]), 600, 0.7, "hp"), 5, 3), (t) => gate(t, 0, c.d, 0.004) * (0.6 + 0.4 * Math.sin(TAU * 31 * t)));
    },
  },
  {
    id: "computer-boot", name: "Computer boot", duration: 2.0, volume: 0.5, tags: ["boot", "startup", "computer", "power", "on", "tech", "start", "launch"],
    useWhen: "starting something up: an app, a device, a project launch",
    render: (c) => {
      const d = c.d;
      const rise = shape(osc(d, (t) => glide(120, 800, Math.min(1, t / 0.8)), "tri"), (t) => gate(t, 0, 0.85, 0.02) * 0.3);
      const chord = shape(mix(d, ...[note(3), note(10), note(15), note(19)].map((f) => [osc(d, f), 0.25] as [Sig, number])), (t) => (t < 0.8 ? 0 : ad(t - 0.8, 0.05, 0.5)));
      const chirps = beeps({ r: c.r, d: 0.7 }, 18, 2000, 4000, "sine");
      return verb(sequence(d, [{ at: 0, sig: rise }, { at: 0, sig: chord }, { at: 0.1, sig: chirps, g: 0.25 }]), 0.6, 0.2);
    },
  },
  {
    id: "laser-zap", name: "Laser zap", duration: 0.4, volume: 0.55, tags: ["laser", "zap", "shoot", "pew", "scifi", "blaster", "beam", "game"],
    useWhen: "a laser, a zap, something being shot or deleted sci-fi style",
    render: (c) => shape(fm(c.d, (t) => glide(3200, 180, t / 0.3), 0.5, (t) => 3 * Math.exp(-t / 0.1)), (t) => ad(t, 0.001, 0.12)),
  },
];

// ---------------------------------------------------------------- Cartoon and comedy (0.2 to 2 s)

const cartoon: Def[] = [
  {
    id: "boing", name: "Boing", duration: 0.8, volume: 0.6, tags: ["boing", "spring", "bounce", "cartoon", "comedy", "jump", "funny"],
    useWhen: "a bounce, a jump, a silly springy moment",
    render: (c) => shape(osc(c.d, (t) => 190 * glide(1, 1.6, t / c.d) * (1 + 0.35 * Math.exp(-t / 0.25) * Math.sin(TAU * 13 * t))), (t) => ad(t, 0.003, 0.25)),
  },
  {
    id: "boing-short", name: "Boing, short", duration: 0.4, volume: 0.6, tags: ["boing", "short", "spring", "bounce", "cartoon", "hop", "comedy"],
    useWhen: "a small hop, a quick bounce, a playful accent",
    render: (c) => shape(osc(c.d, (t) => 300 * glide(1, 1.5, t / c.d) * (1 + 0.3 * Math.exp(-t / 0.12) * Math.sin(TAU * 18 * t)), "tri"), (t) => ad(t, 0.002, 0.11)),
  },
  {
    id: "slide-whistle-up", name: "Slide whistle up", duration: 1.0, volume: 0.55, tags: ["slide", "whistle", "up", "rise", "cartoon", "comedy", "climb", "funny"],
    useWhen: "something goes up comically: prices, a jump, an eyebrow raise",
    render: (c) => {
      const f = (t: number) => glide(480, 1900, Math.pow(t / c.d, 1.2)) * (1 + 0.012 * Math.sin(TAU * 6 * t));
      return shape(mix(c.d, [osc(c.d, f), 1], [svf(noise(c.d, c.r), f, 6, "bp"), 0.25]), (t) => gate(t, 0, c.d, 0.04));
    },
  },
  {
    id: "slide-whistle-down", name: "Slide whistle down", duration: 1.0, volume: 0.55, tags: ["slide", "whistle", "down", "fall", "cartoon", "comedy", "drop", "funny"],
    useWhen: "something falls comically: a plan, a chart, a confidence level",
    render: (c) => {
      const f = (t: number) => glide(1900, 420, Math.pow(t / c.d, 0.9)) * (1 + 0.012 * Math.sin(TAU * 6 * t));
      return shape(mix(c.d, [osc(c.d, f), 1], [svf(noise(c.d, c.r), f, 6, "bp"), 0.25]), (t) => gate(t, 0, c.d, 0.04));
    },
  },
  {
    id: "cork-pop", name: "Cork pop", duration: 0.3, volume: 0.6, tags: ["cork", "pop", "bottle", "champagne", "open", "celebrate", "cartoon", "mouth"],
    useWhen: "opening something, a celebration, an idea popping out",
    render: (c) => mix(c.d, [body(c.d, 700, 210, 0.03, 0.018), 1], [shape(svf(noise(c.d, c.r), 750, 10, "bp"), (t) => ad(t, 0.0005, 0.03)), 1.5], [click(c.d, c.r, { f: 2500, tau: 0.002 }), 0.5]),
  },
  {
    id: "squeak", name: "Squeak", duration: 0.25, volume: 0.55, tags: ["squeak", "toy", "rubber", "duck", "cartoon", "cute", "small", "funny"],
    useWhen: "a cute or tiny thing, a squeeze, a mouse-like moment",
    render: (c) => shape(svf(osc(c.d, (t) => 1900 + 700 * Math.sin(Math.PI * (t / c.d)) + 60 * Math.sin(TAU * 35 * t), "square"), 3200, 4, "bp"), (_t, u) => bump(u, 0.35)),
  },
  {
    id: "squeak-double", name: "Double squeak", duration: 0.45, volume: 0.55, tags: ["squeak", "double", "toy", "rubber", "cartoon", "squeeze", "cute"],
    useWhen: "a squeeze-squeeze gag; two quick cute beats",
    render: (c) => {
      const one = (base: number) => shape(svf(osc(0.18, (t) => base + 600 * Math.sin(Math.PI * (t / 0.18)), "square"), 3000, 4, "bp"), (_t, u) => bump(u, 0.35));
      return sequence(c.d, [{ at: 0, sig: one(1700) }, { at: 0.21, sig: one(2000) }]);
    },
  },
  {
    id: "wobble", name: "Wobble", duration: 1.0, volume: 0.55, tags: ["wobble", "jelly", "wobbly", "cartoon", "dizzy", "comedy", "shake", "unstable"],
    useWhen: "something unstable, dizzy or jelly-like",
    render: (c) => shape(svf(osc(c.d, (t) => 160 * (1 + 0.3 * Math.sin(TAU * 7 * t)), "saw"), (t) => 900 + 600 * Math.sin(TAU * 7 * t), 3), (t) => ad(t, 0.02, 0.4)),
  },
  {
    id: "bike-honk", name: "Bike horn honk", duration: 0.4, volume: 0.55, tags: ["honk", "horn", "bike", "clown", "cartoon", "comedy", "goofy", "nose"],
    useWhen: "a goofy or clownish moment; a silly mistake",
    render: (c) => shape(svf(mix(c.d, [osc(c.d, (t) => glide(340, 315, t / c.d), "square"), 0.5], [osc(c.d, (t) => glide(345, 318, t / c.d), "saw"), 0.5]), 1000, 3, "bp"), (t) => gate(t, 0, 0.32, 0.01)),
  },
  {
    id: "bonk", name: "Bonk", duration: 0.3, volume: 0.6, tags: ["bonk", "head", "hit", "cartoon", "comedy", "hollow", "oops", "bump"],
    useWhen: "a head bump, a dumb mistake, a light comedic hit",
    render: (c) => mix(c.d, [body(c.d, 520, 250, 0.08, 0.05, 0.0005), 1], [partials(c.d, 520, [1.6, 2.4], [0.04, 0.03], [0.4, 0.25], (t) => glide(1, 0.5, t / 0.08)), 1], [click(c.d, c.r, { f: 1800, tau: 0.002 }), 0.4]),
  },
  {
    id: "cartoon-run", name: "Cartoon scramble", duration: 0.8, volume: 0.55, tags: ["run", "scramble", "feet", "cartoon", "escape", "fast", "comedy", "leave"],
    useWhen: "someone scrambles away, a quick exit, a frantic moment",
    render: (c) => {
      const d = c.d;
      const out = zeros(d);
      for (let k = 0; k * 0.05 < d - 0.05; k++) add(out, blip(0.045, k % 2 ? 900 : 1150, "tri", 0.001, 0.012), k * 0.05, 0.8);
      return shape(out, (_t, u) => 1 - 0.5 * u);
    },
  },
  {
    id: "falling-whistle", name: "Falling whistle", duration: 2.0, volume: 0.55, tags: ["falling", "whistle", "drop", "bomb", "cartoon", "fall", "plummet", "incoming"],
    useWhen: "something falling from a height, incoming trouble, a plummet",
    render: (c) => shape(osc(c.d, (t) => glide(2200, 420, t / c.d) * (1 + 0.008 * Math.sin(TAU * 7 * t))), (t, u) => gate(t, 0, c.d, 0.08) * glide(0.4, 1, u)),
  },
  {
    id: "twang-pluck", name: "Twang", duration: 0.6, volume: 0.6, tags: ["twang", "pluck", "string", "cartoon", "boing", "rubber", "band", "snap"],
    useWhen: "a rubber band snap, a twangy realisation, a country-comedy beat",
    render: (c) => {
      const p = pluck(c.d, 110, c.r, 0.997, 0.6);
      const bent = gen(c.d, (t) => p[Math.min(p.length - 1, Math.floor(t * SR * glide(1, 0.85, t / c.d)))]!);
      return svf(bent, 4000, 0.8);
    },
  },
];

// ---------------------------------------------------------------- Ambience and beds (10 to 30 s, seamless loops)

/** Slow LFO that completes whole cycles over the loop length L. */
const lfo = (L: number, cycles: number, phase = 0) => (t: number) => Math.sin((TAU * cycles * t) / L + phase);

function bedNoise(c: Ctx, f: (r: Ctx["r"]) => Sig): Stereo {
  return [f(c.r), f(c.r)];
}

const AMB = { "room-tone": 20, "room-tone-bright": 15, "wind-soft": 30, "wind-gusty": 25, "rain-light": 20, "rain-heavy": 20, "hum-electrical": 10, "hum-server": 15, "drone-pad-warm": 30, "drone-pad-dark": 20, "drone-pad-airy": 20, "space-ambience": 30, "city-rumble": 20 } as const;
/** Loop length (the catalog duration), for periodic material. */
const L = (id: keyof typeof AMB) => AMB[id];

function drops(c: Ctx, rate: number, lo: number, hi: number, g: number): Stereo {
  const d = c.d;
  const out: Stereo = [zeros(d), zeros(d)];
  const n = Math.round(rate * d);
  for (let k = 0; k < n; k++) {
    const at = c.r.next() * (d - 0.03);
    const f = c.r.range(lo, hi);
    const drop = shape(svf(noise(0.03, c.r), f, 5, "bp"), (t) => ad(t, 0.0005, c.r.range(0.003, 0.008)));
    stereoAdd(out, pan(drop, c.r.bi() * 0.9), at, g * c.r.range(0.3, 1));
  }
  return out;
}

const ambience: (Def & { render: (c: Ctx) => LoopParts })[] = [
  {
    id: "room-tone", name: "Room tone", duration: L("room-tone"), volume: 0.3, tags: ["room", "tone", "ambience", "quiet", "bed", "silence", "indoor", "fill"],
    useWhen: "under the voice to hide hard cuts to digital silence; very subtle",
    render: (c) => ({
      noisy: bedNoise(c, (r) => mix(c.d, [svf(noise(c.d, r, "brown"), 500, 0.6), 0.8], [svf(noise(c.d, r, "pink"), 900, 0.6), 0.25])),
      tonal: gain(osc(c.d, loopHz(60, L("room-tone"))), 0.01),
    }),
  },
  {
    id: "room-tone-bright", name: "Room tone, airy", duration: L("room-tone-bright"), volume: 0.3, tags: ["room", "tone", "air", "conditioning", "ambience", "office", "bed", "hvac"],
    useWhen: "an office or air-conditioned room feel under speech",
    render: (c) => ({ noisy: bedNoise(c, (r) => mix(c.d, [svf(noise(c.d, r, "pink"), 3200, 0.6), 0.6], [svf(noise(c.d, r), 420, 2, "bp"), 0.25])) }),
  },
  {
    id: "wind-soft", name: "Soft wind", duration: L("wind-soft"), volume: 0.3, tags: ["wind", "soft", "breeze", "outdoor", "nature", "ambience", "bed", "calm"],
    useWhen: "a calm outdoor or reflective bed; open space",
    render: (c) => {
      const len = L("wind-soft");
      const a = lfo(len, 3), b = lfo(len, 7, 1.3);
      return { noisy: bedNoise(c, (r) => shape(svf(noise(c.d, r, "pink"), (t) => 500 + 250 * a(t) + 120 * b(t), 1.8, "bp"), (t) => 0.75 + 0.18 * a(t) + 0.07 * b(t))) };
    },
  },
  {
    id: "wind-gusty", name: "Gusty wind", duration: L("wind-gusty"), volume: 0.3, tags: ["wind", "gusty", "storm", "howl", "outdoor", "ambience", "bed", "cold"],
    useWhen: "stormy, cold or lonely moods; a howling exterior",
    render: (c) => {
      const len = L("wind-gusty");
      const a = lfo(len, 5), b = lfo(len, 11, 2), e = lfo(len, 2, 0.5);
      return {
        noisy: bedNoise(c, (r) => {
          const howl = svf(noise(c.d, r, "pink"), (t) => 700 + 400 * a(t) + 200 * b(t), 7, "bp");
          const rush = svf(noise(c.d, r, "pink"), (t) => 1200 + 500 * a(t), 1, "bp");
          return shape(mix(c.d, [howl, 0.7], [rush, 0.6]), (t) => 0.6 + 0.3 * Math.max(0, a(t)) + 0.1 * e(t));
        }),
      };
    },
  },
  {
    id: "rain-light", name: "Light rain", duration: L("rain-light"), volume: 0.3, tags: ["rain", "light", "drizzle", "weather", "nature", "ambience", "bed", "cozy"],
    useWhen: "a cosy, calm or melancholic bed",
    render: (c) => {
      const bed: Stereo = bedNoise(c, (r) => gain(svf(svf(noise(c.d, r), 1800, 0.7, "hp"), 8000, 0.7), 0.25));
      return { noisy: stereoAdd(bed, drops(c, 45, 2500, 7000, 0.8)) };
    },
  },
  {
    id: "rain-heavy", name: "Heavy rain", duration: L("rain-heavy"), volume: 0.3, tags: ["rain", "heavy", "storm", "downpour", "weather", "ambience", "bed", "dramatic"],
    useWhen: "a stormy, dramatic or isolating mood",
    render: (c) => {
      const bed: Stereo = bedNoise(c, (r) => mix(c.d, [svf(noise(c.d, r, "pink"), 5000, 0.6), 0.6], [svf(noise(c.d, r, "brown"), 200, 0.6), 0.6]));
      return { noisy: stereoAdd(bed, drops(c, 220, 1500, 6000, 0.6)) };
    },
  },
  {
    id: "hum-electrical", name: "Electrical hum", duration: L("hum-electrical"), volume: 0.25, tags: ["hum", "electrical", "buzz", "mains", "light", "fluorescent", "ambience", "bed", "tension"],
    useWhen: "a lab, a garage, a fluorescent-lit room; low unease",
    render: (c) => {
      const len = L("hum-electrical");
      const h = mix(c.d, ...[1, 2, 3, 4, 5, 7].map((k, i) => [osc(c.d, loopHz(60 * k, len)), [0.5, 0.6, 0.25, 0.2, 0.1, 0.06][i]] as [Sig, number]));
      return { tonal: shape(h, (t) => 0.9 + 0.1 * lfo(len, 4)(t)), noisy: bedNoise(c, (r) => gain(svf(noise(c.d, r, "pink"), 2000, 0.7), 0.05)) };
    },
  },
  {
    id: "hum-server", name: "Server room", duration: L("hum-server"), volume: 0.25, tags: ["server", "room", "fan", "computer", "datacenter", "machine", "ambience", "bed", "tech"],
    useWhen: "tech, startups, data centres, a machine room",
    render: (c) => {
      const len = L("hum-server");
      const whine = gain(osc(c.d, loopHz(7200, len)), 0.008);
      const tones = mix(c.d, [osc(c.d, loopHz(120, len)), 0.15], [osc(c.d, loopHz(240, len)), 0.07], [whine, 1]);
      return { tonal: tones, noisy: bedNoise(c, (r) => mix(c.d, [svf(noise(c.d, r, "pink"), 320, 1.2, "bp"), 0.8], [svf(noise(c.d, r, "pink"), 1400, 0.7), 0.3])) };
    },
  },
  {
    id: "drone-pad-warm", name: "Warm drone pad", duration: L("drone-pad-warm"), volume: 0.25, tags: ["drone", "pad", "warm", "ambient", "music", "calm", "bed", "hopeful", "major"],
    useWhen: "a warm, hopeful bed under a story or a calm explainer",
    render: (c) => {
      const len = L("drone-pad-warm");
      const freqs = [note(-24), note(-20), note(-17), note(-12), note(-8)];
      const voices = freqs.flatMap((f) => [0.996, 1.004].map((dt) => osc(c.d, loopHz(f * dt, len), "saw")));
      const a = lfo(len, 2);
      const pad = svf(mix(c.d, ...voices.map((v) => [v, 0.1] as [Sig, number])), (t) => 800 + 300 * a(t), 0.8);
      return { tonal: [pad, svf(mix(c.d, ...voices.reverse().map((v) => [v, 0.1] as [Sig, number])), (t) => 800 - 300 * a(t), 0.8)] };
    },
  },
  {
    id: "drone-pad-dark", name: "Dark drone pad", duration: L("drone-pad-dark"), volume: 0.25, tags: ["drone", "pad", "dark", "ominous", "tension", "minor", "bed", "mystery", "low"],
    useWhen: "a mysterious, ominous or serious bed; investigations",
    render: (c) => {
      const len = L("drone-pad-dark");
      const a = lfo(len, 1), b = lfo(len, 3, 1);
      const tones = mix(c.d, [osc(c.d, loopHz(55, len), "saw"), 0.35], [osc(c.d, loopHz(55.5, len), "saw"), 0.35], [osc(c.d, loopHz(82.4, len), "saw"), 0.2], [osc(c.d, loopHz(65.4, len), "saw"), 0.15], [osc(c.d, loopHz(27.5, len)), 0.4]);
      const f = svf(tones, (t) => 320 + 120 * a(t), 1.2);
      return { tonal: shape(f, (t) => 0.85 + 0.15 * b(t)), noisy: bedNoise(c, (r) => gain(svf(noise(c.d, r, "brown"), 150, 0.7), 0.3)) };
    },
  },
  {
    id: "drone-pad-airy", name: "Airy drone pad", duration: L("drone-pad-airy"), volume: 0.25, tags: ["drone", "pad", "airy", "light", "dreamy", "ambient", "bed", "ethereal", "high"],
    useWhen: "a dreamy, light or inspiring bed; tech optimism",
    render: (c) => {
      const len = L("drone-pad-airy");
      const freqs = [note(0), note(7), note(14), note(16), note(19)];
      const tones = mix(c.d, ...freqs.map((f, k) => [shape(osc(c.d, loopHz(f, len)), (t) => 0.6 + 0.4 * lfo(len, k + 1, k)(t)), 0.15] as [Sig, number]));
      return { tonal: tones, noisy: bedNoise(c, (r) => gain(svf(noise(c.d, r), 6000, 0.8, "bp"), 0.08)) };
    },
  },
  {
    id: "space-ambience", name: "Space ambience", duration: L("space-ambience"), volume: 0.25, tags: ["space", "scifi", "cosmos", "ambient", "drone", "bed", "deep", "futuristic", "void"],
    useWhen: "sci-fi, space, the future, big-picture thinking",
    render: (c) => {
      const len = L("space-ambience");
      const a = lfo(len, 2), b = lfo(len, 5, 0.7);
      const sub = mix(c.d, [osc(c.d, loopHz(41.2, len)), 0.4], [osc(c.d, loopHz(61.7, len)), 0.15], [osc(c.d, loopHz(98, len), "tri"), 0.05]);
      return {
        tonal: sub,
        noisy: bedNoise(c, (r) => mix(c.d, [svf(noise(c.d, r, "pink"), (t) => 900 + 500 * a(t) + 200 * b(t), 8, "bp"), 0.25], [svf(noise(c.d, r, "brown"), 300, 0.7), 0.3])),
      };
    },
  },
  {
    id: "city-rumble", name: "Distant city", duration: L("city-rumble"), volume: 0.3, tags: ["city", "traffic", "urban", "distant", "street", "ambience", "bed", "outside", "rumble"],
    useWhen: "an urban exterior, a street, a commute",
    render: (c) => {
      const len = L("city-rumble");
      const a = lfo(len, 4), b = lfo(len, 9, 2);
      return {
        noisy: bedNoise(c, (r) => mix(c.d, [shape(svf(noise(c.d, r, "brown"), 260, 0.7), (t) => 0.8 + 0.2 * a(t)), 1], [shape(svf(noise(c.d, r, "pink"), (t) => 1100 + 300 * b(t), 1.2, "bp"), (t) => 0.5 + 0.3 * b(t)), 0.25])),
      };
    },
  },
];

// ---------------------------------------------------------------- assemble

const DEFAULT_PEAK: Record<SfxCategory, (d: Def) => number> = {
  ui: () => 0,
  transition: (d) => d.duration / 2,
  impact: () => 0,
  riser: (d) => d.duration,
  stinger: () => 0,
  glitch: () => 0,
  cartoon: () => 0,
  ambience: () => 0,
};

function build(category: SfxCategory, defs: Def[]): SfxDef[] {
  return defs.map((d) => ({
    ...d,
    category,
    loopable: category === "ambience",
    peakAt: d.peakAt ?? DEFAULT_PEAK[category](d),
    render: d.render as (c: Ctx) => Rendered,
  }));
}

export const SFX: SfxDef[] = [
  ...build("ui", ui),
  ...build("transition", transition),
  ...build("impact", impact),
  ...build("riser", riserDefs),
  ...build("stinger", stinger),
  ...build("glitch", glitchDefs),
  ...build("cartoon", cartoon),
  ...build("ambience", ambience),
];

