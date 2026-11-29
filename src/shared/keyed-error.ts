import type { Key, Params } from "./i18n";

/**
 * An error whose message has a translation key. The English message stays the Error's message
 * (logs, raw reports); interfaces translate `key` with `params`. A unit test checks that each
 * English text here matches the English catalog.
 */
export function keyed(key: Key, message: string, params?: Params): Error & { key: Key; params?: Params } {
  return Object.assign(new Error(message), params ? { key, params } : { key });
}
/** The translation key and parameters carried by an error, a reply or a status, if any. */
export function keyOf(value: unknown): { key: Key; params?: Params } | undefined {
  const v = value as { key?: unknown; params?: unknown } | null;
  return v && typeof v.key === "string" ? { key: v.key as Key, params: (v.params as Params | undefined) ?? undefined } : undefined;
}
