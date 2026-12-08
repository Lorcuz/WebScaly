// Plain-text diagnostics for support requests ("Copy diagnostics" in Settings → Diagnostics and About).
//
// Built from an explicit list of facts only: versions, browser and platform, interface language, graphics
// backend and adapter, the picture settings in use, resolutions, frame rates, the failure class, whether a
// slowdown was detected and the suggested engine. It never contains a page address, website origin, tab title, browsing history or file path:
// none of those are inputs, and every free-text value (adapter names) is scrubbed of anything that looks
// like an address or a path before it is written. Nothing is sent anywhere; the text goes to the clipboard.
import { BUILTIN_PRESETS, PICTURE_KEYS, type Picture } from "./settings-core";
import type { Diagnostics } from "./player-status";

export interface AdapterFacts {
  vendor?: string;
  architecture?: string;
  description?: string;
}
export interface ReportInput {
  version: string;
  manifestVersion: number;
  userAgent: string;
  /** navigator.userAgentData?.platform when available. */
  platform?: string;
  /** Interface language in use. */
  locale: string;
  webgpu: boolean;
  adapter?: AdapterFacts;
  /** Players in the inspected tab; absent when no tab is inspected. */
  renderers?: Diagnostics[];
  videos?: number;
}
export type Backend = "WebGPU" | "WebGL2" | "WebGL1" | "Unavailable";
export type FailureClass = "protected" | "cross-origin" | "graphics" | "pip" | "none";

/** Removes anything that looks like a URL, a host name, an e-mail address or a filesystem path. */
export function scrub(text: string): string {
  return text
    .replace(/\b[a-z][a-z\d+.-]*:\/\/\S*/gi, "[removed]")
    .replace(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, "[removed]")
    .replace(/\b[a-z]:[\\/][^\s,;)]*/gi, "[removed]")
    // Paths may follow a space or punctuation, such as an opening parenthesis in a driver description.
    .replace(/(?<![\w/~.])(?:~|\.{1,2})?(?:\/[\w.@-]+){2,}\/?/g, "[removed]")
    // Host names (name.tld); version numbers such as "23.1.0" end in digits and are kept.
    .replace(/\b(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,24}\b/gi, "[removed]")
    .replace(/\s+/g, " ")
    .trim();
}
export function backendOf(input: Pick<ReportInput, "webgpu" | "renderers">): Backend {
  const running = input.renderers?.map((r) => r.backend).find(Boolean);
  if (running === "WebGPU") return "WebGPU";
  if (running === "WebGL2") return "WebGL2";
  if (running === "WebGL") return "WebGL1";
  return input.webgpu ? "WebGPU" : "Unavailable";
}
export function failureOf(d: Diagnostics): FailureClass {
  if (d.pip) return "pip";
  if (d.state !== "unavailable") return "none";
  if (d.reason === "protected" || d.reason === "cross-origin") return d.reason;
  return "graphics";
}
/** The built-in preset whose picture matches exactly, or "custom" (user preset names are never written). */
export function presetOf(picture: Picture | undefined): string {
  if (!picture) return "—";
  return BUILTIN_PRESETS.find((p) => PICTURE_KEYS.every((k) => p.picture[k] === picture[k]))?.id ?? "custom";
}
function platformOf(input: ReportInput) {
  if (input.platform) return scrub(input.platform);
  const ua = input.userAgent;
  if (/CrOS/.test(ua)) return "ChromeOS";
  if (/Android/.test(ua)) return "Android";
  if (/Windows/.test(ua)) return "Windows";
  if (/Mac OS X|Macintosh/.test(ua)) return "macOS";
  if (/Linux/.test(ua)) return "Linux";
  return "unknown";
}
const pair = (p?: [number, number]) => (p ? `${p[0]}x${p[1]}` : "—");
const percent = (v: number | undefined) => (v === undefined ? "—" : String(Math.round(v * 100)));
const fixed = (v: number, digits: number) => (Number.isFinite(v) ? v.toFixed(digits) : "—");

/** Frame generation for the report (English, untranslated): request, what runs, why, and the measured rates. */
export function frameGenLine(d: Diagnostics): string {
  const g = d.frameGen;
  if (!g) return "off";
  const facts = [
    `${g.state}${g.reason ? ` (${g.reason})` : ""}`,
    `requested ${g.requested}x; running ${g.multiplier}x; quality ${scrub(g.quality)}`,
    `display ${g.displayHz ? `${fixed(g.displayHz, 0)} Hz` : "—"}`,
    `fps original ${fixed(g.originalFps, 1)}; output ${fixed(g.outputFps, 1)}`,
    `delay ${fixed(g.latencyMs, 1)} ms; scene cuts ${g.cuts}; missed ${g.missed}`,
  ];
  return facts.join("; ");
}
export function diagnosticsReport(input: ReportInput): string {
  const chrome = /Chrome\/([\d.]+)/.exec(input.userAgent)?.[1] ?? "unknown";
  const adapter = input.adapter
    ? [input.adapter.vendor, input.adapter.architecture, input.adapter.description].map((v) => scrub(v ?? "") || "—").join(" / ")
    : "—";
  const lines = [
    "WebScaly diagnostics",
    `Extension: ${scrub(input.version)} (manifest v${input.manifestVersion})`,
    `Browser: Chrome ${chrome} on ${platformOf(input)}`,
    `Language: ${scrub(input.locale)}`,
    `Backend: ${backendOf(input)}`,
    `Adapter: ${adapter}`,
  ];
  const renderers = input.renderers ?? [];
  if (!input.renderers) lines.push("Players: no tab inspected");
  else lines.push(`Players: ${renderers.length} enhanced of ${input.videos ?? renderers.length} video(s)`);
  renderers.forEach((d, i) => {
    const p = d.picture;
    lines.push(
      `Player ${i + 1}:`,
      `  State: ${d.state}; failure: ${failureOf(d)}`,
      `  Backend: ${d.backend === "WebGL" ? "WebGL1" : d.backend || "—"}; colour space: ${d.colorSpace ?? "—"}`,
      `  Preset: ${presetOf(p)}; engine: ${scrub(d.algorithm)}; quality: ${scrub(d.quality ?? "—")}`,
      `  Deblock: ${percent(p?.deblock)}; deband: ${percent(p?.deband)}; sharpen: ${percent(p?.strength)}; denoise: ${percent(p?.denoise)}`,
      `  Resolution: source ${pair(d.source)}; working ${pair(d.work)}; output ${pair(d.output)}`,
      `  FPS: source ${fixed(d.sourceFps, 2)}; enhanced ${fixed(d.outputFps, 1)}; GPU ${d.gpuMs === null ? "—" : `${fixed(d.gpuMs, 2)} ms`}`,
      // Slowdowns are reported, never applied: "detected" means the popup offered "Lower quality".
      `  Slowdown: ${d.slowdown ? "detected" : "none"}; suggested engine: ${d.recommend ?? "—"}`,
      `  Frame generation: ${frameGenLine(d)}`,
    );
  });
  return lines.join("\n");
}
