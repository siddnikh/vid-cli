import type { AudioEffect } from "./schema";

const RATE = 48000;
const n = (v: number) => Number(v.toFixed(5)).toString();

const ROOMS = {
  small: { rt60: 0.45, length: 0.7, predelay: 0.004, tone: 9000 },
  hall: { rt60: 1.8, length: 2.4, predelay: 0.022, tone: 5000 },
};

export function speedFactor(effects: AudioEffect[] | undefined) {
  return (effects ?? []).reduce((f, e) => (e.type === "speed" ? f * e.factor : f), 1);
}

function echoTaps(delay: number, decay: number) {
  const delays: string[] = [];
  const decays: string[] = [];
  for (let i = 1, g = decay; i <= 8 && g >= 0.02; i++, g *= decay) {
    delays.push(n(delay * 1000 * i));
    decays.push(n(g));
  }
  return `aecho=in_gain=1:out_gain=1:delays=${delays.join("|")}:decays=${decays.join("|")}`;
}

// Appends one graph line per effect, from [input] to the returned label. Input must be 48 kHz stereo.
export function effectsGraph(effects: AudioEffect[], input: string, prefix: string, push: (line: string) => void) {
  let cur = input;
  effects.forEach((e, i) => {
    const out = `${prefix}x${i}`;
    const line = (filters: string) => push(`[${cur}]${filters}[${out}]`);
    switch (e.type) {
      case "echo":
        line(echoTaps(e.delay, e.decay));
        break;
      case "reverb": {
        const r = ROOMS[e.room];
        const k = n(6.907755 / r.rt60);
        const env = `exp(-${k}*t)*gt(t\\,${n(r.predelay)})`;
        push(`aevalsrc='(random(0)*2-1)*${env}|(random(1)*2-1)*${env}':s=${RATE}:d=${n(r.length)},lowpass=f=${r.tone}[${out}ir]`);
        push(`[${cur}]apad=pad_dur=${n(r.length)},asplit=2[${out}dry][${out}in]`);
        push(`[${out}in][${out}ir]afir=irnorm=2:irgain=1[${out}wet]`);
        push(`[${out}dry][${out}wet]amix=inputs=2:weights='${n(1 - e.mix)} ${n(e.mix)}':normalize=0:duration=first[${out}]`);
        break;
      }
      case "pitch": {
        const r = 2 ** (e.semitones / 12);
        line(`asetrate=${n(RATE * r)},aresample=${RATE},atempo=${n(1 / r)}`);
        break;
      }
      case "speed":
        line(`asetrate=${n(RATE * e.factor)},aresample=${RATE}`);
        break;
      case "eq":
        line(
          [
            `lowshelf=f=200:g=${n(e.low)}:t=s:w=0.7`,
            `equalizer=f=1000:t=q:w=0.9:g=${n(e.mid)}`,
            `highshelf=f=4000:g=${n(e.high)}:t=s:w=0.7`,
          ].join(","),
        );
        break;
      case "lowpass":
      case "highpass":
        line(`${e.type}=f=${n(e.hz)}:p=2,${e.type}=f=${n(e.hz)}:p=2`);
        break;
      case "bitcrush":
        line(`acrusher=bits=${e.bits}:mode=lin:aa=0:mix=${n(e.mix)}:samples=${e.downsample}`);
        break;
    }
    cur = out;
  });
  return cur;
}
