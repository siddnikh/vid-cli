# Text and titles: a guide for agents

Text in vid is a `text` layer in project.json. Pick a `preset`, write the words, set `start` and `end`, and only add fields when you need to change something. Every field you set wins over the preset. Check every text moment with `vid snapshot <project> --at <t>` and open the image before rendering.

## Presets

| Preset | Use it for | What it looks like |
|---|---|---|
| `title` | The hook in the first 2 seconds, section titles | Heavy uppercase, white, soft shadow, pops in, fades out. Its top edge sits at y 0.165 and it grows downward, so it clears a `label` above it however many lines it wraps to. Put a supporting line in `subtext`: it renders as a sentence-case subtitle under the title. |
| `subtitle` | A standalone supporting line (on its own, or under a `label`) | Medium weight, sentence case, slides up, fades out. For a line under a title use the title's `subtext` instead; two separate layers collide when the title wraps. |
| `lower-third` | Name and role of the speaker, a source credit | Name on a dark bar with an accent stripe, optional `subtext` line below. Bottom-left, slides in from the left and back out. |
| `callout` | One number or claim you want remembered ("Saves 3 hours a week") | Dark text on an accent box, pops in. |
| `label` | Small tag: "NEW", "STEP 2", "SPONSORED", a chapter name | Small uppercase pill on a dark translucent background, fades. |
| `quote` | Quoting someone, a testimonial, a key sentence | Serif italic with a large accent opening quote mark, blurs in. |
| `neon` | A mood word or sign-style line; use once per video at most | Light text with an accent glow. Needs a dark background to read as neon. |
| `meme-top`, `meme-bottom` | Classic meme captions | Impact, uppercase, white with a thick black outline, no animation. |
| `kinetic` | One to three punchy words on a beat ("SHIP IT") | Very large heavy uppercase, centred, pops in. Pair with `highlight`. |

All presets use one accent colour, `#ffd400`, on white text and dark backgrounds. If the brand has its own accent, set it on every layer that uses colour (`highlight.color`, `glow.color`, `background` for callouts) so the video keeps one accent.

Presets adapt to the format: vertical videos get positions inside the vertical safe zone, horizontal videos get larger sizes and lower positions.

## Fields you will actually use

| Field | Meaning |
|---|---|
| `text` | The words. `\n` forces a line break; otherwise lines wrap and are balanced automatically. |
| `subtext` | Second, smaller line, never uppercased. The role in a `lower-third`, the subtitle under a `title`. |
| `start`, `end` | Seconds on the timeline. |
| `x`, `y` | Position as fractions of the frame (0 to 1). |
| `anchor` | Which point of the text box sits at `x`,`y`: `top-left`, `top`, `top-right`, `left`, `center`, `right`, `bottom-left`, `bottom`, `bottom-right`. |
| `size` | Text height as a fraction of the frame height. |
| `color`, `font`, `uppercase`, `textAlign`, `maxWidth`, `lineHeight` | Look and wrapping. |
| `background`, `backgroundOpacity`, `padding`, `radius` | Box behind the text. `"background": "none"` removes a preset's box. |
| `outline`, `outlineColor` | Stroke around letters (fraction of frame height; 0.004 is a normal outline). |
| `highlight` | `{"words": ["free", "60 seconds"], "color": "#ffd400"}` colours words or phrases, ignoring case and punctuation. |
| `glow` | `{"color": "#ffd400", "radius": 0.35, "strength": 0.8}`. `{}` uses those defaults. `false` removes a preset's glow. |
| `shadow` | `{"color": "#000000", "blur": 0.15, "x": 0, "y": 0.06, "opacity": 0.6}` (blur and offsets are fractions of the text size). `false` removes a preset's shadow. With a `background`, the shadow falls under the box. |
| `animateIn`, `animateOut` | `none`, `fade`, `pop`, `slide-up`, `slide-down`, `slide-left`, `slide-right`, `typewriter`, `blur-in`, `wipe`. |
| `animDuration` | Seconds per animation, default 0.3. Typewriter defaults to about 0.04 s per character (0.4 to 2.5 s). |

Captions layers accept the same `glow` and `shadow` objects.

### Animation notes

- Slides name the direction of motion. `slide-up` in rises into place; `slide-up` out rises away. A lower-third that enters with `slide-right` should leave with `slide-left`.
- `fade` is the same as setting `fadeIn`/`fadeOut` to `animDuration`. An explicit `fadeIn` or `fadeOut` always applies, on top of any other animation.
- Keep animations at 0.2 to 0.4 s. Slower feels sluggish on social. Typewriter is the exception and should stay short text.
- If a layer is shorter than its in plus out animations, both are shortened to fit.

