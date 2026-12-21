/**
 * Pooled far/xfar horizon forest bands for the bounded world.
 * - FAR band:  256 m world-aligned sub-cells, ~28 m spacing, (vegMidRadiusM - 40) .. 1500 m
 * - XFAR band: 512 m world-aligned sub-cells, ~48 m spacing, 1500 m .. maxDrawM
 * - Strictly pooled: ONE InstancedMesh per species group per band (4 draw calls total).
 * - Single Y-axis billboard quad (2 tris/instance) with Lambert lighting, fog, and
 *   4x4 Bayer screen-door distance fade between bands.
 * - Deterministic world-aligned placement cached in an LRU map (~200 sub-cells),
 *   rebuilt incrementally (<= 2 ms/frame) into CPU staging arrays and swapped atomically
 *   when player moves > 96 m or quality/radius changes (zero flicker, zero popping).
 */

import * as THREE from 'three';
import { clamp } from '../core/math';
import { hash2D } from '../core/noise';
import type { FoliageTextureSet } from '../textures/foliage';
import type { WorldData } from '../worldBake/types';
import {
  SPECIES_CONIFER,
  SPECIES_DWARF_PINE,
  SPECIES_NONE,
  SPECIES_SCOTS_PINE,
  SPECIES_TALL_PINE,
  type ForestSample,
} from '../world/forestField';
import { sampleWorldHeight } from './cellSlicer';

// Named tuning constants for both far bands
export const FAR_SUBCELL_M = 256;
export const FAR_GRID_SPACING_M = 28;
export const FAR_INNER_OVERLAP_M = 40;
export const FAR_OUTER_RADIUS_M = 1500;
export const FAR_MAX_INSTANCES = 14_000;

export const XFAR_SUBCELL_M = 512;
export const XFAR_GRID_SPACING_M = 48;
export const XFAR_INNER_RADIUS_M = 1500;
export const XFAR_MAX_INSTANCES = 11_000;

export const FAR_TOTAL_MAX_INSTANCES = 25_000;
export const FAR_CLUMP_WIDTH_SCALE = 1.5;
export const FAR_RING_BLEND_M = 90;
export const FAR_REBUILD_MOVE_M = 96;
export const FAR_LRU_MAX_CELLS = 200;
export const FAR_BUILD_BUDGET_MS = 2.0;

// QualityGuard thresholds for progressive band shedding
export const FAR_SHED_XFAR_RADIUS_SCALE = 0.85;
export const FAR_SHED_FAR_RADIUS_SCALE = 0.68;

export type FarBandId = 'far' | 'xfar';

/** Stride-6 packed sub-cell instances: [wx, y, wz, widthM, heightM, speciesGroup (0=conifer, 1=broadleaf)]. */
export const FAR_INST_STRIDE = 6;

export interface GenerateFarSubCellParams {
  band: FarBandId;
  sx: number;
  sz: number;
  cellSizeM: number;
  originX: number;
  originZ: number;
  spacingM: number;
  sampleAt: (wx: number, wz: number) => ForestSample | null;
  heightAt: (wx: number, wz: number) => number | null;
  excludeAt?: (wx: number, wz: number) => boolean;
}

/**
 * Deterministically generates far tree-clump instances for a single world-aligned sub-cell.
 * Zero dependency on player position: identical sub-cell always produces identical instances.
 */
