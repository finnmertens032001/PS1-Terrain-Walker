/**
 * Orchestrates Overpass OSM streaming plus living-world systems:
 * - GameClock, WeatherSystem, SkySystem, Water, Roads, Buildings, Lamps, Vegetation
 * - BlobShadowSystem, BirdFlock, AmbientParticles, MorningMist, ChimneySmoke
 * Keeps src/main.ts tiny and well below the 400-line ceiling.
 */

import * as THREE from 'three';
import type { AppConfig, DayKeyframeConfig } from '../config';
import { tileBoundsWorld, tileKey, tileToLatLon, type TileCoord, type WorldOrigin } from '../core/geo';
import { OverpassClient } from '../data/overpass';
import type { OsmChunkData, RgbaImage } from '../data/types';
import type { ChunkManager } from '../terrain/chunkManager';
import type { HeightSampler } from '../terrain/heightSampler';
import { computeRiverCarveDepth, extractRiverSegments, type RiverCarveSeg } from '../terrain/riverCarve';
import type { FacadeTextureSet } from '../textures/facades';
import type { FoliageTextureSet } from '../textures/foliage';
import type { PropTextureSet } from '../textures/props';
import type { RoadTextureSet } from '../textures/roads';
import type { RoofTextureSet } from '../textures/roofs';
import type { SkyTextureSet } from '../textures/sky';
import type { WallTextureSet } from '../textures/walls';
import type { WaterTextureSet } from '../textures/water';
import { BlobShadowSystem, type BlobCaster } from './blobShadows';
import { BuildingSystem, type BuildingAnchor } from './buildings';
import { computeCelestialState, type CelestialState } from './celestial';
import { samplePaletteByElevation } from './dayPalette';
import { LampSystem } from './lamps';
import { BirdFlock } from './life/birds';
import { MorningMist } from './life/mist';
import { AmbientParticles } from './life/particles';
import { ChimneySmoke } from './life/smoke';
import { RoadSystem } from './roads';
import { SkySystem } from './sky';
import { GameClock, type ClockState } from './timeOfDay';
import { VegetationSystem } from './vegetation';
import { WaterSystem } from './water';
import { WeatherSystem, type WeatherState } from './weather';

export interface WorldTextures {
  sky: SkyTextureSet;
  water: WaterTextureSet;
  roads: RoadTextureSet;
  walls: WallTextureSet;
  roofs: RoofTextureSet;
  facades: FacadeTextureSet;
  props: PropTextureSet;
  foliage: FoliageTextureSet;
  bark: THREE.CanvasTexture;
}

export interface WorldFrameState {
  clock: ClockState;
  celestial: CelestialState;
  palette: DayKeyframeConfig;
  weather: WeatherState;
  blobCount: number;
  waterDistM: number;
}

export class WorldManager {
  readonly clock: GameClock;
  readonly weather: WeatherSystem;
  readonly sky: SkySystem;
  readonly water: WaterSystem;
  readonly roads: RoadSystem;
  readonly buildings: BuildingSystem;
  readonly lamps: LampSystem;
  readonly vegetation: VegetationSystem;
  readonly blobShadows: BlobShadowSystem;
  private readonly birds: BirdFlock;
  private readonly particles: AmbientParticles;
  private readonly mist: MorningMist;
  private readonly smoke: ChimneySmoke;
  private readonly overpass: OverpassClient;
  private readonly osmCache = new Map<string, OsmChunkData>();
  private readonly riverSegs = new Map<string, RiverCarveSeg[]>();
  private readonly chunkManager: ChunkManager;
  private readonly sampler: HeightSampler;
  private readonly cfg: AppConfig;
  private readonly anchorsScratch: THREE.Vector3[] = [];
  private readonly castersScratch: BlobCaster[] = [];
  private readonly bldScratch: BuildingAnchor[] = [];
  private readonly waterScratch: Array<{ x: number; y: number; z: number }> = [];
  private originVersion = 0;

