# Changelog

## Unreleased

### Code scanning
- Captions drawn over the enhanced picture: when a cue has no browser conversion, the fallback that strips WebVTT markup now reads the text one character at a time, so no "<" or ">" survives an unclosed or nested tag (CodeQL `js/incomplete-multi-character-sanitization`). The text was already set only as plain text, never parsed as HTML, so this was not exploitable.

## 0.6.0 — 29 November 2026

A clearer first start, a much sharper picture by default and the interface in 13 languages. No new permissions: access to all websites is optional and is requested only if you choose it.

### Setup
- After installation, WebScaly opens a short Setup page with three choices: how Chrome handles website access, the picture quality each engine starts at, and how to start. Settings → Setup opens it again in a new tab. It replaces the "Getting started" section of Settings.
- **Allow on all websites:** Chrome asks you once. Afterwards you turn WebScaly on for a website with one click in its popup, with no further Chrome prompts. WebScaly still runs only on websites you turn on.
- **Ask for each website:** Chrome asks you to approve every website separately, as before. Choosing it after "all websites" removes that access; a confirmation first lists the websites that may need your approval again.
- The same choice is in Settings → Websites, and the popup's wording follows it ("Turn on for this website" instead of "Allow on this website").
- With access to all websites, turning one website off stops enhancement there without removing Chrome's access, and a replace import keeps that access.

### A sharper picture by default
- The default is now the Quality level, with much stronger sharpening and more denoise and deband (Spatial Detail: sharpening 35% → 90%, denoise 12% → 25%, deband off → 30%).
- Fast, Balanced and Quality now each set sharpening, denoise and deband together with the upscaling filter, tuned for each engine; higher levels are sharper and cleaner. FSRCNNX sharpens less than the other engines (up to 55%), because its network already sharpens hard edges and more would add halos; the Low-res rescue preset follows the same limit. Choosing an engine or a quality level in the popup, Settings, the on-video toolbar, a keyboard shortcut or the compatibility player applies them. Setup sets the level each engine starts at; changing it there also updates the websites that use that engine.
- The built-in presets use the new levels.
- Updating from 0.5 or earlier: the default profile and website profiles still at the old default picture (Balanced, sharpening 35%, denoise 12%, no deband) move to the Quality level of their engine. Profiles you adjusted keep your values. See [docs/UPGRADE.md](docs/UPGRADE.md).

