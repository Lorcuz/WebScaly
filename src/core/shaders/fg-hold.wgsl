// Frame generation, step 3b: whether a pair (A, B) is a drawing held on twos or threes that changes, judged with the
// frame before A as well (P), once per pair.
//
// Hand-drawn animation is mostly drawn on twos or threes: each drawing stays for two or three frames of a 24 fps
// stream. Where a drawing changes after being held, the next one is a new picture, not the old one moved: a hand
// closes, a body turns, a face tilts. Motion fields cannot express that (every texel finds some plausible match, and
// neighbouring texels find different ones), so a frame made between the two drawings is a collage of pieces of both,
// cut along outlines. Measured on a real stream (a film at 1920×800, generated frames recorded off the screen,
// 2026-12-10): the torn generated frames sat on such changes. And within the 45 ms latency the pacer allows, the
// change cannot be spread evenly over the frames the drawing is shown for anyway (that needs the next drawing a whole
// hold early): the one frame made between them would only show for a fraction of the hold. So such a pair is shown as
// decoded, A until B is due, exactly as without frame generation: every frame made for it (at 2×, 3× and 4× alike).
//   mark:   per finest field texel, how much its patch (4 × 4 samples, two texels wide) changes from P to A and
//           from A to B (counted, weighted by the size of the step, where it is above CHANGE); where it changes from
//           A to B, whether it was still from P to A (codec noise and grain: see STILL), whether the pair's
//           dominant motion explains the change (a camera move) and whether its motion continues the pair before's
//           (see BROKEN, for fg-repair.wgsl).
//   decide: one invocation: the pair holds in cel pictures (at least CEL flat texels, fg-stats.wgsl: filmed video
//           does not hold drawings) when the picture changed far less from P to A than it does from A to B (below
//           BEFORE of it: a hold, then a change; motion on every frame changes it as much each time), at least HELD of
//           the change from A to B is held drawings, and the camera is not moving (the dominant motion explains less
//           than CAMERA of it). Sets the pair's held flag ([2]), which fg-repair.wgsl confirms at ½: the pair is shown
//           as A for every frame made from it unless its frame at ½ has no torn tile at all (FEW_HELD); and the flag
//           that marks its motion as broken ([1]).
// Not every change after a hold tears: a mouth opening, a face lowering, splashes or caustics drifting on twos. Shown
// as A they stepped at the drawings' own rate between stretches made at the full rate, which on a 4× display reads as
// judder. A screen recording of a drawn film and a donghua (2026-12-11; pairs rebuilt off the recording's static runs
// and replayed): 7 of 27 held pairs made frames without a torn tile, and they looked clean; the held collages of the
// pool film measured in 2026-12-10 had at least 7.
// The whole frame is held, not just where the drawing changed: a held region next to interpolated motion cut the
// picture along its border (measured on a pool shot and on a swimmer over rippling water), and where P → A had
// changed inside the drawing (water behind an arm) the region had holes that kept pieces of the collage. Weighting by
// the size of the change counts a redrawn outline more than water shimmering by a few levels. Both measures are
// needed: on a moving edge, the band it moves into was still before and changes now, so in fast motion half of what
// changes passes the held-drawing test (the lab's line art panning 15 px a frame: 0.45), while the change from P to
// A is as large as the one after it (ratio 1.0). Measured 2026-12-10 (ratio, held share): the film's drawings that
// change after a hold 0.00–0.22 and 0.47–1.00 (a body thrown in, a face turning, bubbles, a swimmer over rippling
// water, an arm), its hands partly on ones 0.44–0.47 (left to the tear repair); slow pans over a pool and water
// 0.99–1.45; the lab's compressed anime and line art 0.99–3.1, its figures stepping on 2s over a pan on ones 0.31.
// Without a P (the first pair after a seek, a pause or a rebuild) these passes do not run: nothing is held, and the
// tear repair keeps its usual threshold.
override SCALE: f32 = 2.0;
struct Stats {
  cut: u32,
  bad: f32,
  histogram: f32,
  cost: f32,
  // Dominant motion of the pair (working pixels).
  motion: vec2f,
  cel: f32,
  // The content hint's decision (fg-stats.wgsl): 0 undecided, 1 filmed, 2 drawn (only the tear repair reads it).
  content: f32,
}
@group(0) @binding(0) var imageP: texture_2d<f32>;
@group(0) @binding(1) var imageA: texture_2d<f32>;
@group(0) @binding(2) var imageB: texture_2d<f32>;
@group(0) @binding(3) var linearSampler: sampler;
@group(0) @binding(4) var<storage, read> stats: Stats;
// Of the pair being analysed (cleared before it): texels that change from A to B, held drawings, camera moves, then the
// first two weighted by the size of the change (WEIGHT per unit of channel step), and the change from P to A weighted.
@group(0) @binding(8) var<storage, read_write> counts: array<atomic<u32>, 8>;
// The pair's flags (fg-repair.wgsl): [0] set, every frame made from the pair is A; [1] its motion breaks with the
// pair before's (see BROKEN), so a smaller tear is enough to show A; [2] it is a drawing that changes after a hold,
// shown as A if its frame at ½ has a torn tile (FEW_HELD).
@group(0) @binding(9) var<storage, read_write> repaired: array<atomic<u32>, 4>;
// This pair's forward field and the pair before's backward field (finest level).
@group(0) @binding(10) var forwardNow: texture_2d<f32>;
@group(0) @binding(11) var backwardBefore: texture_2d<f32>;
// This pair's backward field (finest level).
@group(0) @binding(13) var backwardNow: texture_2d<f32>;
// Per finest texel, for synthesis (fg-synth.wgsl): whether its forward (r) and backward (g) vectors continue the pair
// before's motion (see CONTINUES) and whether it changes in place (b, see IN_PLACE). Valid for the pair once decide has
// set repaired[3].
@group(0) @binding(12) var continuesOut: texture_storage_2d<rgba8unorm, write>;

