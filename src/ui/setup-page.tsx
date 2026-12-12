import { useEffect, type ReactNode } from "react";
import { mount } from "./main";
import { t } from "../shared/i18n";
import { useStore, type Store } from "./state";
import { Feedback } from "./components";
import { isExtension } from "./client";
import { useLocale } from "./i18n";
import { AccessChoice, EngineLevels, FrameGenSetup, LanguagePicker, StartSteps } from "./setup-parts";

function Step({ n, title, note, children }: { n: number; title: string; note?: string; children: ReactNode }) {
  return (
    <section className="setup-step" aria-labelledby={`setup-step-${n}`}>
      <header>
        <span className="n" aria-hidden="true">
          {n}
        </span>
        <div>
          <h2 id={`setup-step-${n}`}>{title}</h2>
          {note && <p>{note}</p>}
        </div>
      </header>
      {children}
    </section>
  );
}
async function finish(store: Store) {
  // A failed save keeps Setup open, so the error stays visible and Done can be tried again.
  if (!(await store.preferences({ welcomed: true }))) return;
  if (!isExtension) {
    location.assign("./options.html");
    return;
  }
  // Setup opened as its own tab: closing it returns to where the user was.
  const tab = await chrome.tabs.getCurrent();
  if (tab?.id !== undefined) await chrome.tabs.remove(tab.id);
}
function Setup() {
  const locale = useLocale();
  // Setup shows no live player status, so it never polls one.
  const store = useStore(0);
  useEffect(() => {
    document.title = t("setup_page_title");
  }, [locale]);
  return (
    <div className="setup">
      <header className="setup-head">
        <div className="brand">
          <img src="./icons/32.png" width="28" height="28" alt="" />
          <strong>WebScaly</strong>
        </div>
        {store.config && (
          <div className="setup-lang">
            <LanguagePicker store={store} />
          </div>
        )}
      </header>
      <main className="setup-main" aria-busy={!store.config}>
        <h1>{t("setup_title")}</h1>
        <p className="lede">{t("setup_intro")}</p>
        {!isExtension && <p className="notice">{t("settings_preview_notice")}</p>}
        <Feedback error={store.error} notice={store.notice} />
        {!store.config ? (
          <div className="skeleton" style={{ height: 320 }} />
        ) : (
          <>
            <Step n={1} title={t("setup_access_title")} note={t("setup_access_note")}>
              <AccessChoice store={store} />
            </Step>
            <Step n={2} title={t("setup_quality_title")} note={t("setup_quality_note")}>
              <EngineLevels store={store} />
            </Step>
            <Step n={3} title={t("enh_frame_gen")} note={t("setup_fg_note")}>
              <FrameGenSetup store={store} />
            </Step>
            <Step n={4} title={t("setup_start_title")}>
              <StartSteps store={store} />
            </Step>
            <footer className="setup-foot">
              <button className="btn primary" onClick={() => void finish(store)}>
                {t("setup_done")}
              </button>
              <a className="btn" href="./options.html">
                {t("setup_open_settings")}
              </a>
              <span className="muted">{t("setup_later")}</span>
            </footer>
          </>
        )}
      </main>
    </div>
  );
}
mount(<Setup />);
