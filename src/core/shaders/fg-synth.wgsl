// Frame generation, step 5b: the frame between A and B at time t (0 < t < 1), at working resolution, written
// where the prefiltered frame normally goes so the engine, scaling and presentation run on it unchanged.
//
// First, the vector that lands on the pixel at t, if any (fg-project.wgsl: moving content projected forward,
// foreground first; where none lands on the pixel's own field texel, one of its four neighbours', so the gaps
// forward projection leaves between texels are filled). Where its own two-frame reading matches, the content it brings is in front, and every
// other reading costs COVERED more: an object that moves further than its own size is drawn across pixels
// that are background in both frames, over static content that would otherwise persist there.
// Each pixel x then gathers motion candidates v (A→B, in working pixels): zero, the forward and backward field
// vectors of the field texels nearest to it (each texel's own vector, never an interpolation between texels,
// which at a moving edge would be a vector that belongs to neither side) and the same fields where the pixel
// came from in A and goes to in B. Candidates within half a pixel of one already tried are skipped, and once
// a two-frame reading matches almost exactly the rest are too. Every candidate proposes three readings:
//   • both frames: A at x − t·v blended with B at x + (1 − t)·v, scored by how well the two match over a
//     small centre-weighted patch;
//   • A only (content being covered: B's field at x + (1 − t)·v reliably follows something else);
//   • B only (content just revealed: A's field at x − t·v reliably follows something else).
// A field vector is reliable where the forward and backward fields agree (it survives the round trip), so a
// frame's motion only rules a reading out where it is trustworthy. Readings are blended by a soft minimum of
// their costs: a clear winner takes the pixel, near-ties mix smoothly. A fast object therefore keeps clean
// edges, and the background it uncovers or covers comes from the one frame that shows it, with no ghost of
// the object and no torn copy of the background. Every reading of a candidate also costs more the less the
// textured field texels around the pixel move with it (SUPPORT): in flat fills block matching is arbitrary, and
// without this an outline pixel could take a wrong vector that matches flat fill perfectly. The zero vector wins wherever A and B agree, which keeps
// static captions, logos and interface sharp. On a scene cut (decided on the GPU, see fg-stats.wgsl) A is held. A pair
// whose drawing changes after a hold (fg-hold.wgsl) or whose frame tears (fg-repair.wgsl) is shown as A by the passes
// after this one.
// Matching and blending use bilinear samples, and only the blend's coarse part is kept: fine detail (texture,
// grain, dither) comes from the frames themselves, resampled with Lanczos-3 at the winning reading's position:
// the nearer frame's where the readings take both frames, the one frame's where they take one, in proportion to
// their weights, so the source of the detail never flips from one pixel to the next. Two frames blended through
// vectors that are a fraction of a pixel off would average their detail away, so generated frames would be
// visibly softer and less grainy than decoded ones (pulsing at the output rate). Finally every colour is held
// within the range of both frames' texels around where the readings take the pixel: a generated frame never has
// more contrast than the frames it comes from, so the upscaler after it finds no speck or edge to sharpen that
// the video does not have.
//
//   MODE 0 (Fast):     the field texel holding the pixel, 5-tap patch.
//   MODE 1 (Balanced): plus the nearest texel beside it and the nearest above or below (at a motion edge
//                      both sides' vectors are among the three), 5-tap patch.
//   MODE 2 (Quality):  plus a 3×3 patch and an explicit hold on static high-contrast edges (subtitles, UI).
override MODE: u32 = 0u;
// Working pixels per motion field texel (2 or 4).
override SCALE: f32 = 2.0;
struct Params {
  t: f32,
  pad0: f32,
  pad1: f32,
  pad2: f32,
}
struct Stats {
  cut: u32,
  bad: f32,
  histogram: f32,
  cost: f32,
  // Dominant motion of the pair (working pixels): the background's, where content is uncovered or covered.
  motion: vec2f,
  // How much of the picture is cel (fg-stats.wgsl; used by fg-median.wgsl).
  cel: f32,
  // The content hint's decision (fg-stats.wgsl): 0 undecided, 1 filmed, 2 drawn.
  content: f32,
}
@group(0) @binding(0) var imageA: texture_2d<f32>;
@group(0) @binding(1) var imageB: texture_2d<f32>;
@group(0) @binding(2) var forward: texture_2d<f32>;
@group(0) @binding(3) var backward: texture_2d<f32>;
@group(0) @binding(4) var linearSampler: sampler;
@group(0) @binding(5) var<storage, read> stats: Stats;
@group(0) @binding(6) var<uniform> params: Params;
@group(0) @binding(7) var output: texture_storage_2d<rgba16float, write>;
// Moving content that lands at each field texel at time t (fg-project.wgsl).
@group(0) @binding(8) var<storage, read> landed: array<u32>;
// For the tear check after synthesis (fg-repair.wgsl), per pixel: the readings' mean vector (xy) and whether the pixel
// was synthesized at all (w: 0 where it is cut or still).
@group(0) @binding(10) var readings: texture_storage_2d<rgba16float, write>;
// Whether each field texel's vectors continue the pair before's motion (fg-hold.wgsl, CONTINUES: r forward, g backward)
// and the pair's flags: [3] says the map is for this pair.
@group(0) @binding(11) var continuity: texture_2d<f32>;
@group(0) @binding(12) var<storage, read> pairFlags: array<u32, 4>;

