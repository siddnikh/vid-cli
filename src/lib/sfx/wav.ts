import { Rand, SR, type Sig } from "./dsp";

/** Encode channels as 16-bit PCM WAV with seeded TPDF dither (deterministic bytes). */
export function encodeWav(chs: Sig[], seed: number, rate = SR): Uint8Array {
  const n = chs[0]!.length;
  const channels = chs.length;
  const dataBytes = n * channels * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  v.setUint32(4, 36 + dataBytes, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, channels, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * channels * 2, true);
  v.setUint16(32, channels * 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, dataBytes, true);
  const r = new Rand(seed ^ 0x5bd1e995);
  let o = 44;
  for (let i = 0; i < n; i++)
    for (let c = 0; c < channels; c++) {
      const dither = (r.next() - r.next()) / 32768;
      const s = Math.max(-32768, Math.min(32767, Math.round((chs[c]![i]! + dither) * 32767)));
      v.setInt16(o, s, true);
      o += 2;
    }
  return new Uint8Array(buf);
}

/** Decode a 16-bit PCM WAV into float channels. */
export function decodeWav(bytes: Uint8Array): { rate: number; channels: Sig[] } {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(...bytes.subarray(o, o + 4));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("not a WAV file");
  let o = 12, rate = 0, channels = 0, bits = 0;
  while (o + 8 <= bytes.length) {
    const id = tag(o), size = v.getUint32(o + 4, true);
    if (id === "fmt ") {
      channels = v.getUint16(o + 10, true);
      rate = v.getUint32(o + 12, true);
      bits = v.getUint16(o + 22, true);
    } else if (id === "data") {
      if (bits !== 16) throw new Error(`expected 16-bit PCM, got ${bits}-bit`);
      const n = Math.floor(size / (2 * channels));
      const out = Array.from({ length: channels }, () => new Float32Array(n));
      for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) out[c]![i] = v.getInt16(o + 8 + (i * channels + c) * 2, true) / 32768;
      return { rate, channels: out };
    }
    o += 8 + size + (size % 2);
  }
  throw new Error("WAV has no data chunk");
}
