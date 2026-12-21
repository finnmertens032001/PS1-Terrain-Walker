/**
 * Named constants controlling deterministic cave generation and carve fields.
 * Pure TypeScript — zero Three.js dependencies.
 */

/** Jittered grid spacing (meters) between cave system candidate sites. */
export const CAVE_SPACING_M = 1100;

/** Random jitter fraction inside each grid cell (0..1). */
export const CAVE_GRID_JITTER = 0.72;

/** Minimum distance (meters) from the bounded world border for entrances and tubes. */
export const CAVE_BORDER_MARGIN_M = 250;

/** Allowed hillside terrain slope range (degrees) for cave entrances. */
export const CAVE_ENTRANCE_SLOPE_MIN_DEG = 15;
export const CAVE_ENTRANCE_SLOPE_MAX_DEG = 28;

/** Nearby ring search parameters when a cell's initial candidate site is invalid. */
export const CAVE_SITE_SEARCH_RINGS = 5;
export const CAVE_SITE_SEARCH_SAMPLES = 16;
export const CAVE_SITE_SEARCH_STEP_M = 110;

/** Minimum horizontal clearance (meters) from roads, buildings, and water. */
export const CAVE_ROAD_CLEARANCE_M = 20;
export const CAVE_BUILDING_CLEARANCE_M = 20;
export const CAVE_WATER_CLEARANCE_M = 20;

/** Worm tunnel radius bounds (meters). */
export const CAVE_MIN_RADIUS_M = 2.0;
export const CAVE_MAX_RADIUS_M = 5.0;

/** Maximum depth (meters) below local surface height that tunnels descend. */
export const CAVE_MAX_DEPTH_M = 60;

/** Minimum cover (meters) kept above interior tunnel segments (outside entrance throats). */
export const CAVE_MIN_INTERIOR_COVER_M = 5.5;

/** Worm random-walk step length and segment counts. */
export const CAVE_WORM_STEP_M = 8;
export const CAVE_WORM_MIN_STEPS = 14;
export const CAVE_WORM_MAX_STEPS = 30;
export const CAVE_BRANCH_MIN_STEPS = 8;
export const CAVE_BRANCH_MAX_STEPS = 18;

/** Limited per-step turn rates (radians) for smooth tunnels. */
export const CAVE_WORM_MAX_YAW_TURN_RAD = 0.34;
export const CAVE_WORM_MAX_PITCH_TURN_RAD = 0.22;
export const CAVE_WORM_MAX_PITCH_RAD = 0.62;

/** Branching, secondary entrance, and vertical shaft probabilities. */
export const CAVE_BRANCH_PROB = 0.14;
export const CAVE_MAX_BRANCHES = 3;
export const CAVE_MAX_BRANCH_DEPTH = 2;
export const CAVE_SECOND_ENTRANCE_PROB = 0.55;
export const CAVE_SHAFT_PROB = 0.2;
export const CAVE_SHAFT_RADIUS_MIN_M = 2.4;
export const CAVE_SHAFT_RADIUS_MAX_M = 4.2;
export const CAVE_SHAFT_DEPTH_MIN_M = 14;
export const CAVE_SHAFT_DEPTH_MAX_M = 34;

/** Ellipsoid cavern chamber total diameter bounds (meters) at junctions and ends. */
export const CAVE_CHAMBER_DIAMETER_MIN_M = 10;
export const CAVE_CHAMBER_DIAMETER_MAX_M = 25;
export const CAVE_CHAMBER_HEIGHT_RATIO_MIN = 0.42;
export const CAVE_CHAMBER_HEIGHT_RATIO_MAX = 0.68;

/** Organic 3D noise wall displacement (meters) and frequency (cycles/m). */
export const CAVE_NOISE_AMP_M = 1.25;
export const CAVE_NOISE_FREQ = 0.11;

/** Smooth-min polynomial blend radius (meters) between segments/chambers. */
export const CAVE_SMOOTH_MIN_K = 2.6;

/** Spatial hash cell size (meters) for fast caveCarve(x,y,z) queries. */
export const CAVE_SPATIAL_CELL_M = 64;

/** Extra AABB padding (meters) beyond radius + noise + smooth-min. */
export const CAVE_BOUND_PAD_M = 4;

/** Distance threshold (meters) used for entrance reachability reporting. */
export const CAVE_FINDABLE_RADIUS_M = 800;

// --- Phase 2: Seamless 3D meshing & terrain integration ---

/** World size (meters) of each cubic 3D cave chunk. */
export const CAVE_CHUNK_SIZE_M = 32;

