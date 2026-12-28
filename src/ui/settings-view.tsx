import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  IconActivity,
  IconBookmarks,
  IconBulb,
  IconInfoCircle,
  IconKeyboard,
  IconExternalLink,
  IconLifebuoy,
  IconListDetails,
  IconWand,
  IconSparkles,
  IconWorld,
  type Icon,
} from "@tabler/icons-react";
import {
  BUILTIN_PRESETS,
  DEFAULTS,
  ENGINE_KEYS,
  engineDefaults,
  expandPicture,
  PICTURE_KEYS,
  hostLabel,
  siteLabel,
  hostPattern,
  MULTIPLIERS,
  normalizeConfiguration,
  pictureOf,
  type Algorithm,
  type Configuration,
  type EngineLevels,
  type Quality,
  type Settings as SettingsModel,
  type SkipAbove,
} from "../shared/settings";
import { formatNumber, plural, t, type Key } from "../shared/i18n";
import { adaptiveText, frameGenText, statusText } from "../shared/status-text";
import { engineName, errorText, qualityName, useLocale } from "./i18n";
import { AccessChoice, LanguagePicker, openSetup } from "./setup-parts";
import type { Diagnostics } from "../shared/player-status";
import { useStore, settingsFor, type Store, type Target } from "./state";
import { CopyDiagnostics } from "./copy-diagnostics";
import {
  ChoiceCards,
  Disclosure,
  ReadyBadge,
  Feedback,
  Meters,
  ratingText,
  Segmented,
  Shortcut,
  Slider,
  Switch,
  useConfirm,
  type Rating,
} from "./components";
import {
  isExtension,
  openShortcutSettings,
  request,
  shortcuts,
  VERSION,
} from "./client";
import { About } from "./about";
import { Dropdown } from "./dropdown";
import { FrameGenNotice, GpuAdvisor } from "./gpu-advisor";
import { VideoRenderer } from "../core/renderer";
import { fixtureStream } from "../shared/fixture";
import { SITE, SiteLink, WEBSITE } from "./links";
import { resetWarnings } from "./load-gate";

// Section ids are stable (links use them); titles and descriptions are message keys.
const SECTIONS: { id: string; icon: Icon; title: Key; description: Key }[] = [
  { id: "Enhancement", icon: IconSparkles, title: "settings_enhancement", description: "settings_enhancement_desc" },
  { id: "Websites", icon: IconWorld, title: "settings_websites", description: "settings_websites_desc" },
  { id: "Presets", icon: IconBookmarks, title: "settings_presets", description: "settings_presets_desc" },
  { id: "Behavior", icon: IconKeyboard, title: "settings_behavior", description: "settings_behavior_desc" },
  { id: "Diagnostics", icon: IconActivity, title: "settings_diagnostics", description: "settings_diagnostics_desc" },
  { id: "About", icon: IconInfoCircle, title: "settings_about", description: "settings_about_desc" },
];
// Sections that edit settings: only these say when changes are being saved.
const EDITING = new Set(["Enhancement", "Websites", "Presets", "Behavior"]);
// Section names from 0.3 links keep working.
const LEGACY: Record<string, string> = {
  "Video Enhancement": "Enhancement",
  "Site Profiles": "Websites",
  Advanced: "Behavior",
  // "Getting started" became the Setup page (0.6.0).
  Welcome: "Enhancement",
};
const ENGINES = ["spatial", "anime4k", "fsrcnnx"] as const;
const LEVELS_ORDER = ["fast", "balanced", "quality"] as const;
type Level = 1 | 2 | 3;
/**
 * GPU load per engine and quality level, from the time per frame at the 720p working size shown at 1440p
 * (npm run test:gpu on a mid-range card: Spatial Detail 0.9–1.1 ms, Anime4K 1.5, 2.1 and 3.9 ms, FSRCNNX
 * 2.6–2.7 ms at every level, since only its scaling filter changes): up to 1.2 ms low, up to 2.5 ms medium.
 */
const GPU_LOAD: Record<Algorithm, Record<Quality, Level>> = {
  spatial: { fast: 1, balanced: 1, quality: 1 },
  anime4k: { fast: 2, balanced: 2, quality: 3 },
  fsrcnnx: { fast: 3, balanced: 3, quality: 3 },
};
/** What each engine is good at: natural detail (faces, hair, texture) and clean line art (animation). */
const ENGINE_STRENGTHS: Record<Algorithm, { detail: Level; lines: Level }> = {
  spatial: { detail: 1, lines: 1 },
  anime4k: { detail: 2, lines: 3 },
  fsrcnnx: { detail: 3, lines: 2 },
};
/** Cleanup strength of a picture (denoise, deband and deblock together), for preset cards. */
const cleanupLevel = (p: { denoise: number; deband: number; deblock: number }): Level => {
  const sum = p.denoise + p.deband + p.deblock;
  return sum <= 0.55 ? 1 : sum <= 0.95 ? 2 : 3;
};
const engineRatings = (algorithm: Algorithm, quality: Quality): Rating[] => [
  { label: t("meter_detail"), level: ENGINE_STRENGTHS[algorithm].detail },
  { label: t("meter_lines"), level: ENGINE_STRENGTHS[algorithm].lines },
  { label: t("fg_meter_gpu"), level: GPU_LOAD[algorithm][quality] },
];
const multiplierOptions = () => MULTIPLIERS.map((value) => ({ value, label: value === 1 ? t("frame_gen_off") : `${value}×` }));
const FG_MODES = LEVELS_ORDER;
/**
 * How the three interpolation modes compare, on a 1–3 scale: how precisely motion is followed, how well
 * subtitles, interface and edges are protected, and how much GPU time it takes (measured: about 0.8, 1.2 and
 * 1.4 ms per video frame at 2× and 720p on a mid-range card).
 */