export function generateFarSubCellInstances(params: GenerateFarSubCellParams): Float32Array {
  const { band, sx, sz, cellSizeM, originX, originZ, spacingM, sampleAt, heightAt } = params;
  const baseStep = Math.max(8, spacingM);
  const cols = Math.max(1, Math.round(cellSizeM / baseStep));
  const step = cellSizeM / cols;
  const seedBase = band === 'far' ? 11311 : 17491;
  const minH = band === 'far' ? 8 : 12;
  const maxH = band === 'far' ? 34 : 42;
  const out: number[] = [];

  for (let gz = 0; gz < cols; gz++) {
    for (let gx = 0; gx < cols; gx++) {
      const hx = sx * 409 + gx;
      const hz = sz * 409 + gz;
      const jx = hash2D(hx, hz, seedBase + 1);
      const jz = hash2D(hx, hz, seedBase + 3);
      const wx = originX + (gx + 0.12 + jx * 0.76) * step;
      const wz = originZ + (gz + 0.12 + jz * 0.76) * step;

      const sample = sampleAt(wx, wz);
      if (!sample || sample.species === SPECIES_NONE || sample.density < 0.08) continue;
      if (params.excludeAt && params.excludeAt(wx, wz)) continue;

      const keepRoll = hash2D(hx, hz, seedBase + 7);
      const prob = clamp(Math.pow(Math.min(1, sample.density * 1.18), 1.05) * 0.96, 0, 0.98);
      if (keepRoll > prob) continue;

      const y = heightAt(wx, wz);
      if (y === null) continue;

      const varA = hash2D(hx, hz, seedBase + 11);
      const varB = hash2D(hx, hz, seedBase + 13);
      const widthM = baseStep * FAR_CLUMP_WIDTH_SCALE * (0.9 + varA * 0.25);
      const heightM = clamp(sample.heightM * (0.95 + varB * 0.28), minH, maxH);
      const speciesGroup =
        sample.species === SPECIES_CONIFER ||
        sample.species === SPECIES_SCOTS_PINE ||
        sample.species === SPECIES_TALL_PINE ||
        sample.species === SPECIES_DWARF_PINE
          ? 0
          : 1;

      out.push(wx, y, wz, widthM, heightM, speciesGroup);
    }
  }

  return new Float32Array(out);
}

/** Small deterministic LRU cache for packed sub-cell instance arrays. */
export class FarSubCellCache {
  private readonly maxEntries: number;
  private readonly map = new Map<string, Float32Array>();

  constructor(maxEntries = FAR_LRU_MAX_CELLS) {
    this.maxEntries = Math.max(8, maxEntries);
  }

  get(key: string): Float32Array | undefined {
    const val = this.map.get(key);
    if (val === undefined) return undefined;
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, val);
    return val;
  }

  set(key: string, val: Float32Array): void {
    if (this.map.has(key)) this.map.delete(key);
    while (this.map.size >= this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
    this.map.set(key, val);
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}

interface PendingCellJob {
  band: FarBandId;
  key: string;
  sx: number;
  sz: number;
  sizeM: number;
  originX: number;
  originZ: number;
  spacingM: number;
  distM: number;
}

interface FadeUniforms {
  uFadeInStart: THREE.IUniform<number>;
  uFadeInEnd: THREE.IUniform<number>;
  uFadeOutStart: THREE.IUniform<number>;
  uFadeOutEnd: THREE.IUniform<number>;
}

interface BandPool {
  conifer: THREE.InstancedMesh;
  broad: THREE.InstancedMesh;
  coniferMat: THREE.MeshLambertMaterial;
  broadMat: THREE.MeshLambertMaterial;
  uniforms: FadeUniforms;
  stageConifer: Float32Array;
  stageBroad: Float32Array;
  stageConiferCount: number;
  stageBroadCount: number;
  activeCount: number;
  cap: number;
}

function makeFarBillboardMaterial(
  map: THREE.Texture,
  uniforms: FadeUniforms,
  cacheTag: string,
): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({
    map,
    color: 0xffffff,
    alphaTest: 0.45,
    side: THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () => `psx-far-tree-v1-${cacheTag}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uFadeInStart = uniforms.uFadeInStart;
    shader.uniforms.uFadeInEnd = uniforms.uFadeInEnd;
    shader.uniforms.uFadeOutStart = uniforms.uFadeOutStart;
    shader.uniforms.uFadeOutEnd = uniforms.uFadeOutEnd;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying float vFarDist;`,
      )
      .replace(
        '#include <project_vertex>',
        `vec3 fbAnchor = position;
        float fbW = 1.0;
        float fbH = 1.0;
        #ifdef USE_INSTANCING
          fbAnchor = (modelMatrix * vec4(instanceMatrix[3].xyz, 1.0)).xyz;
          fbW = length(instanceMatrix[0].xyz);
          fbH = length(instanceMatrix[1].xyz);
        #endif
        vec3 fbToCam = vec3(cameraPosition.x - fbAnchor.x, 0.0, cameraPosition.z - fbAnchor.z);
        float fbDist = max(length(fbToCam), 0.001);
        vec3 fbFwd = fbToCam / fbDist;
        vec3 fbRight = vec3(fbFwd.z, 0.0, -fbFwd.x);
        vec3 fbWorldPos = fbAnchor + fbRight * (position.x * fbW) + vec3(0.0, position.y * fbH, 0.0);
        vec4 mvPosition = viewMatrix * vec4(fbWorldPos, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        vFarDist = fbDist;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uFadeInStart;
        uniform float uFadeInEnd;
        uniform float uFadeOutStart;
        uniform float uFadeOutEnd;
        varying float vFarDist;
        float farBayer4(vec2 p) {
          vec2 c = mod(floor(p), 4.0);
          float x = c.x;
          float y = c.y;
          float m0 = mod(x, 2.0) * 2.0 + mod(y, 2.0);
          float m1 = floor(x * 0.5) * 2.0 + floor(y * 0.5);
          return (mod(m0 * 4.0 + m1, 16.0) + 0.5) / 16.0;
        }`,
      )
      .replace(
        '#include <alphatest_fragment>',
        `#include <alphatest_fragment>
        float fIn = smoothstep(uFadeInStart, uFadeInEnd, vFarDist);
        float fOut = 1.0 - smoothstep(uFadeOutStart, uFadeOutEnd, vFarDist);
        if (fIn * fOut < farBayer4(gl_FragCoord.xy)) discard;`,
      );
  };
  return mat;
}

