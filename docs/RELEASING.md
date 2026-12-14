# Releasing vid

A release is one tag. Pushing `vX.Y.Z` runs `.github/workflows/release.yml`, which:

1. checks that the tag matches the version in `package.json`;
2. installs ffmpeg and Bun, then runs the typecheck, the end-to-end test and `scripts/release-check.ts`;
3. publishes `@siddnikh/vid` to npm with provenance;
4. creates the GitHub release, using that version's CHANGELOG section as the notes;
5. updates the Homebrew formula in `siddnikh/homebrew-vid`.

## One-time setup

### npm

1. The `@siddnikh` scope needs the npm user `siddnikh`, or an npm organisation named `siddnikh` that you belong to. If the name is taken, change `name` in `package.json` and in the workflow's `PACKAGE` variable first.
2. Log in and turn on two-factor authentication:

   ```sh
   npm login
   npm whoami          # must print siddnikh (or you must be a member of the siddnikh org)
   ```

   Turn on 2FA at npmjs.com, under Account, then Two-Factor Authentication.
3. Create a publish token. Go to npmjs.com, then Access Tokens, then Generate New Token, then Granular Access Token.
   - Packages and scopes: Read and write, on all packages. `@siddnikh/vid` does not exist until the first publish.
   - Tick "Bypass two-factor authentication", so CI can publish without a one-time code.
   - Expiry: the longest the site allows. Write down the date. Publishing fails after it.
4. Add the token to the repo as a secret. `gh` asks you to paste it, so it never lands in your shell history.

   ```sh
   gh secret set NPM_TOKEN --repo siddnikh/vid-cli
   ```

After the first publish you can switch to npm trusted publishing, which needs no token. On the package's settings page on npmjs.com, add the GitHub repo `siddnikh/vid-cli` with the workflow `release.yml`. Then delete the `NPM_TOKEN` secret.

### Homebrew tap

1. Create the tap repo. It must be public and named `homebrew-vid`.

   ```sh
   gh repo create siddnikh/homebrew-vid --public --add-readme --description "Homebrew tap for vid"
   ```

2. Replace its README with `packaging/homebrew/README.md`:

   ```sh
   gh repo clone siddnikh/homebrew-vid /tmp/homebrew-vid
   cp packaging/homebrew/README.md /tmp/homebrew-vid/README.md
   git -C /tmp/homebrew-vid commit -am "README" && git -C /tmp/homebrew-vid push
   ```

3. Create a fine-grained personal access token at github.com, under Settings, then Developer settings, then Fine-grained tokens.
   - Repository access: only `siddnikh/homebrew-vid`.
   - Permissions: Contents, Read and write.
4. Add it to vid-cli as a secret:

   ```sh
   gh secret set HOMEBREW_TAP_TOKEN --repo siddnikh/vid-cli
   ```

Without this secret the release still publishes to npm and GitHub. The run then shows a notice that the tap was skipped.

## Each release

1. Bump the version in `package.json`, for example to `0.2.0`.
2. In `CHANGELOG.md`, the top entry must be that version with today's date: `## [0.2.0] - 2026-12-15`. Replace "Unreleased" with the date.
3. Run the checks locally:

   ```sh
   bun run typecheck
   bun run test:e2e
   bun scripts/release-check.ts
   ```

   `release-check` must print `"ok": true` and no warnings.
4. Commit and push to `main`:

   ```sh
   git commit -am "Release 0.2.0"
   git push
   ```

5. Tag and push the tag:

   ```sh
   git tag v0.2.0 && git push --tags
   ```

The tag must equal the `package.json` version with a `v` in front. Otherwise the workflow stops before publishing.

## After the release

1. Watch the run: `gh run watch --repo siddnikh/vid-cli`. Every step should be green, or "skipped" with a notice for the tap.
2. npm: `npm view @siddnikh/vid version` prints the new version. The package page on npmjs.com shows a provenance badge.
3. GitHub: `gh release view v0.2.0 --repo siddnikh/vid-cli` shows the CHANGELOG notes.
4. A fresh install works:

   ```sh
   bun add -g @siddnikh/vid && vid version && vid doctor
   ```

5. Homebrew:

   ```sh
   brew update
   brew install siddnikh/vid/vid    # or: brew upgrade vid
   brew test vid
   vid version
   ```

## If something fails

- **Failed before "Publish to npm":** nothing was published. Fix the problem, then move the tag: `git tag -f v0.2.0 && git push -f origin v0.2.0`.
- **Failed after publishing:** npm never accepts the same version twice. Fix the problem, then re-run the failed job with `gh run rerun --failed`. The publish step skips a version that is already on npm, and the release step updates an existing release.
- **A bad version is on npm:** deprecate it with `npm deprecate @siddnikh/vid@0.2.0 "use 0.2.1"`, then release a new patch version. Unpublishing is limited and breaks installs.
- **The tap step 404s on the tarball:** the registry can be slow. Re-run the failed job.
