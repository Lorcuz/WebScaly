// Frame generation, step 1: one level of the luma pyramid used for motion search.
// Each output texel is a 4×4 binomial (1 3 3 1) average of the level below (or of the working image's luma
// for level 1), which suppresses the aliasing a plain 2×2 average leaves on fine periodic texture:
//   r = luma, g = structure (luma minus its 3×3 neighbourhood mean at this level).
// Matching on structure ignores brightness changes (fades, flashes), and r settles flat areas.
// A workgroup builds an 8×8 tile: it reads the 22×22 texels under the tile's blocks and their neighbours once
// into workgroup memory, filters them there (rows, then columns) and takes the 3×3 means from the filtered
// blocks, so every source texel is read once instead of 144 times.
override FROM_IMAGE: bool = false;
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba16float, write>;

const TILE = 8;
// Blocks per tile side: the tile and one neighbour each way.
const BLOCKS = 10;
// Source texels per tile side: block b covers 2b − 1 … 2b + 2.
const SPAN = 22;
var<workgroup> lumas: array<f32, 484>;
// Rows filtered horizontally: one per source row and block column.
var<workgroup> rows: array<f32, 220>;
var<workgroup> blocks: array<f32, 100>;

fn luma(p: vec2i) -> f32 {
  let c = textureLoad(src, clamp(p, vec2i(0), vec2i(textureDimensions(src)) - 1), 0);
  if (FROM_IMAGE) { return dot(clamp(c.rgb, vec3f(0.0), vec3f(1.0)), vec3f(0.2126, 0.7152, 0.0722)); }
  return c.r;
}
@compute @workgroup_size(8, 8)
fn down(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_id) lid: vec3u, @builtin(local_invocation_index) li: u32) {
  let size = textureDimensions(dst);
  let last = vec2i(size) - 1;
  // Block of the tile's first texel minus one, and the first source texel under it.
  let first = vec2i(group.xy) * TILE - 1;
  let origin = first * 2 - 1;
  for (var i = li; i < u32(SPAN * SPAN); i += 64u) {
    lumas[i] = luma(origin + vec2i(i32(i) % SPAN, i32(i) / SPAN));
  }
  workgroupBarrier();
  for (var i = li; i < u32(BLOCKS * SPAN); i += 64u) {
    let k = (i32(i) / BLOCKS) * SPAN + (i32(i) % BLOCKS) * 2;
    rows[i] = lumas[k] + 3.0 * lumas[k + 1] + 3.0 * lumas[k + 2] + lumas[k + 3];
  }
  workgroupBarrier();
  for (var i = li; i < u32(BLOCKS * BLOCKS); i += 64u) {
    let k = (i32(i) / BLOCKS) * 2 * BLOCKS + i32(i) % BLOCKS;
    blocks[i] = (rows[k] + 3.0 * rows[k + BLOCKS] + 3.0 * rows[k + 2 * BLOCKS] + rows[k + 3 * BLOCKS]) / 64.0;
  }
  workgroupBarrier();
  let q = vec2i(group.xy) * TILE + vec2i(lid.xy);
  if (any(q > last)) { return; }
  var sum = 0.0;
  var centre = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      // Neighbours past the edge repeat the edge block, as clamped coordinates would.
      let b = clamp(q + vec2i(x, y), vec2i(0), last) - first;
      let v = blocks[b.y * BLOCKS + b.x];
      sum += v;
      if (x == 0 && y == 0) { centre = v; }
    }
  }
  textureStore(dst, q, vec4f(centre, centre - sum / 9.0, 0.0, 1.0));
}
