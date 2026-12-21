/**
 * Procedural foliage textures painted at 4x resolution, nearest-downscaled, and
 * alpha-cut at 50% (alpha is strictly 0 or 255). Gritty PS1/early-2000s aesthetic
 * with distinct silhouettes for Spruce, Scots Pine, Tall Pine, Dwarf Pine, Oak,
 * Broadleaf, Birch, 3 bush types, and 4 grass/fern ground-cover types.
 */

import * as THREE from 'three';
import { hash1D } from '../core/noise';
import { FOLIAGE_RICH_PALETTE } from '../style/palettes';
import { ditherBufferToPalette } from '../style/dither';
import { makeCanvas, makeNearestTexture } from './texUtils';

export interface FoliageTextureSet {
  conifer: THREE.CanvasTexture;
  scotsPine: THREE.CanvasTexture;
  tallPine: THREE.CanvasTexture;
  broadleaf: THREE.CanvasTexture;
  oak: THREE.CanvasTexture;
  birch: THREE.CanvasTexture;
  dwarfPine: THREE.CanvasTexture;
  bush: THREE.CanvasTexture;
  berryBush: THREE.CanvasTexture;
  juniperBush: THREE.CanvasTexture;
  fern: THREE.CanvasTexture;
  grassTuft: THREE.CanvasTexture;
  tallGrass: THREE.CanvasTexture;
  forestGrass: THREE.CanvasTexture;
  coniferClump: THREE.CanvasTexture;
  broadleafClump: THREE.CanvasTexture;
  mixedClump: THREE.CanvasTexture;
  dispose: () => void;
}

function pickSpruceColor(roll: number): string {
  if (roll > 0.94) return 'rgb(60,84,36)';
  if (roll > 0.78) return 'rgb(44,68,38)';
  if (roll > 0.45) return 'rgb(32,52,32)';
  if (roll > 0.18) return 'rgb(24,38,22)';
  return 'rgb(22,26,12)';
}

function pickPineColor(roll: number): string {
  if (roll > 0.92) return 'rgb(60,84,36)';
  if (roll > 0.70) return 'rgb(44,68,38)';
  if (roll > 0.36) return 'rgb(32,52,32)';
  if (roll > 0.14) return 'rgb(36,60,36)';
  return 'rgb(24,38,22)';
}

function pickOakColor(roll: number): string {
  if (roll > 0.93) return 'rgb(84,72,36)';
  if (roll > 0.78) return 'rgb(74,86,36)';
  if (roll > 0.48) return 'rgb(58,78,34)';
  if (roll > 0.22) return 'rgb(48,56,26)';
  return 'rgb(36,36,12)';
}

function pickBirchColor(roll: number): string {
  if (roll > 0.90) return 'rgb(114,122,56)';
  if (roll > 0.65) return 'rgb(92,108,48)';
  if (roll > 0.32) return 'rgb(60,84,36)';
  if (roll > 0.14) return 'rgb(48,56,26)';
  return 'rgb(36,60,12)';
}

function pickFoliageColor(roll: number): string {
  if (roll > 0.95) return 'rgb(82,96,42)';
  if (roll > 0.84) return 'rgb(60,84,36)';
  if (roll > 0.50) return 'rgb(48,56,26)';
  if (roll > 0.24) return 'rgb(36,60,36)';
  return 'rgb(36,36,12)';
}

