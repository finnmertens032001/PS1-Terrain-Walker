/**
 * Survival Mode gameplay state & vitals simulation:
 * - Health (0..20), Hunger (0..20), Stamina (0..100)
 * - 9-slot hotbar selection (0..8)
 * - Fall damage, sprinting stamina, hunger drain, and respawn
 * (Items, blocks, mining, chopping, and building intentionally omitted for now.)
 */

import type { SurvivalSaveData } from '../game/types';
import type { PlayerState } from '../player/collision';
import type { PlayerControls } from '../player/controls';

export interface SurvivalCallbacks {
  onPlayHurtSound?: () => void;
}

const MAX_HEALTH = 20;
const MAX_HUNGER = 20;
const MAX_STAMINA = 100;

export class SurvivalSystem {
  health = MAX_HEALTH;
  hunger = MAX_HUNGER;
  stamina = MAX_STAMINA;
  selectedSlot = 0;

  isDead = false;
  toastText = '';
  toastTimer = 0;

  private readonly cb: SurvivalCallbacks;
  private lastGrounded = true;
  private peakFallY = -Infinity;
  private regenAccum = 0;
  private starveAccum = 0;
  private hungerDrainDist = 0;
  private lastPosX = NaN;
  private lastPosZ = NaN;

  constructor(cb: SurvivalCallbacks = {}) {
    this.cb = cb;
    this.resetNewGame();
  }

  resetNewGame(): void {
    this.health = MAX_HEALTH;
    this.hunger = MAX_HUNGER;
    this.stamina = MAX_STAMINA;
    this.selectedSlot = 0;
    this.isDead = false;
    this.lastGrounded = true;
    this.peakFallY = -Infinity;
    this.regenAccum = 0;
    this.starveAccum = 0;
    this.hungerDrainDist = 0;
    this.lastPosX = NaN;
    this.lastPosZ = NaN;
    this.showToast('Survival Mode · Press [E] for inventory · 1-9 Hotbar', 4.5);
  }

  exportState(): SurvivalSaveData {
    return {
      health: this.health,
      hunger: this.hunger,
      stamina: this.stamina,
      selectedSlot: this.selectedSlot,
    };
  }

  importState(data: SurvivalSaveData): void {
    this.health = Math.max(1, Math.min(MAX_HEALTH, data.health ?? MAX_HEALTH));
    this.hunger = Math.max(0, Math.min(MAX_HUNGER, data.hunger ?? MAX_HUNGER));
    this.stamina = Math.max(0, Math.min(MAX_STAMINA, data.stamina ?? MAX_STAMINA));
    this.selectedSlot = Math.max(0, Math.min(8, data.selectedSlot ?? 0));
    this.isDead = false;
    this.lastGrounded = true;
    this.peakFallY = -Infinity;
    this.regenAccum = 0;
    this.starveAccum = 0;
    this.hungerDrainDist = 0;
    this.lastPosX = NaN;
    this.lastPosZ = NaN;
  }

  respawn(spawnX: number, spawnY: number, spawnZ: number, player: PlayerState): void {
    this.health = MAX_HEALTH;
    this.hunger = MAX_HUNGER;
    this.stamina = MAX_STAMINA;
    this.isDead = false;
    this.lastGrounded = true;
    this.peakFallY = -Infinity;
    this.regenAccum = 0;
    this.starveAccum = 0;
    this.hungerDrainDist = 0;
    player.x = spawnX;
    player.y = spawnY;
    player.z = spawnZ;
    player.vy = 0;
    player.grounded = true;
    this.showToast('Respawned at world spawn', 3);
  }

  selectHotbarSlot(index: number): void {
    if (index >= 0 && index < 9) {
      this.selectedSlot = index;
    }
  }

  cycleHotbarSlot(delta: number): void {
    this.selectedSlot = (((this.selectedSlot + delta) % 9) + 9) % 9;
  }

  showToast(msg: string, durationSec = 2.6): void {
    this.toastText = msg;
    this.toastTimer = durationSec;
  }

  update(dt: number, player: PlayerState, controls: PlayerControls): void {
    if (this.toastTimer > 0) {
      this.toastTimer = Math.max(0, this.toastTimer - dt);
      if (this.toastTimer === 0) this.toastText = '';
    }
    if (this.isDead) return;

    // 1. Fall damage tracking
    if (!player.grounded) {
      if (this.lastGrounded || player.y > this.peakFallY) {
        this.peakFallY = player.y;
      }
    } else if (!this.lastGrounded && this.peakFallY > -Infinity) {
      const fallDist = this.peakFallY - player.y;
      if (fallDist > 4.2) {
        const dmg = Math.floor((fallDist - 3.6) * 1.6);
        if (dmg > 0) {
          this.applyDamage(dmg, 'Fell from high ground');
        }
      }
      this.peakFallY = -Infinity;
    }
    this.lastGrounded = player.grounded;

    // 2. Movement hunger & stamina
    if (!Number.isNaN(this.lastPosX)) {
      const moved = Math.hypot(player.x - this.lastPosX, player.z - this.lastPosZ);
      const sprinting = controls.input.run && moved > 0.02;
      if (sprinting) {
        this.stamina = Math.max(0, this.stamina - dt * 16);
        if (this.stamina <= 0) {
          controls.input.run = false;
        }
      } else {
        this.stamina = Math.min(MAX_STAMINA, this.stamina + dt * 12);
      }
      this.hungerDrainDist += moved * (sprinting ? 1.8 : 0.7);
      if (this.hungerDrainDist >= 85) {
        this.hungerDrainDist -= 85;
        if (this.hunger > 0) {
          this.hunger = Math.max(0, this.hunger - 1);
        }
      }
    }
    this.lastPosX = player.x;
    this.lastPosZ = player.z;

    // 3. Health regen / starvation
    if (this.hunger >= 15 && this.health < MAX_HEALTH) {
      this.regenAccum += dt;
      if (this.regenAccum >= 3.5) {
        this.regenAccum = 0;
        this.health = Math.min(MAX_HEALTH, this.health + 1);
      }
    } else {
      this.regenAccum = 0;
    }

    if (this.hunger <= 0) {
      this.starveAccum += dt;
      if (this.starveAccum >= 4.0) {
        this.starveAccum = 0;
        this.applyDamage(1, 'Starving');
      }
    } else {
      this.starveAccum = 0;
    }
  }

  private applyDamage(amount: number, reason: string): void {
    this.health = Math.max(0, this.health - amount);
    this.cb.onPlayHurtSound?.();
    if (this.health <= 0) {
      this.isDead = true;
      this.showToast(reason, 4);
    } else {
      this.showToast(`${reason} (-${amount} HP)`, 2);
    }
  }
}
