# vid: operating manual for agents

vid turns a green screen recording into a finished vertical (1080x1920) or horizontal (1920x1080) video. You never touch pixels or write ffmpeg. You edit one JSON file per video and run `vid` commands. Every command prints exactly one JSON object:

- success: `{"ok": true, ...}`, often with a `next` field telling you the sensible next step
- failure: `{"ok": false, "error": "...", "hint": "..."}`. Read the hint before trying anything else.

Run `vid <command>` (installed) or `bun src/cli.ts <command>` (from a clone). MCP clients get the same commands as `vid_<command>` tools.

## Where things live

| Path | What |
|---|---|
| `$VID_HOME` (default `~/Movies/vid`) | All user data. `vid list` prints the real path. |
| `$VID_HOME/projects/<name>/project.json` | The edit. The only file you change by hand. |
| `$VID_HOME/projects/<name>/media/` | Imported recordings (`take1.mov`), cleaned audio, transcripts. Never delete or overwrite. |
| `$VID_HOME/projects/<name>/assets/` | Pictures, clips, music and sounds for this video. The `stock/`, `giphy/` and `youtube/` subfolders hold downloads and their credits. |
| `$VID_HOME/projects/<name>/renders/` | Previews, finals, snapshots, key tests. Safe to regenerate. |
| `$VID_HOME/library/` | Shared assets, referenced as `"@lib/<folder>/<file>"`. `vid assets` lists them. |
| `~/.config/vid/.env` | API keys. `~/.config/vid/config.json` holds defaults and custom transcription commands. |

## 1. Before you edit: ask

A good edit starts from what the person wants, not from what the tools can do. Unless the request already answers these, ask in one short message:

1. Format: vertical (Shorts, Reels, TikTok), horizontal (YouTube), or both? Both means two projects importing the same recording.
2. The message and the audience: what should a viewer remember?
3. What should appear, and when: backgrounds, pictures, logos, b-roll, text callouts, music, sound effects. If they have a script or notes, map each beat to a moment in the recording.
4. Brand: colours, font file, logo. If none, use one restrained palette (white, black, one accent) and ask before inventing a look.
5. Services: anything that sends data to a cloud service or costs money (cloud transcription, ElevenLabs, stock, GIPHY) needs their OK and their key. Local is the default for everything.

## 2. The edit loop

| Step | Command | What to do with the result |
|---|---|---|
| Create | `vid new <name> --format vertical --subject <file>` | Imports the recording (iPhone HDR converted, rotation baked in, constant frame rate), detects the screen colour, writes a starter project. |
| Check the key | `vid keytest <name> --at <t>` | Open the PNG. Tune with flags until the mask is clean, then copy the values into the subject layer's `key`. Check 2 or 3 moments if the person moves. |
| Understand the frame | `vid analyze <name>` | Use `canvas.union` (where the person is), `canvas.headTop` and `freeRegions` (paste-ready `box` values). Fix any `key.warnings`. |
| Clean the voice | `vid clean-audio <name>` (plus repair flags, see section 4 Audio) | Optional but usually worth it. Sets `audioSrc` on the subject; timing is unchanged. Read `echo`, `noise` and `warnings` in the report. |
| Transcribe | `vid transcribe <name>` | Local whisper.cpp by default. Word timestamps are saved next to the recording. |
| Cut | `vid cuts <name>`, then `--apply` | Removes silent pauses. Read `possibleRetakes` and `untranscribedSound`; delete flubbed earlier takes by editing `clips`. |
| Build | edit `project.json`, then `vid validate <name>` | Validate after every edit. |
| Look | `vid snapshot <name> --at a,b,c` | Open every PNG, at each moment where something appears or changes. |
| Music | `vid music add <name> <song file\|url>` (plus `--from`, `--drop-at`, `--replace`) | Imports the song, sets its volume about 21 dB under the voice, ducks, fades, loops only if short, then returns the `vid audio` check. Don't hand-write music tracks. Guide: `docs/agents/music.md`. |
| Sound effects | `vid sfx find "<moment>"`, then `vid sfx add <name> <id> --word "<word>"` | 122 original sounds made on this Mac: UI, whooshes, impacts, risers, stingers, glitch, cartoon, ambience beds, 0.05 to 30 s. `--at` is when the sound lands: whooshes peak on it, risers end on it. Guide: `docs/agents/sfx.md`. |
| Hear | `vid audio <name>` | Checks the mix in about a second: voice loudness, how far music sits under the voice, how deep it ducks. Fix every warning. Don't measure audio by hand. |
| Preview | `vid preview <name>` (or `--from/--to`) | Fast, half resolution. |
| Final | `vid render <name>` | Report the output path, duration and render time. |

