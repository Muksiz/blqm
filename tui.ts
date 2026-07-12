// ANSI terminal rendering for blqm. Pure: UiState + terminal size in, frame out.
import type { AfhMap } from "./hci";

export const R = "\x1b[0m";
export const BOLD = "\x1b[1m";
const FG = (n: number) => `\x1b[38;5;${n}m`;
export const ACCENT = FG(44);
export const GOOD = FG(114);
export const WARN = FG(221);
export const BAD = FG(203);
export const MUTED = FG(245);
export const FAINT = FG(240);

const SPARKS = "▁▂▃▄▅▆▇█";
const SEP = Symbol("separator");

// Multi-stop 256-color ramps; t in [0,1] picks a stop.
const rampColor = (colors: number[], t: number) =>
  FG(colors[Math.max(0, Math.min(colors.length - 1, Math.floor(t * colors.length)))]!);
const RSSI_RAMP = [196, 202, 208, 214, 220, 154, 118, 84, 48, 44];
// AFH channels colored by position in the 2.4 GHz band, spectrum-analyzer style.
const SPECTRUM = [45, 51, 49, 48, 84, 118, 154, 190, 220, 214, 208, 202];

/** Chart status zone: a bright color for the top of a column, a dim one for the fill. */
export interface Zone {
  cap: string;
  body: string;
}
const zone = (cap: number, body: number): Zone => ({ cap: FG(cap), body: FG(body) });
const Z_GOOD = zone(114, 22);
const Z_WARN = zone(221, 94);
const Z_BAD = zone(203, 88);

// RSSI 0 = inside the golden receive range; LQ dips below 230 correlate with glitches.
export const zoneRssi = (v: number): Zone => (v >= 0 ? Z_GOOD : v >= -10 ? Z_WARN : Z_BAD);
export const zoneLq = (v: number): Zone => (v >= 230 ? Z_GOOD : v >= 180 ? Z_WARN : Z_BAD);

export interface UiState {
  name: string;
  mac: string;
  devId: number;
  handle: number | null;
  codec: string | null;
  profile: string | null;
  battery: number | null;
  txPower: number | null;
  afh: AfhMap | null;
  rssi: (number | null)[];
  lq: (number | null)[];
  dips: number;
  samples: number;
  startedAt: number;
  intervalMs: number;
}

