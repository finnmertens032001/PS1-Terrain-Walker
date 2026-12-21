/**
 * Time-sliced LRU manager for 3D cave Surface Nets chunks (32 m cubes, ~3.2 m voxels).
 * Batches active chunks by parent z13 tile into <= 6 merged meshes (typically 1 draw call)
 * and enforces the <= 40k triangle budget.
 */

import * as THREE from 'three';
import { clamp } from '../core/math';
import type { PsxSharedUniforms } from '../style/psxShaderChunks';
import type { WorldData } from '../worldBake/types';
import { sampleWorldHeight } from '../worldCells/cellSlicer';
import type { CaveCarveField } from './carveField';
import { createCaveMaterial } from './caveMaterial';
import {
  CAVE_CHUNK_CELLS,
  CAVE_CHUNK_SIZE_M,
  CAVE_MESH_BUILD_BUDGET_MS,
  CAVE_MESH_LRU_MAX,
  CAVE_MESH_MAX_DRAW_CALLS,
  CAVE_MESH_MAX_TRIANGLES,
  CAVE_MESH_RADIUS_M,
  CAVE_OVERLAP_MARGIN_M,
  CAVE_SURFACE_CHUNK_BAND_M,
  CAVE_VOXEL_SIZE_M,
} from './constants';
import { getEntrancesNearBounds, sampleSolidDensity, sampleSolidNormal } from './density';
import { buildSurfaceNetChunk, type SurfaceNetMeshData } from './surfaceNets';
import type { CaveEntrance, CaveWorldData } from './types';

export interface CaveMeshStats {
  chunksCached: number;
  chunksActive: number;
  buildQueue: number;
  triangles: number;
  drawCalls: number;
  debugActive: boolean;
}

interface ChunkSpec {
  key: string;
  cx: number;
  cy: number;
  cz: number;
  ox: number;
  oy: number;
  oz: number;
  tileIndex: number;
  distSq: number;
}

interface CachedChunk {
  key: string;
  tileIndex: number;
  mesh: SurfaceNetMeshData | null;
  uvs: Float32Array | null;
}

interface TileBatchMesh {
  tileIndex: number;
  mesh: THREE.Mesh;
  material: THREE.MeshLambertMaterial;
}

function packChunkKey(cx: number, cy: number, cz: number): string {
  return `${cx},${cy},${cz}`;
}

export class CaveMeshManager {
  private readonly group = new THREE.Group();
  private readonly debugGroup = new THREE.Group();
  private readonly cliffMap: THREE.Texture;
  private readonly grimeMap: THREE.Texture;
  private readonly shared: PsxSharedUniforms;

  private world: WorldData | null = null;
  private caves: CaveWorldData | null = null;
  private field: CaveCarveField | null = null;
  private reliefScale = 1;
  private tileTextures: THREE.Texture[] = [];

  private readonly lru = new Map<string, CachedChunk>();
  private readonly tileBatches = new Map<number, TileBatchMesh>();
  private activeSpecs: ChunkSpec[] = [];
  private activeKeysSig = '';
  private buildQueue: ChunkSpec[] = [];
  private lastScanX = NaN;
  private lastScanY = NaN;
  private lastScanZ = NaN;
  private batchDirty = false;
  private debugVisible = false;
  private debugBuilt = false;
  private debugBuiltX = NaN;
  private debugBuiltZ = NaN;
  private visible = false;

  private stats: CaveMeshStats = {
    chunksCached: 0,
    chunksActive: 0,
    buildQueue: 0,
    triangles: 0,
    drawCalls: 0,
    debugActive: false,
  };

  constructor(
    scene: THREE.Scene,
    cliffMap: THREE.Texture,
    grimeMap: THREE.Texture,
    shared: PsxSharedUniforms,
  ) {
    this.cliffMap = cliffMap;
    this.grimeMap = grimeMap;
    this.shared = shared;
    this.group.name = 'cave-meshes';
    this.group.visible = false;
    this.debugGroup.name = 'cave-debug-volume';
    this.debugGroup.visible = false;
    scene.add(this.group, this.debugGroup);
  }

  setWorld(
    world: WorldData,
    caves: CaveWorldData | null,
    field: CaveCarveField | null,
    reliefScale: number,
    tileTextures: THREE.Texture[],
  ): void {
    this.clear();
    this.world = world;
    this.caves = caves;
    this.field = field;
    this.reliefScale = reliefScale;
    this.tileTextures = tileTextures;
    this.lastScanX = NaN;
    this.batchDirty = true;
    this.debugBuilt = false;
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.group.visible = visible;
    this.debugGroup.visible = visible && this.debugVisible;
  }

