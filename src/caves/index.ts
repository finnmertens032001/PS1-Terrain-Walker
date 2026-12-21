/**
 * Public exports for Phase 1 cave data model, generator, and carve field.
 */

export * from './constants';
export * from './types';
export { deriveCaveSeed, createCaveRng, valueNoise3D, caveWallNoise3D } from './noise3d';
export { CaveSiteIndex } from './siteFinder';
export { generateCaveWorld, type GenerateCavesOptions } from './generator';
export {
  CaveCarveField,
  createCaveCarveQuery,
  findNearestCaveEntrance,
  getAllCaveEntrances,
} from './carveField';
export {
  cellHasCaveOpening,
  entranceRingFade,
  getEntrancesNearBounds,
  isPointInCaveOpening,
  isPointInOpeningHole,
  sampleEffectiveCarve,
  sampleSolidDensity,
  sampleSolidNormal,
} from './density';
export {
  buildSurfaceNetChunk,
  type BuildSurfaceNetOptions,
  type SurfaceNetMeshData,
} from './surfaceNets';
export {
  collectRemovedTrianglesForFootprintXZ,
  collectRemovedTrianglesXZ,
  computeEntranceRemovedHoleBounds,
  computeRemovedBoundsForFootprint,
  getEntranceMouthFootprint,
  getFootprintAabbXZ,
  getFootprintObbCornersXZ,
  resolveEntranceThroat,
  triangleIntersectsAnyFootprint,
  triangleIntersectsAnyHole,
  triangleIntersectsCircleXZ,
  triangleIntersectsFootprintXZ,
  triangleIntersectsObbXZ,
  type EntranceThroatSpec,
  type HoleBoundsXZ,
  type MouthFootprintDiscXZ,
  type MouthFootprintObbXZ,
  type MouthFootprintXZ,
} from './holeGeometry';
export {
  buildEntrancePortal,
  getPortalFootprintXZ,
  groundBelow,
  isPointInPortalFootprint,
  portalArchSignedDist,
  samplePortalSolid,
  validatePortalWalkability,
  type PortalObbXZ,
  type PortalSpec,
  type WalkabilityReport,
} from './portal';
export {
  CAVE_GRAVITY,
  CAVE_HEAD_ABOVE_EYE_M,
  CAVE_JUMP_SPEED,
  CAVE_MAX_STEP_DOWN_M,
  CAVE_MAX_STEP_UP_M,
  CAVE_PLAYER_RADIUS_M,
  createCaveCollisionQuery,
  shouldUseCavePhysics,
  stepPlayerInCaves,
  type CaveCollisionQuery,
  type CaveInputState,
  type CavePhysicsConfig,
  type CavePlayerBody,
} from './cavePhysics';
export {
  generatePropsForSystem,
  type CavePropInstance,
  type CavePropKind,
  type CaveSystemProps,
} from './caveProps';
export {
  DOOR_DEBOUNCE_SEC,
  DOOR_HINT_DIST_M,
  DOOR_TRIGGER_DEPTH_M,
  DOOR_TRIGGER_HEIGHT_M,
  DoorTriggerLatch,
  buildDoorTrigger,
  checkDoorTriggers,
  computeExteriorExitSpawn,
  findCaveEntranceById,
  isPointInDoorTrigger,
  isPointNearDoorHint,
  type DoorTriggerCheck,
  type DoorTriggerVolume,
} from './doorTrigger';
