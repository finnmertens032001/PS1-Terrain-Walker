/**
 * Orchestrates Overpass OSM streaming plus living-world systems:
 * - GameClock, WeatherSystem, SkySystem, Water, Roads, Buildings, Lamps, Vegetation
 * - BlobShadowSystem, BirdFlock, AmbientParticles, MorningMist, ChimneySmoke
 * Keeps src/main.ts tiny and well below the 400-line ceiling.
 */

import * as THREE from 'three';
import type { AppConfig, DayKeyframeConfig } from '../config';
import { tileBoundsWorld, tileKey, tileToLatLon, type TileCoord, type WorldOrigin } from '../core/geo';
import { OverpassClient, type OsmTileStatus } from '../data/overpass';
import { fallbackRegionalBiomeFromLat, type RegionalBiomeId } from '../data/regionalBiome';
import type { DemTile, OsmChunkData, RgbaImage } from '../data/types';
import type { ChunkManager } from '../terrain/chunkManager';
import type { HeightSampler } from '../terrain/heightSampler';
import {
  WorldWaterRegistry,
  buildAreaCarveBody,
  buildRiverCarveBodies,
  buildSeaPolygonsFromOsmCoastlines,
  computeChannelDepthM,
  computeWaterCarveDeltaIndexed,
  createWaterCarveIndex,
  defaultWaterWidthM,
  hashTileKey,
  pointInRingXZ,
  ringLatLonToXZ,
  sampleWaterBedMask,
  vectorizeWaterMaskXZ,
  type ResolvedWaterArea,
  type ResolvedWaterRiver,
  type WaterCarveBody,
  type WaterCarveIndex,
} from '../terrain/waterModel';
import type { FacadeTextureSet } from '../textures/facades';
import type { FoliageTextureSet } from '../textures/foliage';
import type { PropTextureSet } from '../textures/props';
import type { RoadTextureSet } from '../textures/roads';
import type { RoofTextureSet } from '../textures/roofs';
import type { SkyTextureSet } from '../textures/sky';
import type { WallTextureSet } from '../textures/walls';
import type { WaterTextureSet } from '../textures/water';
import { BEACH_TEX_SIZE, buildBeachTextureData } from './beachSystem';
import { BlobShadowSystem, type BlobCaster } from './blobShadows';
import { BuildingSystem, type BuildingAnchor } from './buildings';
import { computeCelestialState, type CelestialState } from './celestial';
import { samplePaletteByElevation } from './dayPalette';
import type { ForestField } from './forestField';
import { LampSystem } from './lamps';
import { BirdFlock } from './life/birds';
import { MorningMist } from './life/mist';
import { AmbientParticles } from './life/particles';
import { ChimneySmoke } from './life/smoke';
import { RoadSystem } from './roads';
import { SkySystem } from './sky';
import { GameClock, type ClockState } from './timeOfDay';
import { VegetationSystem, type VegetationCounts } from './vegetation';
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
  forestCover: number;
  vegetationCounts: VegetationCounts;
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
  private readonly waterRegistry = new WorldWaterRegistry();
  private readonly waterCarveBodies = new Map<string, WaterCarveBody[]>();
  private readonly neighborCarveIndexCache = new Map<string, WaterCarveIndex | null>();
  private readonly waterMaskHashes = new Map<string, number>();
  private readonly carveSigs = new Map<string, string>();
  private readonly lastBeachBiome = new Map<string, RegionalBiomeId>();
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
    this.overpass = new OverpassClient(Math.min(700, cfg.OVERPASS_PAUSE_MS), undefined, 2);
    this.sky = new SkySystem(scene, tex.sky);
    this.water = new WaterSystem(scene, tex.water, cfg.WATER_QUALITY);
    this.roads = new RoadSystem(scene, tex.roads, sampler);
    this.buildings = new BuildingSystem(scene, tex.walls, tex.roofs, tex.facades, sampler);
    this.lamps = new LampSystem(scene, tex.props.rustedMetal, tex.sky.lampGlow);
    this.vegetation = new VegetationSystem(scene, tex.foliage, tex.bark, sampler, cfg);
    this.vegetation.setWaterDetector(this.water.detector);
    this.water.onBoundsChanged((bounds) => this.vegetation.invalidateBounds(bounds, 12));
    this.blobShadows = new BlobShadowSystem(scene, cfg.MAX_BLOB_SHADOWS);
    this.birds = new BirdFlock(scene, cfg.MAX_BIRDS);
    this.particles = new AmbientParticles(scene, cfg.MAX_PARTICLES);
    this.mist = new MorningMist(scene);
    this.smoke = new ChimneySmoke(scene);

    this.chunkManager.setRiverCarveProvider((key) => {
      if (!this.cfg.ENABLE_WATER_CARVING || !this.cfg.ENABLE_RIVER_CARVING) return undefined;
      const idx = this.getNeighborCarveIndex(key);
      if (!idx) return undefined;
      return (wx, wz, baseH) => computeWaterCarveDeltaIndexed(wx, wz, baseH ?? 0, idx);
    });

    this.chunkManager.onChunkDisposed((key) => {
      this.waterCarveBodies.delete(key);
      this.invalidateCarveIndexAround(key);
      this.waterMaskHashes.delete(key);
      this.carveSigs.delete(key);
      this.lastBeachBiome.delete(key);
      this.water.removeChunk(key);
      this.roads.removeChunk(key);
      this.buildings.removeChunk(key);
      this.lamps.removeChunk(key);
      this.vegetation.removeChunk(key);
      this.vegetation.removeBeachMask(key);
    });
  }

  setTerrainMode(isTerrain: boolean): void {
    this.water.setVisible(isTerrain && this.cfg.ENABLE_WATER_3D);
    this.roads.setVisible(isTerrain);
    this.buildings.setVisible(isTerrain);
    this.lamps.setVisible(isTerrain);
    this.vegetation.setVisible(isTerrain);
    this.mist.update(0, false, 90, 12, 0, [], this.weather.getState());
    this.smoke.update(0, false, 12, 6, [], this.weather.getState());
  }

  setWaterVisible(isTerrain: boolean): void {
    this.water.setVisible(isTerrain && this.cfg.ENABLE_WATER_3D);
  }

  setWaterQuality(q: 0 | 1 | 2): void {
    this.water.setQuality(q);
  }

  resetForOrigin(): void {
    this.originVersion += 1;
    this.overpass.clearPending();
    this.osmCache.clear();
    this.waterRegistry.clear();
    this.waterCarveBodies.clear();
    this.neighborCarveIndexCache.clear();
    this.waterMaskHashes.clear();
    this.carveSigs.clear();
    this.lastBeachBiome.clear();
    this.water.clear();
    this.roads.clear();
    this.buildings.clear();
    this.lamps.clear();
    this.vegetation.clear();
  }

  onOsmStatusChange(cb: (key: string, status: OsmTileStatus) => void): void {
    this.overpass.onStatusChange(cb);
  }

  getOsmStatus(key: string): OsmTileStatus | undefined {
    return this.overpass.getStatus(key);
  }

  applyOsmVisibilityFlags(): void {
    const origin = this.chunkManager.getOrigin();
    if (!origin) return;
    for (const [key, osm] of this.osmCache.entries()) {
      const cd = this.chunkManager.getChunkData(key);
      if (!cd) continue;
      const { lampAnchors } = this.roads.setChunkData(key, osm, origin, this.cfg.ENABLE_OSM_ROADS_3D);
      if (this.cfg.ENABLE_OSM_ROADS_3D) this.lamps.setChunkLamps(key, lampAnchors);
      else this.lamps.removeChunk(key);

      if (this.cfg.ENABLE_OSM_BUILDINGS_3D) this.buildings.setChunkData(key, osm, origin);
      else this.buildings.removeChunk(key);
    }
    this.chunkManager.refreshForestFields();
  }

  applyForestConfig(): void {
    this.vegetation.applyConfig(this.cfg);
    this.chunkManager.refreshForestFields();
  }

  onChunkReady(
    key: string,
    tile: TileCoord,
    activeImage: RgbaImage,
    _mask: Uint8Array | null = null,
    forestField?: ForestField,
    waterMask: Uint8Array | null = null,
    dem?: DemTile,
  ): void {
    const origin = this.chunkManager.getOrigin();
    if (!origin) return;
    if (forestField) {
      const b = tileBoundsWorld(tile, origin);
      this.vegetation.setChunkField(key, b.minX, b.minZ, b.sizeM, forestField);
    }

    const cached = this.osmCache.get(key);
    if (cached) {
      this.applyOsmToChunk(key, tile, origin, cached, waterMask, dem);
      return;
    }

    // Immediate imagery-derived water fallback before OSM arrives
    if (waterMask) {
      this.rebuildChunkWater(key, tile, origin, undefined, waterMask, dem);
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
        const cd = this.chunkManager.getChunkData(key);
        this.applyOsmToChunk(key, tile, origin, osm, cd?.waterMask ?? waterMask, cd?.dem ?? dem);
      })
      .catch((err) => {
        console.warn(`[WorldManager] OSM fetch exhausted for ${key}:`, err);
      });
  }

  onChunkTextureUpdated(
    key: string,
    tile: TileCoord,
    _activeImage: RgbaImage,
    _mask: Uint8Array | null = null,
    forestField?: ForestField,
    waterMask: Uint8Array | null = null,
    dem?: DemTile,
  ): void {
    const origin = this.chunkManager.getOrigin();
    if (!origin) return;
    if (forestField) {
      const b = tileBoundsWorld(tile, origin);
      this.vegetation.setChunkField(key, b.minX, b.minZ, b.sizeM, forestField);
    }
    if (waterMask) {
      const mHash = this.hashWaterMask(waterMask);
      const prevHash = this.waterMaskHashes.get(key);
      if (prevHash !== mHash || !this.waterCarveBodies.has(key)) {
        this.rebuildChunkWater(key, tile, origin, this.osmCache.get(key), waterMask, dem);
      } else {
        const cd = this.chunkManager.getChunkData(key);
        if (cd && this.lastBeachBiome.get(key) !== cd.regionalBiome) {
          this.updateChunkBeach(key, tile, origin);
        }
      }
    } else {
      const cd = this.chunkManager.getChunkData(key);
      if (cd && this.waterCarveBodies.has(key) && this.lastBeachBiome.get(key) !== cd.regionalBiome) {
        this.updateChunkBeach(key, tile, origin);
      }
    }
  }

  private hashWaterMask(mask: Uint8Array | null): number {
    if (!mask || mask.length === 0) return 0;
    let h = 2166136261;
    const step = Math.max(1, Math.floor(mask.length / 512));
    for (let i = 0; i < mask.length; i += step) {
      h ^= mask[i];
      h = Math.imul(h, 16777619);
    }
    return (h ^ mask.length) >>> 0;
  }

  private invalidateCarveIndexAround(key: string): void {
    const parts = key.split('/');
    if (parts.length !== 3) {
      this.neighborCarveIndexCache.delete(key);
      return;
    }
    const z = Number(parts[0]);
    const tx = Number(parts[1]);
    const ty = Number(parts[2]);
    const maxTiles = Math.pow(2, z);
    for (let dy = -1; dy <= 1; dy++) {
      const ny = ty + dy;
      if (ny < 0 || ny >= maxTiles) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const nx = ((tx + dx) % maxTiles + maxTiles) % maxTiles;
        this.neighborCarveIndexCache.delete(tileKey(z, nx, ny));
      }
    }
  }

  private getNeighborCarveIndex(key: string): WaterCarveIndex | null {
    if (this.neighborCarveIndexCache.has(key)) {
      return this.neighborCarveIndexCache.get(key)!;
    }
    const combined = this.collectNeighborCarveBodies(key);
    const idx = combined.length > 0 ? createWaterCarveIndex(combined, 16) : null;
    this.neighborCarveIndexCache.set(key, idx);
    return idx;
  }

  private collectNeighborCarveBodies(key: string): WaterCarveBody[] {
    const parts = key.split('/');
    if (parts.length !== 3) return [];
    const z = Number(parts[0]);
    const tx = Number(parts[1]);
    const ty = Number(parts[2]);
    const maxTiles = Math.pow(2, z);
    const combined: WaterCarveBody[] = [];
    for (let dy = -1; dy <= 1; dy++) {
      const ny = ty + dy;
      if (ny < 0 || ny >= maxTiles) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const nx = ((tx + dx) % maxTiles + maxTiles) % maxTiles;
        const list = this.waterCarveBodies.get(tileKey(z, nx, ny));
        if (list && list.length > 0) combined.push(...list);
      }
    }
    return combined;
  }

  private updateChunkBeach(key: string, tile: TileCoord, origin: WorldOrigin): void {
    const carveIdx = this.getNeighborCarveIndex(key);
    const b = tileBoundsWorld(tile, origin);
    if (!carveIdx || carveIdx.bodies.length === 0) {
      this.lastBeachBiome.delete(key);
      this.chunkManager.updateChunkBeach(key, null);
      this.vegetation.removeBeachMask(key);
      return;
    }
    const cd = this.chunkManager.getChunkData(key);
    const centerLat = tileToLatLon(tile.x + 0.5, tile.y + 0.5, tile.z).lat;
    const regionalBiome = cd?.regionalBiome ?? fallbackRegionalBiomeFromLat(centerLat).biome;
    const month = this.clock.getState().date.getMonth();
    const beachData = buildBeachTextureData({
      bodies: carveIdx.bodies,
      minX: b.minX,
      minZ: b.minZ,
      sizeM: b.sizeM,
      sampleBaseH: (wx, wz) => this.samplePreCarveHeight(wx, wz),
      sampleSlopeDeg: (wx, wz) => this.chunkManager.sampleBaseSlopeDegAt(wx, wz),
      regionalBiome,
      latitude: centerLat,
      treeLineM: this.cfg.TREE_LINE_M,
      month,
      texSize: BEACH_TEX_SIZE,
      carveIndex: carveIdx,
    });
    this.lastBeachBiome.set(key, regionalBiome);
    this.chunkManager.updateChunkBeach(key, beachData);
    this.vegetation.setBeachMask(key, b.minX, b.minZ, b.sizeM, beachData, BEACH_TEX_SIZE);
  }

  private samplePreCarveHeight(wx: number, wz: number): number {
    const base = this.chunkManager.sampleBaseElevationAt(wx, wz);
    if (base !== null) return base;
    return this.sampler.heightAt(wx, wz) ?? this.chunkManager.getBaseElevation();
  }

  private rebuildChunkWater(
    key: string,
    tile: TileCoord,
    origin: WorldOrigin,
    osm: OsmChunkData | undefined,
    waterMask: Uint8Array | null,
    dem?: DemTile,
  ): void {
    const b = tileBoundsWorld(tile, origin);
    const bounds = { minX: b.minX, minZ: b.minZ, maxX: b.minX + b.sizeM, maxZ: b.minZ + b.sizeM };
    const areas: ResolvedWaterArea[] = [];
    const rivers: ResolvedWaterRiver[] = [];
    const carveBodies: WaterCarveBody[] = [];

    const sampleH = (wx: number, wz: number) => this.samplePreCarveHeight(wx, wz);

    // 1. OSM water features (ways & multipolygon relations)
    if (osm) {
      for (const w of osm.water) {
        if (w.isArea && w.points.length >= 4) {
          const outer = ringLatLonToXZ(w.points, origin);
          const inners = (w.innerPolygons ?? []).map((r) => ringLatLonToXZ(r, origin));
          const shoreHeights: number[] = [];
          const step = Math.max(1, Math.floor(outer.length / 40));
          for (let i = 0; i < outer.length; i += step) {
            shoreHeights.push(sampleH(outer[i].x, outer[i].z));
          }
          const waterY = this.waterRegistry.resolveLakeLevel(w.id, w.kind, shoreHeights);
          const area: ResolvedWaterArea = { id: w.id, kind: w.kind, waterY, outer, inners };
          areas.push(area);
          carveBodies.push(buildAreaCarveBody(area));
        } else if (!w.isArea && w.points.length >= 2) {
          const rawPts = ringLatLonToXZ(w.points, origin);
          const prof = this.waterRegistry.resolveRiverProfile(w.id, rawPts, sampleH);
          const widthM = defaultWaterWidthM(w.kind, w.widthM);
          const halfWidthM = widthM * 0.5;
          const depthM = Math.min(this.cfg.RIVER_CARVE_DEPTH_M * 1.35, computeChannelDepthM(widthM));
          const river: ResolvedWaterRiver = {
            id: w.id,
            kind: w.kind,
            pts: prof.pts,
            ys: prof.ys,
            halfWidthM,
            depthM,
          };
          rivers.push(river);
          carveBodies.push(...buildRiverCarveBodies(river));
        }
      }

      // 2. Sea polygons from OSM coastlines (land LEFT, water RIGHT)
      if (osm.coastlines && osm.coastlines.length > 0) {
        const sea = buildSeaPolygonsFromOsmCoastlines(osm.coastlines, bounds, origin, hashTileKey(key));
        for (let i = 0; i < sea.worldPolys.length; i++) {
          const sp = sea.worldPolys[i];
          const f = sea.features[i];
          const waterY = this.waterRegistry.resolveLakeLevel(f.id, 'sea', [0]);
          const area: ResolvedWaterArea = { id: f.id, kind: 'sea', waterY, outer: sp.outer, inners: sp.inners };
          areas.push(area);
          carveBodies.push(buildAreaCarveBody(area));
        }
      }
    }

    // 3. Imagery-derived water polygons where OSM has no water (and DEM<=0 coastal water)
    const activeDem = dem ?? this.chunkManager.getChunkData(key)?.dem;
    const rawW = activeDem?.width ?? 64;
    if (waterMask && waterMask.length > 0) {
      const mSize = Math.round(Math.sqrt(waterMask.length));
      if (mSize * mSize === waterMask.length) {
        let osmWaterMask: Uint8Array | null = null;
        if (areas.length > 0 || rivers.length > 0) {
          osmWaterMask = new Uint8Array(mSize * mSize);
          const areaBoxes = areas.map((a) => {
            let ax0 = Infinity, ax1 = -Infinity, az0 = Infinity, az1 = -Infinity;
            for (const p of a.outer) {
              if (p.x < ax0) ax0 = p.x;
              if (p.x > ax1) ax1 = p.x;
              if (p.z < az0) az0 = p.z;
              if (p.z > az1) az1 = p.z;
            }
            return { a, ax0, ax1, az0, az1 };
          });
          // Mark pixels already covered by OSM water so imagery vectorization only fills gaps
          for (let py = 0; py < mSize; py += 2) {
            const wz = b.minZ + ((py + 0.5) / mSize) * b.sizeM;
            for (let px = 0; px < mSize; px += 2) {
              const wx = b.minX + ((px + 0.5) / mSize) * b.sizeM;
              let covered = false;
              for (let ai = 0; ai < areaBoxes.length; ai++) {
                const ab = areaBoxes[ai];
                if (wx < ab.ax0 || wx > ab.ax1 || wz < ab.az0 || wz > ab.az1) continue;
                if (pointInRingXZ(wx, wz, ab.a.outer)) {
                  covered = true;
                  break;
                }
              }
              if (covered) {
                for (let dy = 0; dy < 2 && py + dy < mSize; dy++) {
                  for (let dx = 0; dx < 2 && px + dx < mSize; dx++) {
                    osmWaterMask[(py + dy) * mSize + (px + dx)] = 1;
                  }
                }
              }
            }
          }
        }

        const vecPolys = vectorizeWaterMaskXZ(waterMask, mSize, mSize, bounds, osmWaterMask, 36, 720);
        const keyHash = hashTileKey(key);
        for (let i = 0; i < vecPolys.length; i++) {
          const outer = vecPolys[i];
          const shoreHeights: number[] = [];
          let lowElevCount = 0;
          const step = Math.max(1, Math.floor(outer.length / 24));
          for (let k = 0; k < outer.length; k += step) {
            const h = sampleH(outer[k].x, outer[k].z);
            shoreHeights.push(h);
            if (h <= 0.3) lowElevCount++;
          }
          const isSea = rawW > 0 && lowElevCount >= Math.max(2, Math.floor(shoreHeights.length * 0.6));
          const kind = isSea ? 'sea' : 'imagery';
          const id = -2_000_000 - keyHash * 32 - i;
          const waterY = this.waterRegistry.resolveLakeLevel(id, kind, shoreHeights);
          const area: ResolvedWaterArea = { id, kind, waterY, outer, inners: [] };
          areas.push(area);
          carveBodies.push(buildAreaCarveBody(area));
        }
      }
    }

    const prevCount = this.waterCarveBodies.get(key)?.length ?? 0;
    this.waterMaskHashes.set(key, this.hashWaterMask(waterMask));
    this.waterCarveBodies.set(key, carveBodies);
    this.invalidateCarveIndexAround(key);

    const carveIdx = this.getNeighborCarveIndex(key);
    const carveSig = carveIdx
      ? `${carveBodies.length}|${areas.length}|${rivers.length}|${Math.round(carveIdx.minX)}:${Math.round(carveIdx.maxX)}:${Math.round(carveIdx.minZ)}:${Math.round(carveIdx.maxZ)}`
      : 'empty';
    const prevSig = this.carveSigs.get(key);
    this.carveSigs.set(key, carveSig);

    const bedMask = sampleWaterBedMask(carveBodies, b.minX, b.minZ, b.sizeM, sampleH, 64, carveIdx ?? undefined);
    this.chunkManager.updateChunkWaterBed(key, bedMask);

    this.updateChunkBeach(key, tile, origin);
    this.water.setChunkResolved(key, areas, rivers);

    if (
      this.cfg.ENABLE_WATER_CARVING &&
      this.cfg.ENABLE_RIVER_CARVING &&
      carveSig !== prevSig &&
      (carveBodies.length > 0 || prevCount > 0)
    ) {
      const borderPad = 4;
      const bodyMinX = carveIdx ? carveIdx.minX : Infinity;
      const bodyMaxX = carveIdx ? carveIdx.maxX : -Infinity;
      const bodyMinZ = carveIdx ? carveIdx.minZ : Infinity;
      const bodyMaxZ = carveIdx ? carveIdx.maxZ : -Infinity;
      this.chunkManager.scheduleChunkAndNeighborsRebuild(key, (dx, dy) => {
        if (!carveIdx) return true;
        const nMinX = b.minX + dx * b.sizeM - borderPad;
        const nMaxX = nMinX + b.sizeM + borderPad * 2;
        const nMinZ = b.minZ + dy * b.sizeM - borderPad;
        const nMaxZ = nMinZ + b.sizeM + borderPad * 2;
        return bodyMaxX >= nMinX && bodyMinX <= nMaxX && bodyMaxZ >= nMinZ && bodyMinZ <= nMaxZ;
      });
    }
  }

  private applyOsmToChunk(
    key: string,
    tile: TileCoord,
    origin: WorldOrigin,
    osm: OsmChunkData,
    waterMask: Uint8Array | null = null,
    dem?: DemTile,
  ): void {
    this.rebuildChunkWater(key, tile, origin, osm, waterMask, dem);

    const { lampAnchors } = this.roads.setChunkData(key, osm, origin, this.cfg.ENABLE_OSM_ROADS_3D);
    if (this.cfg.ENABLE_OSM_ROADS_3D) this.lamps.setChunkLamps(key, lampAnchors);
    else this.lamps.removeChunk(key);

    if (this.cfg.ENABLE_OSM_BUILDINGS_3D) this.buildings.setChunkData(key, osm, origin);
    else this.buildings.removeChunk(key);

    // Re-run naturalize & recompute forest field with OSM vectors
    this.chunkManager.applyOsmData(key, osm);
  }

  updateFrame(
    dt: number,
    elapsed: number,
    camera: THREE.Camera,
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
    this.vegetation.update(elapsed, weather, camera, cameraPos, isTerrain);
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
      if (this.cfg.ENABLE_OSM_BUILDINGS_3D && this.bldScratch.length === 0) {
        this.buildings.collectNearbyAnchors(cameraPos.x, cameraPos.z, 280, 12, this.bldScratch);
      }
      this.smoke.update(
        elapsed,
        this.cfg.ENABLE_CHIMNEY_SMOKE && this.cfg.ENABLE_OSM_BUILDINGS_3D,
        clock.hour,
        clock.date.getMonth(),
        this.bldScratch,
        weather,
      );
    } else {
      this.mist.update(elapsed, false, 90, 12, pal.fog, [], weather);
      this.smoke.update(elapsed, false, 12, 6, [], weather);
    }

    const waterDistM = isTerrain ? this.water.getNearbyWaterDistance(cameraPos.x, cameraPos.z) : Infinity;
    const fSample = isTerrain && this.cfg.ENABLE_DENSE_FOREST
      ? this.vegetation.sampleForestAt(cameraPos.x, cameraPos.z)
      : null;
    const forestCover = fSample ? fSample.density : 0;
    const vegetationCounts = this.vegetation.getCounts();
    return { clock, celestial: cel, palette: pal, weather, blobCount, waterDistM, forestCover, vegetationCounts };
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