  setDebugVisible(visible: boolean): void {
    this.debugVisible = visible;
    this.debugGroup.visible = this.visible && visible;
    this.stats.debugActive = visible;
    if (!visible) {
      this.clearDebugMeshes();
    } else {
      this.debugBuilt = false;
    }
  }

  getStats(): CaveMeshStats {
    return this.stats;
  }

  update(playerX: number, playerY: number, playerZ: number): CaveMeshStats {
    if (!this.visible || !this.world || !this.caves || !this.field || this.caves.systems.length === 0) {
      return this.stats;
    }

    const moved =
      Number.isNaN(this.lastScanX) ||
      Math.hypot(playerX - this.lastScanX, playerY - this.lastScanY, playerZ - this.lastScanZ) > 12;

    if (moved) {
      this.scanChunksAround(playerX, playerY, playerZ);
      this.lastScanX = playerX;
      this.lastScanY = playerY;
      this.lastScanZ = playerZ;
    }

    // Time-slice chunk meshing (<= 2 ms / frame)
    if (this.buildQueue.length > 0) {
      const t0 = performance.now();
      while (this.buildQueue.length > 0) {
        const spec = this.buildQueue.shift()!;
        if (this.lru.has(spec.key)) continue;
        const built = this.buildChunk(spec);
        this.putLru(spec.key, built);
        if (built.mesh) this.batchDirty = true;
        if (performance.now() - t0 >= CAVE_MESH_BUILD_BUDGET_MS) break;
      }
    }

    if (this.batchDirty) {
      this.rebuildBatches();
      this.batchDirty = false;
    }

    if (this.debugVisible) {
      if (
        !this.debugBuilt ||
        Math.hypot(playerX - this.debugBuiltX, playerZ - this.debugBuiltZ) > 64
      ) {
        this.rebuildDebugVolume(playerX, playerZ);
        this.debugBuilt = true;
        this.debugBuiltX = playerX;
        this.debugBuiltZ = playerZ;
      }
    }

    this.stats.chunksCached = this.lru.size;
    this.stats.buildQueue = this.buildQueue.length;
    this.stats.debugActive = this.debugVisible;
    return this.stats;
  }

  private tileIndexAt(wx: number, wz: number): number {
    const w = this.world!;
    const wb = w.worldBounds;
    const fx = (wx - wb.minX) / w.origin.tileSizeM;
    const fz = (wz - wb.minZ) / w.origin.tileSizeM;
    const gx = clamp(Math.floor(fx), 0, w.gridSize - 1);
    const gy = clamp(Math.floor(fz), 0, w.gridSize - 1);
    return gy * w.gridSize + gx;
  }

  private scanChunksAround(px: number, py: number, pz: number): void {
    const caves = this.caves!;
    const world = this.world!;
    const cs = CAVE_CHUNK_SIZE_M;
    const r = CAVE_MESH_RADIUS_M;
    const rSq = (r + cs) * (r + cs);
    const pad = CAVE_VOXEL_SIZE_M;
    const desired = new Map<string, ChunkSpec>();

    const addChunk = (cx: number, cy: number, cz: number) => {
      const key = packChunkKey(cx, cy, cz);
      if (desired.has(key)) return;
      const ox = cx * cs;
      const oy = cy * cs;
      const oz = cz * cs;
      const dx = ox + cs * 0.5 - px;
      const dy = oy + cs * 0.5 - py;
      const dz = oz + cs * 0.5 - pz;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq > rSq) return;
      const tileIndex = this.tileIndexAt(ox + cs * 0.5, oz + cs * 0.5);
      desired.set(key, { key, cx, cy, cz, ox, oy, oz, tileIndex, distSq });
    };

