/**
 * Graphics cards and how well they suit frame generation (Setup and Settings only; never bundled into the
 * popup or the content script). A renderer string from WebGPU or WebGL is reduced to the card's model and
 * looked up in a catalog of consumer and workstation GPUs. Nothing is guessed: a string without a known model
 * ("AMD Radeon(TM) Graphics", an empty WebGPU description, a vendor and architecture only) is unrecognized.
 *
 * `score` is a rough relative speed for WebScaly's compute passes, with the GeForce RTX 4060 Ti at 100: the
 * one card frame generation was measured on (720p, Quality 2×: about 1.9 ms per decoded frame). Other cards are
 * placed by their published shader throughput and memory bandwidth, so the tiers are estimates.
 */

export type GpuVendor = "NVIDIA" | "AMD" | "Intel" | "Apple" | "Qualcomm";
/** How well frame generation suits a card, best first. */
export type GpuTier = "top" | "high" | "mid" | "entry" | "low";
export const GPU_TIERS: readonly GpuTier[] = ["top", "high", "mid", "entry", "low"];

export interface GpuModel {
  vendor: GpuVendor;
  /** Shown to the user (a product name, never translated). */
  name: string;
  /** Lower-case model tokens as they appear in normalized renderer strings ("rtx 4060 ti"). */
  key: string;
  /** Relative speed, GeForce RTX 4060 Ti = 100. */
  score: number;
  /** Laptop or mobile part. */
  mobile?: boolean;
  /** Integrated graphics (shares memory with the CPU). */
  integrated?: boolean;
  /** Workstation line (Quadro, RTX A, RTX Ada Generation, RTX PRO). */
  workstation?: boolean;
}

/** The lowest score of each tier; scores below the last one are "low". */
export const TIER_FLOOR: Readonly<Record<Exclude<GpuTier, "low">, number>> = { top: 160, high: 110, mid: 60, entry: 25 };
/** A laptop version of a desktop card without its own entry runs at about this share of the desktop card. */
export const LAPTOP_SHARE = 0.72;
/** Max-Q designs run at lower clocks than the regular laptop part. */
export const MAX_Q_SHARE = 0.85;

export function tierOf(score: number): GpuTier {
  if (score >= TIER_FLOOR.top) return "top";
  if (score >= TIER_FLOOR.high) return "high";
  if (score >= TIER_FLOOR.mid) return "mid";
  if (score >= TIER_FLOOR.entry) return "entry";
  return "low";
}

const WORDS: Record<string, string> = {
  gtx: "GTX", rtx: "RTX", gt: "GT", rx: "RX", ti: "Ti", xt: "XT", xtx: "XTX", gre: "GRE", super: "SUPER", titan: "TITAN",
  xp: "Xp", x: "X", d: "D", sff: "SFF", pro: "Pro", uhd: "UHD", hd: "HD", xe: "Xe", vii: "VII",
};
/** "rtx 4060 ti" → "RTX 4060 Ti", "radeon 780m" → "Radeon 780M", "arc 140v" → "Arc 140V". */
export const modelTitle = (key: string) =>
  key
    .split(" ")
    .map((w) => (/\d/.test(w) ? w.toUpperCase() : (WORDS[w] ?? w[0].toUpperCase() + w.slice(1))))
    .join(" ")
    .replace(/^RTX Pro\b/, "RTX PRO");

/** [key, desktop score, laptop score]: a laptop score adds a "<key> laptop" entry ("… Laptop GPU"). */
type Row = readonly [key: string, score: number, laptop?: number];
function family(vendor: GpuVendor, prefix: string, rows: readonly Row[], extra: Partial<GpuModel> = {}): GpuModel[] {
  const out: GpuModel[] = [];
  for (const [key, score, laptop] of rows) {
    const name = prefix + modelTitle(key);
    // A model number with an M or S suffix (970M, RX 6800M, RX 6700S, A770M) is a mobile part.
    const mobile = /\d[ms]\b/.test(key) || undefined;
    out.push({ vendor, name, key, score, ...(mobile && { mobile }), ...extra });
    if (laptop !== undefined) out.push({ vendor, name: `${name} Laptop GPU`, key: `${key} laptop`, score: laptop, mobile: true, ...extra });
  }
  return out;
}

