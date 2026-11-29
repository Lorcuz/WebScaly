import { useEffect, useState } from "react";
import {
  IconActivity,
  IconAdjustmentsHorizontal,
  IconCamera,
  IconCpu,
  IconEye,
  IconLayoutColumns,
  IconPlayerPause,
  IconPlayerPlay,
  IconSettings,
  IconShieldCheck,
} from "@tabler/icons-react";
import {
  BUILTIN_PRESETS,
  PICTURE_KEYS,
  expandPicture,
  hostLabel,
  hostPattern,
  pictureOf,
  profileFor,
  siteOrigin,
  type Algorithm,
  type Quality,
  type Settings,
} from "../shared/settings";
import { formatNumber, plural, t, type Key } from "../shared/i18n";
import { engineName, qualityName, rich, useLocale } from "./i18n";
import { adaptiveText, statusText } from "../shared/status-text";
import type { Diagnostics, PlayerStatus } from "../shared/player-status";
import { useStore } from "./state";
import {
  Disclosure,
  Feedback,
  Segmented,
  Shortcut,
  Slider,
  Switch,
} from "./components";
import {
  isExtension,
  request,
  shortcuts,
  tabAction,
  VERSION,
} from "./client";

// Labels are resolved at render time, so a language change applies to an open popup.
const engineOptions = () =>
  (["spatial", "anime4k", "fsrcnnx"] as Algorithm[]).map((value) => ({ value, label: engineName(value, true) }));
const qualityOptions = () =>
  (["fast", "balanced", "quality"] as Quality[]).map((value) => ({ value, label: qualityName(value) }));
export type Light = "active" | "idle" | "blocked" | "protected" | "paused";
const LIGHT_LABEL: Record<Light, Key> = {
  active: "popup_light_active",
  idle: "popup_light_idle",
  blocked: "popup_light_blocked",
  protected: "popup_light_protected",
  paused: "popup_light_paused",
};
export function lightOf(status: PlayerStatus | null | undefined, paused: boolean): Light {
  const renderers = status?.renderers ?? [];
  if (paused) return "paused";
  if (renderers.some((r) => r.state === "active")) return "active";
  // Copy-protected playback is a limit of the page, not a failure: it gets a neutral state.
  if (renderers.some((r) => r.state === "unavailable" && r.reason !== "protected")) return "blocked";
  if (renderers.some((r) => r.state === "unavailable")) return "protected";
  return "idle";
}
const ms = (v: number) => (v < 10 ? formatNumber(v, 1) : formatNumber(Math.round(v), 0));
const matches = (settings: Settings, picture: Partial<Settings>) =>
  PICTURE_KEYS.every((k) => picture[k] === undefined || picture[k] === settings[k]);
function firstSentence(text: string) {
  const sentence = text.split(/(?<=\.)\s/)[0];
  return sentence.length > 150 ? sentence.slice(0, 147) + "…" : sentence;
}