const FG_METERS: readonly { key: Key; levels: Record<(typeof FG_MODES)[number], Level> }[] = [
  { key: "fg_meter_motion", levels: { fast: 1, balanced: 2, quality: 3 } },
  { key: "fg_meter_edges", levels: { fast: 2, balanced: 2, quality: 3 } },
  { key: "fg_meter_gpu", levels: { fast: 1, balanced: 2, quality: 3 } },
];
/** Whether this browser offers WebGPU (frame generation needs it); undefined while it is checked. */
function useWebGpu() {
  const [ready, setReady] = useState<boolean>();
  useEffect(() => {
    let live = true;
    void deviceFacts().then((f) => live && setReady(f.webgpu && !f.fallback));
    return () => {
      live = false;
    };
  }, []);
  return ready;
}
const FG_DEFAULTS = { frameGen: 1, frameGenQuality: "balanced", fpsCounter: false } as const;
function FrameGeneration({ settings, set }: { settings: SettingsModel; set: (patch: Partial<SettingsModel>) => void }) {
  const ready = useWebGpu();
  const on = settings.frameGen > 1;
  const shown = 24 * settings.frameGen;
  const unchanged = (Object.keys(FG_DEFAULTS) as (keyof typeof FG_DEFAULTS)[]).every((k) => settings[k] === FG_DEFAULTS[k]);
  return (
    <section className="group card-group" aria-labelledby="fg-title">
      <header>
        <div className="group-heading">
          <h2 id="fg-title">{t("enh_frame_gen")}</h2>
          {ready !== undefined && <ReadyBadge ok={ready}>{t(ready ? "enh_fg_ready" : "enh_fg_unready")}</ReadyBadge>}
          <button
            className="link subtle fg-reset"
            style={{ fontSize: 13 }}
            disabled={unchanged}
            onClick={() => set({ ...FG_DEFAULTS })}
          >
            {t("enh_fg_reset")}
          </button>
        </div>
        <p>{t("enh_frame_gen_note")}</p>
        <p className="group-links">
          <SiteLink href={SITE.frameGen}>{t("link_fg_guide")}</SiteLink>
        </p>
      </header>
      <GpuAdvisor />
      {on && <FrameGenNotice />}
      <div className="rows">
        <Row title={t("enh_frame_gen_multiplier")} note={t("enh_frame_gen_multiplier_note")}>
          <Segmented
            label={t("enh_frame_gen_multiplier")}
            value={settings.frameGen}
            options={multiplierOptions()}
            onChange={(frameGen) => set({ frameGen })}
          />
        </Row>
        <div className="row wide">
          <div className="text">
            <strong id="fg-mode-title">{t("enh_frame_gen_quality")}</strong>
            <small>{t(on ? "enh_fg_modes_note" : "enh_fg_modes_off")}</small>
          </div>
          <ChoiceCards
            labelledBy="fg-mode-title"
            value={settings.frameGenQuality}
            disabled={!on}
            options={FG_MODES.map((mode) => ({
              value: mode,
              title: qualityName(mode),
              tag: t(`frame_gen_hint_${mode}`),
              description: t(`fg_mode_${mode}_desc` as Key),
              ratings: FG_METERS.map((m) => ({ label: t(m.key), level: m.levels[mode] })),
            }))}
            onChange={(frameGenQuality) => set({ frameGenQuality })}
          />
        </div>
        <div className="row fps-row">
          <Switch
            label={t("enh_fps_counter")}
            description={t("enh_fps_counter_desc")}
            checked={settings.fpsCounter}
            onChange={(fpsCounter) => set({ fpsCounter })}
          />
          {/* What the pill looks like on the video, with the multiplier chosen above (24 fps film as the example). */}
          <figure className={`fps-preview${settings.fpsCounter ? "" : " dim"}`} aria-label={t("enh_fps_preview")}>
            <span className={`fps-pill${on ? " fg" : ""}`}>
              {on ? (
                <>
                  24 → <b>{shown}</b> fps
                </>
              ) : (
                <>
                  <b>24</b> fps
                </>
              )}
            </span>
            <figcaption>{t("enh_fps_preview")}</figcaption>
          </figure>
        </div>
      </div>
    </section>
  );
}

/** What a setting changes on screen, then when to use it. */
function Explain({ what, when }: { what: string; when: string }) {
  return (
    <>
      <p>{what}</p>
      <p className="when">
        <IconBulb size={14} stroke={1.8} aria-hidden="true" />
        <span>{when}</span>
      </p>
    </>
  );
}
/**
 * Upscaling: the engine and its quality level as comparison cards (what each is for, what it changes on
 * screen, and the same ratings on every card), with a live pill for what this browser can run.
 */
function Upscaling({
  settings,
  set,
  levels,
  note,
  toggleNote,
}: {
  settings: SettingsModel;
  set: (patch: Partial<SettingsModel>) => void;
  levels: EngineLevels;
  note: string;
  toggleNote: string;
}) {
  const ready = useWebGpu();
  return (
    <section className="group card-group" aria-labelledby="upscaling-title">
      <header>
        <div className="group-heading">
          <h2 id="upscaling-title">{t("enh_engine")}</h2>
          {ready !== undefined && <ReadyBadge ok={ready}>{t(ready ? "enh_hw_webgpu" : "enh_hw_webgl")}</ReadyBadge>}
        </div>
        <p>{note}</p>
        <p className="group-links">
          <SiteLink href={SITE.engines}>{t("link_engines")}</SiteLink>
        </p>
      </header>
      <div className="rows">
        <div className="row">
          <Switch
            label={t("enh_enhance_video")}
            description={toggleNote}
            checked={settings.enabled}
            onChange={(enabled) => set({ enabled })}
          />
        </div>
        <div className="row wide">
          <div className="text">
            <strong id="engine-title">{t("enh_algorithm")}</strong>
            <small>{t("enh_engines_note")}</small>
          </div>
          <ChoiceCards
            labelledBy="engine-title"
            value={settings.algorithm}
            options={ENGINES.map((algorithm) => ({
              value: algorithm,
              title: engineName(algorithm),
              tag: t(`hint_${algorithm}`),
              description: t(`engine_${algorithm}_desc` as Key),
              ratings: engineRatings(algorithm, settings.quality),
              // Anime4K and FSRCNNX run on WebGPU only; without it Spatial Detail runs on WebGL.
              badge:
                algorithm !== "spatial" && ready === false ? (
                  <ReadyBadge ok={false} small>
                    {t("popup_fg_webgl")}
                  </ReadyBadge>
                ) : undefined,
            }))}
            onChange={(algorithm) => set(expandPicture(settings, { algorithm }, levels))}
          />
        </div>
        <div className="row wide">
          <div className="text">
            <strong id="quality-title">{t("enh_quality")}</strong>
            <small>{t("enh_quality_help")}</small>
          </div>
          <ChoiceCards
            labelledBy="quality-title"
            value={settings.quality}
            options={LEVELS_ORDER.map((quality, i) => ({
              value: quality,
              title: qualityName(quality),
              tag: t(`hint_${quality}`),
              description: t(`quality_${quality}_desc` as Key),
              ratings: [
                { label: t("meter_sharpness"), level: (i + 1) as Level },
                { label: t("meter_cleanup"), level: (i + 1) as Level },
                // The GPU rating follows the engine in use (Spatial Detail stays light at every level).
                { label: t("fg_meter_gpu"), level: GPU_LOAD[settings.algorithm][quality] },
              ],
            }))}
            onChange={(quality) => set(expandPicture(settings, { quality }))}
          />
        </div>
      </div>
    </section>
  );
}

