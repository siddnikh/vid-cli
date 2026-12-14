import { requireKey } from "../config";
import type { TranscribeProvider, Word } from "../transcript";
import { VidError } from "../utils";
import { audioMime, baseUrl, requestJson } from "./http";

type DgWord = { word: string; punctuated_word?: string; start: number; end: number; confidence?: number; speaker?: number };

const provider: TranscribeProvider = {
  name: "deepgram",
  description: "Deepgram nova-3 (cloud, fast, smart formatting)",
  envKey: "DEEPGRAM_API_KEY",
  local: false,
  async transcribe(audioPath, opts) {
    const key = requireKey("DEEPGRAM_API_KEY", "Deepgram");
    const model = opts.model ?? "nova-3";
    const params = new URLSearchParams({ model, smart_format: "true", punctuate: "true" });
    if (opts.language) params.set("language", opts.language);
    if (opts.prompt) for (const term of opts.prompt.split(",")) if (term.trim()) params.append("keyterm", term.trim());
    const data = await requestJson("Deepgram", "DEEPGRAM_API_KEY", `${baseUrl("VID_DEEPGRAM_BASE_URL", "https://api.deepgram.com")}/v1/listen?${params}`, {
      method: "POST",
      headers: { Authorization: `Token ${key}`, "Content-Type": audioMime(audioPath) },
      body: Bun.file(audioPath),
    });
    const alt = data.results?.channels?.[0]?.alternatives?.[0];
    if (!alt || !Array.isArray(alt.words)) throw new VidError("Deepgram returned no words", "check that the audio contains speech");
    const words: Word[] = alt.words.map((w: DgWord) => ({
      text: w.punctuated_word ?? w.word,
      start: w.start,
      end: w.end,
      confidence: w.confidence,
      speaker: w.speaker === undefined ? undefined : String(w.speaker),
    }));
    return { model, language: opts.language ?? data.results?.channels?.[0]?.detected_language, text: alt.transcript ?? "", words, duration: data.metadata?.duration };
  },
};

export default provider;
