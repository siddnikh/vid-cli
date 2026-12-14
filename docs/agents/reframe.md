# Reframing ordinary footage: `vid reframe`

`vid reframe` turns footage shot for one aspect into another, for example a 16:9 podcast or interview into a 9:16 Short. Use it for ordinary footage: podcasts, talking heads, interviews, screen recordings, b-roll. It is not for the green screen subject; that goes through `vid new --subject` and keying.

```
vid reframe <project> <file> [--to vertical|horizontal|square] [--mode track|center|blur|split]
            [--name n] [--from t --to-time t] [--smooth 0.5] [--fallback center|blur]
            [--scene-threshold 10] [--force]
```

`<file>` is a path on disk or a path inside the project (`assets/youtube/clip.mp4`). The output is `media/<name>.mov`, normalised like `vid ingest` (constant frame rate, H.264, PCM audio, HDR converted, rotation applied) at 1080x1920 (vertical), 1080x1080 (square) or 1920x1080 (horizontal). Next to it, `media/<name>.reframe.json` records the shots, each shot's look, the per-frame camera path and the raw face detections. The default name is `<file>-<target>`. An existing output is never overwritten without `--force`.

The result is a normal clip. Use it as a `video` layer, and set `"volume": 1, "loop": false`, because video layers are silent and looping by default. The command's `next` field has a paste-ready layer.

## Pick a mode

| Mode | What it does | Use it for |
|---|---|---|
| `track` (default) | Finds faces 5 times a second, splits the clip into shots at hard cuts, and moves a virtual camera smoothly to keep the speaker framed with their eyes near the upper third. | Talking heads, interviews, podcasts with one camera per person, handheld footage. |
| `center` | Static centre crop. No detection, so it's the fastest. | Footage where the action is already centred, or a quick draft. |
| `blur` | The whole frame, fitted, over a blurred and darkened copy of itself. Nothing is cropped away. | Screen recordings, slides, wide b-roll, group shots, and anything where cropping would lose information. |
| `split` | Two people in one wide shot are stacked top and bottom, each in their own tracked panel. Vertical output only. Shots without two people visible fall back to `track`. | Two-person podcasts filmed in a single wide shot. |

How `track` behaves:

- **Several faces in a shot.** If two faces fit in the crop together, both are framed (look `group`). Otherwise the camera follows one person. It prefers the larger face and the one whose mouth is moving, and only switches after the other person has clearly dominated for about a second. Treat this speaker choice as a heuristic, not real speaker detection.
- **No faces in a shot.** If faces appear in under 20% of the shot's samples, the shot uses `--fallback` (`center` by default, `blur` to keep the whole frame).
- **`--smooth` (0 to 1, default 0.5).** Higher values give a wider dead zone (small movements don't move the camera), slower and gentler pans, and a lower top speed. Use `0.2` for someone who moves a lot and `0.8` for a calm, locked-off look.
- **Hard cuts.** The camera resets at every hard cut and never pans across one. Cuts closer than 0.5 s are merged. If a real cut is missed, lower `--scene-threshold` (try 6). If flashes or fast motion split shots, raise it (try 15).

## Check the result

1. Read the JSON first:
   - `detection.coverage` is the share of sampled frames with a face. Below about 0.8, check carefully.
   - `looks` counts shots per look.
   - `shotList[].eyeLine` is where the eyes sit as a fraction of the frame height; about 0.3 to 0.4 is good.
   - `warnings` lists shots that fell back.
2. Snapshot the output at the start, the middle, the end, and just after each cut (`shots` in the sidecar), then open the images:
   `ffmpeg -ss 4 -i media/<name>.mov -frames:v 1 /tmp/f4.jpg`
   Once the clip is a layer, `vid snapshot <project> --at ...` works too.
3. To see why the camera did something, look at the camera path: `jq -c '.shots' media/<name>.reframe.json`, and `jq '.camera.x[0:300:30]'` for the crop's left edge (in source pixels) every second.
4. If the camera follows the wrong person, cut the clip into sections with `--from/--to-time` and reframe each section, or use `split` or `blur` for that part.

## Speed

Detection uses OpenCV's YuNet face detector (a 227 KB model, downloaded once to `~/.cache/vid/models` and checked against a pinned SHA-256). It runs through `uv` on the CPU. The first run installs `opencv-python-headless`, which takes about 30 s once. Detection is not the bottleneck: on the i7-8700B it measured about 50 to 90 sampled frames per second, or 10 to 18x realtime at 5 samples per second, while the machine was heavily loaded. All of the following happen in a single ffmpeg decode:

- frame sampling for detection
- scene-cut detection
- one encode, with the camera moves sent as per-frame `sendcmd` crop commands

On a loaded machine, a 16 s 1080p clip took about 4 s to analyse and 9 s to render.

## Known limits

- **Faces only.** A person seen from behind or in profile far from the camera, or a body with no visible face, isn't detected. Those shots fall back. There is no body or pose detector.
- **No zoom.** The crop is always the largest window of the target aspect. For 16:9 to 9:16, that's the full height, so the camera only moves sideways and the eyes stay wherever they are in the source. Eye placement at the upper third only applies when there's vertical room (vertical source to square or horizontal, and the `split` panels).
- **Split panels.** Each panel is about 3.5x the face height, so when two people sit close together, a strip of the other person can show at a panel's edge. Use `track` for those shots.
- **Fixed size per run.** The crop size and the split panel size are fixed for the whole run; only their position moves.
- **Crossfades.** Soft transitions (crossfades, fades from black) are often not detected as cuts. The camera then pans through them instead of jumping.
- **Upscaling.** A 1080p source cropped to 9:16 is upscaled about 1.8x, and a 720p source about 2.7x. Expect softness on low-resolution sources.
- **MediaPipe.** It was considered and rejected because current releases ship no Intel-Mac wheels.