export function Settings() {
  const locale = useLocale();
  const params = new URLSearchParams(location.search);
  const [section, setSection] = useState(() => {
    const requested = params.get("section") ?? "Enhancement";
    const id = LEGACY[requested] ?? requested;
    return SECTIONS.some((s) => s.id === id) ? id : "Enhancement";
  });
  // Only Diagnostics shows the video tab's live status: other sections do not poll it, so the page (and its
  // live preview) never renders again for a status tick it does not show.
  const store = useStore(section === "Diagnostics" ? 1500 : 0);
  const [editing, setEditing] = useState<Target>(params.get("profile") ?? undefined);
  const { config } = store;
  const main = useRef<HTMLElement>(null);
  const fits = useFits(main, section, Boolean(config));
  useEffect(() => {
    document.title = `${t(SECTIONS.find((s) => s.id === section)!.title)} · WebScaly`;
  }, [section, locale]);
  // A profile link for a website that was removed falls back to the defaults, visibly.
  useEffect(() => {
    if (config && editing && !config.sites.some((s) => s.origin === editing)) {
      setEditing(undefined);
      store.setNotice(t("settings_profile_missing"));
    }
  }, [config, editing]);
  const select = (id: string) => {
    setSection(id);
    const url = new URL(location.href);
    url.searchParams.set("section", id);
    history.replaceState(null, "", url);
  };
  if (!config)
    return (
      <div className="settings-shell" aria-busy="true">
        <aside className="sidebar">
          <Brand />
        </aside>
        <main className="settings-main">
          <div className="skeleton" style={{ height: 60, width: 320 }} />
          <div className="skeleton" style={{ height: 260 }} />
        </main>
      </div>
    );
  const meta = SECTIONS.find((s) => s.id === section)!;
  const profiled = ["Enhancement", "Presets"].includes(section);
  return (
    <div className="settings-shell">
      <a className="skip-link" href="#settings-content">
        {t("settings_skip")}
      </a>
      <aside className="sidebar">
        <Brand />
        <nav aria-label={t("settings_nav")}>
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              aria-current={section === s.id ? "page" : undefined}
              onClick={() => select(s.id)}
            >
              <s.icon size={19} stroke={1.7} aria-hidden="true" />
              <span>{t(s.title)}</span>
            </button>
          ))}
          {/* Setup is its own page; the mark says it opens in a new tab. */}
          <button className="nav-external" onClick={openSetup} title={t("settings_setup_hint")}>
            <IconWand size={19} stroke={1.7} aria-hidden="true" />
            <span>{t("settings_setup")}</span>
            <IconExternalLink className="external-mark" size={15} stroke={1.7} aria-label={t("settings_setup_hint")} />
          </button>
        </nav>
        <div className="foot">
          <span>{t("settings_foot_privacy")}</span>
          <span>
            <a href={WEBSITE} target="_blank" rel="noopener noreferrer">
              WebScaly
              <span className="visually-hidden"> {t("link_new_tab")}</span>
            </a>{" "}
            {VERSION}
          </span>
        </div>
      </aside>
      <main ref={main} className="settings-main" id="settings-content" tabIndex={-1} data-section={section} data-fits={fits ? "" : undefined}>
        {EDITING.has(section) && <SaveState store={store} />}
        <header className="page-head">
          <div>
            <h1>{t(meta.title)}</h1>
            <p>{t(meta.description)}</p>
          </div>
          {profiled && (
            <div className="field">
              <span className="label" aria-hidden="true">{t("settings_editing_profile")}</span>
              <Dropdown<string>
                label={t("settings_editing_profile")}
                value={editing ?? ""}
                options={[
                  { value: "", label: t("settings_default_profile") },
                  ...config.sites.map((s) => ({ value: s.origin, label: siteLabel(s.origin, config.sites) })),
                ]}
                onChange={(origin) => setEditing(origin || undefined)}
              />
            </div>
          )}
        </header>
        {!isExtension && (
          <p className="notice">{t("settings_preview_notice")}</p>
        )}
        <Feedback error={store.error} notice={store.notice} />
        <div className={`page page-${section.toLowerCase()}`} key={section}>
          {section === "Enhancement" && (
            <Enhancement store={store} target={editing} />
          )}
          {section === "Websites" && (
            <Websites
              store={store}
              edit={(origin) => {
                setEditing(origin);
                select("Enhancement");
              }}
            />
          )}
          {section === "Presets" && <Presets store={store} target={editing} />}
          {section === "Behavior" && <Behavior store={store} />}
          {section === "Diagnostics" && <DiagnosticsPage store={store} />}
          {section === "About" && <About />}
        </div>
      </main>
    </div>
  );
}
/**
 * Whether the page's content ends inside the window: Settings then drops its bottom padding, so a page that
 * fits never scrolls by the padding alone.
 */
function useFits(main: RefObject<HTMLElement | null>, section: string, ready: boolean) {
  const [fits, setFits] = useState(false);
  useLayoutEffect(() => {
    const el = main.current,
      page = el?.querySelector<HTMLElement>(".page");
    if (!el || !page) return;
    // Layout positions rather than boxes: the page's entrance animation moves it for a moment.
    const measure = () => setFits(el.getBoundingClientRect().top + scrollY + page.offsetTop + page.offsetHeight <= innerHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(page);
    // The window's height can change without changing either box (a page taller than the window).
    addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      removeEventListener("resize", measure);
    };
  }, [main, section, ready]);
  return fits;
}
/**
 * Whether the last change was saved, in the space above the page header (it takes no room of its own):
 * "Saving…" while edits are written, "All changes saved" for a few seconds after, and a lasting note when a
 * change failed (the message itself is shown under the header).
 */
