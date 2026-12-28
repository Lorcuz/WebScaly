// Setup choices shared by the Setup page and Settings: interface language, website access, the default quality
// level of each upscaler and frame generation for websites allowed from now on.
import { useEffect, useState, type ReactNode } from "react";
import { IconShieldLock, IconWorldCheck } from "@tabler/icons-react";
import {
  ALGORITHMS,
  expandPicture,
  LOCALES,
  QUALITIES,
  siteLabel,
  type Algorithm,
  type Language,
} from "../shared/settings";
import { browserLanguage, LOCALE_NAMES, matchLocale, t, type Key } from "../shared/i18n";
import { ALL_SITES, extensionPage, holdsBroadGrant, revokeAllSites } from "../shared/permissions";
import { confirmLoad } from "./load-gate";
import { effectiveMultiplier, estimateDisplayHz } from "../core/frame-pacing";
import { ReadyBadge, Segmented, Shortcut, Switch, useConfirm } from "./components";
import { Dropdown } from "./dropdown";
import { FrameGenNotice, GpuAdvisor } from "./gpu-advisor";
import { isExtension, request, shortcuts } from "./client";
import { engineName, errorText, qualityName, rich, useLocale } from "./i18n";
import { applyLanguage } from "./i18n-page";
import type { Store } from "./state";

/** "Chrome default" plus every language in its own name; a change applies at once to every open page. */
export function LanguagePicker({ store }: { store: Store }) {
  useLocale();
  const language = store.config!.preferences.language;
  const chrome = LOCALE_NAMES[matchLocale(browserLanguage())];
  return (
    <Dropdown<Language>
      className="language-picker"
      label={t("behavior_language")}
      value={language}
      options={[
        { value: "default", label: t("behavior_language_default", { language: chrome }) },
        ...LOCALES.map((locale) => ({ value: locale, label: LOCALE_NAMES[locale], lang: locale })),
      ]}
      onChange={(next) => {
        void applyLanguage(next);
        void store.preferences({ language: next });
      }}
    />
  );
}

function Choice({
  name,
  checked,
  icon,
  title,
  badge,
  children,
  help,
  disabled,
  onSelect,
}: {
  name: string;
  checked: boolean;
  icon: ReactNode;
  title: string;
  badge: string;
  children: ReactNode;
  help: string;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <label className="choice" data-checked={checked} data-help={help}>
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onSelect} />
      <span className="choice-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="choice-text">
        <strong>
          {title} <span className="pill">{badge}</span>
        </strong>
        <span>{children}</span>
      </span>
    </label>
  );
}

/**
 * Website access: once for every website, or Chrome's prompt for each one. Chrome's grant is the state shown,
 * so a change made in Chrome's own menus is reflected here.
 */
