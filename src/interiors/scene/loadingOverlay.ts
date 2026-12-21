/**
 * PS1-style full-screen black loading overlay for world <-> interior transitions.
 * - Pure Canvas 2D pixelated rendering (zero external assets, zero WebGL context overhead)
 * - Rotating low-poly flat-shaded rock / glowing lantern
 * - Dithered "LOADING" caption + zone label
 * - Smooth ~0.4 s fade out / fade in, guaranteed >= 0.8 s hold so it never flashes
 */

export const LOADING_FADE_MS = 400;
export const LOADING_MIN_HOLD_MS = 800;

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

const OCTA_VERTS: Vec3[] = [
  { x: 0, y: 1.25, z: 0 },
  { x: 0.78, y: 0.15, z: 0 },
  { x: 0, y: 0.15, z: 0.78 },
  { x: -0.78, y: 0.15, z: 0 },
  { x: 0, y: 0.15, z: -0.78 },
  { x: 0.62, y: -0.58, z: 0 },
  { x: 0, y: -0.58, z: 0.62 },
  { x: -0.62, y: -0.58, z: 0 },
  { x: 0, y: -0.58, z: -0.62 },
  { x: 0, y: -1.15, z: 0 },
];

const OCTA_FACES: Array<[number, number, number]> = [
  [0, 1, 2], [0, 2, 3], [0, 3, 4], [0, 4, 1],
  [1, 5, 6], [1, 6, 2], [2, 6, 7], [2, 7, 3],
  [3, 7, 8], [3, 8, 4], [4, 8, 5], [4, 5, 1],
  [9, 6, 5], [9, 7, 6], [9, 8, 7], [9, 5, 8],
];

const BAYER4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

export class LoadingOverlay {
  private readonly root: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly titleEl: HTMLDivElement;
  private readonly subEl: HTMLDivElement;

  private active = false;
  private rafId = 0;
  private startMs = 0;
  private accentHex = '#e6a85c';
  private timerIds: number[] = [];

  constructor(parent: HTMLElement = document.body) {
    this.root = document.createElement('div');
    this.root.className =
      'fixed inset-0 z-50 flex flex-col items-center justify-center bg-black text-[#dcd4c0] opacity-0 pointer-events-none transition-opacity duration-[400ms] ease-linear';
    this.root.setAttribute('aria-hidden', 'true');

    this.canvas = document.createElement('canvas');
    this.canvas.width = 160;
    this.canvas.height = 112;
    this.canvas.className = 'mb-3 h-[168px] w-[240px] [image-rendering:pixelated]';
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Could not initialize 2D context for loading screen');
    this.ctx = ctx;

    this.titleEl = document.createElement('div');
    this.titleEl.className =
      'font-mono text-lg font-bold tracking-[0.42em] text-[#e8be78] select-none';
    this.titleEl.textContent = 'LOADING';

    this.subEl = document.createElement('div');
    this.subEl.className =
      'mt-2 font-mono text-[11px] uppercase tracking-[0.22em] text-[#8d8572] select-none';
    this.subEl.textContent = '';

    const hintEl = document.createElement('div');
    hintEl.className =
      'mt-8 font-mono text-[10px] tracking-[0.14em] text-[#4e493f] select-none';
    hintEl.textContent = 'L: LANTERN   WASD: MOVE   SHIFT: RUN';

    this.root.append(this.canvas, this.titleEl, this.subEl, hintEl);
    parent.appendChild(this.root);
  }

  isActive(): boolean {
    return this.active;
  }

