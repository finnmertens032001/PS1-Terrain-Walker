/**
 * Instanced vegetation batches per ~256 m world cell, reusing the existing
 * ForestField instance generator and PSX foliage/bark textures.
 * Shared crossed-card geometry & materials keep memory tiny and FPS high.
 */

import * as THREE from 'three';
import { clamp } from '../core/math';
import type { FoliageTextureSet } from '../textures/foliage';
import type { WorldData } from '../worldBake/types';
import {
  generateCellInstances,
  sampleForestFieldUV,
  SPECIES_BIRCH,
  SPECIES_BROADLEAF,
  SPECIES_CONIFER,
  SPECIES_DWARF_PINE,
  SPECIES_NONE,
  type ForestField,
  type ForestSample,
} from '../world/forestField';
import type { TrunkCollider } from '../world/vegetation';
import { sampleWorldHeight } from './cellSlicer';
import type { CellGrid } from './types';

// Tuning constants for world-aligned bounded vegetation sub-cells
export const NEAR_SUBCELL_M = 64;
export const MID_SUBCELL_M = 128;
export const MID_INNER_GAP_M = 64;     // Mid sub-cell centers must be > nearRadiusM + 64 from player
export const BAND_HYSTERESIS_M = 20;   // Hysteresis deadband (m) to stop flapping while walking
export const NEAR_DENSITY_SCALE = 0.25; // ~4.3 m grid spacing (~225 grid points per 64 m sub-cell)
export const NEAR_MAX_INSTANCES = 320;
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
  group: THREE.Group;
  meshes: THREE.InstancedMesh[];
  trunks: TrunkCollider[];
  instanceCount: number;
  triangles: number;
}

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

export class CellVegetationSystem {
  private readonly parent = new THREE.Group();
  private readonly batches = new Map<string, CellVegBatch>();
  private readonly cardGeo: THREE.BufferGeometry;
  private readonly trunkGeo: THREE.BufferGeometry;
  private readonly mats: {
    conifer: THREE.MeshLambertMaterial;
    broad: THREE.MeshLambertMaterial;
    birch: THREE.MeshLambertMaterial;
    dwarf: THREE.MeshLambertMaterial;
    bush: THREE.MeshLambertMaterial;
    trunk: THREE.MeshLambertMaterial;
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

  constructor(scene: THREE.Scene, foliage: FoliageTextureSet, bark: THREE.Texture) {
    this.parent.name = 'cell-vegetation-root';
    scene.add(this.parent);

    this.cardGeo = buildCrossedCardGeo();
    this.trunkGeo = new THREE.CylinderGeometry(0.32, 0.52, 1, 4, 1);
    this.trunkGeo.translate(0, 0.5, 0);

    this.mats = {
      conifer: makeCardMat(foliage.conifer),
      broad: makeCardMat(foliage.broadleaf),
      birch: makeCardMat(foliage.birch),
      dwarf: makeCardMat(foliage.dwarfPine),
      bush: makeCardMat(foliage.bush),
      trunk: new THREE.MeshLambertMaterial({ map: bark, color: 0xffffff }),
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
  ): { cells: number; instances: number; triangles: number; drawCalls: number } {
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
      if (!batch.group.visible || batch.instanceCount === 0) continue;
      cells++;
      instances += batch.instanceCount;
      triangles += batch.triangles;
      drawCalls += batch.meshes.length;
    }
    return { cells, instances, triangles, drawCalls };
  }

  private buildSubCellBatch(sub: SubCellSpec): CellVegBatch {
    const world = this.world!;
    const band = sub.band;
    const group = new THREE.Group();
    group.name = `veg-${sub.key}`;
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
        const key = inst.species === SPECIES_CONIFER || inst.species === SPECIES_DWARF_PINE
          ? 'coniferClump'
          : 'broadClump';
        pushMat(key, inst.wx, y - 0.6, inst.wz, inst.widthM, inst.heightM, inst.widthM, inst.yaw);
        continue;
      }

      if (inst.isUndergrowth) {
        pushMat('bush', inst.wx, y - 0.15, inst.wz, inst.widthM, inst.heightM, inst.widthM, inst.yaw);
        continue;
      }

      const key =
        inst.species === SPECIES_CONIFER
          ? 'conifer'
          : inst.species === SPECIES_BROADLEAF
            ? 'broad'
            : inst.species === SPECIES_BIRCH
              ? 'birch'
              : 'dwarf';
      pushMat(key, inst.wx, y - 0.3, inst.wz, inst.widthM, inst.heightM, inst.widthM, inst.yaw);

      if (inst.trunkRadiusM > 0 && inst.species !== SPECIES_DWARF_PINE) {
        pushMat('trunk', inst.wx, y - 0.25, inst.wz, inst.trunkRadiusM * 2, inst.heightM * 0.45, inst.trunkRadiusM * 2, inst.yaw);
        trunks.push({ x: inst.wx, z: inst.wz, radius: inst.trunkRadiusM });
      }
    }

    let instanceCount = 0;
    let triangles = 0;
    const addMesh = (key: string, geo: THREE.BufferGeometry, mat: THREE.Material, trisPerInst: number) => {
      const data = buckets.get(key);
      if (!data || data.length === 0) return;
      const count = data.length / 16;
      const im = new THREE.InstancedMesh(geo, mat, count);
      im.instanceMatrix.array.set(data);
      im.instanceMatrix.needsUpdate = true;
      im.frustumCulled = true;
      im.computeBoundingSphere();
      group.add(im);
      meshes.push(im);
      instanceCount += count;
      triangles += count * trisPerInst;
    };

    addMesh('conifer', this.cardGeo, this.mats.conifer, 4);
    addMesh('broad', this.cardGeo, this.mats.broad, 4);
    addMesh('birch', this.cardGeo, this.mats.birch, 4);
    addMesh('dwarf', this.cardGeo, this.mats.dwarf, 4);
    addMesh('bush', this.cardGeo, this.mats.bush, 4);
    addMesh('trunk', this.trunkGeo, this.mats.trunk, 16);
    addMesh('coniferClump', this.cardGeo, this.mats.coniferClump, 4);
    addMesh('broadClump', this.cardGeo, this.mats.broadClump, 4);

    return { band, group, meshes, trunks, instanceCount, triangles };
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
