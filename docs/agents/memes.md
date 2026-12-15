# Memes, reactions and comedic sound in vid

This is the craft guide behind the `meme-editor` skill. The skill gives the working method; this file explains why, gives the numbers, and sets the rules.

The main job is **inserting recognisable existing memes** at the right moment. That means the original meme image as everyone knows it, a reaction GIF or short clip, or a meme sound. The recognisable original is the joke, so show it as-is. Writing your own caption onto a template is a rare extra for when the person asks for it.

## The method

1. **Find the beats.** Read the transcript text (`jq -r .text media/<take>.transcript.json`) and mark the lines where a meme reference lands:
   - irony: "it's totally fine" while it isn't
   - exaggeration
   - self-deprecation: admitting a fail or a bad habit
   - a punchline, a reveal, a before/after contrast

   Note the punchline word of each beat. That is usually the last word of the line, the one the joke turns on.
2. **Find the meme** with `vid meme find "<what the line means>"`. Pick by `meaning`, and read `avoidWhen`.
3. **Add it on the word** with `vid meme add <project> <id> --word "<punchline word>"`.
4. **Snapshot to check** with the `next` command it prints, then preview the moment at real speed.

## The commands

| Command | What it does |
|---|---|
| `vid meme find "<the joke>" [--tone t] [--kind template\|reaction\|sound] [--count 5] [--project p] [--refs]` | Ranks the built-in library of 236 memes (`src/lib/memes/formats.json`: 173 meme images, 30 reactions, 33 sounds) by how well they fit what you want to say. Each result has `meaning`, `useWhen`, `avoidWhen`, `timing` and a ready `next` command, `vid meme add` first. `--refs` adds `imageUrl` (the blank Imgflip original), `reference` (its Know Your Meme page, where one was checked) and `searchQueries`, so you can look the meme up before using it. |
| `vid meme add <project> <id\|name\|query> (--word "<word>" \| --at <t>) [--kind image\|reaction\|sound] [--duration 1.5] [--box x,y,w,h] [--pick N] [--name n]` | Puts the meme into the video. See below. |
| `vid meme clip <project> "<query>" [--kind reaction\|sound] [--pick N --from t --to t]` | Only downloads, and lists or fetches clips without placing them. Lists GIPHY candidates (reactions, if `GIPHY_API_KEY` is set) and YouTube candidates. Sounds become short WAVs in `assets/memes/sfx/`, leading silence trimmed, normalised to -16 LUFS. |
| `vid meme freeze <project> --at <t> [--zoom 1.3] [--focus x,y] [--look none\|sepia\|mono]` | Saves the rendered frame at `t` as a full-canvas PNG, optionally cropped in, for freeze-frame jokes. |
| `vid meme templates "<query>"` and `vid meme make <project> --template <id> --text "..." --text "..."` | Rare: search Imgflip's live top 100 templates and draw your own caption on one. Only when the person asks for a custom caption (see the end of this file). Most library memes sit outside the top 100: find them with `vid meme find --kind template`; `vid meme add` and `make --template <format id>` use their stored image URL. |
| `vid youtube clip <project> <url> --from --to --audio-only [--loudness -16] [--trim-silence]` | The general YouTube tool, for sounds you found yourself. |

### What `vid meme add` does

**Resolve the meme.** The second argument can be:
- a format id (`this-is-fine`);
- a name (`"Distracted Boyfriend"`);
- a plain-words query (`"my laptop is overheating"`), which goes through `find`.

The kind comes from the format: image memes become image layers, reactions are searched as clips, and sounds become audio tracks. `--kind` overrides it. For example, `this-is-fine --kind reaction` looks for the animated GIF instead of the still.

**Fetch the original.**
- Image memes are downloaded from Imgflip's blank template URL, byte for byte with no text added, into `assets/memes/<id>.<ext>`.
- Reactions and sounds use the same search and download as `meme clip`. Without `--pick`, nothing is written: you get the candidates and a ready command with `--pick 1`.
- Every file is recorded in `assets/memes/SOURCES.json`.

**Time it.**
- `--word` finds the word in the subject's transcript and converts it to timeline time through `clips` (method below).
- The meme starts 0.05 s after the word ends. A phrase works too: `--word "on fire"`.
- If the word is spoken more than once, nothing is written. You get every occurrence with its context and a ready `--at` command; pick the one that carries the joke.
- A word that only appears in cut parts is an error.
- `--at` takes timeline seconds directly.

**Place it.**
- If `vid analyze` has run, its cached `freeRegions` are used. They are intersected with the safe zone, and the largest fit wins.
- Otherwise a default upper-side box is used: upper left in vertical, upper right in horizontal.
- The box keeps the image's aspect. Vertical boxes stay between y 0.10 and 0.62, above the captions, and at most 0.6 wide.
- `--box` overrides all of this.

