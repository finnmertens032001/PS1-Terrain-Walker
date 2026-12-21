/**
 * Tiny bootstrapper wiring Real Terrain Walker PSX (Phases 1-8 + A-E).
 */

import * as THREE from 'three';
import './index.css';
import { AmbienceAudio, type FootstepSurface } from './audio/ambience';
import { CONFIG, DEFAULT_CONFIG, type ShadowMode } from './config';
import { createWorldOrigin, latLonToWorld, parseCoordinates, worldToLatLon } from './core/geo';
import { clamp } from './core/math';
import { isPerfQueryEnabled, PerfTracker } from './core/perfLog';
import { QualityGuard } from './core/quality';
import { PostProcessPass } from './style/postProcess';
import { createPsxSharedUniforms } from './style/psxShaderChunks';
import { LowResTarget } from './style/renderTarget';
import { createTexturePack } from './textures/pack';
import { ChunkManager } from './terrain/chunkManager';
import { HeightSampler } from './terrain/heightSampler';
import { LightPool } from './world/lightPool';
import { createTestScene } from './world/testScene';
import { WorldManager } from './world/worldManager';
import { PlayerControls } from './player/controls';
import { stepPlayer, type ForestCollisionEnv, type PlayerState } from './player/collision';
import { HudOverlay } from './ui/hud';
import { TileDebugOverlay } from './ui/debugTiles';
import { TuningPanel, type TuningState } from './ui/tuningPanel';
import { loadOrBakeWorld } from './worldCache/worldCache';
import { CellWorldManager } from './worldCells/cellWorldManager';
import { DEFAULT_CELL_LOD_CONFIG } from './worldCells/types';
import { CAVE_PORTAL_TELEPORT_OUT_M } from './caves/constants';
import { CaveAtmosphere } from './caves/caveAtmosphere';
import { stepPlayerInCaves } from './caves/cavePhysics';
import {
  DoorTriggerLatch,
  checkDoorTriggers,
  computeExteriorExitSpawn,
} from './caves/doorTrigger';
import {
  INTERIOR_STYLE_LIST,
  INTERIOR_STYLE_PROFILES,
  InteriorScene,
  LoadingOverlay,
  deriveInteriorSeed,
  pickInteriorStyle,
  type InteriorSceneStats,
  type InteriorStyle,
} from './interiors';
import { PreviewScreen } from './previewScreen/previewScreen';
import type { PickedSpawn } from './previewScreen/dioramaBuilder';
import type { WorldData } from './worldBake/types';
import {
  RESOLUTION_MAP,
  loadOptions,
  saveGameSlot,
  saveOptions,
} from './game/saveManager';
import type {
  GameMode,
  OptionsData,
  SaveSlotData,
  WorldGenOptions,
} from './game/types';
import { SurvivalSystem } from './survival/survivalSystem';
import { SurvivalUi } from './survival/survivalUi';
import { MenuSystem } from './ui/menuSystem';

const isSoftwareGl = (() => {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
})();

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.shadowMap.enabled = false;
const canvasRoot = document.getElementById('canvas-root')!;
canvasRoot.appendChild(renderer.domElement);
const hudRoot = document.getElementById('hud-root')!;

const scene = new THREE.Scene();
const fog = new THREE.Fog(CONFIG.FOG_COLOR, CONFIG.FOG_START_M, CONFIG.FOG_END_M);
scene.background = new THREE.Color(CONFIG.FOG_COLOR);
scene.fog = fog;

const camera = new THREE.PerspectiveCamera(68, CONFIG.INTERNAL_W / CONFIG.INTERNAL_H, 0.3, 16000);
camera.rotation.order = 'YXZ';

const hemi = new THREE.HemisphereLight(0x9ab8e0, 0x6a6a4a, 0.84);
const sun = new THREE.DirectionalLight(0xffe2b0, 1.62);
scene.add(hemi, sun, sun.target);

const lowRes = new LowResTarget(CONFIG.INTERNAL_W, CONFIG.INTERNAL_H);
const post = new PostProcessPass(lowRes, CONFIG);
const sharedUniforms = createPsxSharedUniforms(
  CONFIG.INTERNAL_W, CONFIG.INTERNAL_H, CONFIG.FOG_COLOR, CONFIG.FOG_START_M, CONFIG.FOG_END_M,
  CONFIG.ENABLE_VERTEX_SNAP, CONFIG.ENABLE_AFFINE_WARP,
);

const tex = createTexturePack();

const sampler = new HeightSampler();
const chunkManager = new ChunkManager(
  scene,
  sampler,
  tex.ground.grimeOverlay,
  tex.cliff,
  tex.ground.forestCanopy,
  tex.ground.forestFloor,
  sharedUniforms,
  CONFIG,
);
const perfTracker = isPerfQueryEnabled() ? new PerfTracker() : null;
chunkManager.setPerfTracker(perfTracker);
const world = new WorldManager(scene, chunkManager, sampler, tex, CONFIG);
sharedUniforms.uCloudShadowTex.value = world.sky.getCloudShadowTex();
sharedUniforms.uCloudShadowScale.value = world.sky.getCloudShadowScale();
sharedUniforms.uTreeLineM.value = CONFIG.TREE_LINE_M;
sharedUniforms.uForestMidRadiusM.value = CONFIG.FOREST_MID_RADIUS_M;
world.sky.setCloudDetailLevel(CONFIG.CLOUD_DETAIL_LEVEL);

const lightPool = new LightPool(scene, renderer, sun, CONFIG.MAX_POINT_LIGHTS);
lightPool.configureShadows(CONFIG, isSoftwareGl);
const testScene = createTestScene(scene, {
  ground: tex.ground, walls: tex.walls, props: tex.props, foliage: tex.foliage,
  bark: tex.bark, lampGlow: tex.sky.lampGlow, shared: sharedUniforms,
});
const audio = new AmbienceAudio(CONFIG.ENABLE_AUDIO, CONFIG.AUDIO_VOLUME);
const caveAtmosphere = new CaveAtmosphere(scene);
const interiorScene = new InteriorScene(tex.cliff, tex.ground.grimeOverlay, sharedUniforms);
const loadingOverlay = new LoadingOverlay(document.body);
const doorLatch = new DoorTriggerLatch();
const unlockAudio = () => audio.unlock();
window.addEventListener('pointerdown', unlockAudio, { passive: true });
window.addEventListener('keydown', unlockAudio, { passive: true });

const controls = new PlayerControls(renderer.domElement, (locked) => hud.setLocked(locked));
const qualityGuard = new QualityGuard(
  CONFIG.DRAW_RADIUS_CHUNKS, CONFIG.FPS_FALLBACK_THRESHOLD, CONFIG.FPS_FALLBACK_SECONDS,
  CONFIG.SHADOW_MODE, CONFIG.CLOUD_DETAIL_LEVEL, CONFIG.WATER_QUALITY,
);

const params = new URLSearchParams(window.location.search);
const legacyMode = params.get('mode') === 'legacy';
const directDiorama = params.get('scene') === 'diorama';
let mode: 'terrain' | 'diorama' = directDiorama ? 'diorama' : 'terrain';
let boundedActive = false;
let activeGameMode: GameMode = 'free';
let activeWorldName = 'Carpathian Ridge';
let activeWorldGenOptions: WorldGenOptions | null = null;
let worldSpawnPoint: PickedSpawn | null = null;
let currentPreviewContainer: HTMLElement | null = null;
let bakeAbort: AbortController | null = null;
let fpsVisible = true;
let startupGuardUntilMs = performance.now() + 10_000;
let lastChunkEventMs = 0;
const tuningState: TuningState = { ambientScale: 1.0, sunScale: 1.0, cloudCoverageOverride: -1 };
let origin = createWorldOrigin(CONFIG.DEFAULT_LAT, CONFIG.DEFAULT_LON, CONFIG.CHUNK_ZOOM);
const player: PlayerState = { x: 0, y: 1200, z: 0, vy: 0, grounded: false, waitingForTerrain: true, slopeDeg: 0 };
let interiorActive = false;
let interiorSeed = 0;
let interiorEntranceId = 0;
let interiorStyle: InteriorStyle = 'natural';
let interiorLinkedEntranceId: number | undefined;
let interiorHintText = '';
let worldDoorHintText = '';
let exitCooldownSec = 0;
let lastInteriorStats: InteriorSceneStats | null = null;
let savedWorldPlayer: {
  x: number;
  y: number;
  z: number;
  vy: number;
  grounded: boolean;
  waitingForTerrain: boolean;
  inCave?: boolean;
  caveDepthM?: number;
  yaw: number;
  pitch: number;
  flyMode: boolean;
} | null = null;
const _playerVec = new THREE.Vector3();

