/**
 * Deterministic PRNG, world seed derivation, and fast 3D value noise.
 * Pure TypeScript — zero Three.js dependencies.
 */

function mix32(h: number): number {
  let x = h | 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

/** Deterministic 32-bit seed derived from world coordinates and bounded world size. */
export function deriveCaveSeed(
  lat: number,
  lon: number,
  widthM: number,
  depthM: number,
): number {
  const latI = Math.round(lat * 100000) | 0;
  const lonI = Math.round(lon * 100000) | 0;
  const wI = Math.round(widthM) | 0;
  const dI = Math.round(depthM) | 0;
  let h = 0x51a7c3d9;
  h = mix32(h ^ Math.imul(latI, 374761393));
  h = mix32(h ^ Math.imul(lonI, 668265263));
  h = mix32(h ^ Math.imul(wI, 2246822519));
  h = mix32(h ^ Math.imul(dI, 3266489917));
  return h >>> 0;
}

/** Mulberry32 deterministic PRNG returning floats in [0, 1). */
export function createCaveRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function rngRange(rng: () => number, min: number, max: number): number {
  return min + (max - min) * rng();
}

export function hash3D(ix: number, iy: number, iz: number, seed: number): number {
  const h =
    Math.imul(ix | 0, 374761393) ^
    Math.imul(iy | 0, 668265263) ^
    Math.imul(iz | 0, 2147483647) ^
    Math.imul(seed | 0, 1442695041);
  return mix32(h) / 4294967296;
}

/** Smooth 3D value noise in [-1, 1]. */
export function valueNoise3D(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const n000 = hash3D(ix, iy, iz, seed);
  const n100 = hash3D(ix + 1, iy, iz, seed);
  const n010 = hash3D(ix, iy + 1, iz, seed);
  const n110 = hash3D(ix + 1, iy + 1, iz, seed);
  const n001 = hash3D(ix, iy, iz + 1, seed);
  const n101 = hash3D(ix + 1, iy, iz + 1, seed);
  const n011 = hash3D(ix, iy + 1, iz + 1, seed);
  const n111 = hash3D(ix + 1, iy + 1, iz + 1, seed);

  const nx00 = n000 + (n100 - n000) * ux;
  const nx10 = n010 + (n110 - n010) * ux;
  const nx01 = n001 + (n101 - n001) * ux;
  const nx11 = n011 + (n111 - n011) * ux;

  const nxy0 = nx00 + (nx10 - nx00) * uy;
  const nxy1 = nx01 + (nx11 - nx01) * uy;

  return (nxy0 + (nxy1 - nxy0) * uz) * 2 - 1;
}

/** Two-octave organic 3D noise in [-1, 1] for cave wall displacement. */
export function caveWallNoise3D(x: number, y: number, z: number, seed: number): number {
  const n1 = valueNoise3D(x, y, z, seed);
  const n2 = valueNoise3D(x * 2.03 + 17.1, y * 2.03 - 9.4, z * 2.03 + 5.7, seed + 101);
  return n1 * 0.68 + n2 * 0.32;
}