const GEFORCE: readonly Row[] = [
  // GTX 900 (Maxwell)
  ["gtx 950", 18], ["gtx 960", 22], ["gtx 970", 32], ["gtx 980", 38], ["gtx 980 ti", 48], ["gtx titan x", 50],
  ["gtx 950m", 9], ["gtx 960m", 12], ["gtx 965m", 15], ["gtx 970m", 22], ["gtx 980m", 28],
  // GTX 10 (Pascal); their laptop versions carry "Laptop" or "Max-Q" in the name.
  ["gt 1030", 8], ["gtx 1050", 18, 15], ["gtx 1050 ti", 22, 18], ["gtx 1060", 36, 30], ["gtx 1070", 48, 42],
  ["gtx 1070 ti", 54], ["gtx 1080", 58, 52], ["gtx 1080 ti", 75], ["titan xp", 80], ["titan x pascal", 76],
  // GTX 16 (Turing without RT cores)
  ["gtx 1630", 12], ["gtx 1650", 26, 20], ["gtx 1650 super", 34], ["gtx 1650 ti", 24, 24], ["gtx 1660", 38],
  ["gtx 1660 super", 42], ["gtx 1660 ti", 42, 36],
  // RTX 20
  ["rtx 2050", 22, 22], ["rtx 2060", 52, 42], ["rtx 2060 super", 60], ["rtx 2070", 64, 52], ["rtx 2070 super", 72, 56],
  ["rtx 2080", 78, 62], ["rtx 2080 super", 82, 66], ["rtx 2080 ti", 100], ["titan rtx", 105],
  // RTX 30
  ["rtx 3050", 45, 30], ["rtx 3050 ti", 34, 34], ["rtx 3060", 70, 55], ["rtx 3060 ti", 90], ["rtx 3070", 105, 70],
  ["rtx 3070 ti", 112, 78], ["rtx 3080", 135, 82], ["rtx 3080 ti", 150, 95], ["rtx 3090", 155], ["rtx 3090 ti", 170],
  // RTX 40
  ["rtx 4050", 55, 55], ["rtx 4060", 82, 68], ["rtx 4060 ti", 100], ["rtx 4070", 125, 78], ["rtx 4070 super", 145],
  ["rtx 4070 ti", 155], ["rtx 4070 ti super", 170], ["rtx 4080", 195, 120], ["rtx 4080 super", 200],
  ["rtx 4090", 260, 145], ["rtx 4090 d", 245],
  // RTX 50
  ["rtx 5050", 70, 62], ["rtx 5060", 100, 78], ["rtx 5060 ti", 115], ["rtx 5070", 150, 90], ["rtx 5070 ti", 190, 115],
  ["rtx 5080", 220, 145], ["rtx 5090", 310, 175], ["rtx 5090 d", 290],
];
const NVIDIA_PRO: readonly Row[] = [
  ["quadro p400", 8], ["quadro p600", 12], ["quadro p620", 13], ["quadro p1000", 18], ["quadro p2000", 30],
  ["quadro p2200", 34], ["quadro p4000", 48], ["quadro p5000", 58], ["quadro p6000", 75], ["quadro t1000", 24],
  ["quadro t2000", 26], ["quadro rtx 3000", 50], ["quadro rtx 4000", 62], ["quadro rtx 5000", 80], ["quadro rtx 6000", 100],
  ["quadro rtx 8000", 100],
  ["t400", 10], ["t600", 16], ["t1000", 24], ["t1200", 22], ["t2000", 26],
  ["rtx a400", 14], ["rtx a500", 22], ["rtx a1000", 36, 34], ["rtx a2000", 45, 38], ["rtx a3000", 65, 65],
  ["rtx a4000", 80, 75], ["rtx a4500", 95, 88], ["rtx a5000", 105, 90], ["rtx a5500", 115, 100], ["rtx a6000", 140],
  ["rtx 2000 ada generation", 60, 52], ["rtx 3500 ada generation", 80, 80], ["rtx 4000 sff ada generation", 75],
  ["rtx 4000 ada generation", 95, 95], ["rtx 4500 ada generation", 125], ["rtx 5000 ada generation", 165, 125],
  ["rtx 6000 ada generation", 230],
  ["rtx pro 4000 blackwell", 130], ["rtx pro 4500 blackwell", 160], ["rtx pro 5000 blackwell", 200], ["rtx pro 6000 blackwell", 320],
];
const RADEON: readonly Row[] = [
  // RX 400 / 500 (Polaris)
  ["rx 460", 12], ["rx 470", 22], ["rx 480", 26], ["rx 550", 10], ["rx 560", 14], ["rx 570", 26], ["rx 580", 30],
  ["rx 590", 32], ["rx 460m", 9], ["rx 560x", 13], ["rx 580x", 28],
  // Vega
  ["rx vega 56", 42], ["rx vega 64", 48], ["radeon vii", 60],
  // RX 5000 (RDNA)
  ["rx 5300", 25], ["rx 5500", 28], ["rx 5500 xt", 30], ["rx 5600", 44], ["rx 5600 xt", 48], ["rx 5700", 54],
  ["rx 5700 xt", 60], ["rx 5300m", 20], ["rx 5500m", 26], ["rx 5600m", 40], ["rx 5700m", 46],
  // RX 6000 (RDNA 2), with mobile M and thin-and-light S parts
  ["rx 6400", 20], ["rx 6500 xt", 24], ["rx 6600", 62], ["rx 6600 xt", 70], ["rx 6650 xt", 74], ["rx 6700", 80],
  ["rx 6700 xt", 88], ["rx 6750 xt", 92], ["rx 6750 gre", 82], ["rx 6800", 115], ["rx 6800 xt", 135],
  ["rx 6900 xt", 145], ["rx 6950 xt", 155],
  ["rx 6300m", 14], ["rx 6450m", 18], ["rx 6500m", 22], ["rx 6550m", 24], ["rx 6600m", 55], ["rx 6650m", 58],
  ["rx 6650m xt", 60], ["rx 6700m", 65], ["rx 6800m", 78], ["rx 6850m xt", 82], ["rx 6600s", 48], ["rx 6700s", 52],
  ["rx 6800s", 58],
  // RX 7000 (RDNA 3)
  ["rx 7600", 76], ["rx 7600 xt", 80], ["rx 7650 gre", 82], ["rx 7700", 100], ["rx 7700 xt", 110], ["rx 7800 xt", 135],
  ["rx 7900 gre", 150], ["rx 7900 xt", 180], ["rx 7900 xtx", 210],
  ["rx 7600m", 56], ["rx 7600m xt", 64], ["rx 7600s", 52], ["rx 7700s", 60], ["rx 7800m", 95], ["rx 7900m", 110],
  // RX 9000 (RDNA 4)
  ["rx 9060", 90], ["rx 9060 xt", 105], ["rx 9070", 160], ["rx 9070 gre", 140], ["rx 9070 xt", 185],
];
/** Ryzen graphics: Vega, RDNA 2 (600M), RDNA 3 (700M), RDNA 3.5 (800M, and the 8000S of Ryzen AI Max). */
const RADEON_INTEGRATED: readonly Row[] = [
  ["radeon vega 3", 4], ["radeon vega 6", 6], ["radeon vega 7", 7], ["radeon vega 8", 7], ["radeon vega 10", 9],
  ["radeon vega 11", 9], ["radeon 610m", 5], ["radeon 660m", 14], ["radeon 680m", 22], ["radeon 740m", 15],
  ["radeon 760m", 22], ["radeon 780m", 28], ["radeon 820m", 12], ["radeon 840m", 18], ["radeon 860m", 24],
  ["radeon 880m", 30], ["radeon 890m", 36], ["radeon 8040s", 45], ["radeon 8050s", 55], ["radeon 8060s", 70],
];
const ARC: readonly Row[] = [
  ["arc a310", 22], ["arc a380", 28], ["arc a580", 55], ["arc a750", 68], ["arc a770", 75],
  ["arc a350m", 16], ["arc a370m", 24], ["arc a530m", 36], ["arc a550m", 40], ["arc a570m", 44], ["arc a730m", 54],
  ["arc a770m", 64], ["arc b570", 78], ["arc b580", 90],
];
const INTEL_INTEGRATED: readonly Row[] = [
  ["arc 130v", 26], ["arc 140v", 32], ["arc 140t", 30],
  ["iris xe graphics", 12], ["iris plus graphics", 7],
  ["uhd graphics 600", 2], ["uhd graphics 605", 2], ["uhd graphics 610", 3], ["uhd graphics 615", 3],
  ["uhd graphics 617", 3], ["uhd graphics 620", 4], ["uhd graphics 630", 5], ["uhd graphics 710", 3],
  ["uhd graphics 730", 5], ["uhd graphics 750", 6], ["uhd graphics 770", 7], ["uhd graphics", 4], ["hd graphics", 3],
];
const APPLE: readonly Row[] = [
  ["m1", 25], ["m1 pro", 40], ["m1 max", 70], ["m1 ultra", 120],
  ["m2", 28], ["m2 pro", 48], ["m2 max", 85], ["m2 ultra", 150],
  ["m3", 32], ["m3 pro", 50], ["m3 max", 100], ["m3 ultra", 170],
  ["m4", 38], ["m4 pro", 62], ["m4 max", 120], ["m5", 48],
];