const cellWorld = new CellWorldManager(
  scene,
  {
    grimeOverlay: tex.ground.grimeOverlay,
    cliff: tex.cliff,
    forestCanopy: tex.ground.forestCanopy,
    forestFloor: tex.ground.forestFloor,
    foliage: tex.foliage,
    bark: tex.bark,
    barks: tex.barks,
  },
  sharedUniforms,
);
const preview = new PreviewScreen(document.body, lowRes.width / lowRes.height, {
  onLoadCoords: (lat, lon, forceRebake) => startBoundedWorld(lat, lon, forceRebake),
  onEnterWorld: (bakedWorld, spawn) => {
    if (activeWorldGenOptions) enterBoundedWorld(bakedWorld, spawn, activeWorldGenOptions);
  },
  onStateChange: () => menu?.syncPreviewPanel(),
});

const survival = new SurvivalSystem({
  onPlayHurtSound: () => audio.playFootstep('rock', true),
});
const survivalUi = new SurvivalUi(document.body, survival, {
  onOpenMenu: () => openGameMenu(),
  onInventoryToggle: () => syncControlsEnabled(),
  onRespawn: () => {
    const sp = worldSpawnPoint ?? {
      wx: 0,
      wy: cellWorld.heightAt(0, 0) ?? 100,
      wz: 0,
      lat: origin.lat,
      lon: origin.lon,
    };
    const gy = (cellWorld.heightAt(sp.wx, sp.wz) ?? sp.wy) + CONFIG.PLAYER_EYE_HEIGHT_M;
    survival.respawn(sp.wx, gy, sp.wz, player);
    syncControlsEnabled();
  },
  onExitToMainMenu: () => openGameMenu(),
});

const SHADOW_ORDER: ShadowMode[] = ['OFF', 'BLOB', 'REAL'];
const tileDebug = new TileDebugOverlay(hudRoot);
const hud = new HudOverlay(hudRoot, {
  onLoadCoordinates: (raw) => loadLocation(raw),
  onToggleSnapAffine: () => toggleSnapAffine(),
  onToggleMode: () => setMode(mode === 'terrain' ? 'diorama' : 'terrain'),
  onToggleDebug: () => hud.setDebugActive(tileDebug.toggle()),
  onToggleFps: () => { fpsVisible = !fpsVisible; hud.setPerfVisible(fpsVisible); },
  onToggleTuning: () => tuning.toggle(),
  onCycleShadows: () => {
    const idx = (SHADOW_ORDER.indexOf(CONFIG.SHADOW_MODE) + 1) % SHADOW_ORDER.length;
    CONFIG.SHADOW_MODE = SHADOW_ORDER[idx];
    lightPool.configureShadows(CONFIG, isSoftwareGl);
    hud.setShadowModeLabel(CONFIG.SHADOW_MODE);
  },
  onToggleCarve: () => {
    const next = !(CONFIG.ENABLE_WATER_CARVING && CONFIG.ENABLE_RIVER_CARVING);
    CONFIG.ENABLE_WATER_CARVING = next;
    CONFIG.ENABLE_RIVER_CARVING = next;
    hud.setCarveLabel(next);
    chunkManager.rebuildAllMeshes();
  },
  onToggleWater3d: () => {
    CONFIG.ENABLE_WATER_3D = !CONFIG.ENABLE_WATER_3D;
    hud.setWater3dLabel(CONFIG.ENABLE_WATER_3D);
    world.setWaterVisible(mode === 'terrain');
  },
  onToggleWaterDebug: () => {
    const next = !world.isWaterDebugEnabled();
    world.setWaterDebugEnabled(next);
    hud.setWaterDebugActive(next);
  },
  onToggleHeadBob: () => {
    CONFIG.ENABLE_HEAD_BOB = !CONFIG.ENABLE_HEAD_BOB;
    hud.setBobLabel(CONFIG.ENABLE_HEAD_BOB);
  },
  onToggleAutoQuality: () => {
    CONFIG.ENABLE_AUTO_QUALITY = !CONFIG.ENABLE_AUTO_QUALITY;
    hud.setAutoQualityLabel(CONFIG.ENABLE_AUTO_QUALITY);
  },
  onResetQuality: () => {
    qualityGuard.reset(
      DEFAULT_CONFIG.DRAW_RADIUS_CHUNKS,
      DEFAULT_CONFIG.SHADOW_MODE,
      DEFAULT_CONFIG.CLOUD_DETAIL_LEVEL,
      DEFAULT_CONFIG.WATER_QUALITY,
    );
    CONFIG.DRAW_RADIUS_CHUNKS = DEFAULT_CONFIG.DRAW_RADIUS_CHUNKS;
    CONFIG.ENABLE_LIFE = DEFAULT_CONFIG.ENABLE_LIFE;
    CONFIG.CLOUD_DETAIL_LEVEL = DEFAULT_CONFIG.CLOUD_DETAIL_LEVEL;
    CONFIG.SHADOW_MODE = DEFAULT_CONFIG.SHADOW_MODE;
    CONFIG.WATER_QUALITY = DEFAULT_CONFIG.WATER_QUALITY;
    world.sky.setCloudDetailLevel(DEFAULT_CONFIG.CLOUD_DETAIL_LEVEL);
    world.setWaterQuality(DEFAULT_CONFIG.WATER_QUALITY);
    world.vegetation.setQualityScale(1.0, 1.0);
    lightPool.configureShadows(CONFIG, isSoftwareGl);
    lowRes.resize(CONFIG.INTERNAL_W, CONFIG.INTERNAL_H);
    sharedUniforms.uResolution.value.set(CONFIG.INTERNAL_W, CONFIG.INTERNAL_H);
    post.updateConfig(CONFIG);
    chunkManager.applyConfig(CONFIG);
    hud.setShadowModeLabel(CONFIG.SHADOW_MODE);
  },
  onTimeChange: (h) => world.clock.setTime(h),
  onTimeStringSubmit: (hhmm) => world.clock.setTimeString(hhmm),
  onTimeSpeedStep: (dir) => world.clock.stepScale(dir),
  onTimePauseToggle: () => world.clock.togglePause(),
  onReliefChange: (scale) => {
    CONFIG.ENABLE_RELIEF_BOOST = scale > 1.01;
    CONFIG.RELIEF_BOOST_SCALE = scale;
    if (boundedActive) cellWorld.setReliefScale(scale);
    else chunkManager.rebuildAllMeshes();
  },
  onAudioToggle: () => toggleAudio(),
  onAudioVolume: (v) => { CONFIG.AUDIO_VOLUME = v; audio.setVolume(v); },
  onToggleNaturalize: () => toggleNaturalize(),
  onToggleRoads3d: () => {
    CONFIG.ENABLE_OSM_ROADS_3D = !CONFIG.ENABLE_OSM_ROADS_3D;
    hud.setRoads3dLabel(CONFIG.ENABLE_OSM_ROADS_3D);
    world.applyOsmVisibilityFlags();
  },
  onToggleBuildings3d: () => {
    CONFIG.ENABLE_OSM_BUILDINGS_3D = !CONFIG.ENABLE_OSM_BUILDINGS_3D;
    hud.setBuildings3dLabel(CONFIG.ENABLE_OSM_BUILDINGS_3D);
    world.applyOsmVisibilityFlags();
  },
  onOpenMenu: () => openGameMenu(),
});

const tuning = new TuningPanel(hudRoot, CONFIG, tuningState, {
  onChange: () => post.updateConfig(CONFIG),
  onNaturalizeChange: () => chunkManager.refreshNaturalize(),
  onForestChange: () => {
    sharedUniforms.uForestMidRadiusM.value = CONFIG.FOREST_MID_RADIUS_M;
    world.applyForestConfig();
  },
  initialFarTreesRadiusM: DEFAULT_CELL_LOD_CONFIG.maxDrawM,
  maxFarTreesRadiusM: DEFAULT_CELL_LOD_CONFIG.maxDrawM,
  onFarTreesRadiusChange: (radiusM) => cellWorld.setFarTreesMaxRadius(radiusM),
  onTimeJump: (h) => world.clock.setTime(h),
  onCloudCoverage: (cov) => world.weather.setCoverageOverride(cov),
  getTimeHour: () => world.clock.getState().hour,
  getCloudCoverage: () => world.weather.getState().cloudCoverage,
});

world.onOsmStatusChange((key, status) => tileDebug.setOsmStatus(key, status));

chunkManager.onChunkReady((info) => {
  lastChunkEventMs = performance.now();
  tileDebug.showTile(
    info.key, info.dem, info.raw, info.styled, info.mask, info.activeImage, info.stats,
    world.getOsmStatus(info.key), info.forestField,
  );
  world.onChunkReady(info.key, info.tile, info.activeImage, info.mask, info.forestField, info.waterMask, info.dem);
});
chunkManager.onChunkTextureUpdated((info) => {
  lastChunkEventMs = performance.now();
  tileDebug.showTile(
    info.key, info.dem, info.raw, info.styled, info.mask, info.activeImage, info.stats,
    world.getOsmStatus(info.key), info.forestField,
  );
  world.onChunkTextureUpdated(info.key, info.tile, info.activeImage, info.mask, info.forestField, info.waterMask, info.dem);
});

