/**
 * Phase 2 tile debug inspector overlay: shows decoded Terrarium elevation heightmap,
 * raw Esri imagery, and PSX-stylized dithered tile side-by-side.
 */

import type { DemTile, RgbaImage } from '../data/types';

function drawRgbaToCanvas(canvas: HTMLCanvasElement, img: RgbaImage): void {
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
}

function drawDemToCanvas(canvas: HTMLCanvasElement, dem: DemTile): { min: number; max: number } {
  canvas.width = dem.width;
  canvas.height = dem.height;
  const ctx = canvas.getContext('2d')!;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < dem.heights.length; i++) {
    const h = dem.heights[i];
    if (h < min) min = h;
    if (h > max) max = h;
  }
  const span = Math.max(1, max - min);
  const out = new Uint8ClampedArray(dem.width * dem.height * 4);
  for (let i = 0; i < dem.heights.length; i++) {
    const t = Math.round(((dem.heights[i] - min) / span) * 255);
    const o = i * 4;
    out[o] = t;
    out[o + 1] = Math.round(t * 0.96);
    out[o + 2] = Math.round(t * 0.85);
    out[o + 3] = 255;
  }
  ctx.putImageData(new ImageData(out, dem.width, dem.height), 0, 0);
  return { min, max };
}

export class TileDebugOverlay {
  private readonly panel: HTMLElement;
  private readonly labelEl: HTMLElement;
  private readonly demCanvas: HTMLCanvasElement;
  private readonly rawCanvas: HTMLCanvasElement;
  private readonly psxCanvas: HTMLCanvasElement;
  private readonly statsEl: HTMLElement;
  private visible = false;

  constructor(root: HTMLElement) {
    this.panel = document.createElement('div');
    this.panel.className = 'pointer-events-auto fixed left-2.5 top-12 z-20 hidden w-[368px] max-w-[92vw] border border-[#6e6452] bg-[#14120e]/95 p-2 text-[10px] text-[#d8d0be]';
    this.panel.setAttribute('aria-label', 'Tile data debug inspector');

    const head = document.createElement('div');
    head.className = 'mb-1.5 flex items-center justify-between border-b border-[#3b362b] pb-1';
    this.labelEl = document.createElement('span');
    this.labelEl.className = 'font-bold text-[#e8be78]';
    this.labelEl.textContent = 'Tile Debug — Waiting for chunk...';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = 'X';
    closeBtn.setAttribute('aria-label', 'Close tile debug inspector');
    closeBtn.className = 'cursor-pointer border border-[#544d3e] bg-[#221f19] px-1.5 py-0.5 hover:bg-[#312c22]';
    closeBtn.addEventListener('click', () => this.setVisible(false));
    head.append(this.labelEl, closeBtn);
    this.panel.appendChild(head);

    const grid = document.createElement('div');
    grid.className = 'grid grid-cols-3 gap-1.5';

    const makeSlot = (caption: string) => {
      const wrap = document.createElement('div');
      wrap.className = 'flex flex-col items-center gap-0.5';
      const cv = document.createElement('canvas');
      cv.className = 'aspect-square w-full border border-[#443f33] bg-black [image-rendering:pixelated]';
      const cap = document.createElement('span');
      cap.className = 'text-[#9e9580]';
      cap.textContent = caption;
      wrap.append(cv, cap);
      grid.appendChild(wrap);
      return cv;
    };

    this.demCanvas = makeSlot('Terrarium DEM');
    this.rawCanvas = makeSlot('Esri Raw');
    this.psxCanvas = makeSlot('PSX Dithered');
    this.panel.appendChild(grid);

    this.statsEl = document.createElement('div');
    this.statsEl.className = 'mt-1.5 text-[#aba28d]';
    this.statsEl.textContent = 'Press T to toggle inspector.';
    this.panel.appendChild(this.statsEl);

    root.appendChild(this.panel);
  }

  setVisible(v: boolean): void {
    this.visible = v;
    this.panel.classList.toggle('hidden', !v);
  }

  toggle(): boolean {
    this.setVisible(!this.visible);
    return this.visible;
  }

  showTile(key: string, dem: DemTile, raw: RgbaImage, styled: RgbaImage): void {
    this.labelEl.textContent = `Tile ${key}${dem.isFallback ? ' (procedural fallback)' : ''}`;
    const range = drawDemToCanvas(this.demCanvas, dem);
    drawRgbaToCanvas(this.rawCanvas, raw);
    drawRgbaToCanvas(this.psxCanvas, styled);
    this.statsEl.textContent = `DEM: ${dem.width}x${dem.height} (${range.min.toFixed(0)}m – ${range.max.toFixed(0)}m) | Raw: ${raw.width}x${raw.height} | PSX: ${styled.width}x${styled.height}`;
  }

  dispose(): void {
    this.panel.remove();
  }
}
