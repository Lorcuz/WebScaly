# Performance

## How WebScaly paces work

Enhancement follows decoded video callbacks, keeping the native frame rate and audio. Frames are skipped, never queued, while the GPU is busy. Source FPS uses media timestamps; enhanced FPS counts decoded frames submitted for processing, not display scanout. GPU time comes from optional timestamp queries, one sample every tenth processed frame; the browser does not expose GPU utilization or VRAM.

The slowdown check (Settings → Enhancement → Slowdown check) watches two-second windows. A window counts as overloaded when GPU time exceeds 85% of the frame budget, or when more than 15% of frames are skipped while the GPU is busy (over half its budget, or its time is unknown, as on WebGL without timestamp queries). Frames skipped while the GPU is well below its budget (a slider being dragged, a pipeline rebuild, a busy page) never count, and every adjustment, seek, rate change, resize or rebuild starts a 2.5-second grace window that ignores measurements. Only three overloaded windows in a row report a slowdown. Nothing is lowered automatically: the popup offers **Lower quality** (lighter interpolation or fewer added frames while frame generation runs, then the next lighter level, then the next lower size limit; a step is only offered if it changes the work: FSRCNNX has one network at every level, so its next step is **Switch to Spatial Detail**, and Anime4K's last step is the same switch) and **Don't show again** (Settings → Behavior → Suggest lowering quality turns it back on), and the video shows a short notice. Battery saver applies Fast quality and a 1080p limit while unplugged; the popup's Quality selector then shows Fast, the level that actually runs. FSRCNNX has no lighter network, so Battery saver runs Spatial Detail at Fast instead (with Spatial Detail's own saved or default sharpening, denoise and deband), and the popup shows Spatial Detail as the running engine; Anime4K keeps its real Fast network.

Neural working surfaces stay bounded (720p input, 2× output) independently of display size; spatial work is bounded to about 1080p. Up to two real players per frame are processed. Settings edits do not trigger script re-registration, tab-wide broadcasts or per-frame re-authorization, and the overlay does not force layout on every video frame.

## Frame generation (0.8.5)

The latest figures are the paragraph "Digits changing together, stronger Spatial Detail sharpening" (2026-12-18): 2× adds about 1.20, 1.91 and 2.02 ms per decoded frame at 720p with Fast, Balanced and Quality, 0.02 ms or less above the sources before it measured back to back that day. The paragraph "Test pattern: coarse filter, census, in-place content" (2026-12-16) compares with 0.8.5's shaders (1.11, 1.77 and 1.90 ms then; its own release figures are in "Held drawings and tear repair"). Earlier figures are kept as the history of each change.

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

**Test pattern: coarse filter, census, in-place content (2026-12-16).** Ingest builds 1/16 and 1/32 with the 6×6 filter, keeps a census in every pyramid texel and counts census bits in the two exhaustive searches (1/32 and 1/16), and the hold pass writes a continuity map (one 8-bit RGBA texture per pair set at the finest field size); every added frame reads it in projection (one texel per field texel) and synthesis (nine texels per pixel). Measured back to back with 0.8.5's shaders on the same harness (median of six runs over two rounds, quiet GPU, 1280×720), 0.8.5 → now: ingest Fast 0.76 → 0.78 ms, Balanced 1.24 → 1.27 ms, Quality 1.56 → 1.58 ms; synthesis Fast 0.354 → 0.367 ms, Balanced 0.531 → 0.557 ms, Quality 0.347 → 0.374 ms. Added per decoded frame at 2× / 3× / 4× (3× and 4× with the frame at ½ that decides each pair): Fast 1.11 / 1.82 / 2.18 → 1.15 / 1.88 / 2.25 ms, Balanced 1.77 / 2.83 / 3.36 → 1.83 / 2.94 / 3.50 ms, Quality 1.90 / 2.60 / 2.94 → 1.95 / 2.70 / 3.08 ms; filmed video (the content hint's "live") at 2× Quality 1.86 → 1.91 ms. Counting the census at ⅛ as well cost about 0.1 ms more per decoded frame and was not kept. Deciding each pair once, at ½ (`fg-repair.wgsl`), changes only which frames copy A, in a one-invocation pass: timings were not measured again.

