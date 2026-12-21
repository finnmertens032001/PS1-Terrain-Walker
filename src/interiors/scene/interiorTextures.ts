/**
 * Procedural PS1-grade natural rock & floor textures for cave interior styles.
 * All textures are <= 128x128, NearestFilter, palette-quantized & Bayer-dithered,
 * with zero external assets.
 */

import * as THREE from 'three';
import { hash2D, tileableNoise2D } from '../../core/noise';
import type { RGB } from '../../style/palettes';
import {
  applyGrime,
  finalizePixelTexture,
  makeCanvas,
  makeNearestTexture,
} from '../../textures/texUtils';

export interface InteriorTexturePack {
  natural: THREE.Texture;
  grime: THREE.Texture;
  basalt: THREE.CanvasTexture;
  bandedLimestone: THREE.CanvasTexture;
  geode: THREE.CanvasTexture;
  mossy: THREE.CanvasTexture;
  dampFloor: THREE.CanvasTexture;
  waterSurface: THREE.CanvasTexture;
  dispose: () => void;
}

const BASALT_PALETTE: ReadonlyArray<RGB> = [
  [18, 20, 26],
  [28, 32, 40],
  [40, 44, 54],
  [54, 60, 72],
  [70, 76, 88],
  [86, 92, 104],
];

const FLOWSTONE_PALETTE: ReadonlyArray<RGB> = [
  [54, 44, 34],
  [76, 62, 46],
  [102, 84, 62],
  [126, 106, 78],
  [148, 128, 98],
  [168, 148, 118],
  [184, 168, 138],
];

const GEODE_PALETTE: ReadonlyArray<RGB> = [
  [16, 18, 28],
  [26, 30, 44],
  [40, 46, 64],
  [56, 64, 86],
  [78, 88, 112],
  [92, 136, 148],
  [122, 168, 174],
];

const MOSSY_PALETTE: ReadonlyArray<RGB> = [
  [18, 22, 20],
  [28, 36, 28],
  [40, 52, 36],
  [54, 68, 44],
  [72, 84, 54],
  [60, 62, 54],
  [82, 84, 74],
];

const DAMP_FLOOR_PALETTE: ReadonlyArray<RGB> = [
  [18, 19, 20],
  [28, 30, 32],
  [40, 42, 42],
  [54, 56, 52],
  [68, 68, 60],
  [44, 50, 42],
];

/** Fast periodic hex-column Voronoi edge factor (0 on crack seams, 1 in column interior). */
function hexCellEdge(u: number, v: number, cellsX: number, cellsY: number): number {
  const sx = u * cellsX;
  const sy = v * cellsY;
  let d1 = 99;
  let d2 = 99;
  const gx = Math.floor(sx);
  const gy = Math.floor(sy);
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cx = ((gx + ox) % cellsX + cellsX) % cellsX;
      const cy = ((gy + oy) % cellsY + cellsY) % cellsY;
      const hexOff = (cy & 1) * 0.5;
      const jx = (hash2D(cx, cy, 4101) - 0.5) * 0.24;
      const jy = (hash2D(cx, cy, 4109) - 0.5) * 0.24;
      const px = gx + ox + 0.5 + hexOff * 0.35 + jx;
      const py = gy + oy + 0.5 + jy;
      const dist = Math.hypot(sx - px, sy - py);
      if (dist < d1) {
        d2 = d1;
        d1 = dist;
      } else if (dist < d2) {
        d2 = dist;
      }
    }
  }
  return d2 - d1;
}

function createBasaltTexture(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const edge = hexCellEdge(x / size, y / size, 6, 6);
      const isCrack = edge < 0.085;
      const grain = tileableNoise2D((x / size) * 8, (y / size) * 8, 8, 8, 4201);
      const base = isCrack ? 18 + grain * 14 : 44 + grain * 36 + (hash2D(x, y, 4211) - 0.5) * 14;
      d[idx] = Math.max(0, Math.min(255, base - 4));
      d[idx + 1] = Math.max(0, Math.min(255, base));
      d[idx + 2] = Math.max(0, Math.min(255, base + 9));
      d[idx + 3] = 255;
    }
  }
  applyGrime(d, size, size, 4219, 0.28);
  ctx.putImageData(img, 0, 0);
  return finalizePixelTexture(canvas, ctx, BASALT_PALETTE, 0.45, 36, true);
}

function createBandedLimestoneTexture(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const u = x / size;
      const v = y / size;
      const warp = (tileableNoise2D(u * 4, v * 4, 4, 4, 4301) - 0.5) * 0.14;
      const band = Math.sin((v + warp) * Math.PI * 10) * 0.5 + 0.5;
      const drip = tileableNoise2D(u * 14, v * 3, 14, 3, 4317);
      const grit = (hash2D(x, y, 4327) - 0.5) * 14;
      const val = 72 + band * 88 + (drip - 0.5) * 32 + grit;
      d[idx] = Math.max(0, Math.min(255, val + 12));
      d[idx + 1] = Math.max(0, Math.min(255, val));
      d[idx + 2] = Math.max(0, Math.min(255, val - 24));
      d[idx + 3] = 255;
    }
  }
  applyGrime(d, size, size, 4339, 0.22);
  ctx.putImageData(img, 0, 0);
  return finalizePixelTexture(canvas, ctx, FLOWSTONE_PALETTE, 0.45, 38, true);
}

