// Frame generation, step 5: the frame between A and B at time t (0 < t < 1), at working resolution, written
// where the prefiltered frame normally goes so the engine, scaling and presentation run on it unchanged.
//
// Each pixel x gathers motion candidates v (A→B, in working pixels): zero, the forward and backward field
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
// the object and no torn copy of the background. The zero vector wins wherever A and B agree, which keeps
// static captions, logos and interface sharp. On a scene cut (decided on the GPU, see fg-stats.wgsl) A is held.
// Matching and blending use bilinear samples, and only the blend's coarse part is kept: fine detail (texture,
// grain, dither) comes from one frame alone, resampled with Lanczos-3 at the winning reading's position. Two
// frames blended through vectors that are a fraction of a pixel off would average their detail away, so
// generated frames would be visibly softer and less grainy than decoded ones (pulsing at the output rate).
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
  pad: vec2f,
}
@group(0) @binding(0) var imageA: texture_2d<f32>;
@group(0) @binding(1) var imageB: texture_2d<f32>;
@group(0) @binding(2) var forward: texture_2d<f32>;
@group(0) @binding(3) var backward: texture_2d<f32>;
@group(0) @binding(4) var linearSampler: sampler;
@group(0) @binding(5) var<storage, read> stats: Stats;
@group(0) @binding(6) var<uniform> params: Params;
@group(0) @binding(7) var output: texture_storage_2d<rgba16float, write>;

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
// Soft-minimum temperature: costs this far apart weigh e : 1.
const TEMPERATURE = 0.02;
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
var<private> tried: array<vec2f, 8>;
var<private> count: i32;
var<private> sum: vec4f;
var<private> total: f32;
var<private> best: f32;
var<private> bestVector: vec2f;
var<private> bestShare: f32;
var<private> bestA: vec4f;
var<private> bestB: vec4f;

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
  let persist = PERSIST * still;
  let costs = vec3f(
    e + CONTRADICTED * (otherA + otherB) * (1.0 - still * (1.0 - moving)) + persist * moving,
    ONE_SIDED + WRONG * otherA + UNSUPPORTED * (1.0 - otherB) + behind + farA + persist,
    ONE_SIDED + WRONG * otherB + UNSUPPORTED * (1.0 - otherA) + behind + farB + persist,
  );
  // Soft minimum, kept relative to the best cost so far (weights stay ≤ 1 and never underflow to nothing).
  let low = min(costs.x, min(costs.y, costs.z));
  if (low < best) {
    let rescale = exp((low - best) / TEMPERATURE);
    sum *= rescale;
    total *= rescale;
    best = low;
    bestVector = v;
    bestShare = select(select(1.0, 0.0, costs.y == low), t, costs.x == low);
    bestA = a;
    bestB = b;
  }
  let w = exp((vec3f(best) - costs) / TEMPERATURE);
  sum += w.x * mix(a, b, t) + w.y * a + w.z * b;
  total += w.x + w.y + w.z;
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
    return;
  }
  t = params.t;
  let b0 = textureLoad(imageB, xi, 0);
  x = vec2f(xi);
  // Unchanged here and at two or more of the four neighbours (a single equal pixel in moving texture is chance).
  still = 0.0;
  let here = unchanged(a0, b0);
  if (here > 0.0) {
    var around = 0.0;
    for (var k = 0; k < 4; k++) {
      let q = clamp(xi + vec2i(select(k * 2 - 1, 0, k >= 2), select(0, k * 2 - 5, k >= 2)), vec2i(0), vec2i(dims) - 1);
      around += unchanged(textureLoad(imageA, q, 0), textureLoad(imageB, q, 0));
    }
    still = here * smoothstep(1.5, 2.5, around);
    // Static content (letterbox bars, interface, a still background): nothing can beat the zero vector here.
    // The nearer frame as it is, so its fine detail (grain, dither) is not averaged with the other's.
    if (still >= 1.0 && around >= 3.0) {
      textureStore(output, xi, vec4f(select(a0, b0, t >= 0.5).rgb, 1.0));
      return;
    }
  }

  count = 0;
  sum = vec4f(0.0);
  total = 0.0;
  best = 1e9;
  bestVector = vec2f(0.0);
  bestShare = t;
  bestA = a0;
  bestB = b0;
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
  // Detail swap: the fine part the winning reading carries is replaced by one frame's own, sharply resampled
  // (the nearer frame when both show the pixel, else the one that does). Static pixels (zero vector, A = B)
  // are unchanged.
  let pa = x - t * bestVector;
  let pb = x + (1.0 - t) * bestVector;
  let coarseA = coarse(imageA, pa);
  let coarseB = coarse(imageB, pb);
  colour -= mix(bestA - coarseA, bestB - coarseB, bestShare);
  if (bestShare >= 0.5) {
    colour += sharp(imageB, pb) - coarseB;
  } else {
    colour += sharp(imageA, pa) - coarseA;
  }

  if (MODE == 2u) {
    // Static high-contrast edges (subtitles, logos, interface): unchanged between A and B and next to a
    // strong step in A. They are held exactly, whatever motion surrounds them.
    var low = 1e9;
    var high = -1e9;
    for (var y = -1; y <= 1; y++) {
      for (var xo = -1; xo <= 1; xo++) {
        let l = luma(textureLoad(imageA, clamp(xi + vec2i(xo, y), vec2i(0), vec2i(dims) - 1), 0));
        low = min(low, l);
        high = max(high, l);
      }
    }
    let edge = smoothstep(0.12, 0.3, high - low);
    colour = mix(colour, mix(a0, b0, t), unchanged(a0, b0) * edge);
  }
  textureStore(output, xi, vec4f(colour.rgb, 1.0));
}
