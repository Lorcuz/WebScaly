// A 24p frame-rate test pattern of the kind media players ship to check judder (npm run test:gpu): three rows of thin
// pure-white vertical bars scrolling sideways at different speeds over pure black, and two counters in the bottom
// corners, a timecode and a frame number, whose digits change in place every frame. Generated frames are compared with
// the exact picture at their time (the bars) and with the two decoded frames around them (the counters, whose digits have
// no position in between: a frame made between them must show one frame's digits as they are, never a melt of both).
//
// The pattern is drawn at 1920 × 1080 and area-averaged to 1280 × 720, the working size frame generation caps a 1080p
// stream at, so its edges are antialiased as a downscaled stream's are and its speeds are those a 1080p stream has there
// (24, 46 and 71 source pixels a frame: 16, 30.67 and 47.33 working pixels). Every row moves less than half its bar
// spacing a frame, so its motion is defined by the two frames (a row moving further than that matches its neighbouring
// bars as well as its own: no pair of frames can tell which way it moves).
import { check, interpolate, run } from "./gpu-framegen";
import { edgesAgainst, specksAgainst } from "./gpu-fastmotion";
import type { CaseResult } from "./gpu-quality";
import type { ContentKind } from "../core/frame-gen";
import { QUALITIES, type Settings } from "../shared/settings";

type Mode = Settings["quality"];
/** Size of the stream and the working size frame generation runs it at. */
export const KODI_SOURCE: [number, number] = [1920, 1080];
export const KODI_W = 1280,
  KODI_H = 720;
const S = KODI_W / KODI_SOURCE[0];
export interface KodiRow {
  /** Band of the row, source pixels. */
  top: number;
  height: number;
  /** Source pixels per frame (to the right). */
  speed: number;
  /** Bar width and spacing, source pixels. */
  bar: number;
  period: number;
  /** Left edge of bar 0 at frame 0. */
  phase: number;
}
export const KODI_ROWS: KodiRow[] = [
  { top: 108, height: 216, speed: 24, bar: 12, period: 96, phase: 40 },
  { top: 396, height: 216, speed: 46, bar: 16, period: 144, phase: 71 },
  { top: 684, height: 216, speed: 71, bar: 20, period: 192, phase: 13 },
];
/** 5 × 7 dot-matrix glyphs, drawn with dots of COUNTER_DOT source pixels. */
const FONT: Record<string, string[]> = {
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11111", "00010", "00100", "00010", "00001", "10001", "01110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  ":": ["00000", "01100", "01100", "00000", "01100", "01100", "00000"],
};
const COUNTER_DOT = 6;
const ADVANCE = 6 * COUNTER_DOT;
/** Counters, source pixels: the timecode at the bottom left, the frame number ending at the bottom right. */
const COUNTER_TOP = 984;
const TIMECODE_LEFT = 48;
const FRAME_RIGHT = 1872;
/** The frame shown at k = 0 (the cases run frames 0, 1, 2: the timecode turns from 00:00:09:23 to 00:00:10:00). */
export const KODI_FIRST = 238;
export function counterTexts(frame: number): [string, string] {
  const n = KODI_FIRST + frame;
  const two = (v: number) => String(v).padStart(2, "0");
  return [`${two(Math.floor(n / 86400) % 24)}:${two(Math.floor(n / 1440) % 60)}:${two(Math.floor(n / 24) % 60)}:${two(n % 24)}`, String(n).padStart(6, "0")];
}
interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
/** Working-size boxes around the two counters (with a margin of 4 px). */
export function counterBoxes(): Box[] {
  const [timecode, frame] = counterTexts(0);
  const h = 7 * COUNTER_DOT;
  const boxes: [number, number][] = [
    [TIMECODE_LEFT, TIMECODE_LEFT + timecode.length * ADVANCE - COUNTER_DOT],
    [FRAME_RIGHT - frame.length * ADVANCE + COUNTER_DOT, FRAME_RIGHT],
  ];
  return boxes.map(([l, r]) => ({ x0: Math.floor(l * S) - 4, y0: Math.floor(COUNTER_TOP * S) - 4, x1: Math.ceil(r * S) + 4, y1: Math.ceil((COUNTER_TOP + h) * S) + 4 }));
}
/** Overlap of the pixel [x, x + 1) with [a, b). */
const overlap = (x: number, a: number, b: number) => Math.max(0, Math.min(x + 1, b) - Math.max(x, a));
/** Adds a white rectangle (source pixels) to `l`, area-averaged into working pixels. */
function addRect(l: Float32Array, x0: number, y0: number, x1: number, y1: number) {
  const a = x0 * S,
    b = x1 * S,
    c = y0 * S,
    d = y1 * S;
  for (let y = Math.max(0, Math.floor(c)); y < Math.min(KODI_H, Math.ceil(d)); y++) {
    const cy = overlap(y, c, d);
    for (let x = Math.max(0, Math.floor(a)); x < Math.min(KODI_W, Math.ceil(b)); x++) l[y * KODI_W + x] += cy * overlap(x, a, b);
  }
}
/** Left edges (source pixels) of a row's bars at time k that reach into the picture. */
function barsAt(row: KodiRow, k: number): number[] {
  const first = row.phase + row.speed * k;
  const out: number[] = [];
  for (let n = Math.floor((-row.bar - first) / row.period); first + n * row.period < KODI_SOURCE[0]; n++) out.push(first + n * row.period);
  return out;
}
/**
 * The picture at time k (frames are whole k; in between, the bars where they are then and the counters of the nearer
 * frame), as RGBA at the working size.
 */