Order matters: clean audio before transcribing (better accuracy), transcribe before cutting (cuts use word timings), cut before placing timed elements (cuts change the timeline).

## 3. project.json

`vid schema` prints the full JSON Schema. Layers draw bottom to top. Times are seconds on the output timeline. Positions and sizes are fractions of the canvas (0 to 1), so preview and final match exactly.

```json
{
  "name": "launch",
  "format": "vertical",
  "fps": 30,
  "layers": [
    { "type": "image", "id": "bg", "src": "assets/stock/pexels-123.jpg", "fit": "cover" },
    {
      "type": "subject", "id": "me", "src": "media/take1.mov", "audioSrc": "media/take1.clean.wav",
      "clips": [{ "in": 1.2, "out": 14.8 }, { "in": 17.0, "out": 31.5 }],
      "key": { "color": "#2fa84f", "similarity": 0.12, "blend": 0.06, "despill": 0.6 },
      "box": { "x": 0, "y": 0.2, "w": 1, "h": 0.8 }, "fit": "contain", "align": { "x": "center", "y": "bottom" }
    },
    { "type": "video", "id": "sticker", "src": "assets/giphy/giphy-abc.mov", "start": 6, "end": 8.5, "loop": true,
      "box": { "x": 0.62, "y": 0.18, "w": 0.32, "h": 0.18 }, "fit": "contain" },
    { "type": "text", "id": "hook", "text": "no editing app, just an agent", "start": 0, "end": 2.5, "y": 0.12, "size": 0.05, "background": "#000000" },
    { "type": "captions", "id": "captions", "style": "pop", "y": 0.72 }
  ],
  "audio": [
    { "id": "music", "src": "@lib/music/calm.mp3", "volume": 0.25, "duck": true, "fadeIn": 1, "fadeOut": 2, "loop": true },
    { "id": "whoosh", "src": "@lib/sfx/whoosh.wav", "start": 5.9, "volume": 0.7 }
  ]
}
```

| Layer | Use | Key fields |
|---|---|---|
| `color` | solid fill | `color` |
| `image` | background, picture, logo, screenshot (PNG transparency kept) | `src`, `box`, `fit`, `align`, `opacity` |
| `video` | b-roll, moving background, GIPHY sticker (transparency kept) | `src`, `in`, `loop`, `volume` (0 = muted) |
| `subject` | the keyed recording | `src`, `clips`, `key`, `audioSrc`, `volume`, `follow` |
| `text` | hook, title, lower third, label, callout | `preset`, `text` (`\n` breaks), `subtext`, `x`, `y`, `anchor`, `size`, `maxWidth`, `color`, `background`, `glow`, `shadow`, `highlight`, `animateIn`, `animateOut`, `font` |
| `captions` | the subject's words | `style` (`pop`, `karaoke`, `clean`, `boxed`), `maxWords`, `maxGap`, `x`, `y`, `size`, `highlight`, `uppercase`, `glow`, `shadow`, `replace`, `source` |

All layers except `subject` take `start`, `end`, `fadeIn` and `fadeOut`. `fit: "cover"` fills the box and crops; `"contain"` fits without cropping; `align` places it inside the box. A subject's length is the sum of its `clips`; without a subject, set the top-level `duration`.

Audio: the subject's voice is included automatically. `duck: true` lowers a track while the person speaks: use it on music, never on sound effects.

Audio effects: audio tracks and subject layers take an `effects` list, applied in order: `echo` (`delay`, `decay`), `reverb` (`room`: `small` or `hall`, `mix`), `pitch` (`semitones`), `speed` (`factor`, pitch follows like tape), `eq` (`low`, `mid`, `high` in dB), `lowpass` / `highpass` (`hz`), `bitcrush` (`bits`, `downsample`, `mix`). A subject only takes effects that keep its timing, so `speed` and `pitch` are rejected there. For a phone-call voice: `"effects": [{"type": "highpass", "hz": 300}, {"type": "lowpass", "hz": 3400}]`. For a whoosh in a big room: `{"id": "whoosh", "src": "@lib/sfx/whoosh.wav", "start": 5.9, "volume": 0.7, "effects": [{"type": "reverb", "room": "hall", "mix": 0.3}]}`.

