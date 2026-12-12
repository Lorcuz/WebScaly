# Performance

## How WebScaly paces work

Enhancement follows decoded video callbacks, keeping the native frame rate and audio. Frames are skipped, never queued, while the GPU is busy. Source FPS uses media timestamps; enhanced FPS counts decoded frames submitted for processing, not display scanout. GPU time comes from optional timestamp queries, one sample every tenth processed frame; the browser does not expose GPU utilization or VRAM.

The slowdown check (Settings → Enhancement → Slowdown check) watches two-second windows. A window counts as overloaded when GPU time exceeds 85% of the frame budget, or when more than 15% of frames are skipped while the GPU is busy (over half its budget, or its time is unknown, as on WebGL without timestamp queries). Frames skipped while the GPU is well below its budget (a slider being dragged, a pipeline rebuild, a busy page) never count, and every adjustment, seek, rate change, resize or rebuild starts a 2.5-second grace window that ignores measurements. Only three overloaded windows in a row report a slowdown. Nothing is lowered automatically: the popup offers **Lower quality** (lighter interpolation or fewer added frames while frame generation runs, then the next lighter level, then the next lower size limit) and **Don't show again** (Settings → Behavior → Suggest lowering quality turns it back on), and the video shows a short notice. Battery saver applies Fast quality and a 1080p limit while unplugged; the popup's Quality selector then shows Fast, the level that actually runs.

Neural working surfaces stay bounded (720p input, 2× output) independently of display size; spatial work is bounded to about 1080p. Up to two real players per frame are processed. Settings edits do not trigger script re-registration, tab-wide broadcasts or per-frame re-authorization, and the overlay does not force layout on every video frame.

## Frame generation (0.8.5)

The 0.8.5 figures are the latest paragraph of this section ("Held drawings and tear repair"): 2× adds about 1.15, 1.80 and 1.95 ms per decoded frame at 720p with Fast, Balanced and Quality. Earlier figures are kept as the history of each change.

Frame generation adds work once per decoded frame (ingest: copies, pyramid, motion, scene statistics) and once per added frame (synthesis), plus the engine and presentation for every shown frame. Nothing is read back on the frame path. With 2×, 3× or 4× selected, the working size is capped at 720p like the neural engines, even while the display makes frame generation skip.

**Measured** with `npm run test:gpu` (`src/lab/gpu-framegen.ts`) at the 1280×720 working size on 2026-12-08, after the fast-motion and occlusion rework: GPU timestamp queries, headless Chromium, NVIDIA GeForce RTX 4060 Ti. Chrome rounds GPU timestamps to about 0.066 ms, so each sample encodes the workload 10 times and divides; a figure is the median of 40 samples, and the table gives the median of three runs (the first read up to 0.05 ms higher; the other two agreed). The two source frames are uploaded once and alternate, so no upload is timed.

| Interpolation | Ingest per decoded frame | Synthesis per added frame | Added per decoded frame at 2× / 3× / 4× |
| --- | --- | --- | --- |
| Fast | 0.43 ms | 0.20 ms | 0.63 / 0.83 / 1.04 ms |
| Balanced | 0.63 ms | 0.24 ms | 0.87 / 1.11 / 1.36 ms |
| Quality | 0.81 ms | 0.24 ms | 1.05 / 1.29 / 1.52 ms |

Measured the same way with the shaders from before the rework: Fast 0.48 / 0.24 ms (0.72 / 0.96 / 1.20 ms), Balanced 0.77 / 0.26 ms (1.02 / 1.28 / 1.54 ms), Quality 0.91 / 0.41 ms (1.32 / 1.72 / 2.13 ms). Every mode now estimates both directions and checks them against each other, yet ingest costs less: the pyramid reads each source texel once (its first level went from about 0.2 to 0.02 ms) and all ingest dispatches share one compute pass. Synthesis tries the field texel holding the pixel first, skips candidates within half a pixel of one already tried and stops once a candidate matches almost exactly, so a smooth picture settles after one or two candidates. Earlier figures in this file came from single, rounded timestamps and read 0.07–0.16 ms higher at 2× for the same shaders.

