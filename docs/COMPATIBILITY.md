# Compatibility validation

## Live websites, 0.8.6 (21 December 2026)

WebScaly 0.8.6 was loaded into installed Chrome 159 on Windows 11 with an NVIDIA GeForce RTX 4060 Ti, in one signed-out test profile, with test-only website grants, Spatial Detail and 2× frame generation. **Passed** means the WebGPU renderer stayed active over seven samples in about 12 seconds of playback at the video's own frame rate, stayed active after a 20-second seek (not tried on live streams), showed an interpolated rate with 2× frame generation and was removed when access was revoked while the video kept playing. **Blocked** means WebScaly reported that it cannot read the video. No DRM, sign-in, age gate or bot check was bypassed; consent banners were declined where a decline button was offered. Fullscreen, subtitles, comparison dragging and the compatibility player were not exercised. Where a public demo page no longer offers its player, the same library was checked on a local test page, as noted.

| Website | Direct enhancement | Player | Evidence and limits |
| --- | --- | --- | --- |
| YouTube | Passed | Video element | One public video, 720p60, signed out; 2× reached 120 fps. |
| Vimeo | Passed | Video element | 720p24. |
| Twitch | Passed | Video element, live | 720p60 live channel; 2× reached about 117 to 120 fps. Seek not tested on the live stream. |
| Dailymotion | Passed | Cross-origin frame (geo.dailymotion.com) | 480p30; 2× reached about 60 fps. Page and player websites both allowed. |
| AnimeUnity / Vixcloud | Passed | Cross-origin frame (vixcloud.cc) | 480p24. Page and player websites both allowed. |
| AnimeWorld | Blocked | Video in a frame of the same website | Media comes from another host without CORS, so the browser doesn't let it be read. It plays normally; the compatibility player wasn't tried. |
| PeerTube (video.blender.org, framatube.org) | Passed | Video element | 2578×1080 24p and 720p24. |
| Odysee | Passed | Video element | 720p60. |
| Kick | Passed | Video element, live | 720p60 live channel; 2× reached 120 fps. |
| Mux Player | Passed | Video in shadow DOM | 720p30. |
| Cloudinary Video Player demo | Passed | Video element | 720p30 stream on a page with five players; one was enhanced. Tested 21 December on a different Cloudinary demo page from the 20 December check, so the two results are not a before and after. |
| JW Player (jwx.com) | Passed | Video element | 1080p24 player on JW Player's own website, enhanced once scrolled into view. The former demo page no longer loads. |
| Internet Archive | Blocked | Video in shadow DOM | Media comes from another host and the page doesn't ask for CORS, so the browser doesn't let it be read. It plays normally; the compatibility player wasn't tried. |
| TED | Passed | Video element | 480p30. |
| Wikimedia Commons | Passed | Video element | 1080p60 (Big Buck Bunny). |
| Blender Foundation, Tears of Steel website | Passed | YouTube embed (cross-origin frame) | 360p24. Page and youtube.com both allowed. |
| Streamable | Blocked | Video element | Media comes from another host and the page doesn't ask for CORS, so the browser doesn't let it be read. It plays normally; the compatibility player wasn't tried. |
| hls.js demo | Passed | Video element | 1080p60 after the stream stepped up from 720p. |
| Shaka Player | Passed | Video element | Unencrypted DASH sample, 576p25, played by the Shaka Player library on a local test page. |
| Video.js (videojs.org) | Passed | Video element | 720p24. |
| Plyr | Passed | Video element | 720p24 MP4 played by the Plyr library on a local test page. plyr.io now shows a Video.js player, which also passed (540p24). |

## Live websites, 0.8.5 (20 December 2026)

A WebScaly 0.8.5 development build (newer than the published 0.8.5, with changes not yet released) was loaded into installed Chrome 159 on Windows 11 with an NVIDIA GeForce RTX 4060 Ti, in a fresh signed-out profile per website, with test-only website grants. **Passed** means the WebGPU renderer stayed active over seven samples in about 12 seconds of playback at the video's own frame rate, stayed active after pause and seek (not tried on live streams), showed an interpolated rate with 2× frame generation and was removed when access was revoked. **Blocked** means WebScaly reported that it cannot read the video. No DRM, sign-in, age gate or bot check was bypassed; consent banners were declined where a decline button was offered. Fullscreen, subtitles, comparison dragging and the compatibility player were not exercised.

| Website | Direct enhancement | Player | Evidence and limits |
| --- | --- | --- | --- |
| YouTube | Passed | Video element | One public video, 480p30, signed out. |
| Vimeo | Passed | Video element | 720p24. |
| Twitch | Passed | Video element, live | 720p60 live channel; 2× reached about 112 of 120 fps. Pause and seek not tested on the live stream. |
| AnimeUnity / Vixcloud | Passed | Cross-origin frame (vixcloud.cc) | 480p24. Page and player websites both allowed. |
| AnimeWorld | Blocked | Video element | Media comes from another host without CORS, so the browser doesn't let it be read. It plays normally; the compatibility player wasn't tried. |
| PeerTube (video.blender.org, framatube.org) | Passed | Video element | 1080p24 and 720p24. |
| Wikimedia Commons | Passed | Video element | 1080p60. |
| TED | Passed | Video element | 480p30. |
| Odysee | Passed | Video element | 360p24. |
| Kick | Passed | Video element, live | 720p live channel at about 47 fps. |
| Mux Player demo | Passed | Video in shadow DOM | 720p24. |
| hls.js demo | Passed | Video element | 720p60. |
| Shaka Player demo | Passed | Video element | Unencrypted DASH sample, 25 fps. |
| Video.js (videojs.org) | Passed | Video element | 540p24. |
| Plyr (plyr.io) | Passed | Video element | 540p24. |
| Internet Archive | Blocked | Video in shadow DOM | Media comes from another host without CORS, so the browser doesn't let it be read. It plays normally; the compatibility player wasn't tried. |
| Streamable | Blocked | Video element | Media comes from another host without CORS, so the browser doesn't let it be read. It plays normally; the compatibility player wasn't tried. |
| Cloudinary Video Player demo | Blocked | Video element | Media comes from another host without CORS, so the browser doesn't let it be read. It plays normally; the compatibility player wasn't tried. |