/** Number of voxel cells per chunk edge (10 cells -> 3.2 m cell size). */
export const CAVE_CHUNK_CELLS = 10;

/** Voxel cell spacing (meters) inside each cave chunk. */
export const CAVE_VOXEL_SIZE_M = CAVE_CHUNK_SIZE_M / CAVE_CHUNK_CELLS;

/** Radius (meters) around player within which 3D cave chunks are built and drawn. */
export const CAVE_MESH_RADIUS_M = 300;

/** Radius (meters) beyond which heightfield cells stay intact (no hole cut). */
export const CAVE_HOLE_CUT_RADIUS_M = 350;

/** Extra radius (meters) added to entrance.radius when cutting circular shaft hole discs. */
export const CAVE_HOLE_RADIUS_PAD_M = 4.0;

/** Overlap margin ring (meters) used for cell-to-entrance association (covers portal + 16 m quads). */
export const CAVE_OVERLAP_MARGIN_M = 44;

/** Extra overlap margin (meters) added beyond the exact removed-triangle XZ bounds. */
export const CAVE_COLLAR_EXTRA_M = 10;

/** Smooth fade ring width (meters) outside inner opening throat where carve tapers to 0. */
export const CAVE_ENTRANCE_RING_FADE_M = 3.5;

/** Hillside cave mouth arch dimensions (total width and height in meters). */
export const CAVE_MOUTH_WIDTH_MIN_M = 5.0;
export const CAVE_MOUTH_WIDTH_MAX_M = 8.0;
export const CAVE_MOUTH_HEIGHT_MIN_M = 3.5;
export const CAVE_MOUTH_HEIGHT_MAX_M = 5.0;

/** Nearly-horizontal inward run length (meters) for the entrance throat segment. */
export const CAVE_THROAT_RUN_MIN_M = 15.0;
export const CAVE_THROAT_RUN_MAX_M = 20.0;

/** Outward downhill extension (meters) so the arch punches cleanly out of the slope face. */
export const CAVE_THROAT_OUTWARD_EXT_M = 5.0;

/** Maximum vertical pitch (radians) allowed for the entrance throat (~3.4 deg, walkable). */
export const CAVE_THROAT_MAX_PITCH_RAD = 0.06;

/** Lateral and end fade padding (meters) around the hillside arch throat near the surface. */
export const CAVE_THROAT_FADE_PAD_M = 3.2;

/** Distance (meters) over which cave rock blends smoothly to terrain colors near the mouth. */
export const CAVE_MOUTH_ROCK_BLEND_M = 4.0;

// --- Portal redesign: flat apron + recessed rock cut + flat-floor arch ---

/** Flat apron length (meters) directly in front of the rock face cut. */
export const CAVE_PORTAL_APRON_LEN_M = 8.0;

/** Extra total width (meters) added to mouthWidth for the apron shelf (mouthWidth + 6 m). */
export const CAVE_PORTAL_APRON_EXTRA_WIDTH_M = 6.0;

/** Maximum ramp slope (degrees) blending apron edges into the natural hillside. */
export const CAVE_PORTAL_RAMP_MAX_SLOPE_DEG = 30.0;

/** Nominal lateral ramp blend width (meters) around apron edges. */
export const CAVE_PORTAL_RAMP_LEN_M = 3.0;

/** Desired rock-face height range (meters) behind the apron (cut stops once lintel covers arch). */
export const CAVE_PORTAL_CUT_MIN_HEIGHT_M = 3.0;
export const CAVE_PORTAL_CUT_MAX_HEIGHT_M = 6.0;

/** Outer blend distance (meters) past the portal plan footprint where density returns strictly to heightfield. */
export const CAVE_PORTAL_OUTER_BLEND_M = 7.0;

/** Distance (meters) outside the apron front edge where K teleport places the player. */
export const CAVE_PORTAL_TELEPORT_OUT_M = 15.0;

/** Maximum CPU time (ms per frame) spent building queued 3D cave chunks. */
export const CAVE_MESH_BUILD_BUDGET_MS = 2.0;

/** Maximum cached 3D cave chunk geometries in the LRU cache. */
export const CAVE_MESH_LRU_MAX = 256;

/** Hard rendering budgets for cave geometry. */
export const CAVE_MESH_MAX_TRIANGLES = 40_000;
export const CAVE_MESH_MAX_DRAW_CALLS = 6;

/** Extra horizontal clearance (meters) around opening footprints for vegetation exclusion. */
export const CAVE_VEG_EXCLUSION_MARGIN_M = 6;

/** Extra vertical thickness (meters) around a hillside opening hole when collecting chunks. */
export const CAVE_SURFACE_CHUNK_BAND_M = 18;