function downscaleAlphaCut(hi: HTMLCanvasElement, outW: number, outH: number): THREE.CanvasTexture {
  const { canvas, ctx } = makeCanvas(outW, outH);
  const src = hi.getContext('2d')!.getImageData(0, 0, hi.width, hi.height).data;
  const out = ctx.createImageData(outW, outH);
  const dst = out.data;
  const sx = hi.width / outW;
  const sy = hi.height / outH;

  for (let y = 0; y < outH; y++) {
    const srcY = Math.min(hi.height - 1, Math.floor(y * sy));
    for (let x = 0; x < outW; x++) {
      const srcX = Math.min(hi.width - 1, Math.floor(x * sx));
      const si = (srcY * hi.width + srcX) * 4;
      const di = (y * outW + x) * 4;
      dst[di] = src[si];
      dst[di + 1] = src[si + 1];
      dst[di + 2] = src[si + 2];
      dst[di + 3] = src[si + 3] >= 128 ? 255 : 0;
    }
  }
  ditherBufferToPalette(dst, outW, outH, FOLIAGE_RICH_PALETTE, 0.34, 26);
  ctx.putImageData(out, 0, 0);
  return makeNearestTexture(canvas, false, true);
}

function buildConiferTexture(): THREE.CanvasTexture {
  const outW = 128;
  const outH = 256;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const tiers = 14;

  for (let t = 0; t < tiers; t++) {
    const frac = t / (tiers - 1);
    const yBase = h * (0.08 + frac * 0.8);
    const halfSpan = w * (0.07 + Math.pow(frac, 0.82) * 0.41);

    ctx.fillStyle = t < 3 ? 'rgb(32,52,32)' : 'rgb(24,38,22)';
    ctx.beginPath();
    ctx.moveTo(cx, yBase - 46 - frac * 18);
    ctx.lineTo(cx - halfSpan * 0.76, yBase + 26);
    ctx.lineTo(cx + halfSpan * 0.76, yBase + 26);
    ctx.closePath();
    ctx.fill();

    const branches = 18 + Math.floor(frac * 24);
    for (let b = 0; b < branches; b++) {
      const bf = b / Math.max(1, branches - 1);
      const side = bf * 2 - 1;
      const r1 = hash1D(t * 97 + b * 13, 1401);
      const r2 = hash1D(t * 53 + b * 31, 1409);
      const bx = cx + side * halfSpan * (0.14 + r1 * 0.88);
      const by = yBase + Math.abs(side) * (10 + r2 * 24);
      const col = pickSpruceColor(hash1D(t * 17 + b * 41, 1423));
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(cx + side * halfSpan * 0.04, yBase - 28 - r2 * 14);
      ctx.lineTo(bx + (r1 - 0.5) * 26, by + 26);
      ctx.lineTo(bx - side * 24, by + 4 + r1 * 12);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = col;
      ctx.lineWidth = 4;
      for (let k = 0; k < 4; k++) {
        const kr = hash1D(t * 311 + b * 19 + k, 1433);
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + (kr - 0.5) * 34, by + 10 + kr * 18);
        ctx.stroke();
      }
    }
  }
  return downscaleAlphaCut(hi, outW, outH);
}

