// The page Chrome opens after WebScaly is removed (chrome.runtime.setUninstallURL). It is an ordinary web
// page that the browser opens; the extension itself sends nothing. The address carries the version and the
// display language and nothing else: never add settings, websites, hardware details or any identifier.
import { matchLocale } from "./settings-core";

export function uninstallUrl(version: string, uiLanguage: string | undefined): string {
  const url = new URL("https://webscaly.com/uninstall/");
  url.searchParams.set("v", version);
  // Only one of the interface languages can appear here; anything else becomes "en".
  url.searchParams.set("lang", matchLocale(uiLanguage));
  return url.href;
}
