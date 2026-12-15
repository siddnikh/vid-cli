# Benchmark: an agent editing a video, with and without vid

We gave Claude Code the same footage and the same instructions twice:

- once in a folder with only ffmpeg and the usual command-line tools;
- once with vid installed.

Same model, headless, no human help. Every run of both setups produced a correct video. With vid the agent finished about **2.8x faster**, cost **21% less**, and its captions were about **3x larger** and easier to read.

![Bar chart: with vid, time to a finished video 3.3 min instead of 9.3 min, cost $1.16 instead of $1.46, 9.0k tokens written instead of 15.0k, 1.40 GB of memory instead of 1.59 GB](benchmark.svg)

| | Claude Code alone | Claude Code + vid |
|---|---|---|
| Runs | 4 | 3 |
| Time until the video is done (average) | 9.3 min | **3.3 min** |
| Time (median, less affected by one slow run) | 6.4 min | **2.4 min** |
| API cost per video | $1.46 | **$1.16** |
| Tokens the agent wrote | 15.0k | **9.0k** |
| Memory the agent used (peak) | 1.59 GB | **1.40 GB** |
| Quality checks passed | 32 of 32 | 24 of 24 |

## What the videos look like

Both setups made a correct video; the difference is in how it looks. This is the same moment from each:

![The same frame from both videos. Alone: captions are one small line covering 4% of the frame. With vid: two large lines with the spoken word highlighted in yellow, covering 12% of the frame](frames.png)

The test footage is generated, not filmed: the flat orange-and-blue figure stands in for a person, and the orange dot is the logo the agent was asked to place.

## The task

The agent gets four files:

- `greenscreen.mov`: 20 s, 1080x1920, synthetic speech with four long pauses;
- `bg.jpg`;
- a transparent `logo.png`;
- `music.wav`.

It also gets this prompt ([task.txt](task.txt)):

> Make a vertical 1080x1920 short and save it as out.mp4: remove the green screen and put bg.jpg behind me; cut out the long silent pauses; add captions a few words at a time in the lower part of the frame; show logo.png in the top-left corner from 2 s to 6 s, fading in and out; add music.wav quietly under my voice and lower it further while I'm talking. Work autonomously, check your own result, don't install anything globally.

With vid, the only differences are:

- `vid` is on the PATH;
- the `edit-video` skill is in the folder;
- a one-line `CLAUDE.md` points to `AGENTS.md`.

## What is measured

- **Time:** wall clock from start to the agent's final answer.
- **Cost and tokens:** as reported by Claude Code (`--output-format stream-json`). Tokens counts only the text the agent wrote.
- **Memory:** the most memory the agent process used (`/usr/bin/time -l`). It grows with how much the agent reads and keeps in context. It does not include ffmpeg.
- **Quality checks** ([check.ts](check.ts)), 8 per run:
  - right size;
  - audio present;
  - no green pixels left;
  - the person visible in every sampled frame;
  - logo visible at 3.5 s and gone by 7.5 s;
  - pauses cut (duration 13 to 16 s);
  - captions present.
- **Caption size:** the share of the frame the caption text covers, which is what the frames above show.

## What we fixed after watching agents use vid

Earlier versions of vid were already faster than working alone, but they cost more, because the agent took extra steps. The traces showed where those steps went:

1. **It measured the audio mix by hand.** About ten tool calls per run went into rendering stems and measuring ducking with ffmpeg and Python. `vid audio` now reports voice loudness, how far the music sits under the voice, and how deep it ducks, in about a second.
2. **It fought stray quote marks in captions.** Captions now drop stray quotes and brackets.
3. **It re-transcribed after spotting misheard words.** `vid transcribe` now lists uncertain words and suggests a larger model when there are many.
4. **It read the manual twice, then the source code.** The manual now says to read it once and use `vid schema` and `vid help`.
5. **Every command paid about 170 ms to load the text renderer.** It now loads only when a project has text.

The numbers above are from vid after these fixes. `results.json` also keeps the earlier runs (marked `vid-0.1`), which the chart leaves out.

## Caveats

- **Small samples:** 3 or 4 runs per setup. Agent runs vary a lot: one run without vid took 20 minutes and another under 4, which is why the median is shown too.
- **Machine:** Intel i7-8700B Mac mini (2018), no GPU. Other work was running during the runs without vid, which adds noise to their times.
- **One vid run (5.2 min) was slowed by a full disk.** The agent spent part of it freeing space. It is included in the averages.
- **Synthetic footage:** a generated green screen with flat shapes and `say` speech, not a real person.

## Run it yourself

You need macOS, ffmpeg, Bun, the `claude` CLI, and vid installed from this repository. Each run costs roughly $1 to $2 in API usage.

```sh
benchmarks/make-inputs.sh                  # footage into $BENCH_DIR (default $TMPDIR/vid-bench)
benchmarks/run.sh plain 1                  # Claude Code alone
benchmarks/run.sh vid 1                    # Claude Code + vid from this checkout
BENCH_DIR=... bun benchmarks/check.ts      # quality checks and numbers per run
bun benchmarks/report.ts                   # the chart, from results.json
BENCH_DIR=... bun benchmarks/frames.ts     # the side-by-side frames
```