function writeInstanceMatrix(buf: Float32Array, index: number, x: number, y: number, z: number, w: number, h: number): void {
  const o = index * 16;
  buf[o] = w;      buf[o + 1] = 0;  buf[o + 2] = 0;  buf[o + 3] = 0;
  buf[o + 4] = 0;  buf[o + 5] = h;  buf[o + 6] = 0;  buf[o + 7] = 0;
  buf[o + 8] = 0;  buf[o + 9] = 0;  buf[o + 10] = w; buf[o + 11] = 0;
  buf[o + 12] = x; buf[o + 13] = y; buf[o + 14] = z; buf[o + 15] = 1;
}

function createBandPool(
  parent: THREE.Group,
  quadGeo: THREE.BufferGeometry,
  coniferTex: THREE.Texture,
  broadTex: THREE.Texture,
  cap: number,
  tag: string,
  fade: [number, number, number, number],
): BandPool {
  const uniforms: FadeUniforms = {
    uFadeInStart: { value: fade[0] },
    uFadeInEnd: { value: fade[1] },
    uFadeOutStart: { value: fade[2] },
    uFadeOutEnd: { value: fade[3] },
  };
  const coniferMat = makeFarBillboardMaterial(coniferTex, uniforms, `${tag}-c`);
  const broadMat = makeFarBillboardMaterial(broadTex, uniforms, `${tag}-b`);

  const conifer = new THREE.InstancedMesh(quadGeo, coniferMat, cap);
  conifer.count = 0;
  conifer.visible = false;
  conifer.frustumCulled = false;

  const broad = new THREE.InstancedMesh(quadGeo, broadMat, cap);
  broad.count = 0;
  broad.visible = false;
  broad.frustumCulled = false;

  parent.add(conifer, broad);
  return {
    conifer,
    broad,
    coniferMat,
    broadMat,
    uniforms,
    stageConifer: new Float32Array(cap * 16),
    stageBroad: new Float32Array(cap * 16),
    stageConiferCount: 0,
    stageBroadCount: 0,
    activeCount: 0,
    cap,
  };
}

export class FarForestSystem {
  private readonly parent = new THREE.Group();
  private readonly quadGeo: THREE.PlaneGeometry;
  private readonly farPool: BandPool;
  private readonly xfarPool: BandPool;
  private readonly cache = new FarSubCellCache(FAR_LRU_MAX_CELLS);
  private readonly midRadiusM: number;
  private userMaxRadiusM: number;
  private qualityDensityScale = 1.0;
  private qualityRadiusScale = 1.0;
  private world: WorldData | null = null;
  private reliefScale = 1.0;
  private sampleFn: ((wx: number, wz: number) => ForestSample | null) | null = null;
  private excludeFn: ((wx: number, wz: number) => boolean) | undefined = undefined;

  private lastBuildX = NaN;
  private lastBuildZ = NaN;
  private buildDirty = true;
  private jobQueue: PendingCellJob[] = [];
  private jobCursor = 0;
  private stageTotal = 0;