Text: start from a `preset` (`title`, `subtitle`, `lower-third`, `callout`, `label`, `quote`, `neon`, `meme-top`, `meme-bottom`, `kinetic`) and override only what you need. `font` takes a file path or an installed font name (`vid fonts <query>` lists them). `animateIn`/`animateOut`: `fade`, `pop`, `slide-up|down|left|right`, `typewriter`, `blur-in`, `wipe`. Full guide: `docs/agents/text.md`.

Follow camera: a landscape recording in a vertical video, or the person in a side box of a horizontal one, gets `"fit": "cover", "follow": {"smooth": 0.6}` on the subject: a virtual camera pans to keep their head in the box, with a dead zone and eased moves.

Ordinary footage (podcasts, interviews, screen recordings) in the wrong aspect: `vid reframe <project> <file> --to vertical --mode track|center|blur|split` writes a reframed clip that tracks faces. Guide: `docs/agents/reframe.md`.

Music: `vid music add` sets the level for you; `vid music drop <name> --at <t>` lands the song's drop on a moment. Only songs the person owns or has a licence for.

Sound effects: `vid sfx find "<what happens on screen>"` ranks the library; `vid sfx add` appends the track, never ducked, and validates. Files live in `@lib/sfx/<category>/<id>.wav`; `vid sfx install` writes them all (about 73 MB). They are original, so no credit is needed.

Memes: put recognisable existing memes, reaction clips and meme sounds on the beat they reference: `vid meme find "<the joke>"`, then `vid meme add`. The `meme-editor` skill and `docs/agents/memes.md` hold the method and the rules.

Captions: `replace` fixes misheard words (`{"bid": "vid"}`) and removes fillers (`{"um": ""}`). Use separate captions layers with `start`/`end` to change style for one stretch.

## 4. Editing craft

These defaults produce professional results. Break them only for a reason the person gave you.

**Structure**
- The first 2 seconds decide whether anyone keeps watching. Open on the strongest line, with a visual change in the first second (background reveal, text hook, tighter framing).
- Something on screen should change every 3 to 6 seconds: a picture, b-roll, a text callout, a background swap. Long static stretches lose viewers.
- Cut every pause and every flubbed take. Breathing room comes from `--pad`, not from leaving silences.
- End cleanly: a final line, then 0.5 to 1 s of music tail with a fade.

**Placement**
- Never cover the face. The head is the top 30% of `canvas.union`. Put pictures and text in `freeRegions`.
- Vertical safe zone: keep text and important visuals between y 0.10 and 0.75, and x 0.06 to 0.94. App buttons and descriptions cover the bottom quarter; like and share buttons cover the right edge.
- Captions in vertical videos: `y` 0.65 to 0.75, below the face and above the app UI. In horizontal videos: `y` about 0.85.
- To make room for pictures in a vertical video, use a free region above the head, or shrink the subject box (`box.h` 0.75 to 0.8, aligned bottom).

**Text and captions**
- At most two fonts and one accent colour per video. Text `size` at least 0.035 in vertical videos so it reads on a phone.
- Light text needs an outline or a `background` box over busy backgrounds. Check contrast in snapshots.
- `pop` suits energetic shorts; `clean` suits explainers and horizontal videos; `boxed` suits busy backgrounds; `karaoke` suits a slower pace.
- Keep `maxWords` at 2 to 4 for shorts and 5 to 8 for horizontal.

**Motion and timing**
- Fades of 0.2 to 0.3 s for pictures and text. Longer fades feel slow.
- Time elements to the words. Find when a word is spoken in the transcript (`media/<take>.transcript.json`, source seconds) and convert to timeline time with the clips: the lengths of all earlier clips, plus the offset inside the clip, plus the subject's `start`.

