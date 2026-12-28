// Block-mean luma of the working frame for the cadence measure (src/core/cadence.ts): one value per block of a
// 96 × 54 grid, in 8-bit levels, from every other pixel of the block in each direction. Consecutive decoded frames are
// compared block by block on the CPU: drawings held for two or three frames (animation on twos or threes) leave
// near-identical frames between real steps, which camera footage does not.
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> blocks: array<f32>;

const GRID = vec2u(96u, 54u);

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (any(gid.xy >= GRID)) { return; }
  let full = vec2i(textureDimensions(image));
  let lo = vec2i(gid.xy) * full / vec2i(GRID);
  let to = max(lo + 1, (vec2i(gid.xy) + 1) * full / vec2i(GRID));
  var sum = 0.0;
  var n = 0.0;
  for (var y = lo.y; y < to.y; y += 2) {
    for (var x = lo.x; x < to.x; x += 2) {
      sum += dot(clamp(textureLoad(image, vec2i(x, y), 0).rgb, vec3f(0.0), vec3f(1.0)), vec3f(0.2126, 0.7152, 0.0722));
      n += 1.0;
    }
  }
  blocks[gid.y * GRID.x + gid.x] = sum / max(n, 1.0) * 255.0;
}