  constructor(scene: THREE.Scene, foliage: FoliageTextureSet, midRadiusM: number, maxDrawM: number) {
    this.midRadiusM = midRadiusM;
    this.userMaxRadiusM = maxDrawM;
    this.parent.name = 'bounded-far-forest';
    this.parent.visible = false;
    scene.add(this.parent);

    // Single quad per tree (2 triangles), anchored at bottom center
    this.quadGeo = new THREE.PlaneGeometry(1, 1);
    this.quadGeo.translate(0, 0.5, 0);

    const farIn = Math.max(0, midRadiusM - FAR_INNER_OVERLAP_M);
    this.farPool = createBandPool(
      this.parent,
      this.quadGeo,
      foliage.coniferClump,
      foliage.broadleafClump,
      FAR_MAX_INSTANCES,
      'far',
      [farIn, farIn + FAR_RING_BLEND_M, FAR_OUTER_RADIUS_M - FAR_RING_BLEND_M * 0.5, FAR_OUTER_RADIUS_M + FAR_RING_BLEND_M * 0.5],
    );
    this.xfarPool = createBandPool(
      this.parent,
      this.quadGeo,
      foliage.coniferClump,
      foliage.broadleafClump,
      XFAR_MAX_INSTANCES,
      'xfar',
      [XFAR_INNER_RADIUS_M - FAR_RING_BLEND_M * 0.5, XFAR_INNER_RADIUS_M + FAR_RING_BLEND_M * 0.5, maxDrawM - FAR_RING_BLEND_M, maxDrawM],
    );
  }

  setWorld(
    world: WorldData,
    reliefScale: number,
    sampleAt: (wx: number, wz: number) => ForestSample | null,
  ): void {
    this.world = world;
    this.reliefScale = reliefScale;
    this.sampleFn = sampleAt;
    this.cache.clear();
    this.clearPools();
    this.lastBuildX = NaN;
    this.lastBuildZ = NaN;
    this.buildDirty = true;
    this.jobQueue = [];
    this.jobCursor = 0;
  }

  setVisible(visible: boolean): void {
    this.parent.visible = visible;
  }

  setExclusionPredicate(fn: ((wx: number, wz: number) => boolean) | undefined): void {
    this.excludeFn = fn;
    this.cache.clear();
    this.buildDirty = true;
  }

  setMaxRadius(radiusM: number): void {
    const next = Math.max(0, Math.round(radiusM));
    if (next === this.userMaxRadiusM) return;
    this.userMaxRadiusM = next;
    this.buildDirty = true;
  }

  setQualityScale(densityScale: number, radiusScale: number): void {
    const d = clamp(densityScale, 0.35, 1.8);
    const r = clamp(radiusScale, 0.4, 1.0);
    if (Math.abs(d - this.qualityDensityScale) < 0.02 && Math.abs(r - this.qualityRadiusScale) < 0.02) {
      return;
    }
    this.qualityDensityScale = d;
    this.qualityRadiusScale = r;
    this.buildDirty = true;
  }

  update(playerX: number, playerZ: number): { instances: number; triangles: number; drawCalls: number } {
    if (!this.world || !this.sampleFn || !this.parent.visible) {
      return { instances: 0, triangles: 0, drawCalls: 0 };
    }

    const effMax = this.userMaxRadiusM * this.qualityRadiusScale;
    const farAllowed = this.userMaxRadiusM > 0 && this.qualityRadiusScale > FAR_SHED_FAR_RADIUS_SCALE;
    const xfarAllowed = farAllowed && this.qualityRadiusScale > FAR_SHED_XFAR_RADIUS_SCALE && effMax > XFAR_INNER_RADIUS_M;

    if (!farAllowed) {
      this.clearPools();
      this.jobQueue = [];
      this.buildDirty = false;
      return { instances: 0, triangles: 0, drawCalls: 0 };
    }

    const moved =
      Number.isNaN(this.lastBuildX) ||
      Math.hypot(playerX - this.lastBuildX, playerZ - this.lastBuildZ) > FAR_REBUILD_MOVE_M;

    if (moved || this.buildDirty) {
      this.beginRebuild(playerX, playerZ, effMax, xfarAllowed);
    }

    if (this.jobCursor < this.jobQueue.length) {
      this.stepRebuild();
    }

    return this.getRenderStats();
  }

