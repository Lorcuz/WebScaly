# Chrome Web Store Listing — WebScaly

Last updated: 2027-01-02. 0.8.7 is prepared for upload; the live listing served 0.7.0 when last checked (2026-12-12). Status: published on the Chrome Web Store.

**Live listing:** [WebScaly on the Chrome Web Store](https://chromewebstore.google.com/detail/webscaly/hdcnniaagmhkocoeahemlpgjecgpchfa). This is the recommended installation method. Source and development releases are available on [GitHub](https://github.com/Lorcuz/WebScaly).

## Store listing fields

| Dashboard field | Value |
| --- | --- |
| Title from package | WebScaly |
| Summary from package | Local video enhancement with WebGPU and WebGL on websites you approve. |
| Category | Entertainment |
| Language | English |
| Global promo video | The YouTube URL of the 0.4.0 presentation once it is published there; leave empty until then. |
| Official URL | https://webscaly.com, once the domain is verified in Google Search Console for the publisher account; leave None until then. |
| Homepage URL | https://webscaly.com |
| Support URL | https://webscaly.com/help/ |
| Mature content | No / off. WebScaly and the supplied original demo imagery contain no mature content. |
| Item support | On / visible. Monitor the support email and GitHub issues. |
| Distribution visibility | Public |
| Regions | All available regions, unless you intentionally limit distribution. |
| Public contact email | lorcuz@webscaly.com |
| Publisher/display name | Lorcuz, if available. Use your verified account details where the dashboard requires them. |

The website, webscaly.com, carries the features, help, privacy policy and download links; the same documents stay public on GitHub. Settings → About links to the repository with a GitHub icon. Official URL is separate from Homepage URL: the Homepage URL needs no verification, while the Official URL shows only after Search Console verifies the domain.

## Detailed description

Paste the plain text from `docs/store/description.txt` into Description (under 16,000 characters):

Enhance the videos you watch, right in your browser. WebScaly sharpens detail, cleans up noise and banding, and upscales video and can add in-between frames on websites you approve, while your usual player keeps control of playback and sound.

See before-and-after comparisons, a tour of the popup and every setting at https://webscaly.com

SMOOTHER MOTION
Real-time frame generation adds 2×, 3× or 4× frames on high-refresh displays, so 24 fps video can play at 48, 72 or 96 fps. Choose Fast, Balanced or Quality interpolation. Scene cuts are never morphed, animation drawn on twos keeps its timing, and audio and playback speed stay untouched. A graphics card advisor suggests a setting for your hardware. Frame generation is off by default, needs WebGPU and needs a capable graphics card.

CHOOSE YOUR ENHANCEMENT
Spatial Detail: light, works on any video.
Anime4K: restores line art and flat colour in animation.
FSRCNNX: reconstructs finer detail in camera footage with 2× upscaling.
Every upscaler is followed by a high-quality scaler (bicubic or Lanczos) and adaptive sharpening at your screen size. The difference shows from the start: each upscaler begins at its Quality level, which sets sharpening, denoise and deband together, and Setup lets you choose where each upscaler starts.

FINE-TUNE THE PICTURE
Adjust sharpening, denoise, deband, vibrance, contrast and brightness. Keep different settings for different websites, or apply a built-in preset: Anime, Live action, Low-res rescue or Battery friendly. A live before/after preview in Settings shows the effect on generated test footage.

SMOOTH PLAYBACK
If your graphics card keeps falling behind, the popup offers to lower quality; WebScaly never lowers it on its own. Resizing the player or going fullscreen keeps the enhanced picture. Graphics memory is released shortly after enhancement stops or a tab stays in the background. Leave already-sharp videos untouched, save battery while unplugged, or pause everything with one click.

A QUIET, COMPACT INTERFACE
The popup shows the upscaler, resolution and speed at a glance. Optional in-player controls, comparison slider, snapshot and performance HUD stay hidden until you turn them on, and the controls hide while you watch. Keyboard shortcuts switch enhancement, comparison and upscaler, and the toolbar badge shows when a video is being enhanced.

YOU CONTROL WEBSITE ACCESS
WebScaly has no website access by default. A short Setup page after installation lets you choose: allow all websites once, so turning WebScaly on for a website takes one click with no further Chrome prompts, or let Chrome ask for each website for the most control. Either way, WebScaly runs only on websites you turn on. Before you turn one on, the popup tells you what WebScaly uses there: the website address and its video frames, on your device only. If a page plays its video in a player from another website, the popup shows both websites as two steps, because Chrome approves each website separately; access stays limited to those websites. Turn websites off, or switch back to asking for each website, whenever you want.

YOUR VIDEOS STAY ON YOUR DEVICE
No accounts, tracking, analytics, cloud processing or automatic uploads. Website addresses, video frames and settings are used locally to provide enhancement. Snapshots are saved only when you ask, to your own downloads. The developer does not receive your browsing activity or videos.

YOUR LANGUAGE
The interface follows Chrome's language and is available in 15 languages: English, German, Spanish, French, Italian, Japanese, Korean, Polish, Portuguese (Brazil and Portugal), Romanian, Russian, Turkish and Chinese (Simplified and Traditional). You can choose another one in Settings.

WHEN DIRECT ACCESS IS RESTRICTED
The optional compatibility player lets you explicitly share your source tab and select the video area; enhancement starts on that area as soon as you select it. Audio remains in the original tab. Nothing is recorded or uploaded.

COMPATIBILITY
Requires Chrome 121 or newer. Performance and available upscalers depend on your browser, GPU and video player. A lighter spatial fallback is available when supported. Protected video and browser security restrictions can prevent enhancement; protected video is left untouched. WebScaly is developed and tested on Windows with an NVIDIA graphics card; other systems and graphics cards may work but have not been tested. Support is not guaranteed for every website or device.

WEBSITE AND SUPPORT
Website: https://webscaly.com
Help and contact: https://webscaly.com/help/
Questions or feedback: lorcuz@webscaly.com
Bug reports: https://github.com/Lorcuz/WebScaly/issues
Privacy policy: https://webscaly.com/privacy/

WebScaly is free, and its source code is published on GitHub. WebScaly-authored code is under the MIT License; the bundled FSRCNNX weights and derived shaders are under LGPL-3.0-or-later, and their corresponding source is included with the extension (see THIRD_PARTY_NOTICES.md). Optional support is available in Settings → About.

## Single purpose — Privacy practices

Locally enhance accessible web video on websites the user explicitly approves.

## What's new in 0.8.5 (paste where release notes are wanted)

New in 0.8.5: real-time frame generation (2×, 3×, 4×) for smoother motion on high-refresh displays, much cleaner on both anime and live action. Also a graphics card advisor, a steadier picture on YouTube and other players, a clearer Settings layout and new dropdown menus. No new permissions; everything still runs on your device.

## Graphics and assets

Use files from the Chrome Web Store handoff folder's `assets/` directory:

| Field | File | Format |
| --- | --- | --- |
| Store icon | icon-128.png | 128×128 PNG |
| Screenshot 1 | 01-player-1280x800.png | 1280×800, 24-bit PNG, no alpha |
| Screenshot 2 | 02-settings-1280x800.png | 1280×800, 24-bit PNG, no alpha |
| Screenshot 3 | 03-popup-1280x800.png | 1280×800, 24-bit PNG, no alpha |
| Screenshot 4 | 04-site-profiles-1280x800.png | 1280×800, 24-bit PNG, no alpha |
| Screenshot 5 | 05-engines-1280x800.png | 1280×800, 24-bit PNG, no alpha |
| Small promo tile | small-promo-440x280.png | 440×280, 24-bit PNG, no alpha |
| Marquee promo tile | marquee-promo-1400x560.png | 1400×560, 24-bit PNG, no alpha |

Screenshots show the current installed extension. Player footage is original and generated locally. Optional comparison/controls are enabled for the demo; all overlays remain hidden by default in a new installation. The popup screenshot is a presentation layout containing an unaltered capture of the actual popup. No website artwork, user history or device report is included. Do not upload `popup-ui.png`, which is a supporting capture rather than a store-sized screenshot.

## Permission explanations — copy each into its field

**storage**

Saves enhancement settings, approved website origins and presets on the user's device. Session storage retains pending website approvals and temporary tab/frame context so approval and access checks recover when the background worker restarts. No settings or diagnostics are synced or sent to the developer.

**scripting**

Loads the bundled video-enhancement content script only on websites the user turned on, with matching Chrome permission. The script finds accessible video elements, enhances their decoded frames and attaches optional player tools. Registrations and active processing are removed when access is revoked.

**activeTab**

Temporarily reads the active website address when the user opens WebScaly from the toolbar or presses a WebScaly keyboard shortcut, so the popup can show the current website and offer Allow on this website, and shortcuts act on that tab. It does not read browsing history or grant ongoing access to all tabs.

**Optional host permissions — http://*/* and https://*/***

Users can choose any ordinary HTTP or HTTPS video website. These optional declarations allow a request for the specific origin, or explicitly selected subdomain scope, after Add/Allow. On the Setup page shown after installation (and in Settings) the user can instead choose "Allow on all websites", which requests both patterns once so that turning WebScaly on for a website needs no further Chrome prompt; "Ask for each website" removes that access again. No host is granted at installation. Even with access to all websites, the content script is registered only for websites the user turned on, and nothing runs on other pages. Both the parent page and an embedded player must be turned on; turning either off stops processing for that page. No cookies, private form data or video content are sent to the developer.

**Web-accessible resource — `ui-frame.html` on http/https pages**

The on-video controls (toolbar and comparison slider) are drawn by `ui-frame.html`, loaded as an isolated extension frame into the enhanced player so that page scripts cannot read or trigger them. The page contains only WebScaly's own controls and no user data. The content script that places it runs only on approved websites.

**Keyboard shortcuts (`commands` manifest key, not a permission)**

Declares optional shortcuts to switch enhancement, comparison and upscaler, save a snapshot or pause. Chrome shows and lets users change them at chrome://extensions/shortcuts. No extra permission or warning is involved.

**Remote code**

Select **No, I am not using remote code**. JavaScript, styles, fonts, enhancement shaders and weights are bundled with the extension. The extension does not download or execute remote code. Optional GitHub/email/Discord/Ko-fi destinations are user-initiated external services, not executable-code dependencies.

## Privacy practices — disclose local handling

Google requires disclosure even when information is only processed or stored locally. For this build, disclose:

The dashboard answers must match this table. Check them whenever this page or the extension changes.

| Data-use checkbox | Select? | Actual handling |
| --- | --- | --- |
| Personally identifiable information | No | No automatic collection of user identity. Voluntary support messages are covered separately in the policy. |
| Health information | No | Not accessed for enhancement. |
| Financial and payment information | No | Donation is handled by Ko-fi; the extension receives no payment details. |
| Authentication information | No | No accounts, password/cookie collection or sign-in. |
| Personal communications | No | Not read by the extension. |
| Location | No | No geolocation collection. |
| Web history | Yes — local website-address handling | Reads current/approved page and player origins to enforce access; stores approved origins locally. With the optional access to all websites (Setup), Chrome also exposes open tabs' addresses; WebScaly only compares them with the websites the user turned on when access or that list changes. It does not keep a browsing-history log or upload URLs. |
| User activity | No | No behavioral tracking, analytics or interaction history. |
| Website content | Yes — local video processing | Decoded video frames or explicitly shared tab images are used locally for enhancement, then discarded; a small thumbnail is analysed locally to suggest an upscaler and to tell drawn from filmed video. Settings and Setup read the graphics card's name to suggest a frame generation setting. A snapshot is saved to the user's downloads only when they ask. Nothing is uploaded or recorded. |

These are disclosures of local handling, not claims of developer-side collection. Do not use a blanket "handles no user data" answer. Use the exact category labels presented by the dashboard and retain the policy's explanation of local-only use.

Check all three certifications: data is not sold to third parties; data is not used for purposes unrelated to the item's core functionality; data is not used to determine creditworthiness or for lending.

**Limited Use statement:** the privacy policy (section "Limited use") and the README state that WebScaly's use of this information complies with the Chrome Web Store User Data Policy, including the Limited Use requirements. Keep that sentence on both pages.

**Privacy policy URL:** https://github.com/Lorcuz/WebScaly/blob/main/PRIVACY.md

This policy is public on GitHub. Keep the URL accessible without sign-in and review it when updating the store item. It describes on-device origins, frames, session context, preferences, diagnostic data, exports, optional tab sharing and voluntary support messages.

## Future updates and review instructions

For a future extension update, use a version newer than the one published on the store, complete the release checks and upload the generated `webscaly-<version>.zip` to the existing item's developer dashboard. The ZIP has `manifest.json` at its root. Keep the GitHub source archive and handoff artwork outside the upload. Preserve the license notices and `compliance/`: they carry the required FSRCNNX source and rebuild material. The source ZIP inside compliance is legal corresponding source, not runtime code.

A repository documentation update does not require a new extension version or store package. Publish future code changes and their corresponding source on GitHub, and update store screenshots, listing text and privacy disclosures when the shipped behavior changes.

Suggested reviewer notes: "WebScaly has no website access on installation. A Setup page opens once after install. It offers 'Ask for each website' (Chrome's prompt per website, as before) or 'Allow on all websites', which requests the declared optional http/https host permissions once; either way the content script is registered only for websites the user turns on, so nothing runs elsewhere. Open an ordinary video page, click the extension, choose Allow on this website and Allow (or Turn on for this website after allowing all websites); enhancement starts automatically. Embedded players need their own approval in addition to the parent page. Before approval the popup states that the website address and video frames are used on the device only. Player Controls/Compare/HUD are off by default. Copy-protected video is detected and left untouched (shown as Protected). The compatibility player requires an explicit Chrome tab-sharing choice. Local processing can be restricted by protected media or pixel-access rules. The bundled compliance archive contains LGPL corresponding source and rebuild instructions."

Use Chrome 121+ with a supported graphics context. No login is required. The supplied local test results do not certify every website, physical GPU or Chrome version. See docs/COMPATIBILITY.md for passed, partial and unverified outcomes. Native browser denial/restart recovery and physical AMD/Intel qualification remain manual validation limits.

## Publication and version history

| Version | Release prepared | Changes | Distribution |
| --- | --- | --- | --- |
| 0.8.7 | 2027-01-02 | Optional feedback page at webscaly.com after uninstalling; the extension itself sends nothing. No new permissions. See CHANGELOG.md. | Not yet published |
| 0.8.6 | 2026-12-21 | Faster and sharper upscalers (Spatial Detail with EASU and RCAS; FSRCNNX fused, without its network where the display does not enlarge the video, Native badge), held drawings used to tell drawn from filmed video, no Anime4K suggestion, frame generation refinements. No new permissions. See CHANGELOG.md. | Not yet published |
| 0.8.5 | 2026-12-12 | Steadier overlay positioning, more robust frame generation for drawn and filmed video, graphics card advisor, new dropdowns, Settings and Setup layout. No new permissions. See CHANGELOG.md. | [GitHub release](https://github.com/Lorcuz/WebScaly/releases/tag/v0.8.5); not yet uploaded to the store |
| 0.8.0 | 2026-12-08 | Real-time frame generation (2×, 3×, 4×; Fast, Balanced, Quality; WebGPU), FPS counter, FG and FPS toolbar buttons, redesigned popup, Settings and Setup, Engine renamed Upscaler, full revocation of all-sites access when switching back to Ask for each website. No new permissions. See CHANGELOG.md. | [GitHub pre-release](https://github.com/Lorcuz/WebScaly/releases/tag/v0.8.0), superseded by 0.8.5 |
| 0.7.0 | 2026-12-04 | One-click presets (Anime, Live action, Compressed, Custom), Deblock, draggable comparison split with badges and keyboard control, 2×/4× loupe, engine suggestion banner and ON* badge, per-engine settings, a slowdown offer instead of automatic quality drops, remembered embedded players, Copy diagnostics, Polish and Turkish (15 languages). No new permissions. See CHANGELOG.md. | Published on the Chrome Web Store · [GitHub release](https://github.com/Lorcuz/WebScaly/releases/tag/v0.7.0) |
| 0.6.0 | 2026-11-29 | Setup page after installation (website access: ask for each website, or allow all websites once through the existing optional host permissions), a much sharper default picture with per-engine quality levels, and the interface in 13 languages. No new permissions. See CHANGELOG.md. | Previously on the Chrome Web Store · [GitHub release](https://github.com/Lorcuz/WebScaly/releases/tag/v0.6.0) |
| 0.5.0 | 2026-11-16 | Quality and reliability: in-place resize and fullscreen, WebGL recovery, lower GPU and memory use, background-tab release, per-website invalidation, clearer popup states and the disclosure next to Allow. No new permissions. See CHANGELOG.md. | Submitted for review · [GitHub release](https://github.com/Lorcuz/WebScaly/releases/tag/v0.5.0) |
| 0.4.1 | 2026-11-07 | Reliability release: overlay alignment, native captions over the enhanced picture, small-player controls, website-address validation, authorization and service-worker recovery, safer profile imports, cross-frame messaging and packaging fixes. No new permissions. | [Current GitHub release](https://github.com/Lorcuz/WebScaly/releases/tag/v0.4.1) |
| 0.4.0 | 2026-10-20 | New image pipeline (quality scalers, adaptive sharpening, deband, colour), adaptive performance, skip-sharp, battery saver, pause, snapshots, hold-original, content suggestions, keyboard shortcuts, toolbar badge, built-in presets, redesigned popup/settings/player controls in the original palette, many reliability and performance fixes. No new permissions. | [GitHub release](https://github.com/Lorcuz/WebScaly/releases/tag/v0.4.0) |
| 0.3.1 | 2026-10-13 | GitHub repository link and icon in About; refreshed UI screenshots and corresponding source. | [Current GitHub release](https://github.com/Lorcuz/WebScaly/releases/tag/v0.3.1) |
| 0.3.0 | 2026-10-13 | Enhancement-only release, opt-in site access, refined interface, About/support, current artwork and corresponding source. | [Earlier GitHub release](https://github.com/Lorcuz/WebScaly/releases/tag/v0.3.0); superseded by 0.3.1 |

The GitHub repository and Chrome Web Store listing are public. This documentation was updated on 14 October 2026 to reflect store publication and recommend the store installation first.

For subsequent releases, verify Add/Allow and revocation in the installed Chrome profile, retain compatibility limits, and keep publisher/contact and any required trader disclosures current. Google and the publisher control review and publication of store updates.

## Primary references

- [Listing fields](https://developer.chrome.com/docs/webstore/cws-dashboard-listing)
- [Image requirements](https://developer.chrome.com/docs/webstore/images)
- [Category guidance](https://developer.chrome.com/docs/webstore/best-practices)
- [Privacy form](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)
- [Local data-handling disclosures](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)
