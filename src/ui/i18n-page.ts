// Language for extension pages (popup, Settings, compatibility player, benchmark, toolbar frame):
// follows the saved preference, which defaults to Chrome's display language, and applies changes live.
import { readConfiguration, STORAGE_KEY } from "../shared/storage";
import {
  getLocale,
  registerCatalog,
  resolveLocale,
  setLocale,
  type Catalog,
  type Language,
  type Locale,
} from "../shared/i18n";
import "../shared/i18n-runtime";
import enUi from "../locales/en/ui.json";

registerCatalog("en", enUi);
// Each page catalog is its own chunk; only the chosen language is loaded.
const pageCatalogs = import.meta.glob<Catalog>("../locales/*/ui.json", { import: "default" });
const loaded = new Set<Locale>(["en"]);
let withPages = true;
let preference: Language = "default";

async function load(locale: Locale) {
  if (!withPages || loaded.has(locale)) return;
  const loader = pageCatalogs[`../locales/${locale}/ui.json`];
  if (!loader) return;
  try {
    registerCatalog(locale, await loader());
    loaded.add(locale);
  } catch {
    /* Missing messages fall back to English. */
  }
}
function documentLanguage(locale: Locale) {
  document.documentElement.lang = locale;
}
/** Switches to a language preference now (the Settings select calls this before the write settles). */
export async function applyLanguage(language: Language) {
  preference = language;
  const locale = resolveLocale(language);
  await load(locale);
  // A later change may have arrived while this catalog loaded.
  if (preference !== language) return;
  documentLanguage(locale);
  setLocale(locale);
}
/**
 * Resolves the language before the page draws, so it never flashes English first.
 * `pages: false` skips the page catalogs (the in-player toolbar only needs runtime messages).
 */
export async function startLanguage(options: { pages?: boolean } = {}) {
  withPages = options.pages ?? true;
  // Listen before reading: a change saved by another page while this one starts must win over the value read.
  let observed = false;
  if (globalThis.chrome?.storage?.onChanged)
    chrome.storage.onChanged.addListener((changes, area) => {
      const next = (changes[STORAGE_KEY]?.newValue as { preferences?: { language?: Language } } | undefined)
        ?.preferences?.language;
      if (area === "local" && changes[STORAGE_KEY] && (next ?? "default") !== preference) {
        observed = true;
        void applyLanguage(next ?? "default");
      }
    });
  let language: Language = "default";
  try {
    language = (await readConfiguration()).preferences.language;
  } catch {
    /* Defaults to Chrome's language. */
  }
  if (!observed) await applyLanguage(language);
  documentLanguage(getLocale());
  // Without Chrome's UI language (interface preview), the browser language may change at runtime.
  addEventListener("languagechange", () => {
    if (preference === "default") void applyLanguage("default");
  });
}
