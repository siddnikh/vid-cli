// Turns benchmarks/results.json into the SVG charts the benchmark README shows.
import { join } from "node:path";

type Run = {
  arm: "plain" | "vid" | "vid-0.1";
  run: string;
  wallS: number;
  turns: number;
  costUsd: number;
  outputTok: number;
  claudeMaxRssMB: number;
  checksPassed: number;
  checksTotal: number;
};

const DIR = import.meta.dir;
const runs: Run[] = (await Bun.file(join(DIR, "results.json")).json()).runs;

const ARMS = [
  { arm: "plain", label: "Claude Code alone", light: "#f47230", dark: "#e76624" },
  { arm: "vid-0.1", label: "+ vid 0.1.0", light: "#00b894", dark: "#00a888" },
  { arm: "vid", label: "+ vid 0.2.0", light: "#257de0", dark: "#338ced" },
] as const;

const METRICS: { key: keyof Run; title: string; unit: (v: number) => string; scale?: (v: number) => number }[] = [
  { key: "wallS", title: "Time to finished video", unit: (v) => `${(v / 60).toFixed(1)} min` },
  { key: "outputTok", title: "Output tokens written", unit: (v) => `${(v / 1000).toFixed(1)}k` },
  { key: "costUsd", title: "API cost per video", unit: (v) => `$${v.toFixed(2)}` },
  { key: "claudeMaxRssMB", title: "Peak memory of the agent", unit: (v) => `${(v / 1024).toFixed(2)} GB` },
];

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

function chart() {
  const W = 920, panelH = 172, top = 88, labelW = 190, plotW = 560, barH = 26, gap = 14;
  const H = top + METRICS.length * panelH + 40;
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif">`);
  out.push(`<style>
    .bg{fill:#ffffff}.t1{fill:#191919}.t2{fill:#666666}.grid{stroke:#e6e6e6}.dot{fill:#191919;fill-opacity:.55}
    ${ARMS.map((a, i) => `.s${i}{fill:${a.light}}`).join("")}
    @media (prefers-color-scheme: dark){.bg{fill:#191919}.t1{fill:#efefef}.t2{fill:#9c9c9c}.grid{stroke:#333333}.dot{fill:#efefef;fill-opacity:.6}
    ${ARMS.map((a, i) => `.s${i}{fill:${a.dark}}`).join("")}}
  </style>`);
  out.push(`<rect class="bg" width="${W}" height="${H}" rx="12"/>`);
  out.push(`<text class="t1" x="32" y="42" font-size="22" font-weight="650">Same edit, same model: with and without vid</text>`);
  const counts = ARMS.map((a) => runs.filter((r) => r.arm === a.arm).length).join(", ");
  out.push(`<text class="t2" x="32" y="68" font-size="14">Bars: averages (${counts} runs). Dots: individual runs. Shorter is better in every panel.</text>`);
  METRICS.forEach((m, pi) => {
    const y0 = top + pi * panelH + 18;
    const all = runs.map((r) => Number(r[m.key]));
    const max = Math.max(...all) * 1.08;
    const x = (v: number) => labelW + (v / max) * plotW;
    out.push(`<text class="t1" x="32" y="${y0 + 6}" font-size="15" font-weight="600">${esc(m.title)}</text>`);
    ARMS.forEach((a, ai) => {
      const vals = runs.filter((r) => r.arm === a.arm).map((r) => Number(r[m.key]));
      const avg = mean(vals);
      const by = y0 + 20 + ai * (barH + gap);
      out.push(`<text class="t2" x="32" y="${by + barH / 2 + 5}" font-size="13">${esc(a.label)}</text>`);
      out.push(`<line class="grid" x1="${labelW}" x2="${labelW}" y1="${by - 4}" y2="${by + barH + 4}" stroke-width="1"/>`);
      const w = Math.max(4, x(avg) - labelW);
      out.push(`<path class="s${ai}" d="M${labelW},${by} h${w - 4} a4,4 0 0 1 4,4 v${barH - 8} a4,4 0 0 1 -4,4 h-${w - 4} z"><title>${esc(a.label)}: ${m.unit(avg)} average (${vals.map(m.unit).join(", ")})</title></path>`);
      for (const v of vals) out.push(`<circle class="dot" cx="${x(v)}" cy="${by + barH / 2}" r="4"/>`);
      out.push(`<text class="t1" x="${Math.max(x(avg), ...vals.map(x)) + 12}" y="${by + barH / 2 + 5}" font-size="14" font-weight="600">${m.unit(avg)}</text>`);
    });
  });
  out.push(`</svg>`);
  return out.join("\n");
}

await Bun.write(join(DIR, "benchmark.svg"), chart());

const rows = ARMS.map((a) => {
  const rs = runs.filter((r) => r.arm === a.arm);
  return {
    label: a.label,
    runs: rs.length,
    minutes: (mean(rs.map((r) => r.wallS)) / 60).toFixed(1),
    output: (mean(rs.map((r) => r.outputTok)) / 1000).toFixed(1),
    cost: mean(rs.map((r) => r.costUsd)).toFixed(2),
    turns: mean(rs.map((r) => r.turns)).toFixed(0),
    mem: (mean(rs.map((r) => r.claudeMaxRssMB)) / 1024).toFixed(2),
    checks: `${rs.reduce((s, r) => s + r.checksPassed, 0)}/${rs.reduce((s, r) => s + r.checksTotal, 0)}`,
  };
});
console.log(JSON.stringify(rows, null, 2));
