// Frame generation, step 3: the final fields of a pair, both directions in one dispatch each.
//   median: 3×3 vector median of each raw field. The vector with the smallest summed distance to its
//           neighbours replaces isolated outliers and keeps motion edges sharp, unlike an average; it is then
//           averaged with those of its neighbours within a pixel of it. Cost and energy of the centre texel
//           are kept.
//   check:  how far each median vector is from surviving the round trip (working pixels): a vector of A that
//           lands on B where B's vector leads back to where it started is reliable; one that does not belongs
//           to content the other frame does not show (being covered or just uncovered), or is simply wrong.
//           Written over the raw fields (no longer needed) as (vector, round trip, energy) for synthesis.
@group(0) @binding(0) var forwardIn: texture_2d<f32>;
@group(0) @binding(1) var backwardIn: texture_2d<f32>;
@group(0) @binding(2) var forwardOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(3) var backwardOut: texture_storage_2d<rgba16float, write>;
// Working pixels per field texel (check).
override SCALE: f32 = 2.0;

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
@compute @workgroup_size(8, 8)
fn median(@builtin(global_invocation_id) id: vec3u) {
  let size = textureDimensions(forwardOut);
  if (any(id.xy >= size)) { return; }
  let p = vec2i(id.xy);
  let last = vec2i(size) - 1;
  textureStore(forwardOut, p, filtered(forwardIn, p, last));
  textureStore(backwardOut, p, filtered(backwardIn, p, last));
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