/** Every known model, longest key first, so "rtx 4060 ti" wins over "rtx 4060" in the same string. */
export const GPU_CATALOG: readonly GpuModel[] = ([
  ...family("NVIDIA", "NVIDIA GeForce ", GEFORCE),
  ...family("NVIDIA", "NVIDIA ", NVIDIA_PRO, { workstation: true }),
  ...family("AMD", "AMD Radeon ", RADEON.filter(([k]) => k !== "radeon vii")),
  { vendor: "AMD", name: "AMD Radeon VII", key: "radeon vii", score: 60 },
  ...family("AMD", "AMD ", RADEON_INTEGRATED, { integrated: true }),
  ...family("Intel", "Intel ", ARC),
  ...family("Intel", "Intel ", INTEL_INTEGRATED, { integrated: true }),
  // Core Ultra (Meteor Lake, Arrow Lake) reports its integrated Arc without a model number.
  { vendor: "Intel", name: "Intel Arc Graphics (Core Ultra)", key: "arc graphics", score: 26, integrated: true },
  ...family("Apple", "Apple ", APPLE.map(([k, s]) => [`apple ${k}`, s] as const), { integrated: true }).map((m) => ({
    ...m,
    name: m.name.replace("Apple Apple", "Apple"),
    mobile: undefined,
  })),
  ...family("Qualcomm", "Qualcomm ", [["adreno x1-45", 14], ["adreno x1-85", 22]], { integrated: true }),
] as GpuModel[]).sort((a, b) => b.key.length - a.key.length);

