// Frame generation, step 3: the regularized and checked fields of a pair, both directions in one dispatch each.
//   median:  each texel's measurement and what its regularization needs about it: at the finest level the 3×3
//            vector median of the raw field (the vector with the smallest summed distance to its neighbours,
//            averaged with those within a pixel of it: isolated outliers go, motion edges stay sharp), at the
//            eighth level the raw field itself; how firmly the texel's own picture pins the vector down; and how
//            alike its colour is to the texels beside it.
//   diffuse: one step of edge-aware regularization (the plan's steps minus one, ping-ponging two textures).
//   settle:  the last step, written as an ordinary field (vector, structure cost of the measurement, energy).
//   check:   how far each vector is from surviving the round trip (working pixels): a vector of A that lands
//            on B where B's vector leads back to where it started is reliable; one that does not belongs to
//            content the other frame does not show (being covered or just uncovered), or is simply wrong.
//            Written over the raw fields (no longer needed) as (vector, round trip, energy) for synthesis.
//
// Regularization (run at an eighth after the search there, and at the finest level). Block matching only knows
// what a patch shows. In a flat fill every vector matches, so the field there is arbitrary; along an outline
// only motion across the line is measured (a straight line looks the same wherever along it the patch lands), so
// the vector slides along the line from texel to texel; lossy video adds noise to both. Synthesis then picks a
// different wrong vector at neighbouring pixels, and the picture tears into crumbs along outlines that the
// upscaler then sharpens. So each measurement gets a precision from its picture's structure tensor (the luma
// gradients over the texel and its neighbours): an outline fixes the motion across itself and leaves the motion
// along it free, a corner or texture fixes both, a flat fill neither; structure below the video's noise counts as
// none, and so does a measurement that matches no better than flat. Every step, each texel combines its own
// measurement with its four neighbours' current estimates, weighted by their precision and by how alike the two
// texels' colours are in the frame the field belongs to. What is known spreads one texel per step through regions
// of one colour, not across outlines or colour boundaries, so a hand, an arm or a shaded area moves as one and
// an outline's sliding is settled by its curves and corners. Precision travels with the vectors (an information
// filter): a texel that knows nothing adopts its neighbours' motion at once instead of averaging it with its own
// arbitrary vector. Three things stay as measured: texture (structure in both directions), which block matching
// gets right; a textured patch whose match failed (content the other frame covers or uncovers, or a coarse
// search's miss beside a fast pan's right vectors), which synthesis's occlusion handling reads; and, at the
// finest level, pictures that are not cel: there the strength follows the share of flat texels (fg-stats.wgsl),
// so textured video, which block matching measures well, keeps its fields; except filmed video, once the content hint
// has recognised it, which is regularized at full strength there (LIVE_STRENGTH).
@group(0) @binding(0) var forwardIn: texture_2d<f32>;
@group(0) @binding(1) var backwardIn: texture_2d<f32>;
@group(0) @binding(2) var forwardOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var backwardOut: texture_storage_2d<rgba16float, write>;
// Per texel, constant through the regularization: measured vector, its precision (2 × 2 matrix), energy,
// structure cost and colour likeness to the right and lower neighbours (median writes, diffuse and settle read).
@group(0) @binding(4) var forwardData: texture_storage_2d<rgba32uint, write>;
@group(0) @binding(5) var backwardData: texture_storage_2d<rgba32uint, write>;
// The field's pyramid level of each frame (r = luma) and the frames themselves (colour).
@group(0) @binding(6) var pyramidA: texture_2d<f32>;
@group(0) @binding(7) var pyramidB: texture_2d<f32>;
@group(0) @binding(8) var imageA: texture_2d<f32>;
@group(0) @binding(9) var imageB: texture_2d<f32>;
@group(0) @binding(10) var linearSampler: sampler;
@group(0) @binding(11) var forwardConst: texture_2d<u32>;
@group(0) @binding(12) var backwardConst: texture_2d<u32>;
// The current estimate (vector, precision, energy), read and written by turns.
@group(0) @binding(13) var forwardState: texture_2d<u32>;
@group(0) @binding(14) var backwardState: texture_2d<u32>;
@group(0) @binding(15) var forwardNext: texture_storage_2d<rgba32uint, write>;
@group(0) @binding(16) var backwardNext: texture_storage_2d<rgba32uint, write>;
// The pair's scene statistics (fg-stats.wgsl): how much of the picture is cel.
struct Stats {
  cut: u32,
  bad: f32,
  histogram: f32,
  cost: f32,
  motion: vec2f,
  cel: f32,
  // The content hint's decision (fg-stats.wgsl): 0 undecided, 1 filmed, 2 drawn.
  content: f32,
}
@group(0) @binding(17) var<storage, read> stats: Stats;
// Working pixels per field texel.
override SCALE: f32 = 2.0;
// Whether the regularization starts from the vector median (the finest level) or from the raw field (a coarser
// level, where a fast pan's right vectors can be a scattered minority among a search's misses).
override MEDIAN: bool = true;
// Whether the neighbours' share scales with how much of the picture is cel (the finest level: see fg-stats.wgsl),
// fully from CEL_FROM to CEL_TO; otherwise it is full (the eighth level, whose regularization every picture gains
// from).
override ADAPTIVE: bool = false;
const CEL_FROM = 0.5;
const CEL_TO = 0.75;
// Filmed video (the content hint's decision, Stats.content 1, which also reports its cel share as 0): the finest level
// at this strength, whatever the picture. Film is soft where it moves (shallow focus, motion blur, dust, dark
// interiors): block matching there finds a different plausible vector in every texel, synthesis takes a different one
// at neighbouring pixels, and moving edges break into crumbs and confetti. Regularized, a blurred arm or a defocused
// shoulder moves as one surface. Texture still keeps its own vector, and failed matches keep theirs, as in drawings:
// without either rule, the lab's textured objects moving fast over pans left more artifacts beside them. Measured on a
// screen recording of a filmed movie (FSRCNNX Quality, 2× Quality, 2026-12-12), 184 frame triples
// (made at ½ between decoded frames n and n + 2, against n + 1): isolated specks −23%, false edges (an edge in the
// frame made that the decoded frame has nowhere near) −20%, edges lost +1.1 points, mean error unchanged (6.57 levels).
const LIVE_STRENGTH = 1.0;