### Fonts

`font` takes a name or a file path. Names are matched ignoring case and spaces: `"Arial Black"`, `"Helvetica Neue Bold"`, `"Avenir Next Heavy"`, `"Futura Bold"`, `"SF Pro Display Semibold"` (uses the macOS system font). Run `vid fonts <query>` to list installed fonts (`vid fonts helvetica`), and `vid fonts --resolve "<name>"` to see what a name resolves to. An unknown name fails with the closest installed names in the hint. A `.ttf` or `.otf` path works as before.

## Readability rules

- **Safe zone, vertical:** keep text inside y 0.10 to 0.75 and x 0.06 to 0.94. The bottom quarter is covered by the app's caption and buttons, and the right edge by like and share buttons. Remember `anchor`: a `bottom` anchored layer at y 0.75 ends at 0.75; a `center` anchored one at 0.75 spills below it.
- **Safe zone, horizontal:** keep 5% from every edge.
- **Size:** at least 0.035 in vertical videos (0.04 for anything a viewer must read quickly). Hooks and titles 0.055 to 0.075.
- **Contrast:** white text needs something behind it on busy or bright footage: a `shadow` (presets have one), an `outline`, or a `background` box. Dark text only on a light or accent box. Never put text the same brightness as what is behind it. Check in a snapshot over the real footage, not over a plain colour.
- **Never cover the face.** Use `vid analyze` and place text in the free regions.
- **Fonts:** at most two font families per video (one heavy display font for titles, one clean font for everything else). The core presets (`title`, `subtitle`, `lower-third`, `callout`, `label`, `kinetic`) share two: Arial Black and Helvetica Neue. Three presets bring their own family: `quote` (Georgia), `neon` (Arial Rounded) and `meme-*` (Impact). Use at most one of those three per video, or set its `font` to one of the two you already use.
- **One accent colour** per video, and highlight at most two or three words per line. Highlighting everything highlights nothing.
- **Timing:** keep text on screen at least 1 second per 3 words, and never under 1 second. A 9-word subtitle needs 3 seconds.
- **Collisions:** the `lower-third` sits at y 0.72 (bottom-anchored) in vertical videos, which is where captions sit by default (captions y 0.72). If both are on screen together, move the captions up (`"y": 0.62`) or the lower-third (`"y": 0.6`), or show the lower-third during a stretch without captions.
- One text idea on screen at a time. Stack at most a `label` and a `title` with `subtext`; at their default positions these never overlap each other or a `lower-third`.

## Examples

Hook title with a highlighted phrase and a subtitle line, under a small label:

```json
{ "type": "text", "id": "tag", "preset": "label", "text": "New video", "start": 0, "end": 3.5 },
{ "type": "text", "id": "hook", "preset": "title", "text": "Green screen in 60 seconds", "subtext": "No editing app. Just an agent.", "highlight": { "words": ["60 seconds"] }, "start": 0, "end": 3.5 }
```

Speaker name tag, entering after the first sentence:

```json
{ "type": "text", "id": "name", "preset": "lower-third", "text": "Priya Raman", "subtext": "Head of Product, Acme", "start": 3, "end": 7.5 }
```

Callout for a key number, placed beside the subject in a free region:

```json
{ "type": "text", "id": "stat", "preset": "callout", "text": "3 hours saved a week", "x": 0.5, "y": 0.4, "start": 12.2, "end": 15 }
```

Kinetic punch word on the beat, with a custom size and a faster pop:

```json
{ "type": "text", "id": "punch", "preset": "kinetic", "text": "Ship it", "highlight": { "words": ["it"] }, "size": 0.09, "animDuration": 0.2, "start": 21.4, "end": 22.6 }
```

Custom text without a preset: brand font, glow, typewriter in, fade out:

```json
{ "type": "text", "id": "tagline", "text": "Made with one JSON file", "font": "Avenir Next Heavy", "size": 0.045, "y": 0.3, "outline": 0, "glow": { "color": "#ffd400", "radius": 0.25, "strength": 0.6 }, "shadow": {}, "animateIn": "typewriter", "animateOut": "fade", "start": 30, "end": 33.5 }
```

## Checklist

- [ ] Every text layer is inside the safe zone and does not cover the face (snapshot at each one).
- [ ] At most two fonts and one accent colour.
- [ ] Each layer is on screen at least 1 s per 3 words.
- [ ] Lower-thirds and captions do not overlap.
- [ ] Snapshot during an animation (`start` + 0.1 s) and after it, to see both the motion and the resting state.