/** Software renderers: recognized, and never suited to frame generation. */
const SOFTWARE = /swiftshader|llvmpipe|softpipe|basic render driver|software rasterizer/i;
/** A software renderer (SwiftShader, Microsoft Basic Render Driver, llvmpipe): no graphics card is used. */
export const isSoftwareRenderer = (raw: string | undefined | null) => !!raw && SOFTWARE.test(raw);

/**
 * Reduces a renderer string to lower-case model tokens. ANGLE's wrapper ("ANGLE (NVIDIA, … (0x00002803)
 * Direct3D11 vs_5_0 ps_5_0, D3D11)"), "Metal Renderer:", trademark marks, PCI ids, graphics API names, memory
 * sizes and "Series"/"GPU" go; "with Max-Q Design" becomes "max-q" and "Mobile"/"Notebook" become "laptop".
 */
export function normalizeRenderer(raw: string): string {
  let s = raw.trim();
  const angle = /^ANGLE \((.*)\)$/i.exec(s);
  if (angle) {
    // "ANGLE (vendor, renderer, version)": the middle part names the card.
    const parts = angle[1].split(/,\s*/);
    s = parts.length >= 3 ? parts.slice(1, -1).join(" ") : parts[parts.length - 1];
  }
  return s
    .toLowerCase()
    .replace(/\((?:tm|r|c)\)|[®™©]/g, " ")
    .replace(/\(0x[0-9a-f]+\)|\b0x[0-9a-f]{4,}\b/g, " ")
    .replace(/\bangle\b|metal renderer:?|direct3d\s*\d+\w*|\bd3d\d+\w*|\bvs_\d_\d\b|\bps_\d_\d\b|\bopengl(?: es)?(?: engine)?\b|\bvulkan\b|\bunspecified version\b|\b\d+\.\d+(?:\.\d+)*\b/g, " ")
    .replace(/\(\s*\d+\s*gb\s*\)|\b\d+\s*gb\b/g, " ")
    .replace(/\bseries\b|\bgpu\b|\bcorporation\b|\binc\.?(?=\s|$)|\bcompute engine\b|\(\s*\)/g, " ")
    .replace(/\bwith max-q design\b|\bmax-q design\b/g, " max-q ")
    .replace(/\bnotebook\b|\bmobile\b/g, " laptop ")
    .replace(/[,;()/]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface GpuMatch {
  model: GpuModel;
  /** The renderer string the match came from. */
  raw: string;
  score: number;
  tier: GpuTier;
}
/** Names that say which vendor, not which card: never matched to a model. */
const GENERIC =
  /^(?:amd |ati )?radeon(?: tm)?(?: graphics| r\d graphics)?$|^(?:intel )?(?:graphics|iris graphics|iris)$|^(?:nvidia|amd|ati|intel|apple|qualcomm|arm|google)(?: [a-z-]+)?$/;

/** Finds the card a renderer string names, or undefined when it names none in the catalog. */
export function matchGpu(raw: string | undefined | null): GpuMatch | undefined {
  if (!raw?.trim()) return undefined;
  const s = normalizeRenderer(raw);
  if (!s || GENERIC.test(s)) return undefined;
  const padded = ` ${s} `;
  for (const model of GPU_CATALOG) {
    // Whole tokens only: "rtx 4060" never matches inside "rtx 40600", nor "m1" inside "am1x".
    const at = padded.indexOf(` ${model.key} `);
    if (at < 0) continue;
    const after = padded.slice(at + model.key.length + 2).split(" ").slice(0, 3);
    const laptop = !model.mobile && after.some((w) => w === "laptop" || w === "max-q");
    const maxQ = (model.mobile || laptop) && /\bmax-q\b/.test(s);
    let score = model.score;
    let name = model.name;
    if (laptop) {
      score = Math.round(score * LAPTOP_SHARE);
      name += " Laptop GPU";
    }
    if (maxQ) {
      score = Math.round(score * MAX_Q_SHARE);
      name = `${name.replace(/ Laptop GPU$/, "")} Max-Q`;
    }
    return { model: { ...model, name, mobile: model.mobile || laptop || undefined }, raw, score, tier: tierOf(score) };
  }
  return undefined;
}

/** What a page could read about its graphics card. */
export interface GpuReport {
  /** WebGPU adapter info, when WebGPU is available. */
  webgpu?: { description?: string; device?: string; vendor?: string; architecture?: string; fallback?: boolean };
  /** WEBGL_debug_renderer_info's UNMASKED_RENDERER_WEBGL, when WebGL exposes it. */
  webgl?: string;
}
export type GpuVerdict =
  | { kind: "known"; match: GpuMatch }
  | { kind: "software"; raw: string }
  | { kind: "unknown"; raw: string };
/**
 * The card from the most specific source: WebGPU's description, then WebGL's unmasked renderer (Chrome
 * usually leaves WebGPU's description empty), then WebGPU's vendor and architecture, which name no model and
 * so only ever lead to "unrecognized".
 */
export function judgeGpu(report: GpuReport): GpuVerdict {
  const gpu = report.webgpu;
  const candidates = [gpu?.description, gpu?.device, report.webgl].filter((s): s is string => !!s?.trim());
  const software = candidates.find(isSoftwareRenderer);
  if (software || gpu?.fallback) return { kind: "software", raw: software ?? candidates[0] ?? "" };
  for (const raw of candidates) {
    const match = matchGpu(raw);
    if (match) return { kind: "known", match };
  }
  const named = [gpu?.vendor, gpu?.architecture].filter(Boolean).join(" ");
  return { kind: "unknown", raw: candidates[0] ?? named };
}
