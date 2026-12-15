# Music in vid

One command adds a song as background music: `vid music add`. It imports the song, sets the volume under the voice, turns on ducking, adds fades, and loops the song only when it is too short. Then it runs the same check as `vid audio` and returns the result. Do not hand-write music tracks or guess volumes.

## Rights first

Use only songs the person owns or has a licence for: their own music, a royalty-free or Creative Commons track whose licence you can name, or their library. Commercial songs (most of YouTube) are usually not cleared; platforms may mute or block the video. Every `music` result carries a `rights` note. Ask before downloading anything.

## Commands

Put the project and the song first, flags after. A flag takes the next word as its value.

| Command | What it does |
|---|---|
| `vid music add <project> <file\|url\|youtube url>` | Adds the song as track `music`. |
| `  --from <song s>` | Skip the intro: playback starts this far into the song (sets `in`). |
| `  --drop-at <timeline s>` | Instead of `--from`: find the song's drop and line it up with this moment. |
| `  --start <s>` / `--end <s>` | Where on the timeline the music plays (default: the whole video). |
| `  --volume v` | Set the volume yourself instead of the automatic level. |
| `  --no-duck` / `--no-loop` / `--loop` | Turn ducking or looping off, or force a loop. |
| `  --fade-in 1` / `--fade-out 2` | Fade lengths in seconds. The fade-out ends at the end of the video (or `--end`). |
| `  --name <id>` | Track id and file name, for a second track. |
| `  --replace` | Swap the track with the same id (default `music`) instead of adding another. |
| `vid music list <project>` | The music tracks with their settings, song length and source. |
| `vid music remove <project> <id>` | Removes a track from project.json. The file stays in `assets/music/`. |
| `vid music drop <project> --at <timeline s> [--id music]` | Moves an existing track so its drop lands at `--at`, then re-levels it. |

## What `add` does

1. **Imports** into `assets/music/`. Local files are copied and the original is untouched. Direct links are downloaded; a web page is refused. YouTube links are fetched as audio only (up to 20 minutes) with yt-dlp. Every import is recorded in `assets/music/SOURCES.json`. Adding the same file again reuses the copy.
2. **Places** the track: `in` from `--from`, `start`/`end` from the flags. It loops only when the song from `in` is shorter than the time it has to fill. With `--no-loop` and a short song, it sets `end` to where the song runs out, so the fade-out can be heard.
   - A looped file always repeats from its own start, not from `in`, so a skipped intro would come back on every repeat. When a loop starts inside the song, `add` writes a copy that begins at `in` (`assets/music/<song>-from-<in>.wav`) and plays that with `in: 0`. The original stays. `drop` goes back to the original by itself.
3. **Levels**: the target is the music **21 dB under the voice** while the person speaks, after ducking (the accepted range is 18 to 24). The level is the `belowVoiceDb` that `vid audio` reports. First it makes a guess from the song's loudness over the part that plays and the voice's loudness. Then it renders the stems, measures, and corrects. Ducking depth depends only on the voice, so one correction lands within 1 dB. In the test, the first guess was 17.7 dB and the second pass 21.0. Without a voice, it sets the music to about -18 LUFS.
4. **Checks**: it writes and validates project.json, then returns the `vid audio` result (`mix`, `warnings`, `good`). If anything fails, project.json is restored and a freshly copied file is deleted.

Read `warnings`. `good: true` means the mix needs nothing more.

## The drop

`vid music drop` and `--drop-at` find the biggest sustained rise in energy: the 2 seconds after each moment compared with the 4 seconds before it. Rises out of near-silence, such as the song starting, are ignored. The onset is refined to 10 ms. The result gives `time` (song seconds), `riseDb`, `runnerUpDb` (the next biggest rise at least 4 s away) and `confidence` (0 to 1). Confidence is high when the rise is 6 dB or more and clearly bigger than the runner-up.

- On a synthetic 3-minute song with a 3 dB decoy lift and an 11 dB drop at 63.437 s, it found 63.44 s with confidence 1.
- Real songs with several similar drops, or a gradual build, give lower confidence. Below 0.5 it warns. Listen with `vid preview --from/--to` around the moment, or set `--from` yourself.
- If the drop comes sooner in the song than `--at`, the music starts later instead (`in` 0, `start` moved).

## Craft

- One song per video. Pick its energy to match the pace of the edit.
- Use `--from` to skip slow intros, so the first 2 seconds of the video already carry the song's character.
- Land the drop on a visual change: the reveal, the background swap, the punchline.
- Keep `duck` on under speech. `--no-duck` only suits music-only stretches.
- If `vid audio` later warns (for example after `clean-audio` changes the voice), re-run `vid music add ... --replace` to re-level.

## Limits

- Loops are not crossfaded: each repeat starts over with a hard cut. For long videos, prefer a song that is long enough.
- If you hand-edit `in` on a looped track, the intro comes back on every repeat. Re-run `vid music add ... --from <s> --replace` instead.
- With two music tracks playing at once, the level is set for both together (`warnings` says so). A track with both `--no-duck` and `--no-loop` is measured as a sound effect by `vid audio` when other music plays.
- There is no music search: bring the song.