// Cost of a one-frame reading (a matched two-frame reading costs its patch mismatch, about 0.005–0.03).
const ONE_SIDED = 0.06;
// Added to a one-frame reading where its own frame reliably shows something else there (it is not this
// content), where the other frame does not reliably show something else (nothing hides the content there),
// and where the candidate is not the dominant (background) motion: what an object uncovers or covers is
// background, while the noise of the fields in those regions proposes vectors of every kind.
const WRONG = 0.15;
const UNSUPPORTED = 0.1;
const BACKGROUND = 0.08;
// Added to the farther frame's one-frame reading. It decides only when nothing else does (content the motion
// fields did not follow, such as a thin or small object moving further than its own size): it is shown once,
// where the nearer frame has it, never as two half-transparent copies.
const FARTHER = 0.08;
// Added to a two-frame reading for each frame whose reliable motion contradicts it.
const CONTRADICTED = 0.15;
// Added to every reading but the static one where the pixel is the same in A and B: content that is at the
// pixel, unchanged, in both frames is there in between (a caption over a pan keeps its edge rows, whatever
// the coarser motion field next to it says).
const PERSIST = 0.1;
// ... in proportion to how much the content there is something (luma range over the pixel and its four neighbours in A
// from STATIC_FROM, fully from STATIC_TO): a caption's strokes and edges, a logo. A flat static area (black, a clear sky)
// shows nothing that could persist in front of what moves: a thin object moving further than its own width between the
// frames passes pixels that are flat background in both of them, and must be drawn there at t. On a 24p test pattern of
// thin white bars over black (src/lab/gpu-kodi.ts), the flat black kept the zero vector there, and bars moving twice
// their width a frame vanished from the frames made at ½ (88% of their light missing).
const STATIC_FROM = 0.03;
const STATIC_TO = 0.1;
// Added to every other reading where moving content lands at the pixel at t (fg-project.wgsl) and its own
// two-frame reading matches (mismatch below COVER_FROM, fading out by COVER_TO): that content is in front.
const COVERED = 0.12;
const COVER_FROM = 0.015;
const COVER_TO = 0.045;
// Added to every reading of a candidate in proportion to how little the textured texels around the pixel
// support it. Field texels whose patch has structure (energy from SURE_FROM, fully from SURE_TO: outlines,
// shading edges, highlights, texture) follow their content; in flat fills block matching cannot tell one
// vector from another and the fields there are arbitrary. A wrong vector that takes flat fill from both
// frames matches perfectly, so without this a pixel on an outline could take it and lose its ink (a gap, a
// crumb, a step in the line); with it, the pixel follows a vector its textured neighbours move with. A texel
// counts only where its content is at the pixel at time t (it lands within 3·SCALE, fading out by 6·SCALE): next
// to a fast object, the object's texels have moved on and the background it uncovers or covers keeps its own
// motion. Where no texel nearby has structure (inside a flat area) every candidate is equally unsupported and
// nothing changes. It weighs all three readings alike: on the two-frame reading alone, one-frame readings of the
// same wrong vector would win instead.
const SUPPORT = 0.1;
const SURE_FROM = 0.01;
const SURE_TO = 0.03;
// Soft-minimum temperature: costs this far apart weigh e : 1.
const TEMPERATURE = 0.02;
// One temperature for every stream. From 2026-12-11 to 2026-12-12 filmed video (stats.content == 1) raised it up to
// threefold where neither field survived the round trip and nothing textured supported a vector, to blend the
// near-equal guesses that left confetti beside blurred foregrounds. On a later recording of the same film (2× Quality)
// that blend averaged the misaligned readings of both sides into translucent smears and doubled edges along moving
// actors, which looked worse than the confetti, so it was removed: each pixel again takes the reading that wins, the
// side that shows the content where an object covers or uncovers it. Filmed video's confetti is now reduced where it
// starts, in the motion fields (fg-median.wgsl: the finest regularization at full strength), and frames that come apart
// are shown as A (fg-repair.wgsl, WRECKED).
// Candidates closer than this (working pixels, |dx| + |dy|) to one already tried add nothing new.
const DUPLICATE = 0.5;
// A two-frame reading this good leaves nothing for the remaining candidates to improve visibly (it is a
// fifth of the temperature): they are skipped. Static, smoothly moving and clean pictures stop after one or
// two candidates; motion edges, occlusions and noisy pictures try them all.
const EARLY = 0.004;

