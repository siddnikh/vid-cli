import type { Command } from "../lib/command";

export default {
  usage: "vid mcp",
  summary: "run vid as an MCP server over stdio (for Claude Desktop, Cursor and other MCP clients)",
  async run() {
    const { serve } = await import("../mcp");
    await serve();
    return new Promise<never>(() => {});
  },
} satisfies Command;