function setMode(next: 'terrain' | 'diorama'): void {
  mode = next;
  const isTerrain = mode === 'terrain';
  chunkManager.setVisible(isTerrain && !boundedActive);
  cellWorld.setVisible(isTerrain && boundedActive);
  world.setTerrainMode(isTerrain);
  testScene.setVisible(!isTerrain);
  hud.setModeLabel(isTerrain);
  if (isTerrain) {
    const sp = latLonToWorld(origin.lat, origin.lon, origin);
    const activeH = boundedActive ? cellWorld.heightAt(sp.x, sp.z) : sampler.heightAt(sp.x, sp.z);
    player.x = sp.x;
    player.z = sp.z;
    player.waitingForTerrain = activeH === null;
    if (!player.waitingForTerrain) player.y = (activeH ?? 0) + CONFIG.PLAYER_EYE_HEIGHT_M;
    controls.pitch = -0.05;
    controls.yaw = 0.4;
    if (!boundedActive) chunkManager.update(player.x, player.z);
  } else {
    player.x = 0.8;
    player.y = CONFIG.PLAYER_EYE_HEIGHT_M + 0.1;
    player.z = -1.6;
    player.vy = 0;
    player.grounded = true;
    player.waitingForTerrain = false;
    controls.flyMode = false;
    controls.yaw = 0.08;
    controls.pitch = -0.05;
    hud.setWaiting(false);
    hud.setStatus('Diorama mode — inspect PS2-era daylight, shadows & dithering');
  }
  document.body.dataset.mode = mode;
}

function applyOptionsToRuntime(opts: OptionsData): void {
  saveOptions(opts);
  const res = RESOLUTION_MAP[opts.internalRes];
  CONFIG.INTERNAL_W = res.w;
  CONFIG.INTERNAL_H = res.h;
  lowRes.resize(res.w, res.h);
  sharedUniforms.uResolution.value.set(res.w, res.h);

  CONFIG.ENABLE_VERTEX_SNAP = opts.vertexSnap;
  CONFIG.ENABLE_AFFINE_WARP = opts.affineWarp;
  sharedUniforms.uSnapEnabled.value = opts.vertexSnap ? 1.0 : 0.0;
  sharedUniforms.uAffineEnabled.value = opts.affineWarp ? 1.0 : 0.0;

  CONFIG.DITHER_STRENGTH = opts.ditherStrength;
  CONFIG.QUANTIZE_BITS = opts.quantizeBits;
  CONFIG.FOG_DENSITY = opts.fogDensity;
  CONFIG.SHADOW_MODE = opts.shadowMode;
  CONFIG.ENABLE_AUTO_QUALITY = opts.autoQuality;
  CONFIG.ENABLE_AUDIO = opts.audioEnabled;
  CONFIG.AUDIO_VOLUME = opts.audioVolume;
  CONFIG.ENABLE_HEAD_BOB = opts.headBob;
  CONFIG.ENABLE_TREE_COLLISION = opts.enableTreeCollision;
  CONFIG.ENABLE_OSM_ROADS_3D = opts.enableOsmRoads3d;
  CONFIG.ENABLE_OSM_BUILDINGS_3D = opts.enableOsmBuildings3d;

  controls.sensitivity = 0.0022 * opts.mouseSensitivity;
  audio.setEnabled(opts.audioEnabled);
  audio.setVolume(opts.audioVolume);
  lightPool.configureShadows(CONFIG, isSoftwareGl);
  post.updateConfig(CONFIG);
  world.applyOsmVisibilityFlags();

  hud.setSnapLabel(CONFIG.ENABLE_VERTEX_SNAP);
  hud.setShadowModeLabel(CONFIG.SHADOW_MODE);
  hud.setBobLabel(CONFIG.ENABLE_HEAD_BOB);
  hud.setAudioLabel(CONFIG.ENABLE_AUDIO);
  hud.setAutoQualityLabel(CONFIG.ENABLE_AUTO_QUALITY);
  hud.setRoads3dLabel(CONFIG.ENABLE_OSM_ROADS_3D);
  hud.setBuildings3dLabel(CONFIG.ENABLE_OSM_BUILDINGS_3D);
  handleResize();
}

function applyWorldGenOptions(opts: WorldGenOptions): void {
  activeWorldGenOptions = { ...opts };
  activeWorldName = opts.worldName || 'Untitled World';
  activeGameMode = opts.gameMode;

  CONFIG.ENABLE_RELIEF_BOOST = opts.reliefScale > 1.01;
  CONFIG.RELIEF_BOOST_SCALE = opts.reliefScale;
  CONFIG.FOREST_DENSITY_SCALE = opts.forestDensityScale;
  CONFIG.ENABLE_NATURALIZE = opts.enableNaturalize;
  CONFIG.ENABLE_NATURALIZE_FARMLAND = opts.enableNaturalizeFarmland;
  CONFIG.ENABLE_WATER_CARVING = opts.enableWaterCarving;
  CONFIG.ENABLE_RIVER_CARVING = opts.enableWaterCarving;
  CONFIG.ENABLE_WATER_3D = opts.enableWater3d;
  CONFIG.ENABLE_OSM_ROADS_3D = opts.enableOsmRoads3d;
  CONFIG.ENABLE_OSM_BUILDINGS_3D = opts.enableOsmBuildings3d;
  CONFIG.ENABLE_TREE_COLLISION = opts.enableTreeCollision;

  world.clock.setTime(opts.startHour);
  world.clock.setScaleIndex(opts.timeScaleIndex);
  world.weather.setCoverageOverride(opts.cloudCoverage);
  world.applyForestConfig();
  world.applyOsmVisibilityFlags();

  hud.setCarveLabel(CONFIG.ENABLE_WATER_CARVING && CONFIG.ENABLE_RIVER_CARVING);
  hud.setWater3dLabel(CONFIG.ENABLE_WATER_3D);
  hud.setNaturalizeLabel(CONFIG.ENABLE_NATURALIZE);
  hud.setRoads3dLabel(CONFIG.ENABLE_OSM_ROADS_3D);
  hud.setBuildings3dLabel(CONFIG.ENABLE_OSM_BUILDINGS_3D);
}

function syncControlsEnabled(): void {
  const blocked =
    menu.isOpen() ||
    preview.isActive ||
    loadingOverlay.isActive() ||
    (activeGameMode === 'survival' && (survivalUi.isInventoryOpen() || survival.isDead));
  controls.enabled = !blocked;
  if (blocked) {
    controls.clearInputs();
  }
}

function hasActiveWorldSession(): boolean {
  return boundedActive || legacyMode || mode === 'diorama';
}

function openGameMenu(): void {
  if (loadingOverlay.isActive()) return;
  if (survivalUi.isInventoryOpen()) survivalUi.closeInventory(true);
  if (document.pointerLockElement) document.exitPointerLock?.();
  menu.openPauseMenu();
  syncControlsEnabled();
}

function resumeActiveGame(): void {
  if (!hasActiveWorldSession()) return;
  menu.showScreen('hidden');
  hud.setVisible(activeGameMode === 'free');
  survivalUi.setVisible(activeGameMode === 'survival');
  syncControlsEnabled();
}

function startBoundedWorld(lat: number, lon: number, forceRebake: boolean): void {
  bakeAbort?.abort();
  bakeAbort = new AbortController();
  const signal = bakeAbort.signal;
  if (document.pointerLockElement) document.exitPointerLock?.();
  preview.showLoading(lat, lon);
  hud.setCoordInputValue(`${lat.toFixed(6)}, ${lon.toFixed(6)}`);

  void loadOrBakeWorld({
    lat,
    lon,
    gridSize: 5,
    zoom: CONFIG.CHUNK_ZOOM,
    forceRebake,
    config: CONFIG,
    signal,
    onProgress: (p) => preview.setProgress(p),
  })
    .then(({ world: bakedWorld, fromCache }) => {
      if (signal.aborted || disposed) return;
      preview.showWorld(bakedWorld, fromCache);
    })
    .catch((err) => {
      if (signal.aborted || disposed) return;
      hud.setError(`Bake failed: ${err instanceof Error ? err.message : String(err)}`);
      preview.showIdle();
    });
}

