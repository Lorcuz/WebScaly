import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  IconActivity,
  IconBookmarks,
  IconInfoCircle,
  IconKeyboard,
  IconExternalLink,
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
  normalizeConfiguration,
  pictureOf,
  type Algorithm,
  type Configuration,
  type Settings as SettingsModel,
  type SkipAbove,
} from "../shared/settings";
import { formatNumber, plural, t, type Key } from "../shared/i18n";
import { adaptiveText, statusText } from "../shared/status-text";
import { engineName, errorText, qualityName, useLocale } from "./i18n";
import { AccessChoice, LanguagePicker, openSetup } from "./setup-parts";
import type { Diagnostics } from "../shared/player-status";
import { useStore, settingsFor, type Store, type Target } from "./state";
import { CopyDiagnostics } from "./copy-diagnostics";
import {
  Disclosure,
  Feedback,
  Segmented,
  Shortcut,
  Slider,
  Switch,
  useConfirm,
} from "./components";
import {
  isExtension,
  openShortcutSettings,
  request,
  shortcuts,
  VERSION,
} from "./client";
import { About } from "./about";
import { VideoRenderer } from "../core/renderer";
import { fixtureStream } from "../shared/fixture";

// Section ids are stable (links use them); titles and descriptions are message keys.
const SECTIONS: { id: string; icon: Icon; title: Key; description: Key }[] = [
  { id: "Enhancement", icon: IconSparkles, title: "settings_enhancement", description: "settings_enhancement_desc" },
  { id: "Websites", icon: IconWorld, title: "settings_websites", description: "settings_websites_desc" },
  { id: "Presets", icon: IconBookmarks, title: "settings_presets", description: "settings_presets_desc" },
  { id: "Behavior", icon: IconKeyboard, title: "settings_behavior", description: "settings_behavior_desc" },
  { id: "Diagnostics", icon: IconActivity, title: "settings_diagnostics", description: "settings_diagnostics_desc" },
  { id: "About", icon: IconInfoCircle, title: "settings_about", description: "settings_about_desc" },
];
// Section names from 0.3 links keep working.
const LEGACY: Record<string, string> = {
  "Video Enhancement": "Enhancement",
  "Site Profiles": "Websites",
  Advanced: "Behavior",
  // "Getting started" became the Setup page (0.6.0).
  Welcome: "Enhancement",
};
const engineOptions = () =>
  (["spatial", "anime4k", "fsrcnnx"] as const).map((value) => ({
    value,
    label: engineName(value),
    hint: t(`hint_${value}`),
  }));
const qualityOptions = () =>
  (["fast", "balanced", "quality"] as const).map((value) => ({
    value,
    label: qualityName(value),
    hint: t(`hint_${value}`),
  }));