export function AccessChoice({ store }: { store: Store }) {
  useLocale();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ key: Key; tone: "ok" | "warn" }>();
  // A scheme-wide grant Chrome keeps although "Ask for each website" was chosen (for example only https, or
  // Site access set to all sites on chrome://extensions): the choice is shown as it really is.
  const [leftover, setLeftover] = useState(false);
  const all = store.allSites;
  // Read again whenever Chrome's grants change (onAdded / onRemoved), not only when the choice does: Site
  // access changed on chrome://extensions, or a grant removed elsewhere, updates the notice at once.
  useEffect(() => {
    if (!isExtension || all !== false) return setLeftover(false);
    let live = true;
    const check = () => void holdsBroadGrant().then((held) => live && setLeftover(held));
    check();
    chrome.permissions.onAdded.addListener(check);
    chrome.permissions.onRemoved.addListener(check);
    return () => {
      live = false;
      chrome.permissions.onAdded.removeListener(check);
      chrome.permissions.onRemoved.removeListener(check);
    };
  }, [all]);
  const openChrome = () => {
    // Chrome's extension page cannot be linked from an extension page; tabs.create may open it.
    void chrome.tabs.create({ url: extensionPage(chrome.runtime.id) }).catch(() => {});
  };
  const chooseAll = () => {
    if (all || !isExtension) return;
    setBusy(true);
    setNote(undefined);
    // Chrome's prompt has to start in this click, before anything is awaited.
    chrome.permissions
      .request({ origins: ALL_SITES })
      .then((granted) => setNote(granted ? { key: "access_granted", tone: "ok" } : { key: "access_declined", tone: "warn" }))
      .catch((e: unknown) => store.reportError(errorText(e)))
      .finally(() => setBusy(false));
  };
  const chooseAsk = async () => {
    if ((!all && !leftover) || !isExtension) return;
    const sites = store.config!.sites;
    const ok = await confirm({
      title: t("access_ask_confirm_title"),
      body: (
        <>
          <p>{sites.length ? t("access_ask_confirm_body") : t("access_ask_confirm_body_none")}</p>
          {sites.length > 0 && (
            <ul>
              {sites.map((s) => (
                <li key={s.origin}>{siteLabel(s.origin, sites)}</li>
              ))}
            </ul>
          )}
        </>
      ),
      confirm: t("access_ask_confirm"),
    });
    if (!ok) return;
    setBusy(true);
    setNote(undefined);
    try {
      const result = await revokeAllSites();
      setLeftover(result.stillAll);
      setNote(result.stillAll ? undefined : { key: "access_asking", tone: "ok" });
    } catch (e) {
      store.reportError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="choices" role="radiogroup" aria-label={t("setup_access_title")} aria-busy={busy || all === undefined}>
      <Choice
        name="access"
        checked={all === true}
        disabled={busy || !isExtension}
        icon={<IconWorldCheck size={22} stroke={1.7} />}
        title={t("access_all_title")}
        badge={t("access_all_badge")}
        help={t("access_all_help")}
        onSelect={chooseAll}
      >
        {t("access_all_text")}
      </Choice>
      <Choice
        name="access"
        checked={all === false}
        disabled={busy || !isExtension}
        icon={<IconShieldLock size={22} stroke={1.7} />}
        title={t("access_ask_title")}
        badge={t("access_ask_badge")}
        help={t("access_ask_help")}
        onSelect={() => void chooseAsk()}
      >
        {t("access_ask_text")}
      </Choice>
      {busy && <p className="choice-note">{t("popup_waiting_chrome")}</p>}
      {note && !busy && (
        <p className={`choice-note ${note.tone}`} role="status">
          {t(note.key)}
        </p>
      )}
      {leftover && !busy && (
        <div className="choice-note warn still-all" role="status">
          <p>{t("access_still_all")}</p>
          <button type="button" className="btn small" onClick={openChrome}>
            {t("access_open_chrome")}
          </button>
        </div>
      )}
    </div>
  );
}

/** The quality level each engine starts with; a higher level also sharpens, denoises and debands more. */
export function EngineLevels({ store }: { store: Store }) {
  useLocale();
  const levels = store.config!.preferences.levels;
  return (
    <div className="rows levels">
      {ALGORITHMS.map((algorithm: Algorithm) => (
        <div className="row wide level-row" key={algorithm}>
          <div className="text">
            <strong>{engineName(algorithm)}</strong>
            <small>{t(`setup_engine_${algorithm}`)}</small>
          </div>
          <Segmented
            label={t("setup_level_label", { engine: engineName(algorithm) })}
            tall
            value={levels[algorithm]}
            options={QUALITIES.map((value) => ({
              value,
              label: qualityName(value),
              hint: t(`setup_level_${value}`),
            }))}
            help={t("setup_quality_help")}
            disabled={!store.config}
            onChange={(quality) => {
              // The level applies to the profiles that use this upscaler: a heavy one is confirmed first.
              const before = { ...store.config!.defaults, ...expandPicture(store.config!.defaults, { algorithm }, levels) };
              void confirmLoad(before, { ...before, ...expandPicture(before, { quality }) }).then(
                (ok) => ok && store.run(() => request("levels", { algorithm, quality })),
              );
            }}
          />
        </div>
      ))}
    </div>
  );
}