function enterBoundedWorld(
  bakedWorld: WorldData,
  spawn: PickedSpawn,
  opts: WorldGenOptions = activeWorldGenOptions ?? {
    worldName: activeWorldName,
    lat: bakedWorld.center.lat,
    lon: bakedWorld.center.lon,
    gameMode: activeGameMode,
    startHour: CONFIG.DEFAULT_START_HOUR,
    timeScaleIndex: CONFIG.DEFAULT_TIME_SCALE_INDEX,
    reliefScale: CONFIG.ENABLE_RELIEF_BOOST ? CONFIG.RELIEF_BOOST_SCALE : 1.0,
    forestDensityScale: CONFIG.FOREST_DENSITY_SCALE,
    enableNaturalize: CONFIG.ENABLE_NATURALIZE,
    enableNaturalizeFarmland: CONFIG.ENABLE_NATURALIZE_FARMLAND,
    enableWaterCarving: CONFIG.ENABLE_WATER_CARVING,
    enableWater3d: CONFIG.ENABLE_WATER_3D,
    enableOsmRoads3d: CONFIG.ENABLE_OSM_ROADS_3D,
    enableOsmBuildings3d: CONFIG.ENABLE_OSM_BUILDINGS_3D,
    enableTreeCollision: CONFIG.ENABLE_TREE_COLLISION,
    cloudCoverage: -1,
  },
  restoreSave?: SaveSlotData,
): void {
  applyWorldGenOptions(opts);
  origin = bakedWorld.origin;
  boundedActive = true;
  interiorActive = false;
  mode = 'terrain';
  worldSpawnPoint = spawn;
  world.resetForOrigin();
  chunkManager.setVisible(false);
  testScene.setVisible(false);
  cellWorld.loadWorld(bakedWorld, CONFIG.ENABLE_RELIEF_BOOST ? CONFIG.RELIEF_BOOST_SCALE : 1);
  cellWorld.setVisible(true);
  world.setTerrainMode(true);
  preview.hide();
  menu.showScreen('hidden');

  if (restoreSave) {
    player.x = restoreSave.player.x;
    player.y = restoreSave.player.y;
    player.z = restoreSave.player.z;
    player.inCave = restoreSave.player.inCave;
    player.caveDepthM = restoreSave.player.caveDepthM;
    controls.yaw = restoreSave.player.yaw;
    controls.pitch = restoreSave.player.pitch;
    controls.flyMode = opts.gameMode === 'free' ? restoreSave.player.flyMode : false;
    world.clock.setTime(restoreSave.clockHour);
    world.clock.setScaleIndex(restoreSave.clockScaleIndex);
    if (restoreSave.clockDateIso) {
      const d = new Date(restoreSave.clockDateIso);
      if (!Number.isNaN(d.getTime())) world.clock.setDate(d);
    }
  } else {
    player.x = spawn.wx;
    player.z = spawn.wz;
    player.y = (cellWorld.heightAt(spawn.wx, spawn.wz) ?? spawn.wy) + CONFIG.PLAYER_EYE_HEIGHT_M;
    player.inCave = false;
    player.caveDepthM = 0;
    controls.pitch = -0.05;
    controls.yaw = 0.4;
    controls.flyMode = false;
  }

  player.vy = 0;
  player.grounded = true;
  player.waitingForTerrain = false;
  caveAtmosphere.reset();

  const isSurvival = activeGameMode === 'survival';
  controls.allowFly = !isSurvival;
  if (isSurvival) {
    if (restoreSave?.survival) survival.importState(restoreSave.survival);
    else survival.resetNewGame();
  }
  survivalUi.setVisible(isSurvival);
  hud.setVisible(!isSurvival);
  if (isSurvival) tuning.setOpen(false);

  hud.setWaiting(false);
  hud.setModeLabel(true);
  hud.setCoordInputValue(`${spawn.lat.toFixed(6)}, ${spawn.lon.toFixed(6)}`);
  document.body.dataset.mode = 'terrain';
  document.body.dataset.gamemode = activeGameMode;
  syncControlsEnabled();
}

function loadSavedGame(slot: SaveSlotData): void {
  bakeAbort?.abort();
  bakeAbort = new AbortController();
  const signal = bakeAbort.signal;
  const opts = slot.worldOptions;

  menu.showScreen('hidden');
  void loadingOverlay.runTransition(`LOADING ${slot.worldName.toUpperCase()}`, '#e8be78', async () => {
    const { world: bakedWorld } = await loadOrBakeWorld({
      lat: slot.lat,
      lon: slot.lon,
      gridSize: 5,
      zoom: CONFIG.CHUNK_ZOOM,
      forceRebake: false,
      config: CONFIG,
      signal,
    });
    if (signal.aborted || disposed) return;
    const spawn: PickedSpawn = {
      wx: slot.player.x,
      wy: slot.player.y - CONFIG.PLAYER_EYE_HEIGHT_M,
      wz: slot.player.z,
      lat: slot.lat,
      lon: slot.lon,
    };
    enterBoundedWorld(bakedWorld, spawn, opts, slot);
  });
}

function saveCurrentGame(id: string, name: string): { ok: boolean; error?: string } {
  if (!hasActiveWorldSession()) {
    return { ok: false, error: 'Start or load a world first.' };
  }
  const clk = world.clock.getState();
  const ll = worldToLatLon(player.x, player.z, origin);
  const worldOpts: WorldGenOptions = activeWorldGenOptions
    ? { ...activeWorldGenOptions, worldName: name }
    : {
        worldName: name,
        lat: origin.lat,
        lon: origin.lon,
        gameMode: activeGameMode,
        startHour: clk.hour,
        timeScaleIndex: clk.scaleIndex,
        reliefScale: CONFIG.ENABLE_RELIEF_BOOST ? CONFIG.RELIEF_BOOST_SCALE : 1.0,
        forestDensityScale: CONFIG.FOREST_DENSITY_SCALE,
        enableNaturalize: CONFIG.ENABLE_NATURALIZE,
        enableNaturalizeFarmland: CONFIG.ENABLE_NATURALIZE_FARMLAND,
        enableWaterCarving: CONFIG.ENABLE_WATER_CARVING,
        enableWater3d: CONFIG.ENABLE_WATER_3D,
        enableOsmRoads3d: CONFIG.ENABLE_OSM_ROADS_3D,
        enableOsmBuildings3d: CONFIG.ENABLE_OSM_BUILDINGS_3D,
        enableTreeCollision: CONFIG.ENABLE_TREE_COLLISION,
        cloudCoverage: tuningState.cloudCoverageOverride,
      };
  activeWorldName = name;
  activeWorldGenOptions = worldOpts;

  const slot: SaveSlotData = {
    id,
    worldName: name,
    gameMode: activeGameMode,
    lat: origin.lat,
    lon: origin.lon,
    savedAt: Date.now(),
    clockHour: clk.hour,
    clockDateIso: clk.formattedDate,
    clockScaleIndex: clk.scaleIndex,
    player: {
      x: player.x,
      y: player.y,
      z: player.z,
      yaw: controls.yaw,
      pitch: controls.pitch,
      flyMode: controls.flyMode,
      inCave: Boolean(player.inCave),
      caveDepthM: player.caveDepthM ?? 0,
    },
    worldOptions: worldOpts,
    survival: activeGameMode === 'survival' ? survival.exportState() : undefined,
  };
  const res = saveGameSlot(slot);
  if (res.ok) {
    if (activeGameMode === 'survival') survival.showToast(`Saved "${name}"`, 2.2);
    else hud.setStatus(`Saved "${name}" (${ll.lat.toFixed(4)}, ${ll.lon.toFixed(4)})`);
  }
  return res;
}

function loadLocation(raw: string): void {
  const parsed = parseCoordinates(raw);
  if (!parsed) { hud.setError('Invalid coordinates'); return; }
  hud.setError(null);
  if (!legacyMode) {
    startBoundedWorld(parsed.lat, parsed.lon, false);
    return;
  }
  boundedActive = false;
  startupGuardUntilMs = performance.now() + 10_000;
  lastChunkEventMs = performance.now();
  perfTracker?.reset();
  origin = createWorldOrigin(parsed.lat, parsed.lon, CONFIG.CHUNK_ZOOM);
  const start = latLonToWorld(parsed.lat, parsed.lon, origin);
  world.resetForOrigin();
  chunkManager.setOrigin(origin);
  player.x = start.x;
  player.z = start.z;
  player.vy = 0;
  player.waitingForTerrain = true;
  player.grounded = false;
  hud.setCoordInputValue(`${parsed.lat.toFixed(6)}, ${parsed.lon.toFixed(6)}`);
  if (mode !== 'terrain') setMode('terrain');
  chunkManager.update(player.x, player.z);
  hud.setStatus(`Loading ${parsed.lat.toFixed(5)}, ${parsed.lon.toFixed(5)}...`);
}

function toggleSnapAffine(): void {
  CONFIG.ENABLE_VERTEX_SNAP = !CONFIG.ENABLE_VERTEX_SNAP;
  CONFIG.ENABLE_AFFINE_WARP = CONFIG.ENABLE_VERTEX_SNAP;
  sharedUniforms.uSnapEnabled.value = CONFIG.ENABLE_VERTEX_SNAP ? 1.0 : 0.0;
  sharedUniforms.uAffineEnabled.value = CONFIG.ENABLE_AFFINE_WARP ? 1.0 : 0.0;
  hud.setSnapLabel(CONFIG.ENABLE_VERTEX_SNAP);
}

