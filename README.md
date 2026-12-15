# vid

**Open source video editor for AI agents.** An alternative to CapCut and Descript that Claude Code, Codex or any MCP client drives through one JSON file: green screen recording in, finished vertical (1080x1920) or horizontal (1920x1080) video out.

[![CI](https://github.com/siddnikh/vid-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/siddnikh/vid-cli/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@siddnikh/vid.svg)](https://www.npmjs.com/package/@siddnikh/vid)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![macOS](https://img.shields.io/badge/platform-macOS-lightgrey.svg)

You record yourself in front of a green screen, hand the file to your coding agent and describe the video you want. The agent keys out the screen, cuts the pauses, cleans your voice, and places backgrounds, pictures, memes, text, captions, music and sound effects around you. It looks at frames of its own edit, checks the audio mix, and renders. There is no timeline and no editing app: every edit is a change to `project.json`, and every command answers with one JSON object that tells the agent what to do next.

```console
$ vid audio launch-h
{"ok":true,"voice":{"integratedLufs":-13.7,"truePeakDb":-1.9,"speakingSeconds":46.5},"music":{"belowVoiceDb":24.8,"duckDepthDb":13.3},"warnings":[]}
```

**Same edit, with and without vid** (Claude Code, headless, same clip and instructions): about 2.8x faster (3.3 minutes instead of 9.3), 21% cheaper ($1.16 instead of $1.46), and captions about 3x larger. [Method and traces](benchmarks/README.md).

![Benchmark: time, output tokens, cost and peak memory, Claude Code alone vs with vid](benchmarks/benchmark.svg)

## Try it

```sh
brew install ffmpeg                      # plus Bun 1.3+ from https://bun.sh
git clone https://github.com/siddnikh/vid-cli.git && cd vid-cli && bun install && bun link
vid doctor
```

Then tell your agent: *"Read AGENTS.md in vid-cli, then edit ~/Desktop/take1.mov into a vertical short with captions."* Full install options, MCP setup and the step-by-step loop are [below](#easy-installation).

## Features

- **Green screen keying** with automatic screen colour detection, matte clipping, despill, edge choke and crop, cached per recording and setting.
- **Key check images**: `vid keytest` renders the original, the cutout over magenta and the matte side by side, so an agent can see the key.
- **Subject analysis**: where the person sits on the canvas, where the head is, and free regions with ready-to-paste boxes for pictures and text.
- **Layers**: colour, image, video (b-roll, looping backgrounds), keyed subject with a cut list, text, and captions, each with box, fit, align, opacity, start/end and fades.
- **Captions** from word timestamps in four styles: `pop`, `karaoke`, `clean` and `boxed`, with optional glow and shadow.
- **Text that looks finished by default**: presets (`title`, `lower-third`, `callout`, `label`, `quote`, `neon`, `kinetic` and more), glow, drop shadow, highlighted words, ten in and out animations (`pop`, `slide-*`, `typewriter`, `wipe`, `blur-in`...), and fonts by name (`vid fonts`). Animations render only their moving frames, so a 5 s title costs 19 images, not 150.
- **Follow camera**: put a landscape recording in a vertical video (or the person in a side panel) and a smoothed virtual camera keeps their head in frame, with a dead zone and eased pans.
- **16:9 to 9:16 reframing** for ordinary footage: `vid reframe` tracks faces (OpenCV YuNet, on the CPU), resets the camera at every scene cut, and has `center`, `blur` (podcast style) and `split` (two people stacked) modes.
- **Memes**: a library of 236 real memes (173 meme images with checked Imgflip links, 30 reactions, 33 sounds; 90 link to their Know Your Meme page), each with what it means and when it lands. `vid meme find "<the joke>"` picks the reference, and `vid meme add --word "<punchline>"` drops the original meme into the timeline right after that word. The `meme-editor` skill teaches agents the timing and the rules.
- **Transcription** with word timestamps: local whisper.cpp, Groq, OpenAI, Deepgram, AssemblyAI, ElevenLabs, or your own command.
- **Automatic pause cuts and retake detection**: `vid cuts` proposes subject clips from the transcript and silence detection, flags repeated takes, and writes them with `--apply`.
- **Voice cleanup and repair**: noise reduction, compression and loudness normalisation, locally with ffmpeg or with ElevenLabs. Optional repairs: `--echo` removes room reverb (local DeepFilterNet through uv, or a built-in spectral dereverb without Python), `--denoise neural`, `--declick`, `--declip`, and `--voice warm|clear|broadcast` EQ presets. Timing stays within 0.25 ms of the recording, and the report gives the noise floor, loudness and reverb tail before and after.
- **Audio effects**: `effects` on audio tracks and on the subject's voice: echo, reverb (small room or hall), pitch, speed, three-band EQ, lowpass and highpass (telephone or muffled sound), and bitcrush.
- **Stock media** from Pexels and Pixabay, downloaded into the project.
- **GIPHY stickers and GIFs**: search and download; stickers keep their transparency over the video.
- **YouTube clips**: search, and cut a section into the project's assets.
- **Audio mixing**: the subject's voice, music and sound effects with volume, fades, looping, and automatic ducking of music under speech. `vid audio` checks the mix in about a second (voice loudness, how far the music sits under the voice, how deep it ducks) so agents don't measure it by hand.
- **Music in one command**: `vid music add <project> <song>` imports a file, link or YouTube URL, sets the volume about 21 dB under the voice, ducks it, fades it, and loops it only when the song is short. `--from` skips the intro, and `--drop-at <t>` lands the song's drop on a chosen moment.
- **122 sound effects**, made locally and free to use without credit: UI clicks and dings, whooshes, impacts, risers and downers (1 to 8 s), stingers, glitches, cartoon sounds and loopable ambience beds (10 to 30 s). `vid sfx find "<moment>"` picks one, and `vid sfx add --word "<word>"` lands it on the beat: whooshes peak on the word and risers end on it.
- **Snapshots, previews and renders**: PNG frames for the agent to inspect, fast half-resolution previews, full renders, and `--from/--to` for one section.
- **MCP server**: `vid mcp` exposes every command as a tool; snapshots and key checks come back as images.
- **JSON-first CLI**: one JSON object per command, `{"ok": false, "error", "hint"}` on failure, and a JSON Schema for `project.json`.

## Speed

### Benchmark details

Claude Code, headless, gets the same green screen clip and the same instructions (key, cut pauses, captions, timed logo, ducked music), once with only ffmpeg and once with vid. Every run of both produced a correct video; with vid it took **3.3 minutes instead of 9.3**, wrote **40% fewer tokens**, cost **$1.16 instead of $1.46**, and its captions were about three times larger. Method, traces, caveats and the harness to rerun it: [benchmarks/](benchmarks/README.md).

![The same frame from both videos. Alone: captions are one small line covering 4% of the frame. With vid: two large lines with the spoken word highlighted, covering 12% of the frame](benchmarks/frames.png)

### Measured speed

Measured on an Intel i7-8700B (2018 Mac mini) with no GPU. Clip: 10 seconds of generated 4K (2160x3840) 10-bit HEVC HLG, stored sideways with a rotation flag like an iPhone file. Project: background plus keyed subject, vertical 1080x1920.

| Step | Time for the 10 s clip |
|---|---|
| `vid new --subject` (import: HDR conversion, rotation, constant fps) | 13.5 s |
| `vid keytest` | 0.9 s |
| `vid analyze` (includes the one-time preview key) | 5.5 s |
| `vid preview` | 1.6 s |
| `vid snapshot` 3 frames, preview size | 1.0 s |
| `vid snapshot --final` 3 frames, first time (includes the one-time full key) | 16.8 s |
| `vid snapshot --final` 3 frames, after that | 3.4 s |
| `vid render` (1080x1920, x264 CRF 18) | 5.1 s (2x real time) |

The subject is keyed at the size it appears on the canvas and that key is cached, so only the first keying is slow. These are generated clips; real iPhone footage has more detail and encodes somewhat slower.

Speech and captions, same machine:

| Step | Measured |
|---|---|
| `vid transcribe` local whisper.cpp `base.en`, 64 s of speech | 4.8 s (13x real time), word starts within 0.03 s on average |
| Caption rendering, 150 words over 60 s, any style | under 0.7 s |

## Easy installation

**Requirements**

- macOS (Linux support with software fallbacks is planned)
- [Bun](https://bun.sh) 1.3 or newer
- [ffmpeg](https://ffmpeg.org): `brew install ffmpeg`
- Optional: whisper.cpp for local transcription (`vid setup whisper` builds it and downloads the model), and `yt-dlp` for YouTube clips (`brew install yt-dlp` or `uv tool install yt-dlp`)

**From source** (works today)

```sh
git clone https://github.com/siddnikh/vid-cli.git
cd vid-cli
bun install
bun link            # puts `vid` on your PATH
```

**With Bun** (once published to npm)

```sh
bun add -g @siddnikh/vid
```

**With Homebrew** (tap published with the first tagged release)

```sh
brew install siddnikh/vid/vid
```

**Check the install**

```sh
vid doctor            # confirms ffmpeg has the filters and encoders vid needs
vid setup whisper     # optional: local transcription with whisper.cpp
vid help
```

### Quickstart

```sh
vid new my-video --format vertical --subject ~/Desktop/take1.mov
vid keytest my-video --at 3          # open the PNG, tune --similarity/--despill, copy values into project.json
vid analyze my-video                 # subject position and free regions
vid clean-audio my-video             # noise reduction and loudness, timing unchanged
vid transcribe my-video              # word timestamps, local by default
vid cuts my-video --apply            # cut pauses and retakes
vid snapshot my-video --at 1,4,9     # look at composed frames
vid preview my-video                 # fast half-resolution render
vid render my-video                  # ~/Movies/vid/projects/my-video/renders/final.mp4
```

Between those steps the agent edits `~/Movies/vid/projects/my-video/project.json` (adding a `captions` layer, pictures, music) and runs `vid validate my-video` after every edit.

Projects and the shared library live in `~/Movies/vid` (`~/Videos/vid` on Linux). Set `VID_HOME` to keep them somewhere else; `vid list` prints the current location.

## Ask your agent to set up

Paste this into Claude Code, Codex or Cursor:

```text
Install and set up vid, the green screen video editor CLI (https://github.com/siddnikh/vid-cli).
1. Make sure Homebrew, ffmpeg and Bun 1.3+ are installed (brew install ffmpeg; curl -fsSL https://bun.sh/install | bash).
2. Install vid: bun add -g @siddnikh/vid
   (if that package is not on npm yet: git clone https://github.com/siddnikh/vid-cli.git, then bun install and bun link inside it)
3. Run: vid doctor, and fix anything listed in missingRequired.
4. Ask me whether I want local transcription; if yes, run: vid setup whisper
5. Ask me which optional cloud providers I want (Groq, OpenAI, Deepgram, AssemblyAI, ElevenLabs, Pexels, Pixabay, GIPHY).
   For each one, ask me for the key and add it to ~/.config/vid/.env as NAME=value. Never print the keys back.
6. Read AGENTS.md in the vid package folder so you know the editing loop
   (Bun install: $(dirname $(dirname $(realpath $(which vid)))); Homebrew: $(brew --prefix vid)/libexec).
7. Tell me what is installed and what is optional and missing.
```

### Claude Code

vid ships `AGENTS.md` (the full operating manual for agents) and a Claude Code skill in `.claude/skills/edit-video/`. Working inside a clone of this repository, Claude Code picks both up automatically. To use the skill everywhere, copy it into your user skills:

```sh
VID_DIR="$(dirname "$(dirname "$(realpath "$(which vid)")")")"   # Homebrew: VID_DIR="$(brew --prefix vid)/libexec"
mkdir -p ~/.claude/skills && cp -r "$VID_DIR/.claude/skills/edit-video" ~/.claude/skills/
```

### MCP: Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "vid": {
      "command": "vid",
      "args": ["mcp"]
    }
  }
}
```

If Claude Desktop cannot find `vid`, use the absolute path from `which vid` as `command`.

### MCP: Cursor

Add to `~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project):

```json
{
  "mcpServers": {
    "vid": {
      "command": "vid",
      "args": ["mcp"]
    }
  }
}
```

The server registers one tool per command (`vid_new`, `vid_keytest`, `vid_snapshot`, `vid_render`, ...), plus `vid_get_project` and `vid_write_project`. `vid_write_project` validates the new JSON and restores the previous file if it is invalid. `vid_keytest` and `vid_snapshot` return their PNGs as image content, so the client model can see the frames. Long renders may exceed a client's tool timeout; use `from`/`to` previews for iteration.

## Built on top of

| Software | Used for |
|---|---|
| [ffmpeg](https://ffmpeg.org) | Decoding, chroma keying (`chromakey`, `despill`), compositing, audio mixing and ducking, silence detection, encoding |
| [Bun](https://bun.sh) | Runtime, package manager, process spawning and file I/O |
| [TypeScript](https://www.typescriptlang.org) | The whole codebase, in strict mode |
| [zod](https://zod.dev) | The `project.json` schema, validation errors, and the exported JSON Schema |
| [@napi-rs/canvas](https://github.com/Brooooooklyn/canvas) | Drawing text and captions into transparent PNGs (word wrapping, outlines, rounded boxes) |
| [whisper.cpp](https://github.com/ggml-org/whisper.cpp) | Optional local speech-to-text with word timestamps |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | Optional, for `vid youtube` search and clip downloads |
| [Model Context Protocol SDK](https://github.com/modelcontextprotocol/typescript-sdk) | The `vid mcp` server |

Optional cloud providers, used only when you add their API key and choose them:

| Provider | Used for |
|---|---|
| [Groq](https://groq.com) | Transcription (hosted Whisper) |
| [OpenAI](https://platform.openai.com) | Transcription |
| [Deepgram](https://deepgram.com) | Transcription |
| [AssemblyAI](https://www.assemblyai.com) | Transcription |
| [ElevenLabs](https://elevenlabs.io) | Transcription and voice cleanup |
| [Pexels](https://www.pexels.com/api/) | Stock photos and videos |
| [Pixabay](https://pixabay.com/api/docs/) | Stock photos and videos |
| [GIPHY](https://developers.giphy.com) | Animated stickers (transparent) and GIFs |

## Add-ons and modifications

### API keys

Put keys in `~/.config/vid/.env` (one `NAME=value` per line) or export them in your shell. Shell variables take precedence.

| Variable | Provider | Used by | Runs |
|---|---|---|---|
| none | whisper.cpp | `vid transcribe --provider local` | Local |
| none | ffmpeg | `vid clean-audio --provider local` | Local |
| `GROQ_API_KEY` | Groq | `vid transcribe --provider groq` | Cloud |
| `OPENAI_API_KEY` | OpenAI | `vid transcribe --provider openai` | Cloud |
| `DEEPGRAM_API_KEY` | Deepgram | `vid transcribe --provider deepgram` | Cloud |
| `ASSEMBLYAI_API_KEY` | AssemblyAI | `vid transcribe --provider assemblyai` | Cloud |
| `ELEVENLABS_API_KEY` | ElevenLabs | `vid transcribe --provider elevenlabs`, `vid clean-audio --provider elevenlabs` | Cloud |
| `PEXELS_API_KEY` | Pexels | `vid stock --provider pexels` | Cloud |
| `PIXABAY_API_KEY` | Pixabay | `vid stock --provider pixabay` | Cloud |
| `GIPHY_API_KEY` | GIPHY | `vid giphy` | Cloud |

`VID_HOME` moves projects and the library (default `~/Movies/vid`). `VID_CONFIG_DIR` and `VID_CACHE_DIR` move the config folder (default `~/.config/vid`) and the shared cache (default `~/.cache/vid`).

### Custom transcription commands

Any speech-to-text tool can be added as a provider in `~/.config/vid/config.json`:

```json
{
  "transcribe": {
    "default": "mywhisper",
    "providers": {
      "mywhisper": {
        "command": ["my-transcriber", "--input", "{audio}", "--json", "{out}", "--language", "{language}"],
        "description": "my own whisper build"
      }
    }
  }
}
```

vid replaces `{audio}` (path to the recording's audio), `{out}` (where to write the result), `{language}` and `{model}`. The command writes `{"words": [{"text": "hi", "start": 0.1, "end": 0.4}]}` (times in seconds) to `{out}` or to stdout. Then run `vid transcribe my-video --provider mywhisper`, or leave `--provider` out to use `default`.

### Shared asset library

Files in `~/Movies/vid/library/` (or `$VID_HOME/library/`) can be used in any project as `"@lib/<folder>/<file>"`: `backgrounds/`, `images/`, `overlays/`, `music/`, `sfx/` and `fonts/`. The library ships empty; add your own files to it. `vid assets` lists them with sizes and durations. One-off files go in the project's `assets/` folder, and absolute paths work everywhere.

### Fonts

Text and caption layers take a `font` field with the absolute path to a `.ttf`, `.otf` or `.ttc` file. The defaults are Arial Bold for text and Arial Black for captions, from `/System/Library/Fonts/Supplemental/`.

### Caption styles and fields

A `captions` layer draws the subject's transcript. `style` is `pop`, `karaoke`, `clean` or `boxed`. Other fields: `maxWords` per caption, `maxGap` (seconds of silence that start a new caption), `x`, `y`, `size`, `maxWidth`, `color`, `highlight` (the current word), `outline`, `outlineColor`, `background`, `uppercase`, `font`, and `replace` (a map that fixes misheard words, e.g. `{"vid": "VID"}`).

```json
{ "type": "captions", "id": "captions", "style": "karaoke", "maxWords": 3, "y": 0.7, "highlight": "#ffd400" }
```

### Writing a new command

Every file in `src/commands/` becomes a command named after the file. Export a `Command` from `src/lib/command.ts`:

```ts
import type { Command } from "../lib/command";

export default {
  usage: "vid hello <name>",
  summary: "say hello",
  async run({ positional, flags }) {
    return { greeting: `hello ${positional[0] ?? "world"}` };
  },
} satisfies Command;
```

The returned object is printed as `{"ok": true, ...}`; throw `VidError(message, hint)` from `src/lib/utils.ts` for failures. The command appears in `vid help`, and the MCP server exposes it as a generic tool that takes an argument list.

### project.json schema

`vid schema` prints the JSON Schema and writes it to `schema/project.schema.json`, which editors use for autocompletion through the `$schema` field. A short example:

```json
{
  "$schema": "https://raw.githubusercontent.com/siddnikh/vid-cli/main/schema/project.schema.json",
  "name": "my-video",
  "format": "vertical",
  "fps": 30,
  "layers": [
    { "type": "image", "id": "bg", "src": "assets/office.jpg", "fit": "cover" },
    {
      "type": "subject", "id": "me", "src": "media/take1.mov",
      "clips": [{ "in": 1.2, "out": 14.8 }, { "in": 17.0, "out": 31.5 }],
      "key": { "color": "#2fa84f", "similarity": 0.12, "blend": 0.06, "despill": 0.6 },
      "box": { "x": 0, "y": 0.25, "w": 1, "h": 0.75 }, "fit": "contain", "align": { "x": "center", "y": "bottom" }
    },
    { "type": "image", "id": "chart", "src": "assets/chart.png", "start": 4, "end": 9, "fadeIn": 0.25, "fadeOut": 0.25,
      "box": { "x": 0.06, "y": 0.04, "w": 0.88, "h": 0.22 }, "fit": "contain" },
    { "type": "text", "id": "hook", "text": "3 things nobody tells you", "start": 0, "end": 3, "y": 0.12, "size": 0.05, "background": "#000000" },
    { "type": "captions", "id": "captions", "style": "pop" }
  ],
  "audio": [
    { "id": "music", "src": "assets/calm.mp3", "volume": 0.25, "duck": true, "fadeIn": 1, "fadeOut": 2, "loop": true },
    { "id": "whoosh", "src": "assets/whoosh.wav", "start": 3.9, "volume": 0.8 }
  ]
}
```

`media/take1.mov` is what `vid new --subject` imports; the `assets/` files are your own pictures and sounds, or downloads from `vid stock`, `vid giphy` and `vid youtube clip`. Layers are drawn bottom to top. Times are seconds on the output timeline; positions and sizes are fractions of the canvas, so previews and final renders match.

## Command reference

| Command | What it does |
|---|---|
| `vid doctor` | Check ffmpeg encoders and filters |
| `vid schema` | Print the project.json JSON Schema |
| `vid list` | List projects |
| `vid assets [--type image\|video\|audio\|font]` | List shared library files |
| `vid new <project> --format vertical\|horizontal [--subject <file>]` | Create a project, optionally importing a recording |
| `vid ingest <project> <file> [--name] [--fps] [--force]` | Import a recording (HDR to SDR, constant frame rate) |
| `vid validate <project>` | Validate project.json and print the resolved timeline |
| `vid keytest <project> [--layer] [--at] [--similarity --blend --despill --choke --clipBlack --clipWhite --color]` | Three-panel key check image |
| `vid analyze <project> [--layer]` | Subject position, free regions, key warnings |
| `vid transcribe <project> [--layer] [--provider] [--model] [--language] [--prompt] [--force]` | Word-level transcript |
| `vid setup` | Report installed tools, models and which provider keys are set |
| `vid setup whisper [--model]` | Build whisper.cpp and download a model for local transcription |
| `vid cuts <project> [--layer] [--min-pause 0.35] [--pad 0.08] [--noise -35] [--apply]` | Propose or apply clips that cut pauses and retakes |
| `vid clean-audio <project> [--layer] [--provider local\|elevenlabs] [--strength light\|medium\|strong] [--target -14] [--echo light\|medium\|strong] [--denoise fft\|neural] [--declick] [--declip [force]] [--voice warm\|clear\|broadcast] [--engine auto\|deepfilter\|builtin]` | Clean up and repair the voice |
| `vid stock <project> "<query>" [--type photo\|video] [--provider pexels\|pixabay] [--orientation] [--count] [--download 1,3]` | Search and download stock media |
| `vid giphy <project> "<query>" [--type stickers\|gifs] [--rating] [--count] [--download 1,3]` | Search and download GIPHY stickers or GIFs |
| `vid youtube search "<query>" [--count]` | Search YouTube |
| `vid youtube clip <project> <url> --from <t> --to <t> [--name] [--max-height]` | Download a section of a YouTube video |
| `vid snapshot <project> --at 1,4.5 [--final]` | Render composed frames as PNGs |
| `vid preview <project> [--from --to]` | Fast half-resolution render |
| `vid render <project> [--from --to]` | Full quality render |
| `vid clean <project>` | Delete cached keyed footage |
| `vid mcp` | Run as an MCP server over stdio |
| `vid version` | Print the version |

## Recording tips

- Turn off HDR: Settings > Camera > Record Video > HDR Video off. HDR is converted on import, but SDR keys more cleanly.
- Record 4K at 30 fps with the rear camera, and lock exposure and focus (press and hold on the screen).
- Light the green screen separately and evenly, and stand at least 1 metre in front of it to avoid green spill and shadows.
- Fill the frame with the screen; crop any visible room edge with `key.crop`.
- Don't wear green, shiny or very fine-patterned clothing.
- Stay quiet for 2 seconds before you start talking; it helps silence detection and noise cleanup.

## YouTube clips and rights

`vid youtube clip` downloads part of a video with yt-dlp. You need the rights to reuse any clip you put in a video, and downloading may be against YouTube's Terms of Service. Use it for your own uploads, content licensed for reuse, or uses you have confirmed are allowed where you live.

## Privacy

vid runs locally by default: keying, analysis, rendering, transcription (whisper.cpp) and audio cleanup never leave your machine. Audio or search queries go to a cloud provider only when you choose that provider with `--provider` or set it as `transcribe.default` in `~/.config/vid/config.json`. API keys are read from your environment or `~/.config/vid/.env` and are never printed. vid has no telemetry.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). In short: `bun install`, `bun run typecheck`, `bun run test:e2e`.

## License

[MIT](LICENSE)
