# Performance

## How WebScaly paces work

Enhancement follows decoded video callbacks, keeping the native frame rate and audio. Frames are skipped, never queued, while the GPU is busy. Source FPS uses media timestamps; enhanced FPS counts decoded frames submitted for processing, not display scanout. GPU time comes from optional timestamp queries, one sample every tenth processed frame; the browser does not expose GPU utilization or VRAM.

The slowdown check (Settings → Enhancement → Slowdown check) watches two-second windows. A window counts as overloaded when GPU time exceeds 85% of the frame budget, or when more than 15% of frames are skipped while the GPU is busy (over half its budget, or its time is unknown, as on WebGL without timestamp queries). Frames skipped while the GPU is well below its budget (a slider being dragged, a pipeline rebuild, a busy page) never count, and every adjustment, seek, rate change, resize or rebuild starts a 2.5-second grace window that ignores measurements. Only three overloaded windows in a row report a slowdown. Nothing is lowered automatically: the popup offers **Lower quality** (the next lighter level, then the next lower size limit) and **Don't show again** (Settings → Behavior → Suggest lowering quality turns it back on), and the video shows a short notice. Battery saver applies Fast quality and a 1080p limit while unplugged; the popup's Quality selector then shows Fast, the level that actually runs.

Neural working surfaces stay bounded (720p input, 2× output) independently of display size; spatial work is bounded to about 1080p. Up to two real players per frame are processed. Settings edits do not trigger script re-registration, tab-wide broadcasts or per-frame re-authorization, and the overlay does not force layout on every video frame.

## Frame generation (0.8.0)

Frame generation adds work once per decoded frame (ingest: copies, pyramid, motion, scene statistics) and once per added frame (synthesis), plus the engine and presentation for every shown frame. Nothing is read back on the frame path. With 2×, 3× or 4× selected, the working size is capped at 720p like the neural engines, even while the display makes frame generation skip.

**Measured** with `npm run test:gpu` (`src/lab/gpu-framegen.ts`) at the 1280×720 working size on 2026-12-08, after the fast-motion and occlusion rework: GPU timestamp queries, headless Chromium, NVIDIA GeForce RTX 4060 Ti. Chrome rounds GPU timestamps to about 0.066 ms, so each sample encodes the workload 10 times and divides; a figure is the median of 40 samples, and the table gives the median of three runs (the first read up to 0.05 ms higher; the other two agreed). The two source frames are uploaded once and alternate, so no upload is timed.

| Interpolation | Ingest per decoded frame | Synthesis per added frame | Added per decoded frame at 2× / 3× / 4× |
| --- | --- | --- | --- |
| Fast | 0.43 ms | 0.20 ms | 0.63 / 0.83 / 1.04 ms |
| Balanced | 0.63 ms | 0.24 ms | 0.87 / 1.11 / 1.36 ms |
| Quality | 0.81 ms | 0.24 ms | 1.05 / 1.29 / 1.52 ms |

Measured the same way with the shaders from before the rework: Fast 0.48 / 0.24 ms (0.72 / 0.96 / 1.20 ms), Balanced 0.77 / 0.26 ms (1.02 / 1.28 / 1.54 ms), Quality 0.91 / 0.41 ms (1.32 / 1.72 / 2.13 ms). Every mode now estimates both directions and checks them against each other, yet ingest costs less: the pyramid reads each source texel once (its first level went from about 0.2 to 0.02 ms) and all ingest dispatches share one compute pass. Synthesis tries the field texel holding the pixel first, skips candidates within half a pixel of one already tried and stops once a candidate matches almost exactly, so a smooth picture settles after one or two candidates. Earlier figures in this file came from single, rounded timestamps and read 0.07–0.16 ms higher at 2× for the same shaders.

With upscaling, every added frame also runs the engine. Measured from 1280×720 to 2560×1440 (one decoded frame: capture, prefilter, engine, scaling, presentation; one added frame: synthesis, engine, scaling, presentation), and the GPU time per second of a 24 fps video:

