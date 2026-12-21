/**
 * Pure serializable data types for isolated cave interiors.
 * ZERO Three.js or DOM imports (safe for workers & Node tests).
 */

export type InteriorStyle = 'natural' | 'lava_tube' | 'flowstone' | 'crystal' | 'wet';

export type InteriorRockVariant =
  | 'natural'
  | 'basalt'
  | 'banded_limestone'
  | 'geode'
  | 'mossy';

export interface InteriorStyleContext {
  elevationM?: number;
  slopeDeg?: number;
  regionalBiome?: 'arid' | 'semi_arid' | 'temperate' | 'boreal' | 'snow';
  aridity?: number;
  latitude?: number;
}

export interface InteriorPropMix {
  stalactiteProb: number;
  stalagmiteProb: number;
  boulderProb: number;
  crystalProb: number;
  columnProb: number;
  rimstoneProb: number;
  mossProb: number;
  dripProb: number;
  violetCrystalShare: number;
}

export interface InteriorVec3 {
  x: number;
  y: number;
  z: number;
}

export interface InteriorAabb {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface InteriorRoom {
  id: number;
  /** Ellipsoid center in interior-local space (y up, origin at spawn). */
  center: InteriorVec3;
  /** Floor Y inside this room where players walk comfortably. */
  floorY: number;
  /** Horizontal and vertical semi-axes (meters). */
  rx: number;
  ry: number;
  rz: number;
  /** Yaw rotation around Y (radians). */
  yaw: number;
  isSpawn: boolean;
  isDeadEnd: boolean;
  isBiggest: boolean;
  degree: number;
  bounds: InteriorAabb;
  /** Optional ankle-deep water plane elevation (m) for flooded 'wet' rooms (~floorY + 0.30). */
  waterY?: number | null;
}

export interface InteriorPassage {
  id: number;
  fromRoomId: number;
  toRoomId: number;
  radius: number;
  /** Ordered centre-line polyline points (x, y, z) from source room floor to target room floor. */
  points: InteriorVec3[];
  isLoopEdge: boolean;
  isEntranceCorridor: boolean;
  maxSlopeDeg: number;
}

export type InteriorExitKind = 'main' | 'secondary';

export interface InteriorExit {
  id: number;
  kind: InteriorExitKind;
  roomId: number;
  position: InteriorVec3;
  /** Unit horizontal direction pointing INTO the interior from the exit. */
  dir: InteriorVec3;
}

export type InteriorPoiKind = 'landmark' | 'ore' | 'crystal' | 'alcove';

export interface InteriorPoi {
  id: number;
  kind: InteriorPoiKind;
  roomId: number;
  position: InteriorVec3;
}

export interface InteriorLayout {
  id: string;
  seed: number;
  style: InteriorStyle;
  rooms: InteriorRoom[];
  passages: InteriorPassage[];
  exits: InteriorExit[];
  pois: InteriorPoi[];
  bounds: InteriorAabb;
  spawn: InteriorVec3;
}
