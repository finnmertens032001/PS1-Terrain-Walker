/**
 * Lightweight debug Tuning Panel (toggled with backtick `) for dialing lighting,
 * post-processing, fog, clouds, and time of day live — plus "Copy Settings as JSON".
 */

import type { AppConfig } from '../config';

export interface TuningState {
  ambientScale: number;
  sunScale: number;
  cloudCoverageOverride: number; // -1 uses drifting WeatherSystem value
}

export interface TuningCallbacks {
  onChange: () => void;
  onTimeJump: (hour: number) => void;
  onCloudCoverage: (cov: number) => void;
  getTimeHour: () => number;
  getCloudCoverage: () => number;
}

export class TuningPanel {
  private readonly root: HTMLElement;
  private readonly cfg: AppConfig;
  private readonly state: TuningState;
  private readonly cb: TuningCallbacks;
  private readonly statusEl: HTMLElement;
  private readonly timeSlider: HTMLInputElement;
  private readonly timeVal: HTMLElement;
  private readonly cloudSlider: HTMLInputElement;
  private readonly cloudVal: HTMLElement;
  private open = false;

  constructor(parent: HTMLElement, cfg: AppConfig, state: TuningState, cb: TuningCallbacks) {
    this.cfg = cfg;
    this.state = state;
    this.cb = cb;

    this.root = document.createElement('div');
    this.root.className =
      'pointer-events-auto fixed right-2.5 top-11 z-20 hidden w-64 border border-[#6e644f] bg-[#171511]/95 p-2.5 text-[10px] text-[#dcd4c0] shadow-lg';
    this.root.setAttribute('aria-label', 'Live tuning panel');
    this.root.addEventListener('keydown', (e) => e.stopPropagation());

    const header = document.createElement('div');
    header.className = 'mb-2 flex items-center justify-between border-b border-[#3f392d] pb-1';
    const title = document.createElement('span');
    title.className = 'font-bold uppercase tracking-wider text-[#e8be78]';
    title.textContent = 'Tuning [`]';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.className = 'cursor-pointer px-1 text-[13px] text-[#a69d88] hover:text-[#fff]';
    closeBtn.addEventListener('click', () => this.setOpen(false));
    header.append(title, closeBtn);
    this.root.appendChild(header);

    const list = document.createElement('div');
    list.className = 'flex flex-col gap-1.5';

    list.appendChild(
      this.makeSlider('Exposure', 0.6, 1.8, 0.02, cfg.EXPOSURE_LIFT, (v) => {
        cfg.EXPOSURE_LIFT = v;
        cb.onChange();
      }, (v) => v.toFixed(2)),
    );
    list.appendChild(
      this.makeSlider('Saturation', 0.5, 1.8, 0.02, cfg.SATURATION, (v) => {
        cfg.SATURATION = v;
        cb.onChange();
      }, (v) => `${Math.round(v * 100)}%`),
    );
    list.appendChild(
      this.makeSlider('Ambient', 0.3, 2.0, 0.05, state.ambientScale, (v) => {
        state.ambientScale = v;
        cb.onChange();
      }, (v) => `${v.toFixed(2)}x`),
    );
    list.appendChild(
      this.makeSlider('Sun', 0.2, 2.2, 0.05, state.sunScale, (v) => {
        state.sunScale = v;
        cb.onChange();
      }, (v) => `${v.toFixed(2)}x`),
    );
    list.appendChild(
      this.makeSlider('Dither', 0, 1, 0.02, cfg.DITHER_STRENGTH, (v) => {
        cfg.DITHER_STRENGTH = v;
        cb.onChange();
      }, (v) => v.toFixed(2)),
    );
    list.appendChild(
      this.makeSlider('Fog', 0.25, 2.5, 0.05, cfg.FOG_DENSITY, (v) => {
        cfg.FOG_DENSITY = v;
        cb.onChange();
      }, (v) => `${v.toFixed(2)}x`),
    );

    const cloudRow = this.makeSliderRow('Clouds', 0, 1, 0.02, cfg.CLOUD_COVERAGE, (v) => {
      state.cloudCoverageOverride = v;
      cb.onCloudCoverage(v);
    }, (v) => `${Math.round(v * 100)}%`);
    this.cloudSlider = cloudRow.input;
    this.cloudVal = cloudRow.val;
    list.appendChild(cloudRow.el);

    const timeRow = this.makeSliderRow('Time', 0, 24, 0.1, cb.getTimeHour(), (v) => {
      cb.onTimeJump(v);
    }, (v) => formatHhMm(v));
    this.timeSlider = timeRow.input;
    this.timeVal = timeRow.val;
    list.appendChild(timeRow.el);

    this.root.appendChild(list);

    const footer = document.createElement('div');
    footer.className = 'mt-2.5 flex items-center justify-between gap-2 border-t border-[#3f392d] pt-2';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.textContent = 'Copy Settings as JSON';
    copyBtn.className =
      'flex-1 cursor-pointer border border-[#7c6138] bg-[#2a2114] px-2 py-1 text-[10px] uppercase tracking-wide text-[#e8be78] hover:bg-[#3a2d1b]';
    copyBtn.addEventListener('click', () => this.copyJson());
    footer.appendChild(copyBtn);
    this.root.appendChild(footer);

    this.statusEl = document.createElement('div');
    this.statusEl.className = 'mt-1 h-3 text-center text-[9px] text-[#9ec48e]';
    this.root.appendChild(this.statusEl);

    parent.appendChild(this.root);
  }

