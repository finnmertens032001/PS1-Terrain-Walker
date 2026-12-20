/**
 * Streams zoom-13 terrain chunks around the player with:
 * - Nearest-first concurrency-limited fetches
 * - Low-priority 4x4 z15 child imagery upgrade stitched into 1024x1024 (~3 m/px)
 * - LRU tile cache (DEM + z13 raw + z15 child tiles + naturalized results)
 * - Off-main-thread Web Worker naturalization with main-thread yielded fallback
 * - 3 LOD levels with hysteresis and stitched borders (no cracks)
 */

import * as THREE from 'three';
import type { AppConfig } from '../config';
import type { TileCoord, WorldOrigin } from '../core/geo';
import { tileBoundsWorld, tileKey } from '../core/geo';
import { LruCache } from '../data/cache';
import { createFallbackDemTile, fetchDemTile } from '../data/elevation';
import { PriorityFetchQueue } from '../data/fetcher';
import {
  childTilesFor,
  createBrowserImageDecoder,
  createFallbackImageryTile,
  fetchImageryTile,
  stitchTileGrid,
} from '../data/imagery';
import {
  naturalizeSatelliteBuffer,
  type NaturalizeOptions,
  type NaturalizeResult,
  type NaturalizeStats,
} from '../data/naturalize';
import type { NaturalizeWorkerRequest, NaturalizeWorkerResponse } from '../data/naturalizeWorker';
import { stylizeSatelliteBuffer, type SatNeighbors } from '../data/satStyle';
import type { DemTile, ImageDecoder, OsmChunkData, RgbaImage } from '../data/types';
import { EARTHY_TERRAIN_PALETTE } from '../style/palettes';
import type { PsxSharedUniforms } from '../style/psxShaderChunks';
import { computeForestField, FOREST_FIELD_SIZE, type ForestField } from '../world/forestField';
import type { HeightSampler } from './heightSampler';
import type { LodLevel } from './lod';
import { planChunkRing } from './lod';
import { buildChunkGeometry, type EdgeNeighborSegments } from './meshBuilder';
import { createTerrainMaterial } from './terrainShader';

interface CachedCleanEntry {
  sig: string;
  result: NaturalizeResult;
}

interface LoadedChunk {
  key: string;
  tile: TileCoord;
  lod: LodLevel;
  edgeSegments: EdgeNeighborSegments;
  dem: DemTile;
  satRaw: RgbaImage;
  satHiRes: RgbaImage | null;
  satClean: RgbaImage;
  natMask: Uint8Array | null;
  natStats: NaturalizeStats | null;
  satStyled: RgbaImage;
  osm?: OsmChunkData;
  forestField: ForestField;
  forestDensityTex: THREE.DataTexture;
  texture: THREE.DataTexture;
  material: THREE.MeshLambertMaterial;
  mesh: THREE.Mesh;
  triangles: number;
  natEpoch: number;
}

export interface ChunkReadyInfo {
  key: string;
  tile: TileCoord;
  dem: DemTile;
  raw: RgbaImage;
  activeImage: RgbaImage;
  styled: RgbaImage;
  mask: Uint8Array | null;
  stats: NaturalizeStats | null;
  forestField: ForestField;
}

export interface ChunkTextureUpdateInfo {
  key: string;
  tile: TileCoord;
  dem: DemTile;
  raw: RgbaImage;
  activeImage: RgbaImage;
  styled: RgbaImage;
  mask: Uint8Array | null;
  stats: NaturalizeStats | null;
  forestField: ForestField;
}

interface PendingWorkerJob {
  resolve: (res: NaturalizeResult) => void;
  reject: (err: Error) => void;
}

export class ChunkManager {
  private readonly group = new THREE.Group();
  private readonly sampler: HeightSampler;
  private readonly grimeMap: THREE.Texture;
  private readonly cliffMap: THREE.Texture;
  private readonly forestCanopyMap: THREE.Texture;
  private readonly forestFloorMap: THREE.Texture;
  private readonly sharedUniforms: PsxSharedUniforms;
  private readonly decoder: ImageDecoder;
  private readonly queue: PriorityFetchQueue;
  private readonly demCache = new LruCache<DemTile>(96);
  private readonly satRawCache = new LruCache<RgbaImage>(96);
  private readonly satZ15Cache = new LruCache<RgbaImage>(256);
  private readonly satCleanCache = new LruCache<CachedCleanEntry>(96);
  private readonly chunks = new Map<string, LoadedChunk>();
  private readonly inFlight = new Set<string>();
  private readonly inFlightZ15 = new Map<string, string[]>();
  private readonly prevLods = new Map<string, LodLevel>();
  private cfg: AppConfig;
  private origin: WorldOrigin | null = null;
  private baseElevation = 0;
  private hasBaseElevation = false;
  private lastFallbackRetryMs = 0;
  private readonly demRetrying = new Set<string>();
  private lastPlanX = Infinity;
  private lastPlanZ = Infinity;
  private lastPlanRadius = -1;
  private onReadyCb?: (info: ChunkReadyInfo) => void;
  private onTextureUpdatedCb?: (info: ChunkTextureUpdateInfo) => void;
  private onDisposeCb?: (key: string) => void;
  private riverCarveProvider?: (key: string) => ((wx: number, wz: number) => number) | undefined;
  private originVersion = 0;
  private totalTriangles = 0;
  private natQueue: Array<() => void> = [];
  private natScheduled = false;
  private worker: Worker | null = null;
  private workerDisabled = false;
  private nextJobId = 1;
  private readonly workerJobs = new Map<number, PendingWorkerJob>();