  private beginRebuild(playerX: number, playerZ: number, effMaxM: number, xfarAllowed: boolean): void {
    this.lastBuildX = playerX;
    this.lastBuildZ = playerZ;
    this.buildDirty = false;
    this.jobQueue = [];
    this.jobCursor = 0;
    this.stageTotal = 0;
    this.farPool.stageConiferCount = 0;
    this.farPool.stageBroadCount = 0;
    this.xfarPool.stageConiferCount = 0;
    this.xfarPool.stageBroadCount = 0;

    const wb = this.world!.worldBounds;
    const densityInvSqrt = 1 / Math.sqrt(clamp(this.qualityDensityScale, 0.35, 1.8));
    const farSpacing = FAR_GRID_SPACING_M * densityInvSqrt;
    const xfarSpacing = XFAR_GRID_SPACING_M * densityInvSqrt;

    const farIn = Math.max(0, this.midRadiusM - FAR_INNER_OVERLAP_M);
    const farOut = Math.min(FAR_OUTER_RADIUS_M, effMaxM);
    const xfarOut = effMaxM;

    this.farPool.uniforms.uFadeInStart.value = farIn;
    this.farPool.uniforms.uFadeInEnd.value = farIn + FAR_RING_BLEND_M;
    this.farPool.uniforms.uFadeOutStart.value = farOut - FAR_RING_BLEND_M * 0.5;
    this.farPool.uniforms.uFadeOutEnd.value = farOut + FAR_RING_BLEND_M * 0.5;

    this.xfarPool.uniforms.uFadeInStart.value = XFAR_INNER_RADIUS_M - FAR_RING_BLEND_M * 0.5;
    this.xfarPool.uniforms.uFadeInEnd.value = XFAR_INNER_RADIUS_M + FAR_RING_BLEND_M * 0.5;
    this.xfarPool.uniforms.uFadeOutStart.value = Math.max(XFAR_INNER_RADIUS_M, xfarOut - FAR_RING_BLEND_M);
    this.xfarPool.uniforms.uFadeOutEnd.value = Math.max(XFAR_INNER_RADIUS_M + 10, xfarOut);

    const pushBandJobs = (
      band: FarBandId,
      cellSizeM: number,
      spacingM: number,
      minR: number,
      maxR: number,
    ) => {
      if (maxR <= minR) return;
      const halfDiag = cellSizeM * 0.72;
      const searchR = maxR + halfDiag;
      const maxSx = Math.ceil(wb.widthM / cellSizeM) - 1;
      const maxSz = Math.ceil(wb.depthM / cellSizeM) - 1;
      const minSx = Math.max(0, Math.floor((playerX - searchR - wb.minX) / cellSizeM));
      const hiSx = Math.min(maxSx, Math.floor((playerX + searchR - wb.minX) / cellSizeM));
      const minSz = Math.max(0, Math.floor((playerZ - searchR - wb.minZ) / cellSizeM));
      const hiSz = Math.min(maxSz, Math.floor((playerZ + searchR - wb.minZ) / cellSizeM));
      const rKey = Math.round(spacingM);

      for (let sz = minSz; sz <= hiSz; sz++) {
        const originZ = wb.minZ + sz * cellSizeM;
        const cz = originZ + cellSizeM * 0.5;
        for (let sx = minSx; sx <= hiSx; sx++) {
          const originX = wb.minX + sx * cellSizeM;
          const cx = originX + cellSizeM * 0.5;
          const distM = Math.hypot(cx - playerX, cz - playerZ);
          if (distM + halfDiag < minR || distM - halfDiag > maxR) continue;
          this.jobQueue.push({
            band,
            key: `${band}:${rKey}:${sx},${sz}`,
            sx,
            sz,
            sizeM: cellSizeM,
            originX,
            originZ,
            spacingM,
            distM,
          });
        }
      }
    };

    pushBandJobs('far', FAR_SUBCELL_M, farSpacing, farIn, farOut);
    if (xfarAllowed) {
      pushBandJobs('xfar', XFAR_SUBCELL_M, xfarSpacing, XFAR_INNER_RADIUS_M, xfarOut);
    }

    // Fill nearest cells first so cap prioritizes visible midground
    this.jobQueue.sort((a, b) => a.distM - b.distM);
  }