  constructor(
    scene: THREE.Scene,
    chunkManager: ChunkManager,
    sampler: HeightSampler,
    tex: WorldTextures,
    cfg: AppConfig,
  ) {
    this.chunkManager = chunkManager;
    this.sampler = sampler;
    this.cfg = cfg;
    this.clock = new GameClock(cfg.DEFAULT_START_HOUR, new Date(), cfg.DEFAULT_TIME_SCALE_INDEX);
    this.weather = new WeatherSystem(cfg.CLOUD_COVERAGE);
    this.overpass = new OverpassClient(cfg.OVERPASS_PAUSE_MS);
    this.sky = new SkySystem(scene, tex.sky);
    this.water = new WaterSystem(scene, tex.water, sampler);
    this.roads = new RoadSystem(scene, tex.roads, sampler);
    this.buildings = new BuildingSystem(scene, tex.walls, tex.roofs, tex.facades, sampler);
    this.lamps = new LampSystem(scene, tex.props.rustedMetal, tex.sky.lampGlow);
    this.vegetation = new VegetationSystem(scene, tex.foliage, tex.bark, sampler);
    this.blobShadows = new BlobShadowSystem(scene, cfg.MAX_BLOB_SHADOWS);
    this.birds = new BirdFlock(scene, cfg.MAX_BIRDS);
    this.particles = new AmbientParticles(scene, cfg.MAX_PARTICLES);
    this.mist = new MorningMist(scene);
    this.smoke = new ChimneySmoke(scene);

    this.chunkManager.setRiverCarveProvider((key) => {
      if (!this.cfg.ENABLE_RIVER_CARVING) return undefined;
      const parts = key.split('/');
      if (parts.length !== 3) return undefined;
      const z = Number(parts[0]);
      const tx = Number(parts[1]);
      const ty = Number(parts[2]);
      const maxTiles = Math.pow(2, z);
      const combined: RiverCarveSeg[] = [];
      for (let dy = -1; dy <= 1; dy++) {
        const ny = ty + dy;
        if (ny < 0 || ny >= maxTiles) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = ((tx + dx) % maxTiles + maxTiles) % maxTiles;
          const segs = this.riverSegs.get(tileKey(z, nx, ny));
          if (segs && segs.length > 0) combined.push(...segs);
        }
      }
      if (combined.length === 0) return undefined;
      const depth = this.cfg.RIVER_CARVE_DEPTH_M;
      return (wx, wz) => computeRiverCarveDepth(wx, wz, combined, depth);
    });

