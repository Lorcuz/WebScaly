import { StrictMode, useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-ext-400.css";
import "@fontsource/inter/latin-ext-500.css";
import "@fontsource/inter/latin-ext-600.css";
import "@fontsource/inter/cyrillic-400.css";
import "@fontsource/inter/cyrillic-500.css";
import "@fontsource/inter/cyrillic-600.css";
import "./styles.css";
import { attachHelp } from "./help";
import { ConfirmProvider } from "./components";
import { LocaleProvider, useLocale } from "./i18n";
import { startLanguage } from "./i18n-page";

function Shell({ children }: { children: ReactNode }) {
  const locale = useLocale();
  // Help bubbles read data-help when shown, so they follow the language; re-attach for new nodes.
  useEffect(() => attachHelp(document), [locale]);
  return <ConfirmProvider>{children}</ConfirmProvider>;
}
export function mount(view: ReactNode) {
  // The language is known before the first paint, so the page never flashes English. If anything in the
  // language setup fails, the page still opens (in English) so its controls stay available.
  void startLanguage().catch(() => {}).then(() =>
    createRoot(document.querySelector("#root")!).render(
      <StrictMode>
        <LocaleProvider>
          <Shell>{view}</Shell>
        </LocaleProvider>
      </StrictMode>,
    ),
  );
}
