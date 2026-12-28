// Frame generation, step 2: block motion estimation on the luma pyramid, coarse to fine.
// A field belongs to one frame (`refLevel`) and points at the other (`tgtLevel`): refLevel(p) ≈ tgtLevel(p + v).
// Vectors are chosen by the mean absolute difference of structure plus a quarter of luma over a patch, each
// texel's difference capped (ROBUST) so the part of a patch that the other frame uncovers or covers cannot
// outweigh the part that matches: a moving object's vector then reaches its own edges; plus how many of the
// sixteen census bits of each texel differ (CENSUS; fg-pyramid.wgsl: which of its neighbours are brighter or darker).
// Texel layout of a field: xy = vector in working-resolution pixels, z = structure cost of that vector (the
// brightness-independent part, which the scene-cut statistics use), w = texture energy of the patch
// (mean |structure|).
struct Level {
  // Working pixels per texel of this level (2, 4, 8 or 16).
  scale: f32,
  // Full-search radius in texels (search and seek); for refine, the rescue radius (0: none, see refine).
  radius: i32,
  // Cost per texel of distance from the predicted vector: favours smooth fields and, at the coarsest
  // level, the zero vector, so static overlays keep zero motion.
  lambda: f32,
  // Sub-texel refinement around the best vector (finest level).
  subpixel: u32,
}
override PATCH: i32 = 1;
// Whether the score counts the census (CENSUS): in the searches (search and seek), which pick vectors from many
// whole-texel candidates; refinement keeps to the vectors they found, ±1 texel.
override CENSUS_ON: bool = true;
@group(0) @binding(0) var refLevel: texture_2d<f32>;
@group(0) @binding(1) var tgtLevel: texture_2d<f32>;
@group(0) @binding(2) var<uniform> level: Level;
@group(0) @binding(3) var field: texture_storage_2d<rgba16float, write>;
// The next coarser field of the same direction (seek and refine).
@group(0) @binding(4) var coarse: texture_2d<f32>;

// Per-texel differences above these count only this much when choosing a vector (structure, luma).
const ROBUST = vec2f(0.04, 0.12);
// Weight of the census distance per texel (the share of its sixteen census bits that differ, 0 … 1). The census
// matches where the frames show the same edges, lines and corners, whatever their brightness and wherever within a
// texel they fall. Where motion is a fraction of a texel off the search's whole-texel steps, a thin high-contrast line
// or a bar's edge leaves large luma and structure differences at the right vector, capped by ROBUST, so they could score
// worse than a wrong vector whose patch slides along the line or off it; its census still matches. Measured on a 24p test
// pattern of thin white bars over black (src/lab/gpu-kodi.ts) moving 1.92 texels a frame at 1/16 size: in the bars'
// shafts a vertical shift of two texels scored 0.0306 against 0.0354 for none, so the bars' vectors wobbled up and down.
const CENSUS = 0.03;
// Rescue (refine with a rescue radius): a texel is searched again when its best raw structure cost is above
// RESCUE_FLOOR and above RESCUE_RATIO times its texture energy; the result must score below RESCUE_GAIN times
// the current vector's, distance costing RESCUE_LAMBDA per texel.
const RESCUE_FLOOR = 0.008;
// ... and only where the costs one texel around the vector are no more than RESCUE_FLAT times its own: motion
// that was found, even a fraction of a texel off, sits in a clear dip of the cost surface.
const RESCUE_FLAT = 2.2;
const RESCUE_RATIO = 0.75;
const RESCUE_GAIN = 0.6;
const RESCUE_LAMBDA = 0.0004;
fn taps() -> f32 { return f32((2 * PATCH + 1) * (2 * PATCH + 1)); }