| Engine and level | Decoded frame | Added frame | Per second at 2× / 3× / 4× |
| --- | --- | --- | --- |
| Spatial Detail, Fast / Balanced / Quality | 0.90 / 0.98 / 1.04 ms | 0.47 / 0.60 / 0.66 ms | 33–41 / 44–56 / 56–72 ms |
| Anime4K Fast | 1.51 ms | 1.17 ms | 64 / 92 / 120 ms |
| Anime4K Balanced | 2.08 ms | 1.70 ms | 91 / 132 / 173 ms |
| Anime4K Quality | 3.89 ms | 3.60 ms | 180 / 266 / 353 ms |
| FSRCNNX (every level) | 2.88–2.96 ms | 2.44 ms | 128–130 / 186–188 / 245–247 ms |

These figures use 5 repeats per sample (one run, 2026-12-08, same machine). This is why Lower quality removes a generated frame first with Anime4K or FSRCNNX: one added frame fewer saves 1.2–3.6 ms, while a lighter interpolation saves at most about 0.4 ms.

Each shown frame also runs the engine, scaling and presentation, about 0.13–0.33 ms for Spatial Detail at 1:1 in the same measurement. While frames are interpolated, the slowdown check measures GPU time per shown frame against the output rate's budget, and output slots dropped for lateness count as skipped frames.

### High-refresh displays

The pacer places each animation frame on the display's refresh grid (`snap`, see ARCHITECTURE.md), and `effectiveMultiplier` keeps fps × k at or below the refresh rate, so 120, 144 and 240 Hz displays get even holds. Unit tests (`tests/unit/frame-pacing.test.ts`) cover refresh detection, multiplier capping and pacing under jitter at 120, 144 and 240 Hz. One headed check on 2026-12-08, in Chromium on a 240 Hz display (animation frame every 4.2 ms), with the synthetic test video and about 750 output frames per run:

| Source | 2× | 3× | 4× |
| --- | --- | --- | --- |
| 24 fps | 48.6 fps | 73.3 fps | 97.3 fps |
| 30 fps | 60.8 fps | 91.2 fps | 121.2 fps |
| 62.5 fps (the harness' 60 fps) | 125.3 fps | 187.2 fps | 237.9 fps |

Missed output slots occurred only near the display's limit: 1 at 62.5 fps 3× and 37 at 62.5 fps 4×. Added latency stayed between 12.5 and 35.5 ms. A check with real video on 120 and 144 Hz displays is still to be done.

## Changes in 0.7.0

- **No automatic downgrades.** Adaptive performance used to step down by itself (Quality → Balanced → Fast, a smaller size, then Spatial Detail) and could react to frames skipped for reasons a lighter setting would not fix: a live report showed 455 skipped frames while the GPU used 0.7 ms of a 42 ms budget. The governor now only reports a sustained overload (see above), and quality changes only when you choose Lower quality.

## Changes in 0.6.0

- **Quality by default.** New installations, and profiles still at the old default picture, start at the Quality level with stronger sharpening, denoise and deband. Those three are shader values: the same passes run at any strength, so they cost nothing extra. The level itself matters only for Anime4K, whose Quality level uses its larger network.
- **Measured** with the extension's own GPU benchmark (`benchmark.html`, which now runs every engine at all three levels, each with its own sharpening, denoise and deband) on 2026-11-29: a generated 720p frame enhanced to 1080p, median of 90 queue completions, median of three runs, headless Chromium, NVIDIA GeForce RTX 4060 Ti. Spatial Detail 2.6–2.7 ms and FSRCNNX 4.0–4.1 ms at every level; Anime4K 3.9 ms (Fast), 4.0 ms (Balanced) and 5.4 ms (Quality). These times include submission overhead, so they are not GPU time per frame; compare them only with each other.
- Adaptive performance still steps down (Quality → Balanced → Fast, then a smaller size, then Spatial Detail) when the graphics card falls behind, and Battery saver still uses Fast while unplugged.

## Changes in 0.5.0

- **Skipped rescale.** When the enhanced picture already has the output size, the scale pass is skipped.
- **Anime4K dispatch.** Anime4K's depth-to-space pass no longer launches four times the needed workgroups.
- **FSRCNNX.** FSRCNNX reuses surfaces and compiles its passes concurrently.
- **Device release.** The GPU device is released 15 s after the last renderer on a page stops.
- **Idle pages.** A hidden page and a page without videos no longer run the content-script heartbeat or re-authorization.
- **Background tabs.** A tab hidden for 60 s releases its pipeline (and, after the 15 s grace, the device); it rebuilds when shown again, so the native picture shows for the short time the rebuild takes.
- **Resize in place.** A player resize or fullscreen toggle resizes only the display-size surfaces; Anime4K adds or drops only its 2× stage.
- **WebGL.** Retired contexts are released explicitly, so repeated restarts no longer hit Chrome's active-context limit; a lost context recovers.
- **Discovery.** Late shadow-root discovery has no fixed ceiling and spends at most about 3 ms per heartbeat; hover previews get no renderer.
- **Off-screen preview and HUD.** The Settings preview pauses when it is off-screen, and HUD numbers refresh at 4 Hz instead of on every frame.

## Measurements

**Setup.** One Windows 11 desktop with an NVIDIA GeForce RTX 4060 Ti and Google Chrome 157. A benchmark page drives WebScaly's own renderer on locally generated 720p30, 1080p30 and 1080p60 video. The old and new builds were bundled from source and run in the same browser, alternating old, new, old, new; each figure is the median of two sessions per build unless stated otherwise. The background-tab figures come from the installed extension in a real background tab. The benchmark harness is not part of the public source, so these figures cannot be reproduced from this repository alone.

**Limits.** One GPU, one operating system and one browser version. AMD and Intel GPUs, laptops on battery, other operating systems and live streaming websites were not measured. Memory figures compare the same scenario across builds, not scenarios with each other.

**First round** (the previous development build against the first half of this work, measured 2026-11-14):

- Spatial Detail GPU time per frame fell from 0.30–0.33 ms to 0.13 ms at 1:1 output.
- Anime4K was 4–11% faster.
- FSRCNNX's first frame arrived after 454 ms instead of 1087 ms. Absolute start-up times varied about 2× between days for identical code, so only the comparison within one session is meaningful.
- Up to 296 MB of dedicated GPU memory was returned 20–28 s after playback stopped (one long session per build); the previous build kept it until the tab closed.
- Frame rate and pacing were unchanged.

**Second round** (measured 2026-11-16; the build measured was the last one before a final review round, whose changes touch only error paths, worker promise handling and viewer selection, none of which runs per frame):

- **Resize and fullscreen.** 6 transitions per engine and session (720p30 source, player 960×540 ↔ 1920×1080). The time without enhancement per transition fell from 4–25 ms (median; worst 238 ms) to 0. Pipelines created fell from 27 / 111 / 87 to 0 / 30 / 0 (Spatial / Anime4K / FSRCNNX).
- **Background tab.** After 80 s in the background, dedicated GPU memory fell from 155 MB to 99 MB, the same level as without the extension, and private memory fell by 68 MB (1080p30, Spatial Detail; one run per build). CPU in a background tab was already about 0 before this change, because Chrome stops delivering frames to hidden pages, so the saving is memory only.
- **Soak.** 240 s of engine switches, resizes, slider edits and source swaps: memory levels off after about 2 minutes in both builds, the JavaScript heap stays at about 4.4 MB, and after teardown GPU memory equals the level without WebScaly. No leak was found.
- **Playback.** Frame rate, dropped frames, pacing and GPU time per frame were unchanged, as expected: this round changed no per-frame work.

## In-extension benchmark

The in-extension benchmark (`benchmark.html`) measures each engine on a synthetic 720p frame scaled to 1080p with sequential queue completion. It is not a streaming-video FPS guarantee. Device information shown there stays on your computer and is not uploaded.