var<private> size: vec2f;
var<private> fieldLast: vec2i;
// The pixel, its time and stillness, the candidates tried so far (registers, not an indexed array) and the
// running soft minimum.
var<private> x: vec2f;
var<private> t: f32;
var<private> still: f32;
// How much the still content at the pixel is something rather than a flat area (see STATIC_FROM).
var<private> something: f32;
var<private> tried: array<vec2f, 8>;
var<private> count: i32;
var<private> sum: vec4f;
var<private> total: f32;
var<private> best: f32;
var<private> bestVector: vec2f;
var<private> bestA: vec4f;
var<private> bestB: vec4f;
// Running soft-minimum averages over the readings: how much of B they take (A only 0, both t, B only 1), which
// frame their detail comes from (both: the nearer one) and the vector.
var<private> mixShare: f32;
var<private> detailShare: f32;
var<private> meanVector: vec2f;
// While the landed vector is scored (no PERSIST: it passes over static content), its two-frame mismatch, and
// how much it covers the pixel for the readings after it.
var<private> landing: bool;
// The vectors of two field texels next to the pixel (forward, and backward reversed) and how much
// structure each has (0 … 1), and the largest of those weights.
var<private> supportV: array<vec2f, 4>;
var<private> supportW: array<f32, 4>;
var<private> supportAny: f32;
var<private> landedMismatch: f32;
var<private> cover: f32;

