/**
 * Procedural gritty ground textures & neutral tiling grime detail overlay.
 * Variants (grass, dirt, mud, gravel, snow, rock, sand) derive from shared noise
 * generators + palette tints so startup stays well under 1 second.
 */

import * as THREE from 'three';
import { hash2D, tileableNoise2D } from '../core/noise';
import { EARTHY_TERRAIN_PALETTE, STONE_PALETTE } from '../style/palettes';
import { applyGrime, finalizePixelTexture, makeCanvas, makeNearestTexture } from './texUtils';

export interface GroundTextureSet {
  grimeOverlay: THREE.CanvasTexture;
  grass: THREE.CanvasTexture;
  dirt: THREE.CanvasTexture;
  mud: THREE.CanvasTexture;
  gravel: THREE.CanvasTexture;
  snow: THREE.CanvasTexture;
  rock: THREE.CanvasTexture;
  sand: THREE.CanvasTexture;
  stoneFloor: THREE.CanvasTexture;
  dispose: () => void;
}

function buildGrimeOverlay(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const coarse = tileableNoise2D((x / size) * 6, (y / size) * 6, 6, 6, 201);
      const med = tileableNoise2D((x / size) * 16, (y / size) * 16, 16, 16, 307);
      const fine = hash2D(x, y, 409);
      const crack = Math.abs(tileableNoise2D((x / size) * 12, (y / size) * 12, 12, 12, 511) - 0.5) < 0.03 ? -0.18 : 0;
      const lum = Math.max(0.56, Math.min(1.0, 0.8 + (coarse - 0.5) * 0.24 + (med - 0.5) * 0.2 + (fine - 0.5) * 0.14 + crack));
      d[idx] = Math.round(lum * 252);
      d[idx + 1] = Math.round(lum * 246);
      d[idx + 2] = Math.round(lum * 234);
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return makeNearestTexture(canvas, true, true);
}

function buildTintedGround(
  baseRgb: [number, number, number],
  accentRgb: [number, number, number],
  seed: number,
  speckleChance: number,
  palette = EARTHY_TERRAIN_PALETTE,
  size = 128,
): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const n1 = tileableNoise2D((x / size) * 6, (y / size) * 6, 6, 6, seed);
      const n2 = tileableNoise2D((x / size) * 16, (y / size) * 16, 16, 16, seed + 17);
      const mix = n1 * 0.6 + n2 * 0.4;
      const sp = hash2D(x >> 1, y >> 1, seed + 37) > speckleChance ? 22 : 0;
      d[idx] = Math.max(0, Math.min(255, baseRgb[0] + (accentRgb[0] - baseRgb[0]) * mix + sp));
      d[idx + 1] = Math.max(0, Math.min(255, baseRgb[1] + (accentRgb[1] - baseRgb[1]) * mix + sp));
      d[idx + 2] = Math.max(0, Math.min(255, baseRgb[2] + (accentRgb[2] - baseRgb[2]) * mix + sp));
      d[idx + 3] = 255;
    }
  }
  applyGrime(d, size, size, seed + 71, 0.3);
  ctx.putImageData(img, 0, 0);
  return finalizePixelTexture(canvas, ctx, palette, 0.45, 42, true);
}

function buildStoneFloor(size = 128): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const tile = 32;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const gx = Math.floor(x / tile);
      const gy = Math.floor(y / tile);
      const lx = x % tile;
      const ly = y % tile;
      const edge = lx < 2 || ly < 2 || lx > tile - 2 || ly > tile - 2;
      const mossMask = tileableNoise2D((x / size) * 8, (y / size) * 8, 8, 8, 601);
      const slabVar = (hash2D(gx, gy, 613) - 0.5) * 24;
      const grit = (tileableNoise2D((x / size) * 16, (y / size) * 16, 16, 16, 619) - 0.5) * 32;
      const bevel = (lx < 4 || ly < 4) && !edge ? 16 : (lx > tile - 5 || ly > tile - 5) && !edge ? -18 : 0;
      const base = edge ? 30 : 78 + slabVar + grit + bevel;
      const moss = edge && mossMask > 0.48 ? 22 : mossMask > 0.72 ? 12 : 0;
      d[idx] = Math.max(0, Math.min(255, base - moss * 0.4));
      d[idx + 1] = Math.max(0, Math.min(255, base - 4 + moss));
      d[idx + 2] = Math.max(0, Math.min(255, base - 10 - moss * 0.5));
      d[idx + 3] = 255;
    }
  }
  applyGrime(d, size, size, 631, 0.35);
  ctx.putImageData(img, 0, 0);
  return finalizePixelTexture(canvas, ctx, STONE_PALETTE, 0.5, 40, true);
}

export function createGroundTextures(): GroundTextureSet {
  const grimeOverlay = buildGrimeOverlay(128);
  const grass = buildTintedGround([36, 48, 24], [68, 78, 38], 11, 0.94);
  const dirt = buildTintedGround([58, 44, 30], [104, 82, 54], 31, 0.9);
  const mud = buildTintedGround([44, 36, 26], [82, 68, 44], 77, 0.92);
  const gravel = buildTintedGround([58, 56, 52], [116, 112, 102], 103, 0.76, STONE_PALETTE);
  const snow = buildTintedGround([122, 124, 120], [176, 174, 164], 137, 0.96);
  const rock = buildTintedGround([48, 48, 44], [104, 100, 92], 163, 0.88, STONE_PALETTE);
  const sand = buildTintedGround([96, 82, 56], [136, 118, 82], 191, 0.9);
  const stoneFloor = buildStoneFloor(128);

  return {
    grimeOverlay,
    grass,
    dirt,
    mud,
    gravel,
    snow,
    rock,
    sand,
    stoneFloor,
    dispose: () => {
      grimeOverlay.dispose();
      grass.dispose();
      dirt.dispose();
      mud.dispose();
      gravel.dispose();
      snow.dispose();
      rock.dispose();
      sand.dispose();
      stoneFloor.dispose();
    },
  };
}