  private stepRebuild(): void {
    const world = this.world!;
    const sampleAt = this.sampleFn!;
    const t0 = performance.now();

    while (this.jobCursor < this.jobQueue.length) {
      if (this.stageTotal >= FAR_TOTAL_MAX_INSTANCES) {
        this.jobCursor = this.jobQueue.length;
        break;
      }
      const job = this.jobQueue[this.jobCursor++];
      const pool = job.band === 'far' ? this.farPool : this.xfarPool;
      if (pool.stageConiferCount + pool.stageBroadCount >= pool.cap) continue;

      let packed = this.cache.get(job.key);
      if (!packed) {
        packed = generateFarSubCellInstances({
          band: job.band,
          sx: job.sx,
          sz: job.sz,
          cellSizeM: job.sizeM,
          originX: job.originX,
          originZ: job.originZ,
          spacingM: job.spacingM,
          sampleAt,
          heightAt: (wx, wz) => sampleWorldHeight(world, wx, wz, this.reliefScale),
          excludeAt: this.excludeFn,
        });
        this.cache.set(job.key, packed);
      }

      for (let i = 0; i < packed.length; i += FAR_INST_STRIDE) {
        if (this.stageTotal >= FAR_TOTAL_MAX_INSTANCES) break;
        if (pool.stageConiferCount + pool.stageBroadCount >= pool.cap) break;
        const x = packed[i];
        const y = packed[i + 1] - 0.8;
        const z = packed[i + 2];
        const w = packed[i + 3];
        const h = packed[i + 4];
        const sp = packed[i + 5];
        if (sp === 0) {
          writeInstanceMatrix(pool.stageConifer, pool.stageConiferCount++, x, y, z, w, h);
        } else {
          writeInstanceMatrix(pool.stageBroad, pool.stageBroadCount++, x, y, z, w, h);
        }
        this.stageTotal++;
      }

      if (performance.now() - t0 >= FAR_BUILD_BUDGET_MS) break;
    }

    // Atomic double-buffer swap once all queued sub-cells finish staging
    if (this.jobCursor >= this.jobQueue.length) {
      this.commitPool(this.farPool);
      this.commitPool(this.xfarPool);
    }
  }

  private commitPool(pool: BandPool): void {
    const cCount = pool.stageConiferCount;
    const bCount = pool.stageBroadCount;
    if (cCount > 0) {
      (pool.conifer.instanceMatrix.array as Float32Array).set(pool.stageConifer.subarray(0, cCount * 16));
      pool.conifer.instanceMatrix.needsUpdate = true;
    }
    pool.conifer.count = cCount;
    pool.conifer.visible = cCount > 0;

    if (bCount > 0) {
      (pool.broad.instanceMatrix.array as Float32Array).set(pool.stageBroad.subarray(0, bCount * 16));
      pool.broad.instanceMatrix.needsUpdate = true;
    }
    pool.broad.count = bCount;
    pool.broad.visible = bCount > 0;
    pool.activeCount = cCount + bCount;
  }

  private clearPools(): void {
    for (const p of [this.farPool, this.xfarPool]) {
      p.conifer.count = 0;
      p.conifer.visible = false;
      p.broad.count = 0;
      p.broad.visible = false;
      p.activeCount = 0;
    }
  }

  private getRenderStats(): { instances: number; triangles: number; drawCalls: number } {
    const instances = this.farPool.activeCount + this.xfarPool.activeCount;
    let drawCalls = 0;
    for (const p of [this.farPool, this.xfarPool]) {
      if (p.conifer.visible && p.conifer.count > 0) drawCalls++;
      if (p.broad.visible && p.broad.count > 0) drawCalls++;
    }
    return { instances, triangles: instances * 2, drawCalls };
  }

  dispose(): void {
    this.clearPools();
    this.cache.clear();
    this.parent.parent?.remove(this.parent);
    this.quadGeo.dispose();
    this.farPool.conifer.dispose();
    this.farPool.broad.dispose();
    this.farPool.coniferMat.dispose();
    this.farPool.broadMat.dispose();
    this.xfarPool.conifer.dispose();
    this.xfarPool.broad.dispose();
    this.xfarPool.coniferMat.dispose();
    this.xfarPool.broadMat.dispose();
  }
}