**Quality rework (2026-12-09).** Every mode now starts its motion search at 1/32 size (pans up to 128 px per frame are followed), projects both fields to each added frame's time (fg-project.wgsl); Quality also runs the rescue search for small and thin objects (see ARCHITECTURE.md). Measured the same way on the same machine, 0.8.0 → this version (0.8.0: one run of its shaders on 2026-12-09, up to 0.05 ms above the table above, which is run-to-run spread; this version: median of three runs):

| Interpolation | Ingest per decoded frame | Synthesis per added frame (with projection) | Added per decoded frame at 2× / 3× / 4× |
| --- | --- | --- | --- |
| Fast | 0.48 → 0.48 ms | 0.20 → 0.29 ms | 0.68 / 0.88 / 1.09 → 0.77 / 1.05 / 1.34 ms |
| Balanced | 0.66 → 0.71 ms | 0.24 → 0.38 ms | 0.90 / 1.15 / 1.39 → 1.08 / 1.46 / 1.83 ms |
| Quality | 0.82 → 1.04 ms | 0.24 → 0.29 ms | 1.06 / 1.29 / 1.53 → 1.33 / 1.63 / 1.92 ms |

The quality gain costs 13–32% more GPU time per decoded frame. Most of Quality's added ingest is the rescue search (Fast and Balanced, which skip it, rose by under 0.05 ms). Synthesis rose by the projection and the extra candidate a projected vector brings (and by a colour clamp, since removed); in Balanced, whose 3×3-patch fields are noisier, more pixels receive a projected vector, so its synthesis now costs 0.08 ms more than Quality's. Balanced stays cheaper than Quality at 2× and 3× (by 0.25 and 0.17 ms), so Lower quality's first step still saves time there; at 4× its 0.05–0.09 ms lead in quiet runs is within run-to-run spread. Balanced to Fast saves 0.31 / 0.40 / 0.49 ms. At 24 fps and 4×, Quality adds about 46 ms of GPU time per second on this GPU.

**Line-art support (2026-12-09, later).** Synthesis now weighs each candidate by the textured field texels next to the pixel (see ARCHITECTURE.md, Support) and no longer clamps colours. Measured the same way, median of three runs on a quiet GPU, the phase above → now (both on the same day): synthesis Fast 0.285 → 0.268 ms, Balanced 0.379 → 0.375 ms, Quality 0.293 → 0.277 ms; ingest unchanged (0.48 / 0.74 / 1.04 ms). Added per decoded frame at 2× / 3× / 4×: Fast 0.75 / 1.02 / 1.29 ms, Balanced 1.11 / 1.49 / 1.86 ms, Quality 1.32 / 1.59 / 1.87 ms. The support term costs 0.035–0.065 ms per added frame in the timing scene, about what the clamp cost. Weighing all four field texels around the pixel did a little better on line art but cost Balanced 0.2 ms per added frame, so two are used. Balanced stays cheaper than Quality at 2× and 3× (by 0.2 and 0.1 ms) and costs the same at 4×.

**Field regularization (2026-12-10).** Both motion fields are regularized edge-aware at ⅛ size and at the finest level, and synthesis takes its detail by the readings' weights and caps local contrast (see ARCHITECTURE.md, Regularization and Contrast cap). Measured the same way, median of three runs on a quiet GPU, the phase above → now (at 1280×720 the regularization runs twice the plan's steps, as it does in use at that size): ingest Fast 0.48 → 0.69 ms, Balanced 0.74 → 1.18 ms, Quality 1.04 → 1.48 ms; synthesis Fast 0.268 → 0.318 ms, Balanced 0.375 → 0.513 ms, Quality 0.277 → 0.300 ms. Added per decoded frame at 2× / 3× / 4×: Fast 1.01 / 1.33 / 1.65 ms, Balanced 1.69 / 2.20 / 2.72 ms, Quality 1.78 / 2.08 / 2.38 ms. With the plan's own step counts (as at 360 lines) ingest was 0.64 / 1.01 / 1.33 ms. The regularization costs the same whatever the picture (its strength at the finest level only scales what neighbours pass on). Of the synthesis changes, the contrast cap costs 0.02–0.035 ms per added frame and the continuous detail weights the rest (Balanced, whose noisier fields mix more readings, 0.12 ms). Balanced now costs more than Quality at 3× (by 0.12 ms) and 4× (by 0.34 ms), so since 0.8.5 Lower quality goes from Quality straight to Fast at 3× and 4×; at 2× it still steps through Balanced. Balanced → Fast saves 0.9–1.1 ms at 3× and 4×.