export function kodiFrame(k: number, rows = KODI_ROWS): Uint8Array<ArrayBuffer> {
  const l = new Float32Array(KODI_W * KODI_H);
  for (const row of rows) for (const x of barsAt(row, k)) addRect(l, x, row.top, x + row.bar, row.top + row.height);
  const [timecode, frame] = counterTexts(Math.round(k));
  const draw = (text: string, left: number) => {
    for (const [i, ch] of [...text].entries()) {
      const glyph = FONT[ch];
      for (let gy = 0; gy < 7; gy++)
        for (let gx = 0; gx < 5; gx++)
          if (glyph[gy][gx] === "1") {
            const x = left + i * ADVANCE + gx * COUNTER_DOT,
              y = COUNTER_TOP + gy * COUNTER_DOT;
            addRect(l, x, y, x + COUNTER_DOT, y + COUNTER_DOT);
          }
    }
  };
  draw(timecode, TIMECODE_LEFT);
  draw(frame, FRAME_RIGHT - frame.length * ADVANCE + COUNTER_DOT);
  const out = new Uint8Array(KODI_W * KODI_H * 4);
  for (let i = 0; i < KODI_W * KODI_H; i++) {
    const v = Math.round(255 * Math.min(1, l[i]));
    out[4 * i] = out[4 * i + 1] = out[4 * i + 2] = v;
    out[4 * i + 3] = 255;
  }
  return out;
}
const pictures = new Map<string, Uint8Array<ArrayBuffer>>();
/** Pictures are made once per page. */
export function kodiShown(k: number) {
  const key = String(k);
  let img = pictures.get(key);
  if (!img) pictures.set(key, (img = kodiFrame(k)));
  return img;
}
const luma = (p: Uint8Array, i: number) => 0.2126 * p[4 * i] + 0.7152 * p[4 * i + 1] + 0.0722 * p[4 * i + 2];