function createGeodeTexture(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const u = x / size;
      const v = y / size;
      const strata = tileableNoise2D(u * 6, v * 6, 6, 6, 4401);
      const vein = tileableNoise2D(u * 12, v * 12, 12, 12, 4411);
      const sparkle = hash2D(x, y, 4423);
      const isFleck = sparkle > 0.968 && vein > 0.45;
      if (isFleck) {
        d[idx] = 112;
        d[idx + 1] = 162;
        d[idx + 2] = 172;
      } else {
        const base = 24 + strata * 50 + (vein < 0.28 ? -10 : 6);
        d[idx] = Math.max(0, Math.min(255, base - 4));
        d[idx + 1] = Math.max(0, Math.min(255, base + 2));
        d[idx + 2] = Math.max(0, Math.min(255, base + 18));
      }
      d[idx + 3] = 255;
    }
  }
  applyGrime(d, size, size, 4441, 0.30);
  ctx.putImageData(img, 0, 0);
  return finalizePixelTexture(canvas, ctx, GEODE_PALETTE, 0.48, 36, true);
}

function createMossyTexture(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const u = x / size;
      const v = y / size;
      const rock = tileableNoise2D(u * 5, v * 8, 5, 8, 4501);
      const moss = tileableNoise2D(u * 7, v * 4, 7, 4, 4517);
      const sheen = tileableNoise2D(u * 14, v * 3, 14, 3, 4523) > 0.72 ? 10 : 0;
      const mossBoost = moss > 0.54 ? (moss - 0.54) * 75 : 0;
      const base = 28 + rock * 44 + sheen + (hash2D(x, y, 4547) - 0.5) * 14;
      d[idx] = Math.max(0, Math.min(255, base - mossBoost * 0.2));
      d[idx + 1] = Math.max(0, Math.min(255, base + 6 + mossBoost * 0.7));
      d[idx + 2] = Math.max(0, Math.min(255, base - mossBoost * 0.3));
      d[idx + 3] = 255;
    }
  }
  applyGrime(d, size, size, 4561, 0.36);
  ctx.putImageData(img, 0, 0);
  return finalizePixelTexture(canvas, ctx, MOSSY_PALETTE, 0.50, 38, true);
}

function createDampFloorTexture(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const u = x / size;
      const v = y / size;
      const puddle = tileableNoise2D(u * 4, v * 4, 4, 4, 4603);
      const grit = tileableNoise2D(u * 14, v * 14, 14, 14, 4621);
      const spec = (hash2D(x, y, 4637) - 0.5) * 18;
      const damp = puddle < 0.42 ? -12 : 0;
      const base = 28 + grit * 34 + damp + spec;
      d[idx] = Math.max(0, Math.min(255, base - 2));
      d[idx + 1] = Math.max(0, Math.min(255, base));
      d[idx + 2] = Math.max(0, Math.min(255, base + 3));
      d[idx + 3] = 255;
    }
  }
  applyGrime(d, size, size, 4649, 0.32);
  ctx.putImageData(img, 0, 0);
  return finalizePixelTexture(canvas, ctx, DAMP_FLOOR_PALETTE, 0.48, 34, true);
}

function createInteriorWaterTexture(size = 64): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const u = x / size;
      const v = y / size;
      const n1 = tileableNoise2D(u * 5, v * 5, 5, 5, 4703);
      const n2 = tileableNoise2D(u * 10, v * 10, 10, 10, 4721);
      const wave = n1 * 0.65 + n2 * 0.35;
      const checker = (x + y) & 1;
      const hi = wave > 0.66 || (wave > 0.56 && checker === 0);
      d[idx] = hi ? 72 : 34;
      d[idx + 1] = hi ? 128 : 74;
      d[idx + 2] = hi ? 118 : 72;
      // PS1 screen-door alpha dither variation (always ankle-deep translucent surface)
      d[idx + 3] = checker === 0 ? 196 : 162;
    }
  }
  ctx.putImageData(img, 0, 0);
  return makeNearestTexture(canvas, true, true);
}

export function createInteriorTexturePack(
  cliffMap: THREE.Texture,
  grimeMap: THREE.Texture,
): InteriorTexturePack {
  const basalt = createBasaltTexture(128);
  const bandedLimestone = createBandedLimestoneTexture(128);
  const geode = createGeodeTexture(128);
  const mossy = createMossyTexture(128);
  const dampFloor = createDampFloorTexture(128);
  const waterSurface = createInteriorWaterTexture(64);
  return {
    natural: cliffMap,
    grime: grimeMap,
    basalt,
    bandedLimestone,
    geode,
    mossy,
    dampFloor,
    waterSurface,
    dispose: () => {
      basalt.dispose();
      bandedLimestone.dispose();
      geode.dispose();
      mossy.dispose();
      dampFloor.dispose();
      waterSurface.dispose();
    },
  };
}