export function Settings() {
  const locale = useLocale();
  const store = useStore(1500);
  const params = new URLSearchParams(location.search);
  const [section, setSection] = useState(() => {
    const requested = params.get("section") ?? "Enhancement";
    const id = LEGACY[requested] ?? requested;
    return SECTIONS.some((s) => s.id === id) ? id : "Enhancement";
  });
  const [editing, setEditing] = useState<Target>(params.get("profile") ?? undefined);
  const { config } = store;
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
          <span>WebScaly {VERSION}</span>
        </div>
      </aside>
      <main className="settings-main" id="settings-content" tabIndex={-1}>
        <header className="page-head">
          <div>
            <h1>{t(meta.title)}</h1>
            <p>{t(meta.description)}</p>
          </div>
          {profiled && (
            <label className="field">
              <span className="label">{t("settings_editing_profile")}</span>
              <select
                className="select"
                aria-label={t("settings_editing_profile")}
                value={editing ?? ""}
                onChange={(e) => setEditing(e.target.value || undefined)}
              >
                <option value="">{t("settings_default_profile")}</option>
                {config.sites.map((s) => (
                  <option key={s.origin} value={s.origin}>
                    {siteLabel(s.origin, config.sites)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </header>
        {!isExtension && (
          <p className="notice">{t("settings_preview_notice")}</p>
        )}
        <Feedback error={store.error} notice={store.notice} />
        <div className="page" key={section}>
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
        <footer className="settings-footer">
          <span aria-live="polite">
            {store.busy ? t("settings_saving") : store.error ? t("settings_not_saved") : t("settings_saved")}
          </span>
        </footer>
      </main>
    </div>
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
}: {
  title: ReactNode;
  note?: ReactNode;
  children: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <section className="group">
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
function Enhancement({ store, target }: { store: Store; target: Target }) {
  const config = store.config!;
  const settings = settingsFor(config, target);
  const set = (patch: Partial<SettingsModel>, delay = 0) => store.patch(target, patch, delay);
  const scope = target ? siteLabel(target, config.sites) : "";
  return (
    <>
      <Preview settings={settings} />
      <Group
        title={t("enh_engine")}
        note={target ? t("enh_settings_for", { site: scope }) : t("enh_defaults_note")}
      >
        <div className="rows">
          <div className="row">
            <Switch
              label={t("enh_enhance_video")}
              description={target ? t("enh_toggle_for", { site: scope }) : t("enh_new_sites_on")}
              checked={settings.enabled}
              onChange={(enabled) => set({ enabled })}
            />
          </div>
          <Row wide title={t("enh_algorithm")}>
            <Segmented
              label={t("enh_algorithm")}
              tall
              value={settings.algorithm}
              options={engineOptions()}
              help={t("help_engines")}
              onChange={(algorithm) => set(expandPicture(settings, { algorithm }, config.preferences.levels))}
            />
          </Row>
          <Row wide title={t("enh_quality")}>
            <Segmented
              label={t("enh_quality")}
              tall
              value={settings.quality}
              options={qualityOptions()}
              help={t("enh_quality_help")}
              onChange={(quality) => set(expandPicture(settings, { quality }))}
            />
          </Row>
        </div>
      </Group>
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
          <Row wide>
            <Slider
              label={t("picture_sharpening")}
              value={settings.strength}
              help={t("picture_sharpening_help")}
              onChange={(strength) => set({ strength }, 150)}
            />
          </Row>
          <Row wide>
            <Slider
              label={t("picture_denoise")}
              value={settings.denoise}
              help={t("picture_denoise_help")}
              onChange={(denoise) => set({ denoise }, 150)}
            />
          </Row>
          <Row wide>
            <Slider
              label={t("picture_deband")}
              value={settings.deband}
              help={t("picture_deband_note")}
              onChange={(deband) => set({ deband }, 150)}
            />
          </Row>
          <Row wide>
            <Slider
              label={t("picture_deblock")}
              value={settings.deblock}
              help={t("picture_deblock_help")}
              onChange={(deblock) => set({ deblock }, 150)}
            />
          </Row>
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
            <select
              className="select"
              aria-label={t("enh_height_label")}
              value={settings.maxHeight}
              onChange={(e) => set({ maxHeight: Number(e.target.value) })}
            >
              {[...new Set([720, 1080, 1440, 2160, settings.maxHeight])]
                .sort((a, b) => a - b)
                .map((h) => (
                  <option key={h} value={h}>
                    {h}p
                  </option>
                ))}
            </select>
          </Row>
          <Row title={t("enh_skip")} note={t("enh_skip_note")}>
            <select
              className="select"
              aria-label={t("enh_skip")}
              value={settings.skipAbove}
              onChange={(e) => set({ skipAbove: Number(e.target.value) as SkipAbove })}
            >
              <option value={0}>{t("enh_skip_never")}</option>
              {[720, 1080, 1440].map((height) => (
                <option key={height} value={height}>
                  {t("enh_skip_above", { height })}
                </option>
              ))}
            </select>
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
    </>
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
      .catch(() => live && setState("failed"));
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
      <div className="frame" ref={frame}>
        {state === "failed" && (
          <p className="placeholder">{t("preview_failed")}</p>
        )}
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
                <div className="row site-row" key={site.origin}>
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
  const same = (picture: Partial<SettingsModel>) =>
    PICTURE_KEYS.every((k) => picture[k] === undefined || picture[k] === settings[k]);
  const save = (presets: Configuration["presets"]) =>
    store.run(() => request("presets", { presets }));
  return (
    <>
      <Group
        title={t("presets_builtin")}
        note={target ? t("presets_builtin_note_site", { site: scope }) : t("presets_builtin_note_default")}
      >
        <div className="rows">
          {BUILTIN_PRESETS.map((p) => (
            <div className="row" key={p.id}>
              <div className="text">
                <strong>{t(`preset_${p.id}_name` as Key)}</strong>
                <small>
                  {t(`preset_${p.id}_desc` as Key)} {engineName(p.picture.algorithm)} ·{" "}
                  {qualityName(p.picture.quality)}
                </small>
              </div>
              <div className="controls">
                <button
                  className={`btn small ${same(p.picture) ? "" : "primary"}`}
                  disabled={same(p.picture)}
                  onClick={() => store.patch(target, expandPicture(settings, p.picture, config.preferences.levels))}
                >
                  {same(p.picture) ? t("presets_in_use") : t("common_apply")}
                </button>
              </div>
            </div>
          ))}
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
  return (
    <>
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
        </div>
      </Group>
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
            <div className="row" key={name}>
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
      <Group
        title={t("behavior_compat")}
        note={t("behavior_compat_note")}
      >
        <div className="rows">
          <Row wide>
            <p className="muted" style={{ lineHeight: 1.6 }}>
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
      <Group title={t("diag_how")}>
        <p className="muted" style={{ lineHeight: 1.6, maxWidth: "72ch" }}>
          {t("diag_how_text")}
        </p>
      </Group>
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
      {d.state !== "active" && <Fact label={t("diag_message")} value={statusText(d)} />}
    </dl>
  );
}
