import { basename, extname, join } from "node:path";

export type Word = { text: string; start: number; end: number; confidence?: number; speaker?: string };

export type Transcript = {
  provider: string;
  model?: string;
  language?: string;
  duration: number;
  text: string;
  words: Word[];
  createdAt: string;
  seconds: number;
};

export type ProviderResult = Omit<Transcript, "provider" | "createdAt" | "seconds" | "duration"> & { duration?: number };

export type TranscribeOptions = { language?: string; model?: string; prompt?: string };

export type TranscribeProvider = {
  name: string;
  description: string;
  envKey?: string;
  local: boolean;
  transcribe(audioPath: string, opts: TranscribeOptions): Promise<ProviderResult>;
};

export function transcriptPath(projectDir: string, mediaSrc: string) {
  return join(projectDir, "media", `${basename(mediaSrc, extname(mediaSrc))}.transcript.json`);
}

export async function loadTranscript(projectDir: string, mediaSrc: string): Promise<Transcript | undefined> {
  const f = Bun.file(transcriptPath(projectDir, mediaSrc));
  return (await f.exists()) ? f.json() : undefined;
}

export function toTimeline(words: Word[], clips: { in: number; out: number }[], start: number): Word[] {
  const out: Word[] = [];
  let offset = start;
  for (const c of clips) {
    for (const w of words) {
      const mid = (w.start + w.end) / 2;
      if (mid < c.in || mid >= c.out) continue;
      out.push({ ...w, start: offset + Math.max(0, w.start - c.in), end: offset + Math.min(c.out, w.end) - c.in });
    }
    offset += c.out - c.in;
  }
  return out;
}