**Digits changing together, stronger Spatial Detail sharpening (2026-12-18).** The hold pass's second in-place test reads up to 72 more texels (24 points of P, A and B) and 24 field texels, only for texels that already failed the first test, were still before and carry a long vector. Its own cost was not measured: the timing harness alternates two frames, so P to A changes everywhere and the new test never runs there; the figures below show it costs nothing where it does not run. Measured back to back against the sources before the change (median of three alternating runs, quiet GPU at 2%, 1280×720, 3× and 4× with the frame at ½): Quality 2× / 3× / 4× 2.00 / 2.75 / 3.12 → 2.02 / 2.77 / 3.14 ms per decoded frame; filmed Quality 2× 2.00 → 1.95 ms (run-to-run spread); Fast 2× 1.18 → 1.20 ms; Balanced 2× 1.90 → 1.91 ms. These absolute figures are about 0.05 ms above the 2026-12-16 ones for the same sources: the day's baseline, not the change. RCAS's new gain is a few more ALU operations per output pixel: engine timings at 720p → 1440p were unchanged (Spatial Detail 1.60–1.77 ms per decoded frame and 0.90 ms per added frame, FSRCNNX 3.24–3.33 and 2.50–2.53 ms, before and after alike).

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

## FSRCNNX (2026-12-19)