// The same drawing from P to A: the patch's mean channel step below STILL and its largest below STILL_PEAK (lossy
// video and grain change a held picture by a few levels, every pixel independently).
const STILL = 0.012;
const STILL_PEAK = 0.06;
// Smallest channel step from A to B that counts as a change of the drawing.
const CHANGE = 0.08;
// Mean channel step left after the dominant motion below which a texel's change is a camera move.
const ALONG = 0.025;
// The pair holds where it changed from P to A less than this share of how much it changes from A to B…
const BEFORE = 0.25;
// …at least this share of what changes (weighted by its size) is held drawings…
const HELD = 0.4;
// …and less than this share is a camera move.
const CAMERA = 0.5;
// Cel pictures only (fg-stats.wgsl), as the tear repair (fg-repair.wgsl).
const CEL = 0.45;
// Fixed point of the weighted counts.
const WEIGHT = 64.0;
// Motion that breaks with the pair before: where a texel changes and both fields are sure of it (structure from
// SURE, as fg-synth.wgsl's SURE_TO), this pair's forward vector should continue the one that brought the texel from
// P (minus the pair before's backward vector) to within 2 field texels or 30% of its length. A drawing redrawn on
// every frame does not: the pair's motion breaks when at least BROKEN of those texels do, and at least SURE_SHARE of
// the field's texels were tested.
const SURE = 0.03;
const BROKEN = 0.75;
const SURE_SHARE = 0.002;
// CONTINUES: whether a texel's vector continues the motion that brought its content from P (the pair before's backward
// vector there, reversed for the forward field) to within 2 field texels or 30% of its length, as BROKEN tests. What moves
// keeps its motion from one pair to the next; a vector that a repeated pattern lends to static content does not: the
// digits of a counter or a timecode that change in place, matched a whole character away where the same glyph stands,
// jump from no motion in one pair to that character's distance in the next. Synthesis lets a sure vector draw moving
// content over flat static pixels only where it continues (fg-synth.wgsl, STATIC_FROM).
fn breaks(f: vec2f, g: vec2f) -> bool { return length(f + g) > max(2.0 * SCALE, 0.3 * length(f)); }
// Whether texel q's forward (x) and backward (y) vectors continue the pair before's motion.
fn continuesAt(q: vec2i) -> vec2f {
  let before = textureLoad(backwardBefore, q, 0).xy;
  return vec2f(select(0.0, 1.0, !breaks(textureLoad(forwardNow, q, 0).xy, before)), select(0.0, 1.0, !breaks(-textureLoad(backwardNow, q, 0).xy, before)));
}
// IN_PLACE: content that changes where it stands (a counter's or timecode's digits, a subtitle replaced by the next): block
// matching lends it a repeated glyph's alias (+24 / −72 px on the 24p test pattern, src/lab/gpu-kodi.ts) that does not
// continue the pair before's motion. A texel whose vectors do not continue (either way) is marked in place where the
// reliable motion around it is none: of 24 texels 8, 16 and 24 px away whose vectors continue both ways, at least
// STILL_AROUND and more than those that move have no motion (static overlay content). Thin bars over black, whose noisy
// vectors may not continue, are surrounded by reliable moving texels and stay unmarked. Synthesis shows the nearer frame
// as it is where a marked texel's pixel changes (fg-synth.wgsl).
const STILL_AROUND = 3.0;
fn stillAround(p: vec2i, last: vec2i) -> bool {
  var still = 0.0;
  var moving = 0.0;
  for (var k = 0; k < 24; k++) {
    let angle = f32(k & 7) * 0.7853982 + f32(k / 8) * 0.2617994;
    let radius = 8.0 * f32(k / 8 + 1) / SCALE;
    let q = clamp(p + vec2i(round(radius * vec2f(cos(angle), sin(angle)))), vec2i(0), last);
    let c = continuesAt(q);
    if (min(c.x, c.y) < 0.5) { continue; }
    if (length(textureLoad(forwardNow, q, 0).xy) < 0.5) { still += 1.0; } else { moving += 1.0; }
  }
  return still >= STILL_AROUND && still > moving;
}
// QUIET_AROUND: the same ring read in pixels. When several neighbouring digits change at once (a timecode rolling over
// from 09 to 10), the ring lands in the other changing digits and in black that block matching gave the same alias, so
// no texel around continues and the test above fails. A texel is also in place when all of these hold: its own content
// did not change from P to A (it was still and changes now); the picture around it was still from P to A too, in its
// pixels and in the pair before's motion (at least STILL_BEFORE of the ring's points; bars or a camera that move every
// frame carry motion there, even in black between bars); at least QUIET_AROUND of the
// ring's points show the same pixels in P, A and B; and block matching gave it a vector of at least ALIAS field texels
// (a glyph's alias, a character away: small real motion after a hold, bending fingers or drifting caustics, keeps its
// interpolation). Texels whose ring would reach past the picture's edge are left out: there the ring reads clamped
// pixels, and content leaving the picture looked still around.
const QUIET_AROUND = 12.0;
const STILL_BEFORE = 20.0;
const ALIAS = 4.0;
fn quietAround(p: vec2i, dims: vec2f) -> bool {
  let centre = (vec2f(p) + 0.5) * SCALE;
  if (any(centre < vec2f(25.0)) || any(centre > dims - 25.0)) { return false; }
  var quiet = 0.0;
  var before = 0.0;
  for (var k = 0; k < 24; k++) {
    let angle = f32(k & 7) * 0.7853982 + f32(k / 8) * 0.2617994;
    let radius = 8.0 * f32(k / 8 + 1);
    let uv = ((vec2f(p) + 0.5) * SCALE + radius * vec2f(cos(angle), sin(angle))) / dims;
    let a = textureSampleLevel(imageA, linearSampler, uv, 0.0).rgb;
    let then = peak(abs(textureSampleLevel(imageP, linearSampler, uv, 0.0).rgb - a));
    // Still before in pixels and in motion: black between moving bars keeps its pixels but carries the row's motion.
    let q = clamp(vec2i(floor(uv * dims / SCALE)), vec2i(0), vec2i(ceil(dims / SCALE)) - 1);
    if (then <= CHANGE && length(textureLoad(backwardBefore, q, 0).xy) < 0.5) {
      before += 1.0;
      if (peak(abs(textureSampleLevel(imageB, linearSampler, uv, 0.0).rgb - a)) <= CHANGE) { quiet += 1.0; }
    }
  }
  return quiet >= QUIET_AROUND && before >= STILL_BEFORE;
}
fn aliased(p: vec2i) -> bool {
  return max(length(textureLoad(forwardNow, p, 0).xy), length(textureLoad(backwardNow, p, 0).xy)) >= ALIAS * SCALE;
}