// A pyramid texel: luma, structure and census (brighter, darker).
fn at(t: texture_2d<f32>, p: vec2i) -> vec4f {
  return textureLoad(t, clamp(p, vec2i(0), vec2i(textureDimensions(t)) - 1), 0);
}
struct Sum {
  raw: vec2f,
  robust: vec2f,
  census: u32,
}
fn accumulate(s: Sum, a: vec4f, b: vec4f) -> Sum {
  let d = abs(vec2f(a.g - b.g, a.r - b.r));
  // The censuses are stored as 1 + bits / 256 (fg-pyramid.wgsl): XOR of the f32 bit patterns cancels the exponent and
  // leaves the differing bits at 15–22; the darker half moves down to 7–14, so one count covers both.
  var census = s.census;
  if (CENSUS_ON) { census += countOneBits((bitcast<u32>(a.b) ^ bitcast<u32>(b.b)) | ((bitcast<u32>(a.a) ^ bitcast<u32>(b.a)) >> 8u)); }
  return Sum(s.raw + d, s.robust + min(d, ROBUST), census);
}
// (structure cost, luma cost, robust score). The raw costs leave the census out: they say how well the pictures match
// (scene cuts, fg-stats.wgsl; match quality, fg-median.wgsl; the sub-texel fit), the score chooses the vector.
fn finish(s: Sum) -> vec3f {
  return vec3f(s.raw / taps(), (s.robust.x + 0.25 * s.robust.y + CENSUS / 16.0 * f32(s.census)) / taps());
}
// Costs of vector v at p, from the level textures.
fn costs(p: vec2i, v: vec2i) -> vec3f {
  var s = Sum(vec2f(0.0), vec2f(0.0), 0u);
  for (var y = -PATCH; y <= PATCH; y++) {
    for (var x = -PATCH; x <= PATCH; x++) {
      let o = vec2i(x, y);
      s = accumulate(s, at(refLevel, p + o), at(tgtLevel, p + o + v));
    }
  }
  return finish(s);
}
fn score(c: vec3f) -> f32 { return c.z; }
// Costs of vector v at p over a 3×3 patch, whatever PATCH is (the rescue search: a patch larger than a small
// object would match the background around it instead).
fn costs3(p: vec2i, v: vec2i) -> vec3f {
  var s = Sum(vec2f(0.0), vec2f(0.0), 0u);
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let o = vec2i(x, y);
      s = accumulate(s, at(refLevel, p + o), at(tgtLevel, p + o + v));
    }
  }
  return vec3f(s.raw / 9.0, (s.robust.x + 0.25 * s.robust.y + CENSUS / 16.0 * f32(s.census)) / 9.0);
}
// The cost the sub-texel fit uses (see refine).
fn fitCost(p: vec2i, v: vec2i) -> f32 {
  let c = costs(p, v);
  return c.x + 0.25 * c.y;
}
fn energy(p: vec2i) -> f32 {
  var e = 0.0;
  for (var y = -PATCH; y <= PATCH; y++) {
    for (var x = -PATCH; x <= PATCH; x++) {
      e += abs(at(refLevel, p + vec2i(x, y)).g);
    }
  }
  return e / taps();
}

struct Best {
  v: vec2i,
  structure: f32,
  score: f32,
}
// Exhaustive search within ±radius texels of zero, zero first (it wins ties).
fn scan(p: vec2i, radius: i32) -> Best {
  let c0 = costs(p, vec2i(0));
  var best = Best(vec2i(0), c0.x, score(c0));
  for (var y = -radius; y <= radius; y++) {
    for (var x = -radius; x <= radius; x++) {
      best = tryVector(p, vec2i(x, y), best);
    }
  }
  return best;
}
// One candidate, scored with the cost of its distance from zero.
fn tryVector(p: vec2i, v: vec2i, best: Best) -> Best {
  let c = costs(p, v);
  let s = score(c) + level.lambda * length(vec2f(v));
  if (s < best.score) { return Best(v, c.x, s); }
  return best;
}

// Coarsest level: exhaustive search within ±radius texels.
@compute @workgroup_size(8, 8)
fn search(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(field);
  if (any(id.xy >= size)) { return; }
  let p = vec2i(id.xy);
  let best = scan(p, level.radius);
  textureStore(field, p, vec4f(vec2f(best.v) * level.scale, best.structure, energy(p)));
}