// Structure (eigenvalues of the luma structure tensor, per pyramid texel²) below FLOOR is the video's noise;
// above it, precision rises to half of FIRM at KNEE above the floor.
const FLOOR = 0.00005;
const KNEE = 0.002;
const FIRM = 4.0;
// The precision every texel gives its own measurement whatever its picture: where nothing better reaches it,
// it keeps its vector (and in a flat area that nothing reaches, the arbitrary vectors are averaged into a smooth
// field, which synthesis reads with fewer different candidates).
const PRIOR = 0.02;
// How much of its alike neighbours' precision passes to a texel per step.
const PASS = 0.85;
// See step: precision (0 … FIRM) of a measurement's weaker direction from which it is kept as it is.
const KEEP_FROM = 0.5;
const KEEP_TO = 2.0;
// Colour likeness: exp(−(distance / LIKENESS)²), RGB distance of the texels' mean colours.
const LIKENESS = 0.2;
// A measurement that matches no better than this share of its patch's own energy is not one (a patch the
// other frame covers or uncovers, or a failed match): its precision fades out between MATCH_FROM and MATCH_TO.
const MATCH_FROM = 0.35;
const MATCH_TO = 0.8;
// A patch with energy (from FAILED_FROM, fully at FAILED_TO) whose match failed keeps its vector (see the header).
const FAILED_FROM = 0.006;
const FAILED_TO = 0.015;

