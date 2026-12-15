---
name: edit-video
description: Edit a green screen recording into a finished video with the local vid CLI. Use whenever the user hands over a recording or video file, says "edit this video", "make a short/reel/YouTube video", "put a background behind me", "add a picture/logo/text/music/sound", "cut out the mistakes", "render", or asks to change an existing project in projects/.
---

# Edit a video with vid

Read `AGENTS.md` (in this folder, or in the vid install folder: `$(dirname $(dirname $(realpath $(which vid))))`) first; it is the full manual: what to ask, the edit loop, project.json, editing craft, keying, services and cost, rights, token tips, the done checklist. This skill is the short version.

## Before touching anything, ask what you don't know

- Vertical (shorts) or horizontal (YouTube), or both? Both means two projects sharing the same `media/` file via an absolute path.
- What goes behind them, and what pictures, text or sounds go where and when? If they gave a script or notes, map each moment to a time in the recording.
- Which parts of the recording to keep? If unclear, preview the raw take and propose `clips` with reasons.

## Checklist

1. `vid new <name> --format vertical --subject <file>` (or `vid ingest` into an existing project). `vid list` shows where projects live.
2. `vid keytest <name> --at <t>`: open the PNG, tune, write the `key` values.
3. `vid analyze <name>`: use `freeRegions` and `headTop` for placement.
4. `vid clean-audio <name>` (add `--echo medium` for an echoey room, `--declick`, `--declip` or `--denoise neural` when the report or your ears call for it; see AGENTS.md section 4 Audio), then `vid transcribe <name>` (local by default; ask before any cloud provider).
5. `vid cuts <name>`, review `possibleRetakes`, then `--apply`.
6. Add pictures (`vid stock`, `vid giphy`, `vid youtube clip`, or files in `assets/`), text and `captions`. Add music with `vid music add <name> <song>`, which sets the level, ducking and fades. Add sound effects with `vid sfx find "<moment>"`, then `vid sfx add <name> <id> --word "<word>"`. Run `vid validate <name>` after every edit.
7. `vid snapshot <name> --at a,b,c` at every moment something appears; open every PNG.
8. `vid preview <name>`; fix; `vid render <name>`.
9. Report: output path, duration, what's in it, render time, services used, credits files, and anything you weren't sure about.
