/**
 * Instanced vegetation batches per ~256 m world cell, reusing the existing
 * ForestField instance generator and PSX foliage/bark textures.
 * Shared crossed-card geometry & materials keep memory tiny and FPS high.
 */

import * as THREE from 'three';
import { clamp } from '../core/math';
import { hash2D } from '../core/noise';
import type { BarkTextureSet } from '../textures/bark';
import type { FoliageTextureSet } from '../textures/foliage';
import type { WorldData } from '../worldBake/types';
import {
  generateCellInstances,
  generateGroundCoverInstances,
  sampleForestFieldUV,
  SPECIES_BIRCH,
  SPECIES_BROADLEAF,
  SPECIES_CONIFER,
  SPECIES_DWARF_PINE,
  SPECIES_NONE,
  SPECIES_OAK,
  SPECIES_SCOTS_PINE,
  SPECIES_TALL_PINE,
  type ForestField,
  type ForestSample,
  type GroundCoverKind,
} from '../world/forestField';
import type { TrunkCollider } from '../world/vegetation';
import { sampleWorldHeight } from './cellSlicer';
import type { CellGrid } from './types';

// Tuning constants for world-aligned bounded vegetation sub-cells
export const NEAR_SUBCELL_M = 64;
export const MID_SUBCELL_M = 128;
export const MID_INNER_GAP_M = 64;     // Mid sub-cell centers must be > nearRadiusM + 64 from player
export const BAND_HYSTERESIS_M = 20;   // Hysteresis deadband (m) to stop flapping while walking
export const NEAR_DENSITY_SCALE = 0.55; // ~2.9 m grid spacing (~484 grid points per 64 m sub-cell)
export const NEAR_MAX_INSTANCES = 850;
export const NEAR_GROUND_COVER_MAX = 1250;
export const NEAR_GROUND_COVER_RADIUS_M = 110;
export const MID_DENSITY_SCALE = 1.0;   // ~14 m grid spacing (~81 grid points per 128 m sub-cell)
export const MID_MAX_INSTANCES = 85;

interface SubCellSpec {
  key: string;
  band: 'near' | 'mid';
  sx: number;
  sz: number;
  sizeM: number;
  originX: number;
  originZ: number;
  distM: number;
}

interface CellVegBatch {
  band: 'near' | 'mid';
  centerX: number;
  centerZ: number;
  group: THREE.Group;
  groundGroup: THREE.Group | null;
  meshes: THREE.InstancedMesh[];
  trunks: TrunkCollider[];
  treeInstanceCount: number;
  treeTriangles: number;
  groundInstanceCount: number;
  groundTriangles: number;
  groundDrawCalls: number;
}

interface GroundUniforms {
  uTime: THREE.IUniform<number>;
  uPlayerPos: THREE.IUniform<THREE.Vector3>;
}

const GROUND_BAYER_GLSL = `
float cellBayer4(vec2 fragCoord) {
  int x = int(mod(fragCoord.x, 4.0));
  int y = int(mod(fragCoord.y, 4.0));
  int idx = x + y * 4;
  if (idx == 0) return 0.0 / 16.0;
  if (idx == 1) return 8.0 / 16.0;
  if (idx == 2) return 2.0 / 16.0;
  if (idx == 3) return 10.0 / 16.0;
  if (idx == 4) return 12.0 / 16.0;
  if (idx == 5) return 4.0 / 16.0;
  if (idx == 6) return 14.0 / 16.0;
  if (idx == 7) return 6.0 / 16.0;
  if (idx == 8) return 3.0 / 16.0;
  if (idx == 9) return 11.0 / 16.0;
  if (idx == 10) return 1.0 / 16.0;
  if (idx == 11) return 9.0 / 16.0;
  if (idx == 12) return 15.0 / 16.0;
  if (idx == 13) return 7.0 / 16.0;
  if (idx == 14) return 13.0 / 16.0;
  return 5.0 / 16.0;
}
`;

