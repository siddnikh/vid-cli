import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_DIR } from "../config";
import type { TranscribeProvider, Word } from "../transcript";
import { run, VidError } from "../utils";

type CustomWord = { text?: string; word?: string; start: number; end: number; confidence?: number; speaker?: string };

export function customProvider(name: string, spec: { command: string[]; description?: string }): TranscribeProvider {
  const configFile = join(CONFIG_DIR, "config.json");
  return {
    name,
    description: spec.description ?? `custom command: ${spec.command.join(" ")}`,
    local: true,
    async transcribe(audioPath, opts) {
      if (!Array.isArray(spec.command) || !spec.command.length)
        throw new VidError(`transcribe.providers.${name}.command must be a non-empty array`, `fix ${configFile}`);
      const work = mkdtempSync(join(tmpdir(), "vid-custom-"));
      try {
        const out = join(work, "transcript.json");
        const vars: Record<string, string> = { audio: audioPath, out, language: opts.language ?? "", model: opts.model ?? "" };
        const cmd = spec.command.map((a) => a.replace(/\{(audio|out|language|model)\}/g, (_, k: string) => vars[k]!));
        let res;
        try {
          res = await run(cmd);
        } catch (e) {
          throw new VidError(`could not start ${cmd[0]}: ${(e as Error).message}`, `check transcribe.providers.${name}.command in ${configFile}`);
        }
        if (res.code !== 0) {
          const tail = res.stderr.trim().split("\n").slice(-6).join("\n");
          throw new VidError(`${name} exited with code ${res.code}:\n${tail}`, `run the command by hand to debug: ${cmd.join(" ")}`);
        }
        const raw = existsSync(out) ? readFileSync(out, "utf8") : res.stdout.toString();
        let data: { words?: CustomWord[]; text?: string; language?: string; duration?: number; model?: string };
        try {
          data = JSON.parse(raw);
        } catch {
          throw new VidError(`${name} did not produce JSON`, 'write {"words":[{"text":"hi","start":0.1,"end":0.4}]} (seconds) to {out} or stdout');
        }
        if (!Array.isArray(data.words))
          throw new VidError(`${name} output has no "words" array`, 'expected {"words":[{"text":"hi","start":0.1,"end":0.4}]} with times in seconds');
        const words: Word[] = data.words.map((w) => ({
          text: w.text ?? w.word ?? "",
          start: Number(w.start),
          end: Number(w.end),
          confidence: w.confidence,
          speaker: w.speaker,
        }));
        return { model: data.model ?? opts.model, language: data.language ?? opts.language, text: data.text ?? "", words, duration: data.duration };
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    },
  };
}
