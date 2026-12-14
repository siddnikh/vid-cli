# Homebrew tap for vid

This folder is the source for the tap repo [siddnikh/homebrew-vid](https://github.com/siddnikh/homebrew-vid).

## Install

```sh
brew install siddnikh/vid/vid
vid doctor
```

That one command taps the repo and installs `vid` with its dependencies, `bun` and `ffmpeg`. Homebrew 7 asks you once to confirm that it should trust a formula you name in full like this. Answer yes. If Homebrew refuses with "untrusted tap", run `brew trust siddnikh/vid` and try again.

## What goes in the tap repo

```
homebrew-vid/
  README.md          a copy of this file
  Formula/vid.rb     written by the release workflow
```

You only create the repo and copy this README once. After that you never edit the tap by hand.

## How it is updated

On every `v*` tag, `.github/workflows/release.yml` in vid-cli:

1. publishes `@siddnikh/vid` to npm;
2. downloads the published tarball and computes its sha256;
3. copies `packaging/homebrew/vid.rb` to `Formula/vid.rb` in the tap, fills in `url` and `sha256`, and pushes.

The push uses the `HOMEBREW_TAP_TOKEN` secret. If the secret is missing, the step is skipped and the run shows a notice.

## How the formula works

- It downloads the npm tarball, which is the same file `npm install -g @siddnikh/vid` uses.
- It runs `bun install --production` to fetch the runtime dependencies, including the prebuilt `@napi-rs/canvas` binary.
- It installs the package into `libexec` and writes a `vid` wrapper in `bin` that puts `bun` and `ffmpeg` on `PATH`.
- `brew test vid` runs `vid version` and `vid doctor`.

## Checking a change to the formula

Run these from the vid-cli repo. They install nothing.

```sh
brew style packaging/homebrew/vid.rb
```

To audit it, copy it into a scratch tap and remove the tap afterwards:

```sh
brew tap-new --no-git local/vidcheck
cp packaging/homebrew/vid.rb "$(brew --repository local/vidcheck)/Formula/vid.rb"
brew trust --formula local/vidcheck/vid
brew audit --strict --formula local/vidcheck/vid
brew untrust --formula local/vidcheck/vid
brew untap local/vidcheck
```