    this.chunkManager.onChunkDisposed((key) => {
      this.water.removeChunk(key);
      this.roads.removeChunk(key);
      this.buildings.removeChunk(key);
      this.lamps.removeChunk(key);
      this.vegetation.removeChunk(key);
    });
  }

  setTerrainMode(isTerrain: boolean): void {
    this.water.setVisible(isTerrain);
    this.roads.setVisible(isTerrain);
    this.buildings.setVisible(isTerrain);
    this.lamps.setVisible(isTerrain);
    this.vegetation.setVisible(isTerrain);
    this.mist.update(0, false, 90, 12, 0, [], this.weather.getState());
    this.smoke.update(0, false, 12, 6, [], this.weather.getState());
  }

  resetForOrigin(): void {
    this.originVersion += 1;
    this.overpass.clearPending();
    this.osmCache.clear();
    this.riverSegs.clear();
    this.water.clear();
    this.roads.clear();
    this.buildings.clear();
    this.lamps.clear();
    this.vegetation.clear();
  }

  onChunkReady(key: string, tile: TileCoord, satRaw: RgbaImage): void {
    const origin = this.chunkManager.getOrigin();
    if (!origin) return;
    this.vegetation.populateChunk(key, tile, origin, satRaw, this.chunkManager.getBaseElevation(), this.cfg.TREE_LINE_M);

    const cached = this.osmCache.get(key);
    if (cached) {
      this.applyOsmToChunk(key, tile, origin, cached, satRaw);
      return;
    }

    const nw = tileToLatLon(tile.x, tile.y, tile.z);
    const se = tileToLatLon(tile.x + 1, tile.y + 1, tile.z);
    const b = tileBoundsWorld(tile, origin);
    const priority = Math.hypot(b.minX + b.sizeM * 0.5, b.minZ + b.sizeM * 0.5);
    const ver = this.originVersion;

    this.overpass
      .requestChunk(key, { north: nw.lat, south: se.lat, west: nw.lon, east: se.lon }, priority)
      .then((osm) => {
        if (ver !== this.originVersion) return;
        this.osmCache.set(key, osm);
        this.applyOsmToChunk(key, tile, origin, osm, satRaw);
      })
      .catch(() => {
        // Non-fatal: terrain & vegetation continue cleanly without OSM
      });
  }

  private applyOsmToChunk(
    key: string,
    tile: TileCoord,
    origin: WorldOrigin,
    osm: OsmChunkData,
    satRaw: RgbaImage,
  ): void {
    const segs = extractRiverSegments(osm, origin);
    this.riverSegs.set(key, segs);
    if (this.cfg.ENABLE_RIVER_CARVING && segs.length > 0) this.chunkManager.rebuildChunkAndNeighbors(key);

    this.water.setChunkData(key, osm, origin);
    const { lampAnchors } = this.roads.setChunkData(key, osm, origin);
    this.buildings.setChunkData(key, osm, origin);
    this.lamps.setChunkLamps(key, lampAnchors);

    this.vegetation.setExclusionsFromOsm(key, osm, origin);
    this.vegetation.populateChunk(key, tile, origin, satRaw, this.chunkManager.getBaseElevation(), this.cfg.TREE_LINE_M);
  }

  updateFrame(
    dt: number,
    elapsed: number,
    cameraPos: THREE.Vector3,
    origin: WorldOrigin,
    isTerrain: boolean,
  ): WorldFrameState {
    this.clock.update(dt);
    const clock = this.clock.getState();
    const weather = this.weather.update(dt);
    const cel = computeCelestialState(origin.lat, origin.lon, clock.date, clock.hour, this.cfg.LAMP_ON_ELEVATION_DEG);
    const pal = samplePaletteByElevation(cel.sunElevationDeg, this.cfg.DAY_KEYFRAMES);

    this.sky.update(dt, elapsed, cameraPos, pal, cel, weather, this.cfg);
    this.water.update(dt, elapsed, pal, cel, weather);
    this.vegetation.update(elapsed, weather);
    this.vegetation.setCastShadows(this.cfg.SHADOW_MODE === 'REAL');
    this.buildings.setNightFactor(cel.lampFactor);
    this.lamps.setNightFactor(cel.lampFactor);

    // Blob shadows under nearby trees, buildings, and player when in BLOB mode
    let blobCount = 0;
    if (this.cfg.SHADOW_MODE === 'BLOB') {
      this.castersScratch.length = 0;
      this.bldScratch.length = 0;
      if (isTerrain) {
        this.vegetation.collectNearbyCasters(cameraPos.x, cameraPos.z, 95, this.cfg.MAX_BLOB_SHADOWS, this.castersScratch);
        this.buildings.collectNearbyAnchors(cameraPos.x, cameraPos.z, 120, 12, this.bldScratch);
        for (const b of this.bldScratch) {
          this.castersScratch.push({ x: b.x, y: b.groundY, z: b.z, radius: b.radius * 0.9 });
        }
        const nTmp = { x: 0, y: 1, z: 0 };
        for (const c of this.castersScratch) {
          if (this.sampler.normalAt(c.x, c.z, nTmp)) {
            c.nx = nTmp.x;
            c.ny = nTmp.y;
            c.nz = nTmp.z;
          }
        }
      }
      const gY = isTerrain ? (this.sampler.heightAt(cameraPos.x, cameraPos.z) ?? cameraPos.y - this.cfg.PLAYER_EYE_HEIGHT_M) : 0;
      blobCount = this.blobShadows.update(
        true,
        { x: cameraPos.x, y: gY, z: cameraPos.z },
        this.castersScratch,
        this.sky.getSunDirection(),
        cel.nightFactor,
      );
    } else {
      this.blobShadows.update(false, null, [], this.sky.getSunDirection(), cel.nightFactor);
    }

    // Living world details (birds/bats, pollen/butterflies/fireflies, dawn mist, chimney smoke)
    const lifeOn = this.cfg.ENABLE_LIFE;
    this.birds.update(dt, elapsed, lifeOn && this.cfg.ENABLE_BIRDS, cameraPos, cel.sunElevationDeg, weather);
    this.particles.update(dt, elapsed, lifeOn && this.cfg.ENABLE_PARTICLES, cameraPos, cel.nightFactor, weather);
    if (isTerrain && lifeOn) {
      this.water.collectSamplePoints(this.waterScratch, 64);
      this.mist.update(elapsed, this.cfg.ENABLE_MORNING_MIST, cel.sunElevationDeg, clock.hour, pal.fog, this.waterScratch, weather);
      if (this.bldScratch.length === 0) {
        this.buildings.collectNearbyAnchors(cameraPos.x, cameraPos.z, 280, 12, this.bldScratch);
      }
      this.smoke.update(elapsed, this.cfg.ENABLE_CHIMNEY_SMOKE, clock.hour, clock.date.getMonth(), this.bldScratch, weather);
    } else {
      this.mist.update(elapsed, false, 90, 12, pal.fog, [], weather);
      this.smoke.update(elapsed, false, 12, 6, [], weather);
    }

    const waterDistM = isTerrain ? this.water.getNearbyWaterDistance(cameraPos.x, cameraPos.z) : Infinity;
    return { clock, celestial: cel, palette: pal, weather, blobCount, waterDistM };
  }

  getLampAnchors(): ReadonlyArray<THREE.Vector3> {
    this.lamps.collectAnchors(this.anchorsScratch);
    return this.anchorsScratch;
  }

  dispose(): void {
    this.overpass.clearPending();
    this.sky.dispose();
    this.water.dispose();
    this.roads.dispose();
    this.buildings.dispose();
    this.lamps.dispose();
    this.vegetation.dispose();
    this.blobShadows.dispose();
    this.birds.dispose();
    this.particles.dispose();
    this.mist.dispose();
    this.smoke.dispose();
  }
}