export interface KodiBars {
  /** Mean luma error (levels) over the row's band against the exact picture. */
  error: number;
  /**
   * Light where the exact picture has none (more than 2 px from any bar), as a share of the bars' own light (%): double
   * images, halos, grey ghosts and pieces dragged into the black.
   */
  ghost: number;
  /** Bar light missing (%): bars broken, thinned or faded. */
  missing: number;
  /** Mean and largest distance (px) of the bars' centres from where they are at t (spacing). */
  offset: number;
  worstOffset: number;
  /** Mean and largest difference (px) of the bars' widths from the exact ones (pulsing). */
  width: number;
  worstWidth: number;
}
/** How one row's bars came out in `out` against the exact picture at time k. */
export function kodiBars(out: Uint8Array, exact: Uint8Array, row: KodiRow, k: number): KodiBars {
  const y0 = Math.round(row.top * S),
    y1 = Math.round((row.top + row.height) * S);
  // Bar light in the exact picture, for "near a bar".
  const near = new Uint8Array(KODI_W);
  const lit = new Float32Array(KODI_W);
  for (const x of barsAt(row, k)) {
    const a = x * S,
      b = (x + row.bar) * S;
    for (let p = Math.max(0, Math.floor(a) - 2); p < Math.min(KODI_W, Math.ceil(b) + 2); p++) near[p] = 1;
  }
  let error = 0,
    ghost = 0,
    light = 0,
    missing = 0;
  for (let y = y0 - 2; y < y1 + 2; y++)
    for (let x = 0; x < KODI_W; x++) {
      const i = y * KODI_W + x;
      const o = luma(out, i),
        e = luma(exact, i);
      error += Math.abs(o - e);
      light += e;
      if (!near[x]) ghost += o;
      missing += Math.max(0, e - o);
    }
  error /= (y1 - y0 + 4) * KODI_W;
  // Bars by their column profile over the band's inner rows (away from the tips).
  const inner0 = y0 + 6,
    inner1 = y1 - 6;
  for (let x = 0; x < KODI_W; x++) {
    let s = 0;
    for (let y = inner0; y < inner1; y++) s += luma(out, y * KODI_W + x);
    lit[x] = s / 255 / (inner1 - inner0);
  }
  const half = (row.period * S) / 2;
  let offset = 0,
    worstOffset = 0,
    width = 0,
    worstWidth = 0,
    bars = 0;
  for (const x of barsAt(row, k)) {
    const centre = (x + row.bar / 2) * S;
    if (centre - half < 0 || centre + half > KODI_W) continue;
    let sum = 0,
      moment = 0;
    for (let p = Math.ceil(centre - half); p < Math.floor(centre + half); p++) {
      sum += lit[p];
      moment += (p + 0.5) * lit[p];
    }
    const o = sum > 0 ? Math.abs(moment / sum - centre) : half;
    const d = Math.abs(sum - row.bar * S);
    offset += o;
    width += d;
    worstOffset = Math.max(worstOffset, o);
    worstWidth = Math.max(worstWidth, d);
    bars++;
  }
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  return {
    error: r3(error),
    ghost: r3((100 * ghost) / Math.max(1, light)),
    missing: r3((100 * missing) / Math.max(1, light)),
    offset: r3(offset / Math.max(1, bars)),
    worstOffset: r3(worstOffset),
    width: r3(width / Math.max(1, bars)),
    worstWidth: r3(worstWidth),
  };
}
export interface KodiCounters {
  /** Share of the counters' pixels (where either frame has a digit, widened by 2 px) that are neither frame's (%). */
  warped: number;
  /** Mean luma error (levels) over the counters' boxes from the closer of the two frames. */
  error: number;
  /** Which frame the counters show ("A", "B", or "" when neither). */
  shows: "A" | "B" | "";
}
export function kodiCounters(out: Uint8Array, a: Uint8Array, b: Uint8Array): KodiCounters {
  let inked = 0,
    warped = 0,
    fromA = 0,
    fromB = 0,
    n = 0;
  for (const box of counterBoxes())
    for (let y = box.y0; y < box.y1; y++)
      for (let x = box.x0; x < box.x1; x++) {
        const i = y * KODI_W + x;
        const o = luma(out, i),
          la = luma(a, i),
          lb = luma(b, i);
        fromA += Math.abs(o - la);
        fromB += Math.abs(o - lb);
        n++;
        let ink = false;
        for (let j = -2; j <= 2 && !ink; j++)
          for (let k = -2; k <= 2 && !ink; k++) {
            const q = (y + j) * KODI_W + x + k;
            ink = luma(a, q) > 24 || luma(b, q) > 24;
          }
        if (!ink) continue;
        inked++;
        if (Math.abs(o - la) > 24 && Math.abs(o - lb) > 24) warped++;
      }
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const error = Math.min(fromA, fromB) / Math.max(1, n);
  return { warped: r3((100 * warped) / Math.max(1, inked)), error: r3(error), shows: error > 0.5 ? "" : fromA <= fromB ? "A" : "B" };
}
/** Times made: ½ at 2×, ⅓ and ⅔ at 3×, ¼, ½ and ¾ at 4×. */
export const KODI_TS = [1 / 4, 1 / 3, 1 / 2, 2 / 3, 3 / 4];
export const KODI_MULTIPLIERS: Record<"2x" | "3x" | "4x", number[]> = { "2x": [1 / 2], "3x": [1 / 3, 2 / 3], "4x": [1 / 4, 1 / 2, 3 / 4] };
export interface KodiFrameRow {
  t: number;
  rows: KodiBars[];
  counters: KodiCounters;
  /** Mean luma (levels) of the black between and around the rows, away from bars and counters (bleed). */
  black: number;
  /** Isolated specks and false edges (% of moving pixels) over the whole frame (gpu-fastmotion.ts). */
  specks: number;
  falseEdges: number;
  /** The frame is A as decoded (the pair shown as A). */
  shownAsA: boolean;
}
export interface KodiRow2 {
  mode: Mode;
  content: ContentKind;
  frames: KodiFrameRow[];
}
/** The pattern through the real path in each mode: frames 0, 1, 2 decoded, frames made between 1 and 2 at KODI_TS. */
export async function kodiReport(device: GPUDevice, modes: readonly Mode[] = QUALITIES, content: ContentKind = "", ts = KODI_TS): Promise<KodiRow2[]> {
  const frames = [kodiShown(0), kodiShown(1), kodiShown(2)];
  const a = frames[1],
    b = frames[2];
  // The black away from bars and counters: the gaps between rows and the margins.
  const black: number[] = [];
  const boxes = counterBoxes();
  for (let y = 0; y < KODI_H; y++) {
    const inRow = KODI_ROWS.some((r) => y >= r.top * S - 4 && y < (r.top + r.height) * S + 4);
    if (inRow) continue;
    for (let x = 0; x < KODI_W; x++) if (!boxes.some((bx) => x >= bx.x0 - 4 && x < bx.x1 + 4 && y >= bx.y0 - 4 && y < bx.y1 + 4)) black.push(y * KODI_W + x);
  }
  const out: KodiRow2[] = [];
  for (const mode of modes) {
    const { outputs } = await interpolate(device, mode, frames, ts, KODI_W, KODI_H, { content });
    const r3 = (v: number) => Math.round(v * 1000) / 1000;
    out.push({
      mode,
      content,
      frames: outputs.map((o, i) => {
        const k = 1 + ts[i],
          exact = kodiShown(k);
        let bl = 0;
        for (const p of black) bl += luma(o, p);
        const s = specksAgainst(o, exact, KODI_W, KODI_H);
        const e = edgesAgainst(o, exact, a, b, KODI_W, KODI_H);
        return {
          t: r3(ts[i]),
          rows: KODI_ROWS.map((row) => kodiBars(o, exact, row, k)),
          counters: kodiCounters(o, a, b),
          black: r3(bl / Math.max(1, black.length)),
          specks: s.specks,
          falseEdges: r3(e.falseEdges),
          shownAsA: o.every((v, j) => v === a[j]),
        };
      }),
    });
  }
  return out;
}
/**
 * Limits per row (2026-12-16, RTX 4060 Ti; the outputs are deterministic), a little above the worst the frames made
 * measure at any t in Quality, undecided stream. Only row 0 gates against 0.8.5: there its thin bars (16 px a frame)
 * vanished between their places, bar light missing 42–88% and widths off by up to 7.0 px; now 3.9–10.5% and 0.47 px
 * (the 1/16 and 1/32 levels' wider filter and census, fg-pyramid.wgsl and fg-motion.wgsl). Rows 1 and 2 measure what
 * 0.8.5 did (row 1, 30.67 px a frame: 28–55% missing, widths off by up to 5.4 px; row 2: 12–19%, 2.2 px), and their
 * limits would pass 0.8.5 too: they only guard against worse. Row 1's vectors along the bars point up or down where the
 * search at an eighth scores a shift along them a little better than none (the 5 × 5 patch reaching the row's ends),
 * which tears its bars into dashes.
 */