function buildCrossedCardGeo(): THREE.BufferGeometry {
  const hw = 0.5;
  const positions = new Float32Array([
    -hw, 0, 0, hw, 0, 0, -hw, 1, 0,
    hw, 0, 0, hw, 1, 0, -hw, 1, 0,
    0, 0, -hw, 0, 0, hw, 0, 1, -hw,
    0, 0, hw, 0, 1, hw, 0, 1, -hw,
  ]);
  const uvs = new Float32Array([
    0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1,
    0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

function makeCardMat(map: THREE.Texture, alphaTest = 0.48): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({
    map,
    color: 0xffffff,
    alphaTest,
    side: THREE.DoubleSide,
  });
}

function makeGroundCoverMat(
  map: THREE.Texture,
  u: GroundUniforms,
  swayAmp: number,
  fadeStartM = 48,
  fadeEndM = 78,
): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({
    map,
    color: 0xffffff,
    alphaTest: 0.48,
    side: THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () => `psx-cell-gc-${swayAmp.toFixed(2)}-${fadeStartM}-${fadeEndM}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = u.uTime;
    shader.uniforms.uPlayerPos = u.uPlayerPos;
    shader.uniforms.uSwayAmp = { value: swayAmp };
    shader.uniforms.uFadeStart = { value: fadeStartM };
    shader.uniforms.uFadeEnd = { value: fadeEndM };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform float uSwayAmp;
        varying vec2 vGcInstXZ;
        varying vec3 vGcWorldPos;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float weight = clamp(uv.y, 0.0, 1.0);
        float phase = 0.0;
        #ifdef USE_INSTANCING
          phase = instanceMatrix[3].x * 0.23 + instanceMatrix[3].z * 0.29;
        #endif
        float gust = sin(uTime * 2.1 + phase) * 0.65 + sin(uTime * 4.1 + phase * 1.4) * 0.35;
        float sway = gust * weight * weight * uSwayAmp;
        transformed.x += 0.85 * sway;
        transformed.z += 0.52 * sway;`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vec4 gcW = vec4(transformed, 1.0);
        vec4 gcI = vec4(0.0, 0.0, 0.0, 1.0);
        #ifdef USE_INSTANCING
          gcW = instanceMatrix * gcW;
          gcI = instanceMatrix * gcI;
        #endif
        vGcWorldPos = (modelMatrix * gcW).xyz;
        vGcInstXZ = (modelMatrix * gcI).xz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uPlayerPos;
        uniform float uFadeStart;
        uniform float uFadeEnd;
        varying vec2 vGcInstXZ;
        varying vec3 vGcWorldPos;
        ${GROUND_BAYER_GLSL}`,
      )
      .replace(
        '#include <alphatest_fragment>',
        `#include <alphatest_fragment>
        float gcCamD = length(vGcInstXZ - uPlayerPos.xz);
        float gcFragD = length(vGcWorldPos.xz - uPlayerPos.xz);
        float gcVis = 1.0 - smoothstep(uFadeStart, uFadeEnd, gcCamD);
        if (gcFragD < 0.45) gcVis = 0.0;
        if (gcVis <= cellBayer4(gl_FragCoord.xy) + 0.02) discard;`,
      );
  };
  return mat;
}

function isBarkSet(bark: BarkTextureSet | THREE.Texture): bark is BarkTextureSet {
  return (bark as BarkTextureSet).spruce !== undefined;
}

export class CellVegetationSystem {
  private readonly parent = new THREE.Group();
  private readonly batches = new Map<string, CellVegBatch>();
  private readonly cardGeo: THREE.BufferGeometry;
  private readonly trunkGeo: THREE.BufferGeometry;
  private readonly groundUniforms: GroundUniforms = {
    uTime: { value: 0 },
    uPlayerPos: { value: new THREE.Vector3() },
  };
  private readonly mats: {
    conifer: THREE.MeshLambertMaterial;
    scotsPine: THREE.MeshLambertMaterial;
    tallPine: THREE.MeshLambertMaterial;
    oak: THREE.MeshLambertMaterial;
    broad: THREE.MeshLambertMaterial;
    birch: THREE.MeshLambertMaterial;
    dwarf: THREE.MeshLambertMaterial;
    bush: THREE.MeshLambertMaterial;
    berryBush: THREE.MeshLambertMaterial;
    juniperBush: THREE.MeshLambertMaterial;
    fern: THREE.MeshLambertMaterial;
    grassTuft: THREE.MeshLambertMaterial;
    tallGrass: THREE.MeshLambertMaterial;
    forestGrass: THREE.MeshLambertMaterial;
    spruceTrunk: THREE.MeshLambertMaterial;
    oakTrunk: THREE.MeshLambertMaterial;
    birchTrunk: THREE.MeshLambertMaterial;
    pineTrunk: THREE.MeshLambertMaterial;
    coniferClump: THREE.MeshLambertMaterial;
    broadClump: THREE.MeshLambertMaterial;
  };

  private world: WorldData | null = null;
  private grid: CellGrid | null = null;
  private fields: ForestField[] = [];
  private reliefScale = 1;
  private densityScale = 1;
  private excludeAt: ((wx: number, wz: number) => boolean) | null = null;
  private readonly _mat = new THREE.Matrix4();
  private readonly _pos = new THREE.Vector3();
  private readonly _quat = new THREE.Quaternion();
  private readonly _scale = new THREE.Vector3();
  private readonly _yAxis = new THREE.Vector3(0, 1, 0);

  constructor(scene: THREE.Scene, foliage: FoliageTextureSet, bark: BarkTextureSet | THREE.Texture) {
    this.parent.name = 'cell-vegetation-root';
    scene.add(this.parent);

    this.cardGeo = buildCrossedCardGeo();
    this.trunkGeo = new THREE.CylinderGeometry(0.32, 0.52, 1, 4, 1);
    this.trunkGeo.translate(0, 0.5, 0);

    const spruceTex = isBarkSet(bark) ? bark.spruce : bark;
    const oakTex = isBarkSet(bark) ? bark.oak : bark;
    const birchTex = isBarkSet(bark) ? bark.birch : bark;
    const pineTex = isBarkSet(bark) ? bark.pine : bark;

    this.mats = {
      conifer: makeCardMat(foliage.conifer),
      scotsPine: makeCardMat(foliage.scotsPine),
      tallPine: makeCardMat(foliage.tallPine),
      oak: makeCardMat(foliage.oak),
      broad: makeCardMat(foliage.broadleaf),
      birch: makeCardMat(foliage.birch),
      dwarf: makeCardMat(foliage.dwarfPine),
      bush: makeGroundCoverMat(foliage.bush, this.groundUniforms, 0.04, 54, 86),
      berryBush: makeGroundCoverMat(foliage.berryBush, this.groundUniforms, 0.04, 54, 86),
      juniperBush: makeGroundCoverMat(foliage.juniperBush, this.groundUniforms, 0.035, 54, 86),
      fern: makeGroundCoverMat(foliage.fern, this.groundUniforms, 0.055, 48, 78),
      grassTuft: makeGroundCoverMat(foliage.grassTuft, this.groundUniforms, 0.06, 44, 72),
      tallGrass: makeGroundCoverMat(foliage.tallGrass, this.groundUniforms, 0.075, 48, 78),
      forestGrass: makeGroundCoverMat(foliage.forestGrass, this.groundUniforms, 0.055, 44, 72),
      spruceTrunk: new THREE.MeshLambertMaterial({ map: spruceTex, color: 0xffffff }),
      oakTrunk: new THREE.MeshLambertMaterial({ map: oakTex, color: 0xffffff }),
      birchTrunk: new THREE.MeshLambertMaterial({ map: birchTex, color: 0xffffff }),
      pineTrunk: new THREE.MeshLambertMaterial({ map: pineTex, color: 0xffffff }),
      coniferClump: makeCardMat(foliage.coniferClump),
      broadClump: makeCardMat(foliage.broadleafClump),
    };
  }

  setWorld(world: WorldData, grid: CellGrid, reliefScale = 1, densityScale = 1): void {
    this.clearBatches();
    this.world = world;
    this.grid = grid;
    this.reliefScale = reliefScale;
    this.densityScale = densityScale;
    this.fields = world.tiles.map((t) => ({
      tile: t.coord,
      size: t.forest.size,
      density: t.forest.density,
      species: t.forest.species,
      heightScale: t.forest.heightScale,
      shrubDensity: t.forest.shrubDensity,
      coverage: t.forest.coverage,
    }));
  }

  setVisible(visible: boolean): void {
    this.parent.visible = visible;
  }

  setExclusionPredicate(fn: ((wx: number, wz: number) => boolean) | null): void {
    this.excludeAt = fn;
    this.clearBatches();
  }

  setDensityScale(scale: number): void {
    const next = clamp(scale, 0.2, 1.8);
    if (Math.abs(next - this.densityScale) < 0.05) return;
    this.densityScale = next;
    this.clearBatches();
  }

  sampleForestAt(wx: number, wz: number): ForestSample | null {
    const w = this.world;
    if (!w) return null;
    const b = w.worldBounds;
    if (wx < b.minX || wx > b.maxX || wz < b.minZ || wz > b.maxZ) return null;
    const tileSizeM = w.origin.tileSizeM;
    const fx = (wx - b.minX) / tileSizeM;
    const fz = (wz - b.minZ) / tileSizeM;
    const gx = clamp(Math.floor(fx), 0, w.gridSize - 1);
    const gy = clamp(Math.floor(fz), 0, w.gridSize - 1);
    const field = this.fields[gy * w.gridSize + gx];
    if (!field) return null;
    return sampleForestFieldUV(field, clamp(fx - gx, 0, 1), clamp(fz - gy, 0, 1));
  }

  collectNearbyTrunks(px: number, pz: number, radiusM: number, out: TrunkCollider[]): void {
    out.length = 0;
    const rSq = radiusM * radiusM;
    for (const batch of this.batches.values()) {
      if (batch.band !== 'near' || !batch.group.visible) continue;
      for (let i = 0; i < batch.trunks.length; i++) {
        const t = batch.trunks[i];
        const dx = t.x - px;
        const dz = t.z - pz;
        if (dx * dx + dz * dz <= rSq) out.push(t);
      }
    }
  }

  /**
   * Synchronizes world-aligned 64 m near / 128 m mid vegetation sub-cells from the
   * player position (clipped to world bounds), building up to `budgetMs` per frame.
   */
  update(
    playerX: number,
    playerZ: number,
    nearRadiusM: number,
    midRadiusM: number,
    budgetMs = 2.0,
    elapsedSec?: number,
  ): { cells: number; instances: number; triangles: number; drawCalls: number } {
    this.groundUniforms.uPlayerPos.value.set(playerX, 0, playerZ);
    this.groundUniforms.uTime.value = elapsedSec ?? performance.now() * 0.001;

    if (!this.world || !this.grid || !this.parent.visible) {
      return { cells: 0, instances: 0, triangles: 0, drawCalls: 0 };
    }

    const wb = this.world.worldBounds;
    const desired = new Map<string, SubCellSpec>();

    // NEAR band: 64 m sub-cells within nearRadiusM (+ hysteresis if already active)
    {
      const S = NEAR_SUBCELL_M;
      const searchR = nearRadiusM + BAND_HYSTERESIS_M;
      const maxSx = Math.ceil(wb.widthM / S) - 1;
      const maxSz = Math.ceil(wb.depthM / S) - 1;
      const minSx = Math.max(0, Math.floor((playerX - searchR - wb.minX) / S));
      const hiSx = Math.min(maxSx, Math.floor((playerX + searchR - wb.minX) / S));
      const minSz = Math.max(0, Math.floor((playerZ - searchR - wb.minZ) / S));
      const hiSz = Math.min(maxSz, Math.floor((playerZ + searchR - wb.minZ) / S));

      for (let sz = minSz; sz <= hiSz; sz++) {
        const originZ = wb.minZ + sz * S;
        const cz = originZ + S * 0.5;
        for (let sx = minSx; sx <= hiSx; sx++) {
          const originX = wb.minX + sx * S;
          const cx = originX + S * 0.5;
          const distM = Math.hypot(cx - playerX, cz - playerZ);
          const key = `near:${S}:${sx},${sz}`;
          const cutoff = this.batches.has(key) ? nearRadiusM + BAND_HYSTERESIS_M : nearRadiusM;
          if (distM <= cutoff) {
            desired.set(key, { key, band: 'near', sx, sz, sizeM: S, originX, originZ, distM });
          }
        }
      }
    }

    // MID band: 128 m sub-cells with center > nearRadiusM + 64 and <= midRadiusM (with hysteresis)
    {
      const S = MID_SUBCELL_M;
      const innerCut = nearRadiusM + MID_INNER_GAP_M;
      const searchR = midRadiusM + BAND_HYSTERESIS_M;
      const maxSx = Math.ceil(wb.widthM / S) - 1;
      const maxSz = Math.ceil(wb.depthM / S) - 1;
      const minSx = Math.max(0, Math.floor((playerX - searchR - wb.minX) / S));
      const hiSx = Math.min(maxSx, Math.floor((playerX + searchR - wb.minX) / S));
      const minSz = Math.max(0, Math.floor((playerZ - searchR - wb.minZ) / S));
      const hiSz = Math.min(maxSz, Math.floor((playerZ + searchR - wb.minZ) / S));

      for (let sz = minSz; sz <= hiSz; sz++) {
        const originZ = wb.minZ + sz * S;
        const cz = originZ + S * 0.5;
        for (let sx = minSx; sx <= hiSx; sx++) {
          const originX = wb.minX + sx * S;
          const cx = originX + S * 0.5;
          const distM = Math.hypot(cx - playerX, cz - playerZ);
          const key = `mid:${S}:${sx},${sz}`;
          const active = this.batches.has(key);
          const minD = active ? innerCut - BAND_HYSTERESIS_M : innerCut;
          const maxD = active ? midRadiusM + BAND_HYSTERESIS_M : midRadiusM;
          if (distM > minD && distM <= maxD) {
            desired.set(key, { key, band: 'mid', sx, sz, sizeM: S, originX, originZ, distM });
          }
        }
      }
    }

    // Dispose out-of-range batches
    for (const [key, batch] of this.batches) {
      if (!desired.has(key)) {
        this.disposeBatch(batch);
        this.batches.delete(key);
      } else {
        batch.group.visible = true;
      }
    }

    // Build nearest missing batches within frame time budget
    const toBuild = Array.from(desired.values())
      .filter((d) => !this.batches.has(d.key))
      .sort((a, b) => a.distM - b.distM);

    const t0 = performance.now();
    for (const item of toBuild) {
      const batch = this.buildSubCellBatch(item);
      this.batches.set(item.key, batch);
      this.parent.add(batch.group);
      if (performance.now() - t0 >= budgetMs) break;
    }

    let cells = 0;
    let instances = 0;
    let triangles = 0;
    let drawCalls = 0;
    for (const batch of this.batches.values()) {
      if (!batch.group.visible) continue;
      let groundVisible = false;
      if (batch.groundGroup) {
        const d = Math.hypot(batch.centerX - playerX, batch.centerZ - playerZ);
        groundVisible = d <= NEAR_GROUND_COVER_RADIUS_M;
        batch.groundGroup.visible = groundVisible;
      }
      const batchInst = batch.treeInstanceCount + (groundVisible ? batch.groundInstanceCount : 0);
      if (batchInst === 0) continue;
      cells++;
      instances += batchInst;
      triangles += batch.treeTriangles + (groundVisible ? batch.groundTriangles : 0);
      drawCalls +=
        batch.meshes.length -
        batch.groundDrawCalls +
        (groundVisible ? batch.groundDrawCalls : 0);
    }
    return { cells, instances, triangles, drawCalls };
  }

  private buildSubCellBatch(sub: SubCellSpec): CellVegBatch {
    const world = this.world!;
    const band = sub.band;
    const group = new THREE.Group();
    group.name = `veg-${sub.key}`;
    const groundGroup = band === 'near' ? new THREE.Group() : null;
    if (groundGroup) {
      groundGroup.name = `gc-${sub.key}`;
      group.add(groundGroup);
    }
    const meshes: THREE.InstancedMesh[] = [];
    const trunks: TrunkCollider[] = [];

    const maxInst = band === 'near' ? NEAR_MAX_INSTANCES : MID_MAX_INSTANCES;
    const densityMult = band === 'near' ? NEAR_DENSITY_SCALE : MID_DENSITY_SCALE;
    const rawInstances = generateCellInstances({
      cellX: sub.sx,
      cellZ: sub.sz,
      cellSizeM: sub.sizeM,
      originX: sub.originX,
      originZ: sub.originZ,
      band,
      densityScale: this.densityScale * densityMult,
      maxInstances: maxInst,
      sampleAt: (wx, wz) => this.sampleForestAt(wx, wz),
    });

    const buckets = new Map<string, number[]>();
    const pushMat = (bucket: string, x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw: number) => {
      let arr = buckets.get(bucket);
      if (!arr) { arr = []; buckets.set(bucket, arr); }
      this._pos.set(x, y, z);
      this._quat.setFromAxisAngle(this._yAxis, yaw);
      this._scale.set(sx, sy, sz);
      this._mat.compose(this._pos, this._quat, this._scale);
      const e = this._mat.elements;
      for (let k = 0; k < 16; k++) arr.push(e[k]);
    };

    for (const inst of rawInstances) {
      if (inst.species === SPECIES_NONE) continue;
      if (this.excludeAt && this.excludeAt(inst.wx, inst.wz)) continue;
      const y = sampleWorldHeight(world, inst.wx, inst.wz, this.reliefScale);
      if (y === null) continue;

      if (band === 'mid') {
        const isConifer =
          inst.species === SPECIES_CONIFER ||
          inst.species === SPECIES_SCOTS_PINE ||
          inst.species === SPECIES_TALL_PINE ||
          inst.species === SPECIES_DWARF_PINE;
        pushMat(isConifer ? 'coniferClump' : 'broadClump', inst.wx, y - 0.6, inst.wz, inst.widthM, inst.heightM, inst.widthM, inst.yaw);
        continue;
      }

      if (inst.isUndergrowth) {
        const roll = hash2D(Math.round(inst.wx), Math.round(inst.wz), 6311);
        const isConifer =
          inst.species === SPECIES_CONIFER ||
          inst.species === SPECIES_SCOTS_PINE ||
          inst.species === SPECIES_TALL_PINE ||
          inst.species === SPECIES_DWARF_PINE;
        const ugKey: GroundCoverKind = isConifer
          ? roll > 0.62 ? 'juniperBush' : roll > 0.28 ? 'fern' : 'berryBush'
          : roll > 0.60 ? 'bush' : roll > 0.25 ? 'fern' : 'berryBush';
        pushMat(ugKey, inst.wx, y - 0.14, inst.wz, inst.widthM, inst.heightM, inst.widthM, inst.yaw);
        continue;
      }

      const sp = inst.species;
      const crownKey =
        sp === SPECIES_CONIFER
          ? 'conifer'
          : sp === SPECIES_SCOTS_PINE
            ? 'scotsPine'
            : sp === SPECIES_TALL_PINE
              ? 'tallPine'
              : sp === SPECIES_OAK
                ? 'oak'
                : sp === SPECIES_BROADLEAF
                  ? 'broad'
                  : sp === SPECIES_BIRCH
                    ? 'birch'
                    : 'dwarf';

      const crownBaseFrac =
        sp === SPECIES_DWARF_PINE
          ? 0.0
          : sp === SPECIES_CONIFER
            ? 0.12
            : sp === SPECIES_TALL_PINE
              ? 0.24
              : sp === SPECIES_SCOTS_PINE
                ? 0.40
                : sp === SPECIES_OAK
                  ? 0.24
                  : 0.28;
      const crownH = inst.heightM * (1 - crownBaseFrac);
      pushMat(
        crownKey,
        inst.wx,
        y - 0.3 + inst.heightM * crownBaseFrac,
        inst.wz,
        inst.widthM,
        crownH,
        inst.widthM,
        inst.yaw,
      );

      if (inst.trunkRadiusM > 0 && sp !== SPECIES_DWARF_PINE) {
        const trunkKey =
          sp === SPECIES_BIRCH
            ? 'birchTrunk'
            : sp === SPECIES_SCOTS_PINE || sp === SPECIES_TALL_PINE
              ? 'pineTrunk'
              : sp === SPECIES_OAK || sp === SPECIES_BROADLEAF
                ? 'oakTrunk'
                : 'spruceTrunk';
        const trunkFrac =
          sp === SPECIES_SCOTS_PINE
            ? 0.72
            : sp === SPECIES_TALL_PINE
              ? 0.68
              : sp === SPECIES_BIRCH
                ? 0.64
                : 0.58;
        pushMat(
          trunkKey,
          inst.wx,
          y - 0.3,
          inst.wz,
          inst.trunkRadiusM * 2,
          inst.heightM * trunkFrac,
          inst.trunkRadiusM * 2,
          inst.yaw,
        );
        trunks.push({ x: inst.wx, z: inst.wz, radius: inst.trunkRadiusM });
      }
    }

    // Separate dense ground-cover pass (grass tufts, tall grass, forest grass, ferns, low shrubs)
    if (band === 'near') {
      const groundItems = generateGroundCoverInstances({
        cellX: sub.sx,
        cellZ: sub.sz,
        cellSizeM: sub.sizeM,
        originX: sub.originX,
        originZ: sub.originZ,
        densityScale: this.densityScale * 0.95,
        maxInstances: NEAR_GROUND_COVER_MAX,
        sampleAt: (wx, wz) => this.sampleForestAt(wx, wz),
      });
      for (const gc of groundItems) {
        if (this.excludeAt && this.excludeAt(gc.wx, gc.wz)) continue;
        const y = sampleWorldHeight(world, gc.wx, gc.wz, this.reliefScale);
        if (y === null) continue;
        pushMat(gc.kind, gc.wx, y - 0.08, gc.wz, gc.widthM, gc.heightM, gc.widthM, gc.yaw);
      }
    }

    let treeInstanceCount = 0;
    let treeTriangles = 0;
    let groundInstanceCount = 0;
    let groundTriangles = 0;
    let groundDrawCalls = 0;

    const addMesh = (
      key: string,
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      trisPerInst: number,
      targetGroup: THREE.Group,
      isGround: boolean,
    ) => {
      const data = buckets.get(key);
      if (!data || data.length === 0) return;
      const count = data.length / 16;
      const im = new THREE.InstancedMesh(geo, mat, count);
      im.instanceMatrix.array.set(data);
      im.instanceMatrix.needsUpdate = true;
      im.frustumCulled = true;
      im.computeBoundingSphere();
      targetGroup.add(im);
      meshes.push(im);
      if (isGround) {
        groundInstanceCount += count;
        groundTriangles += count * trisPerInst;
        groundDrawCalls++;
      } else {
        treeInstanceCount += count;
        treeTriangles += count * trisPerInst;
      }
    };

    addMesh('conifer', this.cardGeo, this.mats.conifer, 4, group, false);
    addMesh('scotsPine', this.cardGeo, this.mats.scotsPine, 4, group, false);
    addMesh('tallPine', this.cardGeo, this.mats.tallPine, 4, group, false);
    addMesh('oak', this.cardGeo, this.mats.oak, 4, group, false);
    addMesh('broad', this.cardGeo, this.mats.broad, 4, group, false);
    addMesh('birch', this.cardGeo, this.mats.birch, 4, group, false);
    addMesh('dwarf', this.cardGeo, this.mats.dwarf, 4, group, false);
    addMesh('spruceTrunk', this.trunkGeo, this.mats.spruceTrunk, 16, group, false);
    addMesh('oakTrunk', this.trunkGeo, this.mats.oakTrunk, 16, group, false);
    addMesh('birchTrunk', this.trunkGeo, this.mats.birchTrunk, 16, group, false);
    addMesh('pineTrunk', this.trunkGeo, this.mats.pineTrunk, 16, group, false);
    addMesh('coniferClump', this.cardGeo, this.mats.coniferClump, 4, group, false);
    addMesh('broadClump', this.cardGeo, this.mats.broadClump, 4, group, false);

    if (groundGroup) {
      addMesh('bush', this.cardGeo, this.mats.bush, 4, groundGroup, true);
      addMesh('berryBush', this.cardGeo, this.mats.berryBush, 4, groundGroup, true);
      addMesh('juniperBush', this.cardGeo, this.mats.juniperBush, 4, groundGroup, true);
      addMesh('fern', this.cardGeo, this.mats.fern, 4, groundGroup, true);
      addMesh('grassTuft', this.cardGeo, this.mats.grassTuft, 4, groundGroup, true);
      addMesh('tallGrass', this.cardGeo, this.mats.tallGrass, 4, groundGroup, true);
      addMesh('forestGrass', this.cardGeo, this.mats.forestGrass, 4, groundGroup, true);
    }

    return {
      band,
      centerX: sub.originX + sub.sizeM * 0.5,
      centerZ: sub.originZ + sub.sizeM * 0.5,
      group,
      groundGroup,
      meshes,
      trunks,
      treeInstanceCount,
      treeTriangles,
      groundInstanceCount,
      groundTriangles,
      groundDrawCalls,
    };
  }

  private disposeBatch(batch: CellVegBatch): void {
    this.parent.remove(batch.group);
    for (const m of batch.meshes) {
      m.dispose();
    }
  }

  private clearBatches(): void {
    for (const batch of this.batches.values()) {
      this.disposeBatch(batch);
    }
    this.batches.clear();
  }

  dispose(): void {
    this.clearBatches();
    this.parent.parent?.remove(this.parent);
    this.cardGeo.dispose();
    this.trunkGeo.dispose();
    Object.values(this.mats).forEach((m) => m.dispose());
  }
}