/** Whether this browser offers a WebGPU adapter that is not a software fallback (undefined while checking). */
function useWebGpu() {
  const [ready, setReady] = useState<boolean>();
  useEffect(() => {
    let live = true;
    const gpu = (navigator as Navigator & { gpu?: GPU }).gpu;
    void (gpu ? gpu.requestAdapter() : Promise.resolve(null))
      .then((a) => live && setReady(!!a && !(a as GPUAdapter & { info?: { isFallbackAdapter?: boolean } }).info?.isFallbackAdapter))
      .catch(() => live && setReady(false));
    return () => {
      live = false;
    };
  }, []);
  return ready;
}
/** The display's refresh rate, measured from animation frames as the player does (0 while measuring). */
function useDisplayHz() {
  const [hz, setHz] = useState(0);
  useEffect(() => {
    const intervals: number[] = [];
    let frame = 0,
      last = 0;
    const tick = (now: number) => {
      if (last) intervals.push(now - last);
      last = now;
      const measured = intervals.length >= 60 ? estimateDisplayHz(intervals) : 0;
      if (measured) setHz(measured);
      else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);
  return hz;
}
const SETUP_MULTIPLIERS = [1, 2, 3, 4] as const;
const SETUP_MODES = ["fast", "balanced", "quality"] as const;
/**
 * Frame generation for websites allowed from now on: the multiplier, how frames are interpolated and the FPS
 * counter, with what this browser and display allow (WebGPU, and how far 24, 30 and 60 fps video can go).
 */
export function FrameGenSetup({ store }: { store: Store }) {
  useLocale();
  const ready = useWebGpu();
  const hz = useDisplayHz();
  const d = store.config!.defaults;
  const on = d.frameGen > 1;
  const set = (patch: Partial<typeof d>) => void store.patch(undefined, patch);
  return (
    <div className="fg-setup">
      <div className="fg-status" aria-live="polite">
        {ready !== undefined && <ReadyBadge ok={ready}>{t(ready ? "enh_fg_ready" : "enh_fg_unready")}</ReadyBadge>}
        <span className="ready-badge">{hz ? t("setup_fg_display", { hz }) : t("setup_fg_measuring")}</span>
      </div>
      {hz > 0 && (
        <ul className="fg-fit" aria-label={t("setup_fg_fit")}>
          {[24, 30, 60].map((fps) => {
            const k = effectiveMultiplier(4, fps, hz).multiplier;
            return (
              <li key={fps} data-fits={k > 1}>
                {k > 1 ? t("setup_fg_up_to", { fps, k, out: fps * k }) : t("setup_fg_no_room", { fps })}
              </li>
            );
          })}
        </ul>
      )}
      <GpuAdvisor />
      {on && <FrameGenNotice />}
      <div className="rows levels">
        <div className="row wide level-row">
          <div className="text">
            <strong>{t("enh_frame_gen_multiplier")}</strong>
            <small>{t("enh_frame_gen_multiplier_note")}</small>
          </div>
          <Segmented
            label={t("enh_frame_gen_multiplier")}
            value={d.frameGen}
            options={SETUP_MULTIPLIERS.map((value) => ({ value, label: value === 1 ? t("frame_gen_off") : `${value}×` }))}
            onChange={(frameGen) => set({ frameGen })}
          />
        </div>
        <div className="row wide level-row">
          <div className="text">
            <strong>{t("enh_frame_gen_quality")}</strong>
            <small>{t(on ? "enh_fg_modes_note" : "enh_fg_modes_off")}</small>
          </div>
          <Segmented
            label={t("enh_frame_gen_quality")}
            tall
            value={d.frameGenQuality}
            disabled={!on}
            options={SETUP_MODES.map((value) => ({ value, label: qualityName(value), hint: t(`frame_gen_hint_${value}`) }))}
            onChange={(frameGenQuality) => set({ frameGenQuality })}
          />
        </div>
        <div className="row">
          <Switch
            label={t("enh_fps_counter")}
            description={t("enh_fps_counter_desc")}
            checked={d.fpsCounter}
            onChange={(fpsCounter) => set({ fpsCounter })}
          />
        </div>
      </div>
    </div>
  );
}

/** How to start: pin, turn on for a website, what WebScaly reads, watch. */
export function StartSteps({ store }: { store: Store }) {
  useLocale();
  const [keys, setKeys] = useState<Record<string, string>>({});
  useEffect(() => {
    void shortcuts().then(setKeys);
  }, []);
  const button = store.allSites ? t("popup_turn_on") : t("popup_allow");
  return (
    <ol className="steps">
      <li>
        <div>
          <strong>{t("welcome_pin_title")}</strong>
          <p>{t("welcome_pin_text")}</p>
        </div>
      </li>
      <li>
        <div>
          <strong>{t("setup_on_title")}</strong>
          <p>{t(store.allSites ? "setup_on_text_all" : "setup_on_text_ask", { button })}</p>
        </div>
      </li>
      <li>
        <div>
          <strong>{t("welcome_privacy_title")}</strong>
          <p>{t("welcome_privacy_text", { snapshot: t("popup_snapshot") })}</p>
        </div>
      </li>
      <li>
        <div>
          <strong>{t("welcome_watch_title")}</strong>
          <p>
            {keys["toggle-enhancement"]
              ? rich("welcome_watch_text_keys", { badge: <b>ON</b>, keys: <Shortcut keys={keys["toggle-enhancement"]} /> })
              : rich("welcome_watch_text", { badge: <b>ON</b> })}
          </p>
        </div>
      </li>
    </ol>
  );
}
/** Opens the Setup page in a new tab. */
export function openSetup() {
  if (isExtension) void chrome.tabs.create({ url: chrome.runtime.getURL("setup.html") });
  else window.open("./setup.html", "_blank", "noopener");
}
