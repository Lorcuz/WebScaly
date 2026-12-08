import { t, type Key } from "./i18n";
import type { Diagnostics, FrameGenStatus } from "./player-status";

/** A renderer's status in the current language; raw driver errors keep their own text. */
export function statusText(d: Diagnostics): string {
  return d.messageKey ? t(d.messageKey, d.messageParams) : d.message;
}
/**
 * Frame generation in a few words: "2× · 24 → 48 fps" while it runs (with the reason when the multiplier was
 * lowered for the display), otherwise why decoded frames are shown as they are.
 */
export function frameGenText(g: FrameGenStatus): string {
  if (g.state === "interpolating") {
    const running = t("frame_gen_interpolating", {
      multiplier: g.multiplier,
      original: Math.round(g.originalFps),
      output: Math.round(g.outputFps),
    });
    return g.reason === "capped" ? `${running} · ${t("frame_gen_capped", { requested: g.requested })}` : running;
  }
  if (g.state === "starting") return t("frame_gen_starting");
  const reason = !g.reason || g.reason === "capped" ? "measuring" : g.reason;
  return t(`frame_gen_reason_${reason}` as Key);
}
/** The load-reduction note (battery saver) in the current language. */
export function adaptiveText(d: Diagnostics): string {
  if (!d.adaptiveSteps?.length) return d.adaptive ?? "";
  return d.adaptiveSteps.map((step) => t(step.key, step.params)).join(" · ");
}
