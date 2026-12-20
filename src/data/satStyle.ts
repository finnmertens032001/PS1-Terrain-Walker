/**
 * Pure pixel-buffer PSX satellite tile stylizer:
 * 1. Nearest-neighbor downscale to 128-256 px
 * 2. Desaturate toward muted earthy tones
 * 3. Ordered Bayer 4x4 dithering + quantization to limited palette
 * ZERO Three.js imports (fully unit-testable in Node).
 */

import { clamp, lerp } from '../core/math';
import { ditherBufferToPalette } from '../style/dither';
import type { RGB } from '../style/palettes';
import type { RgbaImage } from './types';

export function stylizeSatelliteBuffer(
  src: RgbaImage,
  outSize: number,
  palette: ReadonlyArray<RGB>,
  ditherStrength: number,
  desaturate: number,
): RgbaImage {
  const size = Math.max(16, Math.round(outSize));
  const out = new Uint8ClampedArray(size * size * 4);
  const scaleX = src.width / size;
  const scaleY = src.height / size;

  for (let y = 0; y < size; y++) {
    const sy = Math.min(src.height - 1, Math.floor(y * scaleY));
    for (let x = 0; x < size; x++) {
      const sx = Math.min(src.width - 1, Math.floor(x * scaleX));
      const si = (sy * src.width + sx) * 4;
      const di = (y * size + x) * 4;

      let r = src.data[si];
      let g = src.data[si + 1];
      let b = src.data[si + 2];

      // Push toward muted earthy desaturated tone with slight warm shadow tint
      const lum = r * 0.299 + g * 0.587 + b * 0.114;
      r = lerp(r, lum * 1.04, desaturate);
      g = lerp(g, lum * 0.99, desaturate);
      b = lerp(b, lum * 0.88, desaturate);

      // Gentle contrast grit
      r = clamp((r - 115) * 1.08 + 108, 0, 255);
      g = clamp((g - 115) * 1.06 + 106, 0, 255);
      b = clamp((b - 115) * 1.04 + 100, 0, 255);

      out[di] = r;
      out[di + 1] = g;
      out[di + 2] = b;
      out[di + 3] = 255;
    }
  }

  ditherBufferToPalette(out, size, size, palette, ditherStrength, 42);
  return { width: size, height: size, data: out };
}
