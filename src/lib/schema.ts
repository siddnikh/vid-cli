import { z } from "zod";

export const FORMATS = {
  vertical: { width: 1080, height: 1920 },
  horizontal: { width: 1920, height: 1080 },
} as const;

export const PREVIEW_SCALE = 0.5;

const Seconds = z.number().nonnegative();
const Fraction = z.number().min(-1).max(2);
const HexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "use #rrggbb");

const Box = z.object({
  x: Fraction.default(0),
  y: Fraction.default(0),
  w: z.number().positive().max(3).default(1),
  h: z.number().positive().max(3).default(1),
});

const Align = z.object({
  x: z.enum(["left", "center", "right"]).default("center"),
  y: z.enum(["top", "center", "bottom"]).default("center"),
});

const Timing = {
  start: Seconds.default(0),
  end: Seconds.optional(),
  fadeIn: Seconds.default(0),
  fadeOut: Seconds.default(0),
};

const Placement = {
  box: Box.default({ x: 0, y: 0, w: 1, h: 1 }),
  fit: z.enum(["cover", "contain"]).default("cover"),
  align: Align.default({ x: "center", y: "center" }),
  opacity: z.number().min(0).max(1).default(1),
};

export const KeySettings = z.object({
  color: z.union([z.literal("auto"), HexColor]).default("auto"),
  similarity: z.number().min(0.01).max(1).default(0.12),
  blend: z.number().min(0).max(1).default(0.06),
  despill: z.number().min(0).max(1).default(0.6),
  choke: z.number().int().min(0).max(4).default(0),
  clipBlack: z.number().min(0).max(0.5).default(0.05),
  clipWhite: z.number().min(0.5).max(1).default(0.9),
  crop: z
    .object({
      left: z.number().min(0).max(0.45).default(0),
      right: z.number().min(0).max(0.45).default(0),
      top: z.number().min(0).max(0.45).default(0),
      bottom: z.number().min(0).max(0.45).default(0),
    })
    .default({ left: 0, right: 0, top: 0, bottom: 0 }),
});

const Db = z.number().min(-24).max(24);

export const AudioEffect = z
  .discriminatedUnion("type", [
    z.object({
      type: z.literal("echo"),
      delay: z.number().min(0.02).max(2).default(0.25).describe("seconds between repeats"),
      decay: z.number().min(0.05).max(0.9).default(0.4).describe("level of each repeat relative to the one before"),
    }),
    z.object({
      type: z.literal("reverb"),
      room: z.enum(["small", "hall"]).default("small").describe("small: about 0.45 s decay; hall: about 1.8 s"),
      mix: z.number().min(0).max(1).default(0.2).describe("share of reverberated sound; 0.1 to 0.3 sounds natural"),
    }),
    z.object({
      type: z.literal("pitch"),
      semitones: z.number().min(-12).max(12).describe("shift pitch, keeping the length (not allowed on a subject: it moves the voice by up to 40 ms)"),
    }),
    z.object({
      type: z.literal("speed"),
      factor: z.number().min(0.25).max(4).describe("play faster (>1) or slower, pitch follows like tape; audio tracks only"),
    }),
    z.object({
      type: z.literal("eq"),
      low: Db.default(0).describe("dB shelf below 200 Hz"),
      mid: Db.default(0).describe("dB bell around 1 kHz"),
      high: Db.default(0).describe("dB shelf above 4 kHz"),
    }),
    z.object({ type: z.literal("lowpass"), hz: z.number().min(50).max(20000).describe("cut above this frequency (muffled: 800; telephone: 3400)") }),
    z.object({ type: z.literal("highpass"), hz: z.number().min(20).max(10000).describe("cut below this frequency (telephone: 300; thin radio: 500)") }),
    z.object({
      type: z.literal("bitcrush"),
      bits: z.number().int().min(2).max(16).default(6),
      downsample: z.number().int().min(1).max(50).default(4).describe("keep every nth sample for a lo-fi, aliased sound"),
      mix: z.number().min(0).max(1).default(1),
    }),
  ])
  .describe("audio effect, applied in order");

const Effects = z.array(AudioEffect).max(12).optional().describe('audio effects in order, e.g. [{"type":"reverb","room":"small","mix":0.2}]');

const Clip = z.object({ in: Seconds, out: Seconds }).refine((c) => c.out > c.in, "clip out must be after in");