function SaveState({ store }: { store: Store }) {
  const [saved, setSaved] = useState(false);
  const wrote = useRef(false);
  useEffect(() => {
    if (store.busy) {
      wrote.current = true;
      setSaved(false);
      return;
    }
    if (!wrote.current) return;
    wrote.current = false;
    setSaved(true);
    const timer = setTimeout(() => setSaved(false), 4000);
    return () => clearTimeout(timer);
  }, [store.busy]);
  const text = store.busy ? t("settings_saving") : store.error ? t("settings_not_saved") : saved ? t("settings_saved") : "";
  return (
    <p className={`save-state${store.error && !store.busy ? " failed" : ""}`} role="status">
      {text}
    </p>
  );
}
function Brand() {
  return (
    <div className="brand">
      <img src="./icons/32.png" width="28" height="28" alt="" />
      <strong>WebScaly</strong>
    </div>
  );
}
function Group({
  title,
  note,
  children,
  aside,
  className = "",
}: {
  title: ReactNode;
  note?: ReactNode;
  children: ReactNode;
  aside?: ReactNode;
  className?: string;
}) {
  return (
    <section className={`group ${className}`.trim()}>
      <header>
        <div className="group-heading">
          <h2>{title}</h2>
          {aside}
        </div>
        {note && <p>{note}</p>}
      </header>
      {children}
    </section>
  );
}
function Row({
  title,
  note,
  children,
  wide = false,
}: {
  title?: ReactNode;
  note?: ReactNode;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className={`row ${wide ? "wide" : ""}`}>
      {title !== undefined && (
        <div className="text">
          <strong>{title}</strong>
          {note && <small>{note}</small>}
        </div>
      )}
      <div className={wide ? "" : "control"}>{children}</div>
    </div>
  );
}

/* ---------- Enhancement ---------- */
/** The detail sliders: setting, label, what it does and when to use it. */
const DETAIL = [
  ["strength", "picture_sharpening", "picture_sharpening_help", "picture_sharpening_when"],
  ["denoise", "picture_denoise", "picture_denoise_help", "picture_denoise_when"],
  ["deband", "picture_deband", "picture_deband_note", "picture_deband_when"],
  ["deblock", "picture_deblock", "picture_deblock_help", "picture_deblock_when"],
] as const satisfies readonly (readonly [keyof SettingsModel, Key, Key, Key])[];
/** Whether the settings already have every value a preset's picture sets. */
const hasPicture = (settings: SettingsModel, picture: Partial<SettingsModel>) =>
  PICTURE_KEYS.every((k) => picture[k] === undefined || picture[k] === settings[k]);
function Enhancement({ store, target }: { store: Store; target: Target }) {
  const config = store.config!;
  const settings = settingsFor(config, target);
  const set = (patch: Partial<SettingsModel>, delay = 0) => store.patch(target, patch, delay);
  const scope = target ? siteLabel(target, config.sites) : "";
  // The settings come first in reading and tab order, in the left column of wide windows; the large live
  // preview with its one-click presets stays in view on the right, so every change is seen while it is made.
  // Stacked (narrow windows) the preview moves above the settings (CSS order), where it stays in reach.
  const controls = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const column = controls.current;
    const main = column?.closest("main");
    if (!column || !main) return;
    // When only the settings column scrolls (wide windows), the wheel over the preview or the title scrolls it.
    const forward = (e: WheelEvent) => {
      if (e.ctrlKey || column.contains(e.target as Node) || getComputedStyle(column).overflowY !== "auto") return;
      const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? column.clientHeight : 1;
      column.scrollBy({ top: e.deltaY * unit });
    };
    main.addEventListener("wheel", forward, { passive: true });
    return () => main.removeEventListener("wheel", forward);
  }, []);
  return (
    <div className="enh">
      <div className="enh-controls" ref={controls}>
      <Upscaling
        settings={settings}
        set={(patch) => set(patch)}
        levels={config.preferences.levels}
        note={target ? t("enh_settings_for", { site: scope }) : t("enh_defaults_note")}
        toggleNote={target ? t("enh_toggle_for", { site: scope }) : t("enh_new_sites_on")}
      />
      <FrameGeneration settings={settings} set={(patch) => set(patch)} />
      <Group
        title={t("enh_detail")}
        note={t("enh_detail_note")}
        aside={
          // Only this engine's quality and detail return to its defaults (its Setup level, Deblock off);
          // colour, size and the other engines' remembered values stay.
          <button
            className="link subtle"
            style={{ fontSize: 13 }}
            disabled={ENGINE_KEYS.every((k) => settings[k] === engineDefaults(settings.algorithm, config.preferences.levels)[k])}
            onClick={() => set(engineDefaults(settings.algorithm, config.preferences.levels))}
          >
            {t("enh_restore_engine", { engine: engineName(settings.algorithm) })}
          </button>
        }
      >
        <div className="rows">
          {DETAIL.map(([key, label, what, when]) => (
            <Row wide key={key}>
              <Slider
                label={t(label)}
                value={settings[key]}
                description={<Explain what={t(what)} when={t(when)} />}
                onChange={(value) => set({ [key]: value }, 150)}
              />
            </Row>
          ))}
        </div>
      </Group>
      <Group
        title={t("enh_colour")}
        aside={
          <button
            className="link subtle"
            style={{ fontSize: 13 }}
            disabled={!settings.vibrance && !settings.contrast && !settings.brightness}
            onClick={() => set({ vibrance: 0, contrast: 0, brightness: 0 })}
          >
            {t("enh_reset_colour")}
          </button>
        }
      >
        <div className="rows">
          {(
            [
              ["vibrance", "picture_vibrance", "picture_vibrance_help"],
              ["contrast", "picture_contrast", "picture_contrast_help"],
              ["brightness", "picture_brightness", "picture_brightness_help"],
            ] as const
          ).map(([key, label, help]) => (
            <Row wide key={key}>
              <Slider
                label={t(label)}
                value={settings[key]}
                min={-1}
                max={1}
                help={t(help)}
                format={(v) => `${v > 0 ? "+" : ""}${Math.round(v * 100)}`}
                onChange={(value) => set({ [key]: value }, 150)}
              />
            </Row>
          ))}
        </div>
      </Group>
      <div className="group-pair">
      <Group title={t("enh_output")}>
        <div className="rows">
          <Row title={t("enh_scale")} note={t("enh_scale_note")}>
            <Segmented
              label={t("enh_scale")}
              value={settings.scale}
              options={[
                { value: "auto", label: t("enh_scale_auto") },
                { value: "native", label: t("enh_scale_native") },
                { value: "1.5", label: "1.5×" },
                { value: "2", label: "2×" },
              ]}
              onChange={(scale) => set({ scale })}
            />
          </Row>
          <Row title={t("enh_height")} note={t("enh_height_note")}>
            <Dropdown<number>
              label={t("enh_height_label")}
              value={settings.maxHeight}
              options={[...new Set([720, 1080, 1440, 2160, settings.maxHeight])]
                .sort((a, b) => a - b)
                .map((h) => ({ value: h, label: `${h}p` }))}
              onChange={(maxHeight) => set({ maxHeight })}
            />
          </Row>
          <Row title={t("enh_skip")} note={t("enh_skip_note")}>
            <Dropdown<SkipAbove>
              label={t("enh_skip")}
              value={settings.skipAbove}
              options={[
                { value: 0, label: t("enh_skip_never") },
                ...([720, 1080, 1440] as const).map((height) => ({ value: height, label: t("enh_skip_above", { height }) })),
              ]}
              onChange={(skipAbove) => set({ skipAbove })}
            />
          </Row>
          <div className="row">
            <Switch
              label={t("enh_adaptive")}
              description={t("enh_adaptive_desc")}
              checked={settings.adaptive}
              onChange={(adaptive) => set({ adaptive })}
            />
          </div>
        </div>
      </Group>
      <Group title={t("enh_on_video")} note={t("enh_on_video_note")}>
        <div className="rows">
          <div className="row">
            <Switch
              label={t("enh_controls")}
              description={t("enh_controls_desc")}
              checked={settings.controls}
              onChange={(controls) => set({ controls })}
            />
          </div>
          <div className="row">
            <Switch
              label={t("enh_compare")}
              description={t("enh_compare_desc")}
              checked={settings.comparison}
              onChange={(comparison) => set({ comparison })}
            />
          </div>
          <div className="row">
            <Switch
              label={t("enh_hud")}
              description={t("enh_hud_desc")}
              checked={settings.hud}
              onChange={(hud) => set({ hud })}
            />
          </div>
        </div>
      </Group>
      </div>
      </div>
      <div className="enh-stage">
        <Preview settings={settings} />
        <PresetPicks
          settings={settings}
          apply={(picture) => set(expandPicture(settings, picture, config.preferences.levels))}
        />
      </div>
    </div>
  );
}