## Earlier checks

0.4.0 changes the rendering pipeline, the overlay and the interface; access control is unchanged. The controlled browser checks below were re-run on 0.4.0 (native video, JW-style, Video.js, Plyr, HLS, DASH, frames, shadow DOM, fallbacks, compatibility player). On 21 October 2026 the anonymous live check was repeated on 0.4.0: Dailymotion enhanced sustained playback at native rate with WebGPU (512×288 → 1600×900, about 30 fps) and its toolbar and comparison drag passed. AnimeWorld and AnimeUnity/Vixcloud were not repeated for 0.4.0.

0.4.1 re-ran the controlled browser checks in Chromium and spot-checked branded Chrome (extension reload and background-worker recovery, popup and settings accessibility scan, WebGPU and WebGL algorithm output checks). On 7 November 2026 a small live sample was played anonymously with explicit test-only grants: YouTube (one video), the Plyr and hls.js demonstration pages and a direct MP4 enhanced with pause, seek, comparison and revocation behaving as expected. The Video.js and DASH reference players attached the renderer but were not exercised for every check. Cross-origin media such as Wikimedia Commons stayed native by design. Subtitles, fullscreen, multiple videos and resizing were verified on local test pages only, not on live sites. Results come from one browser, one operating system and one graphics vendor.

0.7.0 re-ran the controlled browser checks in Playwright Chromium on 4 December 2026 (126 browser tests, including the comparison split, the slowdown check, the engine suggestion, per-engine settings and Polish and Turkish layouts) and the GPU image-quality matrix with Deblock. No live website was re-tested for this version; the same single-machine limits apply.

0.6.0 re-ran the controlled browser checks in Playwright Chromium on 29 November 2026, added tests for Setup, access to all websites and the interface languages, and re-ran the GPU image-quality matrix with the stronger sharpening, denoise and deband of each engine's levels. No live website was re-tested for this version, and Chrome's own prompt for access to all websites is checked by hand, not by the automated tests. The same single-machine limits apply.

0.5.0 re-ran the controlled browser checks in Playwright Chromium on 16 November 2026, added resize, WebGL recovery, discovery and popup tests, and ran its benchmarks and a real background-tab measurement in installed Chrome 157. No live website was re-tested for this version, so the live results below still describe 0.4.0 and 0.4.1. All results come from one Windows 11 machine with one NVIDIA GPU; AMD and Intel GPUs, other operating systems and a physical Chrome 121 installation have not been tested.

Plain `http://` websites are not secure contexts, so browsers do not offer WebGPU there; WebScaly uses its WebGL Spatial Detail fallback on such pages. A browser test covers this case.

Checks completed on 12 October 2026. Results apply to the tested pages and local browser; they do not certify every page, Chrome version or physical GPU. Anonymous live checks use an isolated profile with explicit test-only grants. The shipped manifest grants no websites by default.

| Live player           | Direct enhancement                     | Extension controls and comparison | Evidence and limits                                                                                                                                                                                                                                                                                      |
| --------------------- | -------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dailymotion           | Passed                                 | Passed                            | WebGPU processed sustained decoded video at its native rate. Toolbar interaction and comparison dragging preserved native playback.                                                                                                                                                                      |
| AnimeUnity / Vixcloud | Passed                                 | Passed                            | WebGPU processed sustained decoded video at its native rate. Native playback controls remained visibly above the enhanced canvas after the stacking correction. Extension interaction preserved playback and did not reach native capture-phase handlers. Both parent and player approvals were present. |

No live website in this session was qualified through the compatibility player. The compatibility player separately passed a controlled Chrome tab-sharing, crop and cleanup test. It remains an explicit fallback to try when browser origin rules prevent direct access; protected content can remain black.

Controlled browser checks passed for native HTML5 video, a JW/Vixcloud-style container, actual Video.js and Plyr, and locally generated HLS/DASH streams played by HLS.js and dash.js. These checks cover pause, seek, container fullscreen, source replacement, cleanup, late open Shadow DOM, inherited-origin frames, isolated controls, comparison dragging, and parent/frame permission revocation. A pixel regression verifies that native JW-style controls and captions remain visible while enhancement is active.

All three enhancement algorithms produced nontrivial opaque output on the local WebGPU device. Native 24/30/60 FPS inputs were exercised. Missing WebGPU/context support, WebGL 1, optional GPU features, low reported texture limits, neural initialization failure, blocked UI frames and device loss were exercised separately. Capability overrides are simulations; device loss used an actual device destruction. They are not physical AMD or Intel qualification.

The installed Chrome approval flow Add → Allow was manually confirmed to complete without reopening the popup. Automated worker-model tests cover denial, duplicate requests, late grants, cancellation, worker recovery and overlapping removal. Native denial and restart recovery still require a separate installed-profile release check. Chrome 121 is the audited API/build target; this run did not use a physical Chrome 121 installation.

Protected media, browser pixel-access restrictions, unapproved parent/player origins, closed Shadow DOM and native video-element fullscreen are explicit limits. Native fullscreen retains native video; container fullscreen can retain enhancement. If a site blocks the bundled interactive frame, use the popup. See [TESTING.md](TESTING.md) and [CHROMEWEBSTORE.md](../CHROMEWEBSTORE.md) for release validation and listing maintenance.
