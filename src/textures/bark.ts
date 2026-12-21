/**
 * Procedural 32x64 tree bark texture set (NearestFilter):
 * - spruce: dark rugged greyish-brown scaly conifer bark
 * - oak: chunky deeply furrowed dark oak bark with subtle moss near base
 * - birch: papery ash-white birch bark with dark horizontal lenticels & dark base
 * - pine: Scots/red pine bark (dark lower plates transitioning to warm russet upper bark)
 */

import * as THREE from 'three';
import { hash2D, tileableNoise2D } from '../core/noise';
import { BIRCH_BARK_PALETTE, PINE_BARK_PALETTE, WOOD_PALETTE } from '../style/palettes';
import { applyGrime, finalizePixelTexture, makeCanvas } from './texUtils';

export interface BarkTextureSet {
  spruce: THREE.CanvasTexture;
  oak: THREE.CanvasTexture;
  birch: THREE.CanvasTexture;
  pine: THREE.CanvasTexture;
  dispose: () => void;
}

function buildSpruceBark(): THREE.CanvasTexture {
  const w = 32;
  const h = 64;
  const { canvas, ctx } = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const plate = tileableNoise2D((x / w) * 8, (y / h) * 6, 8, 6, 1301);
      const scale = tileableNoise2D((x / w) * 14, (y / h) * 10, 14, 10, 1307);
      const furrow = Math.abs(Math.sin((x / w) * Math.PI * 6 + plate * 2.2));
      const base = 30 + furrow * 34 + (scale - 0.5) * 20;
      d[idx] = Math.max(0, Math.min(255, base + 6));
      d[idx + 1] = Math.max(0, Math.min(255, base - 1));
      d[idx + 2] = Math.max(0, Math.min(255, base - 8));
      d[idx + 3] = 255;
    }
  }
  applyGrime(d, w, h, 1319, 0.34);
  ctx.putImageData(img, 0, 0);
  return finalizePixelTexture(canvas, ctx, WOOD_PALETTE, 0.45, 34, true);
}

function buildOakBark(): THREE.CanvasTexture {
  const w = 32;
  const h = 64;
  const { canvas, ctx } = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    // Note: uv.y = 0 is bottom in Three.js, canvas y = h - 1 is bottom
    const vBottom = y / h;
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const ridge = tileableNoise2D((x / w) * 7, (y / h) * 3, 7, 3, 1409);
      const crag = tileableNoise2D((x / w) * 15, (y / h) * 9, 15, 9, 1423);
      const furrow = Math.pow(Math.abs(Math.sin((x / w) * Math.PI * 5 + ridge * 2.6)), 0.72);
      const base = 26 + furrow * 48 + (crag - 0.5) * 18;
      // Subtle mossy root tint near bottom of oak trunk
      const mossAmt = vBottom > 0.72 ? (vBottom - 0.72) * 2.8 * Math.max(0, ridge - 0.42) : 0;
      d[idx] = Math.max(0, Math.min(255, base + 8 - mossAmt * 14));
      d[idx + 1] = Math.max(0, Math.min(255, base - 2 + mossAmt * 22));
      d[idx + 2] = Math.max(0, Math.min(255, base - 14 - mossAmt * 10));
      d[idx + 3] = 255;
    }
  }
  applyGrime(d, w, h, 1439, 0.36);
  ctx.putImageData(img, 0, 0);
  return finalizePixelTexture(canvas, ctx, WOOD_PALETTE, 0.48, 36, true);
}

function buildBirchBark(): THREE.CanvasTexture {
  const w = 32;
  const h = 64;
  const { canvas, ctx } = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    const fromTop = y / (h - 1); // 0 top -> 1 bottom
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const paper = tileableNoise2D((x / w) * 4, (y / h) * 8, 4, 8, 1511);
      const band = tileableNoise2D((x / w) * 3, (y / h) * 24, 3, 24, 1523);
      const lenticel = tileableNoise2D((x / w) * 6, (y / h) * 42, 6, 42, 1531);
      const grain = hash2D(x, y, 1543);

      // Rough dark fissured bark near the very bottom of the birch trunk
      const baseCracks = fromTop > 0.80 ? Math.min(1, (fromTop - 0.80) / 0.16) : 0;
      const crackNoise = tileableNoise2D((x / w) * 9, (y / h) * 5, 9, 5, 1553);

      let lum = 166 + (paper - 0.5) * 28 + (grain - 0.5) * 12;
      if (band < 0.24) lum -= 34;
      if (lenticel > 0.72 && (y % 3 !== 0)) lum -= 92;
      if (lenticel > 0.84) lum -= 42;

      if (baseCracks > 0) {
        const darkVal = 28 + crackNoise * 52;
        lum = lum * (1 - baseCracks * (0.45 + crackNoise * 0.5)) + darkVal * baseCracks * (0.45 + crackNoise * 0.5);
      }

      d[idx] = Math.max(0, Math.min(255, lum + 4));
      d[idx + 1] = Math.max(0, Math.min(255, lum + 1));
      d[idx + 2] = Math.max(0, Math.min(255, lum - 7));
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return finalizePixelTexture(canvas, ctx, BIRCH_BARK_PALETTE, 0.35, 24, true);
}

function buildPineBark(): THREE.CanvasTexture {
  const w = 32;
  const h = 64;
  const { canvas, ctx } = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const d = img.data;
  for (let y = 0; y < h; y++) {
    const fromTop = y / (h - 1); // upper trunk is warm russet Scots pine, lower trunk dark scaly
    const upperBlend = Math.max(0, Math.min(1, (0.72 - fromTop) / 0.45));
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const plate = tileableNoise2D((x / w) * 6, (y / h) * 8, 6, 8, 1601);
      const flake = tileableNoise2D((x / w) * 11, (y / h) * 14, 11, 14, 1613);
      const crack = Math.abs(plate - 0.5) < 0.08 ? -26 : 0;

      const darkBase = 38 + flake * 34 + crack;
      const russetR = 104 + flake * 38 + crack;
      const russetG = 62 + flake * 26 + crack * 0.7;
      const russetB = 38 + flake * 16 + crack * 0.5;

      d[idx] = Math.max(0, Math.min(255, darkBase * (1 - upperBlend) + russetR * upperBlend));
      d[idx + 1] = Math.max(0, Math.min(255, (darkBase - 6) * (1 - upperBlend) + russetG * upperBlend));
      d[idx + 2] = Math.max(0, Math.min(255, (darkBase - 12) * (1 - upperBlend) + russetB * upperBlend));
      d[idx + 3] = 255;
    }
  }
  applyGrime(d, w, h, 1627, 0.25);
  ctx.putImageData(img, 0, 0);
  return finalizePixelTexture(canvas, ctx, PINE_BARK_PALETTE, 0.42, 30, true);
}

export function createBarkTextures(): BarkTextureSet {
  const spruce = buildSpruceBark();
  const oak = buildOakBark();
  const birch = buildBirchBark();
  const pine = buildPineBark();
  return {
    spruce,
    oak,
    birch,
    pine,
    dispose: () => {
      spruce.dispose();
      oak.dispose();
      birch.dispose();
      pine.dispose();
    },
  };
}

export function createBarkTexture(): THREE.CanvasTexture {
  return buildSpruceBark();
}