export function Popup() {
  useLocale();
  const store = useStore(1000);
  const { config, tab, grants, status, busy } = store;
  // With access to every website (Setup), turning WebScaly on for a website needs no Chrome prompt.
  const all = store.allSites === true;
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    void shortcuts().then(setKeys);
  }, []);
  const light = lightOf(status, !!config?.preferences.paused);
  if (!config || !tab)
    return (
      <main className="popup" aria-busy="true">
        <Header light="idle" />
        <div className="skeleton" style={{ height: 112 }} />
        <div className="skeleton" style={{ height: 96 }} />
      </main>
    );
  let origin = "";
  try {
    origin = tab.url ? siteOrigin(tab.url) : "";
  } catch {
    /* Not an http(s) page. */
  }
  const host = origin ? hostLabel(origin) : "";
  const current = tab.url ? profileFor(tab.url, config) : undefined;
  const checked = grants !== undefined;
  const allowed = !!current && !!grants?.has(hostPattern(current));
  const paused = config.preferences.paused;
  // An embedded player uses its own profile; edit the one that is playing.
  const playing = status?.frames.find((f) => f.videos > 0 && f.origin)?.origin;
  const selected = (playing && profileFor(playing, config)) || current;
  const settings = selected?.settings ?? config.defaults;
  const target = selected?.origin;
  const renderer: Diagnostics | undefined =
    status?.renderers.find((r) => r.state === "active") ?? status?.renderers[0];
  const embeds = status?.embeds.filter((e) => !e.approved).slice(0, 2) ?? [];
  const editable = allowed && !!target;
  const set = (patch: Partial<Settings>, delay = 0) => store.patch(target, patch, delay);
  const hint = renderer?.state === "active" ? renderer.hint : "";
  const suggestion: { engine: Algorithm; text: Key } | null =
    hint === "animation" && settings.algorithm !== "anime4k"
      ? { engine: "anime4k", text: "popup_suggest_animation" }
      : hint === "live" && settings.algorithm === "anime4k"
        ? { engine: "fsrcnnx", text: "popup_suggest_live" }
        : null;
  const openSettings = () => {
    const query = new URLSearchParams();
    if (tab.id !== undefined) query.set("tab", String(tab.id));
    if (target) query.set("profile", target);
    if (isExtension)
      void chrome.tabs.create({
        url: chrome.runtime.getURL(`options.html?${query}`),
      });
    else location.assign("./options.html");
  };
  const command = (name: string) =>
    store.run(() => request("command", { command: name, tabId: tab.id }));
  return (
    <main className="popup">
      <Header light={light}>
        <button
          className="iconbtn"
          aria-label={t("popup_pause")}
          aria-pressed={paused}
          data-help={paused ? t("popup_resume_help") : t("popup_pause_help")}
          disabled={!isExtension}
          onClick={() => void store.preferences({ paused: !paused })}
        >
          {paused ? (
            <IconPlayerPlay size={18} stroke={1.8} aria-hidden="true" />
          ) : (
            <IconPlayerPause size={18} stroke={1.8} aria-hidden="true" />
          )}
        </button>
        <button className="iconbtn" aria-label={t("popup_settings")} onClick={openSettings}>
          <IconSettings size={20} stroke={1.7} aria-hidden="true" />
        </button>
      </Header>
      {!isExtension && <p className="preview-label">{t("popup_preview_label")}</p>}

      <section className="site" aria-label={t("popup_site_region")}>
        <strong className="host" title={host}>
          {host || t("popup_no_site")}
        </strong>
        <span className="state">
          {allowed && !paused && !confirming ? (
            <Switch
              className="compact"
              label={t("popup_enhance")}
              checked={settings.enabled}
              disabled={!editable}
              onChange={(enabled) => set({ enabled })}
            />
          ) : !checked || allowed ? null : current ? (
            <span className="pill warn">{t("popup_needs_approval")}</span>
          ) : origin ? (
            <span className="pill">{t("common_off")}</span>
          ) : null}
        </span>
        {!origin ? (
          <p className="actions muted">{t("popup_open_video")}</p>
        ) : !checked ? null : !allowed ? (
          <div className="actions">
            <button
              className="btn primary"
              disabled={!isExtension || busy}
              onClick={() =>
                void store.approve(
                  current?.origin ?? origin,
                  current?.subdomains ?? false,
                  current?.settings ?? config.defaults,
                )
              }
            >
              {busy ? t("popup_waiting_chrome") : all ? t("popup_turn_on") : t("popup_allow")}
            </button>
          </div>
        ) : confirming ? (
          <div className="confirm" role="group" aria-label={t("popup_confirm_region")}>
            <span>{rich(all ? "popup_confirm_turn_off" : "popup_confirm_remove", { host })}</span>
            <div>
              <button
                className="btn danger small"
                onClick={() => {
                  setConfirming(false);
                  void store.run(
                    () => request("remove", { origin }),
                    all ? t("popup_turned_off") : t("popup_removed"),
                  );
                }}
              >
                {all ? t("popup_turn_off") : t("popup_remove_access")}
              </button>
              <button className="btn quiet small" onClick={() => setConfirming(false)}>
                {t("popup_keep")}
              </button>
            </div>
          </div>
        ) : (
          <div className="actions slim">
            {paused ? (
              <>
                <span className="pill">{t("popup_paused_everywhere")}</span>
                <button
                  className="link"
                  onClick={() => void store.preferences({ paused: false })}
                >
                  {t("popup_resume")}
                </button>
              </>
            ) : (
              <span className="pill ok">{all ? t("popup_turned_on") : t("popup_allowed")}</span>
            )}
            <button
              className="link subtle"
              style={{ marginLeft: "auto" }}
              onClick={() => setConfirming(true)}
            >
              {all ? t("popup_turn_off") : t("popup_remove_access")}
            </button>
          </div>
        )}
      </section>

      {allowed && !paused && (
        <Stage
          status={status}
          renderer={renderer}
          enabled={settings.enabled}
          openViewer={() =>
            void chrome.tabs.create({
              url: chrome.runtime.getURL(`viewer.html?source=${tab.id}`),
            })
          }
        />
      )}

      {allowed &&
        embeds.map((e) => (
          <div className="embed" key={e.origin}>
            <span>{rich(all ? "popup_embed_all" : "popup_embed", { host: <strong>{hostLabel(e.origin)}</strong> })}</span>
            <button
              className="btn small"
              aria-label={t(all ? "popup_embed_turn_on_label" : "popup_embed_allow_label", { host: hostLabel(e.origin) })}
              disabled={busy}
              onClick={() => void store.approve(e.origin, false, settings)}
            >
              {all ? t("popup_embed_turn_on") : t("popup_embed_allow")}
            </button>
          </div>
        ))}

      {!allowed && checked && (
        <ul className="explain" aria-label={t("popup_explain_region")}>
          <li>
            <IconShieldCheck size={16} stroke={1.8} aria-hidden="true" />
            {all ? t("popup_explain_sites_all") : t("popup_explain_sites")}
          </li>
          <li>
            <IconCpu size={16} stroke={1.8} aria-hidden="true" />
            {t("popup_explain_privacy")}
          </li>
          <li>
            <IconPlayerPlay size={16} stroke={1.8} aria-hidden="true" />
            {t("popup_explain_player")}
          </li>
        </ul>
      )}
      {allowed && (<>
      <section className="picture" aria-label={t("popup_picture_region")}>
        <span className="label">{t("popup_engine")}</span>
        <Segmented
          label={t("popup_engine")}
          value={settings.algorithm}
          options={engineOptions()}
          disabled={!editable}
          help={t("help_engines")}
          onChange={(algorithm) => set(expandPicture(settings, { algorithm }, config.preferences.levels))}
        />
        <span className="label">{t("popup_quality")}</span>
        <Segmented
          label={t("popup_quality")}
          value={settings.quality}
          options={qualityOptions()}
          disabled={!editable}
          help={t("popup_quality_help")}
          onChange={(quality) => set(expandPicture(settings, { quality }))}
        />
        {selected && current && selected.origin !== current.origin && (
          <span className="player-note">{t("popup_player_settings", { host: hostLabel(selected.origin) })}</span>
        )}
      </section>
      {suggestion && editable && (
        <div className="suggestion">
          <span>{rich(suggestion.text, { engine: <strong>{engineName(suggestion.engine)}</strong> })}</span>
          <button
            className="btn small"
            onClick={() => set(expandPicture(settings, { algorithm: suggestion.engine }, config.preferences.levels))}
          >
            {t("popup_use_engine", { engine: engineName(suggestion.engine) })}
          </button>
        </div>
      )}

      <Disclosure
        summary={t("popup_fine_tune")}
        value={
          [...BUILTIN_PRESETS.map((p) => ({ name: t(`preset_${p.id}_name` as Key), picture: p.picture as Partial<Settings> })), ...config.presets.map((p) => ({ name: p.name, picture: pictureOf(p.settings) }))].find((p) => matches(settings, p.picture))?.name ??
          t("popup_fine_tune_summary", { sharpen: Math.round(settings.strength * 100), deband: Math.round(settings.deband * 100) })
        }
      >
        <div className="block" role="group" aria-label={t("popup_presets")}>
          <span className="label">{t("popup_presets")}</span>
          <div className="chips">
            {BUILTIN_PRESETS.map((p) => (
              <button
                key={p.id}
                className="chip"
                aria-pressed={matches(settings, p.picture)}
                disabled={!editable}
                data-help={t(`preset_${p.id}_desc` as Key)}
                onClick={() => set(p.picture)}
              >
                {t(`preset_${p.id}_name` as Key)}
              </button>
            ))}
            {config.presets.slice(0, 3).map((p) => (
              <button
                key={p.name}
                className="chip"
                aria-pressed={matches(settings, pictureOf(p.settings))}
                disabled={!editable}
                onClick={() => set(pictureOf(p.settings))}
              >
                {p.name}
              </button>
            ))}
          </div>
        </div>
        <Slider
          label={t("picture_sharpening")}
          value={settings.strength}
          disabled={!editable}
          onChange={(strength) => set({ strength }, 150)}
        />
        <Slider
          label={t("picture_denoise")}
          value={settings.denoise}
          disabled={!editable}
          onChange={(denoise) => set({ denoise }, 150)}
        />
        <Slider
          label={t("picture_deband")}
          value={settings.deband}
          disabled={!editable}
          help={t("popup_deband_help")}
          onChange={(deband) => set({ deband }, 150)}
        />
        <Slider
          label={t("picture_vibrance")}
          value={settings.vibrance}
          min={-1}
          max={1}
          disabled={!editable}
          format={(v) => `${v > 0 ? "+" : ""}${Math.round(v * 100)}`}
          onChange={(vibrance) => set({ vibrance }, 150)}
        />
      </Disclosure>

      <section className="tools" aria-label={t("popup_tools_region")}>
        <div className="toggles" role="group" aria-label={t("popup_toggles_region")}>
        <button
          className="tool toggle"
          aria-pressed={settings.comparison}
          disabled={!editable}
          data-help={t("popup_compare_help")}
          onClick={() => set({ comparison: !settings.comparison })}
        >
          <IconLayoutColumns size={16} stroke={1.8} aria-hidden="true" />
          {t("popup_compare")}
        </button>
        <button
          className="tool toggle"
          aria-pressed={settings.controls}
          disabled={!editable}
          data-help={t("popup_controls_help")}
          onClick={() => set({ controls: !settings.controls })}
        >
          <IconAdjustmentsHorizontal size={16} stroke={1.8} aria-hidden="true" />
          {t("popup_controls")}
        </button>
        <button
          className="tool toggle"
          aria-pressed={settings.hud}
          disabled={!editable}
          data-help={t("popup_hud_help")}
          onClick={() => set({ hud: !settings.hud })}
        >
          <IconActivity size={16} stroke={1.8} aria-hidden="true" />
          {t("popup_hud")}
        </button>
        </div>
        <div className="actions-row" role="group" aria-label={t("popup_actions_region")}>
        <button
          className="tool action"
          disabled={renderer?.state !== "active"}
          data-help={t("popup_hold_original_help")}
          onPointerDown={() => void tabAction(tab.id, "original", true)}
          onPointerUp={() => void tabAction(tab.id, "original", false)}
          onPointerLeave={(e) => {
            if (e.buttons) void tabAction(tab.id, "original", false);
          }}
          onKeyDown={(e) => {
            if ((e.key === " " || e.key === "Enter") && !e.repeat)
              void tabAction(tab.id, "original", true);
          }}
          onKeyUp={() => void tabAction(tab.id, "original", false)}
        >
          <IconEye size={16} stroke={1.8} aria-hidden="true" />
          {t("popup_hold_original")}
        </button>
        <button
          className="tool action"
          disabled={renderer?.state !== "active"}
          data-help={t("popup_snapshot_help")}
          onClick={() => void command("snapshot")}
        >
          <IconCamera size={16} stroke={1.8} aria-hidden="true" />
          {t("popup_snapshot")}
        </button>
        </div>
      </section>

      </>)}
      <Feedback error={store.error} notice={store.notice} compact />
      <footer>
        <span>
          {keys["toggle-enhancement"]
            ? rich("popup_shortcut_hint", { keys: <Shortcut keys={keys["toggle-enhancement"]} /> })
            : t("popup_processed")}
        </span>
        <span>{VERSION}</span>
      </footer>
    </main>
  );
}