  constructor(
    scene: THREE.Scene,
    sampler: HeightSampler,
    grimeMap: THREE.Texture,
    cliffMap: THREE.Texture,
    forestCanopyMap: THREE.Texture,
    forestFloorMap: THREE.Texture,
    sharedUniforms: PsxSharedUniforms,
    cfg: AppConfig,
  ) {
    this.sampler = sampler;
    this.grimeMap = grimeMap;
    this.cliffMap = cliffMap;
    this.forestCanopyMap = forestCanopyMap;
    this.forestFloorMap = forestFloorMap;
    this.sharedUniforms = sharedUniforms;
    this.cfg = cfg;
    this.decoder = createBrowserImageDecoder();
    this.queue = new PriorityFetchQueue(cfg.FETCH_CONCURRENCY);
    scene.add(this.group);
  }

  onChunkReady(cb: (info: ChunkReadyInfo) => void): void {
    this.onReadyCb = cb;
  }

  onChunkTextureUpdated(cb: (info: ChunkTextureUpdateInfo) => void): void {
    this.onTextureUpdatedCb = cb;
  }

  onChunkDisposed(cb: (key: string) => void): void {
    this.onDisposeCb = cb;
  }

  setRiverCarveProvider(fn: (key: string) => ((wx: number, wz: number) => number) | undefined): void {
    this.riverCarveProvider = fn;
  }

  getChunkData(key: string): {
    tile: TileCoord;
    dem: DemTile;
    satRaw: RgbaImage;
    satActive: RgbaImage;
    mask: Uint8Array | null;
    stats: NaturalizeStats | null;
    forestField: ForestField;
  } | null {
    const c = this.chunks.get(key);
    return c
      ? {
          tile: c.tile,
          dem: c.dem,
          satRaw: this.getSourceImage(c),
          satActive: this.getActiveImage(c),
          mask: this.cfg.ENABLE_NATURALIZE ? c.natMask : null,
          stats: this.cfg.ENABLE_NATURALIZE ? c.natStats : null,
          forestField: c.forestField,
        }
      : null;
  }

  private buildChunkForestField(
    tile: TileCoord,
    activeImage: RgbaImage,
    dem: DemTile,
    mask: Uint8Array | null,
    osm?: OsmChunkData,
  ): ForestField {
    return computeForestField({
      tile,
      satActive: activeImage,
      dem,
      treeLineM: this.cfg.TREE_LINE_M,
      mask: this.cfg.ENABLE_NATURALIZE ? mask : null,
      osm,
      excludeRoads: this.cfg.ENABLE_OSM_ROADS_3D,
      excludeBuildings: this.cfg.ENABLE_OSM_BUILDINGS_3D,
    });
  }

  private writeForestDensityBuffer(dst: Uint8Array, field: ForestField, enabled: boolean): void {
    if (!enabled) {
      dst.fill(0);
      return;
    }
    const n = FOREST_FIELD_SIZE;
    // flipY=false: GL t=1 (uv.y=1, north) reads row n-1, so flip rows in JS
    for (let y = 0; y < n; y++) {
      const srcOff = y * n;
      const dstOff = (n - 1 - y) * n;
      dst.set(field.density.subarray(srcOff, srcOff + n), dstOff);
    }
  }

  private makeForestDensityTex(field: ForestField): THREE.DataTexture {
    const buf = new Uint8Array(FOREST_FIELD_SIZE * FOREST_FIELD_SIZE);
    this.writeForestDensityBuffer(buf, field, this.cfg.ENABLE_DENSE_FOREST);
    const tex = new THREE.DataTexture(buf, FOREST_FIELD_SIZE, FOREST_FIELD_SIZE, THREE.RedFormat);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.unpackAlignment = 1;
    tex.flipY = false;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return tex;
  }

