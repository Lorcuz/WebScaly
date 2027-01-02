<p align="center"><img src="public/icons/128.png" width="80" height="80" alt="WebScaly"></p>

<h1 align="center">WebScaly</h1>
<p align="center">Local video upscaling and real-time frame generation for Chrome.</p>
<p align="center">Version 0.8.7 · Chrome 121 or newer · No accounts, no tracking, no cloud processing</p>
<p align="center"><a href="https://chromewebstore.google.com/detail/webscaly/hdcnniaagmhkocoeahemlpgjecgpchfa"><strong>Install from the Chrome Web Store</strong></a> · <a href="https://webscaly.com"><strong>Website</strong></a> · <a href="#see-it-in-action">Watch the film</a> · <a href="#getting-started">Get started</a> · <a href="PRIVACY.md">Privacy</a> · <a href="SUPPORT.md">Support</a> · <a href="THIRD_PARTY_NOTICES.md">Licenses</a></p>

WebScaly is a Chrome extension that enhances accessible web video on websites you choose. It sharpens detail, reduces light noise and banding, upscales video and, if you like, adds in-between frames for smoother motion, all on your own graphics card, while the website's player keeps control of playback and sound.

## Features

- **Three upscalers:** Spatial Detail for any video, Anime4K for animation and FSRCNNX for learned 2× upscaling of camera footage. Each is followed by a quality scaler and adaptive sharpening at your display size; its Fast, Balanced ("Everyday") and Quality levels set how hard it works.
- **Real-time frame generation:** 2×, 3× or 4× frames per video frame for smoother motion on high-refresh displays, with Fast, Balanced and Quality interpolation. See [Frame generation](#frame-generation).
- **Graphics card advisor:** Setup and Settings recognise your card from a list of 293 models and suggest a frame generation setting for it.
- **Picture controls:** sharpening, denoise, deband, vibrance, contrast and brightness, per-website profiles, and built-in or custom presets.
- **Honest warnings:** before an upscaler, level or frame generation step that your graphics card is estimated not to manage, WebScaly asks first, with the estimated time per frame and a lighter choice.
- **Smart playback:** when the graphics card keeps falling behind, the popup offers to lower quality (nothing is lowered without you), already-sharp videos can be left untouched, battery saver applies while unplugged, and the popup suggests the upscaler that suits the content without switching by itself.
- **Player tools:** optional compact controls, comparison slider, hold-to-show-original, snapshots and a performance HUD, all hidden until you turn them on.
- **Shortcuts and status:** keyboard shortcuts for on/off, comparison, upscaler and pause, and a per-tab badge on the toolbar icon.
- **Setup and website access:** a short Setup page after installation. Website access is off by default: let Chrome ask for each website, or allow all websites once so turning WebScaly on is one click. Either way WebScaly runs only on websites you turn on; an embedded player needs its own website and the page that hosts it. Switching back from all websites to Ask for each website removes the all-sites grant and keeps the websites you approved one by one; if Chrome keeps all-sites access because it was set on Chrome's own extension page, Settings says so and links there.
- **Strong defaults:** the Quality level with strong sharpening, denoise and deband from the start; Fast, Balanced and Quality set all three for each upscaler, and Setup chooses where each upscaler starts.
- **Compatibility player:** when direct access is restricted, share a source tab yourself and select its video area for local enhancement. Audio stays in that tab.
- **Your language:** the interface follows Chrome's language and is available in 15 languages: English, German, Spanish, French, Italian, Japanese, Korean, Polish, Portuguese (Brazil and Portugal), Romanian, Russian, Turkish and Chinese (Simplified and Traditional). Settings → Behavior → Language picks another one; the change applies at once, including on the video.

For the design and its limits, see [rendering, permissions and player integration](docs/LOCAL_VIDEO_ENHANCEMENT.md). The website, [webscaly.com](https://webscaly.com), has interactive before-and-after comparisons, a tour of the popup and a [help page](https://webscaly.com/help/).

## Frame generation

Frame generation adds interpolated frames between the video's own frames, so a 24 fps film plays at 48, 72 or 96 frames per second on a display that can show them. It is off by default; turn it on in the popup, in Settings, in Setup or with the FG button on the video.

- **2×, 3× or 4×:** the added frames sit at ½; ⅓ and ⅔; or ¼, ½ and ¾ of the way between two decoded frames.
- **Fast, Balanced and Quality:** Fast is the lightest and keeps subtitles and the interface sharp; Balanced follows motion more finely and is a good default; Quality uses larger patches and holds static edges such as subtitles exactly. At 720p, 2× adds about 1.2, 1.8 and 1.9 ms of GPU time per video frame on the test machine (an NVIDIA GeForce RTX 4060 Ti); [performance](docs/PERFORMANCE.md) lists 3× and 4×.
- **Fits your display:** WebScaly measures the display's refresh rate, from 60 Hz to 240 Hz and above, and lowers or skips a multiplier the display cannot show (60 fps on a 60 Hz display stays as it is). Frames are placed on the display's refresh grid. Motion is most even when each frame covers a whole number of refreshes: 24 fps at 2× on 240 Hz holds every frame for exactly 5.
- **Your graphics card:** the cost grows with the multiplier and the upscaler. The advisor in Setup and Settings rates your card from its class; the rating is an estimate, since only the RTX 4060 Ti was measured. When the card keeps falling behind, **Lower quality** goes Quality → Balanced → Fast at 2×, and Quality → Fast at 3× and 4× (with Anime4K or FSRCNNX it lowers the multiplier first).
- **Scene cuts and moving objects:** a cut is detected on the graphics card and the previous frame is held instead of morphed. Motion is estimated in both directions and checked against itself, so the background a moving object covers or uncovers comes from the frame that shows it, with much less ghosting. When an added frame would come apart, the decoded frame is shown instead.
- **Drawn and filmed video:** WebScaly tells them apart by their line art. Held drawings in animation (on twos or threes) are not morphed into the next pose, and filmed footage keeps moving on every frame.
- **Sound and timing stay yours:** the video element is never touched. Audio, playback speed and the media timeline are unchanged, and the picture is delayed by at most 45 ms, within lip-sync tolerance. Pausing, seeking, Picture-in-Picture or a hidden tab stop interpolation at once, and a snapshot always captures a decoded frame.
- **Before upscaling:** interpolation runs at the working resolution, at most 720p, before the upscaler, so every upscaler, the comparison split and the loupe work on the added frames.
- **FPS counter:** an optional small pill in the corner of the video shows original → shown frames per second; the on-player toolbar has FG and FPS buttons.
- **Written for WebScaly:** every frame generation shader is original WGSL running on WebGPU, with no neural network weights, no third-party optical-flow code and no cloud processing. Frame generation needs WebGPU; on the WebGL fallback it stays off and Settings → Diagnostics says why.

<p align="center"><img src="docs/images/popup-frame-generation.png" width="360" alt="The WebScaly popup with frame generation on: the live card shows 4× · Quality and 24 → 96 fps; the Upscaler box shows Anime4K at Balanced, and the Frame gen box shows Off, 2×, 3×, 4× with 4× chosen and Fast, Balanced, Quality interpolation with Quality chosen"></p>

The popup groups the picture settings in two boxes, Upscaler and Frame gen. The live card in this capture shows a fixed status: a 24 fps video at 4× Quality on a 240 Hz display.

![Settings → Enhancement: the Upscaling and Frame generation cards on the left, and a large live before-and-after preview with the FPS counter and preset chips on the right](docs/images/settings-enhancement.png)

Settings → Enhancement: one live preview of generated test footage, enhanced on your device, to the right of the Upscaling and Frame generation cards.

![Setup, step 3, Frame generation: WebGPU ready, a 240 Hz display, and what fits for 24, 30 and 60 fps video (up to 4×), with the multiplier, the interpolation quality and the FPS counter switch](docs/images/setup-frame-generation.png)

Setup's Frame generation step shows what your display allows before you choose.

## See it in action

https://github.com/user-attachments/assets/3110377b-ab5e-4bab-959b-4a9ba016e71f

A one-minute tour, recorded on 0.4.0 (some labels have changed since): allowing a website, choosing an engine, comparing in the player, each engine on footage that suits it, tuning the picture, and the smart and private defaults. [Download the MP4 (720p, 9 MB)](docs/media/webscaly-presentation-720p.mp4) · English captions ([SRT](docs/media/webscaly-presentation.en.srt) · [VTT](docs/media/webscaly-presentation.en.vtt)) · [All demonstrations](docs/media/README.md) · [Credits](docs/media/ATTRIBUTIONS.md)

## Before and after

All pictures below are WebScaly's own output, captured from a 360p or 540p stream played in Chrome and enhanced to 1080p. The left half is the original video with enhancement off; the right half is the same decoded frame with enhancement on. Nothing is sharpened or retouched afterwards.

### Real-life footage — FSRCNNX

![Rice drying on a tarpaulin: original video on the left, FSRCNNX output on the right](docs/media/compare-rice-drying-1920.png)

![Identical regions of the same frame, enlarged 2×: original on the left, FSRCNNX on the right](docs/media/detail-rice-drying-1920.png)

![Grass seed heads in low sun: original video on the left, FSRCNNX output on the right](docs/media/compare-grass-seed-heads-1920.png)

### Animation — Anime4K

![Hero city: original video on the left, Anime4K output on the right](docs/media/compare-hero-city-1920.png)

![Hero crowd scene: original video on the left, Anime4K output on the right](docs/media/compare-hero-crowd-1920.png)

![Identical regions of the same frame, enlarged 2×: original on the left, Anime4K on the right](docs/media/detail-hero-crowd-1920.png)

Captured with WebScaly 0.6.0 at its default settings: each engine at its Quality level, with that level's sharpening, denoise and deband. Real-life frames come from the 360p encode of "4K Nature Cinematography" by Aliioss Film ([CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)); animation frames come from the 540p encode of Hero, © 2018 Blender Foundation, Daniel Martínez Lara ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). Frames are cropped, resized and enhanced, and no endorsement is implied. Enhancement changes the appearance of a stream; it does not recover the original master, and results depend on the source and your graphics hardware. [More comparisons and full credits](docs/media/README.md).

## Privacy

Video is processed on your device. There are no analytics, tracking scripts, accounts, cloud processing or automatic uploads.

To work, WebScaly handles on your device:

- **the address of the current website and of approved websites,** to show the current website and enforce your approvals;
- **decoded video frames,** to enhance them; frames are not stored, except a snapshot you save yourself to your downloads;
- **your settings, approved websites and presets,** kept in Chrome's local extension storage (not synced to your Google account);
- **temporary tab and frame context and local diagnostics,** kept in memory or in session storage, and cleared when Chrome closes.

None of this is sent to the developer or anyone else. WebScaly's use of this information complies with the Chrome Web Store User Data Policy, including its Limited Use requirements. You can remove website access at any time.

GitHub, email, Discord and Ko-fi are optional services you can choose to open; their own privacy policies apply. Read the [privacy policy](PRIVACY.md) for storage, retention and support details.

## Permissions

| Permission | Why WebScaly needs it |
| --- | --- |
| `activeTab` | Read the current website's address when you open WebScaly or press a shortcut, so the popup can offer **Allow on this website**. |
| `scripting` | Run WebScaly's bundled enhancement script only on websites you approved. |
| `storage` | Keep your settings, approvals and presets on your device. |
| Optional `http://*/*`, `https://*/*` | Ask Chrome for access to one website at a time after you choose **Allow**, or to all websites at once only if you choose **Allow on all websites** in Setup. Choosing **Ask for each website** again removes the all-sites grant. Nothing is granted at installation. |

WebScaly does not download or run remote code. Keyboard shortcuts use Chrome's `commands` key, which is not a permission.

## Getting started

### Chrome Web Store (recommended)

Use **Chrome 121 or newer**. Install the published extension from the [official WebScaly Chrome Web Store page](https://chromewebstore.google.com/detail/webscaly/hdcnniaagmhkocoeahemlpgjecgpchfa):

1. Click **Add to Chrome** and confirm the installation. Setup opens (version 0.6.0 and later): choose how Chrome handles website access, the quality each upscaler starts at and, frame generation.
2. Open a video website, click WebScaly and choose **Allow on this website** → **Allow** (or **Turn on for this website** if you allowed all websites in Setup).
3. Choose an upscaler, and frame generation if your display is faster than the video. If the video is embedded, turn on its player website from the popup too. Press **Alt+Shift+E** to switch enhancement off and on.

Chrome updates store installations automatically. Website access starts off; WebScaly enhances only the websites you turn on. Settings → Setup opens Setup again.

The approval completes even when Chrome closes the popup. The settings gear opens the full settings for your current video profile, including a live before/after preview. Technical options have short help on hover or keyboard focus; Escape dismisses it.

### Build from source (for development)

Use **Node.js 22.12+ or 24 LTS**, npm and **Chrome 121 or newer**.

```sh
npm ci
npm test
npm run build
```

1. Open `chrome://extensions` and enable **Developer mode**.
2. Choose **Load unpacked** and select the generated `dist` folder.
3. Follow the website approval and enhancement steps above.

To update an unpacked installation, rebuild and reload WebScaly on the extensions page, then refresh your video tabs. You can also download `webscaly-<version>.zip` from [GitHub Releases](https://github.com/Lorcuz/WebScaly/releases/latest), extract it and load the folder as an unpacked extension. The matching `webscaly-<version>-source.zip` holds the corresponding source.

## Requirements and limits

- **Browser:** Chrome 121 or newer.
- **Graphics:** Anime4K, FSRCNNX and frame generation need WebGPU. Without it, WebScaly uses a lighter WebGL version of Spatial Detail when possible. Plain `http://` pages do not offer WebGPU, so they use the WebGL fallback.
- **Tested hardware:** development and benchmarks use one Windows 11 machine with an NVIDIA GPU. AMD and Intel GPUs, macOS, Linux and ChromeOS have not been tested.
- **Videos that cannot be enhanced:** protected (DRM) video, video from another origin that the browser does not let extensions read, players inside closed Shadow DOM, and embedded players whose website you have not approved. Protected video is left untouched and marked "Protected".
- **Fullscreen:** native video-element fullscreen shows the original video; the player's own fullscreen keeps enhancement.
- **Background tabs:** after 60 s in the background a tab releases its graphics pipeline; when you return, the original video shows briefly while it rebuilds.
- **After re-enabling the extension,** refresh open video tabs so the player attaches again.

WebScaly does not promise support for every website or GPU. See [compatibility results](docs/COMPATIBILITY.md) for tested, partial and unverified cases.

## Develop, test and package

```sh
npx playwright install chromium
npm run lint
npm run test:browser
npm run package
```

The GitHub Actions workflow runs the unit tests, lint, build, package and a dependency audit. Browser and GPU tests need a real graphics device and run locally; see [testing](docs/TESTING.md). Browser tests use original generated footage and isolated profiles, and raw output stays in the ignored `test-results/` folder. See also [architecture](docs/ARCHITECTURE.md) and [contributing](CONTRIBUTING.md).

`npm run package` produces `release/webscaly-<version>.zip`, a corresponding-source archive and a clean public source tree. The extension ZIP contains runtime files and the required license and source material. Packaging validates the runtime allowlist and recursively scans the corresponding source for private paths, credentials and retired runtime files. `npm run verify:release` checks the extracted ZIP's interface and asset loading; `npm run verify:source` installs and rebuilds from its bundled source and compares every runtime file. [CHROMEWEBSTORE.md](CHROMEWEBSTORE.md) holds the store listing text, permission explanations and update instructions.

## Support and feedback

Start with [webscaly.com/help](https://webscaly.com/help/). Report a reproducible problem through [GitHub Issues](https://github.com/Lorcuz/WebScaly/issues), email [lorcuz@webscaly.com](mailto:lorcuz@webscaly.com), or contact [Lorcuz on Discord](https://discord.com/users/754255237195235369). Avoid posting configuration exports, private video addresses or browser profiles. For security issues, use the private email process in [SECURITY.md](SECURITY.md). See [SUPPORT.md](SUPPORT.md) for what to include.

Optional support is available on [Ko-fi](https://ko-fi.com/lorcuz), also linked from **Settings → About**. A donation is never required to use the extension.

## License

WebScaly-authored code and its scale logo use the [MIT License](LICENSE). Bundled third-party material keeps its own license. In particular, the FSRCNNX weights and derived shaders are **LGPL-3.0-or-later**; the package includes corresponding source, notices and rebuild/replacement instructions. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The MIT license does not relicense those components.

Demonstration media has separate credits and terms in [docs/media/ATTRIBUTIONS.md](docs/media/ATTRIBUTIONS.md); the code license does not relicense the demonstration footage or music.

<p align="center">Built in Italy 🇮🇹<br><sub>by Lorenzo Gresio</sub></p>