fn uv(p: vec2f) -> vec2f { return (p + 0.5) / size; }
fn sampleA(p: vec2f) -> vec4f { return textureSampleLevel(imageA, linearSampler, uv(p), 0.0); }
fn sampleB(p: vec2f) -> vec4f { return textureSampleLevel(imageB, linearSampler, uv(p), 0.0); }
fn luma(c: vec4f) -> f32 { return dot(c.rgb, vec3f(0.2126, 0.7152, 0.0722)); }
// The field texel holding working position p (texel k covers pixels k·SCALE … (k + 1)·SCALE − 1).
fn texel(p: vec2f) -> vec2i { return clamp(vec2i(floor((p + 0.5) / SCALE)), vec2i(0), fieldLast); }
// Field texel at p: xy = vector, z = how far it is from surviving the round trip (fg-median.wgsl, check).
fn flowF(p: vec2f) -> vec4f { return textureLoad(forward, texel(p), 0); }
fn flowB(p: vec2f) -> vec4f { return textureLoad(backward, texel(p), 0); }
// 0 where two vectors agree (within half a field texel), 1 where they clearly differ.
fn differ(d: f32) -> f32 { return smoothstep(0.5 * SCALE, 1.5 * SCALE, d); }
// How surely a field texel's content moves: its patch has structure (SURE_FROM … SURE_TO), its vector survives the
// round trip and is at least half a pixel long.
fn moves(f: vec4f) -> f32 { return smoothstep(SURE_FROM, SURE_TO, f.w) * (1.0 - differ(f.z)) * smoothstep(0.25, 0.5, length(f.xy)); }
// A landed vector (xy, working pixels) and whether there is one (z).
fn unpack(packed: u32) -> vec3f {
  if (packed == 0u) { return vec3f(0.0); }
  let v = vec2f(f32((packed >> 12u) & 4095u), f32(packed & 4095u)) - 2048.0;
  return vec3f(v * 0.25, 1.0);
}


// Lanczos-3 weights of the six taps k − f (k = −2 … 3) around a sample f texels past a texel: sin(π(k − f))
// is ±sin(πf) and sin(π(k − f)/3) follows from sin and cos of πf/3, so three trigonometric calls give all six.
fn lanczos3(f: f32) -> array<f32, 6> {
  let pi = 3.14159265;
  let s1 = sin(pi * f);
  let s3 = sin(pi * f / 3.0);
  let c3 = cos(pi * f / 3.0);
  // sin(πk/3) and cos(πk/3) for k = −2 … 3.
  let sk = array<f32, 6>(-0.8660254, -0.8660254, 0.0, 0.8660254, 0.8660254, 0.0);
  let ck = array<f32, 6>(-0.5, 0.5, 1.0, 0.5, -0.5, -1.0);
  var w = array<f32, 6>();
  for (var i = 0; i < 6; i++) {
    let d = f32(i - 2) - f;
    // −(−1)^k · sin(πf), with k = i − 2.
    let sign = select(-1.0, 1.0, (i & 1) == 1);
    let x = pi * d;
    w[i] = select(3.0 * sign * s1 * (sk[i] * c3 - ck[i] * s3) / (x * x), 1.0, abs(d) < 1e-4);
  }
  return w;
}
// A sharp sample of `image` at p (texel coordinates, texel k centred at k, as sampleA and sampleB take): the
// 6×6 Lanczos-3 resample, clamped to the range of the four nearest texels so edges gain no overshoot or halo.
fn sharp(image: texture_2d<f32>, p: vec2f) -> vec4f {
  let base = floor(p);
  let f = p - base;
  let q = vec2i(base);
  let last = vec2i(size) - 1;
  let wx = lanczos3(f.x);
  let wy = lanczos3(f.y);
  var sum = vec4f(0.0);
  var total = 0.0;
  var lo = vec4f(1e9);
  var hi = vec4f(-1e9);
  for (var j = 0; j < 6; j++) {
    for (var i = 0; i < 6; i++) {
      let c = textureLoad(image, clamp(q + vec2i(i - 2, j - 2), vec2i(0), last), 0);
      let w = wx[i] * wy[j];
      sum += w * c;
      total += w;
      if (i >= 2 && i <= 3 && j >= 2 && j <= 3) {
        lo = min(lo, c);
        hi = max(hi, c);
      }
    }
  }
  return clamp(sum / total, lo, hi);
}
// The coarse part of `image` around p: a 3×3 binomial (four bilinear fetches half a texel off each way).
fn coarse(image: texture_2d<f32>, p: vec2f) -> vec4f {
  var sum = vec4f(0.0);
  for (var i = 0; i < 4; i++) {
    let o = vec2f(f32(i & 1) - 0.5, f32(i >> 1u) - 0.5);
    sum += textureSampleLevel(image, linearSampler, uv(p + o), 0.0);
  }
  return sum * 0.25;
}
// The darkest and brightest of the 3 × 3 texels around p (texel coordinates), per channel.
fn span(image: texture_2d<f32>, p: vec2f) -> array<vec4f, 2> {
  let q = vec2i(round(p));
  let last = vec2i(size) - 1;
  var lo = vec4f(1e9);
  var hi = vec4f(-1e9);
  for (var i = 0; i < 9; i++) {
    let c = textureLoad(image, clamp(q + vec2i(i % 3 - 1, i / 3 - 1), vec2i(0), last), 0);
    lo = min(lo, c);
    hi = max(hi, c);
  }
  return array<vec4f, 2>(lo, hi);
}
fn peak(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)); }
fn unchanged(a: vec4f, b: vec4f) -> f32 { return 1.0 - smoothstep(0.006, 0.02, peak(abs(a.rgb - b.rgb))); }