  private updateChunkForest(chunk: LoadedChunk): void {
    const field = this.buildChunkForestField(
      chunk.tile,
      this.getActiveImage(chunk),
      chunk.dem,
      chunk.natMask,
      chunk.osm,
    );
    chunk.forestField = field;
    const img = chunk.forestDensityTex.image as { data: Uint8Array };
    this.writeForestDensityBuffer(img.data, field, this.cfg.ENABLE_DENSE_FOREST);
    chunk.forestDensityTex.needsUpdate = true;
  }

  private getSourceImage(c: LoadedChunk): RgbaImage {
    return c.satHiRes ?? c.satRaw;
  }

  private getActiveImage(c: LoadedChunk): RgbaImage {
    return this.cfg.ENABLE_NATURALIZE ? c.satClean : this.getSourceImage(c);
  }

  private naturalizeSig(src: RgbaImage, osm?: OsmChunkData): string {
    const osmTag = osm
      ? `osm:${osm.buildings.length}:${osm.roads.length}:${osm.water.length}:${osm.areas?.length ?? 0}:${osm.agricultural?.length ?? 0}:${osm.railways?.length ?? 0}`
      : 'no-osm';
    return `res:${src.width}x${src.height}|${osmTag}|c:${this.cfg.NATURALIZE_CLOUD_STRENGTH.toFixed(2)}|u:${this.cfg.NATURALIZE_URBAN_STRENGTH.toFixed(2)}|fe:${this.cfg.ENABLE_NATURALIZE_FARMLAND ? 1 : 0}|fs:${this.cfg.NATURALIZE_FARMLAND_STRENGTH.toFixed(2)}|t:${this.cfg.TREE_LINE_M}`;
  }

