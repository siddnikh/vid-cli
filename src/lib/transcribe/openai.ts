import { requireKey } from "../config";
import type { ProviderResult, TranscribeOptions, TranscribeProvider, Word } from "../transcript";
import { VidError } from "../utils";
import { audioBlob, baseUrl, checkUploadSize, requestJson } from "./http";
import { punctuateFrom } from "./words";

type Spec = { name: string; service: string; envKey: string; baseEnv: string; base: string; model: string; maxMB: number; description: string };

export function openaiCompatible(spec: Spec): TranscribeProvider {
  return {
    name: spec.name,
    description: spec.description,
    envKey: spec.envKey,
    local: false,
    async transcribe(audioPath: string, opts: TranscribeOptions): Promise<ProviderResult> {
      const key = requireKey(spec.envKey, spec.service);
      checkUploadSize(audioPath, spec.maxMB, spec.service);
      const model = opts.model ?? spec.model;
      const form = new FormData();
      form.append("file", audioBlob(audioPath));
      form.append("model", model);
      form.append("response_format", "verbose_json");
      form.append("timestamp_granularities[]", "word");
      if (opts.language) form.append("language", opts.language);
      if (opts.prompt) form.append("prompt", opts.prompt);
      const data = await requestJson(spec.service, spec.envKey, `${baseUrl(spec.baseEnv, spec.base)}/audio/transcriptions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}` },
        body: form,
      });
      if (!Array.isArray(data.words))
        throw new VidError(`${spec.service} returned no word timestamps`, `model ${model} may not support word timestamps; try the default model`);
      const text: string = data.text ?? "";
      const words: Word[] = data.words.map((w: { word: string; start: number; end: number }) => ({ text: w.word, start: w.start, end: w.end }));
      return { model, language: opts.language ?? data.language, text, words: punctuateFrom(words, text), duration: data.duration };
    },
  };
}

export default openaiCompatible({
  name: "openai",
  service: "OpenAI",
  envKey: "OPENAI_API_KEY",
  baseEnv: "VID_OPENAI_BASE_URL",
  base: "https://api.openai.com/v1",
  model: "whisper-1",
  maxMB: 25,
  description: "OpenAI whisper-1 (cloud, word timestamps)",
});
