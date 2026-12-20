/**
 * Automatic quality fallback tracker.
 * Shed order (cheapest visual impact first):
 *   1. Life effects (birds/particles/mist/smoke) -> OFF
 *   2. Cloud detail (2 -> 1 -> 0)
 *   3. Shadows (REAL -> BLOB -> OFF)
 *   4. Draw distance radius
 *   5. Internal framebuffer resolution
 */

import type { ShadowMode } from '../config';

export interface QualityState {
  drawRadius: number;
  resScale: number;
  lifeEnabled: boolean;
  cloudDetailLevel: 0 | 1 | 2;
  shadowMode: ShadowMode;
  avgFps: number;
  tier: number;
}

export class QualityGuard {
  private readonly initialRadius: number;
  private readonly initialShadowMode: ShadowMode;
  private readonly initialCloudDetail: 0 | 1 | 2;
  private readonly thresholdFps: number;
  private readonly holdSeconds: number;
  private drawRadius: number;
  private resScale = 1.0;
  private lifeEnabled = true;
  private cloudDetailLevel: 0 | 1 | 2;
  private shadowMode: ShadowMode;
  private tier = 0;
  private belowTimer = 0;
  private accumTime = 0;
  private accumFrames = 0;
  private avgFps = 60;

  constructor(
    initialRadius: number,
    thresholdFps: number,
    holdSeconds: number,
    initialShadowMode: ShadowMode = 'BLOB',
    initialCloudDetail: 0 | 1 | 2 = 2,
  ) {
    this.initialRadius = Math.max(1, Math.round(initialRadius));
    this.initialShadowMode = initialShadowMode;
    this.initialCloudDetail = initialCloudDetail;
    this.drawRadius = this.initialRadius;
    this.shadowMode = initialShadowMode;
    this.cloudDetailLevel = initialCloudDetail;
    this.thresholdFps = thresholdFps;
    this.holdSeconds = holdSeconds;
  }

  /**
   * Feed frame delta in seconds. Returns updated state ONLY when a quality step occurs.
   */
  sample(dtSeconds: number, enabled: boolean): QualityState | null {
    if (dtSeconds <= 0 || dtSeconds > 1.0) return null;
    this.accumTime += dtSeconds;
    this.accumFrames += 1;

    if (this.accumTime >= 0.4) {
      this.avgFps = this.accumFrames / this.accumTime;
      this.accumTime = 0;
      this.accumFrames = 0;
    }

    if (!enabled) {
      this.belowTimer = 0;
      return null;
    }

    if (this.avgFps < this.thresholdFps) {
      this.belowTimer += dtSeconds;
      if (this.belowTimer >= this.holdSeconds) {
        this.belowTimer = 0;
        if (this.lifeEnabled) {
          this.lifeEnabled = false;
          this.tier += 1;
          return this.getState();
        }
        if (this.cloudDetailLevel > 0) {
          this.cloudDetailLevel = (this.cloudDetailLevel - 1) as 0 | 1 | 2;
          this.tier += 1;
          return this.getState();
        }
        if (this.shadowMode === 'REAL') {
          this.shadowMode = 'BLOB';
          this.tier += 1;
          return this.getState();
        }
        if (this.shadowMode === 'BLOB') {
          this.shadowMode = 'OFF';
          this.tier += 1;
          return this.getState();
        }
        if (this.drawRadius > 1) {
          this.drawRadius -= 1;
          this.tier += 1;
          return this.getState();
        }
        if (this.resScale > 0.65) {
          this.resScale = Math.max(0.625, Number((this.resScale - 0.125).toFixed(3)));
          this.tier += 1;
          return this.getState();
        }
      }
    } else {
      this.belowTimer = Math.max(0, this.belowTimer - dtSeconds * 0.5);
    }

    return null;
  }

  reset(initialRadius?: number, shadowMode?: ShadowMode, cloudDetail?: 0 | 1 | 2): void {
    this.drawRadius = Math.max(1, Math.round(initialRadius ?? this.initialRadius));
    this.resScale = 1.0;
    this.lifeEnabled = true;
    this.cloudDetailLevel = cloudDetail ?? this.initialCloudDetail;
    this.shadowMode = shadowMode ?? this.initialShadowMode;
    this.tier = 0;
    this.belowTimer = 0;
    this.accumTime = 0;
    this.accumFrames = 0;
    this.avgFps = 60;
  }

  getState(): QualityState {
    return {
      drawRadius: this.drawRadius,
      resScale: this.resScale,
      lifeEnabled: this.lifeEnabled,
      cloudDetailLevel: this.cloudDetailLevel,
      shadowMode: this.shadowMode,
      avgFps: this.avgFps,
      tier: this.tier,
    };
  }
}