  private ensureWorker(): Worker | null {
    if (this.workerDisabled || typeof Worker === 'undefined') return null;
    if (this.worker) return this.worker;
    try {
      const w = new Worker(new URL('../data/naturalizeWorker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (ev: MessageEvent<NaturalizeWorkerResponse>) => {
        const { id, result, error } = ev.data;
        const job = this.workerJobs.get(id);
        if (!job) return;
        this.workerJobs.delete(id);
        if (result) job.resolve(result);
        else job.reject(new Error(error ?? 'Naturalize worker failed'));
      };
      w.onerror = () => {
        // Gracefully fall back to yielded main-thread processing if Worker fails to load
        this.workerDisabled = true;
        for (const job of this.workerJobs.values()) job.reject(new Error('Naturalize worker error'));
        this.workerJobs.clear();
        w.terminate();
        this.worker = null;
      };
      this.worker = w;
      return w;
    } catch {
      this.workerDisabled = true;
      return null;
    }
  }

  private runNaturalizeAsync(
    key: string,
    tile: TileCoord,
    raw: RgbaImage,
    dem: DemTile,
    osm?: OsmChunkData,
  ): Promise<NaturalizeResult> {
    const sig = this.naturalizeSig(raw, osm);
    const cached = this.satCleanCache.get(key);
    if (cached && cached.sig === sig) {
      return Promise.resolve(cached.result);
    }

    const opts: NaturalizeOptions = {
      tile,
      osm,
      dem,
      treeLineM: this.cfg.TREE_LINE_M,
      cloudStrength: this.cfg.NATURALIZE_CLOUD_STRENGTH,
      urbanStrength: this.cfg.NATURALIZE_URBAN_STRENGTH,
      farmlandEnabled: this.cfg.ENABLE_NATURALIZE_FARMLAND,
      farmlandStrength: this.cfg.NATURALIZE_FARMLAND_STRENGTH,
    };

    const worker = this.ensureWorker();
    if (worker) {
      const id = this.nextJobId++;
      // Clone pixel buffer so cached `raw` is never detached by Transferable postMessage
      const imgCopy: RgbaImage = {
        width: raw.width,
        height: raw.height,
        data: new Uint8ClampedArray(raw.data),
      };
      return new Promise<NaturalizeResult>((resolve, reject) => {
        this.workerJobs.set(id, {
          resolve: (res) => {
            this.satCleanCache.set(key, { sig, result: res });
            resolve(res);
          },
          reject,
        });
        const req: NaturalizeWorkerRequest = { id, image: imgCopy, opts };
        worker.postMessage(req, [imgCopy.data.buffer]);
      }).catch(() => this.runNaturalizeMainThread(key, sig, raw, opts));
    }

    return this.runNaturalizeMainThread(key, sig, raw, opts);
  }

  private runNaturalizeMainThread(
    key: string,
    sig: string,
    raw: RgbaImage,
    opts: NaturalizeOptions,
  ): Promise<NaturalizeResult> {
    return new Promise<NaturalizeResult>((resolve) => {
      this.scheduleWork(() => {
        const cached = this.satCleanCache.get(key);
        if (cached && cached.sig === sig) {
          resolve(cached.result);
          return;
        }
        const res = naturalizeSatelliteBuffer(raw, opts);
        this.satCleanCache.set(key, { sig, result: res });
        resolve(res);
      });
    });
  }

  private scheduleWork(fn: () => void): void {
    this.natQueue.push(fn);
    if (this.natScheduled) return;
    this.natScheduled = true;
    const pump = () => {
      const task = this.natQueue.shift();
      if (task) task();
      if (this.natQueue.length > 0) {
        window.setTimeout(pump, 0);
      } else {
        this.natScheduled = false;
      }
    };
    window.setTimeout(pump, 0);
  }

  private renaturalizeChunk(chunk: LoadedChunk, notifyNeighbors: boolean): void {
    const key = chunk.key;
    const ver = this.originVersion;
    const epoch = ++chunk.natEpoch;
    if (!this.cfg.ENABLE_NATURALIZE) {
      this.restylizeChunkTexture(chunk);
      this.updateChunkForest(chunk);
      if (notifyNeighbors) this.restylizeCardinalNeighbors(chunk.tile);
      this.onTextureUpdatedCb?.({
        key: chunk.key,
        tile: chunk.tile,
        dem: chunk.dem,
        raw: this.getSourceImage(chunk),
        activeImage: this.getActiveImage(chunk),
        styled: chunk.satStyled,
        mask: null,
        stats: null,
        forestField: chunk.forestField,
      });
      return;
    }

    const src = this.getSourceImage(chunk);
    this.runNaturalizeAsync(key, chunk.tile, src, chunk.dem, chunk.osm).then((nat) => {
      if (ver !== this.originVersion) return;
      const cur = this.chunks.get(key);
      if (!cur || cur.natEpoch !== epoch) return;
      cur.satClean = nat.image;
      cur.natMask = nat.mask;
      cur.natStats = nat.stats;
      this.restylizeChunkTexture(cur);
      this.updateChunkForest(cur);
      if (notifyNeighbors) this.restylizeCardinalNeighbors(cur.tile);
      this.onTextureUpdatedCb?.({
        key: cur.key,
        tile: cur.tile,
        dem: cur.dem,
        raw: this.getSourceImage(cur),
        activeImage: this.getActiveImage(cur),
        styled: cur.satStyled,
        mask: this.cfg.ENABLE_NATURALIZE ? cur.natMask : null,
        stats: this.cfg.ENABLE_NATURALIZE ? cur.natStats : null,
        forestField: cur.forestField,
      });
    });
  }

  applyOsmData(key: string, osm: OsmChunkData): void {
    const c = this.chunks.get(key);
    if (!c) return;
    c.osm = osm;
    if (!this.cfg.ENABLE_NATURALIZE) {
      this.updateChunkForest(c);
      this.onTextureUpdatedCb?.({
        key: c.key,
        tile: c.tile,
        dem: c.dem,
        raw: this.getSourceImage(c),
        activeImage: this.getActiveImage(c),
        styled: c.satStyled,
        mask: null,
        stats: null,
        forestField: c.forestField,
      });
      return;
    }
    this.renaturalizeChunk(c, true);
  }

  refreshNaturalize(): void {
    for (const chunk of this.chunks.values()) {
      this.renaturalizeChunk(chunk, false);
    }
  }

  refreshForestFields(): void {
    for (const chunk of this.chunks.values()) {
      this.updateChunkForest(chunk);
      this.onTextureUpdatedCb?.({
        key: chunk.key,
        tile: chunk.tile,
        dem: chunk.dem,
        raw: this.getSourceImage(chunk),
        activeImage: this.getActiveImage(chunk),
        styled: chunk.satStyled,
        mask: this.cfg.ENABLE_NATURALIZE ? chunk.natMask : null,
        stats: this.cfg.ENABLE_NATURALIZE ? chunk.natStats : null,
        forestField: chunk.forestField,
      });
    }
  }

  rebuildChunk(key: string): void {
    const c = this.chunks.get(key);
    if (!c) return;
    this.rebuildChunkGeometry(c, c.lod);
    this.recountTriangles();
  }

  rebuildChunkAndNeighbors(key: string): void {
    const c = this.chunks.get(key);
    if (!c) return;
    this.rebuildChunkGeometry(c, c.lod);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nKey = this.neighborTileKey(c.tile, dx, dy);
        const nc = nKey ? this.chunks.get(nKey) : undefined;
        if (nc) this.rebuildChunkGeometry(nc, nc.lod);
      }
    }
    this.recountTriangles();
  }

  getOrigin(): WorldOrigin | null {
    return this.origin;
  }

  getBaseElevation(): number {
    return this.baseElevation;
  }

  setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  setOrigin(origin: WorldOrigin): void {
    this.clearChunks();
    this.origin = origin;
    this.originVersion += 1;
    this.hasBaseElevation = false;
    this.baseElevation = 0;
    this.lastPlanX = Infinity;
    this.lastPlanZ = Infinity;
    this.lastPlanRadius = -1;
  }

  applyConfig(cfg: AppConfig): void {
    this.cfg = cfg;
    this.lastPlanRadius = -1;
  }

  rebuildAllMeshes(): void {
    if (!this.origin) return;
    for (const chunk of this.chunks.values()) {
      this.rebuildChunkGeometry(chunk, chunk.lod);
    }
    this.recountTriangles();
  }

  update(playerX: number, playerZ: number): void {
    if (!this.origin) return;
    this.retryFallbackChunks();
    const moved = Math.hypot(playerX - this.lastPlanX, playerZ - this.lastPlanZ);
    if (moved < 60 && this.lastPlanRadius === this.cfg.DRAW_RADIUS_CHUNKS) {
      return;
    }
    this.lastPlanX = playerX;
    this.lastPlanZ = playerZ;
    this.lastPlanRadius = this.cfg.DRAW_RADIUS_CHUNKS;

    const planned = planChunkRing(
      playerX,
      playerZ,
      this.origin,
      this.cfg.DRAW_RADIUS_CHUNKS,
      this.prevLods,
      this.cfg,
    );
    const keep = new Set<string>();

    for (const p of planned) {
      keep.add(p.key);
      this.prevLods.set(p.key, p.lod);
    }

    for (const key of [...this.chunks.keys()]) {
      if (!keep.has(key)) {
        this.disposeChunk(key);
        this.prevLods.delete(key);
      }
    }
    // Cancel any queued z15 upgrades for chunks that scrolled out before base loaded
    for (const [k, keys] of [...this.inFlightZ15.entries()]) {
      if (!keep.has(k)) {
        for (const zk of keys) this.queue.cancel(zk);
        this.inFlightZ15.delete(k);
      }
    }

    for (const p of planned) {
      const existing = this.chunks.get(p.key);
      if (existing) {
        const nextEdgeSegs = this.getEdgeSegments(existing.tile);
        if (
          existing.lod !== p.lod ||
          existing.edgeSegments.north !== nextEdgeSegs.north ||
          existing.edgeSegments.south !== nextEdgeSegs.south ||
          existing.edgeSegments.west !== nextEdgeSegs.west ||
          existing.edgeSegments.east !== nextEdgeSegs.east
        ) {
          this.rebuildChunkGeometry(existing, p.lod);
        }
        continue;
      }
      if (this.inFlight.has(p.key)) {
        this.queue.updatePriority(p.key, p.distM);
        continue;
      }
      this.startChunkFetch(p.key, { z: p.z, x: p.x, y: p.y }, p.distM, p.lod);
    }

    this.recountTriangles();
  }

  isChunkLoadedAt(x: number, z: number): boolean {
    return this.sampler.heightAt(x, z) !== null;
  }

  get stats(): { loadedChunks: number; pendingChunks: number; triangles: number; fallbackUsed: boolean } {
    let fallbackUsed = false;
    for (const c of this.chunks.values()) {
      if (c.dem.isFallback) {
        fallbackUsed = true;
        break;
      }
    }
    return {
      loadedChunks: this.chunks.size,
      pendingChunks: this.inFlight.size,
      triangles: this.totalTriangles,
      fallbackUsed,
    };
  }

  private neighborTileKey(tile: TileCoord, dx: number, dy: number): string | null {
    const maxTiles = Math.pow(2, tile.z);
    const ny = tile.y + dy;
    if (ny < 0 || ny >= maxTiles) return null;
    const nx = ((tile.x + dx) % maxTiles + maxTiles) % maxTiles;
    return tileKey(tile.z, nx, ny);
  }

  private getNeighborDem(tile: TileCoord, dx: number, dy: number): DemTile | undefined {
    const nKey = this.neighborTileKey(tile, dx, dy);
    if (!nKey) return undefined;
    const dem = this.chunks.get(nKey)?.dem ?? this.demCache.get(nKey);
    // Placeholder DEMs must never leak into neighbors' edge heights (they would raise walls/ramps)
    return dem && !dem.isFallback ? dem : undefined;
  }

  /** Best guess of local ground level for a placeholder tile: neighbors' mean, else known base, else 0. */
  private fallbackBaseElevation(tile: TileCoord): number {
    let sum = 0;
    let n = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const d = this.getNeighborDem(tile, dx, dy);
        if (!d) continue;
        let m = 0;
        for (let i = 0; i < d.heights.length; i += 7) m += d.heights[i];
        sum += m / Math.ceil(d.heights.length / 7);
        n++;
      }
    }
    if (n > 0) return sum / n;
    return this.hasBaseElevation ? this.baseElevation : 0;
  }

  /** Fetches a DEM tile with a few spaced retries before giving up (transient S3 errors are common). */
  private async fetchDemWithRetry(tile: TileCoord, signal: AbortSignal): Promise<DemTile | null> {
    const delays = [0, 600, 1800];
    for (let i = 0; i < delays.length; i++) {
      if (delays[i] > 0) await new Promise((r) => setTimeout(r, delays[i]));
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      try {
        return await fetchDemTile(tile, this.decoder, signal);
      } catch (err) {
        if (signal.aborted) throw err;
      }
    }
    return null;
  }

  /** Periodically replaces placeholder elevation with real data once the tile becomes reachable. */
  private retryFallbackChunks(): void {
    const now = performance.now();
    if (now - this.lastFallbackRetryMs < 10000) return;
    this.lastFallbackRetryMs = now;
    const ver = this.originVersion;
    for (const chunk of this.chunks.values()) {
      if (!chunk.dem.isFallback || this.demRetrying.has(chunk.key)) continue;
      this.demRetrying.add(chunk.key);
      const ctrl = new AbortController();
      fetchDemTile(chunk.tile, this.decoder, ctrl.signal)
        .then((real) => {
          this.demRetrying.delete(chunk.key);
          if (ver !== this.originVersion) return;
          const cur = this.chunks.get(chunk.key);
          if (!cur || !cur.dem.isFallback) return;
          cur.dem = real;
          this.demCache.set(chunk.key, real);
          if (!this.hasBaseElevation) {
            this.baseElevation = real.heights[Math.floor(real.heights.length * 0.5)];
            this.hasBaseElevation = true;
          }
          this.rebuildChunkAndNeighbors(chunk.key);
          this.renaturalizeChunk(cur, false);
        })
        .catch(() => {
          this.demRetrying.delete(chunk.key);
        });
    }
  }

  private getEdgeSegments(tile: TileCoord): EdgeNeighborSegments {
    const segFor = (dx: number, dy: number): number | undefined => {
      const nKey = this.neighborTileKey(tile, dx, dy);
      if (!nKey) return undefined;
      const lod = this.prevLods.get(nKey) ?? this.chunks.get(nKey)?.lod;
      return lod !== undefined ? this.cfg.LOD_SEGMENTS[lod] : undefined;
    };
    return {
      north: segFor(0, -1),
      south: segFor(0, 1),
      west: segFor(-1, 0),
      east: segFor(1, 0),
    };
  }

  private getSatNeighbors(tile: TileCoord): SatNeighbors {
    const satFor = (dx: number, dy: number): RgbaImage | undefined => {
      const nKey = this.neighborTileKey(tile, dx, dy);
      if (!nKey) return undefined;
      const nc = this.chunks.get(nKey);
      if (nc) return this.getActiveImage(nc);
      return this.satRawCache.get(nKey);
    };
    return {
      north: satFor(0, -1),
      south: satFor(0, 1),
      west: satFor(-1, 0),
      east: satFor(1, 0),
    };
  }

  private restylizeCardinalNeighbors(tile: TileCoord): void {
    const dirs: Array<[number, number]> = [[0, -1], [0, 1], [-1, 0], [1, 0]];
    for (const [dx, dy] of dirs) {
      const nKey = this.neighborTileKey(tile, dx, dy);
      const nChunk = nKey ? this.chunks.get(nKey) : undefined;
      if (nChunk) this.restylizeChunkTexture(nChunk);
    }
  }

  private restylizeChunkTexture(chunk: LoadedChunk): void {
    const styled = stylizeSatelliteBuffer(
      this.getActiveImage(chunk),
      this.cfg.SAT_TEX_SIZE,
      EARTHY_TERRAIN_PALETTE,
      this.cfg.SAT_DITHER_STRENGTH,
      this.cfg.SAT_DESATURATE,
      this.getSatNeighbors(chunk.tile),
    );
    chunk.satStyled = styled;
    const img = chunk.texture.image as { data: Uint8ClampedArray; width: number; height: number };
    if (img.width === styled.width && img.height === styled.height) {
      img.data.set(styled.data);
    } else {
      chunk.texture.image = { data: styled.data, width: styled.width, height: styled.height };
    }
    chunk.texture.needsUpdate = true;
  }

  private startZ15Upgrade(chunkKey: string, tile: TileCoord, basePriority: number, ver: number): void {
    if (this.inFlightZ15.has(chunkKey)) return;
    const { gridSize, tiles } = childTilesFor(tile, 2); // 4x4 at z15 (~3 m/px)
    const fetchKeys: string[] = [];
    const promises = tiles.map((ct, idx) => {
      const ck = `z15:${tileKey(ct.z, ct.x, ct.y)}`;
      const cached = this.satZ15Cache.get(ck);
      if (cached) return Promise.resolve(cached);
      fetchKeys.push(ck);
      return this.queue
        .enqueue(
          ck,
          basePriority + 50000 + idx, // Low priority so base z13 terrain always streams first
          async (signal) => {
            const img = await fetchImageryTile(ct, this.decoder, signal);
            this.satZ15Cache.set(ck, img);
            return img;
          },
          1,
        );
    });

    if (fetchKeys.length > 0) this.inFlightZ15.set(chunkKey, fetchKeys);

    Promise.all(promises)
      .then((children) => {
        this.inFlightZ15.delete(chunkKey);
        if (ver !== this.originVersion) return;
        const chunk = this.chunks.get(chunkKey);
        if (!chunk) return;
        let stitched: RgbaImage;
        try {
          stitched = stitchTileGrid(children, gridSize);
        } catch {
          return; // Keep z13 fallback silently on stitch mismatch
        }
        chunk.satHiRes = stitched;
        this.renaturalizeChunk(chunk, true);
      })
      .catch(() => {
        this.inFlightZ15.delete(chunkKey);
        // Silent fallback to z13 tile if any z15 child fails or aborts
      });
  }

  private startChunkFetch(key: string, tile: TileCoord, priority: number, targetLod: LodLevel): void {
    const ver = this.originVersion;
    this.inFlight.add(key);

    this.queue
      .enqueue(
        key,
        priority,
        async (signal) => {
          let dem = this.demCache.get(key);
          if (!dem) {
            const real = await this.fetchDemWithRetry(tile, signal);
            if (real) {
              dem = real;
              this.demCache.set(key, dem);
            } else {
              // Flat placeholder at local ground level; not cached, so it is retried later
              dem = createFallbackDemTile(tile, 64, this.fallbackBaseElevation(tile));
            }
          }

          let raw = this.satRawCache.get(key);
          if (!raw) {
            try {
              raw = await fetchImageryTile(tile, this.decoder, signal);
            } catch (err) {
              if (signal.aborted) throw err;
              raw = createFallbackImageryTile(tile, 128);
            }
            this.satRawCache.set(key, raw);
          }
          return { dem, raw };
        },
        1,
      )
      .then(async ({ dem, raw }) => {
        this.inFlight.delete(key);
        if (ver !== this.originVersion || !this.origin) return;
        if (!this.prevLods.has(key)) return;

        if (!this.hasBaseElevation && !dem.isFallback) {
          this.baseElevation = dem.heights[Math.floor(dem.heights.length * 0.5)];
          this.hasBaseElevation = true;
        }

        let satClean = raw;
        let natMask: Uint8Array | null = null;
        let natStats: NaturalizeStats | null = null;
        if (this.cfg.ENABLE_NATURALIZE) {
          const nat = await this.runNaturalizeAsync(key, tile, raw, dem);
          if (ver !== this.originVersion || !this.origin || !this.prevLods.has(key)) return;
          satClean = nat.image;
          natMask = nat.mask;
          natStats = nat.stats;
        }

        const curLod = this.prevLods.get(key) ?? targetLod;
        const activeImage = this.cfg.ENABLE_NATURALIZE ? satClean : raw;

        const styled = stylizeSatelliteBuffer(
          activeImage,
          this.cfg.SAT_TEX_SIZE,
          EARTHY_TERRAIN_PALETTE,
          this.cfg.SAT_DITHER_STRENGTH,
          this.cfg.SAT_DESATURATE,
          this.getSatNeighbors(tile),
        );
        const tex = new THREE.DataTexture(styled.data, styled.width, styled.height, THREE.RGBAFormat);
        tex.magFilter = THREE.NearestFilter;
        tex.minFilter = THREE.NearestFilter;
        tex.generateMipmaps = false;
        tex.flipY = true;
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.needsUpdate = true;

        const forestField = this.buildChunkForestField(tile, activeImage, dem, natMask);
        const forestDensityTex = this.makeForestDensityTex(forestField);
        if (!this.cfg.ENABLE_DENSE_FOREST) {
          (forestDensityTex.image as { data: Uint8Array }).data.fill(0);
          forestDensityTex.needsUpdate = true;
        }

        const mat = createTerrainMaterial(
          tex,
          this.grimeMap,
          this.cliffMap,
          this.sharedUniforms,
          forestDensityTex,
          this.forestCanopyMap,
          this.forestFloorMap,
        );
        const b = tileBoundsWorld(tile, this.origin);
        const seg = this.cfg.LOD_SEGMENTS[curLod];
        const edgeSegments = this.getEdgeSegments(tile);
        const built = buildChunkGeometry(
          key,
          b.minX,
          b.minZ,
          b.sizeM,
          seg,
          dem,
          this.cfg.CHUNK_SKIRT_DEPTH_M,
          this.cfg.ENABLE_RELIEF_BOOST ? this.cfg.RELIEF_BOOST_SCALE : 1.0,
          this.baseElevation,
          this.riverCarveProvider?.(key),
          {
            getNeighborDem: (dx, dy) => this.getNeighborDem(tile, dx, dy),
            edgeSegments,
            satTexSize: styled.width,
          },
        );
        const mesh = new THREE.Mesh(built.geometry, mat);
        mesh.name = `chunk:${key}`;
        mesh.receiveShadow = true;
        this.group.add(mesh);
        this.sampler.register(built.grid);

        const loaded: LoadedChunk = {
          key,
          tile,
          lod: curLod,
          edgeSegments,
          dem,
          satRaw: raw,
          satHiRes: null,
          satClean,
          natMask,
          natStats,
          satStyled: styled,
          forestField,
          forestDensityTex,
          texture: tex,
          material: mat,
          mesh,
          triangles: (built.geometry.index?.count ?? 0) / 3,
          natEpoch: 1,
        };
        this.chunks.set(key, loaded);

        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nKey = this.neighborTileKey(tile, dx, dy);
            const nChunk = nKey ? this.chunks.get(nKey) : undefined;
            if (!nChunk) continue;
            if (Math.abs(dx) + Math.abs(dy) === 1) {
              this.restylizeChunkTexture(nChunk);
            }
            this.rebuildChunkGeometry(nChunk, nChunk.lod);
          }
        }

        this.recountTriangles();
        this.onReadyCb?.({ key, tile, dem, raw, activeImage, styled, mask: natMask, stats: natStats, forestField });

        // Kick off low-priority 4x4 z15 imagery upgrade for crisp detection & naturalization
        this.startZ15Upgrade(key, tile, priority, ver);
      })
      .catch(() => {
        this.inFlight.delete(key);
      });
  }

  private rebuildChunkGeometry(chunk: LoadedChunk, newLod: LodLevel): void {
    if (!this.origin) return;
    const b = tileBoundsWorld(chunk.tile, this.origin);
    const seg = this.cfg.LOD_SEGMENTS[newLod];
    const edgeSegments = this.getEdgeSegments(chunk.tile);
    const built = buildChunkGeometry(
      chunk.key,
      b.minX,
      b.minZ,
      b.sizeM,
      seg,
      chunk.dem,
      this.cfg.CHUNK_SKIRT_DEPTH_M,
      this.cfg.ENABLE_RELIEF_BOOST ? this.cfg.RELIEF_BOOST_SCALE : 1.0,
      this.baseElevation,
      this.riverCarveProvider?.(chunk.key),
      {
        getNeighborDem: (dx, dy) => this.getNeighborDem(chunk.tile, dx, dy),
        edgeSegments,
        satTexSize: chunk.satStyled.width,
      },
    );
    chunk.mesh.geometry.dispose();
    chunk.mesh.geometry = built.geometry;
    chunk.lod = newLod;
    chunk.edgeSegments = edgeSegments;
    chunk.triangles = (built.geometry.index?.count ?? 0) / 3;
    this.sampler.register(built.grid);
  }

  private disposeChunk(key: string): void {
    const z15Keys = this.inFlightZ15.get(key);
    if (z15Keys) {
      for (const zk of z15Keys) this.queue.cancel(zk);
      this.inFlightZ15.delete(key);
    }
    const c = this.chunks.get(key);
    if (!c) return;
    this.group.remove(c.mesh);
    c.mesh.geometry.dispose();
    c.material.dispose();
    c.texture.dispose();
    c.forestDensityTex.dispose();
    this.sampler.unregister(key);
    this.chunks.delete(key);
    this.onDisposeCb?.(key);
  }

  private clearChunks(): void {
    this.queue.clear();
    this.inFlight.clear();
    this.inFlightZ15.clear();
    this.natQueue.length = 0;
    for (const key of [...this.chunks.keys()]) {
      this.disposeChunk(key);
    }
    this.prevLods.clear();
    this.sampler.clear();
    this.totalTriangles = 0;
  }

  private recountTriangles(): void {
    let tris = 0;
    for (const c of this.chunks.values()) tris += c.triangles;
    this.totalTriangles = tris;
  }

  dispose(): void {
    this.clearChunks();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.workerJobs.clear();
    this.group.parent?.remove(this.group);
  }
}