/**
 * The built-in presets as one-click choices under the preview, which shows the result at once. The preset in
 * use is marked; Presets has what each one is for.
 */
function PresetPicks({
  settings,
  apply,
}: {
  settings: SettingsModel;
  apply: (picture: Partial<SettingsModel>) => void;
}) {
  return (
    <div className="preset-picks" role="group" aria-labelledby="preset-picks-title">
      <span className="label" id="preset-picks-title">
        {t("enh_try_preset")}
      </span>
      <div className="chips">
        {BUILTIN_PRESETS.map((p) => (
          <button
            key={p.id}
            className="chip"
            aria-pressed={hasPicture(settings, p.picture)}
            data-help={t(`preset_${p.id}_for` as Key)}
            onClick={() => apply(p.picture)}
          >
            {t(`preset_${p.id}_name` as Key)}
          </button>
        ))}
      </div>
    </div>
  );
}

/** A real renderer on generated footage, split original | enhanced at one scale. */
function Preview({ settings }: { settings: SettingsModel }) {
  const frame = useRef<HTMLDivElement>(null);
  const renderer = useRef<VideoRenderer | undefined>(undefined);
  // The in-preview comparison slider is the real product control; keep its last position.
  const split = useRef(0.5);
  const [state, setState] = useState<"starting" | "running" | "failed">("starting");
  const [backend, setBackend] = useState("");
  const picture = PICTURE_KEYS.map((k) => settings[k]).join("|");
  const effective = (): SettingsModel => ({
    ...settings,
    enabled: true,
    comparison: true,
    split: split.current,
    controls: false,
    hud: false,
    skipAbove: 0,
    adaptive: false,
  });
  useEffect(() => {
    const host = frame.current!;
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.setAttribute("aria-label", t("preview_video_label"));
    host.prepend(video);
    const source = fixtureStream(480, 270, 30, "preview");
    video.srcObject = source.stream;
    let live = true;
    void video
      .play()
      // A preview that starts off screen is paused before playback begins (AbortError); it still gets
      // its renderer, which starts on the first decoded frame once the preview is scrolled into view.
      .catch((e: unknown) => {
        if (!(e instanceof DOMException && e.name === "AbortError")) throw e;
      })
      .then(async () => {
        if (!live) return;
        const r = new VideoRenderer(
          video,
          effective(),
          (p) => (isExtension ? chrome.runtime.getURL(p) : `./${p}`),
          (_s, patch) => {
            if (patch.split !== undefined) split.current = patch.split;
          },
          {
            layout: "preview",
            onState: (d) => {
              if (!live) return;
              setState(d.state === "active" ? "running" : d.state === "unavailable" ? "failed" : "starting");
              setBackend(d.backend ?? "");
            },
          },
        );
        renderer.current = r;
        await r.start();
      })
      .catch(() => {
        if (live) setState("failed");
      });
    // Nothing is drawn or enhanced while the preview is scrolled away or the tab is in the background.
    let onScreen = true;
    const sync = () => {
      const run = onScreen && !document.hidden;
      source.run(run);
      if (run) void video.play().catch(() => {});
      else video.pause();
    };
    const seen = new IntersectionObserver(([entry]) => {
      onScreen = !!entry?.isIntersecting;
      sync();
    });
    seen.observe(host);
    document.addEventListener("visibilitychange", sync);
    return () => {
      seen.disconnect();
      document.removeEventListener("visibilitychange", sync);
      live = false;
      renderer.current?.dispose();
      renderer.current = undefined;
      source.stop();
      video.remove();
    };
  }, []);
  useEffect(() => {
    void renderer.current?.configure(effective());
  }, [picture]);
  return (
    <section className="screen" aria-label={t("preview_region")}>
      <div className="frame-fit">
        <div className="frame" ref={frame}>
          {state === "failed" && (
            <p className="placeholder">{t("preview_failed")}</p>
          )}
        </div>
      </div>
      <p className="caption">
        {backend ? t("preview_caption_backend", { backend }) : t("preview_caption")}
      </p>
    </section>
  );
}