const ColorLayer = z.object({
  type: z.literal("color"),
  id: z.string(),
  color: HexColor,
  ...Timing,
});

const ImageLayer = z.object({
  type: z.literal("image"),
  id: z.string(),
  src: z.string(),
  ...Timing,
  ...Placement,
});

const VideoLayer = z.object({
  type: z.literal("video"),
  id: z.string(),
  src: z.string(),
  in: Seconds.default(0),
  loop: z.boolean().default(true),
  volume: z.number().min(0).max(4).default(0),
  ...Timing,
  ...Placement,
});

const SubjectLayer = z.object({
  type: z.literal("subject"),
  id: z.string(),
  src: z.string(),
  clips: z.array(Clip).min(1).optional(),
  audioSrc: z.string().optional(),
  key: KeySettings.default(KeySettings.parse({})),
  volume: z.number().min(0).max(4).default(1),
  effects: Effects.refine(
    (list) => !list?.some((e) => e.type === "speed" || e.type === "pitch"),
    "speed and pitch effects would move the voice out of sync with the picture: use them on audio tracks; for a pitched voice set the subject volume to 0 and add its audio as a track",
  ),
  start: Seconds.default(0),
  ...Placement,
  fit: z.enum(["cover", "contain"]).default("contain"),
  align: Align.default({ x: "center", y: "bottom" }),
  follow: z
    .object({ smooth: z.number().min(0).max(1).default(0.6) })
    .optional()
    .describe("with fit \"cover\": a virtual camera pans to keep the person in the box (e.g. landscape recording in a vertical video)"),
});

export const TEXT_PRESETS = ["title", "subtitle", "lower-third", "callout", "label", "quote", "neon", "meme-top", "meme-bottom", "kinetic"] as const;
export const TEXT_ANIMATIONS = ["none", "fade", "pop", "slide-up", "slide-down", "slide-left", "slide-right", "typewriter", "blur-in", "wipe"] as const;
export const TEXT_ANCHORS = ["top-left", "top", "top-right", "left", "center", "right", "bottom-left", "bottom", "bottom-right"] as const;

const Glow = z
  .object({
    color: HexColor.default("#ffd400"),
    radius: z.number().min(0.02).max(2).default(0.35).describe("how far the glow reaches, as a fraction of the text size"),
    strength: z.number().min(0).max(1).default(0.8),
  })
  .describe("soft or neon glow around the letters; {} uses the defaults; false turns off a preset's glow");

const Shadow = z
  .object({
    color: HexColor.default("#000000"),
    blur: z.number().min(0).max(2).default(0.15).describe("fraction of the text size"),
    x: z.number().min(-1).max(1).default(0).describe("offset as a fraction of the text size"),
    y: z.number().min(-1).max(1).default(0.06).describe("offset as a fraction of the text size"),
    opacity: z.number().min(0).max(1).default(0.6),
  })
  .describe("drop shadow under the text (or under the background box); {} uses the defaults; false turns off a preset's shadow");

const TextEffects = {
  glow: z.union([Glow, z.literal(false)]).optional(),
  shadow: z.union([Shadow, z.literal(false)]).optional(),
};

