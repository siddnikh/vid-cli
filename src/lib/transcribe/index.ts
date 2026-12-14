import { loadUserConfig } from "../config";
import type { TranscribeProvider } from "../transcript";
import { VidError } from "../utils";
import assemblyai from "./assemblyai";
import { customProvider } from "./custom";
import deepgram from "./deepgram";
import elevenlabs from "./elevenlabs";
import groq from "./groq";
import local from "./local";
import openai from "./openai";

export const BUILTIN: TranscribeProvider[] = [local, groq, openai, deepgram, assemblyai, elevenlabs];

export function allProviders(): TranscribeProvider[] {
  const custom = Object.entries(loadUserConfig().transcribe?.providers ?? {}).map(([name, spec]) => customProvider(name, spec));
  return [...BUILTIN.filter((b) => !custom.some((c) => c.name === b.name)), ...custom];
}

export function defaultProviderName() {
  return loadUserConfig().transcribe?.default ?? "local";
}

export function getProvider(name = defaultProviderName()) {
  const providers = allProviders();
  const p = providers.find((x) => x.name === name);
  if (!p) throw new VidError(`unknown transcription provider: ${name}`, `available: ${providers.map((x) => x.name).join(", ")}`);
  return p;
}
