# Sound effects: `vid sfx`

vid ships a library of more than 100 original sound effects. They are synthesised on the Mac from oscillators and filtered noise, so there is nothing to download, no licence and no credit. They are rendered into the shared library the first time they are needed:

```
$VID_HOME/library/sfx/<category>/<id>.wav    ->    "src": "@lib/sfx/<category>/<id>.wav"
```

| Category | What | Length |
|---|---|---|
| `ui` | ticks, clicks, pops, blips, toggles, dings, error buzz, success chime | 0.05 to 0.5 s |
| `transition` | whooshes, swooshes, swipes (stereo), zips, doppler, page flip | 0.3 to 2 s |
| `impact` | booms, sub drops, thuds, punches, slam, metal, glass, 808 | 0.25 to 3 s |
| `riser` | noise and synth risers, reverse swells, tension builds (several lengths); power-downs, downlifters, tape stop | 1 to 8 s |
| `stinger` | reveal hits, shimmer, sparkle, level-up, coins, sad trombone, buzzer, ta-da | 0.5 to 3 s |
| `glitch` | glitches, bit-crush stutter, data beeps, typing, scanner, servos, modem, laser | 0.3 to 4 s |
| `cartoon` | boing, slide whistles, cork pop, squeak, wobble, honk, bonk, twang | 0.25 to 2 s |
| `ambience` | room tone, wind, rain, hum, drone pads, space, city: seamless loops | 10 to 30 s |

## Commands

```
vid sfx find "<what the moment needs>" [--count 5] [--category c] [--min s] [--max s]
vid sfx list [--category c] [--min s] [--max s]
vid sfx add <project> <id> (--at <t> | --word "<word>") [--align peak|start] [--on start|end] [--volume v] [--name n] [--end s]
vid sfx preview <id>        # renders it if needed and prints the path: afplay <path>
vid sfx install [--category c] [--force]    # writes all files; existing files are kept unless --force
```

## Placing a sound

`--at` (or the word from `--word`) is **the moment the sound lands**, not the moment the file starts. Every sound has a `peakAt`:

- Impacts, UI sounds, stingers and cartoon sounds hit at once (`peakAt` 0), so they start on the moment.
- Whooshes peak partway through, and vid starts them early so the peak falls on the cut.
- Risers and reverse swells build up and land at their end, so an 8 s riser on `--word "reveal"` starts 8 s before the word. If that would be before 0 s, the start is trimmed (`in`) and a warning tells you.
- `--align start` turns this off and starts the file at `--at`.

`--word` finds the word in the transcript and uses its start; `--on end` uses its end instead. If the word is spoken more than once, nothing is written and you get one `next` command per occurrence.

`sfx add` appends `{ "id": "sfx-<id>", "src": "@lib/sfx/...", "start", "volume" }` to `audio` and validates the project. If validation fails, project.json is restored. It never sets `duck`, because ducking is for music. Ambience beds also get `"loop": true`, `fadeIn` 1 and `fadeOut` 2, and they run to the end of the video unless you pass `--end`.

## Taste

- One sound per beat, and at most one per transition: a whoosh on a background swap, a pop on a sticker. More sounds cheap.
- Use the suggested `volume` from the catalog: 0.5 to 0.8 for effects and 0.25 to 0.3 for beds. Every file is levelled per category (about -20 LUFS for most effects, -16 for impacts, -26 for beds, true peak under -1.5 dBTP), so the suggested volumes sit under a -14 LUFS voice.
- Risers need a payoff. End them on an impact, a cut or a reveal, and pair one with `boom-short` or `reveal-hit` at the same `--at`.
- Comedy sounds (`cartoon`, `fail-trombone`) only belong where the person is joking.
- Run `vid audio <project>` after adding sounds, then `vid preview --from/--to` around the moment to judge the timing. Nudge `--at` by 0.05 to 0.1 s if it feels late.