fn filtered(src: texture_2d<f32>, p: vec2i, last: vec2i) -> vec4f {
  var v = array<vec2f, 9>();
  for (var i = 0; i < 9; i++) {
    v[i] = textureLoad(src, clamp(p + vec2i(i % 3 - 1, i / 3 - 1), vec2i(0), last), 0).xy;
  }
  var best = 4;
  var bestSum = 1e30;
  for (var i = 0; i < 9; i++) {
    var sum = 0.0;
    for (var j = 0; j < 9; j++) {
      let d = abs(v[i] - v[j]);
      sum += d.x + d.y;
    }
    if (sum < bestSum) {
      bestSum = sum;
      best = i;
    }
  }
  // The median's near equals (within a pixel) are averaged with it: sub-pixel estimates scatter from texel to
  // texel, and a smooth field is both more accurate and cheaper to synthesise (neighbouring texels then
  // propose one vector instead of several almost equal ones). A motion edge is kept: the other side's
  // vectors are further away.
  var sum = vec2f(0.0);
  var n = 0.0;
  for (var i = 0; i < 9; i++) {
    let d = abs(v[i] - v[best]);
    if (d.x + d.y < 1.0) {
      sum += v[i];
      n += 1.0;
    }
  }
  let centre = textureLoad(src, p, 0);
  return vec4f(sum / n, centre.z, centre.w);
}
// Mean colour of field texel p in `image` (four bilinear samples a quarter texel off its centre each way).
fn colour(image: texture_2d<f32>, p: vec2i) -> vec3f {
  let size = vec2f(textureDimensions(image));
  let centre = (vec2f(p) + 0.5) * SCALE;
  var sum = vec3f(0.0);
  for (var i = 0; i < 4; i++) {
    let o = (vec2f(f32(i & 1), f32(i >> 1u)) - 0.5) * (0.5 * SCALE);
    sum += textureSampleLevel(image, linearSampler, (centre + o) / size, 0.0).rgb;
  }
  return sum * 0.25;
}
fn alike(a: vec3f, b: vec3f) -> f32 {
  let d = length(a - b) / LIKENESS;
  return exp(-d * d);
}
// Precision of a measurement from the structure tensor of `pyramid` over the 3×3 texels around p: the
// tensor's eigenvalues above the noise floor, each mapped to 0 … FIRM along its own direction.
fn firmness(pyramid: texture_2d<f32>, p: vec2i, last: vec2i) -> vec3f {
  var l = array<f32, 25>();
  for (var i = 0; i < 25; i++) {
    l[i] = textureLoad(pyramid, clamp(p + vec2i(i % 5 - 2, i / 5 - 2), vec2i(0), last), 0).r;
  }
  var t = vec3f(0.0);
  for (var y = 1; y <= 3; y++) {
    for (var x = 1; x <= 3; x++) {
      let g = 0.5 * vec2f(l[y * 5 + x + 1] - l[y * 5 + x - 1], l[(y + 1) * 5 + x] - l[(y - 1) * 5 + x]);
      t += vec3f(g.x * g.x, g.x * g.y, g.y * g.y);
    }
  }
  t /= 9.0;
  // Eigen-decomposition of [[t.x, t.y], [t.y, t.z]].
  let half = 0.5 * (t.x + t.z);
  let spread = sqrt(max(0.0, 0.25 * (t.x - t.z) * (t.x - t.z) + t.y * t.y));
  let major = half + spread;
  let minor = max(0.0, half - spread);
  // The major eigenvector: of (major − t.z, t.y) and (t.y, major − t.x) the longer one (both are, unless the
  // tensor is isotropic and the direction does not matter).
  let e1 = vec2f(major - t.z, t.y);
  let e2 = vec2f(t.y, major - t.x);
  let e = select(e2, e1, dot(e1, e1) >= dot(e2, e2));
  let n = select(vec2f(1.0, 0.0), normalize(e), dot(e, e) > 1e-18);
  let a = max(0.0, major - FLOOR);
  let b = max(0.0, minor - FLOOR);
  let along = FIRM * a / (a + KNEE);
  let across = FIRM * b / (b + KNEE);
  // along · n nᵀ + across · m mᵀ (m ⟂ n), as (xx, xy, yy).
  return vec3f(along * n.x * n.x + across * n.y * n.y, (along - across) * n.x * n.y, along * n.y * n.y + across * n.x * n.x);
}
fn pack(v: vec2f, p: vec3f, energy: f32) -> vec3u {
  return vec3u(pack2x16float(v), pack2x16float(p.xz), pack2x16float(vec2f(p.y, energy)));
}
// Data .w: the measurement's structure cost (f16, kept for the scene statistics) and the likeness to the right
// and lower neighbours (8 bits each).
fn packSide(cost: f32, right: f32, down: f32) -> u32 {
  return (pack2x16float(vec2f(cost, 0.0)) & 0xffffu) | (u32(round(right * 255.0)) << 16u) | (u32(round(down * 255.0)) << 24u);
}
fn sideCost(w: u32) -> f32 { return unpack2x16float(w & 0xffffu).x; }
fn sideRight(w: u32) -> f32 { return f32((w >> 16u) & 0xffu) / 255.0; }
fn sideDown(w: u32) -> f32 { return f32(w >> 24u) / 255.0; }
fn prepare(src: texture_2d<f32>, pyramid: texture_2d<f32>, image: texture_2d<f32>, p: vec2i, last: vec2i) -> vec4u {
  var f = textureLoad(src, p, 0);
  if (MEDIAN) { f = filtered(src, p, last); }
  // A match is judged against its patch's energy (its structure cost is around the energy where it fails).
  let matched = 1.0 - smoothstep(MATCH_FROM, MATCH_TO, f.z / max(f.w, 0.004));
  // A textured patch whose match failed is marked by a negative energy (see step).
  let failed = smoothstep(FAILED_FROM, FAILED_TO, f.w) * (1.0 - matched) > 0.5;
  let prec = select(firmness(pyramid, p, last) * matched, vec3f(0.0), failed);
  let c = colour(image, p);
  let right = alike(c, colour(image, min(p + vec2i(1, 0), last)));
  let down = alike(c, colour(image, min(p + vec2i(0, 1), last)));
  let packed = pack(f.xy, prec, select(f.w, -f.w, failed));
  return vec4u(packed, packSide(f.z, right, down));
}
@compute @workgroup_size(8, 8)
fn median(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(forwardData);
  if (any(id.xy >= size)) { return; }
  let p = vec2i(id.xy);
  let last = vec2i(size) - 1;
  textureStore(forwardData, p, prepare(forwardIn, pyramidA, imageA, p, last));
  textureStore(backwardData, p, prepare(backwardIn, pyramidB, imageB, p, last));
}