function toggleAudio(): void {
  CONFIG.ENABLE_AUDIO = !CONFIG.ENABLE_AUDIO;
  audio.setEnabled(CONFIG.ENABLE_AUDIO);
  hud.setAudioLabel(CONFIG.ENABLE_AUDIO);
}

function toggleNaturalize(): void {
  CONFIG.ENABLE_NATURALIZE = !CONFIG.ENABLE_NATURALIZE;
  hud.setNaturalizeLabel(CONFIG.ENABLE_NATURALIZE);
  chunkManager.refreshNaturalize();
}

controls.onToggle('snap', toggleSnapAffine);
controls.onToggle('fps', () => { fpsVisible = !fpsVisible; hud.setPerfVisible(fpsVisible); });
controls.onToggle('pause', () => world.clock.togglePause());
controls.onToggle('timeDown', () => world.clock.stepScale(-1));
controls.onToggle('timeUp', () => world.clock.stepScale(1));
controls.onToggle('tuning', () => { if (activeGameMode === 'free') tuning.toggle(); });
controls.onToggle('mute', toggleAudio);
controls.onToggle('naturalize', toggleNaturalize);
controls.onToggle('debug', () => { if (activeGameMode === 'free') hud.setDebugActive(tileDebug.toggle()); });
controls.onToggle('mode', () => { if (activeGameMode === 'free') setMode(mode === 'terrain' ? 'diorama' : 'terrain'); });
controls.onToggle('hud', () => { if (activeGameMode === 'free') hud.toggleCollapsed(); });
controls.onToggle('inventory', () => {
  if (activeGameMode === 'survival' && !menu.isOpen() && hasActiveWorldSession()) {
    survivalUi.toggleInventory();
    syncControlsEnabled();
  }
});
controls.onToggle('menu', () => {
  if (activeGameMode === 'survival' && survivalUi.isInventoryOpen()) {
    survivalUi.closeInventory();
    syncControlsEnabled();
    return;
  }
  if (menu.isOpen()) {
    if (menu.getCurrentScreen() !== 'main') {
      menu.showScreen('main');
    } else if (hasActiveWorldSession()) {
      resumeActiveGame();
    }
    return;
  }
  if (hasActiveWorldSession()) {
    openGameMenu();
  }
});

const DEBUG_VIEW_LABELS = [
  'Normal',
  'Raw Tile',
  'No Far Canopy',
  'No Ground Detail',
  'Forest Density',
  'Cave Volume',
] as const;
let debugViewMode = 0;
function cycleDebugView(): void {
  debugViewMode = (debugViewMode + 1) % DEBUG_VIEW_LABELS.length;
  sharedUniforms.uDebugView.value = debugViewMode === 5 ? 0 : debugViewMode;
  cellWorld.setCaveDebugVisible(debugViewMode === 5);
  hud.setDebugViewLabel(debugViewMode, DEBUG_VIEW_LABELS[debugViewMode]);
}
function teleportToNearestCaveEntrance(): void {
  if (!boundedActive || mode !== 'terrain') return;
  const nearest = cellWorld.findNearestCaveEntrance(player.x, player.z);
  if (!nearest) {
    hud.setStatus('No cave entrances found in this world');
    return;
  }
  const e = nearest.entrance;
  const portal = cellWorld.getEntrancePortal(e);
  // Stand 15 m outside the portal apron front edge (or slightly back from a shaft rim), facing the mouth
  let tx: number;
  let tz: number;
  let lookX = e.position.x;
  let lookZ = e.position.z;
  if (portal) {
    tx = portal.originX - portal.dirX * CAVE_PORTAL_TELEPORT_OUT_M;
    tz = portal.originZ - portal.dirZ * CAVE_PORTAL_TELEPORT_OUT_M;
    lookX = portal.originX + portal.dirX * portal.mouthFaceS;
    lookZ = portal.originZ + portal.dirZ * portal.mouthFaceS;
  } else {
    const offsetM = e.kind === 'shaft' ? e.radius + 4 : 6;
    tx = e.kind === 'shaft' ? e.position.x + offsetM : e.position.x - e.dir.x * offsetM;
    tz = e.kind === 'shaft' ? e.position.z : e.position.z - e.dir.z * offsetM;
  }
  const cl = cellWorld.clampPlayerToBorder(tx, tz);
  const ty = (cellWorld.heightAt(cl.x, cl.z) ?? (portal?.floorY ?? e.position.y)) + CONFIG.PLAYER_EYE_HEIGHT_M;
  player.x = cl.x;
  player.y = ty;
  player.z = cl.z;
  player.vy = 0;
  player.grounded = true;
  player.waitingForTerrain = false;
  player.inCave = false;
  player.caveDepthM = 0;
  controls.yaw = Math.atan2(-(lookX - cl.x), -(lookZ - cl.z));
  controls.pitch = e.kind === 'shaft' ? -0.45 : -0.05;
  hud.setStatus(
    `Teleported to cave #${e.systemId} (${e.kind}, slope ${e.slopeDeg.toFixed(0)}°, w=${(e.mouthWidthM ?? e.radius * 2).toFixed(1)}m, was ${nearest.distM.toFixed(0)}m away)`,
  );
}
function saveWorldPlayerState(): void {
  savedWorldPlayer = {
    x: player.x,
    y: player.y,
    z: player.z,
    vy: player.vy,
    grounded: player.grounded,
    waitingForTerrain: player.waitingForTerrain,
    inCave: player.inCave,
    caveDepthM: player.caveDepthM,
    yaw: controls.yaw,
    pitch: controls.pitch,
    flyMode: controls.flyMode,
  };
}
function loadInteriorAtSeed(seed: number, style: InteriorStyle = interiorStyle): void {
  interiorSeed = seed >>> 0;
  interiorStyle = style;
  const layout = interiorScene.load(interiorSeed, style, interiorEntranceId);
  player.x = layout.spawn.x;
  player.y = layout.spawn.y + CONFIG.PLAYER_EYE_HEIGHT_M;
  player.z = layout.spawn.z;
  player.vy = 0;
  player.grounded = true;
  player.waitingForTerrain = false;
  player.inCave = true;
  player.caveDepthM = 14;
  controls.flyMode = false;
  controls.yaw = 0;
  controls.pitch = -0.04;
  exitCooldownSec = 1.6;
  interiorHintText = '';
  hud.setWaiting(false);
}
function enterInteriorViaDoor(
  entranceId: number,
  linkedEntranceId?: number,
): void {
  if (loadingOverlay.isActive() || interiorActive) return;
  saveWorldPlayerState();
  const worldSeed = cellWorld.getCaves()?.seed ?? 1337;
  const ent = cellWorld.findEntranceById(entranceId);
  const styleCtx = ent ? cellWorld.getStyleContextForEntrance(ent) : undefined;
  const style = pickInteriorStyle(worldSeed, entranceId, styleCtx);
  const profile = INTERIOR_STYLE_PROFILES[style];
  const accentHex = `#${profile.accentColor.toString(16).padStart(6, '0')}`;
  interiorEntranceId = entranceId;
  interiorLinkedEntranceId = linkedEntranceId;
  void loadingOverlay.runTransition(profile.label.toUpperCase(), accentHex, () => {
    interiorActive = true;
    loadInteriorAtSeed(deriveInteriorSeed(worldSeed, entranceId, style), style);
  });
}
function exitInteriorViaDoor(kind: 'main' | 'secondary'): void {
  if (loadingOverlay.isActive() || !interiorActive) return;
  const targetId =
    kind === 'secondary' && interiorLinkedEntranceId !== undefined
      ? interiorLinkedEntranceId
      : interiorEntranceId;
  void loadingOverlay.runTransition('RETURNING TO SURFACE', '#d8b470', () => {
    interiorActive = false;
    interiorHintText = '';
    const ent = cellWorld.findEntranceById(targetId);
    const portal = ent ? cellWorld.getEntrancePortal(ent) : null;
    if (ent && portal) {
      const sp = computeExteriorExitSpawn(portal, (wx, wz) => cellWorld.heightAt(wx, wz), 5.0);
      const cl = cellWorld.clampPlayerToBorder(sp.x, sp.z);
      player.x = cl.x;
      player.y = sp.footY + CONFIG.PLAYER_EYE_HEIGHT_M;
      player.z = cl.z;
      player.vy = 0;
      player.grounded = true;
      player.waitingForTerrain = false;
      player.inCave = false;
      player.caveDepthM = 0;
      controls.flyMode = false;
      controls.yaw = sp.yaw;
      controls.pitch = -0.04;
      doorLatch.lock(ent.id, 2.5);
    } else if (savedWorldPlayer) {
      player.x = savedWorldPlayer.x;
      player.y = savedWorldPlayer.y;
      player.z = savedWorldPlayer.z;
      player.vy = savedWorldPlayer.vy;
      player.grounded = savedWorldPlayer.grounded;
      player.waitingForTerrain = savedWorldPlayer.waitingForTerrain;
      player.inCave = savedWorldPlayer.inCave;
      player.caveDepthM = savedWorldPlayer.caveDepthM;
      controls.yaw = savedWorldPlayer.yaw;
      controls.pitch = savedWorldPlayer.pitch;
      controls.flyMode = savedWorldPlayer.flyMode;
      doorLatch.lock(null, 2.0);
    }
    savedWorldPlayer = null;
    hud.setStatus(
      kind === 'secondary' && targetId !== interiorEntranceId
        ? `Emerged at secondary exit (#${targetId})`
        : 'Returned to world',
    );
  });
}
function toggleInteriorDebug(): void {
  if (preview.isActive || loadingOverlay.isActive()) return;
  if (interiorActive) {
    interiorActive = false;
    interiorHintText = '';
    if (savedWorldPlayer) {
      player.x = savedWorldPlayer.x;
      player.y = savedWorldPlayer.y;
      player.z = savedWorldPlayer.z;
      player.vy = savedWorldPlayer.vy;
      player.grounded = savedWorldPlayer.grounded;
      player.waitingForTerrain = savedWorldPlayer.waitingForTerrain;
      player.inCave = savedWorldPlayer.inCave;
      player.caveDepthM = savedWorldPlayer.caveDepthM;
      controls.yaw = savedWorldPlayer.yaw;
      controls.pitch = savedWorldPlayer.pitch;
      controls.flyMode = savedWorldPlayer.flyMode;
      savedWorldPlayer = null;
    }
    doorLatch.lock(null, 1.5);
    hud.setStatus('Returned to world');
    return;
  }
  saveWorldPlayerState();
  const worldSeed = cellWorld.getCaves()?.seed ?? 1337;
  const nearest = boundedActive ? cellWorld.findNearestCaveEntrance(player.x, player.z) : null;
  interiorEntranceId = nearest?.entrance.id ?? 0;
  interiorLinkedEntranceId = nearest?.entrance.linkedEntranceId;
  const styleCtx = nearest ? cellWorld.getStyleContextForEntrance(nearest.entrance) : undefined;
  const style = pickInteriorStyle(worldSeed, interiorEntranceId, styleCtx);
  interiorActive = true;
  loadInteriorAtSeed(deriveInteriorSeed(worldSeed, interiorEntranceId, style), style);
}
function nextInteriorSeed(): void {
  if (!interiorActive || loadingOverlay.isActive()) return;
  loadInteriorAtSeed((interiorSeed + 1) >>> 0, interiorStyle);
}
function nextInteriorStyle(): void {
  if (!interiorActive || loadingOverlay.isActive()) return;
  const idx = (INTERIOR_STYLE_LIST.indexOf(interiorStyle) + 1) % INTERIOR_STYLE_LIST.length;
  loadInteriorAtSeed(interiorSeed, INTERIOR_STYLE_LIST[idx]);
}
window.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  const tag = (e.target as HTMLElement | null)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (e.code === 'KeyB') cycleDebugView();
  else if (e.code === 'KeyK') teleportToNearestCaveEntrance();
  else if (e.code === 'KeyJ') toggleInteriorDebug();
  else if (e.code === 'KeyU') nextInteriorSeed();
  else if (e.code === 'KeyY') nextInteriorStyle();
  else if (e.code === 'KeyL') {
    const on = interiorActive ? interiorScene.toggleLantern() : caveAtmosphere.toggleLantern();
    hud.setStatus(on ? 'Cave lantern ON [L]' : 'Cave lantern OFF [L]');
  } else if (activeGameMode === 'survival' && !menu.isOpen() && !survivalUi.isInventoryOpen() && e.code.startsWith('Digit')) {
    const num = Number(e.code.slice(5));
    if (num >= 1 && num <= 9) {
      survival.selectHotbarSlot(num - 1);
      survivalUi.renderHudNow();
    }
  }
});

