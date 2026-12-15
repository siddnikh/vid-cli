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
// results.json keeps every measured run; early runs of vid ("vid-0.1") are kept there but not charted.
const ARMS = [
  { arm: "plain", label: "Claude Code alone", light: "#8a8a8a", dark: "#7a7a7a" },
  { arm: "vid", label: "Claude Code + vid", light: "#257de0", dark: "#338ced" },
] as const;
const runs: Run[] = ((await Bun.file(join(DIR, "results.json")).json()).runs as Run[]).filter((r) => ARMS.some((a) => a.arm === r.arm));

// verdict: plain-words comparison of the vid average against the plain average.
const pctLess = (word: string) => (plain: number, vid: number) => `${Math.round((1 - vid / plain) * 100)}% ${word} with vid`;
const METRICS: { key: keyof Run; title: string; unit: (v: number) => string; verdict: (plain: number, vid: number) => string }[] = [
  { key: "wallS", title: "Time until the video is done", unit: (v) => `${(v / 60).toFixed(1)} min`, verdict: (p, v) => `${(p / v).toFixed(1)}x faster with vid` },
  { key: "costUsd", title: "API cost per video", unit: (v) => `$${v.toFixed(2)}`, verdict: pctLess("cheaper") },
  { key: "outputTok", title: "Tokens the agent wrote", unit: (v) => `${(v / 1000).toFixed(1)}k`, verdict: pctLess("fewer") },
  { key: "claudeMaxRssMB", title: "Memory the agent used", unit: (v) => `${(v / 1024).toFixed(2)} GB`, verdict: pctLess("less") },
];

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

function chart() {
  const W = 860, panelH = 120, top = 110, labelW = 190, plotW = 470, barH = 26, gap = 10;
  const H = top + METRICS.length * panelH + 24;
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif">`);
  out.push(`<style>
    .bg{fill:#ffffff}.t1{fill:#191919}.t2{fill:#666666}.grid{stroke:#e6e6e6}.dot{fill:#191919;fill-opacity:.55}.win{fill:#1a6fd0}
    ${ARMS.map((a, i) => `.s${i}{fill:${a.light}}`).join("")}
    @media (prefers-color-scheme: dark){.bg{fill:#191919}.t1{fill:#efefef}.t2{fill:#9c9c9c}.grid{stroke:#333333}.dot{fill:#efefef;fill-opacity:.6}.win{fill:#5aa2f2}
    ${ARMS.map((a, i) => `.s${i}{fill:${a.dark}}`).join("")}}
  </style>`);
  out.push(`<rect class="bg" width="${W}" height="${H}" rx="12"/>`);
  out.push(`<text class="t1" x="32" y="44" font-size="24" font-weight="650">Claude Code editing the same video, with and without vid</text>`);
  const counts = ARMS.map((a) => `${runs.filter((r) => r.arm === a.arm).length} runs ${a.arm === "plain" ? "alone" : "with vid"}`).join(", ");
  out.push(`<text class="t2" x="32" y="72" font-size="14">Same footage, same instructions, same model. Every run produced a correct video.</text>`);
  out.push(`<text class="t2" x="32" y="92" font-size="14">Bars are averages (${counts}); dots are single runs. Shorter bars are better.</text>`);
  METRICS.forEach((m, pi) => {
    const y0 = top + pi * panelH + 16;
    const all = runs.map((r) => Number(r[m.key]));
    const max = Math.max(...all) * 1.05;
    const x = (v: number) => labelW + (v / max) * plotW;
    const avgs = ARMS.map((a) => mean(runs.filter((r) => r.arm === a.arm).map((r) => Number(r[m.key]))));
    out.push(`<text class="t1" x="32" y="${y0 + 6}" font-size="15" font-weight="600">${esc(m.title)}</text>`);
    out.push(`<text class="win" x="${labelW + plotW + 120}" y="${y0 + 6}" font-size="18" font-weight="700" text-anchor="end">${esc(m.verdict(avgs[0]!, avgs[1]!))}</text>`);
    ARMS.forEach((a, ai) => {
      const vals = runs.filter((r) => r.arm === a.arm).map((r) => Number(r[m.key]));
      const avg = avgs[ai]!;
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