struct Estimate {
  v: vec2f,
  // Precision (xx, xy, yy).
  p: vec3f,
  energy: f32,
}
fn unpackEstimate(w: vec4u) -> Estimate {
  let pp = unpack2x16float(w.y);
  let pe = unpack2x16float(w.z);
  return Estimate(unpack2x16float(w.x), vec3f(pp.x, pe.x, pp.y), pe.y);
}
fn times(p: vec3f, v: vec2f) -> vec2f { return vec2f(p.x * v.x + p.y * v.y, p.y * v.x + p.z * v.y); }
// One step for texel p: its own measurement and its four neighbours' current estimates, weighted by precision and
// by how alike the texels look.
fn step(data: texture_2d<u32>, state: texture_2d<u32>, p: vec2i, last: vec2i) -> Estimate {
  let own = textureLoad(data, p, 0);
  let mine = unpackEstimate(own);
  // Own measurement, with the prior every texel keeps on its own vector.
  var info = mine.p + vec3f(PRIOR, 0.0, PRIOR);
  var vec = times(info, mine.v);
  // The neighbours' share: their precision and vectors averaged over how alike they are (a texel along a line
  // takes as much from its two neighbours on the line as one in a fill from its four), PASS of it.
  var gathered = vec3f(0.0);
  var gatheredVec = vec2f(0.0);
  var likeness = 0.0;
  for (var k = 0; k < 4; k++) {
    let o = vec2i(select(k * 2 - 1, 0, k >= 2), select(0, k * 2 - 5, k >= 2));
    let q = p + o;
    if (any(q < vec2i(0)) || any(q > last)) { continue; }
    // Likeness is stored once per pair of texels: right and down at the texel itself, left and up at the
    // neighbour.
    var w = 0.0;
    if (k == 0) { w = sideRight(textureLoad(data, q, 0).w); }
    if (k == 1) { w = sideRight(own.w); }
    if (k == 2) { w = sideDown(textureLoad(data, q, 0).w); }
    if (k == 3) { w = sideDown(own.w); }
    let n = unpackEstimate(textureLoad(state, q, 0));
    gathered += w * n.p;
    gatheredVec += w * times(n.p, n.v);
    likeness += w;
  }
  var strength = 1.0;
  if (ADAPTIVE) { strength = select(smoothstep(CEL_FROM, CEL_TO, stats.cel), LIVE_STRENGTH, stats.content == 1.0); }
  let share = strength * PASS / max(likeness, 1.0);
  info += share * gathered;
  vec += share * gatheredVec;
  // Solve info · v = vec (2 × 2, symmetric, positive definite through the prior).
  let det = info.x * info.z - info.y * info.y;
  let v = vec2f(info.z * vec.x - info.y * vec.y, info.x * vec.y - info.y * vec.x) / det;
  // A failed match (negative energy) keeps its vector and tells its neighbours nothing. Texture (structure in
  // both directions: the measurement's smaller precision from KEEP_FROM, fully at KEEP_TO) keeps its own vector,
  // so fields that block matching measures well stay as measured; only what matching cannot tell, flat fills and
  // motion along outlines, takes its neighbours'.
  if (mine.energy < 0.0) { return Estimate(mine.v, vec3f(0.0), mine.energy); }
  let minor = 0.5 * (mine.p.x + mine.p.z) - sqrt(max(0.0, 0.25 * (mine.p.x - mine.p.z) * (mine.p.x - mine.p.z) + mine.p.y * mine.p.y));
  return Estimate(mix(v, mine.v, smoothstep(KEEP_FROM, KEEP_TO, minor)), info, mine.energy);
}
fn costOf(data: texture_2d<u32>, p: vec2i) -> f32 { return sideCost(textureLoad(data, p, 0).w); }
@compute @workgroup_size(8, 8)
fn diffuse(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(forwardNext);
  if (any(id.xy >= size)) { return; }
  let p = vec2i(id.xy);
  let last = vec2i(size) - 1;
  let f = step(forwardConst, forwardState, p, last);
  let b = step(backwardConst, backwardState, p, last);
  textureStore(forwardNext, p, vec4u(pack(f.v, f.p, f.energy), 0u));
  textureStore(backwardNext, p, vec4u(pack(b.v, b.p, b.energy), 0u));
}
@compute @workgroup_size(8, 8)
fn settle(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(forwardOut);
  if (any(id.xy >= size)) { return; }
  let p = vec2i(id.xy);
  let last = vec2i(size) - 1;
  let f = step(forwardConst, forwardState, p, last);
  let b = step(backwardConst, backwardState, p, last);
  textureStore(forwardOut, p, vec4f(f.v, costOf(forwardConst, p), abs(f.energy)));
  textureStore(backwardOut, p, vec4f(b.v, costOf(backwardConst, p), abs(b.energy)));
}

@compute @workgroup_size(8, 8)
fn check(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(forwardOut);
  if (any(id.xy >= size)) { return; }
  let p = vec2i(id.xy);
  let last = vec2i(size) - 1;
  // The texel's centre in working pixels, and the texel holding a working position.
  let centre = (vec2f(p) + 0.5) * SCALE - 0.5;
  let f = textureLoad(forwardIn, p, 0);
  let b = textureLoad(backwardIn, p, 0);
  let fBack = textureLoad(backwardIn, clamp(vec2i(floor((centre + f.xy + 0.5) / SCALE)), vec2i(0), last), 0).xy;
  let bBack = textureLoad(forwardIn, clamp(vec2i(floor((centre + b.xy + 0.5) / SCALE)), vec2i(0), last), 0).xy;
  textureStore(forwardOut, p, vec4f(f.xy, length(f.xy + fBack), f.w));
  textureStore(backwardOut, p, vec4f(b.xy, length(b.xy + bBack), b.w));
}
