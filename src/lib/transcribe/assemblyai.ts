import { getEnv, requireKey } from "../config";
import type { TranscribeProvider, Word } from "../transcript";
import { VidError } from "../utils";
import { baseUrl, requestJson } from "./http";

const TIMEOUT_MS = 60 * 60 * 1000;

const provider: TranscribeProvider = {
  name: "assemblyai",
  description: "AssemblyAI (cloud, upload then poll)",
  envKey: "ASSEMBLYAI_API_KEY",
  local: false,
  async transcribe(audioPath, opts) {
    const key = requireKey("ASSEMBLYAI_API_KEY", "AssemblyAI");
    const base = baseUrl("VID_ASSEMBLYAI_BASE_URL", "https://api.assemblyai.com");
    const call = (path: string, init: RequestInit = {}) =>
      requestJson("AssemblyAI", "ASSEMBLYAI_API_KEY", `${base}${path}`, { ...init, headers: { authorization: key, ...init.headers } });

    const upload = await call("/v2/upload", {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: Bun.file(audioPath),
    });
    if (!upload.upload_url) throw new VidError("AssemblyAI upload returned no upload_url");

    const request: Record<string, unknown> = { audio_url: upload.upload_url, punctuate: true, format_text: true };
    if (opts.model) request.speech_models = [opts.model];
    if (opts.language) request.language_code = opts.language;
    else request.language_detection = true;
    if (opts.prompt) request.keyterms_prompt = opts.prompt.split(",").map((t) => t.trim()).filter(Boolean);
    let job = await call("/v2/transcript", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });

    const pollMs = Number(getEnv("VID_ASSEMBLYAI_POLL_MS") ?? 3000);
    const deadline = Date.now() + TIMEOUT_MS;
    while (job.status !== "completed") {
      if (job.status === "error") throw new VidError(`AssemblyAI transcription failed: ${job.error ?? "unknown error"}`);
      if (Date.now() > deadline) throw new VidError(`AssemblyAI job ${job.id} did not finish within an hour`, "retry later or use another provider");
      await Bun.sleep(pollMs);
      job = await call(`/v2/transcript/${job.id}`);
    }
    const words: Word[] = (job.words ?? []).map((w: { text: string; start: number; end: number; confidence?: number; speaker?: string | null }) => ({
      text: w.text,
      start: w.start / 1000,
      end: w.end / 1000,
      confidence: w.confidence,
      speaker: w.speaker ?? undefined,
    }));
    return {
      model: job.speech_model_used ?? job.speech_model ?? opts.model,
      language: job.language_code ?? opts.language,
      text: job.text ?? "",
      words,
      duration: job.audio_duration,
    };
  },
};

export default provider;
