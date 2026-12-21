/**
 * Pure synthesized Web Audio API ambience (zero external audio files):
 * - Wind noise band-passed & modulated by global wind speed
 * - River/water rushing noise scaling with distance to nearby water
 * - Subtle daytime birdsong chirps & nighttime cricket pulses
 * - Surface-aware footsteps (grass | dirt | rock | asphalt)
 * Unlocked strictly on user gesture; respects master volume and mute state.
 */

export type FootstepSurface = 'grass' | 'dirt' | 'rock' | 'asphalt';

export class AmbienceAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private waterGain: GainNode | null = null;
  private caveGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private enabled = true;
  private volume = 0.45;
  private unlocked = false;
  private birdTimer = 2.0;
  private cricketTimer = 0.6;
  private dripTimer = 1.6;

  constructor(enabled: boolean, volume: number) {
    this.enabled = enabled;
    this.volume = Math.max(0, Math.min(1, volume));
  }

  unlock(): void {
    if (this.unlocked) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;
      this.masterGain = ctx.createGain();
      this.masterGain.gain.value = this.enabled ? this.volume : 0;
      this.masterGain.connect(ctx.destination);

      // Shared 2-second white noise buffer
      const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      this.noiseBuffer = buf;

      // Looping filtered wind
      const windSrc = ctx.createBufferSource();
      windSrc.buffer = buf;
      windSrc.loop = true;
      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 340;
      windFilter.Q.value = 0.85;
      const windGain = ctx.createGain();
      windGain.gain.value = 0.05;
      windSrc.connect(windFilter).connect(windGain).connect(this.masterGain);
      windSrc.start();
      this.windFilter = windFilter;
      this.windGain = windGain;

      // Looping river/stream noise
      const waterSrc = ctx.createBufferSource();
      waterSrc.buffer = buf;
      waterSrc.loop = true;
      const waterFilter = ctx.createBiquadFilter();
      waterFilter.type = 'lowpass';
      waterFilter.frequency.value = 950;
      const waterGain = ctx.createGain();
      waterGain.gain.value = 0;
      waterSrc.connect(waterFilter).connect(waterGain).connect(this.masterGain);
      waterSrc.start();
      this.waterGain = waterGain;

      // Looping low subterranean cavern rumble/drone
      const caveSrc = ctx.createBufferSource();
      caveSrc.buffer = buf;
      caveSrc.loop = true;
      const caveFilter = ctx.createBiquadFilter();
      caveFilter.type = 'lowpass';
      caveFilter.frequency.value = 110;
      caveFilter.Q.value = 2.4;
      const caveGain = ctx.createGain();
      caveGain.gain.value = 0;
      caveSrc.connect(caveFilter).connect(caveGain).connect(this.masterGain);
      caveSrc.start();
      this.caveGain = caveGain;

      this.unlocked = true;
    } catch {
      // Ignore blocked audio contexts gracefully
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(enabled ? this.volume : 0, this.ctx.currentTime, 0.08);
    }
  }

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx && this.enabled) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.08);
    }
  }

  update(dt: number, windSpeed: number, nightFactor: number, waterDistM: number, caveFactor = 0): void {
    if (!this.unlocked || !this.ctx || !this.enabled || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const cf = Math.max(0, Math.min(1, caveFactor));
    const outdoor = 1 - cf * 0.92;

    if (this.windGain && this.windFilter) {
      const wg = Math.min(0.24, 0.04 + windSpeed * 0.07) * outdoor;
      this.windGain.gain.setTargetAtTime(wg, now, 0.2);
      this.windFilter.frequency.setTargetAtTime(240 + windSpeed * 210 * (1 - cf * 0.5), now, 0.25);
    }

    if (this.waterGain) {
      const near = waterDistM < 110 ? Math.max(0, 1 - waterDistM / 110) : 0;
      this.waterGain.gain.setTargetAtTime(near * near * 0.22 * outdoor, now, 0.2);
    }

    if (this.caveGain) {
      this.caveGain.gain.setTargetAtTime(cf * 0.22, now, 0.35);
    }

    // Occasional birdsong during daylight (silenced underground)
    if (nightFactor < 0.35 && cf < 0.45) {
      this.birdTimer -= dt;
      if (this.birdTimer <= 0) {
        this.birdTimer = 2.6 + Math.random() * 5.2;
        this.playBirdChirp();
      }
    }

    // Soft rhythmic crickets at night (silenced underground)
    if (nightFactor > 0.52 && cf < 0.45) {
      this.cricketTimer -= dt;
      if (this.cricketTimer <= 0) {
        this.cricketTimer = 0.55 + Math.random() * 0.9;
        this.playCricketPulse();
      }
    }

    // Echoed water drips inside caves
    if (cf > 0.32) {
      this.dripTimer -= dt;
      if (this.dripTimer <= 0) {
        this.dripTimer = 1.4 + Math.random() * 3.8;
        this.playWaterDrip(cf);
      }
    }
  }

  playFootstep(surface: FootstepSurface, running: boolean): void {
    if (!this.unlocked || !this.ctx || !this.noiseBuffer || !this.masterGain || !this.enabled) return;
    if (this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = this.ctx.createBiquadFilter();
    filter.type = surface === 'rock' || surface === 'asphalt' ? 'bandpass' : 'lowpass';
    filter.frequency.value =
      surface === 'grass' ? 700 : surface === 'dirt' ? 1100 : surface === 'rock' ? 1650 : 1900;
    filter.Q.value = surface === 'rock' || surface === 'asphalt' ? 1.8 : 0.9;

    const gain = this.ctx.createGain();
    const peak = (running ? 0.16 : 0.1) * (surface === 'grass' ? 0.75 : 1.0);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(peak, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);

    src.connect(filter).connect(gain).connect(this.masterGain);
    src.start(now, Math.random() * 1.4, 0.11);
  }

  private playWaterDrip(caveFactor: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const base = 1050 + Math.random() * 900;
    const vol = 0.036 * caveFactor;
    // Primary drop + subtle cavern echo tap
    const taps = [
      { delay: 0, amp: vol },
      { delay: 0.16 + Math.random() * 0.08, amp: vol * 0.34 },
    ];
    for (const tap of taps) {
      const t0 = now + tap.delay;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(base * 0.78, t0);
      osc.frequency.exponentialRampToValueAtTime(base * 1.42, t0 + 0.045);
      gain.gain.setValueAtTime(0.0005, t0);
      gain.gain.linearRampToValueAtTime(tap.amp, t0 + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0005, t0 + 0.09);
      osc.connect(gain).connect(this.masterGain);
      osc.start(t0);
      osc.stop(t0 + 0.1);
    }
  }

  private playBirdChirp(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    const base = 2200 + Math.random() * 1400;
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * 1.32, now + 0.06);
    osc.frequency.exponentialRampToValueAtTime(base * 0.92, now + 0.12);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.032, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    osc.connect(gain).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.15);
  }

  private playCricketPulse(): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = 3900 + Math.random() * 450;
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.014, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    osc.connect(gain).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.06);
  }

  dispose(): void {
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.unlocked = false;
  }
}
