import { t } from "./i18n";
import type { Diagnostics } from "./player-status";

/** A renderer's status in the current language; raw driver errors keep their own text. */
export function statusText(d: Diagnostics): string {
  return d.messageKey ? t(d.messageKey, d.messageParams) : d.message;
}
/** The load-reduction note (battery saver) in the current language. */
export function adaptiveText(d: Diagnostics): string {
  if (!d.adaptiveSteps?.length) return d.adaptive ?? "";
  return d.adaptiveSteps.map((step) => t(step.key, step.params)).join(" · ");
}
