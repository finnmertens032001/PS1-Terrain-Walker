/**
 * Named constants for Stage 1 Skyrim-style cave interiors.
 * Pure TypeScript — zero Three.js dependencies.
 */

/** Chamber count bounds per interior layout. */
export const INTERIOR_ROOM_COUNT_MIN = 6;
export const INTERIOR_ROOM_COUNT_MAX = 14;

/** Total horizontal chamber diameter bounds (meters). */
export const INTERIOR_ROOM_WIDTH_MIN_M = 8;
export const INTERIOR_ROOM_WIDTH_MAX_M = 25;

/** Chamber vertical height ratio relative to horizontal radius. */
export const INTERIOR_ROOM_HEIGHT_RATIO_MIN = 0.48;
export const INTERIOR_ROOM_HEIGHT_RATIO_MAX = 0.72;

/** Minimum horizontal clearance gap (meters) between neighboring room shells. */
export const INTERIOR_ROOM_MIN_GAP_M = 4.5;

/** Passage tube radius bounds (meters). */
export const INTERIOR_PASSAGE_RADIUS_MIN_M = 2.65;
export const INTERIOR_PASSAGE_RADIUS_MAX_M = 4.0;

/** Flat entrance corridor starting at spawn (0, 0, 0) running along -Z. */
export const INTERIOR_ENTRANCE_CORRIDOR_LEN_M = 15.0;
export const INTERIOR_ENTRANCE_CORRIDOR_RADIUS_M = 3.2;

/** Total XZ extent limit (meters); rooms stay within ±(INTERIOR_MAX_EXTENT_M / 2). */
export const INTERIOR_MAX_EXTENT_M = 200;

/** Allowed vertical room-center range (meters) above/below spawn Y. */
export const INTERIOR_VERTICAL_RANGE_M = 15;

/** Maximum walkable passage slope (degrees). */
export const INTERIOR_MAX_PASSAGE_SLOPE_DEG = 25;

/** Loop edge generation settings (aims for >= 70% layouts having at least one cycle). */
export const INTERIOR_EXTRA_EDGE_PROB = 0.65;
export const INTERIOR_MAX_EXTRA_EDGES = 4;

/** Probability that an interior spawns a secondary exit in a dead-end or far room. */
export const INTERIOR_SECONDARY_EXIT_PROB = 0.45;

/** Organic wall displacement & smooth-min blend matching CaveCarveField defaults. */
export const INTERIOR_NOISE_AMP_M = 0.65;
export const INTERIOR_NOISE_FREQ = 0.11;
export const INTERIOR_SMOOTH_MIN_K = 2.4;

/** Padding (meters) around geometry AABB so rock mass encloses every carved void. */
export const INTERIOR_BOUND_PAD_M = 12;

/** Surface Nets chunking & frame budgets matching world cave specs. */
export const INTERIOR_CHUNK_SIZE_M = 32;
export const INTERIOR_CHUNK_CELLS = 10;
export const INTERIOR_VOXEL_SIZE_M = INTERIOR_CHUNK_SIZE_M / INTERIOR_CHUNK_CELLS;
export const INTERIOR_MESH_BUILD_BUDGET_MS = 2.0;
export const INTERIOR_MESH_RADIUS_M = 180;
export const INTERIOR_MAX_TRIANGLES = 20_000;
export const INTERIOR_MAX_DRAW_CALLS = 6;
