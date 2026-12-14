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
  start: Seconds.default(0),
  ...Placement,
  fit: z.enum(["cover", "contain"]).default("contain"),
  align: Align.default({ x: "center", y: "bottom" }),
});

const TextLayer = z.object({
  type: z.literal("text"),
  id: z.string(),
  text: z.string().min(1),
  ...Timing,
  x: Fraction.default(0.5),
  y: Fraction.default(0.15),
  anchor: z.enum(["top-left", "top", "center", "bottom"]).default("center"),
  size: z.number().positive().max(0.3).default(0.05),
  color: HexColor.default("#ffffff"),
  font: z.string().default("/System/Library/Fonts/Supplemental/Arial Bold.ttf"),
  outline: z.number().min(0).max(0.02).default(0.004),
  outlineColor: HexColor.default("#000000"),
  background: HexColor.optional(),
  padding: z.number().min(0).max(0.1).default(0.012),
  radius: z.number().min(0).max(1).default(0.25),
  maxWidth: z.number().positive().max(1).default(0.9),
  textAlign: z.enum(["left", "center", "right"]).default("center"),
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
export type KeySettings = z.infer<typeof KeySettings>;
export type AudioTrack = z.infer<typeof AudioTrack>;