/* ---------- Websites ---------- */
function Websites({ store, edit }: { store: Store; edit: (origin: string) => void }) {
  const config = store.config!;
  const confirm = useConfirm();
  const [address, setAddress] = useState("");
  const [subdomains, setSubdomains] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const replace = useRef(false);
  const all = store.allSites === true;
  const granted = (o: (typeof config.sites)[number]) => !!store.grants?.has(hostPattern(o));
  const remove = async (origin: string) => {
    const host = hostLabel(origin),
      label = siteLabel(origin, config.sites);
    const covered = config.sites.filter(
      (s) => s.origin !== origin && s.subdomains && host.endsWith(`.${hostLabel(s.origin)}`),
    );
    const ok = await confirm({
      title: t("sites_remove_title", { site: label }),
      body: (
        <p>
          {/* With access to all websites, removing a website keeps Chrome's grant (nothing is revoked). */}
          {all ? t("sites_remove_body_all", { site: label }) : t("sites_remove_body", { site: label })}
          {!all && covered.length > 0 &&
            ` ${t("sites_remove_broader", { sites: covered.map((s) => `*.${hostLabel(s.origin)}`).join(", ") })}`}
        </p>
      ),
      confirm: t("sites_remove_confirm"),
      danger: true,
    });
    if (ok) await store.run(() => request("remove", { origin }), t("sites_removed", { site: label }));
  };
  const exportConfig = () => {
    const url = URL.createObjectURL(
      new Blob([// Remembered page/player pairs stay on this device and are never exported.
      JSON.stringify({ ...config, preferences: undefined, pairs: undefined }, null, 2)], {
        type: "application/json",
      }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "webscaly-profiles.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const importConfig = async (input: File) => {
    let imported: Configuration, raw: unknown;
    try {
      if (input.size > 256000) throw new Error(t("error_file_too_large"));
      raw = JSON.parse(await input.text());
      imported = normalizeConfiguration(raw);
    } catch (e) {
      store.reportError(t("error_file_unreadable", { error: errorText(e) }));
      return;
    }
    const mode = replace.current ? "replace" : "merge";
    if (mode === "replace") {
      const dropped = config.sites.filter(
        (s) => !imported.sites.some((i) => i.origin === s.origin),
      );
      const ok = await confirm({
        title: t("sites_replace_title"),
        body: (
          <>
            <p>
              {!dropped.length
                ? t("sites_replace_body")
                : all
                  ? t("sites_replace_body_all")
                  : t("sites_replace_body_revoke")}
            </p>
            {dropped.length > 0 && (
              <ul>
                {dropped.map((s) => (
                  <li key={s.origin}>{siteLabel(s.origin, config.sites)}</li>
                ))}
              </ul>
            )}
          </>
        ),
        confirm: t("sites_replace_confirm"),
        danger: true,
      });
      if (!ok) return;
    }
    await store.run(
      // The file itself goes to the worker, which needs to know whether it had a Default profile.
      () => request("import", { config: raw, mode }),
      plural("sites_imported", imported.sites.length),
    );
  };
  return (
    <>
      <Group title={t("setup_access_title")} note={t("sites_access_note")}>
        <AccessChoice store={store} />
      </Group>
      <Group title={t("sites_add")} note={t("sites_add_note")}>
        <div className="rows">
          <div className="row wide">
            <form
              className="add-site"
              onSubmit={(e) => {
                e.preventDefault();
                void store.approve(address.trim(), subdomains).then((ok) => {
                  if (ok) setAddress("");
                });
              }}
            >
              <input
                className="input"
                aria-label={t("sites_address")}
                placeholder="https://www.example.com"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
              <button
                className="btn primary"
                disabled={store.busy || !address.trim() || !isExtension}
              >
                {t("sites_add_button")}
              </button>
            </form>
          </div>
          <div className="row">
            <Switch
              label={t("sites_subdomains")}
              description={t("sites_subdomains_desc")}
              checked={subdomains}
              onChange={setSubdomains}
            />
          </div>
        </div>
      </Group>
      <Group title={<>{t("sites_list")}<span className="count">{config.sites.length}</span></>}>
        <div className="rows">
          {!config.sites.length ? (
            <p className="empty">{t("sites_empty", { allow: t("popup_allow") })}</p>
          ) : (
            config.sites.map((site) => {
              const host = siteLabel(site.origin, config.sites);
              const ok = granted(site);
              return (
                <div className="row inline site-row" key={site.origin}>
                  <div className="text">
                    <span className="host">{host}</span>
                    <small>
                      {site.subdomains ? t("sites_scope_sub") : t("sites_scope_host")} ·{" "}
                      {engineName(site.settings.algorithm)} ·{" "}
                      {!store.grants
                        ? t("sites_checking")
                        : !ok
                          ? t("sites_not_granted")
                          : site.settings.enabled
                            ? t("common_on")
                            : t("common_off")}
                    </small>
                  </div>
                  <div className="controls">
                    {store.grants && !ok && (
                      <button
                        className="btn small primary"
                        aria-label={t("sites_approve_label", { site: host })}
                        onClick={() => void store.approve(site.origin, site.subdomains, site.settings)}
                      >
                        {t("sites_approve")}
                      </button>
                    )}
                    <button className="btn small" aria-label={t("sites_edit_label", { site: host })} onClick={() => edit(site.origin)}>
                      {t("common_edit")}
                    </button>
                    <button
                      className="btn small danger"
                      aria-label={t("sites_remove_label", { site: host })}
                      onClick={() => void remove(site.origin)}
                    >
                      {t("common_remove")}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </Group>
      <Group
        title={t("sites_backup")}
        note={t("sites_backup_note")}
      >
        <div className="rows">
          <div className="row wide">
            <div className="controls" style={{ justifyContent: "flex-start" }}>
              <button className="btn" onClick={exportConfig}>
                {t("sites_export")}
              </button>
              <button
                className="btn"
                onClick={() => {
                  replace.current = false;
                  file.current?.click();
                }}
              >
                {t("sites_import_merge")}
              </button>
              <button
                className="btn quiet"
                onClick={() => {
                  replace.current = true;
                  file.current?.click();
                }}
              >
                {t("sites_import_replace")}
              </button>
              <input
                ref={file}
                className="visually-hidden"
                type="file"
                accept="application/json"
                aria-label={t("sites_file")}
                tabIndex={-1}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void importConfig(f);
                }}
              />
            </div>
          </div>
        </div>
      </Group>
    </>
  );
}

/* ---------- Presets ---------- */
function Presets({ store, target }: { store: Store; target: Target }) {
  const config = store.config!;
  const settings = settingsFor(config, target);
  const [name, setName] = useState("");
  const confirm = useConfirm();
  const scope = target ? siteLabel(target, config.sites) : "";
  const same = (picture: Partial<SettingsModel>) => hasPicture(settings, picture);
  const save = (presets: Configuration["presets"]) =>
    store.run(() => request("presets", { presets }));
  return (
    <>
      <Group
        title={t("presets_builtin")}
        note={target ? t("presets_builtin_note_site", { site: scope }) : t("presets_builtin_note_default")}
      >
        {/* One row per preset: what it is for and what it changes on screen, the engine and level it sets,
            the same three ratings as the engine cards, and Apply. */}
        <div className="rows preset-list">
          {BUILTIN_PRESETS.map((p) => {
            const inUse = same(p.picture),
              ratings: Rating[] = [
                { label: t("meter_detail"), level: ENGINE_STRENGTHS[p.picture.algorithm].detail },
                { label: t("meter_cleanup"), level: cleanupLevel(p.picture) },
                { label: t("fg_meter_gpu"), level: GPU_LOAD[p.picture.algorithm][p.picture.quality] },
              ];
            return (
              <article className={`preset-item${inUse ? " current" : ""}`} key={p.id} aria-labelledby={`preset-${p.id}`}>
                <span className="mode-name">
                  <span className="mode-title">
                    <strong id={`preset-${p.id}`}>{t(`preset_${p.id}_name` as Key)}</strong>
                    <span className="preset-meta">
                      {engineName(p.picture.algorithm)} · {qualityName(p.picture.quality)}
                    </span>
                  </span>
                  <small>{t(`preset_${p.id}_for` as Key)}</small>
                  <span className="mode-desc">
                    {t(`preset_${p.id}_desc` as Key)}
                    <span className="visually-hidden">{ratingText(ratings)}</span>
                  </span>
                </span>
                <Meters ratings={ratings} />
                <button
                  className={`btn small ${inUse ? "" : "primary"}`}
                  disabled={inUse}
                  onClick={() => store.patch(target, expandPicture(settings, p.picture, config.preferences.levels))}
                >
                  {inUse ? t("presets_in_use") : t("common_apply")}
                </button>
              </article>
            );
          })}
        </div>
      </Group>
      <Group title={t("presets_yours")} note={t("presets_yours_note")}>
        <div className="rows">
          <div className="row wide">
            <form
              className="add-site"
              onSubmit={(e) => {
                e.preventDefault();
                const n = name.trim();
                if (!n) return;
                void save([
                  ...config.presets.filter((p) => p.name !== n),
                  { name: n, settings: { ...DEFAULTS, ...pictureOf(settings) } },
                ]).then((ok) => ok && setName(""));
              }}
            >
              <input
                className="input"
                aria-label={t("presets_name")}
                placeholder={t("presets_name_placeholder")}
                maxLength={50}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <button className="btn" disabled={!name.trim()}>
                {t("presets_save")}
              </button>
            </form>
          </div>
          {config.presets.map((p) => (
            <div className="row" key={p.name}>
              <div className="text">
                <strong>{p.name}</strong>
                <small>
                  {t("presets_user_summary", {
                    engine: engineName(p.settings.algorithm),
                    quality: qualityName(p.settings.quality),
                    sharpen: Math.round(p.settings.strength * 100),
                  })}
                </small>
              </div>
              <div className="controls">
                <button
                  className="btn small"
                  disabled={same(pictureOf(p.settings))}
                  onClick={() => store.patch(target, expandPicture(settings, pictureOf(p.settings), config.preferences.levels))}
                >
                  {t("common_apply")}
                </button>
                <button
                  className="btn small danger"
                  aria-label={t("presets_delete_label", { name: p.name })}
                  onClick={async () => {
                    if (
                      await confirm({
                        title: t("presets_delete_title", { name: p.name }),
                        body: <p>{t("presets_delete_body")}</p>,
                        confirm: t("presets_delete_confirm"),
                        danger: true,
                      })
                    )
                      void save(config.presets.filter((q) => q.name !== p.name));
                  }}
                >
                  {t("common_delete")}
                </button>
              </div>
            </div>
          ))}
        </div>
      </Group>
    </>
  );
}

/* ---------- Behavior ---------- */
const COMMAND_LABELS: Record<string, Key> = {
  "toggle-enhancement": "cmd_toggle_enhancement",
  "toggle-compare": "cmd_toggle_compare",
  "cycle-engine": "cmd_cycle_engine",
  snapshot: "cmd_snapshot",
  "toggle-pause": "cmd_toggle_pause",
};
function Behavior({ store }: { store: Store }) {
  const prefs = store.config!.preferences;
  const [keys, setKeys] = useState<Record<string, string>>({});
  useEffect(() => {
    void shortcuts().then(setKeys);
  }, []);
  // Two balanced columns (settings that apply everywhere | keyboard shortcuts), then compatibility.
  return (
    <>
      <div className="page-columns">
      <div className="page-stack">
      <Group title={t("behavior_language")} note={t("behavior_language_note")}>
        <div className="rows">
          <Row wide>
            <LanguagePicker store={store} />
          </Row>
        </div>
      </Group>
      <Group title={t("behavior_everywhere")}>
        <div className="rows">
          <div className="row">
            <Switch
              label={t("behavior_pause")}
              description={t("behavior_pause_desc")}
              checked={prefs.paused}
              disabled={!isExtension}
              onChange={(paused) => void store.preferences({ paused })}
            />
          </div>
          <div className="row">
            <Switch
              label={t("behavior_battery")}
              description={t("behavior_battery_desc")}
              checked={prefs.batterySaver}
              disabled={!isExtension}
              onChange={(batterySaver) => void store.preferences({ batterySaver })}
            />
          </div>
          <div className="row">
            <Switch
              label={t("behavior_slowdown")}
              description={t("behavior_slowdown_desc")}
              checked={prefs.slowdownPrompt}
              disabled={!isExtension}
              onChange={(slowdownPrompt) => void store.preferences({ slowdownPrompt })}
            />
          </div>
          <Row title={t("gate_reset")} note={t("gate_reset_help")}>
            <button
              className="btn small"
              aria-label={t("gate_reset")}
              disabled={!isExtension}
              onClick={() => void resetWarnings().then(() => store.setNotice(t("gate_reset_done")))}
            >
              {t("gate_reset_button")}
            </button>
          </Row>
        </div>
      </Group>
      </div>
      <Group
        title={t("behavior_shortcuts")}
        note={t("behavior_shortcuts_note")}
        aside={
          <button className="link" style={{ fontSize: 13 }} onClick={openShortcutSettings}>
            {t("behavior_change_shortcuts")}
          </button>
        }
      >
        <div className="rows">
          {Object.entries(COMMAND_LABELS).map(([name, label]) => (
            <div className="row inline" key={name}>
              <div className="text">
                <strong>{t(label)}</strong>
              </div>
              <div className="controls">
                {keys[name] ? <Shortcut keys={keys[name]} /> : <span className="muted">{t("behavior_not_set")}</span>}
              </div>
            </div>
          ))}
        </div>
      </Group>
      </div>
      <Group
        title={t("behavior_compat")}
        note={t("behavior_compat_note")}
      >
        <div className="rows">
          <Row wide>
            <p className="muted measure" style={{ lineHeight: 1.6 }}>
              {t("behavior_compat_text")}
            </p>
          </Row>
          <Row title={t("behavior_benchmark")} note={t("behavior_benchmark_note")}>
            <a className="btn small" href="./benchmark.html" target="_blank" rel="noreferrer">
              {t("behavior_benchmark_open")}
            </a>
          </Row>
        </div>
      </Group>
    </>
  );
}

/* ---------- Diagnostics ---------- */
interface DeviceFacts {
  webgpu: boolean;
  adapter?: string;
  timestamp?: boolean;
  maxTexture?: number;
  fallback?: boolean;
}
async function deviceFacts(): Promise<DeviceFacts> {
  try {
    if (!navigator.gpu) return { webgpu: false };
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return { webgpu: false };
    const info =
      (adapter as GPUAdapter & { info?: GPUAdapterInfo }).info ??
      (await (adapter as GPUAdapter & { requestAdapterInfo?: () => Promise<GPUAdapterInfo> }).requestAdapterInfo?.());
    const name = [info?.vendor, info?.architecture].filter(Boolean).join(" · ");
    return {
      webgpu: true,
      adapter: name || info?.description || "",
      timestamp: adapter.features.has("timestamp-query"),
      maxTexture: adapter.limits.maxTextureDimension2D,
      fallback: (info as GPUAdapterInfo & { isFallbackAdapter?: boolean })?.isFallbackAdapter,
    };
  } catch {
    return { webgpu: false };
  }
}
function DiagnosticsPage({ store }: { store: Store }) {
  const [device, setDevice] = useState<DeviceFacts>();
  useEffect(() => {
    void deviceFacts().then(setDevice);
  }, []);
  const status = store.status;
  const browser = /Chrome\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? t("diag_unknown");
  return (
    <>
      {store.lastError && (
        <Group title={t("diag_last_error")}>
          <pre>{store.lastError}</pre>
          <div>
            <button className="btn small" onClick={store.clearError}>
              {t("diag_clear_error")}
            </button>
          </div>
        </Group>
      )}
      <Group title={t("diag_device")}>
        <dl className="facts">
          <Fact label="Chrome" value={browser} />
          <Fact
            label="WebGPU"
            value={device === undefined ? t("diag_checking") : device.webgpu ? (device.fallback ? t("diag_software") : t("diag_available")) : t("diag_unavailable")}
          />
          <Fact label={t("diag_graphics")} value={device ? (device.webgpu ? device.adapter || t("diag_unnamed_adapter") : "—") : "…"} />
          <Fact label={t("diag_timing")} value={device?.timestamp === undefined ? "—" : device.timestamp ? t("diag_reported") : t("diag_not_reported")} />
          <Fact label={t("diag_texture")} value={device?.maxTexture ? `${device.maxTexture} px` : "—"} />
        </dl>
      </Group>
      <Group
        title={t("diag_tab")}
        aside={<CopyDiagnostics status={status} />}
        note={
          status
            ? `${plural("diag_players", status.videos)} · ${plural("diag_hidden", status.hiddenVideos ?? 0)}`
            : t("diag_open_from_popup")
        }
      >
        {status?.renderers.map((r, i) => <RendererFacts key={i} d={r} />)}
        {status && (
          <Disclosure summary={t("diag_raw")}>
            <pre>{JSON.stringify(status, null, 2)}</pre>
          </Disclosure>
        )}
      </Group>
      <div className="page-columns">
      <Group title={t("diag_how")}>
        <p className="muted measure" style={{ lineHeight: 1.6 }}>
          {t("diag_how_text")}
        </p>
      </Group>
      <Group title={t("diag_help_title")} note={t("diag_help_note")}>
        <div className="rows site-links">
          <a className="contact-link" href={SITE.help} target="_blank" rel="noopener noreferrer">
            <IconLifebuoy size={20} stroke={1.7} aria-hidden="true" />
            <span>
              <small>webscaly.com</small>
              {t("link_help")}
            </span>
            <IconExternalLink className="external-mark" size={16} stroke={1.7} aria-hidden="true" />
            <span className="visually-hidden"> {t("link_new_tab")}</span>
          </a>
          <a className="contact-link" href={SITE.compatibility} target="_blank" rel="noopener noreferrer">
            <IconListDetails size={20} stroke={1.7} aria-hidden="true" />
            <span>
              <small>webscaly.com</small>
              {t("link_compat")}
            </span>
            <IconExternalLink className="external-mark" size={16} stroke={1.7} aria-hidden="true" />
            <span className="visually-hidden"> {t("link_new_tab")}</span>
          </a>
        </div>
      </Group>
      </div>
    </>
  );
}
function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="label">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
function RendererFacts({ d }: { d: Diagnostics }) {
  const budget = d.sourceFps > 0 ? 1000 / d.sourceFps : 0;
  return (
    <dl className="facts">
      <Fact label={t("diag_state")} value={t(`state_${d.state}` as Key)} />
      <Fact label={t("diag_engine")} value={engineName(d.algorithm as Algorithm)} />
      <Fact label={t("diag_backend")} value={d.backend || "—"} />
      <Fact label={t("diag_size")} value={d.resolution || "—"} />
      <Fact label={t("diag_source")} value={`${formatNumber(d.sourceFps, 2)} fps`} />
      <Fact label={t("diag_enhanced")} value={`${formatNumber(d.outputFps, 1)} fps`} />
      <Fact label="GPU" value={d.gpuMs === null ? "—" : budget ? t("diag_gpu_of", { time: formatNumber(d.gpuMs, 2), budget: formatNumber(budget, 1) }) : `${formatNumber(d.gpuMs, 2)} ms`} />
      <Fact label={t("diag_skipped")} value={t("diag_skipped_of", { count: formatNumber(d.dropped), total: formatNumber(d.decoded + d.dropped) })} />
      <Fact label={t("diag_content")} value={d.hint === "animation" ? t("diag_animation") : d.hint === "live" ? t("diag_camera") : "—"} />
      {d.adaptive && <Fact label={t("diag_load")} value={adaptiveText(d)} />}
      {d.frameGen && <Fact label={t("diag_frame_gen")} value={frameGenText(d.frameGen)} />}
      {d.state !== "active" && <Fact label={t("diag_message")} value={statusText(d)} />}
    </dl>
  );
}