// Coarser vectors worth trying at a texel: the parent's and its neighbours' out to four texels, so a moving
// object's vector reaches its own edges even where the coarser level got a band of edge texels wrong (their
// patches straddle background that the other frame uncovers or covers, and match nothing well).
const REACH = array<vec2i, 13>(
  vec2i(0, 0), vec2i(1, 0), vec2i(-1, 0), vec2i(0, 1), vec2i(0, -1), vec2i(2, 0), vec2i(-2, 0),
  vec2i(0, 2), vec2i(0, -2), vec2i(4, 0), vec2i(-4, 0), vec2i(0, 4), vec2i(0, -4),
);

// A second exhaustive search one level finer: small fast objects that the coarsest level averaged away are
// found here, while the coarser vectors (the parent's ±1 texel, and its neighbours') keep the range for large
// motion. Vectors inside the exhaustive window are not tried twice.
@compute @workgroup_size(8, 8)
fn seek(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(field);
  if (any(id.xy >= size)) { return; }
  let p = vec2i(id.xy);
  let radius = level.radius;
  var best = scan(p, radius);
  let last = vec2i(textureDimensions(coarse)) - 1;
  let cp = clamp(p / 2, vec2i(0), last);
  let parent = vec2i(round(textureLoad(coarse, cp, 0).xy / level.scale));
  // The parent's vector ±1 texel, then each neighbour's as it is (a run of equal ones once).
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let w = parent + vec2i(x, y);
      if (any(abs(w) > vec2i(radius))) { best = tryVector(p, w, best); }
    }
  }
  var previous = parent;
  for (var i = 1; i < 13; i++) {
    let v = vec2i(round(textureLoad(coarse, clamp(cp + REACH[i], vec2i(0), last), 0).xy / level.scale));
    if (all(abs(v - parent) <= vec2i(1)) || all(v == previous) || all(abs(v) <= vec2i(radius))) { continue; }
    previous = v;
    best = tryVector(p, v, best);
  }
  textureStore(field, p, vec4f(vec2f(best.v) * level.scale, best.structure, energy(p)));
}

