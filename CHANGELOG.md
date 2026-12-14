# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org).

## [0.1.0] - Unreleased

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
