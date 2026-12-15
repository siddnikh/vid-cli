# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org).

## [0.2.0] - Unreleased

### Added

- Text presets (`title`, `subtitle`, `lower-third`, `callout`, `label`, `quote`, `neon`, `meme-top`, `meme-bottom`, `kinetic`), `subtext`, glow, drop shadow, highlighted words, and in/out animations (`fade`, `pop`, `slide-*`, `typewriter`, `blur-in`, `wipe`) rendered as short image sequences. Glow and shadow on captions.
- Fonts by name, and `vid fonts` to list and resolve them.
- `follow` on subject layers: a smoothed virtual camera that keeps the person's head in a `cover` box.
- `vid reframe`: 16:9 to 9:16 (or square) for ordinary footage, with face tracking, scene-cut resets, and `center`, `blur` and `split` modes.
- `vid meme`: a library of 236 memes (173 meme images with verified Imgflip links, 30 reactions, 33 sounds; 90 with a Know Your Meme reference); `find` ranks them for a joke, `add` inserts the original meme at a spoken word, `clip` fetches reactions and sounds, `freeze` makes a freeze frame, `make` captions a template when asked, `find --refs` shows the image and reference links. The `meme-editor` skill.
- `vid audio`: checks the mix (voice loudness, music level under speech and in gaps, ducking depth) with warnings.
- `vid youtube clip --audio-only`.
- `vid clean-audio` repairs: `--echo light|medium|strong` (DeepFilterNet3 run locally through uv, or a built-in spectral dereverb and expander with `--engine builtin`), `--denoise neural` (DeepFilterNet3, or RNNoise through ffmpeg `arnndn` without uv), `--declick`, `--declip` (only when clipping is detected, or `force`) and `--voice warm|clear|broadcast`. Timing stays within 0.25 ms of the recording. On synthetic speech in a 0.6 s reverb room, `--echo medium` lowered the level 120-300 ms after words from -26.2 dB in the recording to -58.3 dB (built-in engine: -37.2 dB); `--denoise neural` lowered the noise floor to -95 dB, against -60 dB for the default.
- The `clean-audio` report adds before/after echo measures (late tail level, decay time, estimated RT60, measured at word ends from the transcript or from silence detection), clipping, per-stage timings and warnings.
- `effects` on audio tracks and subject layers: `echo`, `reverb`, `pitch`, `speed`, `eq`, `lowpass`, `highpass`, `bitcrush`. Subjects reject `speed` and `pitch`, which would move the voice off the picture.
- `bun run test:audio`.
- `vid music add|list|remove|drop`: one command imports a song (file, direct link or YouTube), sets its volume about 21 dB under the voice by measuring the mix, ducks, fades, loops only when short, and returns the `vid audio` check. `--from` skips an intro, and `drop` lands the song's biggest energy rise on a chosen moment. `bun run test:music`.
- `vid sfx list|find|add|install|preview`: 122 original sound effects synthesised locally (ui, transition, impact, riser, stinger, glitch, cartoon, ambience; 0.05 to 30 s), installed into the shared library as `@lib/sfx/<category>/<id>.wav`. `add` lands each sound on its peak: whooshes peak on the word, risers end on it. `bun run test:sfx`.
- `vid transcribe` lists uncertain words and suggests a larger model when there are many.
- `benchmarks/`: the agent benchmark (Claude Code with and without vid), its harness, results, a chart and a labelled side-by-side of the two videos.

### Changed

- Image layers are decoded and scaled once and then repeated, instead of every frame.
- The text renderer loads only when a project has text or captions, so other commands start about 3x faster.
- Captions drop stray quote marks and brackets that speech models add around words.
- YouTube downloads retry once when YouTube refuses a stream.

### Fixed

- A looped audio track with an `in` point no longer replays the skipped intro on every repeat.

## [0.1.0] - 2026-12-14

First public release.

### Added

- `project.json` format with a zod schema and exported JSON Schema (`vid schema`): colour, image, video, keyed subject, text and captions layers; audio tracks with volume, fades, looping and ducking.
- `vid new` and `vid ingest`: import iPhone footage with HDR to SDR conversion, rotation, constant frame rate, and green screen colour detection.
- `vid keytest`: three-panel key check image (original, cutout over magenta, matte) with tunable similarity, blend, despill, choke and matte clipping.
- `vid analyze`: subject position on the canvas, head position, free regions for placement, and key warnings.
- `vid validate`, `vid snapshot`, `vid preview` and `vid render`, with `--from/--to` sections and a per-recording key cache.
- `vid doctor`, `vid list`, `vid assets`, `vid clean` and `vid version`.
- Shared asset library referenced as `@lib/...`.
- `vid transcribe` with word timestamps: local whisper.cpp, Groq, OpenAI, Deepgram, AssemblyAI, ElevenLabs, and custom commands; `vid setup whisper`.
- Captions layer with `pop`, `karaoke`, `clean` and `boxed` styles.
- `vid cuts`: pause cuts from the transcript and silence detection, retake flagging, and `--apply`.
- `vid clean-audio`: voice cleanup, locally or with ElevenLabs.
- `vid stock` (Pexels, Pixabay) and `vid youtube search` / `vid youtube clip`.
- `vid mcp`: MCP server over stdio with one tool per command, `vid_get_project`, `vid_write_project` (validates and rolls back), and image results for `vid_keytest` and `vid_snapshot`.
- Plugin commands: any file in `src/commands/` becomes a command.
- `AGENTS.md` agent manual and the `edit-video` Claude Code skill.

[0.1.0]: https://github.com/siddnikh/vid-cli/releases/tag/v0.1.0