const KODI_BAR_LIMITS = [
  { missing: 14, width: 0.6 },
  { missing: 57, width: 5.6 },
  { missing: 21, width: 2.5 },
];
/** No light more than 2 px from any bar (double images, grey ghosts), percent of the bars' light. */
const KODI_GHOST = 0.5;
/** Counter pixels that are neither frame's (melted or warped digits), percent: 0.8.5 2.2–3.4%, now 0.5–1.2%. */
const KODI_WARPED = 1.5;
/**
 * The pattern in Quality at 2×, 3× and 4× (frames made at ½; ⅓ and ⅔; ¼, ½ and ¾ between decoded frames 1 and 2, frame 0
 * decoded before them so the hold passes run as in playback), stream undecided: bars where they are at t with their width
 * (no pulsing from one frame made to the next), no ghosts, and counters that show one frame's digits as they are.
 */
export async function kodiCases(device: GPUDevice): Promise<{ cases: CaseResult[]; rows: KodiRow2[]; filmed: string[] }> {
  const cases: CaseResult[] = [];
  const filmedRows: string[] = [];
  let rows: KodiRow2[] = [];
  for (const [m, ts] of Object.entries(KODI_MULTIPLIERS)) {
    const result = await run(device, `frame generation quality ${m.replace("x", "×")}, 24p test pattern: three rows of thin white bars over black`, "quality", async (checks) => {
      // One run makes every t (the decision per pair is taken at ½ whatever the multiplier, as in playback).
      if (!rows.length) rows = await kodiReport(device, ["quality"]);
      const frames = rows[0].frames.filter((f) => ts.some((t) => Math.abs(f.t - t) < 0.01));
      for (const [j, limit] of KODI_BAR_LIMITS.entries()) {
        const missing = Math.max(...frames.map((f) => f.rows[j].missing));
        const width = Math.max(...frames.map((f) => f.rows[j].worstWidth));
        const ghost = Math.max(...frames.map((f) => f.rows[j].ghost));
        checks[`row ${j} missing`] = check(missing <= limit.missing, missing, `≤ ${limit.missing}% of the bars' light missing (0.8.5: ${[88, 55, 15][j]}% at ½)`);
        checks[`row ${j} width`] = check(width <= limit.width, width, `≤ ${limit.width} px off the bars' width at any t (pulsing)`);
        checks[`row ${j} ghost`] = check(ghost <= KODI_GHOST, ghost, `≤ ${KODI_GHOST}% light away from the bars (double images, halos)`);
      }
      const black = Math.max(...frames.map((f) => f.black));
      checks.black = check(black <= 0.5, black, "≤ 0.5 levels in the black between the rows (bleed)");
      const made = frames.every((f) => !f.shownAsA);
      checks.made = check(made, made ? 1 : 0, "every frame made, none shown as A");
    });
    cases.push({ ...result, input: [KODI_W, KODI_H], output: [KODI_W, KODI_H] });
  }
  const counters = await run(device, "frame generation quality, 24p test pattern: timecode and frame counter ticking in place", "quality", async (checks) => {
    if (!rows.length) rows = await kodiReport(device, ["quality"]);
    for (const f of rows[0].frames) {
      checks[`t=${f.t} warped`] = check(f.counters.warped <= KODI_WARPED, f.counters.warped, `≤ ${KODI_WARPED}% of the digits' pixels neither frame's (melted)`);
    }
  });
  cases.push({ ...counters, input: [KODI_W, KODI_H], output: [KODI_W, KODI_H] });
  // Called filmed, the pattern is shown as A in Quality and Balanced (fg-repair.wgsl, WRECKED: row 1 tears) and made in
  // Fast. Whichever it is, a pair is one or the other: a frame made and then A within one pair steps the picture back
  // (until 2026-12-16 Fast 3× made ⅓ and showed A at ⅔). Each multiplier on its own generator, its frames in order.
  const filmed = await run(device, "frame generation, 24p test pattern called filmed: each 3× and 4× pair all made or all A", "quality", async (checks) => {
    for (const mode of QUALITIES)
      for (const m of ["3x", "4x"] as const) {
        const [row] = await kodiReport(device, [mode], "live", KODI_MULTIPLIERS[m]);
        const shown = row.frames.map((f) => (f.shownAsA ? "A" : "made"));
        let switches = 0;
        for (let i = 1; i < shown.length; i++) if (shown[i] !== shown[i - 1]) switches++;
        filmedRows.push(`${mode} ${m}: ${row.frames.map((f, i) => `${f.t.toFixed(2)} ${shown[i]}`).join(", ")}`);
        checks[`${mode} ${m.replace("x", "×")}`] = check(switches === 0, switches, `no change between made and A within the pair (${shown.join(", ")})`);
      }
  });
  cases.push({ ...filmed, input: [KODI_W, KODI_H], output: [KODI_W, KODI_H] });
  return { cases, rows, filmed: filmedRows };
}
