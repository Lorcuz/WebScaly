// Interface translation. English catalogs are the source; every other locale has the same keys.
// Text is looked up by key at render time, so a language change applies without reloading,
// and nothing is ever translated by matching English text.
import { ALGORITHMS, LOCALES, type Language, type Locale } from "./settings-core";
import enRuntime from "../locales/en/runtime.json";
import type enUi from "../locales/en/ui.json";

export { LOCALES, type Language, type Locale };
export type RuntimeKey = keyof typeof enRuntime;
export type UiKey = keyof typeof enUi;
export type Key = RuntimeKey | UiKey;
/** Base names of plural messages: `name_one`, `name_few`, `name_many`, `name_other`. */
export type PluralKey = Key extends infer K ? (K extends `${infer B}_other` ? B : never) : never;
export type Params = Record<string, string | number>;
/** A message that crosses contexts (worker → page, content script → popup) as a key, not as text. */
export interface Msg {
  key: Key;
  params?: Params;
}
export type Catalog = Readonly<Record<string, string>>;

/** Each language in its own name, so it can be found whatever the current language is. */
export const LOCALE_NAMES: Record<Locale, string> = {
  en: "English",
  de: "Deutsch",
  es: "Español",
  fr: "Français",
  it: "Italiano",
  ja: "日本語",
  ko: "한국어",
  pl: "Polski",
  "pt-BR": "Português (Brasil)",
  "pt-PT": "Português (Portugal)",
  ro: "Română",
  ru: "Русский",
  tr: "Türkçe",
  "zh-CN": "简体中文",
  "zh-TW": "繁體中文",
};

/** Maps a browser language tag (en-GB, pt-BR, zh-HK, es-419…) to a supported locale; English otherwise. */
export function matchLocale(tag: string | undefined | null): Locale {
  // toLowerCase, not toLocaleLowerCase: tags are ASCII, and a Turkish runtime locale must not turn "I" into "ı".
  const parts = String(tag ?? "").replace(/_/g, "-").toLowerCase().split("-");
  const [language, ...rest] = parts;
  if (language === "zh") {
    // Traditional script: explicit Hant, or the regions that use it.
    if (rest.includes("hant") || rest.some((r) => ["tw", "hk", "mo"].includes(r))) return "zh-TW";
    return "zh-CN";
  }
  if (language === "pt") return rest.includes("br") ? "pt-BR" : "pt-PT";
  if (language === "mo") return "ro";
  const plain = LOCALES.find((l) => l === language);
  return plain ?? "en";
}
/** Chrome's own display language (not the website's language). */
export function browserLanguage(): string {
  try {
    const ui = globalThis.chrome?.i18n?.getUILanguage?.();
    if (ui) return ui;
  } catch {
    /* Not an extension context. */
  }
  return typeof navigator !== "undefined" ? navigator.language : "en";
}
export function resolveLocale(language: Language | undefined, ui: string = browserLanguage()): Locale {
  return !language || language === "default" ? matchLocale(ui) : language;
}

const catalogs = new Map<Locale, Record<string, string>>([["en", { ...enRuntime }]]);
let current: Locale = "en";
const listeners = new Set<() => void>();

/** Adds messages for a locale (runtime and page catalogs are registered separately). */
export function registerCatalog(locale: Locale, catalog: Catalog) {
  catalogs.set(locale, { ...catalogs.get(locale), ...catalog });
}
export function hasCatalog(locale: Locale, key: string) {
  return catalogs.get(locale)?.[key] !== undefined;
}
export function getLocale(): Locale {
  return current;
}
export function setLocale(locale: Locale) {
  if (locale === current) return;
  current = locale;
  for (const notify of [...listeners]) notify();
}
export function subscribeLocale(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

function template(key: string, locale: Locale = current): string {
  return catalogs.get(locale)?.[key] ?? catalogs.get("en")?.[key] ?? key;
}
export function format(text: string, params?: Params): string {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  );
}
/**
 * Messages that cross contexts carry an engine as its id ({ engine: "spatial" }); it is named in the
 * language the message is shown in, so a status made in the content script follows the page's language.
 */
export function resolveParams(params: Params | undefined, locale: Locale = current): Params | undefined {
  const engine = params?.engine;
  if (typeof engine !== "string" || !(ALGORITHMS as readonly string[]).includes(engine)) return params;
  return { ...params, engine: template(`engine_${engine}`, locale) };
}
/** The message in the current language, English when the current catalog lacks it. */
export function t(key: Key, params?: Params): string {
  return format(template(key), resolveParams(params));
}
/** The English text, for raw reports and logs. */
export function english(key: Key, params?: Params): string {
  return format(template(key, "en"), resolveParams(params, "en"));
}
export function msg(key: Key, params?: Params): Msg {
  return params ? { key, params } : { key };
}
export function text(m: Msg): string {
  return t(m.key, m.params);
}
const pluralRules = new Map<string, Intl.PluralRules>();
/** The plural category this locale uses for `count` (one, few, many, other…). */
export function pluralCategory(count: number, locale: Locale = current): Intl.LDMLPluralRule {
  let rules = pluralRules.get(locale);
  if (!rules) pluralRules.set(locale, (rules = new Intl.PluralRules(locale)));
  return rules.select(count);
}
/** The plural template for `count`, with `{count}` filled in. */
export function plural(base: PluralKey, count: number, params?: Params): string {
  const all = { count: formatNumber(count), ...params };
  const own = catalogs.get(current);
  const key = `${base}_${pluralCategory(count)}`;
  if (own?.[key] !== undefined) return format(own[key], all);
  if (own?.[`${base}_other`] !== undefined) return format(own[`${base}_other`], all);
  const english = catalogs.get("en")!;
  return format(english[`${base}_${pluralCategory(count, "en")}`] ?? english[`${base}_other`] ?? base, all);
}
const numbers = new Map<string, Intl.NumberFormat>();
/** A number with the current locale's separators; `digits` fixes the decimal places. */
export function formatNumber(value: number, digits?: number): string {
  const id = `${current}|${digits ?? ""}`;
  let f = numbers.get(id);
  if (!f)
    numbers.set(
      id,
      (f = new Intl.NumberFormat(current, digits === undefined ? { maximumFractionDigits: 2 } : { minimumFractionDigits: digits, maximumFractionDigits: digits })),
    );
  return f.format(value);
}

/** A parsed message: plain text, `{param}` slots and `<b>…</b>` emphasis (the only markup catalogs may use). */
export type RichPart = { text: string } | { param: string } | { bold: RichPart[] };
export function parseRich(source: string): RichPart[] {
  const root: RichPart[] = [];
  let target = root;
  for (const token of source.split(/(\{\w+\}|<b>|<\/b>)/)) {
    if (!token) continue;
    if (token === "<b>") {
      const bold: RichPart[] = [];
      root.push({ bold });
      target = bold;
    } else if (token === "</b>") target = root;
    else if (/^\{\w+\}$/.test(token)) target.push({ param: token.slice(1, -1) });
    else target.push({ text: token });
  }
  return root;
}
/** Plain text of a rich message (markup removed), for attributes and raw reports. */
export function plain(source: string): string {
  return source.replace(/<\/?b>/g, "");
}