const onSurvivalWheel = (e: WheelEvent) => {
  if (
    activeGameMode !== 'survival' ||
    menu.isOpen() ||
    survivalUi.isInventoryOpen() ||
    survival.isDead ||
    !hasActiveWorldSession()
  ) {
    return;
  }
  survival.cycleHotbarSlot(e.deltaY > 0 ? 1 : -1);
  survivalUi.renderHudNow();
};
window.addEventListener('wheel', onSurvivalWheel, { passive: true });

function handleResize(): void {
  const w = currentPreviewContainer
    ? Math.max(160, currentPreviewContainer.clientWidth)
    : Math.max(1, window.innerWidth);
  const h = currentPreviewContainer
    ? Math.max(90, currentPreviewContainer.clientHeight)
    : Math.max(1, window.innerHeight);
  renderer.setSize(w, h, true);
  camera.aspect = lowRes.width / lowRes.height;
  camera.updateProjectionMatrix();
  preview.setAspect(lowRes.width / lowRes.height);
}
window.addEventListener('resize', handleResize);

const savedOptions = loadOptions();
const menu = new MenuSystem(document.body, preview, savedOptions, {
  onResumeGame: () => resumeActiveGame(),
  onGeneratePreview: (lat, lon, forceRebake, opts) => {
    activeWorldGenOptions = { ...opts };
    startBoundedWorld(lat, lon, forceRebake);
  },
  onEnterNewWorld: (bakedWorld, spawn, opts) => {
    enterBoundedWorld(bakedWorld, spawn, opts);
  },
  onLoadSave: (slot) => loadSavedGame(slot),
  onSaveToSlot: (id, name) => saveCurrentGame(id, name),
  onOptionsChanged: (opts) => applyOptionsToRuntime(opts),
  onMountRendererToPreview: (previewContainer) => {
    currentPreviewContainer = previewContainer;
    if (previewContainer) {
      previewContainer.prepend(renderer.domElement);
      renderer.domElement.className = 'h-full w-full block';
    } else {
      canvasRoot.appendChild(renderer.domElement);
      renderer.domElement.className = '';
    }
    requestAnimationFrame(() => handleResize());
  },
  getActiveWorldSummary: () => {
    if (!hasActiveWorldSession()) return null;
    const clk = world.clock.getState();
    const ll = worldToLatLon(player.x, player.z, origin);
    return {
      worldName: activeWorldName,
      gameMode: activeGameMode,
      lat: ll.lat,
      lon: ll.lon,
      formattedTime: clk.formattedTime,
      formattedDate: clk.formattedDate,
    };
  },
});

applyOptionsToRuntime(savedOptions);
handleResize();

hud.setCoordInputValue(`${CONFIG.DEFAULT_LAT.toFixed(6)}, ${CONFIG.DEFAULT_LON.toFixed(6)}`);
hud.setCarveLabel(CONFIG.ENABLE_WATER_CARVING && CONFIG.ENABLE_RIVER_CARVING);
hud.setWater3dLabel(CONFIG.ENABLE_WATER_3D);
if (params.get('waterdebug') === '1') {
  world.setWaterDebugEnabled(true);
  hud.setWaterDebugActive(true);
}
hud.setNaturalizeLabel(CONFIG.ENABLE_NATURALIZE);
hud.setDebugViewLabel(debugViewMode, DEBUG_VIEW_LABELS[debugViewMode]);

if (legacyMode || directDiorama) {
  menu.showScreen('hidden');
  hud.setVisible(true);
  if (mode === 'terrain') chunkManager.setOrigin(origin);
  setMode(mode);
  syncControlsEnabled();
} else {
  hud.setVisible(false);
  survivalUi.setVisible(false);
  menu.showScreen('main');
  syncControlsEnabled();
}

let rafId = 0;
let disposed = false;
let prevMs = performance.now();
let elapsed = 0;
let hudAccum = 0;
let smoothedFps = 60;

function afterDraw(cb: () => void): void {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  const poll = () => {
    if (disposed) return;
    if (sync && gl.getSyncParameter(sync, gl.SYNC_STATUS) === gl.UNSIGNALED) {
      rafId = window.setTimeout(poll, 5);
    } else {
      if (sync) gl.deleteSync(sync);
      rafId = window.setTimeout(cb, 80);
    }
  };
  rafId = window.setTimeout(poll, 5);
}

const _forestFogTint = new THREE.Color(0x1f2d21);
const _forestEnv: ForestCollisionEnv = {
  collectTrunks: (px, pz, rad, out) =>
    boundedActive
      ? cellWorld.vegetation.collectNearbyTrunks(px, pz, rad, out)
      : world.vegetation.collectNearbyTrunks(px, pz, rad, out),
  shrubDensityAt: (px, pz) =>
    boundedActive
      ? (cellWorld.vegetation.sampleForestAt(px, pz)?.shrubDensity ?? 0)
      : (world.vegetation.sampleForestAt(px, pz)?.shrubDensity ?? 0),
};
const _boundedSampler = {
  heightAt: (wx: number, wz: number) => cellWorld.heightAt(wx, wz),
  normalAt: (wx: number, wz: number, out?: { x: number; y: number; z: number }) => {
    const n = cellWorld.normalAt(wx, wz);
    if (out) {
      out.x = n.nx;
      out.y = n.ny;
      out.z = n.nz;
    }
    return true;
  },
} as unknown as HeightSampler;