**Audio**
- Voice first. Music `volume` 0.15 to 0.3 with `duck: true`; sound effects 0.5 to 0.8 and short.
- At most one sound effect per transition: whooshes on background swaps, pops on stickers. More feels cheap.
- Run `clean-audio` on room recordings; its -14 LUFS target matches Shorts, Reels and TikTok.
- Repair flags for `clean-audio`, all optional. Pick them from what you hear and from the report's `echo`, `noise` and `warnings`:

| Problem | Flag | What it does, measured on synthetic speech |
|---|---|---|
| Echoey or boomy room (`echo.before.lateTailDb` above about -30) | `--echo medium` (`light`, `strong`) | In a synthetic room with a 0.6 s reverb time, the level 120-300 ms after words was -26.2 dB in the recording and -21.5 dB after the default chain (compression lifts the tail). With DeepFilterNet (the default when `uv` is installed) it fell to -40.1 / -58.3 / -65.9 dB for light / medium / strong. Without uv (`--engine builtin`: a spectral dereverb plus an expander) it fell to -29.8 / -37.2 / -52.7 dB. These are measured in pauses after words; reverb that overlaps the words is reduced less and was not measured separately. Soft syllables kept their level at every setting, but check word endings after `strong`. |
| Steady or changing background noise that the default leaves | `--denoise neural` | DeepFilterNet3: noise floor -95 dB vs -60 dB with the default `fft` on pink noise plus hum. Without uv it uses RNNoise (ffmpeg `arnndn`), which reached only -54 dB here and distorted the speech more than `fft`; prefer `fft` when uv is missing. |
| Clicks, pops, mouth noise | `--declick` | Clicks went from 5.5 dB above the surrounding sound to -0.9 dB. Adds about 0.15 s per second of audio. |
| Distorted, flat-topped peaks (report warns that samples look clipped) | `--declip` (`--declip force` to run it anyway) | Runs only when clipping is detected. Brought heavily clipped speech 4.2 dB closer to the unclipped original (SI-SDR). Slow on badly clipped audio: about 3x realtime. |
| Thin, muddy or dull voice | `--voice warm`, `clear` or `broadcast` | EQ presets. `clear` cuts 300 Hz mud and lifts 3.5 kHz presence (+2.9 dB at 2.5-5 kHz); `warm` adds low body and softens the top; `broadcast` adds both lows and presence with firmer compression. |

- DeepFilterNet runs locally through uv (`deepfilternet` 0.5.6, Python 3.11, PyTorch 2.2.2 on CPU). It uploads nothing, but its first run downloads about 1.4 GB into uv's cache and takes about 40 s; tell the person before the first `--echo` or `--denoise neural`, or pass `--engine builtin`. Later runs start in about 10 s and then process about 38x realtime.
- Timing is unchanged with every flag: the output lines up with the recording to within 0.25 ms (cross-correlation), the same as the default chain. Compression makes reverb more audible, so if the default run raises `echo.after.lateTailDb` above `echo.before`, add `--echo`.

**Background and keying**
- Backgrounds should be calmer and darker than the person. A dimmed or softly blurred photo works better than a sharp, busy one.
- Avoid bright green backgrounds: leftover spill shows against them.

## 5. Keying guide

| What you see in keytest | Change |
|---|---|
| Grey or white patches in the background of the mask | raise `similarity` by 0.02 to 0.03 |
| Holes or grey inside the person | lower `similarity` |
| Person is light grey instead of pure white (often dark clothing) | lower `clipWhite` (0.85, then 0.8) |
| Faint haze in the background of the mask | raise `clipBlack` (0.1 to 0.15) |
| Green or bright outline over magenta | raise `despill`, or set `choke` to 1 |
| Hair edges look chopped | raise `blend` (0.08 to 0.12) |
| Unkeyed strips at the frame edges, or `analyze` warns about edges | set `key.crop` fractions |

Keying is cached per recording and setting, so only `key` changes trigger a re-key.

## 6. Services, cost and privacy

| Command | Default | Cloud options (need a key, may cost money, send data) |
|---|---|---|
| `transcribe` | `local` (whisper.cpp; run `vid setup whisper` once) | `groq`, `openai`, `deepgram`, `assemblyai`, `elevenlabs`, or a custom command |
| `clean-audio` | `local` (ffmpeg; `--echo` and `--denoise neural` use DeepFilterNet through uv, local, about 1.4 GB on first run) | `elevenlabs` |
| `stock` | none | `pexels`, `pixabay` (free keys) |
| `giphy` | none | GIPHY (free key) |
| `youtube` | yt-dlp, no key | |
| `sfx` | local, generated on this Mac, no key | |
| `music` | local files; direct links and YouTube download the song | |

