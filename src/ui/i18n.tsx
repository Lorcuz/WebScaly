import { createContext, Fragment, useContext, useSyncExternalStore, type ReactNode } from "react";
import {
  getLocale,
  parseRich,
  subscribeLocale,
  t,
  type Key,
  type Locale,
  type RichPart,
} from "../shared/i18n";
import { keyOf } from "../shared/keyed-error";
import type { Algorithm, Quality } from "../shared/settings";

const LocaleContext = createContext<Locale>("en");
/** Re-renders the whole interface when the language changes. */
export function LocaleProvider({ children }: { children: ReactNode }) {
  const locale = useSyncExternalStore(subscribeLocale, getLocale);
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}
/** Subscribes a component to language changes and returns the current locale. */
export const useLocale = () => useContext(LocaleContext);

/**
 * A translated message with React nodes in its `{param}` slots and `<b>` emphasis kept,
 * so whole sentences stay whole in every language.
 */
export function rich(key: Key, params: Record<string, ReactNode> = {}): ReactNode {
  const render = (parts: RichPart[]): ReactNode[] =>
    parts.map((part, i) =>
      "text" in part ? (
        <Fragment key={i}>{part.text}</Fragment>
      ) : "bold" in part ? (
        <b key={i}>{render(part.bold)}</b>
      ) : (
        <Fragment key={i}>{params[part.param] ?? `{${part.param}}`}</Fragment>
      ),
    );
  return render(parseRich(t(key)));
}
export const engineName = (algorithm: Algorithm | string, short = false): string =>
  algorithm === "spatial"
    ? t(short ? "engine_spatial_short" : "engine_spatial")
    : algorithm === "anime4k"
      ? t("engine_anime4k")
      : algorithm === "fsrcnnx"
        ? t("engine_fsrcnnx")
        : algorithm;
export const qualityName = (quality: Quality | string): string =>
  quality === "fast" || quality === "balanced" || quality === "quality" ? t(`quality_${quality}`) : quality;
/** An error's message in the current language when it has a key; otherwise its own (technical) text. */
export function errorText(error: unknown): string {
  const keyed = keyOf(error);
  return keyed ? t(keyed.key, keyed.params) : error instanceof Error ? error.message : String(error);
}