function tick(): void {
  if (disposed) return;
  const now = performance.now();
  const rawFrameMs = now - prevMs;
  const dt = Math.min(0.1, Math.max(0.001, rawFrameMs / 1000));
  prevMs = now;
  elapsed += dt;
  smoothedFps = smoothedFps * 0.9 + (1 / dt) * 0.1;

  if (preview.isActive) {
    if (currentPreviewContainer) {
      const cw = Math.max(160, currentPreviewContainer.clientWidth);
      const ch = Math.max(90, currentPreviewContainer.clientHeight);
      if (renderer.domElement.width !== cw || renderer.domElement.height !== ch) {
        renderer.setSize(cw, ch, true);
      }
    }
    preview.render(renderer, lowRes, post, elapsed);
    if (isSoftwareGl) afterDraw(tick);
    else rafId = requestAnimationFrame(tick);
    return;
  }

  if (!hasActiveWorldSession()) {
    renderer.setRenderTarget(lowRes.target);
    renderer.setClearColor(0x0d0c0a, 1);
    renderer.clear();
    post.setFrameExposure(1.0);
    post.render(renderer, renderer.domElement.width, renderer.domElement.height);
    if (isSoftwareGl) afterDraw(tick);
    else rafId = requestAnimationFrame(tick);
    return;
  }

  const simPaused = menu.isOpen() || (activeGameMode === 'survival' && survivalUi.isInventoryOpen());

  if (interiorActive) {
    if (!loadingOverlay.isActive() && !simPaused) {
      const intCol = interiorScene.getCollision();
      if (intCol) {
        stepPlayerInCaves(
          player,
          controls.input,
          controls.yaw,
          controls.flyMode,
          CONFIG,
          intCol,
          Math.min(0.05, dt),
        );
      }
      if (exitCooldownSec > 0) exitCooldownSec = Math.max(0, exitCooldownSec - dt);
      const exCheck = interiorScene.checkExitTrigger(
        player.x,
        player.y - CONFIG.PLAYER_EYE_HEIGHT_M,
        player.z,
      );
      interiorHintText = exCheck.hint
        ? exCheck.hint.kind === 'secondary'
          ? ' · [EXIT TO HILLSIDE]'
          : ' · [EXIT TO SURFACE]'
        : '';
      if (exCheck.exit && exitCooldownSec <= 0) {
        exitInteriorViaDoor(exCheck.exit.kind);
      }
      if (activeGameMode === 'survival') {
        survival.update(dt, player, controls);
        const ll = worldToLatLon(player.x, player.z, origin);
        survivalUi.setWorldInfo(activeWorldName, ll.lat, ll.lon, player.y, 'CAVERN');
        survivalUi.renderHudNow();
        if (survival.isDead) syncControlsEnabled();
      }
    }
    _playerVec.set(player.x, player.y + (player.bobOffsetY ?? 0), player.z);
    camera.position.copy(_playerVec);
    camera.rotation.y = controls.yaw;
    camera.rotation.x = controls.pitch;
    sharedUniforms.uCameraPos.value.copy(_playerVec);
    lastInteriorStats = interiorScene.update(dt, elapsed, player.x, player.y, player.z, camera);
    audio.update(dt, 0, 0, 9999, 1.0);
    if (player.stepEvent && !loadingOverlay.isActive() && !simPaused) audio.playFootstep('rock', controls.input.run);

    post.setTime(elapsed);
    post.setFrameExposure(1.0 * CONFIG.EXPOSURE_LIFT);
    renderer.setRenderTarget(lowRes.target);
    renderer.clear();
    renderer.render(interiorScene.scene, camera);
    const sceneTris = renderer.info.render.triangles;
    const sceneCalls = renderer.info.render.calls;
    post.render(renderer, renderer.domElement.width, renderer.domElement.height);

    hudAccum += dt;
    if (hudAccum >= 0.25 && lastInteriorStats) {
      hudAccum = 0;
      const st = lastInteriorStats;
      hud.setPerf(
        smoothedFps,
        sceneTris,
        sceneCalls,
        `${lowRes.width}x${lowRes.height}`,
        'CAVE',
        sceneTris > CONFIG.MAX_TRIANGLES_BUDGET || sceneCalls > CONFIG.MAX_DRAW_CALLS_BUDGET,
        `int:${st.chunksBuilt}/${st.chunksTotal}`,
      );
      hud.setStatus(
        `${st.styleLabel} (${st.style}) · seed=${st.seed.toString(16)} · rooms=${st.roomCount} · tris=${sceneTris} · dc=${sceneCalls} · ${smoothedFps.toFixed(0)}fps${interiorHintText} · [J] exit [U] seed [Y] style [L] torch:${st.lanternOn ? 'ON' : 'OFF'}`,
      );
    }
    if (isSoftwareGl) afterDraw(tick);
    else rafId = requestAnimationFrame(tick);
    return;
  }

  let borderFade = 0;
  if (mode === 'terrain') {
    if (boundedActive) {
      if (!loadingOverlay.isActive() && !simPaused) {
        stepPlayer(
          player,
          controls,
          _boundedSampler,
          CONFIG,
          dt,
          undefined,
          _forestEnv,
          cellWorld.getCaveCollision() ?? undefined,
        );
        const cl = cellWorld.clampPlayerToBorder(player.x, player.z);
        player.x = cl.x;
        player.z = cl.z;
        const doorRes = checkDoorTriggers(
          cellWorld.getDoorTriggers(),
          player.x,
          player.y - CONFIG.PLAYER_EYE_HEIGHT_M,
          player.z,
        );
        if (doorRes.hint) {
          worldDoorHintText = ' · [Natural cavern — walk forward to enter]';
        } else {
          worldDoorHintText = '';
        }
        const hit = doorLatch.update(dt, doorRes.triggered);
        if (hit) {
          enterInteriorViaDoor(hit.entranceId, hit.linkedEntranceId);
        }
      }
      hud.setWaiting(false);
    } else if (!simPaused) {
      stepPlayer(player, controls, sampler, CONFIG, dt, undefined, _forestEnv);
      chunkManager.update(player.x, player.z);
      chunkManager.pumpRebuilds(2, 4.0);
      chunkManager.pumpRestyles(1, 8.0);
      hud.setWaiting(player.waitingForTerrain);
      if (perfTracker) {
        perfTracker.recordFrame(rawFrameMs);
        const cs = chunkManager.stats;
        if (cs.loadedChunks > 0 && cs.pendingChunks === 0 && !chunkManager.isWorkPending()) {
          perfTracker.finishIfPending();
        }
      }
    }
  } else if (!simPaused) {
    stepPlayer(player, controls, sampler, CONFIG, dt, 0);
    testScene.update(elapsed);
  }

  _playerVec.set(player.x, player.y + (player.bobOffsetY ?? 0), player.z);
  camera.position.copy(_playerVec);
  camera.rotation.y = controls.yaw;
  camera.rotation.x = controls.pitch;

  if (boundedActive && mode === 'terrain') {
    borderFade = cellWorld.update(player.x, player.z, camera, player.y).borderFadeFactor;
  }

  sharedUniforms.uCameraPos.value.copy(_playerVec);
  sharedUniforms.uTreeLineM.value = CONFIG.TREE_LINE_M;
  sharedUniforms.uBaseElevation.value = boundedActive ? cellWorld.getBaseElevation() : chunkManager.getBaseElevation();
  sharedUniforms.uForestMidRadiusM.value = CONFIG.FOREST_MID_RADIUS_M;

  const wf = world.updateFrame(dt, elapsed, camera, _playerVec, origin, mode === 'terrain');
  const pal = wf.palette;
  const fogScale = Math.max(0.25, CONFIG.FOG_DENSITY);

  // Deep forest interior atmosphere: dim light & closer cozy forest haze under thick canopy
  const groundAtPlayer =
    mode === 'terrain'
      ? (boundedActive ? cellWorld.heightAt(player.x, player.z) : sampler.heightAt(player.x, player.z))
      : null;
  const canopyHeightFade =
    groundAtPlayer !== null ? clamp(1 - (player.y - groundAtPlayer - 10) / 22, 0, 1) : 0;
  const canopyDim =
    mode === 'terrain' && CONFIG.ENABLE_DENSE_FOREST
      ? clamp((wf.forestCover - 0.30) / 0.60, 0, 1) * canopyHeightFade
      : 0;

  fog.color.setHex(pal.fog).lerp(_forestFogTint, canopyDim * 0.42 * (1 - wf.celestial.nightFactor * 0.6));
  const baseFogNear = (mode === 'terrain' ? (boundedActive ? 520 : CONFIG.FOG_START_M) : 14) / fogScale;
  const baseFogFar = (mode === 'terrain' ? (boundedActive ? 2900 : CONFIG.FOG_END_M) : 68) / fogScale;
  fog.near = baseFogNear * (1 - canopyDim * 0.72) * (1 - borderFade * 0.75);
  fog.far = baseFogFar * (1 - canopyDim * 0.48) * (1 - borderFade * 0.72);
  (scene.background as THREE.Color).copy(fog.color);
  hemi.color.setHex(pal.ambientSky);
  hemi.groundColor.setHex(pal.ambientGround);
  hemi.intensity = pal.ambientIntensity * tuningState.ambientScale * (1 - canopyDim * 0.24);
  sun.color.setHex(pal.lightColor);
  sun.intensity = pal.lightIntensity * tuningState.sunScale * (1 - canopyDim * 0.38);

  const caveAtmos = caveAtmosphere.update(
    dt,
    elapsed,
    boundedActive && mode === 'terrain' && Boolean(player.inCave),
    player.caveDepthM ?? 0,
    camera,
    fog,
    scene.background as THREE.Color,
    hemi,
    sun,
    wf.celestial.nightFactor,
  );

  sharedUniforms.uCloudShadowOffset.value.copy(world.sky.getCloudShadowOffset());
  sharedUniforms.uCloudCoverage.value = wf.weather.cloudCoverage;
  sharedUniforms.uCloudShadowsOn.value = CONFIG.ENABLE_CLOUDS && CONFIG.ENABLE_CLOUD_SHADOWS ? 1.0 : 0.0;

  const activeLampAnchors = mode === 'terrain' ? world.getLampAnchors() : [];
  lightPool.update(
    _playerVec,
    world.sky.getSunDirection(),
    activeLampAnchors,
    wf.celestial.lampFactor,
    wf.celestial.nightFactor,
    CONFIG,
  );
  audio.update(dt, wf.weather.windSpeed, wf.celestial.nightFactor, wf.waterDistM, caveAtmos.darkness);

  if (activeGameMode === 'survival' && !menu.isOpen() && !survivalUi.isInventoryOpen()) {
    survival.update(dt, player, controls);
    const ll = worldToLatLon(player.x, player.z, origin);
    survivalUi.setWorldInfo(activeWorldName, ll.lat, ll.lon, player.y, `${wf.clock.formattedDate} ${wf.clock.formattedTime}`);
    survivalUi.renderHudNow();
    if (survival.isDead) syncControlsEnabled();
  }
  if (player.stepEvent) {
    const surf: FootstepSurface =
      mode === 'diorama' ? 'asphalt' : player.inCave || player.slopeDeg > 28 ? 'rock' : 'grass';
    audio.playFootstep(surf, controls.input.run);
  }

  const isLoading =
    mode === 'terrain' &&
    (chunkManager.stats.pendingChunks > 0 ||
      chunkManager.isWorkPending() ||
      now < startupGuardUntilMs ||
      now - lastChunkEventMs < 4000);
  const qChanged = qualityGuard.sample(dt, CONFIG.ENABLE_AUTO_QUALITY && !isSoftwareGl, isLoading);
  if (qChanged) {
    CONFIG.ENABLE_LIFE = qChanged.lifeEnabled;
    CONFIG.CLOUD_DETAIL_LEVEL = qChanged.cloudDetailLevel;
    CONFIG.SHADOW_MODE = qChanged.shadowMode;
    CONFIG.DRAW_RADIUS_CHUNKS = qChanged.drawRadius;
    CONFIG.WATER_QUALITY = qChanged.waterQuality;
    world.sky.setCloudDetailLevel(qChanged.cloudDetailLevel);
    world.setWaterQuality(qChanged.waterQuality);
    world.vegetation.setQualityScale(qChanged.forestDensityScale, qChanged.forestRadiusScale);
    cellWorld.setQualityScale(qChanged.forestDensityScale, qChanged.forestRadiusScale);
    lightPool.configureShadows(CONFIG, isSoftwareGl);
    hud.setShadowModeLabel(CONFIG.SHADOW_MODE);
    const nw = Math.round(CONFIG.INTERNAL_W * qChanged.resScale);
    const nh = Math.round(CONFIG.INTERNAL_H * qChanged.resScale);
    lowRes.resize(nw, nh);
    sharedUniforms.uResolution.value.set(nw, nh);
    post.updateConfig(CONFIG);
    chunkManager.applyConfig(CONFIG);
  }

  post.setTime(elapsed);
  post.setFrameExposure(pal.exposure * CONFIG.EXPOSURE_LIFT);
  renderer.setRenderTarget(lowRes.target);
  renderer.clear();
  renderer.render(scene, camera);
  const sceneTris = renderer.info.render.triangles;
  const sceneCalls = renderer.info.render.calls;
  post.render(renderer, renderer.domElement.width, renderer.domElement.height);

  hudAccum += dt;
  if (hudAccum >= 0.25) {
    hudAccum = 0;
    const over = sceneTris > CONFIG.MAX_TRIANGLES_BUDGET || sceneCalls > CONFIG.MAX_DRAW_CALLS_BUDGET;
    const vc = wf.vegetationCounts;
    const fmtK = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
    const forestTag =
      mode === 'terrain'
        ? (boundedActive
          ? (() => {
              const cs = cellWorld.getStats();
              const cv = cellWorld.getCaveStats();
              const cvTag = cv.drawCalls > 0 || cv.buildQueue > 0 ? ` cv:${fmtK(cv.triangles)}/${cv.drawCalls}` : '';
              return `cells:${cs.visibleCells} hi:${cs.hiResCells} tr:${fmtK(cs.vegInstances)} far:${fmtK(cs.farVegInstances)}${cvTag}`;
            })()
          : `tr:${fmtK(vc.nearTrees)}/${fmtK(vc.midClumps)} wt:${fmtK(world.water.getTriangleCount())}`)
        : undefined;
    hud.setPerf(
      smoothedFps, sceneTris, sceneCalls, `${lowRes.width}x${lowRes.height}`,
      lightPool.getShadowInfo(wf.blobCount, wf.celestial.nightFactor), over, forestTag,
    );
    hud.setClockState(wf.clock);
    tuning.syncReadouts();
    if (mode === 'terrain') {
      const ll = worldToLatLon(player.x, player.z, origin);
      if (boundedActive) {
        const bs = cellWorld.getStats();
        const caveTag = player.inCave
          ? ` · CAVE ${(player.caveDepthM ?? 0).toFixed(0)}m${caveAtmosphere.isLanternOn() ? ' [L]' : ' [L:OFF]'}`
          : '';
        hud.setStatus(
          `${ll.lat.toFixed(5)}, ${ll.lon.toFixed(5)} · ${player.y.toFixed(0)}m · ${bs.visibleCells}/${bs.totalCells} cells (L0:${bs.lod0Cells} L1:${bs.lod1Cells} L2:${bs.lod2Cells})${bs.borderFadeFactor > 0.05 ? ' · BORDER' : ''}${caveTag}${worldDoorHintText}${controls.flyMode ? ' · FLY' : ''}`,
        );
      } else {
        const cs = chunkManager.stats;
        hud.setStatus(
          `${ll.lat.toFixed(5)}, ${ll.lon.toFixed(5)} · ${player.y.toFixed(0)}m · ${cs.loadedChunks} chunks (${cs.pendingChunks} loading)${controls.flyMode ? ' · FLY' : ''}${cs.fallbackUsed ? ' · fallback' : ''}`,
        );
      }
    }
    document.body.dataset.waiting = player.waitingForTerrain ? '1' : '0';
    document.body.dataset.chunks = String(boundedActive ? cellWorld.getStats().visibleCells : chunkManager.stats.loadedChunks);
    document.body.dataset.time = wf.clock.formattedTime;
  }

  if (isSoftwareGl) afterDraw(tick);
  else rafId = requestAnimationFrame(tick);
}

if (isSoftwareGl) afterDraw(tick);
else rafId = requestAnimationFrame(tick);

window.addEventListener('beforeunload', () => {
  disposed = true;
  cancelAnimationFrame(rafId);
  clearTimeout(rafId);
  window.removeEventListener('resize', handleResize);
  window.removeEventListener('pointerdown', unlockAudio);
  window.removeEventListener('keydown', unlockAudio);
  window.removeEventListener('wheel', onSurvivalWheel);
  bakeAbort?.abort();
  controls.dispose(); world.dispose(); lightPool.dispose(); chunkManager.dispose();
  cellWorld.dispose(); preview.dispose(); caveAtmosphere.dispose(); interiorScene.dispose();
  loadingOverlay.dispose();
  survivalUi.dispose(); menu.dispose();
  testScene.dispose(); audio.dispose(); tuning.dispose(); tex.dispose();
  lowRes.dispose(); post.dispose(); hud.dispose(); tileDebug.dispose();
  renderer.dispose();
});