function Header({ light, children }: { light: Light; children?: React.ReactNode }) {
  return (
    <header className="top">
      <img src="./icons/32.png" width="24" height="24" alt="" />
      <h1>WebScaly</h1>
      <span className="light" data-state={light} role="status">
        <span className="dot" aria-hidden="true" />
        {t(LIGHT_LABEL[light])}
      </span>
      {children}
    </header>
  );
}

function Stage({
  status,
  renderer,
  enabled,
  openViewer,
}: {
  status: PlayerStatus | null | undefined;
  renderer?: Diagnostics;
  enabled: boolean;
  openViewer: () => void;
}) {
  if (status === undefined)
    return <div className="skeleton" style={{ height: 96 }} aria-hidden="true" />;
  if (renderer?.state === "active") {
    const budget = renderer.sourceFps > 0 ? 1000 / renderer.sourceFps : 0,
      share =
        renderer.gpuMs !== null && budget
          ? Math.min(100, (renderer.gpuMs / budget) * 100)
          : 0;
    const engine = engineName(renderer.algorithm);
    return (
      <section className="stage" aria-label={t("popup_live_region")}>
        <div className="stat">
          <span className="label engine">
            {renderer.backend} · {engine}
            {renderer.quality ? ` ${qualityName(renderer.quality)}` : ""}
          </span>
        </div>
        <div className="stat">
          <span className="big">{renderer.resolution}</span>
          <span className="value">
            {formatNumber(renderer.outputFps || renderer.sourceFps, 1)} fps
          </span>
        </div>
        <div className="stat">
          <span className="label">
            {renderer.gpuMs === null
              ? t("popup_gpu_not_reported")
              : budget
                ? t("popup_gpu_budget", { time: ms(renderer.gpuMs), budget: ms(budget) })
                : t("popup_gpu_time", { time: ms(renderer.gpuMs) })}
          </span>
          <span className="label hint-text" tabIndex={0} data-help={t("popup_skipped_help")}>
            {plural("popup_skipped", renderer.dropped)}
          </span>
        </div>
        <div
          className="budget"
          role="meter"
          aria-label={t("hud_budget")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(share)}
        >
          <i className={share > 85 ? "hot" : ""} style={{ width: `${share}%` }} />
        </div>
        {renderer.adaptive && <p className="note">{adaptiveText(renderer)}</p>}
      </section>
    );
  }
  if (renderer?.state === "unavailable") {
    // Each reason gets its own explanation; the compatibility player only helps with cross-origin frames.
    const [title, text] =
      renderer.reason === "protected"
        ? [t("popup_protected_title"), t("popup_protected_text")]
        : renderer.reason === "graphics"
          ? [t("popup_graphics_title"), firstSentence(statusText(renderer))]
          : renderer.reason === "cross-origin"
            ? [t("popup_cross_origin_title"), t("popup_cross_origin_text")]
            : [t("popup_stopped_title"), `${firstSentence(statusText(renderer))} ${t("popup_retry_hint")}`];
    return (
      <section
        className={`stage ${renderer.reason === "protected" ? "neutral" : "blocked"}`}
        aria-label={t("popup_status_region")}
      >
        <span className="label">{title}</span>
        <p>{text}</p>
        {renderer.reason === "cross-origin" && (
          <div>
            <button className="btn small" onClick={openViewer}>
              {t("popup_open_viewer")}
            </button>
          </div>
        )}
      </section>
    );
  }
  const [title, text] =
    renderer?.state === "skipped"
      ? [t("popup_sharp_title"), statusText(renderer)]
      : !enabled || renderer?.state === "disabled"
        ? [t("popup_off_title"), t("popup_off_text")]
        : renderer && ["loading", "waiting"].includes(renderer.state)
          ? [t("popup_preparing_title"), statusText(renderer)]
          : status?.videos
            ? [t("popup_starting_title"), t("popup_starting_text")]
            : [t("popup_no_video_title"), t("popup_no_video_text")];
  return (
    <section className="stage dark" aria-label={t("popup_status_region")}>
      <span className="label">{title}</span>
      <p>{text}</p>
    </section>
  );
}
