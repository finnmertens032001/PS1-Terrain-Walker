/**
 * Public exports for Stage 1 Skyrim-style cave interiors.
 */

export * from './layout/constants';
export * from './layout/types';
export * from './layout/styleProfiles';
export { deriveInteriorSeed, generateInteriorLayout } from './layout/generator';
export {
  buildInteriorCarveBundle,
  createInteriorCollisionQuery,
  type InteriorCarveBundle,
} from './layout/density';
export {
  checkInteriorExitTrigger,
  type InteriorExitCheck,
} from './layout/exitTrigger';
export {
  validateInteriorLayoutWalkability,
  type InteriorWalkCheckResult,
} from './layout/walkValidator';
export { InteriorScene, type InteriorSceneStats } from './scene/interiorScene';
export {
  createInteriorRockMaterial,
  type InteriorRockMaterialHandle,
} from './scene/interiorMaterial';
export {
  LOADING_FADE_MS,
  LOADING_MIN_HOLD_MS,
  LoadingOverlay,
} from './scene/loadingOverlay';
