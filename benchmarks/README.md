# Benchmark: an agent editing a video, with and without vid

The same agent (Claude Code, headless, same model) gets the same footage and the same instructions, once in a folder with only ffmpeg and the usual command-line tools, and once with vid installed. The finished video is checked automatically.

![Benchmark results: time, output tokens, cost and peak memory for Claude Code alone, with vid 0.1.0, and with vid 0.2.0](benchmark.svg)

| | Claude Code alone | + vid 0.1.0 | + vid 0.2.0 |
|---|---|---|---|
| Runs | 4 | 4 | 3 |
| Time to finished video (average) | 9.3 min | 6.4 min | **3.3 min** |
| Time (median) | 6.4 min | 5.8 min | **2.4 min** |
| Output tokens written | 15.0k | 12.3k | **9.0k** |
| API cost per video | $1.46 | $1.69 | **$1.16** |
| Agent turns | 26 | 36 | 31 |
| Peak memory of the agent | 1.59 GB | 2.02 GB | **1.40 GB** |
| Caption block height (share of frame) | 3.8% | 11.4% | 11.7% |
| Quality checks passed | 32/32 | 32/32 | 24/24 |

Every run of every setup produced a correct video. The differences are in how long it took, what it cost, and how the result looks.

## The task

The agent gets `greenscreen.mov` (20 s, 1080x1920, synthetic speech with four long pauses), `bg.jpg`, a transparent `logo.png` and `music.wav`, and this prompt ([task.txt](task.txt)):

> Make a vertical 1080x1920 short and save it as out.mp4: remove the green screen and put bg.jpg behind me; cut out the long silent pauses; add captions a few words at a time in the lower part of the frame; show logo.png in the top-left corner from 2 s to 6 s, fading in and out; add music.wav quietly under my voice and lower it further while I'm talking. Work autonomously, check your own result, don't install anything globally.

With vid, the only differences are that `vid` is on the PATH, the `edit-video` skill is in the folder, and a one-line `CLAUDE.md` points to `AGENTS.md`.

## What is measured

- **Time:** wall clock from start to the agent's final answer.
- **Tokens and cost:** as reported by Claude Code (`--output-format stream-json`).
- **Peak memory:** maximum resident memory of the agent process (`/usr/bin/time -l`). This is Claude Code's own memory, which grows with how much it reads and holds in context; it does not include ffmpeg.
- **Quality checks** ([check.ts](check.ts)), 8 per run:
  - right size;
  - audio present;
  - no green pixels left;
  - person visible in every sampled frame;
  - logo visible at 3.5 s and gone by 7.5 s;
  - pauses cut (duration 13 to 16 s);
  - captions present.
- **Caption block height:** how much of the frame the caption text block covers. Plain runs drew one line of small text; vid draws one or two lines of large text.

![Frames from a plain run (top) and a vid run (bottom) at the same eight moments](frames.png)

## What we learned, and what changed between 0.1.0 and 0.2.0

The 0.1.0 runs were faster than plain Claude Code but cost more: the agent took more turns. The traces showed why:

1. **It measured the audio mix by hand.** About ten tool calls per run went into rendering stems and measuring ducking with ffmpeg and Python. 0.2.0 adds `vid audio`, which reports voice loudness, how far the music sits under the voice, and how deep it ducks, in about a second.
2. **It fought stray quote marks in captions.** The speech model wrapped some words in quotes, `replace` couldn't remove them, and the agent read vid's source code to find out why. Captions now drop stray quotes and brackets.
3. **It re-transcribed after spotting misheard words.** `vid transcribe` now lists uncertain words and suggests a larger model when there are many.
4. **It read the manual twice and then the source code for one field.** The manual now says to read it once and use `vid schema` and `vid help`.
5. **Every command paid about 170 ms to load the text renderer.** It now loads only when a project has text, so commands start in about 80 ms.

## Caveats

- **Small samples:** 3 or 4 runs per setup. Agent runs vary a lot; one plain run took 20 minutes and another under 4.
- **Machine:** Intel i7-8700B Mac mini (2018), no GPU. Other work was running during the 0.1.0 and plain runs, which adds noise to their times.
- **One 0.2.0 run (5.2 min) slowed by a full disk.** The machine's disk filled up during it; the agent spent part of the run freeing space and rendering in sections. It is included in the averages.
- **Synthetic footage:** a generated green screen with flat shapes and `say` speech, not a real person.

## Run it yourself

Needs macOS, ffmpeg, Bun, the `claude` CLI, and vid installed from this repository. Each run costs roughly $1 to $2 in API usage.

```sh
benchmarks/make-inputs.sh                  # footage into $BENCH_DIR (default $TMPDIR/vid-bench)
benchmarks/run.sh plain 1                  # Claude Code alone
benchmarks/run.sh vid 1                    # Claude Code + vid from this checkout
BENCH_DIR=... bun benchmarks/check.ts      # quality checks and numbers per run
bun benchmarks/report.ts                   # charts from results.json
```

To benchmark 0.1.0, check out the `v0.1.0` tag first.