fn peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }

var<workgroup> changing: atomic<u32>;
var<workgroup> drawings: atomic<u32>;
var<workgroup> camera: atomic<u32>;
var<workgroup> changingWeight: atomic<u32>;
var<workgroup> drawingsWeight: atomic<u32>;
var<workgroup> beforeWeight: atomic<u32>;
var<workgroup> sure: atomic<u32>;
var<workgroup> broken: atomic<u32>;

@compute @workgroup_size(8, 8)
fn mark(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) li: u32) {
  if (li == 0u) {
    atomicStore(&changing, 0u);
    atomicStore(&drawings, 0u);
    atomicStore(&camera, 0u);
    atomicStore(&changingWeight, 0u);
    atomicStore(&drawingsWeight, 0u);
    atomicStore(&beforeWeight, 0u);
    atomicStore(&sure, 0u);
    atomicStore(&broken, 0u);
  }
  workgroupBarrier();
  let dims = vec2f(textureDimensions(imageA));
  let size = vec2u(ceil(dims / SCALE));
  if (all(id.xy < size)) {
    // Samples between pixels (each averages four, which halves grain): at two pixels per texel the grid below would
    // fall on pixel centres, so it moves half a pixel.
    let centre = (vec2f(id.xy) + 0.5) * SCALE - 0.5 + select(0.0, 0.5, SCALE < 3.0);
    let m = stats.motion;
    // A to B first: most of a picture does not change, and there P and the camera test are not needed.
    var a: array<vec3f, 16>;
    var now = 0.0;
    var then = 0.0;
    for (var i = 0; i < 16; i++) {
      let uv = (centre + (vec2f(f32(i % 4), f32(i / 4)) - 1.5) * (0.5 * SCALE) + 0.5) / dims;
      a[i] = textureSampleLevel(imageA, linearSampler, uv, 0.0).rgb;
      now = max(now, peak(abs(textureSampleLevel(imageB, linearSampler, uv, 0.0).rgb - a[i])));
      then = max(then, peak(abs(textureSampleLevel(imageP, linearSampler, uv, 0.0).rgb - a[i])));
    }
    if (then > CHANGE) { atomicAdd(&beforeWeight, u32(round(then * WEIGHT))); }
    let on = continuesAt(vec2i(id.xy));
    let inPlace = min(on.x, on.y) < 0.5 && (stillAround(vec2i(id.xy), vec2i(size) - 1) || (then <= CHANGE && now > CHANGE && aliased(vec2i(id.xy)) && quietAround(vec2i(id.xy), dims)));
    textureStore(continuesOut, vec2i(id.xy), vec4f(on, select(0.0, 1.0, inPlace), 1.0));
    if (now > CHANGE) {
      // With no dominant motion there is no camera move to test.
      let moving = length(m) >= 0.5;
      var before = 0.0;
      var beforePeak = 0.0;
      var along = 0.0;
      for (var i = 0; i < 16; i++) {
        let o = (vec2f(f32(i % 4), f32(i / 4)) - 1.5) * (0.5 * SCALE);
        let step = peak(abs(a[i] - textureSampleLevel(imageP, linearSampler, (centre + o + 0.5) / dims, 0.0).rgb));
        before += step;
        beforePeak = max(beforePeak, step);
        if (moving) { along += peak(abs(textureSampleLevel(imageB, linearSampler, (centre + o + m + 0.5) / dims, 0.0).rgb - a[i])); }
      }
      let weight = u32(round(now * WEIGHT));
      atomicAdd(&changing, 1u);
      atomicAdd(&changingWeight, weight);
      if (before / 16.0 < STILL && beforePeak < STILL_PEAK) {
        atomicAdd(&drawings, 1u);
        atomicAdd(&drawingsWeight, weight);
      }
      if (moving && along / 16.0 < ALONG) { atomicAdd(&camera, 1u); }
      let f = textureLoad(forwardNow, vec2i(id.xy), 0);
      let g = textureLoad(backwardBefore, vec2i(id.xy), 0);
      if (f.w >= SURE && g.w >= SURE) {
        atomicAdd(&sure, 1u);
        if (breaks(f.xy, g.xy)) { atomicAdd(&broken, 1u); }
      }
    }
  }
  workgroupBarrier();
  if (li == 0u) {
    atomicAdd(&counts[0], atomicLoad(&changing));
    atomicAdd(&counts[1], atomicLoad(&drawings));
    atomicAdd(&counts[2], atomicLoad(&camera));
    atomicAdd(&counts[3], atomicLoad(&changingWeight));
    atomicAdd(&counts[4], atomicLoad(&drawingsWeight));
    atomicAdd(&counts[5], atomicLoad(&beforeWeight));
    atomicAdd(&counts[6], atomicLoad(&sure));
    atomicAdd(&counts[7], atomicLoad(&broken));
  }
}

// Once per pair, after mark.
@compute @workgroup_size(1)
fn decide() {
  let changes = f32(max(atomicLoad(&counts[0]), 1u));
  let weighted = f32(max(atomicLoad(&counts[3]), 1u));
  let still = f32(atomicLoad(&counts[2])) < CAMERA * changes;
  let after = f32(atomicLoad(&counts[5])) < BEFORE * weighted;
  if (stats.cel >= CEL && still && after && f32(atomicLoad(&counts[4])) >= HELD * weighted) { atomicStore(&repaired[2], 1u); }
  let size = ceil(vec2f(textureDimensions(imageA)) / SCALE);
  let sure = f32(atomicLoad(&counts[6]));
  if (sure >= SURE_SHARE * size.x * size.y && f32(atomicLoad(&counts[7])) >= BROKEN * sure) { atomicStore(&repaired[1], 1u); }
  // The continuity map is written for this pair (fg-synth.wgsl reads it only then).
  atomicStore(&repaired[3], 1u);
}