export function visWidth(s: string): number {
  return [...s.replace(/\x1b\[[0-9;]*m/g, "")].length;
}

export function padEndVis(s: string, w: number): string {
  return s + " ".repeat(Math.max(0, w - visWidth(s)));
}

/** Lay out left- and right-aligned segments on one line of width w. */
export function lr(left: string, right: string, w: number): string {
  const gap = w - visWidth(left) - visWidth(right);
  return left + " ".repeat(Math.max(1, gap)) + right;
}

export const colorRssi = (v: number) => zoneRssi(v).cap;
export const colorLq = (v: number) => zoneLq(v).cap;
const colorPct = (v: number) => rampColor(RSSI_RAMP, v / 100);
const colorAfh = (used: number) => rampColor(RSSI_RAMP, used / 60);

export interface ChartOpts {
  width: number;
  height: number;
  min: number;
  max: number;
  zoneFor: (v: number) => Zone;
  /** Draw a faint reference line at this value across empty cells. */
  threshold?: number;
}

/**
 * Render history as a bottom-anchored area chart, one column per sample:
 * a bright cap marks the value, a dim fill anchors it to the baseline.
 */
export function renderChart(values: (number | null)[], o: ChartOpts): string[] {
  const shown = values.slice(-o.width);
  while (shown.length < o.width) shown.unshift(null);
  const span = o.max - o.min || 1;
  const thrRow =
    o.threshold === undefined
      ? null
      : Math.min(o.height - 1, Math.max(0, Math.floor(((o.threshold - o.min) / span) * o.height)));
  const rows: string[] = [];
  for (let r = 0; r < o.height; r++) {
    const fromBottom = o.height - 1 - r;
    let row = "";
    for (const v of shown) {
      const grid =
        fromBottom === thrRow ? `${FAINT}╌${R}` : fromBottom === 0 ? `${FAINT}·${R}` : " ";
      if (v === null) {
        row += grid;
        continue;
      }
      const t = Math.min(1, Math.max(0, (v - o.min) / span));
      const eighths = Math.max(1, Math.round(t * o.height * 8));
      const full = Math.floor(eighths / 8);
      const rem = eighths % 8;
      const capRow = rem > 0 ? full : full - 1;
      let ch = " ";
      if (fromBottom < full) ch = "█";
      else if (fromBottom === full && rem > 0) ch = SPARKS[rem - 1]!;
      if (ch === " ") {
        row += grid;
        continue;
      }
      const z = o.zoneFor(v);
      row += `${fromBottom === capRow ? z.cap : z.body}${ch}${R}`;
    }
    rows.push(row);
  }
  return rows;
}

/** Chart rows with a y-axis gutter: max label on top, min label on bottom. */
function withGutter(rows: string[], maxLabel: string, minLabel: string): string[] {
  const last = rows.length - 1;
  return rows.map((row, i) => {
    const label = i === 0 ? maxLabel : i === last ? minLabel : "";
    const tick = i === 0 || i === last ? "┤" : "│";
    return `${MUTED}${label.padStart(4)} ${tick}${R}${row}`;
  });
}

/** Fuel-gauge style LED strip: filled cells light up red→green left to right. */
function bar(pct: number, cells: number): string {
  const filled = Math.round((pct / 100) * cells);
  let out = "";
  for (let i = 0; i < cells; i++) {
    out += i < filled ? `${rampColor(RSSI_RAMP, i / (cells - 1))}█${R}` : `${FAINT}░${R}`;
  }
  return out;
}

function stats(values: (number | null)[]): string {
  const v = values.filter((x): x is number => x !== null);
  if (v.length === 0) return "";
  const min = Math.min(...v);
  const max = Math.max(...v);
  const avg = v.reduce((a, b) => a + b, 0) / v.length;
  return `${MUTED}min ${min} · avg ${avg.toFixed(1)} · max ${max}${R}`;
}

function fmtValue(
  hist: (number | null)[],
  unit: string,
  colorFor: (v: number) => string,
  signed: boolean,
): string {
  const v = hist.at(-1) ?? null;
  if (v === null) return `${FAINT}--${R}`;
  const num = signed && v > 0 ? `+${v}` : String(v);
  return `${colorFor(v)}${BOLD}${num}${R}${MUTED} ${unit}${R}`;
}

function fmtDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  const hh = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return hh > 0 ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`;
}

function afhCells(afh: AfhMap | null, maxWidth: number): string {
  if (!afh) return `${FAINT}awaiting channel map …${R}`;
  const ch = afh.channels;
  const spec = (i: number) => rampColor(SPECTRUM, i / (ch.length - 1));
  if (ch.length <= maxWidth) {
    return ch.map((u, i) => (u ? `${spec(i)}▮${R}` : `${FAINT}·${R}`)).join("");
  }
  // Narrow terminal: two channels per cell.
  let out = "";
  for (let i = 0; i < ch.length; i += 2) {
    const n = Number(ch[i]) + Number(ch[i + 1] ?? false);
    out += n === 2 ? `${spec(i)}█${R}` : n === 1 ? `${spec(i)}▌${R}` : `${FAINT}·${R}`;
  }
  return out;
}

/** Full-screen frame: box centered in the terminal, cursor-positioning included. */
export function renderFrame(s: UiState, cols: number, rows: number): string {
  const W = Math.max(58, Math.min(cols - 8, 88));
  const fixed = 14; // borders, header, labels, seps, footer (+1 margin)
  const chartH = Math.max(3, Math.min(8, Math.floor((rows - fixed) / 2)));
  const chartW = W - 6;
  const used = s.afh ? s.afh.channels.filter(Boolean).length : null;
  const c: (string | typeof SEP)[] = [];

  // Header: name + codec badge, address + link state + battery.
  const codec = s.codec
    ? `${ACCENT}${BOLD}${s.codec}${R}${s.profile ? `${MUTED} · ${s.profile}${R}` : ""}`
    : `${FAINT}codec …${R}`;
  c.push(lr(`${BOLD}♪ ${s.name.slice(0, 32)}${R}`, codec, W));
  const link = s.handle !== null ? `handle ${s.handle}` : `${R}${BAD}${BOLD}disconnected${R}`;
  const bat =
    s.battery !== null
      ? `${bar(s.battery, 5)} ${colorPct(s.battery)}${s.battery}%${R}`
      : `${FAINT}battery ?${R}`;
  c.push(lr(`${MUTED}${s.mac} · hci${s.devId} · ${link}${MUTED}${R}`, bat, W));
  c.push(SEP);

  // RSSI chart (dB relative to the golden receive range; ╌ marks 0 = in range).
  c.push(lr(
    `${ACCENT}▍${R}${BOLD}RSSI${R}  ${fmtValue(s.rssi, "dB", colorRssi, true)}`,
    stats(s.rssi),
    W,
  ));
  c.push(...withGutter(
    renderChart(s.rssi, {
      width: chartW,
      height: chartH,
      min: -20,
      max: 10,
      zoneFor: zoneRssi,
      threshold: 0,
    }),
    "+10",
    "-20",
  ));
  c.push("");

  // Link quality chart (zoomed to 128..255; ╌ marks the audible-dip threshold).
  c.push(lr(
    `${ACCENT}▍${R}${BOLD}LINK QUALITY${R}  ${fmtValue(s.lq, "/ 255", colorLq, false)}`,
    stats(s.lq),
    W,
  ));
  c.push(...withGutter(
    renderChart(s.lq, {
      width: chartW,
      height: chartH,
      min: 128,
      max: 255,
      zoneFor: zoneLq,
      threshold: 230,
    }),
    "255",
    "128",
  ));
  c.push(SEP);

  // Radio: TX power + AFH hop map (unused channels ≈ interference avoided).
  const tx =
    s.txPower !== null
      ? `${MUTED}tx power${R} ${BOLD}${s.txPower > 0 ? "+" : ""}${s.txPower} dBm${R}`
      : `${MUTED}tx power${R} ${FAINT}--${R}`;
  const afhLabel =
    used !== null
      ? `${MUTED}hopping on ${R}${colorAfh(used)}${BOLD}${used}${R}${MUTED} / 79 channels${R}`
      : `${MUTED}afh${R} ${FAINT}--${R}`;
  c.push(lr(`${ACCENT}▍${R}${BOLD}RADIO${R}  ${tx}`, afhLabel, W));
  c.push(`      ${afhCells(s.afh, chartW)}`);
  c.push(SEP);

  // Footer.
  const dips = s.dips > 0 ? `${WARN}dips ${s.dips}${R}${MUTED}` : `dips 0`;
  const ivl = s.intervalMs >= 1000 ? `${(s.intervalMs / 1000).toFixed(1)}s` : `${s.intervalMs}ms`;
  c.push(lr(
    `${MUTED}up ${fmtDuration(Date.now() - s.startedAt)} · ${s.samples} samples · ${dips} · ${ivl}${R}`,
    `${FAINT}[q]uit · [r]eset${R}`,
    W,
  ));

  // Box it up, centered.
  const box: string[] = [];
  box.push(`${FAINT}╭─${R}${BOLD} blqm ${R}${FAINT}${"─".repeat(W - 5)}╮${R}`);
  for (const line of c) {
    if (line === SEP) box.push(`${FAINT}├${"─".repeat(W + 2)}┤${R}`);
    else box.push(`${FAINT}│${R} ${padEndVis(line, W)} ${FAINT}│${R}`);
  }
  box.push(`${FAINT}╰${"─".repeat(W + 2)}╯${R}`);

  const left = " ".repeat(Math.max(0, Math.floor((cols - (W + 4)) / 2)));
  const top = Math.max(0, Math.floor((rows - box.length) / 2));
  const frame = [...Array(top).fill(""), ...box.map((l) => left + l)];
  return "\x1b[H" + frame.map((l) => "\x1b[2K" + l).join("\n") + "\x1b[0J";
}
