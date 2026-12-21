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