**Held drawings and tear repair (2026-12-10).** Ingest adds each decoded frame's luma steps at the working size and, per pair, the held-drawing and motion measures at the finest field size with a one-invocation decision; every added frame adds the readings it writes, the tear check (one workgroup per 8 × 8 tile, with ten bilinear samples only where a pixel's own step could be a seam) and a one-invocation decision, and the repair runs only for a pair shown as A (an indirect dispatch). Measured the same way (median of three runs, quiet GPU, 1280×720): ingest Fast 0.69 → 0.80 ms, Balanced 1.18 → 1.27 ms, Quality 1.48 → 1.60 ms; synthesis Fast 0.318 → 0.348 ms, Balanced 0.513 → 0.528 ms, Quality 0.300 → 0.346 ms. At 3× and 4× each pair is decided at ½ first, one more synthesis per decoded frame. Added per decoded frame at 2× / 3× / 4×: Fast 1.15 / 1.84 / 2.19 ms, Balanced 1.80 / 2.86 / 3.38 ms, Quality 1.95 / 2.64 / 2.99 ms (before: Fast 1.01 / 1.33 / 1.65, Balanced 1.69 / 2.20 / 2.72, Quality 1.78 / 2.08 / 2.38). A pair shown as A also copies A over the frame (a few hundredths of a millisecond).

With upscaling, every added frame also runs the engine. Measured from 1280×720 to 2560×1440 (one decoded frame: capture, prefilter, engine, scaling, presentation; one added frame: synthesis, engine, scaling, presentation), and the GPU time per second of a 24 fps video:

| Engine and level | Decoded frame | Added frame | Per second at 2× / 3× / 4× |
| --- | --- | --- | --- |
| Spatial Detail, Fast / Balanced / Quality | 0.97 / 1.06 / 1.11 ms | 0.63 / 0.75 / 0.80 ms | 38–46 / 53–65 / 69–84 ms |
| Anime4K Fast | 1.63 ms | 1.31 ms | 70 / 102 / 133 ms |
| Anime4K Balanced | 2.16 ms | 1.84 ms | 96 / 140 / 184 ms |
| Anime4K Quality | 4.02 ms | 3.68 ms | 185 / 273 / 362 ms |
| FSRCNNX (every level) | 2.90 ms | 2.56 ms | 131 / 192 / 254 ms |

These figures use 5 repeats per sample and Balanced interpolation (one run, 2026-12-09, same machine, after the quality rework; on 2026-12-08, before it, a decoded frame cost up to 0.13 ms less and an added frame 0.08–0.16 ms less). This is why Lower quality removes a generated frame first with Anime4K or FSRCNNX: one added frame fewer saves 1.3–3.7 ms, while a lighter interpolation saves at most about 0.6 ms.

Each shown frame also runs the engine, scaling and presentation, about 0.13–0.33 ms for Spatial Detail at 1:1 in the same measurement. While frames are interpolated, the slowdown check measures GPU time per shown frame against the output rate's budget, and output slots dropped for lateness count as skipped frames.

### High-refresh displays

The pacer places each animation frame on the display's refresh grid (`snap`, see ARCHITECTURE.md), and `effectiveMultiplier` keeps fps × k at or below the refresh rate, so 120, 144 and 240 Hz displays get even holds. Unit tests (`tests/unit/frame-pacing.test.ts`) cover refresh detection, multiplier capping and pacing under jitter at 120, 144 and 240 Hz. One headed check on 2026-12-08, in Chromium on a 240 Hz display (animation frame every 4.2 ms), with the synthetic test video and about 750 output frames per run:

| Source | 2× | 3× | 4× |
| --- | --- | --- | --- |
| 24 fps | 48.6 fps | 73.3 fps | 97.3 fps |
| 30 fps | 60.8 fps | 91.2 fps | 121.2 fps |
| 62.5 fps (the harness' 60 fps) | 125.3 fps | 187.2 fps | 237.9 fps |

Missed output slots occurred only near the display's limit: 1 at 62.5 fps 3× and 37 at 62.5 fps 4×. Added latency stayed between 12.5 and 35.5 ms. A check with real video on 120 and 144 Hz displays is still to be done.

## Runtime overhead (2026-12-12)

Changes that make no picture different, measured before and after with the same sources:

- **Frame generation's time parameter.** Every added frame wrote its time t into one of four uniform buffers with a new `Float32Array`. Each buffer now remembers the t it holds and is written only when t changes (at 2× every buffer holds ½ after the first round), from one reused array. Renderer harness, 24 fps source: `writeBuffer` calls per decoded frame 1.0 → 0 at 2× and 4.0 → 0 at 4×.
- **Capture binding.** The capture pass's bind group has to be made per frame (the external video texture is valid for one task only), but its layout (`getBindGroupLayout`, a new object per call) and the working surface's view are now kept until the pipeline or the surface changes: per decoded frame `getBindGroupLayout` 1 → 0 and `createView` 3 → 2 at 2×, 5 → 4 at 4×, 2 → 1 without frame generation. The canvas view stays per frame (the canvas texture changes every frame).
- **Display rate.** While frames are interpolated, the display rate (the median of the last 30 animation-frame intervals) was measured on every animation frame; it is now measured on every frame while that window fills (after a start or reset) and on every eighth afterwards, 30 times a second at 240 Hz.
- **Overlay.** The 500 ms safety tick (a style and layout read of the video and its clipping ancestors) skips a hidden tab and lays out once when the tab is shown again. The HUD, updated four times a second, rebuilds its nodes only when its text changed (a paused or steady video repeats the same figures).
- **Content hint.** Counting a thumbnail's distinct colours used a `Set` of up to about 5000 numbers per sample; a reused 32768-entry table stamped per sample gives the same count without allocating: 0.142 → 0.061 ms per 96 × 54 sample (Node, median of seven runs of 4000 samples), with identical scores on 199 test frames.
- **Popup, Settings and Setup.** Settings and Setup polled the video tab's status every 1.5 s on every page, and each reply rendered the whole page again (in Settings including the live preview and the graphics card advice). Now only Settings → Diagnostics, the one page that shows it, polls; Setup and the other Settings pages never do. A poll is skipped while the page's tab is hidden (each one wakes the worker and every frame of the video's tab) and made again when it is shown. The popup still polls every second, because its live card shows the changing figures, and re-renders when they change; a reply equal to the last one now keeps the previous object, so a paused or idle video no longer renders the popup again each second. Slider edits were already written to storage once per settle (150 ms), not per input event.

Main-thread time of a running renderer (CDP `ScriptDuration` per second of playback, renderer harness, 1280 × 720 source, three runs each, median): 2× Quality with the HUD 31.8 → 30.3 ms/s, 4× Quality 30.7 → 28.7 ms/s, without frame generation 21.1 → 22.6 ms/s. These differences are within run-to-run spread (25.7–35.2 ms/s across runs, most of it the harness drawing and capturing its own source); the call counts above are exact. GPU time is unchanged: at 720p, alternating the frame generator from before and after on a quiet GPU (median of three runs each, same harness), Quality 2× per decoded frame 2.012 → 1.986 ms undecided and 1.992 → 1.985 ms for filmed video, within the 2.2 ms budget. `npm run test:gpu` passes all 151 cases with every case value identical to a run of the sources from before these changes, so no picture changed. GPU timings depend on what else uses the graphics card: an earlier baseline taken while other programs used 11% of it read 2.254 and 2.202 ms for the same code, an earlier full `test:gpu` run, with a screen recorder encoding in the background (40–55% of the GPU), read 4.975 and 4.712 ms, and the final one 1.920 and 1.881 ms; alternating the two versions under the recorder's load gave 4.77–4.92 ms before and 4.78–4.88 ms after (undecided) and 4.62–4.92 / 4.68–4.78 ms (filmed).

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