  private makeSliderRow(
    label: string,
    min: number,
    max: number,
    step: number,
    initial: number,
    onInput: (val: number) => void,
    fmt: (val: number) => string,
  ): { el: HTMLElement; input: HTMLInputElement; val: HTMLElement } {
    const el = document.createElement('label');
    el.className = 'flex items-center justify-between gap-2';
    const name = document.createElement('span');
    name.className = 'w-14 text-[#b8b09c]';
    name.textContent = label;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(initial);
    input.setAttribute('aria-label', `Tune ${label}`);
    input.className = 'w-28 accent-[#d8a760] cursor-pointer';
    const val = document.createElement('span');
    val.className = 'w-10 text-right font-mono tabular-nums text-[#e6dec9]';
    val.textContent = fmt(initial);
    input.addEventListener('input', () => {
      const n = Number(input.value);
      val.textContent = fmt(n);
      onInput(n);
    });
    el.append(name, input, val);
    return { el, input, val };
  }

  private makeSlider(
    label: string,
    min: number,
    max: number,
    step: number,
    initial: number,
    onInput: (val: number) => void,
    fmt: (val: number) => string,
  ): HTMLElement {
    return this.makeSliderRow(label, min, max, step, initial, onInput, fmt).el;
  }

  private async copyJson(): Promise<void> {
    const payload = {
      EXPOSURE_LIFT: Number(this.cfg.EXPOSURE_LIFT.toFixed(3)),
      GAMMA_LIFT: Number(this.cfg.GAMMA_LIFT.toFixed(3)),
      SATURATION: Number(this.cfg.SATURATION.toFixed(3)),
      DITHER_STRENGTH: Number(this.cfg.DITHER_STRENGTH.toFixed(3)),
      QUANTIZE_BITS: this.cfg.QUANTIZE_BITS,
      FILM_GRAIN_STRENGTH: Number(this.cfg.FILM_GRAIN_STRENGTH.toFixed(3)),
      FOG_DENSITY: Number(this.cfg.FOG_DENSITY.toFixed(3)),
      CLOUD_COVERAGE: Number(this.cb.getCloudCoverage().toFixed(3)),
      SHADOW_MODE: this.cfg.SHADOW_MODE,
      SHADOW_MAP_SIZE: this.cfg.SHADOW_MAP_SIZE,
      ambientScale: Number(this.state.ambientScale.toFixed(3)),
      sunScale: Number(this.state.sunScale.toFixed(3)),
      timeHour: Number(this.cb.getTimeHour().toFixed(2)),
    };
    const json = JSON.stringify(payload, null, 2);
    try {
      await navigator.clipboard.writeText(json);
      this.statusEl.textContent = 'Copied to clipboard';
    } catch {
      const ta = document.createElement('textarea');
      ta.value = json;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      this.statusEl.textContent = 'Copied (fallback)';
    }
    window.setTimeout(() => {
      this.statusEl.textContent = '';
    }, 2000);
  }

  syncReadouts(): void {
    if (!this.open) return;
    const h = this.cb.getTimeHour();
    this.timeSlider.value = String(h);
    this.timeVal.textContent = formatHhMm(h);
    const c = this.cb.getCloudCoverage();
    this.cloudSlider.value = String(c);
    this.cloudVal.textContent = `${Math.round(c * 100)}%`;
  }

  isOpen(): boolean {
    return this.open;
  }

  setOpen(open: boolean): void {
    this.open = open;
    this.root.classList.toggle('hidden', !open);
    if (open) this.syncReadouts();
  }

  toggle(): boolean {
    this.setOpen(!this.open);
    return this.open;
  }

  dispose(): void {
    this.root.remove();
  }
}

function formatHhMm(hour: number): string {
  const norm = ((hour % 24) + 24) % 24;
  const hh = Math.floor(norm);
  const mm = Math.floor((norm - hh) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
