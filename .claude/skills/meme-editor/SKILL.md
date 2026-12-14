---
name: meme-editor
description: Insert recognisable memes into a vid video project at the right beat, so it lands as funny, ironic or satirical. This covers the original meme image (This Is Fine, Drake, Distracted Boyfriend, Surprised Pikachu as-is), reaction GIFs and short reaction clips, and meme sounds (vine boom, record scratch, sad trombone), each dropped in just after the spoken punchline word. Use whenever the person says "add memes", "add a meme", "put a meme here", "meme references", "meme edit", "reaction gif", "reaction image", "make it funny", "ironic", "satirical", "sarcastic", "comedic timing", "punchline", "add a vine boom", "record scratch", "sound effects", "freeze frame, you're probably wondering how I got here", or "make it more entertaining/viral/shitposty". Also use when they name a meme or ask which meme fits a line in their video. Making a custom captioned meme is a rare extra, only when they ask for their own caption.
---

# Adding memes with vid

A meme reference works because the viewer instantly recognises it. Show the original meme as-is, right after the line it comments on, for a second or two, and get out. One well-timed meme on the right word beats ten random ones.

Before your first meme edit, read `docs/agents/memes.md`. It is in this repo, or in the vid install folder at `$(dirname $(dirname $(realpath $(which vid))))/docs/agents/memes.md`. It holds the timing numbers, the placement rules and the hard rules. `AGENTS.md` is the general manual for the edit loop.

## Ask first (one short message, only what you don't know)

- Who watches this, and on which platform? This decides which memes they'll recognise and how edgy is OK.
- How much humour: one or two beats, or a meme-heavy edit?
- Any no-go topics, brands or people? Is it fine to fetch from Imgflip, GIPHY (needs their key) or YouTube?

## Working method

The order matters: cut and transcribe first (`AGENTS.md` section 2), because memes are timed to the final timeline.

1. **Find the beats.**
   - Read the transcript text only (`jq -r .text media/<take>.transcript.json`), not the word list.
   - Mark the lines where a meme reference lands:
     - irony (saying things are fine while they aren't)
     - exaggeration
     - self-deprecation (admitting a fail or a bad habit)
     - a punchline, a reveal, a before/after contrast
   - For each beat, note the **punchline word**: the last word of the line, the one the joke turns on.
   - Leave the rest of the video alone.
2. **Find the meme.**
   - Run `vid meme find "<what the line means, in plain words>" [--tone self-deprecating|ironic|satirical|absurd|wholesome] --project <project>`.
   - Read `meaning` and `avoidWhen` before choosing; a wrong meme is worse than none.
   - Add `--kind reaction` or `--kind sound` to look only for reaction clips or sounds.
3. **Add it on the word.** Run `vid meme add <project> <format id> --word "<punchline word>"`. This:
   - fetches the original meme image (no text added) into `assets/memes/` and records it in `SOURCES.json`;
   - finds the word in the transcript and converts it to timeline time through the clips;
   - places the layer 0.05 s after the word, for 1.5 s, in a free region away from the face;
   - writes the layer into project.json and validates it, rolling back if validation fails.

   Variations:
   - **Word spoken more than once:** nothing is written. You get the occurrences with their context and a ready `--at` command for each; pick the one that carries the joke.
   - **Placement:** run `vid analyze <project>` once before adding memes, so they go into a real free region. Without it, vid uses a default upper-side box. `--box x,y,w,h` overrides both.
   - **Reaction GIF or clip:** `--kind reaction` lists GIPHY (if `GIPHY_API_KEY` is set) and YouTube candidates. Re-run with `--pick N` to download and place one.
   - **Sound only:** `--kind sound`, then `--pick N`. Sounds are trimmed and normalised to -16 LUFS and written as an audio track (volume 0.6, never ducked).
   - **Timing and length:** `--at <timeline seconds>` instead of `--word`; `--duration 0.8` to `2` for the length on screen.
4. **Optional sound on the cut.** The result's `next` suggests one, for example `vid meme add <project> "pop" --kind sound --at <same start>`. Use vine-boom or record-scratch for a harder hit. Use one sound per beat, at most.
5. **Check.**
   - Run the snapshot command from `next`: `vid snapshot <project> --at <start + 0.3>,<end - 0.2>`.
   - Open the PNGs. The meme should be recognisable, the face uncovered, and the image inside the safe zone and clear of the captions.
   - Then run `vid preview --from <t - 3> --to <t + 3>` and judge the timing at real speed. If the beat feels late, move `start` earlier by 0.07 to 0.13 s.
6. **Report** to the person:
   - every meme, clip and sound you used, and where each came from (`assets/memes/SOURCES.json`, plus `assets/giphy/CREDITS.json` for GIPHY);
   - the rights note: these are copyrighted works they reuse as commentary or parody at their own judgement;
   - GIPHY content needs "Powered by GIPHY" where the platform asks for it.

## Craft in one breath

- Show the meme as-is; the recognisable original is the joke.
- Keep it on screen 0.8 to 2 s, starting on the beat right after the punchline word.
- One meme per idea, at most about one every 8 to 10 s in a short.
- Never cover the face. Keep it in the safe zone (vertical: y 0.10 to 0.62, so it stays above the captions).
- Don't explain the joke with extra text.

## Rarely: a custom caption

`vid meme make <project> --template <id> --text "..." --text "..."` draws a caption onto a template. Use it only if the person asks for their own caption on a meme. The default is the original meme, unchanged. Freeze-frame jokes ("you're probably wondering how I got here") use `vid meme freeze <project> --at <t>` plus `vid meme add <project> record-scratch --at <t>`.

## Hard rules (details in docs/agents/memes.md)

- No punching down, no slurs, and no hateful, sexual or violent memes. Nothing about real private individuals. No political attacks unless the person explicitly asks.
- One meme per idea. Never explain the joke. Never stack two sound effects on one beat.
- Ask before using a cloud service or key the person hasn't approved. Never claim a meme "lands" without having snapshotted and previewed it.