// Finer levels: the coarser vectors (see REACH) plus zero, then ±1 texel around the best (and optionally a
// sub-texel fit). Moving away from the parent's vector costs a little, capped, so the field stays smooth
// without holding on to a wrong parent.
@compute @workgroup_size(8, 8)
fn refine(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(field);
  if (any(id.xy >= size)) { return; }
  let p = vec2i(id.xy);
  let last = vec2i(textureDimensions(coarse)) - 1;
  let cp = clamp(p / 2, vec2i(0), last);
  let predicted = textureLoad(coarse, cp, 0).xy / level.scale;
  var best = vec2i(round(predicted));
  let first = costs(p, best);
  var bestRaw = first.x;
  var bestScore = score(first);
  // The best candidate's cost as it is, neither capped (ROBUST) nor smoothed: the sub-texel fit needs costs that
  // keep rising away from the minimum. Capped ones level off within a texel on detailed texture, so both sides
  // of the minimum look the same and the fit would leave whole-texel vectors where motion is fractional.
  var bestFit = first.x + 0.25 * first.y;
  // Neighbours' vectors equal to the parent's or to the one before are not tried again (in smooth motion
  // they all are).
  let parent = best;
  var previous = best;
  for (var i = 1; i < 14; i++) {
    var v = vec2i(0);
    if (i < 13) { v = vec2i(round(textureLoad(coarse, clamp(cp + REACH[i], vec2i(0), last), 0).xy / level.scale)); }
    if (all(v == parent) || all(v == previous)) { continue; }
    previous = v;
    let c = costs(p, v);
    let s = score(c) + level.lambda * min(length(vec2f(v) - predicted), 1.5);
    if (s < bestScore) {
      bestScore = s;
      bestFit = c.x + 0.25 * c.y;
      bestRaw = c.x;
      best = v;
    }
  }
  let centre = best;
  var around = array<f32, 9>();
  around[4] = bestFit;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      if (x == 0 && y == 0) { continue; }
      let v = centre + vec2i(x, y);
      let c = costs(p, v);
      around[(y + 1) * 3 + (x + 1)] = c.x + 0.25 * c.y;
      let s = score(c) + level.lambda * min(length(vec2f(v) - predicted), 1.5);
      if (s < bestScore) {
        bestScore = s;
        bestFit = c.x + 0.25 * c.y;
        bestRaw = c.x;
        best = v;
      }
    }
  }
  // Rescue: a texel whose best vector still matches no better than its own texture differs from flat (its cost
  // is about its energy) is content the coarser levels did not follow, typically a small or thin object moving
  // further than its own size, which they averaged away. It gets a wide search of its own (every other vector
  // within ±radius texels with a 3×3 patch, then ±1 texel around the best) and keeps the result only when it
  // matches clearly better, so noise and grain, whose matches are poor everywhere, keep their smooth vectors.
  // Motion that was found, even a fraction of a texel off, sits in a clear dip of the costs around it.
  var lost = false;
  if (level.radius > 0 && bestRaw > RESCUE_FLOOR) {
    var low = 1e9;
    var high = 0.0;
    for (var i = 0; i < 9; i++) {
      low = min(low, around[i]);
      high = max(high, around[i]);
    }
    lost = high < RESCUE_FLAT * low && bestRaw > RESCUE_RATIO * energy(p);
  }
  if (lost) {
    let current = score(costs3(p, best)) + RESCUE_LAMBDA * length(vec2f(best));
    var found = best;
    var foundScore = current;
    let reach = level.radius;
    for (var y = -reach; y <= reach; y += 2) {
      for (var x = -reach; x <= reach; x += 2) {
        let v = vec2i(x, y);
        let s = score(costs3(p, v)) + RESCUE_LAMBDA * length(vec2f(v));
        if (s < foundScore) {
          foundScore = s;
          found = v;
        }
      }
    }
    let coarse = found;
    foundScore = 1e9;
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let v = coarse + vec2i(x, y);
        let s = score(costs3(p, v)) + RESCUE_LAMBDA * length(vec2f(v));
        if (s < foundScore) {
          foundScore = s;
          found = v;
        }
      }
    }
    if (any(found != best) && foundScore < RESCUE_GAIN * current) {
      let c = costs(p, found);
      best = found;
      bestRaw = c.x;
      bestFit = c.x + 0.25 * c.y;
    }
  }
  var sub = vec2f(0.0);
  if (level.subpixel != 0u) {
    // The costs one texel either side of the best vector on each axis: known from the scan when the best is
    // its centre, computed here when the scan moved to a neighbour (where fractional motion lies between two
    // texels, it often does, and skipping the fit there would leave whole-texel vectors).
    var left = around[3];
    var right = around[5];
    var up = around[1];
    var down = around[7];
    if (any(best != centre)) {
      left = fitCost(p, best - vec2i(1, 0));
      right = fitCost(p, best + vec2i(1, 0));
      up = fitCost(p, best - vec2i(0, 1));
      down = fitCost(p, best + vec2i(0, 1));
    }
    // Only a clear minimum is refined: on flat areas the cost surface is noise, and a random fraction there
    // would resample static detail (deband dither, grain) for nothing. The fit is a V, not a parabola: a sum
    // of absolute differences grows linearly with the offset, and a parabola through it pulls every fraction
    // towards the whole texel.
    let dx = left - 2.0 * bestFit + right;
    let dy = up - 2.0 * bestFit + down;
    if (dx > 2e-3) { sub.x = clamp(0.5 * (left - right) / (max(left, right) - bestFit), -0.5, 0.5); }
    if (dy > 2e-3) { sub.y = clamp(0.5 * (up - down) / (max(up, down) - bestFit), -0.5, 0.5); }
  }
  textureStore(field, p, vec4f((vec2f(best) + sub) * level.scale, bestRaw, energy(p)));
}
