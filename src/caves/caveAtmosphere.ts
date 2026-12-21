/**
 * Phase 4 cave lighting & atmosphere controller:
 * - Smoothly blends daylight/forest atmosphere into dark slate cave fog underground
 * - Manages a warm flickering player headlamp/lantern (PointLight) toggleable with [L]
 * - Keeps cave mouths readable with natural sky bounce before falling off to lantern range
 */

import * as THREE from 'three';
import { clamp } from '../core/math';

export interface CaveAtmosphereSample {
  /** Smooth 0 (sunlit surface) -> 1 (deep underground cave). */
  darkness: number;
  /** Whether the player lantern/headlamp is currently enabled. */
  lanternOn: boolean;
}

const CAVE_FOG_COLOR = new THREE.Color(0x06080c);
const CAVE_AMBIENT_SKY = new THREE.Color(0x161d28);
const CAVE_AMBIENT_GROUND = new THREE.Color(0x0d0b0a);
const LANTERN_COLOR = 0xffcf8f;

const CAVE_DARK_START_M = 2.0;
const CAVE_DARK_FULL_M = 14.0;
const CAVE_FOG_NEAR_M = 2.5;
const CAVE_FOG_FAR_M = 46.0;
const CAVE_LANTERN_DISTANCE_M = 44.0;
const CAVE_LANTERN_BASE_INTENSITY = 3.2;

export class CaveAtmosphere {
  private readonly lantern: THREE.PointLight;
  private darkness = 0;
  private lanternOn = true;
  private readonly _fwd = new THREE.Vector3();
  private readonly _right = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    // Low decay keeps warm PS1 falloff readable along rough low-poly tunnel walls
    this.lantern = new THREE.PointLight(LANTERN_COLOR, 0, CAVE_LANTERN_DISTANCE_M, 1.35);
    this.lantern.name = 'cave-player-lantern';
    this.lantern.position.set(0, -9999, 0);
    scene.add(this.lantern);
  }

  isLanternOn(): boolean {
    return this.lanternOn;
  }

  toggleLantern(): boolean {
    this.lanternOn = !this.lanternOn;
    return this.lanternOn;
  }

  getDarkness(): number {
    return this.darkness;
  }

  reset(): void {
    this.darkness = 0;
    this.lantern.intensity = 0;
  }

  /**
   * Advances smooth cave darkness fade and repositions/flickers the player lantern.
   */
  update(
    dt: number,
    elapsed: number,
    inCave: boolean,
    caveDepthM: number,
    camera: THREE.PerspectiveCamera,
    fog: THREE.Fog,
    background: THREE.Color,
    hemi: THREE.HemisphereLight,
    sun: THREE.DirectionalLight,
    nightFactor: number,
    preserveSceneLighting = false,
  ): CaveAtmosphereSample {
    let target = 0;
    if (inCave) {
      const depthT = clamp(
        (caveDepthM - CAVE_DARK_START_M) / (CAVE_DARK_FULL_M - CAVE_DARK_START_M),
        0,
        1,
      );
      // Standing under a lintel/overhang already shades the player somewhat
      target = Math.max(0.32, depthT);
    }

    const rate = target > this.darkness ? 3.2 : 4.0;
    this.darkness += (target - this.darkness) * Math.min(1, dt * rate);
    if (this.darkness < 0.002) this.darkness = 0;

    const d = this.darkness;
    if (d > 0.001 && !preserveSceneLighting) {
      const smooth = d * d * (3 - 2 * d);
      fog.color.lerp(CAVE_FOG_COLOR, smooth * 0.96);
      fog.near = fog.near + (CAVE_FOG_NEAR_M - fog.near) * smooth;
      fog.far = fog.far + (CAVE_FOG_FAR_M - fog.far) * smooth;
      background.copy(fog.color);

      hemi.color.lerp(CAVE_AMBIENT_SKY, smooth * 0.92);
      hemi.groundColor.lerp(CAVE_AMBIENT_GROUND, smooth * 0.92);
      hemi.intensity *= 1 - smooth * 0.78;
      sun.intensity *= 1 - smooth * 0.96;
    }

    // Subtle organic lantern flicker (stronger underground, faint helpful glow at night mouths)
    const activeStrength = this.lanternOn ? Math.max(d, inCave ? 0.35 : nightFactor * 0.12) : 0;
    if (activeStrength > 0.01) {
      camera.getWorldDirection(this._fwd);
      this._right.set(-this._fwd.z, 0, this._fwd.x).normalize();
      this.lantern.position
        .copy(camera.position)
        .addScaledVector(this._fwd, 0.75)
        .addScaledVector(this._right, 0.28);
      this.lantern.position.y -= 0.14;

      const flicker =
        1.0 +
        Math.sin(elapsed * 7.3) * 0.04 +
        Math.sin(elapsed * 19.1) * 0.025 +
        Math.sin(elapsed * 3.1) * 0.03;
      this.lantern.intensity = CAVE_LANTERN_BASE_INTENSITY * activeStrength * flicker;
      this.lantern.distance = CAVE_LANTERN_DISTANCE_M;
    } else {
      this.lantern.intensity = 0;
    }

    return { darkness: d, lanternOn: this.lanternOn };
  }

  dispose(): void {
    this.lantern.parent?.remove(this.lantern);
  }
}