    for (let i = 0; i < caves.systems.length; i++) {
      const sys = caves.systems[i];
      const sb = sys.bounds;
      if (sb.maxX + CAVE_OVERLAP_MARGIN_M < px - r || sb.minX - CAVE_OVERLAP_MARGIN_M > px + r) continue;
      if (sb.maxZ + CAVE_OVERLAP_MARGIN_M < pz - r || sb.minZ - CAVE_OVERLAP_MARGIN_M > pz + r) continue;

      // Chunks intersecting tubes
      for (let ti = 0; ti < sys.tubes.length; ti++) {
        const tb = sys.tubes[ti].bounds;
        const x0 = Math.floor((tb.minX - pad) / cs);
        const x1 = Math.floor((tb.maxX + pad) / cs);
        const y0 = Math.floor((tb.minY - pad) / cs);
        const y1 = Math.floor((tb.maxY + pad) / cs);
        const z0 = Math.floor((tb.minZ - pad) / cs);
        const z1 = Math.floor((tb.maxZ + pad) / cs);
        for (let cz = z0; cz <= z1; cz++) {
          for (let cy = y0; cy <= y1; cy++) {
            for (let cx = x0; cx <= x1; cx++) addChunk(cx, cy, cz);
          }
        }
      }

      // Chunks intersecting cavern chambers
      for (let ci = 0; ci < sys.chambers.length; ci++) {
        const cb = sys.chambers[ci].bounds;
        const x0 = Math.floor((cb.minX - pad) / cs);
        const x1 = Math.floor((cb.maxX + pad) / cs);
        const y0 = Math.floor((cb.minY - pad) / cs);
        const y1 = Math.floor((cb.maxY + pad) / cs);
        const z0 = Math.floor((cb.minZ - pad) / cs);
        const z1 = Math.floor((cb.maxZ + pad) / cs);
        for (let cz = z0; cz <= z1; cz++) {
          for (let cy = y0; cy <= y1; cy++) {
            for (let cx = x0; cx <= x1; cx++) addChunk(cx, cy, cz);
          }
        }
      }

      // Overlap margin collar chunks around every entrance mouth (covers removed terrain quads cleanly)
      for (let ei = 0; ei < sys.entrances.length; ei++) {
        const e = sys.entrances[ei];
        const em = e.radius + CAVE_OVERLAP_MARGIN_M + 10;
        const surfY = sampleWorldHeight(world, e.position.x, e.position.z, this.reliefScale) ?? e.position.y;
        const x0 = Math.floor((e.position.x - em) / cs);
        const x1 = Math.floor((e.position.x + em) / cs);
        const y0 = Math.floor((surfY - CAVE_SURFACE_CHUNK_BAND_M) / cs);
        const y1 = Math.floor((surfY + CAVE_SURFACE_CHUNK_BAND_M) / cs);
        const z0 = Math.floor((e.position.z - em) / cs);
        const z1 = Math.floor((e.position.z + em) / cs);
        for (let cz = z0; cz <= z1; cz++) {
          for (let cy = y0; cy <= y1; cy++) {
            for (let cx = x0; cx <= x1; cx++) addChunk(cx, cy, cz);
          }
        }
      }
    }

    const sorted = Array.from(desired.values()).sort((a, b) => a.distSq - b.distSq);
    this.activeSpecs = sorted;
    const nextSig = sorted.map((s) => s.key).join('|');
    if (nextSig !== this.activeKeysSig) {
      this.activeKeysSig = nextSig;
      this.batchDirty = true;
    }

