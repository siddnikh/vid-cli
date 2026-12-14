import { basename, extname } from "node:path";
import { getEnv } from "../config";
import { VidError } from "../utils";

export const baseUrl = (envName: string, fallback: string) => (getEnv(envName) || fallback).replace(/\/+$/, "");

const MIME: Record<string, string> = { ".mp3": "audio/mpeg", ".flac": "audio/flac", ".wav": "audio/wav", ".m4a": "audio/mp4" };
export const audioMime = (path: string) => MIME[extname(path).toLowerCase()] ?? "application/octet-stream";

export function audioBlob(path: string) {
  return new File([Bun.file(path)], basename(path), { type: audioMime(path) });
}

export function checkUploadSize(path: string, maxMB: number, service: string) {
  const mb = Bun.file(path).size / 1024 / 1024;
  if (mb > maxMB)
    throw new VidError(
      `audio is ${mb.toFixed(1)} MB, over ${service}'s ${maxMB} MB upload limit`,
      'use "--provider local", "--provider deepgram" or "--provider assemblyai" for long recordings',
    );
}

export async function requestJson(service: string, envKey: string, url: string, init: RequestInit): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (e) {
    throw new VidError(`${service} request failed: ${(e as Error).message}`, "check the network connection, then retry");
  }
  const body = await res.text();
  if (!res.ok) {
    const hint =
      res.status === 401 || res.status === 403
        ? `${service} rejected the API key; check ${envKey}`
        : res.status === 413
          ? 'the audio is too large for this provider; try "--provider local"'
          : res.status === 429
            ? `${service} rate limit hit; wait and retry, or use "--provider local"`
            : undefined;
    throw new VidError(`${service} returned HTTP ${res.status}: ${body.slice(0, 400)}`, hint);
  }
  try {
    return JSON.parse(body);
  } catch {
    throw new VidError(`${service} returned a response that is not JSON: ${body.slice(0, 200)}`);
  }
}
