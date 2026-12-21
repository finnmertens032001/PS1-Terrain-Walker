/**
 * Pure doorway trigger volumes & debounce controller for world cave throats
 * and interior exits. ZERO Three.js or DOM imports.
 */

import type { PortalSpec } from './portal';
import type { CaveEntrance, CaveWorldData } from './types';

export interface DoorTriggerVolume {
  entranceId: number;
  systemId: number;
  linkedEntranceId?: number;
  /** World-space center of the dark doorway slab at the inner end of the throat. */
  centerX: number;
  centerY: number;
  centerZ: number;
  /** Unit horizontal axis pointing INTO the hill (same as portal.dir). */
  dirX: number;
  dirZ: number;
  /** Half-width (meters) across the throat. */
  halfWidth: number;
  /** Height (meters) above local floorY (trigger spans [floorY - 0.5, floorY + heightM]). */
  heightM: number;
  /** Trigger depth (meters) along the throat axis centered around `triggerS`. */
  depthM: number;
  /** Local portal floorY at the doorway. */
  floorY: number;
  /** Distance from portal origin to trigger center. */
  triggerS: number;
  /** Hint proximity distance in front of the doorway. */
  hintDistM: number;
  mouthWidthM: number;
  mouthHeightM: number;
}

export interface DoorTriggerCheck {
  /** Non-null when the player is inside the doorway trigger box. */
  triggered: DoorTriggerVolume | null;
  /** Non-null when the player is approaching a doorway and should see a short hint. */
  hint: DoorTriggerVolume | null;
}

export const DOOR_TRIGGER_HEIGHT_M = 3.2;
export const DOOR_TRIGGER_DEPTH_M = 3.4;
export const DOOR_HINT_DIST_M = 7.5;
export const DOOR_DEBOUNCE_SEC = 1.4;

/** Builds a doorway trigger volume positioned at the dark end of a hillside portal throat. */
export function buildDoorTrigger(
  entrance: CaveEntrance,
  portal: PortalSpec,
): DoorTriggerVolume {
  const triggerS = portal.throatEndS - 1.2;
  const runLen = Math.max(0, triggerS - portal.mouthFaceS);
  const floorY = portal.floorY + runLen * portal.floorSlope;
  return {
    entranceId: entrance.id,
    systemId: entrance.systemId,
    linkedEntranceId: entrance.linkedEntranceId,
    centerX: portal.originX + portal.dirX * triggerS,
    centerY: floorY + DOOR_TRIGGER_HEIGHT_M * 0.5,
    centerZ: portal.originZ + portal.dirZ * triggerS,
    dirX: portal.dirX,
    dirZ: portal.dirZ,
    halfWidth: portal.halfWidth + 0.5,
    heightM: DOOR_TRIGGER_HEIGHT_M,
    depthM: DOOR_TRIGGER_DEPTH_M,
    floorY,
    triggerS,
    hintDistM: DOOR_HINT_DIST_M,
    mouthWidthM: portal.mouthWidthM,
    mouthHeightM: portal.mouthHeightM,
  };
}

/** Tests whether a player body (x, footY, z) is inside a single doorway trigger box. */
export function isPointInDoorTrigger(
  trigger: DoorTriggerVolume,
  x: number,
  footY: number,
  z: number,
): boolean {
  const rx = x - trigger.centerX;
  const rz = z - trigger.centerZ;
  const along = rx * trigger.dirX + rz * trigger.dirZ;
  const lateral = Math.abs(rx * -trigger.dirZ + rz * trigger.dirX);
  return (
    Math.abs(along) <= trigger.depthM * 0.5 &&
    lateral <= trigger.halfWidth &&
    footY >= trigger.floorY - 0.8 &&
    footY <= trigger.floorY + trigger.heightM
  );
}

/** Tests whether a player is approaching the doorway (inside the throat within hintDistM). */
export function isPointNearDoorHint(
  trigger: DoorTriggerVolume,
  x: number,
  footY: number,
  z: number,
): boolean {
  const rx = x - trigger.centerX;
  const rz = z - trigger.centerZ;
  const along = rx * trigger.dirX + rz * trigger.dirZ;
  const lateral = Math.abs(rx * -trigger.dirZ + rz * trigger.dirX);
  return (
    along >= -trigger.hintDistM &&
    along <= trigger.depthM * 0.5 + 1.0 &&
    lateral <= trigger.halfWidth + 1.0 &&
    Math.abs(footY - trigger.floorY) <= 4.0
  );
}

/** Checks a player against all active doorway triggers. */
export function checkDoorTriggers(
  triggers: ReadonlyArray<DoorTriggerVolume>,
  x: number,
  footY: number,
  z: number,
): DoorTriggerCheck {
  let triggered: DoorTriggerVolume | null = null;
  let hint: DoorTriggerVolume | null = null;
  for (let i = 0; i < triggers.length; i++) {
    const t = triggers[i];
    if (isPointInDoorTrigger(t, x, footY, z)) {
      triggered = t;
      hint = t;
      break;
    }
    if (!hint && isPointNearDoorHint(t, x, footY, z)) {
      hint = t;
    }
  }
  return { triggered, hint };
}

/** Simple debounced door trigger latch preventing double-triggers or immediate re-entry. */
export class DoorTriggerLatch {
  private cooldownSec = 0;
  private latchedId: number | null = null;

  lock(entranceId: number | null = null, cooldownSec = DOOR_DEBOUNCE_SEC): void {
    this.latchedId = entranceId;
    this.cooldownSec = Math.max(this.cooldownSec, cooldownSec);
  }

  reset(): void {
    this.cooldownSec = 0;
    this.latchedId = null;
  }

  update(dt: number, activeTrigger: DoorTriggerVolume | null): DoorTriggerVolume | null {
    if (this.cooldownSec > 0) this.cooldownSec = Math.max(0, this.cooldownSec - dt);
    if (!activeTrigger) {
      this.latchedId = null;
      return null;
    }
    if (this.cooldownSec > 0 || this.latchedId === activeTrigger.entranceId) {
      return null;
    }
    this.latchedId = activeTrigger.entranceId;
    this.cooldownSec = DOOR_DEBOUNCE_SEC;
    return activeTrigger;
  }
}

/** Finds a CaveEntrance by id inside CaveWorldData. */
export function findCaveEntranceById(
  caves: CaveWorldData | null,
  entranceId: number,
): CaveEntrance | null {
  if (!caves) return null;
  for (let i = 0; i < caves.systems.length; i++) {
    const list = caves.systems[i].entrances;
    for (let j = 0; j < list.length; j++) {
      if (list[j].id === entranceId) return list[j];
    }
  }
  return null;
}

/** Computes a safe exterior spawn position just outside a hillside portal apron, facing downhill. */
export function computeExteriorExitSpawn(
  portal: PortalSpec,
  groundYAt: (wx: number, wz: number) => number | null,
  outDistM = 4.5,
): { x: number; footY: number; z: number; yaw: number } {
  // Stand slightly inside the flat apron edge facing downhill away from the dark doorway
  const x = portal.originX + portal.dirX * Math.max(1.5, Math.min(portal.mouthFaceS - 2.0, outDistM));
  const z = portal.originZ + portal.dirZ * Math.max(1.5, Math.min(portal.mouthFaceS - 2.0, outDistM));
  const footY = portal.floorY;
  // Facing downhill (-portal.dir)
  const yaw = Math.atan2(portal.dirX, portal.dirZ);
  const g = groundYAt(x, z);
  return { x, footY: g !== null && Math.abs(g - footY) < 4 ? Math.max(footY, g) : footY, z, yaw };
}