/** Scots / Red Pine: crooked russet upper limbs opening into flat windswept pine needle pads. */
function buildScotsPineTexture(): THREE.CanvasTexture {
  const outW = 128;
  const outH = 192;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  // Crooked upper red-pine boughs rising from lower-center
  ctx.strokeStyle = 'rgb(82,56,38)';
  ctx.lineCap = 'round';
  const limbs = [
    { x0: cx, y0: h * 0.94, x1: cx - w * 0.04, y1: h * 0.44, x2: cx - w * 0.28, y2: h * 0.24, lw: 16 },
    { x0: cx, y0: h * 0.94, x1: cx + w * 0.06, y1: h * 0.48, x2: cx + w * 0.30, y2: h * 0.28, lw: 15 },
    { x0: cx - w * 0.02, y0: h * 0.62, x1: cx - w * 0.14, y1: h * 0.36, x2: cx - w * 0.04, y2: h * 0.14, lw: 13 },
    { x0: cx + w * 0.03, y0: h * 0.56, x1: cx + w * 0.16, y1: h * 0.32, x2: cx + w * 0.12, y2: h * 0.16, lw: 12 },
  ];
  for (const l of limbs) {
    ctx.lineWidth = l.lw;
    ctx.beginPath();
    ctx.moveTo(l.x0, l.y0);
    ctx.quadraticCurveTo(l.x1, l.y1, l.x2, l.y2);
    ctx.stroke();
  }

  // Flat-topped irregular umbrella needle pads
  const pads = [
    { px: cx, py: h * 0.14, rx: w * 0.24, ry: h * 0.075 },
    { px: cx - w * 0.24, py: h * 0.24, rx: w * 0.20, ry: h * 0.07 },
    { px: cx + w * 0.26, py: h * 0.26, rx: w * 0.19, ry: h * 0.068 },
    { px: cx - w * 0.09, py: h * 0.32, rx: w * 0.17, ry: h * 0.062 },
    { px: cx + w * 0.14, py: h * 0.18, rx: w * 0.18, ry: h * 0.065 },
  ];
  for (let p = 0; p < pads.length; p++) {
    const pad = pads[p];
    for (let k = 0; k < 28; k++) {
      const r1 = hash1D(p * 71 + k * 13, 3103);
      const r2 = hash1D(p * 43 + k * 29, 3119);
      const ang = r1 * Math.PI * 2;
      const dist = Math.sqrt(r2);
      const x = pad.px + Math.cos(ang) * pad.rx * dist;
      const y = pad.py + Math.sin(ang) * pad.ry * dist;
      const shade = hash1D(p * 97 + k * 19, 3137) + (y < pad.py ? 0.12 : -0.22);
      ctx.fillStyle = pickPineColor(Math.max(0, Math.min(1, shade)));
      ctx.beginPath();
      ctx.ellipse(x, y, 22 + r1 * 18, 10 + r2 * 8, (r1 - 0.5) * 0.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downscaleAlphaCut(hi, outW, outH);
}

/** Tall Woodland / Lodgepole Pine: airy spaced branch whorls with tufted needle sprays. */
function buildTallPineTexture(): THREE.CanvasTexture {
  const outW = 128;
  const outH = 256;
  const { canvas: hi, ctx } = makeCanvas(outW * 4, outH * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;

  // Inner slender stem visible between spaced whorls
  ctx.strokeStyle = 'rgb(58,42,30)';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.moveTo(cx, h * 0.96);
  ctx.lineTo(cx, h * 0.08);
  ctx.stroke();

  const whorls = 8;
  for (let t = 0; t < whorls; t++) {
    const frac = t / (whorls - 1);
    const wy = h * (0.10 + frac * 0.72);
    const span = w * (0.14 + Math.sin(frac * Math.PI * 0.78) * 0.30);

    // Branch arms
    ctx.strokeStyle = 'rgb(58,42,30)';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(cx, wy + 12);
    ctx.lineTo(cx - span * 0.85, wy - 6);
    ctx.moveTo(cx, wy + 10);
    ctx.lineTo(cx + span * 0.85, wy - 4);
    ctx.stroke();

    // Tufted pine needle sprays along each whorl
    const tufts = 14;
    for (let k = 0; k < tufts; k++) {
      const kf = k / (tufts - 1);
      const r1 = hash1D(t * 53 + k * 17, 3209);
      const r2 = hash1D(t * 89 + k * 23, 3221);
      const tx = cx + (kf * 2 - 1) * span * (0.85 + r1 * 0.2);
      const ty = wy + (r2 - 0.5) * 34;
      const shade = hash1D(t * 31 + k * 41, 3251) + (ty < wy ? 0.08 : -0.16);
      ctx.fillStyle = pickPineColor(Math.max(0, Math.min(1, shade)));
      ctx.beginPath();
      ctx.ellipse(tx, ty, 20 + r1 * 18, 12 + r2 * 10, (kf - 0.5) * 0.7, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downscaleAlphaCut(hi, outW, outH);
}

/** Gnarled, wide-spreading Oak Tree: thick lower limbs + billowing multi-lobed oak canopy. */
function buildOakTexture(): THREE.CanvasTexture {
  const out = 128;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const cy = h * 0.44;

  // Heavy spreading oak boughs at base of crown
  ctx.strokeStyle = 'rgb(58,42,30)';
  ctx.lineCap = 'round';
  ctx.lineWidth = 18;
  ctx.beginPath();
  ctx.moveTo(cx, h * 0.96);
  ctx.quadraticCurveTo(cx - w * 0.08, h * 0.66, cx - w * 0.26, h * 0.52);
  ctx.moveTo(cx, h * 0.96);
  ctx.quadraticCurveTo(cx + w * 0.09, h * 0.64, cx + w * 0.27, h * 0.50);
  ctx.moveTo(cx, h * 0.74);
  ctx.lineTo(cx, h * 0.36);
  ctx.stroke();

  // Billowing irregular oak lobes
  const lobes = [
    { lx: cx, ly: cy - h * 0.14, rx: w * 0.26, ry: h * 0.20 },
    { lx: cx - w * 0.23, ly: cy + h * 0.03, rx: w * 0.21, ry: h * 0.18 },
    { lx: cx + w * 0.24, ly: cy + h * 0.02, rx: w * 0.21, ry: h * 0.18 },
    { lx: cx - w * 0.11, ly: cy - h * 0.02, rx: w * 0.20, ry: h * 0.19 },
    { lx: cx + w * 0.12, ly: cy - h * 0.04, rx: w * 0.20, ry: h * 0.19 },
  ];
  for (let l = 0; l < lobes.length; l++) {
    const lobe = lobes[l];
    for (let k = 0; k < 24; k++) {
      const a = hash1D(l * 67 + k * 13, 3307) * Math.PI * 2;
      const d = Math.sqrt(hash1D(l * 41 + k * 29, 3319));
      const x = lobe.lx + Math.cos(a) * lobe.rx * d;
      const y = lobe.ly + Math.sin(a) * lobe.ry * d;
      const shade = hash1D(l * 97 + k * 37, 3331) + (y < cy - 20 ? 0.10 : y > cy + 20 ? -0.24 : 0);
      ctx.fillStyle = pickOakColor(Math.max(0, Math.min(1, shade)));
      ctx.beginPath();
      ctx.ellipse(x, y, 22 + d * 12, 16 + d * 10, a, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downscaleAlphaCut(hi, out, out);
}

/** Silver Birch crown: airy yellow-green foliage with pale papery twigs peeking through. */
function buildBirchCrownTexture(): THREE.CanvasTexture {
  const out = 128;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const cy = h * 0.44;

  // Slender pale birch branches inside the crown
  ctx.strokeStyle = 'rgb(138,134,122)';
  ctx.lineCap = 'round';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.moveTo(cx, h * 0.96);
  ctx.lineTo(cx, h * 0.18);
  ctx.moveTo(cx, h * 0.68);
  ctx.quadraticCurveTo(cx - w * 0.12, h * 0.46, cx - w * 0.22, h * 0.28);
  ctx.moveTo(cx, h * 0.62);
  ctx.quadraticCurveTo(cx + w * 0.12, h * 0.42, cx + w * 0.21, h * 0.26);
  ctx.stroke();

  const clusters = 30;
  for (let i = 0; i < clusters; i++) {
    const a = hash1D(i * 23, 1801) * Math.PI * 2;
    const rad = Math.sqrt(hash1D(i * 41, 1808)) * w * 0.28;
    const lx = cx + Math.cos(a) * rad;
    const ly = cy + Math.sin(a) * rad * 1.24;
    const baseR = w * (0.075 + hash1D(i * 59, 1820) * 0.05);

    for (let k = 0; k < 12; k++) {
      const ka = hash1D(i * 101 + k * 7, 1832) * Math.PI * 2;
      const kd = hash1D(i * 73 + k * 13, 1844) * baseR;
      const x = lx + Math.cos(ka) * kd;
      const y = ly + Math.sin(ka) * kd;
      const shade = hash1D(i * 137 + k * 29, 1862) + (y > cy ? -0.16 : 0.08);
      ctx.fillStyle = pickBirchColor(Math.max(0, Math.min(1, shade)));
      ctx.beginPath();
      ctx.ellipse(x, y, 13 + shade * 9, 9 + shade * 7, ka, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downscaleAlphaCut(hi, out, out);
}

function buildLeafCrown(size: number, seed: number, slender: boolean): THREE.CanvasTexture {
  const { canvas: hi, ctx } = makeCanvas(size * 4, size * 4);
  const w = hi.width;
  const h = hi.height;
  const cx = w * 0.5;
  const cy = h * 0.46;
  const clusters = slender ? 28 : 34;

  for (let i = 0; i < clusters; i++) {
    const a = hash1D(i * 23, seed) * Math.PI * 2;
    const rad = Math.sqrt(hash1D(i * 41, seed + 7)) * w * (slender ? 0.28 : 0.34);
    const lx = cx + Math.cos(a) * rad;
    const ly = cy + Math.sin(a) * rad * (slender ? 1.2 : 0.92);
    const baseR = w * (0.08 + hash1D(i * 59, seed + 19) * 0.06);

    for (let k = 0; k < 14; k++) {
      const ka = hash1D(i * 101 + k * 7, seed + 31) * Math.PI * 2;
      const kd = hash1D(i * 73 + k * 13, seed + 43) * baseR;
      const x = lx + Math.cos(ka) * kd;
      const y = ly + Math.sin(ka) * kd;
      const shade = hash1D(i * 137 + k * 29, seed + 61);
      const bias = y > cy ? -0.18 : 0.04;
      ctx.fillStyle = pickFoliageColor(Math.max(0, Math.min(1, shade + bias)));
      ctx.beginPath();
      ctx.ellipse(x, y, 16 + shade * 12, 10 + shade * 8, ka, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downscaleAlphaCut(hi, size, size);
}

function buildBushTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  // Woody inner twigs
  ctx.strokeStyle = 'rgb(58,42,30)';
  ctx.lineWidth = 6;
  for (let s = 0; s < 5; s++) {
    ctx.beginPath();
    ctx.moveTo(w * 0.5, h);
    ctx.lineTo(w * (0.2 + s * 0.15), h * (0.42 + hash1D(s, 1597) * 0.2));
    ctx.stroke();
  }
  for (let i = 0; i < 65; i++) {
    const r1 = hash1D(i * 17, 1601);
    const r2 = hash1D(i * 31, 1609);
    const x = w * (0.14 + r1 * 0.72);
    const y = h * (0.32 + r2 * 0.62);
    ctx.fillStyle = pickFoliageColor(hash1D(i * 47, 1621) - (y > h * 0.7 ? 0.18 : 0));
    ctx.beginPath();
    ctx.ellipse(x, y, 18 + r1 * 12, 12 + r2 * 10, r1 * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  return downscaleAlphaCut(hi, out, out);
}

/** Low bilberry / heath bush with muted berry/heather specks. */
function buildBerryBushTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 68; i++) {
    const r1 = hash1D(i * 19, 3407);
    const r2 = hash1D(i * 37, 3413);
    const x = w * (0.10 + r1 * 0.80);
    const y = h * (0.42 + r2 * 0.54);
    ctx.fillStyle = pickOakColor(hash1D(i * 53, 3433) - (y > h * 0.75 ? 0.16 : 0));
    ctx.beginPath();
    ctx.ellipse(x, y, 15 + r1 * 10, 10 + r2 * 8, r1 * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let b = 0; b < 18; b++) {
    const bx = w * (0.18 + hash1D(b * 23, 3457) * 0.64);
    const by = h * (0.48 + hash1D(b * 41, 3463) * 0.42);
    ctx.fillStyle = 'rgb(72,42,56)';
    ctx.beginPath();
    ctx.arc(bx, by, 5 + hash1D(b, 3469) * 3, 0, Math.PI * 2);
    ctx.fill();
  }
  return downscaleAlphaCut(hi, out, out);
}

/** Spiky upright evergreen juniper shrub. */
function buildJuniperBushTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 28; i++) {
    const r1 = hash1D(i * 23, 3511);
    const r2 = hash1D(i * 41, 3517);
    const bx = w * (0.18 + r1 * 0.64);
    const tipX = bx + (r1 - 0.5) * w * 0.28;
    const tipY = h * (0.16 + r2 * 0.36);
    ctx.fillStyle = pickPineColor(r2);
    ctx.beginPath();
    ctx.moveTo(bx - 12, h);
    ctx.lineTo(tipX, tipY);
    ctx.lineTo(bx + 12, h);
    ctx.closePath();
    ctx.fill();
  }
  return downscaleAlphaCut(hi, out, out);
}

function buildGrassTuftTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 28; i++) {
    const r1 = hash1D(i * 19, 1511);
    const r2 = hash1D(i * 37, 1523);
    const x0 = w * (0.12 + r1 * 0.76);
    const lean = (r2 - 0.5) * w * 0.48;
    const tipY = h * (0.16 + (1 - r2) * 0.36);
    ctx.fillStyle = r1 > 0.85 ? 'rgb(82,96,42)' : r1 > 0.45 ? 'rgb(60,84,36)' : 'rgb(36,60,12)';
    ctx.beginPath();
    ctx.moveTo(x0 - 8, h);
    ctx.quadraticCurveTo(x0 + lean * 0.35, h * 0.55, x0 + lean, tipY);
    ctx.quadraticCurveTo(x0 + lean * 0.35 + 6, h * 0.6, x0 + 8, h);
    ctx.closePath();
    ctx.fill();
  }
  return downscaleAlphaCut(hi, out, out);
}

/** Tall wild meadow grass with wispy dry/golden seed-head plumes. */
function buildTallGrassTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 24; i++) {
    const r1 = hash1D(i * 23, 3607);
    const r2 = hash1D(i * 43, 3613);
    const x0 = w * (0.14 + r1 * 0.72);
    const lean = (r2 - 0.5) * w * 0.42;
    const tipY = h * (0.06 + r1 * 0.28);
    ctx.fillStyle = r1 > 0.65 ? 'rgb(82,96,42)' : r1 > 0.30 ? 'rgb(60,60,36)' : 'rgb(48,56,26)';
    ctx.beginPath();
    ctx.moveTo(x0 - 7, h);
    ctx.quadraticCurveTo(x0 + lean * 0.4, h * 0.46, x0 + lean, tipY);
    ctx.quadraticCurveTo(x0 + lean * 0.4 + 5, h * 0.5, x0 + 7, h);
    ctx.closePath();
    ctx.fill();

    if (i % 3 === 0) {
      ctx.fillStyle = 'rgb(110,98,56)';
      ctx.beginPath();
      ctx.ellipse(x0 + lean, tipY + 6, 6, 14, lean * 0.004, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return downscaleAlphaCut(hi, out, out);
}

/** Lush dark woodland sedge / forest floor grass. */
function buildForestGrassTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 32; i++) {
    const r1 = hash1D(i * 17, 3701);
    const r2 = hash1D(i * 31, 3719);
    const x0 = w * (0.16 + r1 * 0.68);
    const lean = (r1 - 0.5) * w * 0.62;
    const tipY = h * (0.28 + r2 * 0.36);
    ctx.fillStyle = r2 > 0.80 ? 'rgb(44,68,38)' : r2 > 0.40 ? 'rgb(36,60,36)' : 'rgb(24,38,22)';
    ctx.beginPath();
    ctx.moveTo(x0 - 9, h);
    ctx.quadraticCurveTo(x0 + lean * 0.35, h * 0.58, x0 + lean, tipY);
    ctx.quadraticCurveTo(x0 + lean * 0.35 + 7, h * 0.64, x0 + 9, h);
    ctx.closePath();
    ctx.fill();
  }
  return downscaleAlphaCut(hi, out, out);
}

function buildDwarfPineTexture(): THREE.CanvasTexture {
  const out = 96;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 42; i++) {
    const r1 = hash1D(i * 23, 1901);
    const r2 = hash1D(i * 41, 1907);
    const cx = w * (0.1 + r1 * 0.8);
    const cy = h * (0.38 + r2 * 0.56);
    const span = w * (0.09 + r1 * 0.11);
    const height = h * (0.08 + r2 * 0.1);
    const shade = hash1D(i * 59, 1913) - (cy > h * 0.72 ? 0.22 : 0.04);
    ctx.fillStyle = pickPineColor(Math.max(0, Math.min(1, shade)));
    ctx.beginPath();
    ctx.moveTo(cx, cy - height);
    ctx.lineTo(cx - span, cy + height * 0.6);
    ctx.lineTo(cx + span, cy + height * 0.6);
    ctx.closePath();
    ctx.fill();
  }
  return downscaleAlphaCut(hi, out, out);
}

function buildFernTexture(): THREE.CanvasTexture {
  const out = 64;
  const { canvas: hi, ctx } = makeCanvas(out * 4, out * 4);
  const w = hi.width;
  const h = hi.height;
  for (let i = 0; i < 16; i++) {
    const r1 = hash1D(i * 29, 1931);
    const r2 = hash1D(i * 43, 1949);
    const baseX = w * (0.42 + (r1 - 0.5) * 0.22);
    const tipX = w * (0.06 + (i / 15) * 0.88);
    const tipY = h * (0.16 + r2 * 0.34);
    ctx.fillStyle = r2 > 0.78 ? 'rgb(60,84,36)' : r2 > 0.35 ? 'rgb(48,56,26)' : 'rgb(36,60,36)';
    ctx.beginPath();
    ctx.moveTo(baseX - 10, h);
    ctx.quadraticCurveTo((baseX + tipX) * 0.5, h * 0.45, tipX, tipY);
    ctx.quadraticCurveTo((baseX + tipX) * 0.5 + 14, h * 0.52, baseX + 10, h);
    ctx.closePath();
    ctx.fill();
  }
  return downscaleAlphaCut(hi, out, out);
}

function drawSpruceSilhouette(
  ctx: CanvasRenderingContext2D,
  cx: number,
  topY: number,
  botY: number,
  halfW: number,
  seed: number,
  darkBias: number,
): void {
  const tiers = 9;
  for (let t = 0; t < tiers; t++) {
    const frac = t / (tiers - 1);
    const y = topY + (botY - topY) * frac;
    const span = halfW * (0.16 + Math.pow(frac, 0.85) * 0.84);
    const shade = hash1D(seed + t * 17, 2111) + darkBias - frac * 0.16;
    ctx.fillStyle = pickSpruceColor(Math.max(0, Math.min(1, shade)));
    ctx.beginPath();
    ctx.moveTo(cx, y - (botY - topY) * 0.16);
    ctx.lineTo(cx - span, y + (botY - topY) * 0.08);
    ctx.lineTo(cx + span, y + (botY - topY) * 0.08);
    ctx.closePath();
    ctx.fill();
  }
}

function drawLeafSilhouette(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  seed: number,
  darkBias: number,
  speciesHint = 0,
): void {
  for (let i = 0; i < 18; i++) {
    const r1 = hash1D(seed + i * 23, 2203);
    const r2 = hash1D(seed + i * 41, 2213);
    const ang = r1 * Math.PI * 2;
    const dist = Math.sqrt(r2);
    const x = cx + Math.cos(ang) * rx * dist * 0.72;
    const y = cy + Math.sin(ang) * ry * dist * 0.72;
    const shade = hash1D(seed + i * 53, 2221) + darkBias + (y < cy ? 0.12 : -0.18);
    const c = Math.max(0, Math.min(1, shade));
    ctx.fillStyle = speciesHint > 0.68 ? pickBirchColor(c) : speciesHint > 0.34 ? pickOakColor(c) : pickFoliageColor(c);
    ctx.beginPath();
    ctx.ellipse(x, y, rx * 0.36, ry * 0.34, ang, 0, Math.PI * 2);
    ctx.fill();
  }
}

function buildClumpTexture(kind: 'conifer' | 'broadleaf' | 'mixed'): THREE.CanvasTexture {
  const outW = 192;
  const outH = 128;
  const { canvas: hi, ctx } = makeCanvas(outW * 2, outH * 2);
  const w = hi.width;
  const h = hi.height;
  const count = 8;

  for (let pass = 0; pass < 2; pass++) {
    const darkBias = pass === 0 ? -0.18 : 0.06;
    const treesInPass = pass === 0 ? 4 : count - 4;
    for (let i = 0; i < treesInPass; i++) {
      const idx = pass * 4 + i;
      const r1 = hash1D(idx * 37, 2309 + (kind === 'conifer' ? 1 : kind === 'broadleaf' ? 7 : 13));
      const r2 = hash1D(idx * 61, 2333);
      const cx = w * (0.14 + ((i + 0.25 + r1 * 0.5) / treesInPass) * 0.72);
      const treeTop = h * (pass === 0 ? 0.06 + r2 * 0.14 : 0.16 + r2 * 0.16);
      const botY = h * 0.98;
      const isConifer = kind === 'conifer' || (kind === 'mixed' && idx % 2 === 0);

      if (isConifer) {
        drawSpruceSilhouette(ctx, cx, treeTop, botY, w * (0.11 + r1 * 0.05), idx * 97, darkBias);
      } else {
        const crownY = treeTop + (botY - treeTop) * 0.42;
        drawLeafSilhouette(ctx, cx, crownY, w * (0.13 + r1 * 0.05), (botY - treeTop) * 0.42, idx * 113, darkBias, r1);
      }
    }
  }
  return downscaleAlphaCut(hi, outW, outH);
}

export function createFoliageTextures(): FoliageTextureSet {
  const conifer = buildConiferTexture();
  const scotsPine = buildScotsPineTexture();
  const tallPine = buildTallPineTexture();
  const broadleaf = buildLeafCrown(128, 1701, false);
  const oak = buildOakTexture();
  const birch = buildBirchCrownTexture();
  const dwarfPine = buildDwarfPineTexture();
  const bush = buildBushTexture();
  const berryBush = buildBerryBushTexture();
  const juniperBush = buildJuniperBushTexture();
  const fern = buildFernTexture();
  const grassTuft = buildGrassTuftTexture();
  const tallGrass = buildTallGrassTexture();
  const forestGrass = buildForestGrassTexture();
  const coniferClump = buildClumpTexture('conifer');
  const broadleafClump = buildClumpTexture('broadleaf');
  const mixedClump = buildClumpTexture('mixed');
  return {
    conifer,
    scotsPine,
    tallPine,
    broadleaf,
    oak,
    birch,
    dwarfPine,
    bush,
    berryBush,
    juniperBush,
    fern,
    grassTuft,
    tallGrass,
    forestGrass,
    coniferClump,
    broadleafClump,
    mixedClump,
    dispose: () => {
      conifer.dispose();
      scotsPine.dispose();
      tallPine.dispose();
      broadleaf.dispose();
      oak.dispose();
      birch.dispose();
      dwarfPine.dispose();
      bush.dispose();
      berryBush.dispose();
      juniperBush.dispose();
      fern.dispose();
      grassTuft.dispose();
      tallGrass.dispose();
      forestGrass.dispose();
      coniferClump.dispose();
      broadleafClump.dispose();
      mixedClump.dispose();
    },
  };
}