// Centre-weighted mismatch of A at pa and B at pb (a and b: their centre samples): the centre counts four
// times, so the pixel itself decides (a caption's edge pixel keeps the zero vector even when its neighbours
// move).
fn mismatch(pa: vec2f, pb: vec2f, a: vec4f, b: vec4f) -> f32 {
  var e = 4.0 * abs(luma(a) - luma(b));
  var weight = 4.0;
  let ring = array<vec2f, 4>(vec2f(1.0, 0.0), vec2f(-1.0, 0.0), vec2f(0.0, 1.0), vec2f(0.0, -1.0));
  for (var i = 0; i < 4; i++) {
    e += abs(luma(sampleA(pa + ring[i])) - luma(sampleB(pb + ring[i])));
  }
  weight += 4.0;
  if (MODE == 2u) {
    let diagonal = array<vec2f, 4>(vec2f(1.0, 1.0), vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(-1.0, -1.0));
    for (var i = 0; i < 4; i++) {
      e += 0.5 * abs(luma(sampleA(pa + diagonal[i])) - luma(sampleB(pb + diagonal[i])));
    }
    weight += 2.0;
  }
  return e / weight;
}

// Scores candidate v's three readings and adds them to the soft minimum (see the header).
fn evaluate(v: vec2f) {
  let pa = x - t * v;
  let pb = x + (1.0 - t) * v;
  let a = sampleA(pa);
  let b = sampleB(pb);
  let e = mismatch(pa, pb, a, b);
  // Whether each frame reliably shows something else at the pixel the candidate takes from it: its own
  // motion there differs from the candidate and survives the round trip to the other frame and back.
  let fa = flowF(pa);
  let fb = flowB(pb);
  let otherA = differ(length(fa.xy - v)) * (1.0 - differ(fa.z));
  let otherB = differ(length(fb.xy + v)) * (1.0 - differ(fb.z));
  let behind = BACKGROUND * smoothstep(4.0, 12.0, length(v - stats.motion));
  // Only where neither frame's motion explains the difference.
  let unexplained = (1.0 - otherA) * (1.0 - otherB);
  let farA = select(FARTHER, 0.0, t < 0.5) * unexplained;
  let farB = select(0.0, FARTHER, t < 0.5) * unexplained;
  let moving = select(1.0, 0.0, length(v) < 0.25);
  var backing = 0.0;
  for (var k = 0; k < 4; k++) {
    backing = max(backing, supportW[k] * (1.0 - differ(length(v - supportV[k]))));
  }
  let lacking = SUPPORT * (supportAny - backing);
  let persist = select(PERSIST * still * something, 0.0, landing);
  let covered = COVERED * cover;
  if (landing) { landedMismatch = e; }
  let costs = vec3f(
    e + CONTRADICTED * (otherA + otherB) * (1.0 - still * (1.0 - moving)) + persist * moving + covered + lacking,
    ONE_SIDED + WRONG * otherA + UNSUPPORTED * (1.0 - otherB) + behind + farA + persist + covered + lacking,
    ONE_SIDED + WRONG * otherB + UNSUPPORTED * (1.0 - otherA) + behind + farB + persist + covered + lacking,
  );
  // Soft minimum, kept relative to the best cost so far (weights stay ≤ 1 and never underflow to nothing).
  let low = min(costs.x, min(costs.y, costs.z));
  if (low < best) {
    let rescale = exp((low - best) / TEMPERATURE);
    sum *= rescale;
    total *= rescale;
    mixShare *= rescale;
    detailShare *= rescale;
    meanVector *= rescale;
    best = low;
    bestVector = v;
    bestA = a;
    bestB = b;
  }
  let w = exp((vec3f(best) - costs) / TEMPERATURE);
  sum += w.x * mix(a, b, t) + w.y * a + w.z * b;
  total += w.x + w.y + w.z;
  mixShare += w.x * t + w.z;
  detailShare += w.x * select(0.0, 1.0, t >= 0.5) + w.z;
  meanVector += (w.x + w.y + w.z) * v;
}
// Evaluates v unless a candidate within DUPLICATE was tried already (smooth fields repeat themselves) or the
// best reading so far is already good enough (EARLY).
fn consider(v: vec2f) {
  if (best < EARLY) { return; }
  for (var i = 0; i < 8; i++) {
    if (i < count) {
      let d = abs(tried[i] - v);
      if (d.x + d.y < DUPLICATE) { return; }
    }
  }
  evaluate(v);
  for (var i = 0; i < 8; i++) {
    if (i == count) { tried[i] = v; }
  }
  count++;
}

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let dims = textureDimensions(output);
  if (any(id.xy >= dims)) { return; }
  size = vec2f(dims);
  fieldLast = vec2i(textureDimensions(forward)) - 1;
  let xi = vec2i(id.xy);
  let a0 = textureLoad(imageA, xi, 0);
  // A scene cut is never morphed: A stays until B is due, exactly as the original frames.
  if (stats.cut != 0u) {
    textureStore(output, xi, a0);
    textureStore(readings, xi, vec4f(0.0));
    return;
  }
  t = params.t;
  let b0 = textureLoad(imageB, xi, 0);
  x = vec2f(xi);
  // The vector landing at the pixel's field texel or, where none does (forward projection leaves holes
  // between the texels it moves), at one of its four neighbours: the one furthest in front.
  let home = texel(x);
  var packed = landed[u32(home.y) * u32(fieldLast.x + 1) + u32(home.x)];
  if (packed == 0u) {
    for (var k = 0; k < 4; k++) {
      let q = clamp(home + vec2i(select(k * 2 - 1, 0, k >= 2), select(0, k * 2 - 5, k >= 2)), vec2i(0), fieldLast);
      packed = max(packed, landed[u32(q.y) * u32(fieldLast.x + 1) + u32(q.x)]);
    }
  }
  let arriving = unpack(packed);
  let passing = arriving.z > 0.0 && length(arriving.xy) >= 0.5;
  // Unchanged here and at two or more of the four neighbours (a single equal pixel in moving texture is chance).
  still = 0.0;
  something = 0.0;
  // Whether the vectors of the field texel holding the pixel continue the pair before's motion (fg-hold.wgsl): where they
  // do not (a repeated pattern's alias on static content, as a counter's digits), the pixel keeps 0.8.5's static rules.
  var map = vec3f(1.0, 1.0, 0.0);
  if (pairFlags[3] != 0u) {
    // In place (b) reaches one field texel further: the rim of a changing digit's cell, whose texels see the static
    // background around it and are not marked themselves, blended both digits there.
    let at = texel(x);
    map = textureLoad(continuity, at, 0).rgb;
    for (var k = 0; k < 9; k++) {
      map.z = max(map.z, textureLoad(continuity, clamp(at + vec2i(k % 3 - 1, k / 3 - 1), vec2i(0), fieldLast), 0).b);
    }
  }
  let continues = map.xy;
  let here = unchanged(a0, b0);
  if (here > 0.0) {
    var around = 0.0;
    var low = luma(a0);
    var high = low;
    for (var k = 0; k < 4; k++) {
      let q = clamp(xi + vec2i(select(k * 2 - 1, 0, k >= 2), select(0, k * 2 - 5, k >= 2)), vec2i(0), vec2i(dims) - 1);
      let a = textureLoad(imageA, q, 0);
      let same = unchanged(a, textureLoad(imageB, q, 0));
      around += same;
      // Only what stays counts as static content: the edge of something moving away is not.
      if (same > 0.5) {
        low = min(low, luma(a));
        high = max(high, luma(a));
      }
    }
    still = here * smoothstep(1.5, 2.5, around);
    something = max(smoothstep(STATIC_FROM, STATIC_TO, high - low), 1.0 - min(continues.x, continues.y));
    // Static content (letterbox bars, interface, a still background): nothing can beat the zero vector here. The
    // nearer frame as it is, so its fine detail (grain, dither) is not averaged with the other's. Not where the field
    // texel holding the pixel surely moves (moves): flat background that a thin object crosses between the frames
    // is unchanged in both, and the object must be drawn there at t (see STATIC_FROM).
    if (still >= 1.0 && around >= 3.0 && !passing && moves(flowF(x)) * continues.x < 0.5 && moves(flowB(x)) * continues.y < 0.5) {
      textureStore(output, xi, vec4f(select(a0, b0, t >= 0.5).rgb, 1.0));
      textureStore(readings, xi, vec4f(0.0));
      return;
    }
  }

  count = 0;
  sum = vec4f(0.0);
  total = 0.0;
  best = 1e9;
  bestVector = vec2f(0.0);
  bestA = a0;
  bestB = b0;
  mixShare = 0.0;
  detailShare = 0.0;
  meanVector = vec2f(0.0);
  // The field texel holding the pixel and the one beside it, for the support term (see SUPPORT): each
  // direction's vector, weighted by the texel's structure and by how close its content lands to the pixel at t.
  // (All four texels around the pixel did a little better on line art but cost Balanced 0.2 ms per frame.)
  {
    let corner = vec2i(floor((x + 0.5) / SCALE - 0.5));
    let home = texel(x);
    let beside = clamp(corner + (vec2i(1, 0) ^ (home - corner)), vec2i(0), fieldLast);
    supportAny = 0.0;
    for (var k = 0; k < 2; k++) {
      let q = select(home, beside, k == 1);
      let centre = (vec2f(q) + 0.5) * SCALE - 0.5;
      let f = textureLoad(forward, q, 0);
      let b = textureLoad(backward, q, 0);
      supportV[2 * k] = f.xy;
      supportW[2 * k] = smoothstep(SURE_FROM, SURE_TO, f.w) * (1.0 - smoothstep(3.0 * SCALE, 6.0 * SCALE, length(centre + t * f.xy - x)));
      supportV[2 * k + 1] = -b.xy;
      supportW[2 * k + 1] = smoothstep(SURE_FROM, SURE_TO, b.w) * (1.0 - smoothstep(3.0 * SCALE, 6.0 * SCALE, length(centre + (1.0 - t) * b.xy - x)));
      supportAny = max(supportAny, max(supportW[2 * k], supportW[2 * k + 1]));
    }
  }
  cover = 0.0;
  landing = false;
  if (passing) {
    // Content that lands here at t first: where its own frames agree it is there, it covers what is behind.
    landing = true;
    landedMismatch = 1.0;
    consider(arriving.xy);
    landing = false;
    cover = 1.0 - smoothstep(COVER_FROM, COVER_TO, landedMismatch);
  }
  consider(vec2f(0.0));
  // The field texel holding the pixel first: in smooth motion it settles the pixel and the rest are skipped.
  let f0 = flowF(x).xy;
  let b0v = -flowB(x).xy;
  consider(f0);
  consider(b0v);
  if (MODE != 0u) {
    // Of the four texels whose centres surround the pixel, the one beside the pixel's own and the one above or
    // below it (k = 1, 2; the diagonal one rarely adds a vector that these and the two below lack).
    let base = vec2i(floor((x + 0.5) / SCALE - 0.5));
    let own = texel(x) - base;
    for (var k = 1; k < 3; k++) {
      let o = vec2i(k & 1, k >> 1) ^ own;
      let q = clamp(base + o, vec2i(0), fieldLast);
      consider(textureLoad(forward, q, 0).xy);
      consider(-textureLoad(backward, q, 0).xy);
    }
  }
  // Where the pixel came from in A and where it goes in B: next to a fast object these reach past it to the
  // background it uncovers or covers.
  consider(flowF(x - t * f0).xy);
  consider(-flowB(x + (1.0 - t) * b0v).xy);

  var colour = sum / total;
  // Detail swap: the fine part the readings carry is replaced by the frames' own, sharply resampled at the
  // winning vector: the nearer frame's where both frames show the pixel, the one that does where only one does,
  // in proportion to the readings' weights, so the source of the detail never flips from pixel to pixel (A and B
  // carry different noise and grain). Static pixels (zero vector, A = B) are unchanged.
  let pa = x - t * bestVector;
  let pb = x + (1.0 - t) * bestVector;
  let coarseA = coarse(imageA, pa);
  let coarseB = coarse(imageB, pb);
  colour -= mix(bestA - coarseA, bestB - coarseB, mixShare / total);
  let fromB = detailShare / total;
  if (fromB < 0.999) { colour += (1.0 - fromB) * (sharp(imageA, pa) - coarseA); }
  if (fromB > 0.001) { colour += fromB * (sharp(imageB, pb) - coarseB); }
  // Never more contrast than the source: the colour stays within the range of both frames' 3 × 3 texels around
  // where the readings' mean vector takes it (a smooth position: the range must not follow the winner, which
  // can change from pixel to pixel). No speck darker or brighter than anything near it in A and B is drawn, and
  // the upscaler finds nothing new to sharpen.
  let mean = meanVector / total;
  let spanA = span(imageA, x - t * mean);
  let spanB = span(imageB, x + (1.0 - t) * mean);
  colour = clamp(colour, min(spanA[0], spanB[0]), max(spanA[1], spanB[1]));

  let kept = unchanged(a0, b0);
  let moving = min(continues.x, continues.y) > 0.5;
  if (MODE == 2u && kept > 0.0) {
    // Static high-contrast edges (subtitles, logos, interface): unchanged between A and B and next to a strong step in
    // both. They are held exactly, whatever motion surrounds them. In both: a pixel beside the edge of something that
    // moves away (a bar of a test pattern, an object over a flat wall) has the step in one frame only, and must take the
    // moving content's place at t, not be held as it was (it blackened the edge columns of bars moving over black).
    var low = vec2f(1e9);
    var high = vec2f(-1e9);
    for (var y = -1; y <= 1; y++) {
      for (var xo = -1; xo <= 1; xo++) {
        let q = clamp(xi + vec2i(xo, y), vec2i(0), vec2i(dims) - 1);
        let l = vec2f(luma(textureLoad(imageA, q, 0)), luma(textureLoad(imageB, q, 0)));
        low = min(low, l);
        high = max(high, l);
      }
    }
    let step = high - low;
    let edge = smoothstep(0.12, 0.3, select(step.x, min(step.x, step.y), moving));
    colour = mix(colour, mix(a0, b0, t), kept * edge);
  }
  // Content that changes in place (fg-hold.wgsl, IN_PLACE): the nearer frame as it is, also where a pixel of it is the
  // same in both frames (inside a changing digit's cell; motion candidates drew stray pieces of the other digit there).
  let held = map.z;
  colour = mix(colour, select(a0, b0, t >= 0.5), held);
  textureStore(output, xi, vec4f(colour.rgb, 1.0));
  textureStore(readings, xi, vec4f(mean * (1.0 - held), 0.0, 1.0));
}