    // Queue nearest uncached chunks
    const nextQueue: ChunkSpec[] = [];
    for (let i = 0; i < sorted.length; i++) {
      const s = sorted[i];
      const existing = this.lru.get(s.key);
      if (existing) {
        // Touch LRU entry
        this.lru.delete(s.key);
        this.lru.set(s.key, existing);
      } else {
        nextQueue.push(s);
      }
    }
    this.buildQueue = nextQueue;
  }

  private buildChunk(spec: ChunkSpec): CachedChunk {
    const world = this.world!;
    const field = this.field!;
    const caves = this.caves!;
    const cs = CAVE_CHUNK_SIZE_M;
    const relief = this.reliefScale;

    const nearbyEntrances: CaveEntrance[] = getEntrancesNearBounds(
      caves,
      spec.ox - CAVE_OVERLAP_MARGIN_M,
      spec.ox + cs + CAVE_OVERLAP_MARGIN_M,
      spec.oz - CAVE_OVERLAP_MARGIN_M,
      spec.oz + cs + CAVE_OVERLAP_MARGIN_M,
      CAVE_OVERLAP_MARGIN_M + 8,
    );

    const n = CAVE_CHUNK_CELLS;
    const nc = n + 1;
    const np = n + 2;
    const surfGrid = new Float32Array(np * np);
    for (let iz = 0; iz <= nc; iz++) {
      const wz = spec.oz + iz * CAVE_VOXEL_SIZE_M;
      for (let ix = 0; ix <= nc; ix++) {
        const wx = spec.ox + ix * CAVE_VOXEL_SIZE_M;
        surfGrid[iz * np + ix] = sampleWorldHeight(world, wx, wz, relief) ?? 0;
      }
    }
    const invStep = 1 / CAVE_VOXEL_SIZE_M;
    const heightAt = (wx: number, wz: number): number => {
      const fx = clamp((wx - spec.ox) * invStep, 0, nc - 1e-4);
      const fz = clamp((wz - spec.oz) * invStep, 0, nc - 1e-4);
      const ix = Math.floor(fx);
      const iz = Math.floor(fz);
      const tx = fx - ix;
      const tz = fz - iz;
      const r0 = iz * np + ix;
      const r1 = r0 + np;
      const h0 = surfGrid[r0] + (surfGrid[r0 + 1] - surfGrid[r0]) * tx;
      const h1 = surfGrid[r1] + (surfGrid[r1 + 1] - surfGrid[r1]) * tx;
      return h0 + (h1 - h0) * tz;
    };

    const mesh = buildSurfaceNetChunk({
      originX: spec.ox,
      originY: spec.oy,
      originZ: spec.oz,
      cells: n,
      voxelSizeM: CAVE_VOXEL_SIZE_M,
      heightAt,
      sampleSolid: (x, y, z) =>
        sampleSolidDensity(field, nearbyEntrances, heightAt, x, y, z),
      sampleNormal: (x, y, z) =>
        sampleSolidNormal(field, nearbyEntrances, heightAt, x, y, z, 1.6),
    });

    if (!mesh) {
      return { key: spec.key, tileIndex: spec.tileIndex, mesh: null, uvs: null };
    }

    // Compute exact parent z13 tile satellite UVs matching cellMesh.ts
    const tile = world.tiles[spec.tileIndex];
    const tileSizeM = world.origin.tileSizeM;
    const tileMinX = (tile.coord.x - world.origin.originTileX) * tileSizeM;
    const tileMinZ = (tile.coord.y - world.origin.originTileY) * tileSizeM;
    const uvs = new Float32Array(mesh.vertexCount * 2);
    for (let i = 0; i < mesh.vertexCount; i++) {
      const wx = mesh.positions[i * 3];
      const wz = mesh.positions[i * 3 + 2];
      uvs[i * 2] = clamp((wx - tileMinX) / tileSizeM, 0, 1);
      uvs[i * 2 + 1] = 1 - clamp((wz - tileMinZ) / tileSizeM, 0, 1);
    }

    return { key: spec.key, tileIndex: spec.tileIndex, mesh, uvs };
  }

  private putLru(key: string, val: CachedChunk): void {
    if (this.lru.has(key)) this.lru.delete(key);
    while (this.lru.size >= CAVE_MESH_LRU_MAX) {
      const oldest = this.lru.keys().next().value;
      if (oldest === undefined) break;
      this.lru.delete(oldest);
    }
    this.lru.set(key, val);
  }

  private rebuildBatches(): void {
    const grouped = new Map<number, CachedChunk[]>();
    let totalTris = 0;
    let activeChunks = 0;

    for (let i = 0; i < this.activeSpecs.length; i++) {
      const s = this.activeSpecs[i];
      const c = this.lru.get(s.key);
      if (!c || !c.mesh || !c.uvs) continue;
      if (totalTris + c.mesh.triangleCount > CAVE_MESH_MAX_TRIANGLES) break;
      if (!grouped.has(c.tileIndex) && grouped.size >= CAVE_MESH_MAX_DRAW_CALLS) continue;

      let list = grouped.get(c.tileIndex);
      if (!list) {
        list = [];
        grouped.set(c.tileIndex, list);
      }
      list.push(c);
      totalTris += c.mesh.triangleCount;
      activeChunks++;
    }

    // Remove unused tile batches
    for (const [ti, tb] of this.tileBatches) {
      if (!grouped.has(ti)) {
        this.group.remove(tb.mesh);
        tb.mesh.geometry.dispose();
        tb.material.dispose();
        this.tileBatches.delete(ti);
      }
    }

    // Merge each tile's active chunks into one BufferGeometry (1 draw call per tile)
    let drawCalls = 0;
    for (const [ti, list] of grouped) {
      let vTotal = 0;
      let iTotal = 0;
      for (const c of list) {
        vTotal += c.mesh!.vertexCount;
        iTotal += c.mesh!.indices.length;
      }

      const positions = new Float32Array(vTotal * 3);
      const normals = new Float32Array(vTotal * 3);
      const uvs = new Float32Array(vTotal * 2);
      const depths = new Float32Array(vTotal);
      const indices = new Uint32Array(iTotal);

      let vOff = 0;
      let iOff = 0;
      for (const c of list) {
        const m = c.mesh!;
        positions.set(m.positions, vOff * 3);
        normals.set(m.normals, vOff * 3);
        uvs.set(c.uvs!, vOff * 2);
        depths.set(m.depths, vOff);
        for (let k = 0; k < m.indices.length; k++) {
          indices[iOff + k] = m.indices[k] + vOff;
        }
        vOff += m.vertexCount;
        iOff += m.indices.length;
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geo.setAttribute('aCaveDepth', new THREE.BufferAttribute(depths, 1));
      geo.setIndex(new THREE.BufferAttribute(indices, 1));
      geo.computeBoundingSphere();

      let tb = this.tileBatches.get(ti);
      if (!tb) {
        const satTex = this.tileTextures[ti];
        const material = createCaveMaterial(satTex, this.cliffMap, this.grimeMap, this.shared);
        const mesh = new THREE.Mesh(geo, material);
        mesh.name = `cave-tile-batch-${ti}`;
        mesh.frustumCulled = false;
        this.group.add(mesh);
        tb = { tileIndex: ti, mesh, material };
        this.tileBatches.set(ti, tb);
      } else {
        tb.mesh.geometry.dispose();
        tb.mesh.geometry = geo;
      }
      drawCalls++;
    }

    this.stats.chunksActive = activeChunks;
    this.stats.triangles = totalTris;
    this.stats.drawCalls = drawCalls;
  }

  private rebuildDebugVolume(px: number, pz: number): void {
    this.clearDebugMeshes();
    if (!this.caves) return;
    const r = CAVE_MESH_RADIUS_M + 120;

    const tubeMat = new THREE.MeshBasicMaterial({
      color: 0xff6a2b,
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
      wireframe: false,
    });
    const sphereGeo = new THREE.SphereGeometry(1, 7, 5);
    const dummy = new THREE.Object3D();
    const matrices: THREE.Matrix4[] = [];

    for (const sys of this.caves.systems) {
      const sb = sys.bounds;
      if (sb.maxX < px - r || sb.minX > px + r || sb.maxZ < pz - r || sb.minZ > pz + r) continue;
      for (const tube of sys.tubes) {
        for (const p of tube.points) {
          if (Math.hypot(p.x - px, p.z - pz) > r) continue;
          dummy.position.set(p.x, p.y, p.z);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.setScalar(p.r);
          dummy.updateMatrix();
          matrices.push(dummy.matrix.clone());
        }
      }
      for (const ch of sys.chambers) {
        if (Math.hypot(ch.center.x - px, ch.center.z - pz) > r) continue;
        dummy.position.set(ch.center.x, ch.center.y, ch.center.z);
        dummy.rotation.set(0, ch.yaw, 0);
        dummy.scale.set(ch.rx, ch.ry, ch.rz);
        dummy.updateMatrix();
        matrices.push(dummy.matrix.clone());
      }
    }

    if (matrices.length === 0) {
      sphereGeo.dispose();
      tubeMat.dispose();
      return;
    }

    const inst = new THREE.InstancedMesh(sphereGeo, tubeMat, matrices.length);
    for (let i = 0; i < matrices.length; i++) inst.setMatrixAt(i, matrices[i]);
    inst.instanceMatrix.needsUpdate = true;
    inst.frustumCulled = false;
    this.debugGroup.add(inst);
  }

  private clearDebugMeshes(): void {
    const objs = this.debugGroup.children.slice();
    for (const obj of objs) {
      this.debugGroup.remove(obj);
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      }
    }
  }

  private clear(): void {
    this.lru.clear();
    this.activeSpecs = [];
    this.activeKeysSig = '';
    this.buildQueue = [];
    for (const tb of this.tileBatches.values()) {
      this.group.remove(tb.mesh);
      tb.mesh.geometry.dispose();
      tb.material.dispose();
    }
    this.tileBatches.clear();
    this.clearDebugMeshes();
    this.stats = {
      chunksCached: 0,
      chunksActive: 0,
      buildQueue: 0,
      triangles: 0,
      drawCalls: 0,
      debugActive: this.debugVisible,
    };
  }

  dispose(): void {
    this.clear();
    this.group.parent?.remove(this.group);
    this.debugGroup.parent?.remove(this.debugGroup);
  }
}