const TextLayer = z.object({
  type: z.literal("text"),
  id: z.string(),
  text: z.string().min(1),
  preset: z.enum(TEXT_PRESETS).optional().describe("fills font, size, position, colours, effects and animation; any field you set wins. See docs/agents/text.md"),
  subtext: z.string().optional().describe("second, smaller line (lower-third name tag: name in text, role in subtext)"),
  ...Timing,
  x: Fraction.optional().describe("default 0.5"),
  y: Fraction.optional().describe("default 0.15"),
  anchor: z.enum(TEXT_ANCHORS).optional().describe("which point of the text box sits at x,y; default center"),
  size: z.number().positive().max(0.3).optional().describe("text height as a fraction of the frame height; default 0.05"),
  color: HexColor.optional().describe("default #ffffff"),
  font: z.string().optional().describe('font name ("Arial Black", "Helvetica Neue Bold", "SF Pro Display Semibold") or .ttf/.otf path; "vid fonts <query>" lists names. Default Arial Bold'),
  outline: z.number().min(0).max(0.02).optional().describe("outline width as a fraction of the frame height; default 0.004; 0 for none"),
  outlineColor: HexColor.optional().describe("default #000000"),
  background: z.union([HexColor, z.literal("none")]).optional().describe('box behind the text; "none" removes a preset\'s box'),
  backgroundOpacity: z.number().min(0).max(1).optional().describe("default 1"),
  padding: z.number().min(0).max(0.1).optional().describe("box padding as a fraction of the frame height; default 0.012"),
  radius: z.number().min(0).max(1).optional().describe("box corner radius as a fraction of the text size; default 0.25"),
  maxWidth: z.number().positive().max(1).optional().describe("wrap width as a fraction of the frame width; default 0.9"),
  textAlign: z.enum(["left", "center", "right"]).optional().describe("default center"),
  lineHeight: z.number().min(0.8).max(2).optional().describe("line spacing as a multiple of the size; default 1.2"),
  uppercase: z.boolean().optional().describe("default false"),
  highlight: z
    .object({ words: z.array(z.string().min(1)).min(1), color: HexColor.default("#ffd400") })
    .optional()
    .describe('colour specific words or phrases, matched ignoring case and punctuation: {"words": ["free"], "color": "#ffd400"}'),
  ...TextEffects,
  animateIn: z.enum(TEXT_ANIMATIONS).optional().describe("default none"),
  animateOut: z.enum(TEXT_ANIMATIONS).optional().describe("default none"),
  animDuration: z.number().min(0.05).max(3).optional().describe("seconds per in/out animation; default 0.3 (typewriter: about 0.04 s per character)"),
});

const CaptionsLayer = z.object({
  type: z.literal("captions"),
  id: z.string(),
  source: z.string().optional(),
  style: z.enum(["pop", "karaoke", "clean", "boxed"]).default("pop"),
  maxWords: z.number().int().min(1).max(12).default(3),
  maxGap: z.number().min(0).max(5).default(0.6),
  start: Seconds.default(0),
  end: Seconds.optional(),
  x: Fraction.default(0.5),
  y: Fraction.default(0.72),
  size: z.number().positive().max(0.3).default(0.06),
  maxWidth: z.number().positive().max(1).default(0.86),
  color: HexColor.default("#ffffff"),
  highlight: HexColor.default("#ffd400"),
  outline: z.number().min(0).max(0.03).default(0.006),
  outlineColor: HexColor.default("#000000"),
  background: HexColor.optional(),
  uppercase: z.boolean().default(true),
  font: z.string().default("/System/Library/Fonts/Supplemental/Arial Black.ttf"),
  replace: z.record(z.string(), z.string()).default({}),
  ...TextEffects,
});

export const Layer = z.discriminatedUnion("type", [ColorLayer, ImageLayer, VideoLayer, SubjectLayer, TextLayer, CaptionsLayer]);

export const AudioTrack = z.object({
  id: z.string(),
  src: z.string(),
  start: Seconds.default(0),
  in: Seconds.default(0),
  end: Seconds.optional(),
  volume: z.number().min(0).max(4).default(1),
  fadeIn: Seconds.default(0),
  fadeOut: Seconds.default(0),
  loop: z.boolean().default(false),
  duck: z.boolean().default(false),
  effects: Effects,
});

export const Project = z
  .object({
    $schema: z.string().optional(),
    name: z.string(),
    format: z.enum(["vertical", "horizontal"]),
    fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(60)]).default(30),
    duration: Seconds.optional(),
    layers: z.array(Layer).min(1),
    audio: z.array(AudioTrack).default([]),
  })
  .superRefine((p, ctx) => {
    const ids = [...p.layers.map((l) => l.id), ...p.audio.map((a) => a.id)];
    const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
    if (dupes.length) ctx.addIssue({ code: "custom", message: `duplicate ids: ${[...new Set(dupes)].join(", ")}` });
    if (!p.duration && !p.layers.some((l) => l.type === "subject"))
      ctx.addIssue({ code: "custom", message: "set duration when there is no subject layer" });
  });

export type Project = z.infer<typeof Project>;
export type Layer = z.infer<typeof Layer>;
export type SubjectLayer = z.infer<typeof SubjectLayer>;
export type CaptionsLayer = z.infer<typeof CaptionsLayer>;
export type TextLayer = z.infer<typeof TextLayer>;
export type GlowEffect = z.infer<typeof Glow>;
export type ShadowEffect = z.infer<typeof Shadow>;
export type KeySettings = z.infer<typeof KeySettings>;
export type AudioTrack = z.infer<typeof AudioTrack>;
export type AudioEffect = z.infer<typeof AudioEffect>;