**Write it.**
- Image and reaction layers get `fadeIn` and `fadeOut` 0.15, `fit: "contain"`, a unique id (`meme-<id>`, `meme-<id>-2`, ...) and a slot just under any captions layers.
- Reaction clips from GIPHY loop only if they are shorter than the duration. YouTube reactions keep their audio at volume 0.8.
- Sounds become an `audio` entry with `volume` 0.6 and no `duck`.
- The project is validated straight away. On failure project.json is restored and the error is returned.
- The result contains the written layer, a snapshot command, and a suggested sound on the cut.

## What vid can and cannot do (be honest about it)

- **Can:**
  - original meme images as image layers;
  - reaction GIFs and clips as video layers, with or without their audio;
  - sound effects as audio tracks;
  - full-canvas freeze stills with a static zoom crop and a sepia or mono look;
  - text callouts;
  - captioned templates, if asked.
- **Cannot yet:**
  - animated zooms (slow zoom, a punch-in that moves), speed ramps, or actually pausing the speaker. project.json has no keyframes, and the subject layer plays continuously.
  - A freeze is a still laid over the video while the voice keeps going underneath. That matches the "you're probably wondering how I got here" meme, where the narration continues over the freeze.
  - To really pause the speech, split the subject's `clips` around the moment. That changes the timeline, so do it before placing anything else.
- **Punch-in workaround:** hold `vid meme freeze --zoom 1.3 --focus <face x>,<face y>` for 0.5 to 1 s. That gives a hard-cut punch-in on a frozen frame. Take the face position from `vid analyze` (`canvas.union`, `canvas.headTop`). Don't promise a moving zoom.

## Comedic timing

- **Land on the beat after the punchline word.** The meme, reaction or sound starts 0 to 0.15 s after the punchline word *ends*. `--word` does this for you (0.05 s).
  - Earlier spoils the joke.
  - More than about 0.3 s later feels like a lag.
- **Short.** Keep a meme image or reaction on screen for 0.8 to 2 s (`--duration`; 1.5 s default for images, 1.2 s for reactions). Sounds are usually 0.5 to 2 s. Get out before the next point starts.
- **Quick fades.** 0.15 s in and out keeps the snap without a hard flash; go to 0 to 0.1 s for an even harder cut.
- **Freeze frame and record scratch:**
  - at the awkward moment, put a `vid meme freeze` still over the canvas from `t` for 1 to 2.5 s;
  - add `vid meme add <project> record-scratch --at <t>`;
  - optionally add a text layer ("yep, that's me");
  - then cut back to the speaker.
- **"To be continued":** freeze with `--look sepia` on the beat just before the disaster, and end the video or section there. The original music is copyrighted; don't fetch it unless the person has the rights.
- **Silence is a tool.** The beat before a punchline sells it, so don't fill it with sound effects. If `cuts` removed a pause the joke needs, restore it by editing `clips`.
- **Check the timing at real speed** with `vid preview --from <t-3> --to <t+3>`. Nudge by 2 to 4 frames (0.07 to 0.13 s at 30 fps), not by seconds.

### Transcript time to timeline time

`vid meme add --word` does this for you. To place something else at a word by hand: words in `media/<take>.transcript.json` are in source seconds.

