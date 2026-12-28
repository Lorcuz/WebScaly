import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  IconActivity,
  IconAlertTriangle,
  IconAdjustmentsHorizontal,
  IconCamera,
  IconChevronDown,
  IconCpu,
  IconEye,
  IconGauge,
  IconLayoutColumns,
  IconPlayerPause,
  IconPlayerPlay,
  IconSettings,
  IconRefresh,
  IconShieldCheck,
  IconSparkles,
  IconX,
} from "@tabler/icons-react";
import {
  BUILTIN_PRESETS,
  PICTURE_KEYS,
  expandPicture,
  switchKey,
  hostLabel,
  hostPattern,
  lowerQuality,
  MULTIPLIERS,
  pictureOf,
  pairedPlayers,
  profileFor,
  siteOrigin,
  type Algorithm,
  type FrameMultiplier,
  type Quality,
  type Settings,
} from "../shared/settings";
import { formatNumber, plural, t, type Key } from "../shared/i18n";
import { engineName, qualityName, rich, useLocale } from "./i18n";
import { adaptiveText, frameGenText, statusText } from "../shared/status-text";
import type { Diagnostics, FrameGenStatus, PlayerStatus } from "../shared/player-status";
import { useStore, type Store } from "./state";
import {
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
const multiplierOptions = () =>
  MULTIPLIERS.map((value: FrameMultiplier) => ({ value, label: value === 1 ? t("frame_gen_off") : `${value}×` }));
const QUALITY_LEVELS: Quality[] = ["fast", "balanced", "quality"];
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
/** The one-click presets of the popup; the others stay in Settings → Presets. */
export const POPUP_PRESETS = ["anime", "live", "stream"] as const;
function firstSentence(text: string) {
  const sentence = text.split(/(?<=\.)\s/)[0];
  return sentence.length > 150 ? sentence.slice(0, 147) + "…" : sentence;
}

/** A switch quicker than this shows no indicator at all, so cached switches never flicker. */
const LOADING_DELAY_MS = 120;
/** After this long the indicator gives way to the player's own status, so it never spins forever. */
const SWITCH_TIMEOUT_MS = 15_000;
/**
 * Follows a change of engine, level, size or frame generation until the video's player runs it: the status is
 * asked for every 100 ms meanwhile (instead of every second), the card keeps the last running player's numbers,
 * and an indicator appears if it takes longer than a moment.
 */
function useSwitching(store: Store) {
  const { config, tab, status, refreshStatus } = store;
  const paused = !!config?.preferences.paused;
  const playing = status?.frames.find((f) => f.videos > 0 && f.origin)?.origin;
  const site = tab?.url && config ? profileFor(tab.url, config) : undefined;
  const selected = (playing && config && profileFor(playing, config)) || site;
  const settings = selected?.settings ?? config?.defaults;
  const key = settings ? switchKey(settings) : "";
  const renderer = status?.renderers.find((r) => r.state === "active") ?? status?.renderers[0];
  const last = useRef<Diagnostics>(undefined);
  const before = useRef<{ key: string; settings: Settings; origin?: string }>(undefined);
  const [want, setWant] = useState<{ key: string; label: Key }>();
  const [visible, setVisible] = useState(false);
  const [slow, setSlow] = useState(false);
  if (renderer?.state === "active") last.current = renderer;
  useEffect(() => {
    if (!settings) return;
    const previous = before.current;
    before.current = { key, settings, origin: selected?.origin };
    // Only a change made to a running player: not the first load, and not another website's profile appearing.
    if (!previous || previous.key === key || previous.origin !== selected?.origin || !last.current) return;
    setSlow(false);
    setWant({
      key,
      label:
        previous.settings.algorithm !== settings.algorithm
          ? "popup_loading_engine"
          : previous.settings.frameGen !== settings.frameGen || previous.settings.frameGenQuality !== settings.frameGenQuality
            ? "popup_loading_frame_gen"
            : "popup_switching_preset",
    });
  }, [key]);
  const settled =
    !!want &&
    (!settings?.enabled ||
      paused ||
      (!!status && !status.renderers.length) ||
      (!!renderer && ["unavailable", "skipped", "disabled"].includes(renderer.state)) ||
      (renderer?.state === "active" && renderer.applied === want.key && !renderer.fgLoading));
  useEffect(() => {
    if (settled) setWant(undefined);
  }, [settled]);
  // A switch made on the video itself is shown too.
  const switching = (!!want && !settled) || (renderer?.state === "loading" && !!renderer.switching && !slow);
  useEffect(() => {
    if (!switching) {
      setVisible(false);
      return;
    }
    const show = setTimeout(() => setVisible(true), LOADING_DELAY_MS);
    const poll = setInterval(refreshStatus, 100);
    const give = setTimeout(() => {
      setWant(undefined);
      setSlow(true);
    }, SWITCH_TIMEOUT_MS);
    return () => {
      clearTimeout(show);
      clearInterval(poll);
      clearTimeout(give);
    };
  }, [switching]);
  useEffect(() => {
    if (renderer?.state === "active") setSlow(false);
  }, [renderer?.state]);
  const held = switching && renderer && ["loading", "waiting", "idle"].includes(renderer.state) ? last.current : undefined;
  return {
    switching,
    card: held,
    label: switching && visible ? (want?.label ?? ("popup_loading_engine" as Key)) : undefined,
    slow,
  };
}

/** How long the frame generation hardware notice stays after a multiplier is turned on. */
const FG_NOTICE_MS = 6000;
export function Popup() {
  useLocale();
  const store = useStore(1000);
  const { config, tab, grants, status, busy } = store;
  // With access to every website (Setup), turning WebScaly on for a website needs no Chrome prompt.
  const all = store.allSites === true;
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);
  const [tuning, setTuning] = useState(false);
  // Turning frame generation on shows a short hardware notice for a few seconds. It floats over the bottom of
  // the popup (fixed, out of the layout), so no state of the popup grows taller.
  const [fgNotice, setFgNotice] = useState(false);
  useEffect(() => {
    if (!fgNotice) return;
    const timer = setTimeout(() => setFgNotice(false), FG_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [fgNotice]);
  useEffect(() => {
    void shortcuts().then(setKeys);
  }, []);
  // The player this popup shows, and what a switch of its settings looks like meanwhile (useSwitching).
  const swap = useSwitching(store);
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
  // Players remembered for this page from an earlier two-step approval show their step before the page's
  // frames are discovered, but only while their access is missing (checked live against Chrome's grants).
  const remembered = current && checked
    ? pairedPlayers(config.pairs, current.origin).filter((player) => {
        const profile = profileFor(player + "/", config);
        return !profile || !grants?.has(hostPattern(profile));
      })
    : [];
  const embeds = [
    ...new Set([...(status?.embeds.filter((e) => !e.approved).map((e) => e.origin) ?? []), ...remembered]),
  ].slice(0, 2);
  // The live status card is left out when the page itself plays nothing and the video is in a player that
  // still needs access: the step card explains that state, and its full explanation then fits the popup.
  const stageShown = allowed && !paused && !(embeds.length > 0 && !renderer && !status?.videos && settings.enabled);
  const editable = allowed && !!target;
  const set = (patch: Partial<Settings>, delay = 0) => store.patch(target, patch, delay);
  const levels = config.preferences.levels;
  // Every picture change goes through expandPicture, so each engine keeps its own values.
  const choose = (patch: Partial<Settings>) => set(expandPicture(settings, patch, levels));
  // The enhancing player of the profile shown here (an embedded player runs another website's profile).
  // Frames answer in any order, so every active player is searched, not only the first one.
  const running = status?.renderers.find(
    (r) => r.state === "active" && (!r.origin || profileFor(r.origin, config)?.origin === selected?.origin),
  );
  // Battery saver runs a lighter level than the one saved: the selector shows the level that actually runs.
  const quality = (running?.adaptiveSteps?.length ? running.picture?.quality : undefined) ?? settings.quality;
  // A sustained slowdown is offered, never applied; "Don't show again" turns the offer off everywhere. The
  // next step is lighter than what runs: under battery saver (Fast, at most 1080p) that is a lower size limit,
  // and the saved quality is left alone.
  const runs =
    running?.adaptiveSteps?.length && running.picture
      ? {
          ...settings,
          algorithm: running.picture.algorithm ?? settings.algorithm,
          quality: running.picture.quality,
          maxHeight: running.picture.maxHeight,
        }
      : settings;
  // While frames are interpolated, the interpolation is lightened first (Quality → Balanced → Fast → fewer frames).
  const lighter = lowerQuality(runs, running?.frameGen?.state === "interpolating");
  const slowdown = editable && !!running?.slowdown && config.preferences.slowdownPrompt && !!lighter;
  // One banner at a time keeps the popup within Chrome's 600 px: a slowdown comes before an engine suggestion.
  // Hidden at once after "Switch", before the next status report clears it.
  // Only camera footage on Anime4K is answered with a suggestion (FSRCNNX); Anime4K is never pushed (recommendEngine).
  const recommend =
    editable && !slowdown && running?.hint === "live" && running.recommend !== settings.algorithm ? running.recommend : undefined;
  // Allowed, on and not paused, yet no player is attached: a reload lets WebScaly find a video that was
  // already playing (an embedded player that still needs access is explained by its own card instead).
  const reloadable = editable && settings.enabled && !paused && !!status && !status.renderers.length;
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

      {checked && current && embeds.length > 0 && (
        <EmbedSteps
          host={host}
          pageAllowed={allowed}
          // With the live status shown as well, one player at a time keeps the popup within Chrome's 600 px;
          // the next one appears once the first is allowed.
          embeds={embeds.slice(0, stageShown ? 1 : 2)}
          // A slowdown offer or an engine suggestion needs the room: the page's own step, already done (the access
          // row above says so), is left out.
          pageStep={!(stageShown && allowed && (slowdown || !!recommend))}
          all={all}
          explain={!stageShown}
          busy={busy || !isExtension}
          // Called straight from the click: Chrome's permission prompt needs the user's gesture.
          allowPage={() => void store.approve(current.origin, current.subdomains, current.settings)}
          allowPlayer={(origin) => void store.approve(origin, false, settings, current.origin)}
        />
      )}

      {stageShown && (
        <Stage
          status={status}
          renderer={swap.card ?? renderer}
          switching={swap.switching}
          loading={swap.label}
          slow={swap.slow}
          enabled={settings.enabled}
          slowdown={slowdown}
          switchTo={lighter?.algorithm && lighter.algorithm !== runs.algorithm ? lighter.algorithm : undefined}
          lower={() => lighter && set(lighter)}
          never={() => void store.preferences({ slowdownPrompt: false })}
          reload={reloadable && tab.id !== undefined ? () => void chrome.tabs.reload(tab.id!) : undefined}
          openViewer={() =>
            void chrome.tabs.create({
              url: chrome.runtime.getURL(`viewer.html?source=${tab.id}`),
            })
          }
          actions={
            // Momentary actions on the playing video, in the card that shows it (icon buttons with their names).
            <div className="card-actions" role="group" aria-label={t("popup_actions_region")}>
              <button
                className="iconbtn"
                aria-label={t("popup_hold_original")}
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
              </button>
              <button
                className="iconbtn"
                aria-label={t("popup_snapshot")}
                disabled={renderer?.state !== "active"}
                data-help={t("popup_snapshot_help")}
                onClick={() => void command("snapshot")}
              >
                <IconCamera size={16} stroke={1.8} aria-hidden="true" />
              </button>
            </div>
          }
        />
      )}

      {/* A slowdown that is being measured says more than the estimate. */}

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
      {recommend && (
        <div className="recommend" role="status" aria-label={t("popup_recommend_region")}>
          <IconSparkles size={16} stroke={1.8} aria-hidden="true" />
          <span>
            {rich("popup_recommend_live", {
              engine: <strong>{engineName(recommend)}</strong>,
            })}
          </span>
          <button className="btn small primary" onClick={() => choose({ algorithm: recommend })}>
            {t("popup_recommend_switch")}
          </button>
          <button
            className="iconbtn small"
            aria-label={t("popup_recommend_dismiss")}
            onClick={() => void tabAction(tab.id, "dismiss-suggestion").then(() => store.refreshStatus())}
          >
            <IconX size={14} stroke={2} aria-hidden="true" />
          </button>
        </div>
      )}
      {/* Two boxes: upscaling (which upscaler, at what quality) and frame generation (multiplier and, while it
          is on, how frames are interpolated). Their labels share one column, so the controls line up. */}
      <section className="picture" aria-label={t("popup_picture_region")} data-rows={settings.frameGen > 1 ? 4 : 3}>
        <div className="pick-box" role="group" aria-label={t("enh_engine")}>
        <span className="label">{t("popup_engine")}</span>
        <Segmented
          label={t("popup_engine")}
          value={settings.algorithm}
          options={engineOptions()}
          disabled={!editable}
          help={t("help_engines")}
          onChange={(algorithm) => choose({ algorithm })}
        />
        <span className="label">{t("popup_quality")}</span>
        <Segmented
          label={t("popup_quality")}
          value={quality}
          options={qualityOptions()}
          disabled={!editable}
          help={t("popup_quality_help")}
          onChange={(quality) => choose({ quality })}
        />
        </div>
        <div className="pick-box" role="group" aria-label={t("enh_frame_gen")}>
        <span className="label" id="fg-label">
          {t("popup_frame_gen_short")}
        </span>
        <Segmented
          label={t("popup_frame_gen")}
          value={settings.frameGen}
          options={multiplierOptions()}
          disabled={!editable}
          help={t("popup_frame_gen_help")}
          onChange={(frameGen) => {
            if (frameGen > 1 && settings.frameGen <= 1) setFgNotice(true);
            else if (frameGen <= 1) setFgNotice(false);
            set({ frameGen });
          }}
        />
        {/* While a multiplier is on, how frames are interpolated: a row like Upscaler and Quality, with each
            mode's one-line hint on hover or focus. Absent while Off, so other states keep their height. */}
        {settings.frameGen > 1 && (
          <>
            <span className="label">{t("popup_frame_gen_quality")}</span>
            <Segmented
              label={t("popup_frame_gen_quality")}
              value={settings.frameGenQuality}
              options={QUALITY_LEVELS.map((q) => ({
                value: q,
                label: qualityName(q),
                help: t(`frame_gen_hint_${q}`),
              }))}
              disabled={!editable}
              help={t("popup_frame_gen_quality_help")}
              onChange={(frameGenQuality) => set({ frameGenQuality })}
            />
          </>
        )}
        </div>
        {selected && current && selected.origin !== current.origin && (
          <span className="player-note">{t("popup_player_settings", { host: hostLabel(selected.origin) })}</span>
        )}
      </section>

      <div className="preset-row" role="group" aria-label={t("popup_presets")}>
        {POPUP_PRESETS.map((id) => {
          const preset = BUILTIN_PRESETS.find((p) => p.id === id)!;
          return (
            <button
              key={id}
              aria-pressed={matches(settings, preset.picture)}
              disabled={!editable}
              data-help={t(`preset_${id}_desc` as Key)}
              onClick={() => choose(preset.picture)}
            >
              {t(`popup_pill_${id}` as Key)}
            </button>
          );
        })}
        {/* "Custom" is highlighted after a manual change (no one-click preset matches) and opens fine-tuning. */}
        <button
          className="tune"
          data-current={!POPUP_PRESETS.some((id) => matches(settings, BUILTIN_PRESETS.find((p) => p.id === id)!.picture))}
          aria-expanded={tuning}
          aria-controls="fine-tune"
          data-help={t("popup_fine_tune_help")}
          onClick={() => setTuning(!tuning)}
        >
          <span>{t("popup_pill_custom")}</span>
          <IconChevronDown size={14} stroke={1.8} aria-hidden="true" />
        </button>
      </div>
      {tuning && (
        <div id="fine-tune" className="fine-tune" role="group" aria-label={t("popup_fine_tune")}>
          {config.presets.length > 0 && (
            <div className="chips" role="group" aria-label={t("popup_presets")}>
              {config.presets.slice(0, 3).map((p) => (
                <button
                  key={p.name}
                  className="chip"
                  aria-pressed={matches(settings, pictureOf(p.settings))}
                  disabled={!editable}
                  onClick={() => choose(pictureOf(p.settings))}
                >
                  {p.name}
                </button>
              ))}
            </div>
          )}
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
            label={t("picture_deblock")}
            value={settings.deblock}
            disabled={!editable}
            help={t("popup_deblock_help")}
            onChange={(deblock) => set({ deblock }, 150)}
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
        </div>
      )}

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
        <button
          className="tool toggle"
          aria-pressed={settings.fpsCounter}
          aria-label={t("popup_fps_counter")}
          disabled={!editable}
          data-help={t("popup_fps_counter_help")}
          onClick={() => set({ fpsCounter: !settings.fpsCounter })}
        >
          <IconGauge size={16} stroke={1.8} aria-hidden="true" />
          FPS
        </button>
        </div>
      </section>

      </>)}
      <Feedback error={store.error} notice={store.notice} compact />
      {fgNotice && settings.frameGen > 1 && (
        <p className="fg-toast" role="status" onClick={() => setFgNotice(false)}>
          <IconAlertTriangle size={14} stroke={1.8} aria-hidden="true" />
          <span>{t("popup_fg_notice")}</span>
        </p>
      )}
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

/**
 * The live card's frame generation badge: "2× · Balanced" while frames are interpolated (with why a lower
 * multiplier runs on hover or focus), otherwise the requested multiplier struck through and the reason in a few
 * words, so it is clear why nothing is interpolated.
 */
function FrameGenBadge({ g }: { g: FrameGenStatus }) {
  if (g.state === "interpolating")
    return (
      <span
        className="fg-badge on"
        tabIndex={g.reason === "capped" ? 0 : undefined}
        data-help={g.reason === "capped" ? t("frame_gen_capped", { requested: g.requested }) : undefined}
      >
        <i aria-hidden="true" />
        {g.multiplier}× · {qualityName(g.quality)}
      </span>
    );
  const reason = g.state === "starting" || !g.reason || g.reason === "capped" ? "measuring" : g.reason;
  const text =
    reason === "display" && g.displayHz > 0
      ? t("popup_fg_display", { hz: Math.round(g.displayHz) })
      : t(`popup_fg_${reason}` as Key);
  return (
    <span className="fg-badge off" tabIndex={0} data-help={frameGenText(g)}>
      <s>{g.requested}×</s> {text}
    </span>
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

/**
 * A player embedded from another website needs its own access: Chrome approves each website separately.
 * The card lists both websites in order, with what each still needs, so the second prompt is expected.
 */
function EmbedSteps({
  host,
  pageAllowed,
  embeds,
  pageStep,
  all,
  explain,
  busy,
  allowPage,
  allowPlayer,
}: {
  host: string;
  pageAllowed: boolean;
  embeds: string[];
  /** Show step 1 (this page); left out once it is done and the popup needs the room. */
  pageStep: boolean;
  all: boolean;
  /** Show why as a paragraph; when the popup is full (live status shown), it is the title's tooltip instead. */
  explain: boolean;
  busy: boolean;
  allowPage: () => void;
  allowPlayer: (origin: string) => void;
}) {
  const why = t(all ? "popup_embed_steps_why_all" : "popup_embed_steps_why");
  return (
    <section className="embed-steps" aria-labelledby="embed-steps-title">
      {explain ? (
        <>
          <h2 id="embed-steps-title">{t("popup_embed_steps_title")}</h2>
          <p>{why}</p>
        </>
      ) : (
        // Same explanation on hover and keyboard focus, described to screen readers.
        <h2 id="embed-steps-title" className="hint-text" tabIndex={0} data-help={why}>
          {t("popup_embed_steps_title")}
        </h2>
      )}
      <ol aria-label={t("popup_embed_steps_region")}>
        {pageStep && (
        <li data-done={pageAllowed}>
          <span className="step-n" aria-hidden="true">1</span>
          <span className="step-site">
            <strong title={host}>{host}</strong>
            <small>{t("popup_embed_step_page")}</small>
          </span>
          {pageAllowed ? (
            <span className="pill ok">{all ? t("popup_turned_on") : t("popup_allowed")}</span>
          ) : (
            <button
              className="btn small"
              aria-label={t(all ? "popup_embed_turn_on_label" : "popup_embed_allow_label", { host })}
              disabled={busy}
              onClick={allowPage}
            >
              {all ? t("popup_embed_turn_on") : t("popup_embed_allow")}
            </button>
          )}
        </li>
        )}
        {embeds.map((origin, i) => {
          const name = hostLabel(origin);
          return (
            <li key={origin} data-done={false}>
              <span className="step-n" aria-hidden="true">{i + 2}</span>
              <span className="step-site">
                <strong title={name}>{name}</strong>
                <small>
                  <span>{t("popup_embed_step_player")}</span>
                  <span className="step-status">{t(all ? "popup_embed_not_on" : "popup_embed_needs")}</span>
                </small>
              </span>
              <button
                className="btn small primary"
                aria-label={t(all ? "popup_embed_turn_on_label" : "popup_embed_allow_label", { host: name })}
                // The player's website is approved after the page, in this order.
                disabled={busy || !pageAllowed}
                onClick={() => allowPlayer(origin)}
              >
                {all ? t("popup_embed_turn_on") : t("popup_embed_allow")}
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Stage({
  status,
  renderer,
  enabled,
  slowdown,
  switchTo,
  lower,
  never,
  reload,
  openViewer,
  actions,
  switching,
  loading,
  slow,
}: {
  /** A choice is being applied (the card keeps the last picture's numbers meanwhile). */
  switching?: boolean;
  /** The loading indicator's text, once the switch has taken long enough to show one. */
  loading?: Key;
  /** The switch is taking much longer than it should. */
  slow?: boolean;
  status: PlayerStatus | null | undefined;
  renderer?: Diagnostics;
  enabled: boolean;
  /** Offer "Lower quality" / "Don't show again" (a sustained slowdown on the profile shown). */
  slowdown: boolean;
  /** The next step changes the upscaler (to Spatial Detail) rather than a level: the button names it. */
  switchTo?: Algorithm;
  lower: () => void;
  never: () => void;
  /** Present when no player is attached: reloading the page lets WebScaly find a video already playing. */
  reload?: () => void;
  openViewer: () => void;
  /** Hold for original and Snapshot, shown on the card's first line. */
  actions?: ReactNode;
}) {
  if (status === undefined)
    return <div className="skeleton" style={{ height: 96 }} aria-hidden="true" />;
  if (renderer?.state === "active") {
    // While frames are interpolated the GPU time is per shown frame, so the budget is too.
    const interpolated = renderer.frameGen?.state === "interpolating" ? renderer.frameGen : undefined,
      budget = renderer.sourceFps > 0 ? 1000 / (renderer.sourceFps * (interpolated?.multiplier ?? 1)) : 0,
      share =
        renderer.gpuMs !== null && budget
          ? Math.min(100, (renderer.gpuMs / budget) * 100)
          : 0;
    const engine = engineName(renderer.algorithm);
    // With frame generation on, its badge (or why it is not running) takes the size's place on the second line
    // and the size moves to the first line; the engine and quality are in the selectors below.
    const fg = renderer.frameGen && renderer.frameGen.requested > 1 ? renderer.frameGen : undefined;
    return (
      <section
        className={`stage${interpolated ? " interpolating" : ""}`}
        aria-label={t("popup_live_region")}
        data-switching={switching || undefined}
      >
        {/* Over the top edge and in place of the head line's text: the card keeps its size. */}
        <i className={`switch-bar${loading ? " on" : ""}`} aria-hidden="true" />
        <div className="stat head">
          {loading ? (
            <span className="label loading" role="status">
              <i className="spinner" aria-hidden="true" />
              <span>{t(loading)}</span>
            </span>
          ) : slowdown ? (
            // The slowdown takes the engine line (the selectors below show the engine), so the offer adds only
            // its buttons and the popup stays within Chrome's 600 px.
            <span className="label note" id="slowdown-text">
              {t("popup_slowdown_text")}
            </span>
          ) : fg ? (
            <span className="label size">{renderer.resolution}</span>
          ) : (
            <span className="label engine">
              {renderer.backend} · {engine}
              {renderer.quality ? ` ${qualityName(renderer.quality)}` : ""}
              {/* FSRCNNX kept the user's choice but skipped its network (the renderer reports what it built). */}
              {renderer.algorithm === "fsrcnnx" && renderer.fsrcnnx === "native" && (
                <span className="path-badge" tabIndex={0} data-help={t("popup_fsrcnnx_native_help")}>
                  {t("popup_fsrcnnx_native")}
                </span>
              )}
            </span>
          )}
          {actions}
        </div>
        <div className="stat">
          {fg ? <FrameGenBadge g={fg} /> : <span className="big">{renderer.resolution}</span>}
          <span className="value">
            {interpolated
              ? `${formatNumber(Math.round(interpolated.originalFps))} → ${formatNumber(Math.round(interpolated.outputFps))} fps`
              : `${formatNumber(renderer.outputFps || renderer.sourceFps, 1)} fps`}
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
        {slowdown ? (
          // In place of the battery note, so the card grows as little as possible.
          <div className="slowdown" role="group" aria-label={t("popup_slowdown_region")} aria-describedby="slowdown-text">
            <button className="btn small primary" onClick={lower}>
              {switchTo ? t("popup_slowdown_switch", { engine: engineName(switchTo) }) : t("popup_slowdown_lower")}
            </button>
            <button className="btn quiet small" onClick={never}>
              {t("popup_slowdown_never")}
            </button>
          </div>
        ) : (
          renderer.adaptive && <p className="note">{adaptiveText(renderer)}</p>
        )}
      </section>
    );
  }
  if (renderer?.state === "unavailable") {
    // Each reason gets its own explanation; the compatibility player only helps with cross-origin frames.
    const [title, text] =
      renderer.reason === "protected"
        ? [t("popup_protected_title"), t("popup_protected_note")]
        : renderer.reason === "graphics"
          ? [t("popup_graphics_title"), firstSentence(statusText(renderer))]
          : renderer.reason === "cross-origin"
            ? [t("popup_cross_origin_title"), t("popup_cross_origin_note")]
            : [t("popup_stopped_title"), `${firstSentence(statusText(renderer))} ${t("popup_retry_hint")}`];
    return (
      <section
        className={`stage ${renderer.reason === "protected" ? "neutral" : "blocked"}`}
        aria-label={t("popup_status_region")}
      >
        <span className="label">{title}</span>
        <p>{text}</p>
        {/* Only cross-origin frames can be helped by sharing the tab; protected (DRM) video never is. */}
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
            : status?.previews
              ? [t("popup_preview_title"), t("popup_preview_text")]
              : [t("popup_no_video_title"), t("popup_no_player_text")];
  // Only when the page shows no video at all: not for previews alone (a reload would not help) and not while a
  // found player is starting.
  const offerReload = !!reload && enabled && !renderer && !status?.videos && !status?.previews;
  return (
    <section className="stage dark" aria-label={t("popup_status_region")} data-switching={switching || undefined}>
      <i className={`switch-bar${loading ? " on" : ""}`} aria-hidden="true" />
      <span className="label">{title}</span>
      <p>{slow ? t("popup_switch_slow") : text}</p>
      {offerReload && (
        <div className="reload">
          <p>{t("popup_reload_hint")}</p>
          <button className="btn small" onClick={reload}>
            <IconRefresh size={14} stroke={1.9} aria-hidden="true" />
            {t("popup_reload")}
          </button>
        </div>
      )}
    </section>
  );
}