Measured on the NVIDIA GeForce RTX 4060 Ti in headless Chromium 156 (adapter features include `shader-f16`, `texture-formats-tier1` and `-tier2`, `subgroups`, `timestamp-query`), GPU timestamps, each figure the median of 15–20 samples of 5–10 repeated dispatches (Chrome's timestamp step is about 0.066 ms, so per-pass figures move in steps of 0.0066 ms). Network passes at the 1280 × 720 working size (the same at 720p → 1080p, 720p → 1440p and, before this change, 1080p → 1080p, which ran the network at 720p too):

| Pass | Before | After |
| --- | --- | --- |
| RGB to luma (r16float) | 0.013 ms | 0.013 ms |
| 0: feature maps (5 × 5, 1 → 16) | 0.105 ms | 0.105 ms |
| 1–3: mapping (3 × 3, 16 → 16), each | 0.275 ms | 0.275 ms |
| 4: mapping, then 5: 1 × 1 sub-band residuals | 0.275 + 0.334 ms | 0.334 ms (fused) |
| 6: sub-pixel convolution | 0.138 ms | 0.138 ms |
| Network, encoded as a chain | 1.78 ms | 1.49–1.53 ms |

The residual pass alone cost more than a 3 × 3 mapping layer: it does little arithmetic but reads eight rgba16float surfaces and writes four, so it is bound by memory traffic, and so (nearly) are the mapping layers (64 bytes read and written per pixel against 2 304 multiply-adds). Fusing the last mapping layer into it removes one write and one read of four surfaces, 64 bytes per working pixel. Tried and not kept, each measured against the same baseline on a quiet GPU with its output compared to the shipped network's:

- **Reading each texel once** (36 texture reads per pixel instead of 144 in a mapping layer): bit-identical and no faster; the compiler already merges the repeated reads.
- **Shared-memory tiles** (`var<workgroup>`, the halo loaded once per 8 × 8 or 16 × 8 workgroup): bit-identical, 1.81 ms (slower); 16 × 16 tiles exceed the default 16 KB of workgroup storage.
- **Workgroup sizes** 16 × 8, 16 × 16 and 32 × 8: within run-to-run spread (passes' sum 1.645–1.678 ms against 1.678–1.704).
- **Half-float arithmetic** (`enable f16`; the surfaces are already half floats): weights, products and sums in f16 1.95 ms (+10%), products in f16 summed in f32 2.33 ms (+31%), with tiles 2.01 ms; the result differs (sub-pixel output 64.1 dB PSNR against the f32 network, 11.5% of 8-bit values off by one or more). Ada's half-float rate equals its f32 rate outside the tensor cores, so this card gains nothing; integrated graphics with a double half-float rate might, but none was available to measure, so WebScaly still requests `shader-f16` and every FSRCNNX pass computes in f32.
- **Weights in buffers** instead of WGSL literals: a uniform buffer 2.43 ms (+37%) and a cold compile of all passes 634 ms (literals: 233–255 ms, measured with a fresh comment in each shader so no cache answers), a storage buffer 9.7 ms.
- **Fusion with f32 intermediates** (not rounded to half float): 82 dB against the network, not identical; rounded with `pack2x16float` it is bit-identical and as fast, so that is what ships.

**Memory traffic** (unique texels read and written per working pixel, assuming each pass's reads are served from cache): luma 10 bytes, features 34, three mapping layers 192, mapping 4 + residuals 160 → 96 fused, sub-pixel 40, chroma 32: 468 → 404 bytes, 431 → 372 MB per 720p frame (−13.7%), 10.3 → 8.9 GB/s at 24 fps and 12.9 → 11.2 GB/s at 30 fps. Integrated graphics share the system memory's bandwidth: about 25.6 GB/s with one channel of DDR4-3200, 51.2 GB/s with two, so at 30 fps the network alone uses about 44% (one channel) or 22% (two) of it, before the decoder, the browser and frame generation. A 1080p video on a 1080p screen no longer runs the network at all (below): about 60 MB per frame for the prefilter and RCAS at 1920 × 1080 instead of about 450 MB.

**Whole frames** (prefilter → engine → scaling → presentation, 8-bit output, default settings of each version; the sources before and after alternated three times, median), on synthetic film (a procedural scene encoded with x264, the reference rendered without compression at the output size):

| Source → display | GPU time per frame | Luma PSNR against the reference | Fine detail (Laplacian, reference = 1) |
| --- | --- | --- | --- |
| 1280 × 720 → 2560 × 1440 | 1.98 → 1.87 ms | 30.72 → 30.63 dB | 0.926 → 0.931 |
| 1280 × 720 → 1920 × 1080 | 2.07 → 2.24 ms | 31.66 → 31.99 dB | 0.805 → 0.954 |
| 1920 × 1080 → 1920 × 1080 | 2.00 → 0.17 ms | 32.06 → 36.79 dB | 0.78 → 1.20 |

720p → 1080p costs 0.17 ms more: the fusion saves about 0.3 ms, the Catmull-Rom reduction adds 0.27 ms and the guided chroma about 0.1 ms. Chroma PSNR against the reference rose by 1.3–1.4 dB on the film and from 26.4 to 33.9 dB on saturated text and a red/cyan checkerboard (4:2:0, x264 CRF 20; 1080p at 1:1: 26.6 → 35.1 dB). The CRF 38 frame (720p → 1440p) is unchanged (23.83 → 23.81 dB, detail 0.659 → 0.671); its blocks are no stronger. A device without `texture-formats-tier1` (rgba16float luma) and one without `shader-f16` give the same bytes on 13 configurations. **Where the network starts.** FSRCNNX runs its network whenever the display enlarges the working frame at all (mpv's own rule for these shaders, `whenThreshold` in the manifest, is 1.3×). Against Spatial Detail's EASU and RCAS with FSRCNNX's settings at the same sizes (synthetic film and line art, 720p source): at 1.07× (1366 × 768) both score the same (film luma 23.2 against 23.5 dB, line art 34.7 against 34.9) while the network costs 2.3 ms and EASU 0.15 ms; from 1.125× the network is ahead on film (25.0 against 24.4 dB at 1.125×, 25.7 against 24.8 at 1.2×, 25.8 against 24.1 at 1.25×, 31.0 against 26.4 at 1.33×) and on chroma at every size (about 1 dB), so the threshold stays at 1×. A display only a little larger than the video (a 720p video fullscreen on a 1366 × 768 laptop) pays the full network for no measured gain.

The reduction kernel was first written with each axis's weights in a private array, which the compiler kept in memory: 0.7 ms slower, replaced by a fixed 6 × 6 loop.

**Network gate (2026-12-19, later).** The network against the native path enlarged with EASU, at 1.07, 1.125, 1.2, 1.25 and 1.33×: a tie only at 1.07× (about 2.3 ms against 0.15 ms), the network ahead from 1.125× on film and on chroma everywhere. So the network now runs only from about 1.1× (`FSRCNNX_GATE` in `renderer.ts`: 1.10× from a fresh start, kept between 1.08× and 1.12× once running): 720p fullscreen on a 1366×768 laptop runs without it, 720p on 1440×810 and larger with it. The native path enlarges with EASU, the upscaler that comparison used. Crossing the gate rebuilds once each way and compiles nothing (the network was compiled in the background), and resizing inside the band rebuilds nothing.

## 0.8.6 (2026-12-21)

Measured on the NVIDIA GeForce RTX 4060 Ti in headless Chromium (Playwright), GPU timestamps, each figure the median of seven runs of 10–20 repeated dispatches.

**Cadence measure (content hint).** About once a second the renderer reads 0.8 s of consecutive decoded frames as a 96 × 54 grid of block-mean luma (`cadence.wgsl`, every other pixel of each block): 0.0098 ms per frame at a 1280 × 720 working size and 0.0131 ms at 1920 × 1080, plus a 20 KB readback. The CPU side compares two grids in 23.7 µs and labels a burst in about 1 µs (Node, 5000 calls). Nothing runs while the video is paused, hidden or on the WebGL fallback.

**FSRCNNX above Spatial Detail's pixel bound.** The network gate now measures the enlargement against the source picture (`fsrcnnxPath` in `renderer.ts`). Checked on 16 frames from the release workbench clips (8 drawn, 8 filmed, 1080p, each reduced with Lanczos and encoded once with x264 at CRF 20), as analogs of the two cases the change affects, through the real `Enhancement` (luma PSNR / SSIM against the source, mean of 16):

| Case (analog on a 1080p source) | Native path (Spatial Detail's bound, EASU) | Network path (720p bound, 2× network) |
| --- | --- | --- |
| Ultrawide 2560 × 1080 shown at its own size (native works at 0.866 ×, the network at 0.577 ×) | 41.62 dB / 0.9846 | 39.85 dB / 0.9771 |
| 4K shown at 1440p (native works at ½, the network at ⅓) | 40.49 dB / 0.9825 | 37.74 dB / 0.9669 |

The native path was ahead on all 16 frames in both cases, also with FSRCNNX's shipped sharpening and denoise (40.82 against 39.06 dB, 39.51 against 36.75 dB).

**FSRCNNX 8-0-4-1 (release 1.1), evaluated and not integrated.** The smaller FSRCNNX model (8 feature maps instead of 16) from the same upstream release was downloaded into a scratch folder only (`FSRCNNX_x2_8-0-4-1.glsl`, 71 296 bytes, SHA-256 `e800dbc5c1c95185cc82216c597724533ff5f2880179f256eef600f03e8dc2ae`; the same release's 16-0-4-1 file matched the bundled source hash), transpiled with `public/compliance/fsrcnnx/transpile.js` (14 upstream passes → 8 dispatches, 218 weight terms) and swapped in for the bundled network in a separate browser context, `src/vendor` untouched. Its license header is the bundled model's: "Copyright (C) 2017-2021 igv … free software; you can redistribute it and/or modify it under the terms of the GNU Lesser General Public License as published by the Free Software Foundation; either version 3.0 of the License, or (at your option) any later version" — compatible with the existing LGPL-3.0-or-later notices. Shipping it would need the same attribution as 16-0-4-1: its copyright and license notice, the LGPL-3.0 and GPL-3.0 texts, the original GLSL and the generated WGSL in `compliance/fsrcnnx/`, and a pinned-source entry in the transpiler so the generated WGSL carries the license and modification header (an unpinned run omits it).

Same 16 frames, the network at its working size and the result scaled to the source's size (neutral settings: no sharpening, denoise or deband; "shipped" adds each engine's Quality settings). Luma PSNR / SSIM, mean of 16:

| Source → display | FSRCNNX 16-0-4-1 | FSRCNNX 8-0-4-1 | EASU (Spatial Detail without sharpening) | Spatial Detail (shipped) | 16-0-4-1 shipped | 8-0-4-1 shipped |
| --- | --- | --- | --- | --- | --- | --- |
| 720p → 1080p (1.5 ×) | 40.51 / 0.9790 | 40.47 / 0.9787 | 40.33 / 0.9786 | 39.67 / 0.9757 | 39.65 / 0.9758 | 39.62 / 0.9754 |
| 1080p → 1440p (1.33 ×; the network works at 720p) | 40.98 / 0.9835 | 40.97 / 0.9831 | 41.42 / 0.9842 | 40.65 / 0.9813 | 40.83 / 0.9827 | 40.86 / 0.9823 |
| 720p → 1440p (2 ×) | 39.43 / 0.9747 | 39.19 / 0.9736 | 39.34 / 0.9748 | 38.90 / 0.9726 | 38.60 / 0.9709 | 38.39 / 0.9697 |

Whole frame with FSRCNNX's Quality settings (capture copy, prefilter, network, scaling, presentation), working at 1280 × 720:

| Display | FSRCNNX 16-0-4-1 | FSRCNNX 8-0-4-1 | Spatial Detail | EASU only |
| --- | --- | --- | --- | --- |
| 1920 × 1080 | 2.28 ms | 1.32 ms | 0.23 ms | 0.19 ms |
| 2560 × 1440 | 1.83 ms | 0.85 ms | 0.43 ms | 0.38 ms |
| 2560 × 1440 from a 1080p source | 1.88 ms | 0.88 ms | 0.50 ms (works at 1080p) | 0.45 ms |

8-0-4-1 is 42–53% faster and within 0.05 dB of 16-0-4-1 at 1.33–1.5 × (0.24 dB below at 2 ×), but on these real, compressed frames neither network clearly beats EASU: 8-0-4-1 is 0.14 dB ahead at 1.5 ×, 0.45 dB behind at 1.33 × and 0.15 dB behind at 2 ×, and it wins against EASU on only 15 of 48 frame-and-size pairs (against shipped Spatial Detail on 37). The gate for a lighter tier (license compatible, meaningfully faster, clearly ahead of EASU and Spatial Detail from 1.125 ×) is not met, so it was not added; the measurement is kept for a test on integrated graphics (Intel Iris Xe), where the halved network cost matters most. The 2026-12-19 synthetic test scenes, on which the 16-0-4-1 network led EASU by 0.6–4.6 dB from 1.125 ×, favour it more than these real frames do.

## Switching and load estimates (2026-12-28)

Same machine (GeForce RTX 4060 Ti, headless Chromium). Time from a click in the popup to the live card showing the new choice, median of three, in milliseconds:

| Change | Before | After |
| --- | --- | --- |
| Spatial → Anime4K (first time) | 1589 | 1331 |
| Spatial → FSRCNNX (first time) | 618 | 510 |
| Anime4K or FSRCNNX → Spatial | 619–623 | 110 |
| Spatial → Anime4K (compiled before) | 627 | 110 |
| Quality level | 619 | 310 |

The renderer's own build times did not change. The first Anime4K Quality build stays about 1.1 s: its 26 compute pipelines are compiled synchronously by the bundled Anime4K code.

**GPU time per shown frame** used to calibrate the warnings (GPU timestamps, ms):

| Upscaler, level | 720p → 1080p | 1080p → 1440p | 1080p → 2160p |
| --- | --- | --- | --- |
| Spatial Detail, Quality | 0.26 | 0.52 | 0.98 |
| Anime4K Fast / Balanced | 0.98 / 1.51 | 0.98 / 1.51 | 1.51 / 2.36 |
| Anime4K Quality | 3.41 | 3.87 | 5.18 |
| FSRCNNX | 2.16 | 1.84 | 2.88 |

`src/shared/gpu-load.ts` turns these, the frame generation figures above and the card's class score into a share of the frame time: `warn` from 55%, `danger` from 85%, with 25% added for non-Apple integrated graphics. On the measured card the model lands within about 15% of the measurements, on the heavy side; for every other card it is an estimate, not a measurement. The browser reports no video memory, so memory is not part of it.

## Changes in 0.7.0

- **No automatic downgrades.** Adaptive performance used to step down by itself (Quality → Balanced → Fast, a smaller size, then Spatial Detail) and could react to frames skipped for reasons a lighter setting would not fix: a live report showed 455 skipped frames while the GPU used 0.7 ms of a 42 ms budget. The governor now only reports a sustained overload (see above), and quality changes only when you choose Lower quality.

## Changes in 0.6.0

- **Quality by default.** New installations, and profiles still at the old default picture, start at the Quality level with stronger sharpening, denoise and deband. Those three are shader values: the same passes run at any strength, so they cost nothing extra. The level itself matters only for Anime4K, whose Quality level uses its larger network.
- **Measured** with the extension's own GPU benchmark (`benchmark.html`, which now runs every engine at all three levels, each with its own sharpening, denoise and deband) on 2026-11-29: a generated 720p frame enhanced to 1080p, median of 90 queue completions, median of three runs, headless Chromium, NVIDIA GeForce RTX 4060 Ti. Spatial Detail 2.6–2.7 ms and FSRCNNX 4.0–4.1 ms at every level; Anime4K 3.9 ms (Fast), 4.0 ms (Balanced) and 5.4 ms (Quality). These times include submission overhead, so they are not GPU time per frame; compare them only with each other. Repeated once on 2026-12-17 after Spatial Detail v2 and the FSRCNNX cuts (one run, same GPU, while other programs were open, so only a rough comparison): Spatial Detail 2.8–3.0 ms (EASU adds about 0.2–0.3 ms at 720p → 1080p), FSRCNNX 4.2–4.4 ms, Anime4K 4.0–4.1 ms (Fast, Balanced) and 6.6 ms (Quality). The RTX 4060 Ti hides the FSRCNNX cuts in submission overhead; they remove about 11% of its analytic memory traffic per 720p frame, which matters on integrated graphics and has not been measured there yet.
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
