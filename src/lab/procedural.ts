// Deterministic procedural imagery for the GPU checks: a lattice hash, smooth value noise and a natural-looking
// colour texture. Everything is computed here; no image files or third-party material are involved.

/** Deterministic lattice hash in [0, 1). */
export function hash(x: number, y: number, seed: number) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/** Smooth value noise with lattice spacing `cell`. */
export function noise(x: number, y: number, cell: number, seed: number) {
  const gx = Math.floor(x / cell),
    gy = Math.floor(y / cell),
    fx = x / cell - gx,
    fy = y / cell - gy,
    sx = fx * fx * (3 - 2 * fx),
    sy = fy * fy * (3 - 2 * fy);
  const top = hash(gx, gy, seed) * (1 - sx) + hash(gx + 1, gy, seed) * sx,
    bottom = hash(gx, gy + 1, seed) * (1 - sx) + hash(gx + 1, gy + 1, seed) * sx;
  return top * (1 - sy) + bottom * sy;
}
/** A colourful natural-looking texture: value noise at 32, 12 and 5 px (structure at every pyramid level). */
export function textureAt(x: number, y: number, seed: number, fine = false): [number, number, number] {
  let v = 0.15 + 0.4 * noise(x, y, 32, seed) + 0.3 * noise(x, y, 12, seed + 1) + 0.15 * noise(x, y, 5, seed + 2);
  if (fine) v = 0.85 * v + 0.3 * (noise(x, y, 2, seed + 4) - 0.5);
  const tint = 0.12 * (noise(x, y, 24, seed + 3) - 0.5);
  return [v + tint, v, v - tint];
}
