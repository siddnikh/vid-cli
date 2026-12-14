# Contributing

Issues and pull requests are welcome at [github.com/siddnikh/vid-cli](https://github.com/siddnikh/vid-cli).

## Setup

You need macOS (Linux is not tested yet), [Bun](https://bun.sh) 1.3 or newer and [ffmpeg](https://ffmpeg.org) (`brew install ffmpeg`).

```sh
git clone https://github.com/siddnikh/vid-cli.git
cd vid-cli
bun install
bun src/cli.ts doctor
```

## Before opening a pull request

```sh
bun run typecheck        # strict TypeScript
bun run test:e2e         # generates green screen footage, runs every command, checks output pixels
bun scripts/test-mcp.ts  # starts `vid mcp` and calls its tools through an MCP client
```

## Conventions

- Every command prints exactly one JSON object: `{"ok": true, ...}` or `{"ok": false, "error": "...", "hint": "..."}`. Add a `hint` or `next` field whenever it tells an agent what to do next.
- New commands go in `src/commands/<name>.ts` and export a `Command` (see `src/lib/command.ts` and `src/commands/version.ts`). The file name becomes the command name. Add a matching tool in `src/mcp.ts` if it takes flags.
- Changes to the project format go in `src/lib/schema.ts`; regenerate `schema/project.schema.json` with `bun src/cli.ts schema`, and update `AGENTS.md`, which is the manual agents read.
- Use Bun APIs and bun for everything (no npm, npx or pnpm).
- Keep comments for non-obvious reasons only.
