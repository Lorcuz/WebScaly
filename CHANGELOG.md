# Changelog

## 0.8.7 — 2 January 2027

No new permissions and settings carry over.

- **Optional feedback after uninstalling.** WebScaly now asks Chrome to open [webscaly.com/uninstall/](https://webscaly.com/uninstall/) when it is removed. The address carries only the version and the browser's display language. The extension itself sends nothing: the page's form is optional, and nothing is submitted unless you send it. The privacy policy describes the form.
- **A website can no longer work the on-video toolbar.** A script on a website where WebScaly is enabled could send a forged command and change that website's settings or take a snapshot. Only messages from the toolbar itself are accepted now.

## 0.8.6 — 28 December 2026

Faster and sharper upscalers, a steadier read of filmed versus drawn video, and refinements to frame generation. No new permissions, no network access, and settings carry over.

### Switching and warnings
- **Changing upscaler, preset or level is quicker to answer.** The popup follows a change within about a tenth of a second when nothing new has to be compiled (before: about 0.6 s), and a choice made while another is still being built no longer waits for the abandoned one.
- **A loading state.** While a heavier pipeline is being built, a slim bar and a short line say so in the popup and on the video, without moving anything.
- **The toolbar's FG button is now a menu.** Off, 2×, 3× and 4× are each one choice away (it cycled before, so declining a heavy step could not be passed to reach Off). Choosing with a heavier result asks first, like everywhere else. The on-video confirmation opens with **Do not activate** focused and without Chrome's "Blocked autofocusing" console error.
- **A confirmation before heavy choices.** When an upscaler, level, preset, size limit or frame generation step is estimated to be too heavy for your graphics card, WebScaly asks before anything is saved or built: orange for "may have issues", red for "strongly not recommended", with the estimated milliseconds per frame, the bottleneck and a lighter choice. **Do not activate** is the default. **Don't show again** is kept for each upscaler and for frame generation separately, and **Settings → Behavior** resets it. The Alt+Shift shortcut that cycles upscalers passes over one that would need the confirmation and says so. Estimates come from measurements on one card (GeForce RTX 4060 Ti) scaled by the card's class.

### Contact and support
- The contact address is now lorcuz@webscaly.com.
- Optional donations moved from a PayPal QR code to [Ko-fi](https://ko-fi.com/lorcuz), a plain link; nothing is loaded from it.
- The privacy policy now links the policies of Zoho (email) and Ko-fi (donations).

### Upscalers on slower graphics cards
- **Lower quality no longer wastes clicks.** FSRCNNX has one network at every level, so its next step is now **Switch to Spatial Detail**; Anime4K steps Quality → Balanced → Fast and then switches to Spatial Detail; Spatial Detail keeps Quality → Balanced → Fast and the lower size limits. A step that would leave the work unchanged is never offered.
- **Battery saver is honest about FSRCNNX.** It cannot get lighter, so on battery WebScaly runs Spatial Detail at Fast instead, with Spatial Detail's own sharpening, denoise and deband; the popup shows the engine that runs. Anime4K keeps its real Fast network.
- **Spatial Detail is crisper.** It now enlarges with the edge-adaptive EASU upscaler and sharpens with RCAS, both from AMD FidelityFX Super Resolution 1.0 (MIT; see THIRD_PARTY_NOTICES.md). At 1:1 the same RCAS sharpens at the video's own resolution. RCAS fades out where the local range is under about 3 8-bit levels, so grain and compression noise are not amplified, and its lobe is capped, so a hard edge moves by a few levels at most. The whole Sharpen slider now counts (from 0.8 up it used to give the same picture), up to an unsharp gain of 6. The defaults are 30, 40 and 50% for Fast, Balanced and Quality (gains of 1.1, 1.7 and 2.3; about 0.9, 1.9 and 3 before): 90%, a gain of 5.2, looked over-sharpened in playback. A profile that already saved its sharpening keeps it (for example 90%) until Restore defaults or another level is chosen. Block edges inside low-contrast areas of heavily compressed video can show slightly more. Flat-area denoise is lower by default (8 / 12 / 15% for Fast / Balanced / Quality, from 12 / 20 / 25%) so it does not cancel the sharpening; saved settings keep their values. The WebGL 2 fallback uses the same EASU and RCAS in one pass (RCAS reads its neighbours a source texel away); WebGL 1 is unchanged.
- **FSRCNNX produces the same picture with less work.** Its luma surface is one channel (r16float) where the device offers it, and the final pixel shuffle runs inside the chroma pass, so one pass and one surface of twice the working size are gone. Output is bit-identical (checked byte for byte on six FSRCNNX captures at several sizes and levels, both the network's own output and the final picture). WebScaly also asks for `shader-f16` and `texture-formats-tier1` when the graphics card has them; no shader uses half precision (measured slower on the reference GPU, see below).
- **FSRCNNX is faster, sharper at 1:1 and cleaner in colour.**
  - Its last mapping layer runs fused with the residual layer, keeping four half-float surfaces in registers: the network takes 1.51 instead of 1.78 ms at 720p, with a bit-identical picture.
  - A video that the display does not enlarge (1080p on a 1080p screen, or a smaller player) is no longer reduced to 720p, enlarged by the network and reduced again: FSRCNNX cleans and sharpens it at its own size, without the network. The picture is much closer to the uncompressed frame (on a synthetic 1080p test, 32.1 → 36.8 dB and visibly crisper text), at about a tenth of the GPU time (2.0 → 0.17 ms). Frame generation still caps the working size at 720p. Going fullscreen past the video's size rebuilds the pipeline with the network.
  - Colour edges follow the network's luma (a joint-bilateral reconstruction of chroma): saturated text and red/cyan edges no longer show dark, desaturated rims (colour error on a 4:2:0 test pattern 26.4 → 33.9 dB).
  - Reductions to a display between the working size and twice it (720p → 1080p) use an anti-ringed Catmull-Rom filter at Balanced and Quality instead of a four-tap box: about 18% more fine detail, for 0.27 ms more at 1080p. Fast and Anime4K keep the box.
  - FSRCNNX sharpens with RCAS, which adds detail to texture and less noise to flat or compressed areas; its default Sharpen is 30, 40 and 50% (the same detail as the earlier 35, 50 and 55% did).
  - The network now runs only where the display enlarges the video by about 1.1× or more, measured against the video itself: 720p fullscreen on a 1366×768 screen (1.07×), where the network looked no better for 15 times the GPU time, is cleaned and sharpened at its own size and enlarged with EASU. Videos larger than 1920×1080 shown at their own size (a 2560×1080 ultrawide video, 4K on a 4K display), and 4K in a 1440p window, also skip the network: they are cleaned at Spatial Detail's working size of about 2.07 megapixels (2217×935 or 1920×1080) and enlarged with EASU, which came closer to the original than the network from 720p (41.6 against 39.9 dB for the ultrawide video at its own size, 40.5 against 37.7 dB for 4K at 1440p, on 16 test frames). Near the threshold a margin keeps resizing a window from rebuilding the picture back and forth. Frame generation still runs the network.
  - The popup shows a small **Native** badge after "FSRCNNX" while it runs without its network, with a short explanation on hover. FSRCNNX stays selected.
- FSRCNNX 8-0-4-1, the lighter network from the same 1.1 release, was evaluated and is not included: it was 42 to 53% faster than the bundled 16-0-4-1 but not clearer than EASU at 1.33× to 2× (see docs/PERFORMANCE.md).

### Filmed and drawn video
- **Held drawings now count.** About once a second WebScaly measures how the picture changes over 0.8 seconds of decoded frames: drawings held on twos or threes mark drawn animation, and smooth motion on every frame marks filmed video. Camera footage with fine dark outlines (a space station against the Earth, branches against the sky) is no longer called animation once a few seconds of continuous motion contradict its line art: in replays of three filmed clips the time misread as animation fell from as much as 82% to at most 2.2%. Drawn video is not called filmed while held drawings keep appearing, so frame generation keeps its held-drawing handling; drawn video animated on every frame stays undecided more often. The measurement restarts after a seek, a new source or a cut, and costs about 0.01 ms of GPU time per measured frame on an RTX 4060 Ti.
- WebScaly no longer suggests Anime4K. Camera footage with fine dark lines against flat areas still read as animation in real playback with 0.8.5 and drew an Anime4K suggestion. The suggestion to switch from Anime4K to FSRCNNX for camera footage stays.

### Frame generation
- While WebScaly is still deciding whether a video is filmed or drawn, drawings it has measured as held now bring frame generation's handling of drawings at once (a picture of drawn shapes over a detailed painted background that tears is shown as decoded), instead of waiting for the line-art decision.
- Frame generation shows faint tears in drawings (small crumbs across a dark or hazy drawing change) as the decoded picture. A change of shot between two flat pictures whose shapes the motion search could match is now recognised as a cut.
- Motion fields are regularized along edges at full strength on filmed video, while textured areas keep their own motion (0.8.5 used a lighter path on filmed video).
- On-screen counters and timecodes that change in place keep whole digits in added frames, also when neighbouring digits change together (a timecode rolling over from 09 to 10 seconds), instead of a melt of both frames' digits. Fast-moving thin bars on frame-rate test patterns are followed better at some speeds than others; bars a fraction of a texel off the motion search's steps can still lose light or pulse in width.

### Interface
- A dropdown menu opened while Settings was still loading could close by itself a moment later. It now closes only when the page behind it is actually scrolled.

### Development
- The build tool Vite moved from 8.3.4 to 8.4.4 (a development dependency; package-lock.json changes with it).

### Compatibility records
- Live websites were re-checked on 20 December 2026 with a 0.8.5 development build and on 21 December 2026 with 0.8.6, and recorded in docs/COMPATIBILITY.md. Enhanced with 2× frame generation on 21 December: YouTube, Vimeo, Twitch, Dailymotion, AnimeUnity / Vixcloud, PeerTube (two servers), Odysee, Kick, Mux Player, the Cloudinary demo, JW Player, TED, Wikimedia Commons, the Tears of Steel website, the hls.js demo, Video.js, and the Shaka Player and Plyr libraries. Not readable (media from another host without CORS): AnimeWorld, Internet Archive and Streamable.

## 0.8.5 — 12 December 2026

The official release of real-time frame generation. It replaces the 0.8.0 pre-release with steadier overlay positioning, a much more robust interpolator for both drawn and filmed video, a graphics card advisor and a reworked Settings layout. No new permissions, no network access, and settings carry over.

### Video overlay and YouTube stability
- The enhanced picture is repositioned in the same frame as a player resize, instead of one frame later.
- Page CSS can no longer move, restyle or animate it: its position is pinned and site-wide transitions such as `* { transition: all }` are isolated from it.
- A frame that cannot be read no longer flips the picture between enhanced and original: the last frame is kept for up to 200 ms.
- Alignment now follows `object-fit`, padding and borders, clipping wrappers and their rounded corners, fixed videos, mirrored videos, faded-out videos and videos that the page moves or replaces. A rotated or skewed video shows the original.
- With several videos on a page, the enhanced one is no longer dropped for a similar neighbour.
- Holding "Show original" on a paused video long enough for its graphics memory to be released now restores the enhanced picture on release.

### Frame generation
- Motion search starts at 1/32 of the working size, so pans are followed up to about 128 pixels per frame (measured at 640×360).
- Both motion fields are projected forward to the added frame's time (`fg-project.wgsl`).
- Motion fields are regularized along edges, guided by the structure of the picture (`fg-median.wgsl`), with a lighter-touch path that preserves texture in filmed video.
- Added frames blend detail continuously between the two decoded frames, with less flicker and fewer blocks (`fg-synth.wgsl`).
- Drawn animation: a held drawing (animation on twos or threes) is detected and left as it is once a torn frame confirms it, instead of being morphed into the next pose (`fg-hold.wgsl`).
- Frames that would come apart, and cuts the first check misses, show the decoded frame instead of a collage (`fg-repair.wgsl`). Filmed video is judged away from the picture edges that a pan brings in.
- At 3× and 4× each pair of decoded frames is judged once, so its added frames never disagree.
- Line art keeps its outlines with fewer broken or stray fragments.
- These changes cost more GPU time than the 0.8.0 pre-release: at 720p on an RTX 4060 Ti, 2× adds roughly 1.2, 1.8 and 1.9 ms per decoded frame with Fast, Balanced and Quality (see docs/PERFORMANCE.md).
- Lower quality now goes from Quality straight to Fast at 3× and 4×, where Balanced costs more GPU time than Quality. At 2× it still goes Quality, Balanced, Fast.

### Filmed and drawn video
- WebScaly tells the two apart by their line art, so filmed footage no longer draws an Anime4K suggestion or the drawing-only frame behaviour that made it stutter, while dark anime scenes and animation over painted backgrounds are still treated as drawings.
- In letterboxed fullscreen the output is sized for the picture actually drawn, not the whole video element.

### Interface
- Advanced settings, Enhancement: controls on the left, live preview on the right.
- WebScaly's own dropdowns, matched to the theme and usable by keyboard and screen reader, in every view and on the on-player toolbar.
- Setup is restyled to match Settings.
- A graphics card advisor in Setup and Settings reads the card's name from WebGPU or WebGL, looks it up in a list of 293 models and suggests a frame generation setting. The name never leaves your computer.
- Turning frame generation on in the popup shows a short hardware notice.

### Website access
- Switching back to Ask for each website also removes an all-sites grant recorded as `<all_urls>`.

### Performance
- Less repeated work per frame and in the interface: cached GPU parameter writes, less frequent refresh-rate estimates, no overlay or status updates while hidden, and a faster content check.

## 0.8.0 — 8 December 2026

Published as a pre-release and superseded by 0.8.5.

Real-time frame generation: 2×, 3× or 4× frames per video frame for smoother motion on high-refresh displays, with Fast, Balanced and Quality interpolation written for WebScaly in WGSL, adapted to the measured refresh rate (60 Hz to 240 Hz and above), protected against scene cuts and covered or uncovered background, and never touching sound, speed or the video timeline. An optional FPS counter on the video and FG and FPS buttons on the on-player toolbar. A redesigned popup (separate Upscaler and Frame gen boxes), Settings (one large live preview, comparison cards, no save bar) and Setup (a new Frame generation step), with "Engine" renamed "Upscaler". Switching back from Allow on all websites to Ask for each website now really removes the all-sites access. WebGPU is needed for frame generation. No new permissions and no network access; frame generation and the counter are off by default, and settings carry over.

### Frame generation
- The popup's Frame gen box (under the Upscaler and Quality box), the Frame generation card in Settings and an FG button on the on-player toolbar show 2×, 3× or 4× frames per video frame: 24 fps becomes 48, 72 or 96 fps. The added frames sit at ½; ⅓ and ⅔; or ¼, ½ and ¾ of the way between two decoded frames.
- Three interpolation qualities. Every shader is written for WebScaly in WGSL (`src/core/shaders/fg-*.wgsl`), with no external weights or optical-flow code:
  - **Fast:** block motion in both directions from 1/16 to ¼ of the working size, with sub-pixel vectors at ¼. Static subtitles and interface keep zero motion and stay sharp.
  - **Balanced:** motion from 1/16 to ½ of the working size, with sub-pixel vectors at ½ and more candidate vectors per pixel at motion edges.
  - **Quality:** four pyramid levels from 1/16 to ½, with 5×5 patches, a larger synthesis patch and sub-pixel vectors. Static high-contrast edges such as subtitles are held explicitly.
- Added frames keep the detail of decoded ones: the blend between frames supplies only the coarse picture, and fine detail comes from the nearer decoded frame, resampled with a ringing-free Lanczos kernel. Sharpness no longer pulses at 2×–4×.
- Fast-moving objects keep clean edges. Every mode estimates motion in both directions, cleans it with a vector median and checks each direction against the other. Where an object covers or uncovers background, an added frame takes that background from the one frame that shows it, with no ghost of the object and no torn copy of the background. `npm run test:gpu` checks this in every mode at five positions between frames, on a wide object over a subtitle, an object against a pan and two objects passing each other.
- A dark object too thin or small for the motion fields to follow, one that moves further than its own width between two frames (such as a pole in a fast pan), is shown once, where the nearer decoded frame has it (the next one halfway between frames), instead of as two half-transparent copies. It does not glide through the added frames, and it can look partly see-through in them. Bright, textured objects that small and fast can still show in both places, weighted toward the nearer frame.
- Added frames keep more fine detail when the motion is a fraction of a pixel: halfway between frames, 0.93–0.94 of a decoded frame's detail, up from 0.74–0.79. Sub-pixel motion is now fitted to the uncapped matching costs around the final vector.
- Frame generation needs less GPU time. At 720p, 2× adds 0.63, 0.87 and 1.05 ms per decoded frame with Fast, Balanced and Quality, down from 0.72, 1.02 and 1.32 ms; synthesis of an added frame takes 0.20, 0.24 and 0.24 ms, down from 0.24, 0.26 and 0.41 ms (both measured the same way; see docs/PERFORMANCE.md).
- It runs at the working resolution, at most 720p, before the neural upscaler or spatial upscaling. Every upscaler, the comparison split and the loupe therefore work on the added frames.
- The video itself is never touched: its audio, `playbackRate` and media timeline stay as they are. Frames are paced on the video's own presentation clock at a constant delay of at most 45 ms, within lip-sync tolerance. A frame that cannot be shown in time is dropped, never queued, and frames are never shown out of order.
- The display refresh rate is measured. A multiplier the display cannot show is lowered (30 fps at 4× on a 60 Hz display runs at 2×) or skipped (60 fps on 60 Hz). Videos under 20 fps are left as they are.
- On 120, 144 and 240 Hz displays every multiplier the display can show runs in full: on 240 Hz, 24 fps becomes 48, 72 or 96 fps and 60 fps becomes 120, 180 or 240 fps. Frames are timed on the measured refresh grid, so a jittery animation clock no longer shows one frame for two refreshes and skips the next (seen with 24 fps at 3× on 240 Hz).
- Scene cuts are detected on the graphics card from motion that cannot be matched, scattered motion vectors and the change in brightness distribution. Across a cut the previous frame is held, never morphed.
- Pausing, seeking, a speed change, a hidden tab, Picture-in-Picture or Hold for original stop interpolation at once, and a paused video shows its exact frame. A snapshot always captures a decoded frame.
- Frame generation stays off on the WebGL fallback, and Settings → Diagnostics says why. Battery saver uses Fast interpolation.
- After a slowdown, Lower quality lightens interpolation first: Quality → Balanced → Fast, then a lower multiplier. With Anime4K or FSRCNNX the multiplier goes first, since every added frame runs the network again (1.2–3.6 ms from 720p to 1440p) while a lighter interpolation saves at most about 0.4 ms. While interpolating, the slowdown check compares GPU time with the budget of each shown frame.
- While 2×, 3× or 4× is selected, videos are processed at up to 720p, even when the display makes frame generation skip.

### FPS counter
- The FPS toggle in the popup's tool row, the Frame generation card in Settings and an FPS button on the on-player toolbar add a small translucent pill in the corner of the video. It is off by default.
- While frame generation runs it shows "original → shown" frames per second; otherwise it shows the shown rate. Both are measured from presentation timestamps, and the pill never takes clicks.
- Figures use tabular numerals, so they do not jitter. While frames are added, the pill gets an accent dot and border, distinct from a plain shown rate.
- The pill moves out of the way of the HUD, the comparison labels, toasts and WebScaly's toolbar and slider, and it never takes clicks.

### Diagnostics
- While interpolating, the popup's live card shows a badge such as "4× · Quality" next to "24 → 96 fps".
- When frame generation is selected but not running, the card says why in plain words: the display limit (for example "60 Hz display limit"), a source that is already smooth, a paused video, the WebGL fallback or an error.
- Settings → Diagnostics and Copy diagnostics report:
  - the requested and running multiplier, and why it is lowered or skipped;
  - the display rate and the measured rates;
  - the added delay, scene cuts and dropped frames.

### Popup, Settings and toolbar
- The popup groups its picture settings in two boxes: Upscaler and Quality, then Frame gen (Off, 2×, 3× or 4×) with an Interpolation row of Fast, Balanced and Quality buttons that appears only while frame generation is on. Each mode has a one-line hint. The popup stays within 600 px in every state and language; while the two-step card for an embedded player shows, the footer hint gives way.
- Hold for original and Snapshot moved into the live status card as icon buttons. The tool row now holds four on-video toggles (Compare, Controls, HUD and FPS).
- "Engine" is now called "Upscaler" (and the section "Upscaling") in the popup, Settings, Setup, the on-player toolbar, notifications and the keyboard shortcut list, in all 15 languages.
- Settings has a Frame generation card of its own, right after Upscaling. It shows whether WebGPU is ready, compares the three modes for motion, subtitle and edge preservation, and graphics card demand, previews the FPS pill (for example "24 → 72 fps") and resets frame generation on its own.
- Picture presets and Restore [upscaler] defaults keep the frame generation choice.
- Settings → Enhancement opens with an Upscaling card in the same style: the upscaler and the quality level are comparison cards that say what each is for and what it changes on screen, with meters for natural detail, line art, sharpness, cleanup and graphics card load behind a divider, and a pill for what this browser can run ("WebGPU: all upscalers" or "WebGL: Spatial Detail only").
- Sharpening, Denoise, Deband and Deblock now say under each slider what they change on screen and when to raise or lower them. The quality levels and the built-in presets have new plain-language descriptions; Balanced's hint reads "Everyday" instead of "Bicubic".
- Settings → Presets lists the built-in presets one per row: who each is for, what it does, its height limit, the same meters and an Apply button ("In use" for the current one, which is also marked).
- The on-player toolbar has an FG button that cycles Off → 2× → 3× → 4× and confirms with a toast, and an FPS button for the counter.
- Settings is a centred column sized to each page, so fields and lists keep a readable width on any monitor. Enhancement shows one large live preview of generated test footage, enhanced on your device, with one-click preset chips under it; every change to the upscaler, quality, detail and frame generation shows there. On wide windows the title, preview and presets stay in place and only the settings column beside them scrolls (the mouse wheel anywhere on the page scrolls it). Behavior, Diagnostics and About use two balanced columns. On narrow windows everything stacks, without sideways scrolling.
- Setup has a Frame generation step: Off, 2×, 3× or 4×, the interpolation mode and the FPS counter, with plain guidance, whether WebGPU is ready, the display's measured refresh rate and what that allows for 24, 30 and 60 fps video. It sets the default for websites allowed from then on.
- Settings links to webscaly.com: how the upscalers compare and the frame generation guide (Enhancement), troubleshooting and compatibility results (Diagnostics), and the website, features, help, changelog and privacy policy (About). The links open in a new tab; WebScaly itself still makes no network requests.
- Settings no longer has a save bar under every page. Pages that change settings (Enhancement, Websites, Presets and Behavior) say "Saving…" and then, for a few seconds, "All changes saved" in the space above the page title, where it takes no room. If a change could not be saved, "Last change not saved" stays there, and the message under the title says why. Diagnostics and About change no settings and show no save status.
- A Settings page that fits the window no longer scrolls by its own bottom padding, and on wide windows the Enhancement settings column reaches the bottom edge of the window.
- "WebScaly" in the sidebar note links to webscaly.com in a new tab.

### Website access
- Switching Settings → Website access from Allow on all websites back to Ask for each website now removes every scheme-wide grant that Chrome still holds (`http://*/*`, `https://*/*` and any other all-sites pattern). Approvals for single websites, including their subdomains, are kept, and other websites ask again.
- If Chrome keeps access to all websites anyway, for example because it was set in Chrome's own extension page, Settings stays on Allow on all websites, says so and links to that page.

### Fixes
- Turning frame generation on or off no longer rebuilds the pipeline (and briefly blanks the picture) when the working size stays the same, as for any source of 720p or less.
- Fast and Balanced follow fast camera pans instead of smearing them.
- Keyboard help in Settings stays visible when focusing a control scrolls it into view, and still hides when the page, or the settings column it sits in, is scrolled until the control is off screen.

### Translations
- The new text is available in all 15 interface languages. As with the other translations, native speakers have not reviewed it yet.

## 0.7.0 — 4 December 2026

One-click picture presets, a Deblock filter, a draggable comparison split with a loupe, an engine suggestion, per-engine settings, no more automatic quality drops, and Polish and Turkish for 15 interface languages. No new permissions; settings, approvals and presets carry over.

### Polish and Turkish
- The interface is now available in Polish and Turkish, for 15 languages in total. Chrome in Polish or Turkish selects them automatically, and Settings → Behavior → Language lists them as Polski and Türkçe.
- Like the other new translations, they have not yet been reviewed by native speakers; corrections are welcome (see [src/locales/README.md](src/locales/README.md)).

### Clearer popup when a video is not enhanced
- When a page plays its video in a player from another website, the popup shows a two-step card: this page and the player's website, what each still needs, and an Allow (or Turn on) button for the player. It explains that Chrome approves each website separately and that access stays limited to those websites. Ad and tracking frames are still never listed: only visible players that allow fullscreen are. When the page is also enhancing a video of its own, the explanation moves to the card title (on hover and keyboard focus) and one player is listed at a time, so the popup stays within Chrome's 600 px.
- Copy-protected (DRM) video is explained neutrally: browser extensions cannot enhance it, and it keeps playing normally. The compatibility player is offered only for players that block frame access, never for protected video.
- A page with only small muted previews (such as thumbnails that play on hover) now says so, instead of the general "no playing video" message.

### Compatibility player
- Selecting a video area now starts enhancing that area at once; there is no second click on Enhance. While you drag, the original picture is shown. Escape, or an area that is too small, keeps the previous area and turns enhancement back on only if it was on before.

### Smoother fullscreen with Anime4K
- Anime4K compiles its 2× stage once per graphics device and reuses it: entering and leaving fullscreen, or resizing the player across the working size, no longer recompiles about 10–19 GPU pipelines each time (measured over three fullscreen cycles: Balanced 30 → 9 pipelines, Fast and Quality 57 → 9 and 57 → 18). The compiled pipelines are released with the device (after 15 seconds without a video, after the background-tab release, or when the device is lost).

### One-click picture presets in the popup
- The popup has three preset buttons, Anime, Live action and Compressed, plus Custom. Custom lights up after any manual change and opens the sliders (and up to three of your own presets) underneath.
- New built-in preset **Compressed stream** (FSRCNNX, Balanced): cleans blocks, ringing and banding from low-bitrate streams and sharpens gently.

### Deblock
- A new Deblock slider (popup fine-tuning and Settings → Enhancement) smooths the square blocks and the ringing around edges that heavy compression leaves. It is edge-aware: block borders are only corrected where the step is small and the area around it is flat, so real edges stay sharp. It runs in the prefilter, before upscaling, on WebGPU and WebGL 2.
- Off in the existing presets and in every existing profile; 35% in Low-res rescue and 60% in Compressed stream. Settings files from earlier versions import unchanged, with Deblock off.

### Comparison split and loupe
- The comparison line has a pill-shaped handle you can drag on the video itself, or focus and move with the arrow keys (Shift for bigger steps, Home and End for the edges). "Original" and "Enhanced" badges sit on either side of a high-contrast line, in your interface language; a badge fades out when its side is too narrow, so it is never cut off. Only the handle takes the pointer; clicks anywhere else still reach the website's player, and the arrow keys never reach it.
- A loupe button on the on-video toolbar magnifies the picture under the pointer at 2× or 4×, then turns off. It only changes shader parameters, so it costs nothing extra while off and never rebuilds the pipeline.

### Lighter on the graphics card
- FSRCNNX and the shared capture, prefilter, scale and presentation pipelines are now compiled once per graphics device and reused. A new source resolution, a return from a background tab or switching back to FSRCNNX no longer recompiles them (measured: 14, 15 and 15 pipelines → 0). A pipeline is stored only after Chrome's validation and out-of-memory checks pass, and the cache is dropped with the device (15 seconds without a video, or device loss) and after a failed setup.
- A video paused for 30 seconds gives back its working textures and hides the enhanced picture, while the compiled pipelines stay ready; play, a seek, a snapshot or the loupe brings it back at once.
- Picture-in-Picture: while the video plays in Chrome's Picture-in-Picture window, WebScaly stops drawing on the page and the popup says "Paused in Picture-in-Picture". It resumes when the video returns; a long session releases the pipeline, like a background tab.
- WebGL 2 (used when WebGPU is unavailable) now works in two passes, cleaning the picture (deblock, denoise and deband) before upscaling, sharpening and grading it. WebGL 1 keeps the single pass. Every WebGL object is deleted on a resolution change and when enhancement stops, and a lost context is rebuilt from scratch when Chrome restores it.

### Wide colour
- On a Display P3 screen, videos that declare wide-gamut primaries (BT.2020 or P3) are shown in Display P3. Everything else, including ordinary web video, stays sRGB exactly as before. This widens the colour range only; it is not HDR.

### Players from another website
- When you allow a page and then its embedded player from the two-step card, WebScaly remembers that the two belong together. On a later visit the card shows the player's step right away if its access is missing, before the page's frames are found. The pair is forgotten when either website is removed or Chrome's access to either is revoked (also while the player's prompt is still open). Pairs stay on this device: configuration exports leave them out and imports never add any.

### No more automatic quality drops
- WebScaly no longer lowers quality, size or engine by itself. When playback keeps falling behind because the graphics card cannot keep up, the popup says so and offers **Lower quality** (the next lighter level, then a lower size limit) and **Don't show again**; the video shows a short notice. Settings → Behavior → Suggest lowering quality turns the offer back on.
- The check is much harder to fool: frames skipped while the graphics card is far below its budget (dragging a slider, a pipeline rebuild, a busy page) no longer count, every adjustment starts a short grace period, and only a sustained overload is reported. Settings → Enhancement calls it "Slowdown check".
- With battery saver active, the popup's Quality selector shows the level that actually runs (Fast).

### Engine suggestion
- When the content clearly suits another engine (Anime4K for animation, FSRCNNX for camera footage on Anime4K), a highlighted banner above the Engine selector says so with a **Switch** button and a × that hides it for that video. The toolbar badge reads ON* on lavender meanwhile, so it stands out from the mint ON; a pause (II) or an error (!) still takes precedence. The estimate needs consistent evidence and does not flip back and forth, and it never suggests an engine that cannot run (Anime4K and FSRCNNX need WebGPU).

### Each engine keeps its own settings
- Every website profile now remembers sharpening, denoise, deband, deblock and quality per engine: switching to another engine and back restores what you had. An engine you have not used on a profile starts at its Setup level. Presets still apply their own values to their engine.
- Settings → Enhancement has **Restore [engine] defaults** for the engine in use. Settings files from earlier versions load unchanged.

### Videos found again after turning WebScaly back on
- Turning enhancement off and on again scans the page (including open shadow roots) at once, so a video that is already playing is picked up immediately. If the popup still finds no video, it suggests reloading the page and has a **Reload page** button for that tab.

### Copy diagnostics
- Settings → Diagnostics and About have a Copy diagnostics button. It puts a short plain-text summary on the clipboard: versions, browser and platform, interface language, graphics backend and adapter, the preset, engine, quality, deblock, deband, sharpening and denoise in use, colour space, source, working and output resolution, frame rates, why a video is not enhanced, whether a slowdown was detected and which engine is suggested. It never includes website addresses, tab titles, browsing history or file paths, and nothing is sent anywhere. It replaces the raw JSON report copy.

### Code scanning
- Captions drawn over the enhanced picture: when a cue has no browser conversion, the fallback that strips WebVTT markup now reads the text one character at a time, so no "<" or ">" survives an unclosed or nested tag (CodeQL `js/incomplete-multi-character-sanitization`). The text was already set only as plain text, never parsed as HTML, so this was not exploitable.

### Store listing
- The description lists all 15 languages and states the licenses exactly: WebScaly-authored code under the MIT License, the FSRCNNX weights and derived shaders under LGPL-3.0-or-later.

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