- Use local providers unless the person chose a cloud one. Ask before the first paid call in a session.
- Never print, log or echo API keys. Ask the person to put them in `~/.config/vid/.env`.
- `vid setup` reports what is installed and which keys are present (true or false only).

## 7. Rights and attribution

- Stock: credits are written to `assets/stock/CREDITS.json`. Mention the credits file to the person.
- GIPHY: credits are in `assets/giphy/CREDITS.json`. Tell the person GIPHY asks for "Powered by GIPHY" attribution where the platform requires it.
- YouTube: `assets/youtube/SOURCES.json` records every clip. The person must have the rights to reuse a clip (their own video, a reuse licence such as Creative Commons, or a use they have confirmed is allowed). Downloading may be against YouTube's terms. Never pull clips without telling the person what and from where.
- Music: only use tracks the person supplied, from their library, or under a licence you can name.

## 8. Saving tokens and time

- Don't read whole transcripts of long recordings. Pull what you need: `jq -r '.words[] | "\(.start) \(.text)"' media/take1.transcript.json`, or `jq -r .text` for the plain text.
- Use the `freeRegions` and `canvas.union` numbers for placement; open images only to verify.
- Snapshot at preview size (the default); use `--final` only to check fine edges.
- Render sections with `--from/--to` while tuning one moment.
- Read this manual once; `vid schema` and `vid help <command>` answer the rest. Don't read vid's source code to learn a field.
- Don't re-run `analyze`, `transcribe` or `keytest` unless the recording or key changed; results are cached.
- `vid validate` is cheap and renders are not. Validate first.

## 9. Before you say it's done

- [ ] keytest checked at 2 or more moments; mask clean
- [ ] every pause and flubbed take cut (`cuts` run, `possibleRetakes` reviewed)
- [ ] captions match the words (spot-check 3 moments; fix with `replace`)
- [ ] snapshot at every moment something appears; face never covered; text inside the safe zone; no green fringe
- [ ] the first 2 seconds carry the hook and a visual change
- [ ] `vid audio` reports no warnings (music under the voice, ducking audible); music fades out at the end
- [ ] final render done; report the path, duration, render time, services used, credits files, and anything you were unsure about (for example "the key on your hair at 0:12 is slightly soft")

Never describe something you didn't check as done. If you skipped a step, say so.

## 10. Troubleshooting

| Symptom | Fix |
|---|---|
| `{"ok": false}` with a `hint` | Do what the hint says. |
| ffmpeg says a filter or encoder is missing | `vid doctor` lists what this ffmpeg lacks. |
| `no transcript for media/...` | `vid transcribe <name>` |
| `whisper-cli` or a model is missing | `vid setup whisper` |
| A provider says its key is missing | Ask the person for the key; it goes in `~/.config/vid/.env`. |
| Snapshot shows only the background, no person | Key colour wrong or similarity far too high: run `vid keytest` and check `key.color`. |
| Colours look washed out | The recording was HDR: re-import with `vid ingest --force`, or record with HDR Video off. |
| yt-dlp errors | Update it: `uv tool upgrade yt-dlp` or `brew upgrade yt-dlp`. |
| Voice sounds echoey, boomy, noisy or clicky | `vid clean-audio <name> --echo medium` for room echo, `--denoise neural` for noise the default leaves, `--declick` for clicks, `--voice clear` for boominess. Compare `echo` and `noise` before and after in the report, then listen with `vid preview`. |
| DeepFilterNet fails or uv is missing | `--engine builtin` works without Python; with `--engine auto` vid falls back by itself and says so in `warnings`. |

Captions follow `clips` automatically; if they drift after cuts, re-run `vid transcribe <name> --force`.

## 11. Hard rules

- Never delete or overwrite files in `media/` (use `vid ingest --force` only when asked).
- Never upload or publish the person's recordings or renders anywhere.
- Never fake a result: no invented numbers, no claims of checks you didn't run.
- Keep the person in control: propose bold creative changes before making them; make small fixes and mention them.