1. Find it: `jq -r '.words[] | select(.text | test("deadline"; "i")) | "\(.start) \(.end) \(.text)"' media/take1.transcript.json`
2. Find the clip in the subject's `clips` whose `in`..`out` contains the word.
3. Timeline time = sum of `out - in` of all earlier clips + (word time - this clip's `in`) + the subject's `start` (usually 0).

Example: clips `[{in: 1.2, out: 14.8}, {in: 17.0, out: 31.5}]`, punchline word ends at 19.4 s. Then 13.6 + (19.4 - 17.0) + 0 = 16.0 s on the timeline. A word that falls outside every clip was cut and can't be used.

## Picking the right meme

- **Show it as-is.** The joke is the viewer recognising the meme and connecting it to what was just said, so the original image does the work. Don't add text that restates it, and no voice-over "like that meme".
- **One meme per idea, and not too many.** In a short, use at most about one meme every 8 to 10 s. Two or three beats in a 60-second short is plenty; go further only if the person asked for a meme-heavy edit. `vid meme add` warns when another meme is within 8 s.
- **Match the audience and the platform.**
  - TikTok and Reels viewers know current formats and sounds.
  - LinkedIn and YouTube tutorial viewers respond better to evergreen memes (Drake, This Is Fine, Distracted Boyfriend, Surprised Pikachu) and lighter sound use.
  - Ask if unsure.
- **Freshness vs recognisability.**
  - A meme only works if the viewer instantly recognises it. Evergreen memes are safe.
  - A trending meme is funnier only while it is trending, and vid's library can't know what trended this week. If the person mentions a current trend, search for it (`vid meme add <project> "<trend>" --kind reaction`) rather than guessing.
  - Dead formats (rage comics, or "one does not simply" for a young audience) read as dated, which only works if being dated is the joke.
- **Read `avoidWhen`.** Several memes carry baggage:
  - Distracted Boyfriend implies cheating.
  - Mother Ignoring Kid shows a child in danger.
  - Always Has Been shows a gun.
  - Bonk has a "horny jail" origin.
- **Still, GIF or sound?**
  - A still is the clearest reference.
  - A reaction GIF adds motion, which helps in a static stretch.
  - A sound alone keeps the frame clean and works best on a stare into the camera.
  - A still plus a short sound on the cut is the classic combination.

## Placement

- **Never cover the face.** Run `vid analyze` once so `meme add` can use the real free regions. The head is the top 30% of `canvas.union`.
- **Vertical safe zone:** x 0.06 to 0.94, y 0.10 to 0.62 for memes. That keeps them below the top bar, above the captions (y 0.65 to 0.75) and the app UI.
- **Big enough to recognise:** at least about 0.35 of the canvas width in a vertical video. If there is no room beside the head, shrink the subject box for that stretch, or put the meme above the head.
- **Snapshot every meme** at `start + 0.3` and check it at phone size.

## Irony, satire and self-deprecation

- **Self-deprecating** humour (laughing at your own mistakes, habits or work) is the safest and usually the most likeable choice for a creator talking about their own product or work. It builds trust: "here's how I broke production" invites the viewer in.
- **Ironic** humour says the opposite of what's meant (This Is Fine, an airhorn for a tiny win). It works when the viewer clearly sees the gap between what's shown and what's true; if they might take it literally, it backfires.
- **Satire** mocks an idea, a habit or an industry convention (buzzwords, hype cycles, corporate meetings). Aim it at ideas and systems, never at a person or a group of people. When a creator satirises competitors, it reads as bitter; satirise the problem instead.
- When a creator presents their own product: self-deprecation about the struggle, irony about the old painful way, satire of the industry's habits. Never mock customers or the audience.

## Sound design

- Sound effects sit under the voice: `volume` 0.5 to 0.8 relative to the voice (0.3 to 0.5 for piercing sounds: airhorn, metal pipe, bruh). They are normalised to -16 LUFS, a little quieter than voice cleaned to -14.
- **Never `duck` sound effects.** Ducking is for music under speech; a ducked sound effect disappears exactly when it matters.
- Start the sound on the same frame as the visual it belongs to. One sound per beat; don't layer a vine boom on a record scratch.
- If music is playing, the comedic beat often works better with the music cut for that second. You can't mute it mid-track in project.json today; instead, split the music into two `audio` entries (`end` and a second entry with `start`/`in`).
- Video layers are muted by default (`volume` 0). `vid meme add` keeps a YouTube reaction's own audio at 0.8. Set it to 0 when you add a separate sound effect instead.
- `vid meme add <project> <sound> --kind sound --at <t>` writes `{ "id": "sfx-...", "src": "assets/memes/sfx/...wav", "start": t, "volume": 0.6 }`. Use `--volume` to change it.

## Hard rules

- **No punching down.** Never target people for who they are (race, ethnicity, religion, gender, sexuality, disability, body, class, age) or for being less powerful than the speaker. Aim at ideas, habits, tools and the speaker themself.
- **No slurs, no hateful, sexual or violent memes,** including ironic use. Skip formats whose image itself is violent or sexual for audiences that may read them that way.
- **Nothing about real private individuals.** Many meme images show real people who became memes involuntarily; use the format as a format, never attach claims about the person in it. Never make memes about the person's colleagues, customers, exes or other private people.
- **No political attacks** on real politicians, parties or causes unless the person explicitly asks for that, and even then no misinformation.
- **No real tragedies.** Disasters, deaths, illness and accidents are never punchlines (This Is Fine and Coffin Dance carry warnings for this reason).
- **Respect rights.** Meme images, GIFs and clips are copyrighted by their owners. Using them in commentary or parody may be allowed in some places and not others; that is the person's judgement for their platform and country, so tell them. GIPHY content needs "Powered by GIPHY" where the platform or GIPHY's terms require it. Downloading from YouTube may break YouTube's Terms of Service. Copyrighted music cues (the Curb theme, "Roundabout", "Astronomia") often trigger platform copyright claims.
- **Always tell the person** what you used and from where: list each meme, clip and sound with its source from `assets/memes/SOURCES.json` (and `assets/giphy/CREDITS.json`), and say which ones carry rights risk.
- **Services:** Imgflip's template list needs no key. GIPHY needs the person's own key and their OK. YouTube searches and downloads run through yt-dlp on their machine. Ask before the first use of each in a session.

## Rarely: a custom caption (`vid meme make`)

Only when the person asks for their own caption on a meme. The default is always the original, unchanged.

- `vid meme make <project> --template <id|name|image path> --text "box 1" --text "box 2" [--style classic|modern]`
  - One `--text` per `captionPattern` entry from `vid meme find`, in order.
  - `classic` is white Impact with a black outline. `modern` is a white caption bar above the image.
- It saves `assets/memes/<name>.png`. Place it yourself as an image layer, and give it 2 to 3.5 s on screen so every box can be read.
- Writing the text:
  - Keep it to 2 to 6 words per box, specific, with the twist in the last box.
  - Lift phrases from the transcript.
  - Follow the format's grammar: Drake boxes are options; Distracted Boyfriend boxes are labels.
