// Frame generation, step 1: one level of the luma pyramid used for motion search.
// Each output texel is a binomial average of the level below (or of the working image's luma for level 1), which
// suppresses the aliasing a plain 2×2 average leaves on fine periodic texture: 4×4 (1 3 3 1) down to an eighth, and
// 6×6 (1 5 10 10 5 1, a separable Gaussian of σ ≈ 1.1 texels of the level below) for the sixteenth and the
// thirty-second (WIDE). Halving the size can only keep detail coarser than two output texels; the wider filter removes
// what is finer before the texels are dropped instead of folding it back as a false, coarser pattern. At those two
// levels the searches that set the range of every vector run (fg-motion.wgsl), and thin high-contrast lines and fine
// periodic patterns used to come through as patterns of their own: on a 24p test pattern of thin white bars over black
// (src/lab/gpu-kodi.ts) the sixteenth's search moved the bars' vectors up and down along them (51% of their texels).
// The finer levels keep the 4×4 filter: their detail is what motion is measured on, and the scene-cut statistics
// (fg-stats.wgsl) read the eighth on the scale they were measured with (with the 6×6 filter there as well, the lab's
// cut between two scenes measured 0.31 bad texels, under the 0.4 that makes a cut).
// Per output texel:
//   r = luma, g = structure (luma minus its 3×3 neighbourhood mean at this level),
//   b, a = ternary census of the 3×3 neighbourhood (see CENSUS), stored as 1 + bits / 256: b has bit k set where
//          neighbour k is brighter than the texel by more than CENSUS, a where it is darker by more than that. In that
//          form the eight bits are exact in f16 and become bits 15–22 of the f32 value's mantissa, so fg-motion.wgsl
//          compares two texels' censuses with XOR on the values' bit patterns, without converting them to integers.
// Matching on structure ignores brightness changes (fades, flashes), and r settles flat areas. The census keeps only
// the sign pattern of the eight differences around the texel, the direction of the local gradient and whether it is an
// edge, a line, a corner or flat: fg-motion.wgsl compares it between frames, which holds where a fraction of a texel of
// motion leaves large differences of luma and structure but changes no sign.
// A workgroup builds an 8×8 tile: it reads the 24×24 texels under the tile's blocks and their neighbours once
// into workgroup memory, filters them there (rows, then columns) and takes the 3×3 neighbourhoods from the filtered
// blocks, so every source texel is read once instead of 144 times.
override FROM_IMAGE: bool = false;
// The 6×6 filter (the sixteenth and the thirty-second); otherwise 4×4.
override WIDE: bool = false;
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d<rgba16float, write>;

const TILE = 8;
// Blocks per tile side: the tile and one neighbour each way.
const BLOCKS = 10;
// Source texels per tile side: block b covers 2b − 2 … 2b + 3 (the 4×4 filter uses 2b − 1 … 2b + 2 of them).
const SPAN = 24;
// Luma difference (0–1) a neighbour must exceed to count as brighter or darker in the census: above compression noise
// and grain at every level (film grain of σ 4/255 is about 0.004 at half size after the filter), so flat areas and
// noise give no bits, as on black, where every census is empty.
const CENSUS = 0.01;
var<workgroup> lumas: array<f32, 576>;
// Rows filtered horizontally: one per source row and block column.
var<workgroup> rows: array<f32, 240>;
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
  let origin = first * 2 - 2;
  for (var i = li; i < u32(SPAN * SPAN); i += 64u) {
    lumas[i] = luma(origin + vec2i(i32(i) % SPAN, i32(i) / SPAN));
  }
  workgroupBarrier();
  for (var i = li; i < u32(BLOCKS * SPAN); i += 64u) {
    let k = (i32(i) / BLOCKS) * SPAN + (i32(i) % BLOCKS) * 2;
    if (WIDE) {
      rows[i] = lumas[k] + 5.0 * lumas[k + 1] + 10.0 * lumas[k + 2] + 10.0 * lumas[k + 3] + 5.0 * lumas[k + 4] + lumas[k + 5];
    } else {
      rows[i] = lumas[k + 1] + 3.0 * lumas[k + 2] + 3.0 * lumas[k + 3] + lumas[k + 4];
    }
  }
  workgroupBarrier();
  for (var i = li; i < u32(BLOCKS * BLOCKS); i += 64u) {
    let k = (i32(i) / BLOCKS) * 2 * BLOCKS + i32(i) % BLOCKS;
    if (WIDE) {
      blocks[i] = (rows[k] + 5.0 * rows[k + BLOCKS] + 10.0 * rows[k + 2 * BLOCKS] + 10.0 * rows[k + 3 * BLOCKS] + 5.0 * rows[k + 4 * BLOCKS] + rows[k + 5 * BLOCKS]) / 1024.0;
    } else {
      blocks[i] = (rows[k + BLOCKS] + 3.0 * rows[k + 2 * BLOCKS] + 3.0 * rows[k + 3 * BLOCKS] + rows[k + 4 * BLOCKS]) / 64.0;
    }
  }
  workgroupBarrier();
  let q = vec2i(group.xy) * TILE + vec2i(lid.xy);
  if (any(q > last)) { return; }
  var sum = 0.0;
  var centre = 0.0;
  var values = array<f32, 9>();
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      // Neighbours past the edge repeat the edge block, as clamped coordinates would.
      let b = clamp(q + vec2i(x, y), vec2i(0), last) - first;
      let v = blocks[b.y * BLOCKS + b.x];
      values[(y + 1) * 3 + x + 1] = v;
      sum += v;
      if (x == 0 && y == 0) { centre = v; }
    }
  }
  var brighter = 0u;
  var darker = 0u;
  var bit = 1u;
  for (var k = 0; k < 9; k++) {
    if (k == 4) { continue; }
    if (values[k] > centre + CENSUS) { brighter |= bit; }
    if (values[k] < centre - CENSUS) { darker |= bit; }
    bit <<= 1u;
  }
  textureStore(dst, q, vec4f(centre, centre - sum / 9.0, 1.0 + f32(brighter) / 256.0, 1.0 + f32(darker) / 256.0));
}
