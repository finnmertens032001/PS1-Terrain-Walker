/**
 * Pure serializable types for procedural cave systems.
 * ZERO Three.js or DOM imports (safe for IndexedDB structured clone & Node tests).
 */

export type CaveBiomeId = 'default';

export interface CaveVec3 {
  x: number;
  y: number;
  z: number;
}

export interface CaveAabb {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface CaveTubePoint {
  x: number;
  y: number;
  z: number;
  /** Local tunnel radius (meters). */
  r: number;
}

export type CaveTubeKind = 'tunnel' | 'branch' | 'shaft' | 'exit';

export interface CaveTube {
  id: number;
  kind: CaveTubeKind;
  points: CaveTubePoint[];
  bounds: CaveAabb;
}

export interface CaveChamber {
  id: number;
  center: CaveVec3;
  /** Semi-axes (meters). */
  rx: number;
  ry: number;
  rz: number;
  yaw: number;
  bounds: CaveAabb;
}

export type CaveEntranceKind = 'hillside' | 'shaft';

export interface CaveEntrance {
  id: number;
  systemId: number;
  position: CaveVec3;
  /** Unit inward direction pointing horizontally into the hill (opposite downslope), or (0,-1,0) for shafts. */
  dir: CaveVec3;
  radius: number;
  /** Total arch mouth width (meters) for hillside entrances (5-8 m). */
  mouthWidthM?: number;
  /** Total arch mouth height (meters) for hillside entrances (3-5 m). */
  mouthHeightM?: number;
  /** Downhill outer endpoint of the nearly-horizontal entrance throat segment. */
  throatStart?: CaveVec3;
  /** Uphill inner endpoint of the nearly-horizontal entrance throat segment. */
  throatEnd?: CaveVec3;
  /** Optional paired hillside entrance ID reachable through the cave interior's secondary exit. */
  linkedEntranceId?: number;
  slopeDeg: number;
  kind: CaveEntranceKind;
}

export interface CaveSystem {
  id: number;
  bounds: CaveAabb;
  tubes: CaveTube[];
  chambers: CaveChamber[];
  entrances: CaveEntrance[];
  biome: CaveBiomeId;
}

export interface CaveWorldData {
  seed: number;
  spacingM: number;
  borderMarginM: number;
  systems: CaveSystem[];
  totalEntrances: number;
}

export function createEmptyAabb(): CaveAabb {
  return {
    minX: Infinity,
    maxX: -Infinity,
    minY: Infinity,
    maxY: -Infinity,
    minZ: Infinity,
    maxZ: -Infinity,
  };
}

export function expandAabb(aabb: CaveAabb, x: number, y: number, z: number, pad = 0): void {
  if (x - pad < aabb.minX) aabb.minX = x - pad;
  if (x + pad > aabb.maxX) aabb.maxX = x + pad;
  if (y - pad < aabb.minY) aabb.minY = y - pad;
  if (y + pad > aabb.maxY) aabb.maxY = y + pad;
  if (z - pad < aabb.minZ) aabb.minZ = z - pad;
  if (z + pad > aabb.maxZ) aabb.maxZ = z + pad;
}

export function mergeAabb(dst: CaveAabb, src: CaveAabb): void {
  if (src.minX < dst.minX) dst.minX = src.minX;
  if (src.maxX > dst.maxX) dst.maxX = src.maxX;
  if (src.minY < dst.minY) dst.minY = src.minY;
  if (src.maxY > dst.maxY) dst.maxY = src.maxY;
  if (src.minZ < dst.minZ) dst.minZ = src.minZ;
  if (src.maxZ > dst.maxZ) dst.maxZ = src.maxZ;
}

export function pointInAabb(x: number, y: number, z: number, b: CaveAabb): boolean {
  return (
    x >= b.minX && x <= b.maxX &&
    y >= b.minY && y <= b.maxY &&
    z >= b.minZ && z <= b.maxZ
  );
}
