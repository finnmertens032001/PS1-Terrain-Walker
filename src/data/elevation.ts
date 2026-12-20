/**
 * AWS Terrarium PNG elevation tile client & decoder.
 * Formula: height (m) = R*256 + G + B/256 - 32768
 * ZERO Three.js imports.
 */

import type { TileCoord } from '../core/geo';
import { tileKey } from '../core/geo';
import { clamp, lerp } from '../core/math';
import { fbm2D } from '../core/noise';
import type { DemTile, ImageDecoder, RgbaImage } from './types';

export function terrariumUrl(z: number, x: number, y: number): string {
  return `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
}

export function decodeTerrariumRgba(img: RgbaImage): Float32Array {
  const count = img.width * img.height;
  const heights = new Float32Array(count);
  const d = img.data;
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    heights[i] = d[o] * 256 + d[o + 1] + d[o + 2] / 256 - 32768;
  }
  return heights;
}

/** Bilinear sample over normalized tile UV in [0, 1]. */
export function sampleDemBilinear(dem: DemTile, u: number, v: number): number {
  const fx = clamp(u, 0, 1) * (dem.width - 1);
  const fy = clamp(v, 0, 1) * (dem.height - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(dem.width - 1, x0 + 1);
  const y1 = Math.min(dem.height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;

  const h00 = dem.heights[y0 * dem.width + x0];
  const h10 = dem.heights[y0 * dem.width + x1];
  const h01 = dem.heights[y1 * dem.width + x0];
  const h11 = dem.heights[y1 * dem.width + x1];

  return lerp(lerp(h00, h10, tx), lerp(h01, h11, tx), ty);
}

/** Deterministic procedural fallback hill/ridge tile when network is offline or blocked. */
export function createFallbackDemTile(tile: TileCoord, size = 64): DemTile {
  const heights = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const wx = tile.x + x / (size - 1);
      const wy = tile.y + y / (size - 1);
      const ridge = fbm2D(wx * 2.1, wy * 2.1, 4, 4242);
      const detail = fbm2D(wx * 6.5, wy * 6.5, 3, 9191) * 0.25;
      heights[y * size + x] = 680 + (ridge * 420 + detail * 180);
    }
  }
  return {
    key: tileKey(tile.z, tile.x, tile.y),
    x: tile.x,
    y: tile.y,
    z: tile.z,
    width: size,
    height: size,
    heights,
    isFallback: true,
  };
}

export async function fetchDemTile(
  tile: TileCoord,
  decoder: ImageDecoder,
  signal?: AbortSignal,
): Promise<DemTile> {
  const key = tileKey(tile.z, tile.x, tile.y);
  const url = terrariumUrl(tile.z, tile.x, tile.y);
  const img = await decoder.decodeUrl(url, signal);
  const heights = decodeTerrariumRgba(img);
  return {
    key,
    x: tile.x,
    y: tile.y,
    z: tile.z,
    width: img.width,
    height: img.height,
    heights,
  };
}
