/**
 * Streams zoom-13 terrain chunks around the player with:
 * - Nearest-first concurrency-limited fetches
 * - LRU tile cache (DEM + stylized satellite imagery)
 * - 3 LOD levels with hysteresis and skirts (no cracks)
 * - Exact HeightSampler registration and clean disposal of far chunks
 */

import * as THREE from 'three';
import type { AppConfig } from '../config';
import type { TileCoord, WorldOrigin } from '../core/geo';
import { tileBoundsWorld, tileKey } from '../core/geo';
import { LruCache } from '../data/cache';
import { createFallbackDemTile, fetchDemTile } from '../data/elevation';
import { PriorityFetchQueue } from '../data/fetcher';
import { createBrowserImageDecoder, createFallbackImageryTile, fetchImageryTile } from '../data/imagery';
import { stylizeSatelliteBuffer, type SatNeighbors } from '../data/satStyle';
import type { DemTile, ImageDecoder, RgbaImage } from '../data/types';
import { EARTHY_TERRAIN_PALETTE } from '../style/palettes';
import type { PsxSharedUniforms } from '../style/psxShaderChunks';
import type { HeightSampler } from './heightSampler';
import type { LodLevel } from './lod';
import { planChunkRing } from './lod';
import { buildChunkGeometry, type EdgeNeighborSegments } from './meshBuilder';
import { createTerrainMaterial } from './terrainShader';

interface LoadedChunk {
  key: string;
  tile: TileCoord;
  lod: LodLevel;
  edgeSegments: EdgeNeighborSegments;
  dem: DemTile;
  satRaw: RgbaImage;
  satStyled: RgbaImage;
  texture: THREE.DataTexture;
  material: THREE.MeshLambertMaterial;
  mesh: THREE.Mesh;
  triangles: number;
}

export interface ChunkReadyInfo {
  key: string;
  tile: TileCoord;
  dem: DemTile;
  raw: RgbaImage;
  styled: RgbaImage;
}

export class ChunkManager {
  private readonly group = new THREE.Group();
  private readonly sampler: HeightSampler;
  private readonly grimeMap: THREE.Texture;
  private readonly cliffMap: THREE.Texture;
  private readonly sharedUniforms: PsxSharedUniforms;
  private readonly decoder: ImageDecoder;
  private readonly queue: PriorityFetchQueue;
  private readonly demCache = new LruCache<DemTile>(96);
  private readonly satRawCache = new LruCache<RgbaImage>(96);
  private readonly chunks = new Map<string, LoadedChunk>();
  private readonly inFlight = new Set<string>();
  private readonly prevLods = new Map<string, LodLevel>();
  private cfg: AppConfig;
  private origin: WorldOrigin | null = null;
  private baseElevation = 0;
  private hasBaseElevation = false;
  private lastPlanX = Infinity;
  private lastPlanZ = Infinity;
  private lastPlanRadius = -1;
  private onReadyCb?: (info: ChunkReadyInfo) => void;
  private onDisposeCb?: (key: string) => void;
  private riverCarveProvider?: (key: string) => ((wx: number, wz: number) => number) | undefined;
  private originVersion = 0;
  private totalTriangles = 0;

  constructor(
    scene: THREE.Scene,
    sampler: HeightSampler,
    grimeMap: THREE.Texture,
    cliffMap: THREE.Texture,
    sharedUniforms: PsxSharedUniforms,
    cfg: AppConfig,
  ) {
    this.sampler = sampler;
    this.grimeMap = grimeMap;
    this.cliffMap = cliffMap;
    this.sharedUniforms = sharedUniforms;
    this.cfg = cfg;
    this.decoder = createBrowserImageDecoder();
    this.queue = new PriorityFetchQueue(cfg.FETCH_CONCURRENCY);
    scene.add(this.group);
  }

  onChunkReady(cb: (info: ChunkReadyInfo) => void): void {
    this.onReadyCb = cb;
  }

  onChunkDisposed(cb: (key: string) => void): void {
    this.onDisposeCb = cb;
  }

  setRiverCarveProvider(fn: (key: string) => ((wx: number, wz: number) => number) | undefined): void {
    this.riverCarveProvider = fn;
  }

  getChunkData(key: string): { tile: TileCoord; dem: DemTile; satRaw: RgbaImage } | null {
    const c = this.chunks.get(key);
    return c ? { tile: c.tile, dem: c.dem, satRaw: c.satRaw } : null;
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

    // First pass: update target LODs so neighbor edge segment queries see the new ring
    for (const p of planned) {
      keep.add(p.key);
      this.prevLods.set(p.key, p.lod);
    }

    // Dispose out-of-range chunks before checking neighbor edge segments
    for (const key of [...this.chunks.keys()]) {
      if (!keep.has(key)) {
        this.disposeChunk(key);
        this.prevLods.delete(key);
      }
    }

    // Second pass: rebuild chunks whose LOD or neighbor edge resolution changed, and enqueue missing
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
    return this.chunks.get(nKey)?.dem ?? this.demCache.get(nKey);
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
      return this.chunks.get(nKey)?.satRaw ?? this.satRawCache.get(nKey);
    };
    return {
      north: satFor(0, -1),
      south: satFor(0, 1),
      west: satFor(-1, 0),
      east: satFor(1, 0),
    };
  }

  private restylizeChunkTexture(chunk: LoadedChunk): void {
    const styled = stylizeSatelliteBuffer(
      chunk.satRaw,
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
            try {
              dem = await fetchDemTile(tile, this.decoder, signal);
            } catch (err) {
              if (signal.aborted) throw err;
              dem = createFallbackDemTile(tile, 64);
            }
            this.demCache.set(key, dem);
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
      .then(({ dem, raw }) => {
        this.inFlight.delete(key);
        if (ver !== this.originVersion || !this.origin) return;
        const lod = this.prevLods.get(key) ?? targetLod;
        if (!this.prevLods.has(key)) return; // scrolled out before completing

        if (!this.hasBaseElevation) {
          this.baseElevation = dem.heights[Math.floor(dem.heights.length * 0.5)];
          this.hasBaseElevation = true;
        }

        const styled = stylizeSatelliteBuffer(
          raw,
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

        const mat = createTerrainMaterial(tex, this.grimeMap, this.cliffMap, this.sharedUniforms);
        const b = tileBoundsWorld(tile, this.origin);
        const seg = this.cfg.LOD_SEGMENTS[lod];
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
          lod,
          edgeSegments,
          dem,
          satRaw: raw,
          satStyled: styled,
          texture: tex,
          material: mat,
          mesh,
          triangles: (built.geometry.index?.count ?? 0) / 3,
        };
        this.chunks.set(key, loaded);

        // Update already-loaded neighbors so their shared borders match this new tile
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
        this.onReadyCb?.({ key, tile, dem, raw, styled });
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
    const c = this.chunks.get(key);
    if (!c) return;
    this.group.remove(c.mesh);
    c.mesh.geometry.dispose();
    c.material.dispose();
    c.texture.dispose();
    this.sampler.unregister(key);
    this.chunks.delete(key);
    this.onDisposeCb?.(key);
  }

  private clearChunks(): void {
    this.queue.clear();
    this.inFlight.clear();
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
    this.group.parent?.remove(this.group);
  }
}