  /**
   * Runs a full fade-to-black -> work() -> minHold -> fade-back transition.
   * Returns a Promise that resolves once the screen is visible again.
   */
  runTransition(
    label: string,
    accentHex: string,
    work: () => void | Promise<void>,
  ): Promise<void> {
    if (this.active) return Promise.resolve();
    this.active = true;
    this.accentHex = accentHex;
    this.subEl.textContent = label;
    this.startMs = performance.now();
    this.root.classList.remove('pointer-events-none', 'opacity-0');
    this.root.classList.add('pointer-events-auto', 'opacity-100');
    this.root.setAttribute('aria-hidden', 'false');
    this.drawFrame(0);
    this.rafId = requestAnimationFrame(this.animate);

    return new Promise<void>((resolve) => {
      // Wait for fade-to-black before executing scene swap/generation
      const t1 = window.setTimeout(async () => {
        const workStart = performance.now();
        try {
          await work();
        } finally {
          const held = performance.now() - workStart;
          const remaining = Math.max(0, LOADING_MIN_HOLD_MS - held);
          const t2 = window.setTimeout(() => {
            this.root.classList.remove('pointer-events-auto', 'opacity-100');
            this.root.classList.add('pointer-events-none', 'opacity-0');
            this.root.setAttribute('aria-hidden', 'true');
            const t3 = window.setTimeout(() => {
              cancelAnimationFrame(this.rafId);
              this.active = false;
              resolve();
            }, LOADING_FADE_MS);
            this.timerIds.push(t3);
          }, remaining);
          this.timerIds.push(t2);
        }
      }, LOADING_FADE_MS);
      this.timerIds.push(t1);
    });
  }

  private animate = (): void => {
    if (!this.active) return;
    const t = (performance.now() - this.startMs) * 0.001;
    this.drawFrame(t);
    this.rafId = requestAnimationFrame(this.animate);
  };

  private drawFrame(t: number): void {
    const { ctx, canvas } = this;
    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);

    // Subtle PS1 ordered-dither vignette dots near the bottom edge
    ctx.fillStyle = '#18140f';
    for (let y = h - 22; y < h; y += 2) {
      const band = (y - (h - 22)) / 22;
      for (let x = 0; x < w; x += 2) {
        if (band * 16 > BAYER4[((y >> 1) & 3) * 4 + ((x >> 1) & 3)]) {
          ctx.fillRect(x, y, 1, 1);
        }
      }
    }

    // Rotate low-poly rock/lantern prism
    const yaw = t * 1.45;
    const pitch = Math.sin(t * 0.85) * 0.22 + 0.18;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);

    const proj = OCTA_VERTS.map((v) => {
      const x1 = v.x * cy - v.z * sy;
      const z1 = v.x * sy + v.z * cy;
      const y2 = v.y * cp - z1 * sp;
      const z2 = v.y * sp + z1 * cp + 4.0;
      const scale = 78 / z2;
      return {
        sx: Math.round(w * 0.5 + x1 * scale),
        sy: Math.round(h * 0.48 - y2 * scale),
        x: x1,
        y: y2,
        z: z2,
      };
    });

    const faces = OCTA_FACES.map(([a, b, c], idx) => {
      const pa = proj[a];
      const pb = proj[b];
      const pc = proj[c];
      const ux = pb.x - pa.x;
      const uy = pb.y - pa.y;
      const uz = pb.z - pa.z;
      const vx = pc.x - pa.x;
      const vy = pc.y - pa.y;
      const vz = pc.z - pa.z;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      const depth = (pa.z + pb.z + pc.z) / 3;
      const ndl = Math.max(0, (nx * -0.4 + ny * 0.72 + nz * -0.56) / len);
      return { pa, pb, pc, nz, depth, ndl, isCore: idx >= 4 && idx < 12 };
    })
      .filter((f) => f.nz < 0)
      .sort((a, b) => b.depth - a.depth);

    const flicker = 0.85 + Math.sin(t * 14) * 0.1 + Math.sin(t * 23) * 0.05;
    for (const f of faces) {
      if (f.isCore) {
        ctx.fillStyle = this.accentHex;
        ctx.globalAlpha = Math.min(1, (0.42 + f.ndl * 0.58) * flicker);
      } else {
        const shade = Math.round(34 + f.ndl * 76);
        ctx.fillStyle = `rgb(${shade},${Math.round(shade * 0.96)},${Math.round(shade * 0.9)})`;
        ctx.globalAlpha = 1;
      }
      ctx.beginPath();
      ctx.moveTo(f.pa.sx, f.pa.sy);
      ctx.lineTo(f.pb.sx, f.pb.sy);
      ctx.lineTo(f.pc.sx, f.pc.sy);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 0.45;
      ctx.strokeStyle = '#090909';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Animated ellipsis dots inside the title
    const dots = '.'.repeat(Math.floor(t * 2.5) % 4);
    this.titleEl.textContent = `LOADING${dots.padEnd(3, ' ')}`;
  }

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    for (const id of this.timerIds) clearTimeout(id);
    this.timerIds.length = 0;
    this.root.remove();
  }
}
