import pkg from "../../package.json";
import type { Command } from "../lib/command";

export default {
  usage: "vid version",
  summary: "print the vid version",
  async run() {
    return { version: (pkg as { version?: string }).version ?? "0.0.0" };
  },
} satisfies Command;