### Interface languages
- The interface follows Chrome's language: English, German, Spanish, French, Italian, Japanese, Korean, Portuguese (Brazil), Portuguese (Portugal), Romanian, Russian, Simplified Chinese and Traditional Chinese. Other languages use English.
- Settings → Behavior → Language chooses another language. The change applies at once to every open WebScaly page and to the controls, HUD and messages on the video, without reloading it.
- Messages from the extension's background and on-video status are translated too; technical error details (graphics driver messages, Copy report, raw status) stay in their original language.
- The Japanese translation builds on a community contribution by sosboy-san ([pull request #1](https://github.com/Lorcuz/WebScaly/pull/1)). Thank you!
- The store listing stays in English.

### Known limitations
- Benchmarks were run on one Windows 11 machine with one NVIDIA GPU. AMD and Intel GPUs have not been tested.
- No screen-reader session has been recorded, so screen-reader compatibility is not claimed.
- Translations other than the Japanese contribution have not yet been reviewed by native speakers; corrections are welcome (see [src/locales/README.md](src/locales/README.md)).
- Chrome's own prompt for access to all websites is shown by Chrome and was checked by hand; automated tests simulate Chrome's answer.

## 0.5.0 — 16 November 2026

A quality and reliability update. No new permissions; settings, approvals and presets carry over.

### Picture and playback
- Resizing the player or entering fullscreen no longer interrupts enhancement: only the display-size surfaces are resized, and Anime4K adds or drops only its 2× stage.
- An adaptive quality step no longer shows a black picture while the pipeline rebuilds; steps that only change settings are applied in place.
- A video whose resolution changes while enhancement is starting is no longer enhanced from the wrong part of the frame.
- Adjusting sharpening or colour no longer undoes an adaptive step the graphics card needed.
- Lowering "Skip videos above" applies immediately during playback.
- A playlist or next-episode change on the same player keeps the renderer instead of rebuilding everything.
- While the video element itself is fullscreen with its native controls, WebScaly stops processing frames nobody can see.
- Source FPS stays correct when the graphics card drops frames.

### Graphics and recovery
- If the WebGL fallback loses its graphics context, the native video shows while WebScaly reconnects; if the context does not come back, the popup says so in plain words instead of showing an error code.
- Retired WebGL contexts are released, so repeated restarts no longer hit Chrome's context limit.
- When WebGPU is lost, WebScaly falls back to exactly one WebGL renderer.
- Out-of-memory and validation errors while an engine starts are now detected, so WebScaly can fall back to Spatial Detail instead of failing.
- A permanent failure such as cross-origin video is no longer retried on every play, seek or settings change; the toolbar can still retry it.

### Lighter on your computer
- Spatial Detail does less work when the video already matches the display size (GPU time per frame 0.30–0.33 ms → 0.13 ms on the test machine).
- Anime4K is 4–11% faster, and FSRCNNX starts faster and uses less graphics memory.
- Graphics memory is released 15 s after the last video on a page stops, instead of when the tab closes.
- A tab left in the background for 60 s releases its pipeline and rebuilds it when you return; the original video shows for that short moment.
- Pages without video and hidden tabs no longer run periodic checks, the Settings preview pauses when off-screen, and the HUD updates 4 times a second instead of on every frame.

### Websites and access
- Removing one website stops enhancement only on that website, not in every tab.
- A replace import that keeps the same websites, or a Remove for a website that was already gone, no longer leaves enhancement off until each page is reloaded.
- A replace import that changes a kept website's subdomain scope no longer revokes the access that website was using.
- Ad-sized embedded frames are no longer offered as "players that need access".
- Hover previews and thumbnail clips no longer get their own enhancement; real players still do.
- Players that appear late inside very large pages are still found.
- The toolbar badge keeps its state when Chrome restarts the background worker, and embedded players that register at the same moment are no longer dropped from the list that keyboard shortcuts act on.

### Popup
- Before you allow a website, the popup says exactly what WebScaly reads (the website's address and video frames), that it works on your device and that nothing is uploaded.
- Each problem has its own explanation; only cross-origin video offers the compatibility player. Copy-protected video shows a neutral "Protected" status instead of a red error.
- Toggles and one-off actions are visually distinct, the "Enhance" switch is labelled, and the "skipped" count explains itself on hover or keyboard focus.

### Release quality
- 84 unit tests and 83 browser tests in the public source, plus a type-checking lint step and a GPU image-quality matrix (16 configurations with image checks).

### Known limitations
- Benchmarks were run on one Windows 11 machine with one NVIDIA GPU. AMD and Intel GPUs have not been tested.
- No screen-reader session has been recorded, so screen-reader compatibility is not claimed.
- After disabling and re-enabling the extension, refresh open video tabs so the player attaches again.
- Neural engines need WebGPU; protected, cross-origin or DRM media cannot be enhanced.

## 0.4.1 — 7 November 2026

A reliability update. No new permissions; settings, approvals and presets carry over.

### Picture and player
- The enhanced picture now lines up with the video on pages that have body margins, scrolling or no positioned container.
- Native subtitle tracks stay visible over the enhanced picture: captions are drawn inside the overlay above the player controls and follow the track's on/off state.
- The in-player toolbar and comparison slider adapt to small players, so every button stays inside the video.
- Player control frames that a page moves or reloads no longer receive messages while blank, which removes a rare console error.

### Websites and access
- Website addresses are validated when you add them: wildcard hosts are refused with a clear message, a bare address gets `https://`, and a malformed address no longer leaves Save hanging.
- Websites that differ only by `http` and `https` are labelled so their Remove buttons can be told apart.
- A command sent while the background worker is restarting is no longer undone by a stale authorization check.
- If the background worker cannot answer for a moment, an approved page recovers by itself instead of staying inactive until a later event.

### Settings
- Importing a profile file that contains only websites (**Import and merge**) keeps your current Default profile.
- An import can narrow, but never widen, the access Chrome has granted to an approved website.

### Release quality
- The release verifier no longer fails intermittently on correct packages, and the packaging script uses the current store screenshot names.
- The corresponding-source archive is named `webscaly-<version>-source.zip`.
- Browser and unit tests cover each fix (66 unit and 50 browser tests).

### Known limitations
- After disabling and re-enabling the extension, refresh open video tabs so the player attaches again.
- The in-player toolbar and HUD are drawn above page content, so a page's own modal dialog may appear beneath them.
- Neural engines need WebGPU; protected, cross-origin or DRM media cannot be enhanced.

## 0.4.0 — 20 October 2026

### Picture
- New image pipeline for every engine: anti-aliased capture, a half-float cleanup stage (edge-aware denoise and a new **Deband** filter), the engine, a display-size scaler and a final pass with contrast-adaptive sharpening applied after upscaling.
- **Quality** now matters for every engine: Fast uses bilinear scaling, Balanced Catmull-Rom bicubic, Quality Lanczos-2 with anti-ringing. Spatial Detail no longer relies on a bilinear upscale.
- New **Vibrance**, **Contrast** and **Brightness** controls; sharpening, denoise and deband now apply to every engine.
- The WebGL fallback gains bicubic upscaling and the colour controls.

### Smarter playback
- **Adaptive performance:** when the graphics card falls behind, WebScaly steps down quality, then size, then engine, and says so in the popup and HUD.
- **Skip sharp videos** above a chosen resolution, **battery saver** while unplugged, and **pause everywhere**.
- Content-aware suggestions: the popup offers Anime4K for animation-like video and FSRCNNX for camera footage. It never switches by itself.
- **Snapshots:** save the current enhanced frame as a PNG. **Hold to show original** from the popup or the player toolbar.
- One WebGPU retry after a graphics-driver reset before falling back to WebGL.

### Controls
- **Keyboard shortcuts:** turn enhancement on or off (Alt+Shift+E), toggle the split comparison (Alt+Shift+S), switch engine mode (Alt+Shift+M), plus snapshot and pause without default keys. All are changeable at chrome://extensions/shortcuts.
- **Toolbar badge** shows ON, ! (blocked) or II (paused) per tab.
- **Built-in presets** (Anime, Live action, Low-res rescue, Battery friendly) next to your own.
- The in-player toolbar is compact, hides while you watch, and adds engine switching, snapshot, hold-original and fullscreen that keeps the enhanced picture.

### Interface
- Redesigned popup, settings and compatibility player in the original dark slate and mint, now flatter and quieter. The popup shows engine, resolution, speed and GPU time at a glance and fits without scrolling.
- Settings sections: Enhancement (with a live before/after preview), Websites, Presets, Behavior, Diagnostics, About and a Getting started page on first install.
- Removing a website asks for confirmation. Imports merge by default; replacing everything is a separate, confirmed action.

### Fixes
- Changing a setting no longer re-registers scripts, messages every open tab and re-authorizes every frame; edits apply locally and instantly.
- The player overlay no longer recalculates layout on every video frame.
- The controls frames are sized to their buttons, so their transparent area no longer blocks clicks on the video.
- Small hover previews no longer start a second renderer.
- The on-video status message no longer grows each time the video pauses.
- A settings link to a removed website falls back visibly to the defaults.
- Version numbers come from the manifest.
- Plain `http://` websites work again. The player overlay used an API that browsers expose only on secure pages, so enhancement never started there (since 0.3.0). Browsers also expose WebGPU only on secure pages, so `http://` websites use the WebGL Spatial Detail fallback.
- Seeking or a buffering pause no longer tears down and rebuilds the renderer, which had reset the comparison position and restarted the GPU pipeline.
- Toasts appear below the on-video controls instead of behind the comparison slider.
- The comparison and engine shortcuts now use keys Chrome assigns by default; the earlier Alt+Shift+C and Alt+Shift+A were reserved and stayed unset.
- The player controls no longer post a message to their frame before it has loaded the extension page. On sites such as YouTube this logged "Failed to execute 'postMessage' … target origin … does not match" in the extension's error list each time the controls appeared, changed or were moved (for example entering fullscreen). Frames now receive state only after they announce themselves, and again after any move.
- After WebScaly is reloaded or updated, tabs that were already open stop their old script quietly instead of logging "Extension context invalidated", and a failed snapshot or page restore no longer leaves an unhandled error.
- The corresponding-source archive now includes `docs/LOCAL_VIDEO_ENHANCEMENT.md`, which the README links to.

No new permissions. Existing settings and approvals carry over unchanged.

## Publication documentation — 14 October 2026

- Added the [published Chrome Web Store listing](https://chromewebstore.google.com/detail/webscaly/hdcnniaagmhkocoeahemlpgjecgpchfa) as the recommended installation method and repository website.
- Updated distribution and maintainer documentation to reflect public availability. The extension version remains 0.3.1.

## 0.3.1 — 13 October 2026

- Added the WebScaly repository to Settings → About, with a GitHub icon matching the existing contact links.
- The repository opens in a new tab only when selected. Enhancement, site permissions and local settings are unchanged.
- Updated the store screenshots, package version and corresponding source.

## 0.3.0 — 13 October 2026

Initial public release.

- Spatial Detail, Anime4K CNN and FSRCNNX x2 enhancement at the video's native frame rate.
- Local GPU processing with capability checks, cleanup and a spatial WebGL fallback.
- Website access starts off; one-click Add → Allow, embedded-player approval and immediate revocation.
- Optional isolated player controls, comparison and HUD, all hidden by default.
- Native Chrome and JW-style player controls remain visible above the enhanced video.
- Compact dark/mint popup, refined advanced settings, delayed technical help and reduced-motion support.
- About page with privacy information, contact links and an optional PayPal support QR.
- Original scale logo, public source/build material and third-party notices.

Compatibility depends on the player, browser restrictions and GPU. See docs/COMPATIBILITY.md for validation limits.
