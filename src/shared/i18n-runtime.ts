// Messages shown inside web pages (overlay, toasts, HUD, in-player toolbar) for every locale.
// They are small and bundled statically, so the content script never fetches extension files.
import { registerCatalog, type Catalog, type Locale } from "./i18n";
import de from "../locales/de/runtime.json";
import en from "../locales/en/runtime.json";
import es from "../locales/es/runtime.json";
import fr from "../locales/fr/runtime.json";
import it from "../locales/it/runtime.json";
import ja from "../locales/ja/runtime.json";
import ko from "../locales/ko/runtime.json";
import pl from "../locales/pl/runtime.json";
import ptBR from "../locales/pt-BR/runtime.json";
import ptPT from "../locales/pt-PT/runtime.json";
import ro from "../locales/ro/runtime.json";
import ru from "../locales/ru/runtime.json";
import tr from "../locales/tr/runtime.json";
import zhCN from "../locales/zh-CN/runtime.json";
import zhTW from "../locales/zh-TW/runtime.json";

const RUNTIME: Record<Locale, Catalog> = {
  en, de, es, fr, it, ja, ko, pl, "pt-BR": ptBR, "pt-PT": ptPT, ro, ru, tr, "zh-CN": zhCN, "zh-TW": zhTW,
};
for (const [locale, catalog] of Object.entries(RUNTIME)) registerCatalog(locale as Locale, catalog);
