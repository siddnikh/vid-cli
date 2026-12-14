import { requireKey } from "../config";
import type { TranscribeProvider, Word } from "../transcript";
import { VidError } from "../utils";
import { audioBlob, baseUrl, requestJson } from "./http";

type ElWord = { text: string; type: string; start: number | null; end: number | null; logprob?: number; speaker_id?: string | null };

const provider: TranscribeProvider = {
  name: "elevenlabs",
  description: "ElevenLabs Scribe (cloud, accurate, many languages)",
  envKey: "ELEVENLABS_API_KEY",
  local: false,
  async transcribe(audioPath, opts) {
    const key = requireKey("ELEVENLABS_API_KEY", "ElevenLabs");
    const model = opts.model ?? "scribe_v2";
    const form = new FormData();
    form.append("file", audioBlob(audioPath));
    form.append("model_id", model);
    form.append("timestamps_granularity", "word");
    form.append("tag_audio_events", "false");
    if (opts.language) form.append("language_code", opts.language);
    const data = await requestJson("ElevenLabs", "ELEVENLABS_API_KEY", `${baseUrl("VID_ELEVENLABS_BASE_URL", "https://api.elevenlabs.io")}/v1/speech-to-text`, {
      method: "POST",
      headers: { "xi-api-key": key },
      body: form,
    });
    if (!Array.isArray(data.words)) throw new VidError("ElevenLabs returned no words", "check that the audio contains speech");
    const words: Word[] = data.words
      .filter((w: ElWord) => w.type === "word" && w.start !== null && w.end !== null)
      .map((w: ElWord) => ({
        text: w.text,
        start: w.start!,
        end: w.end!,
        confidence: w.logprob === undefined ? undefined : Math.exp(w.logprob),
        speaker: w.speaker_id ?? undefined,
      }));
    return { model, language: data.language_code ?? opts.language, text: data.text ?? "", words, duration: data.audio_duration_secs };
  },
};

export default provider;
