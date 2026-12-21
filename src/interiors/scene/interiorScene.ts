/**
 * Isolated Three.js scene for Skyrim-style cave interiors (Stages 1–3).
 * Reuses:
 * - buildSurfaceNetChunk (src/caves/surfaceNets.ts)
 * - CaveAtmosphere (src/caves/caveAtmosphere.ts) — dark fog + flickering torch [L]
 * - CavePropsMeshManager (src/caves/cavePropsMesh.ts) — merged natural props (<= 3 draw calls)
 * - InteriorWaterManager (flat PS1 translucent dithered ankle-deep water in 'wet' caves)
 * - PsxSharedUniforms (snap/resolution)
 *
 * ZERO terrain, heightfield, sky, clouds, stars, weather, birds, or man-made props.
 * Total scene draw calls: 1 (rock) + 0..1 (wet water) + <= 3 (merged props) <= 5 (budget: <= 6).
 */

import * as THREE from 'three';
import { CaveAtmosphere } from '../../caves/caveAtmosphere';
import type { CaveCollisionQuery } from '../../caves/cavePhysics';
import { CavePropsMeshManager } from '../../caves/cavePropsMesh';
import { buildSurfaceNetChunk, type SurfaceNetMeshData } from '../../caves/surfaceNets';
import type { PsxSharedUniforms } from '../../style/psxShaderChunks';
import {
  INTERIOR_CHUNK_CELLS,
  INTERIOR_CHUNK_SIZE_M,
  INTERIOR_MAX_TRIANGLES,
  INTERIOR_MESH_BUILD_BUDGET_MS,
  INTERIOR_MESH_RADIUS_M,
  INTERIOR_VOXEL_SIZE_M,
} from '../layout/constants';
import {
  buildInteriorCarveBundle,
  createInteriorCollisionQuery,
  type InteriorCarveBundle,
} from '../layout/density';
import { generateInteriorLayout } from '../layout/generator';
import { INTERIOR_STYLE_PROFILES } from '../layout/styleProfiles';
import type { InteriorLayout, InteriorStyle } from '../layout/types';
import {
  checkInteriorExitTrigger,
  type InteriorExitCheck,
} from '../layout/exitTrigger';
import {
  createInteriorRockMaterial,
  type InteriorRockMaterialHandle,
} from './interiorMaterial';
import {
  createInteriorTexturePack,
  type InteriorTexturePack,
} from './interiorTextures';
import { InteriorWaterManager } from './interiorWater';

export interface InteriorSceneStats {
  seed: number;
  style: InteriorStyle;
  styleLabel: string;
  roomCount: number;
  chunksBuilt: number;
  chunksTotal: number;
  triangles: number;
  drawCalls: number;
  lanternOn: boolean;
}

interface ChunkCoord {
  key: string;
  cx: number;
  cy: number;
  cz: number;
  ox: number;
  oy: number;
  oz: number;
  distSq: number;
}

export class InteriorScene {
  readonly scene = new THREE.Scene();
  private readonly fog = new THREE.Fog(0x06080c, 3.0, 52.0);
  private readonly hemi = new THREE.HemisphereLight(0x283344, 0x181310, 0.55);
  private readonly fillLight = new THREE.DirectionalLight(0x6c7c96, 0.14);
  private readonly atmosphere: CaveAtmosphere;
  private readonly props: CavePropsMeshManager;
  private readonly textures: InteriorTexturePack;
  private readonly rockMatHandle: InteriorRockMaterialHandle;
  private readonly rockMat: THREE.MeshLambertMaterial;
  private readonly water: InteriorWaterManager;
  private rockMesh: THREE.Mesh | null = null;

  private layout: InteriorLayout | null = null;
  private bundle: InteriorCarveBundle | null = null;
  private collision: CaveCollisionQuery | null = null;

  private allCoords: ChunkCoord[] = [];
  private buildQueue: ChunkCoord[] = [];
  private readonly built = new Map<string, SurfaceNetMeshData | null>();
  private meshDirty = false;
  private rockTriangles = 0;

  constructor(
    cliffMap: THREE.Texture,
    grimeMap: THREE.Texture,
    shared: PsxSharedUniforms,
  ) {
    this.scene.background = new THREE.Color(0x06080c);
    this.scene.fog = this.fog;
    this.fillLight.position.set(10, 20, 12);
    this.scene.add(this.hemi, this.fillLight);

    this.atmosphere = new CaveAtmosphere(this.scene);
    this.textures = createInteriorTexturePack(cliffMap, grimeMap);
    this.props = new CavePropsMeshManager(this.scene, cliffMap);
    this.props.setVisible(true);
    this.rockMatHandle = createInteriorRockMaterial(this.textures, shared);
    this.rockMat = this.rockMatHandle.material;
    this.water = new InteriorWaterManager(this.textures.waterSurface);
  }

  getLayout(): InteriorLayout | null {
    return this.layout;
  }

  getCollision(): CaveCollisionQuery | null {
    return this.collision;
  }

  isLanternOn(): boolean {
    return this.atmosphere.isLanternOn();
  }

  toggleLantern(): boolean {
    return this.atmosphere.toggleLantern();
  }

  checkExitTrigger(x: number, footY: number, z: number): InteriorExitCheck {
    if (!this.layout) return { exit: null, hint: null };
    return checkInteriorExitTrigger(this.layout, x, footY, z);
  }

  load(seed: number, style: InteriorStyle = 'natural', entranceId = 0): InteriorLayout {
    this.clearMeshes();
    const layout = generateInteriorLayout(seed, style, entranceId);
    const bundle = buildInteriorCarveBundle(layout);
    const collision = createInteriorCollisionQuery(bundle);

    this.layout = layout;
    this.bundle = bundle;
    this.collision = collision;

    // Collect only 32 m chunks that actually overlap at least one room, passage, or entrance collar
    const cs = INTERIOR_CHUNK_SIZE_M;
    const b = bundle.system.bounds;
    const x0 = Math.floor(b.minX / cs);
    const x1 = Math.floor(b.maxX / cs);
    const y0 = Math.floor(b.minY / cs);
    const y1 = Math.floor(b.maxY / cs);
    const z0 = Math.floor(b.minZ / cs);
    const z1 = Math.floor(b.maxZ / cs);
    const coords: ChunkCoord[] = [];
    for (let cz = z0; cz <= z1; cz++) {
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const ox = cx * cs;
          const oy = cy * cs;
          const oz = cz * cs;
          let overlaps =
            ox <= 6 && ox + cs >= -6 && oy <= 9 && oy + cs >= -3 && oz <= 9 && oz + cs >= -16;
          if (!overlaps) {
            for (let i = 0; i < bundle.system.chambers.length; i++) {
              const cb = bundle.system.chambers[i].bounds;
              if (
                ox <= cb.maxX && ox + cs >= cb.minX &&
                oy <= cb.maxY && oy + cs >= cb.minY &&
                oz <= cb.maxZ && oz + cs >= cb.minZ
              ) {
                overlaps = true;
                break;
              }
            }
          }
          if (!overlaps) {
            for (let i = 0; i < bundle.system.tubes.length; i++) {
              const tb = bundle.system.tubes[i].bounds;
              if (
                ox <= tb.maxX && ox + cs >= tb.minX &&
                oy <= tb.maxY && oy + cs >= tb.minY &&
                oz <= tb.maxZ && oz + cs >= tb.minZ
              ) {
                overlaps = true;
                break;
              }
            }
          }
          if (!overlaps) continue;
          const distSq = (ox + cs * 0.5) ** 2 + (oy + cs * 0.5) ** 2 + (oz + cs * 0.5) ** 2;
          coords.push({ key: `${cx},${cy},${cz}`, cx, cy, cz, ox, oy, oz, distSq });
        }
      }
    }
    coords.sort((a, b2) => a.distSq - b2.distSq);
    this.allCoords = coords;
    this.buildQueue = coords.slice();

    // Immediately mesh the nearest few chunks around spawn so frame 1 is never empty
    for (let i = 0; i < Math.min(4, this.buildQueue.length); i++) {
      const c = this.buildQueue.shift()!;
      const mesh = this.buildChunk(c);
      this.built.set(c.key, mesh);
      if (mesh) this.meshDirty = true;
    }
    if (this.meshDirty) {
      this.rebuildMergedRock();
      this.meshDirty = false;
    }

    // Apply per-style rock texture variant, tint, props, and shallow wet water pools
    const profile = INTERIOR_STYLE_PROFILES[style];
    const dampWeight = style === 'wet' ? 0.78 : style === 'lava_tube' ? 0.35 : 0.55;
    this.rockMatHandle.setStyleVariant(profile.rockVariant, dampWeight);
    this.rockMat.color.setHex(profile.rockTint);

    const propTex =
      profile.rockVariant === 'basalt'
        ? this.textures.basalt
        : profile.rockVariant === 'banded_limestone'
          ? this.textures.bandedLimestone
          : profile.rockVariant === 'geode'
            ? this.textures.geode
            : profile.rockVariant === 'mossy'
              ? this.textures.mossy
              : this.textures.natural;
    this.props.setVisible(true);
    this.props.setRockTint(profile.rockTint);
    this.props.setRockTexture(propTex);
    this.props.setCustomWorld(bundle.caveWorld, bundle.field, () => 80, {
      propMix: profile.propMix,
      customSampleSolid: bundle.interiorSolid,
    });
    this.props.update(0, 0);

    this.water.build(this.scene, layout);
    this.atmosphere.reset();

    return layout;
  }

  update(
    dt: number,
    elapsed: number,
    playerX: number,
    playerY: number,
    playerZ: number,
    camera: THREE.PerspectiveCamera,
  ): InteriorSceneStats {
    // Time-sliced chunk meshing (<= 2 ms / frame)
    if (this.buildQueue.length > 0 && this.bundle) {
      const t0 = performance.now();
      while (this.buildQueue.length > 0) {
        const c = this.buildQueue.shift()!;
        if (this.built.has(c.key)) continue;
        const mesh = this.buildChunk(c);
        this.built.set(c.key, mesh);
        if (mesh) this.meshDirty = true;
        if (performance.now() - t0 >= INTERIOR_MESH_BUILD_BUDGET_MS) break;
      }
    }

    if (this.meshDirty) {
      this.rebuildMergedRock(playerX, playerY, playerZ);
      this.meshDirty = false;
    }

    this.props.update(playerX, playerZ);
    this.water.update(dt);

    const activeStyle = this.layout?.style ?? 'natural';
    const profile = INTERIOR_STYLE_PROFILES[activeStyle];
    this.fog.color.setHex(profile.fogColor);
    this.fog.near = 8.0;
    this.fog.far = 64.0;
    (this.scene.background as THREE.Color).copy(this.fog.color);
    this.hemi.color.setHex(profile.hemiSky);
    this.hemi.groundColor.setHex(profile.hemiGround);
    this.hemi.intensity = profile.hemiIntensity;
    this.fillLight.color.setHex(profile.fillColor);
    this.fillLight.intensity = profile.fillIntensity;

    this.atmosphere.update(
      dt,
      elapsed,
      true,
      14.0,
      camera,
      this.fog,
      this.scene.background as THREE.Color,
      this.hemi,
      this.fillLight,
      1.0,
      true,
    );

    const pStats = this.props.getStats();
    const wStats = this.water.getStats();
    return {
      seed: this.layout?.seed ?? 0,
      style: activeStyle,
      styleLabel: profile.label,
      roomCount: this.layout?.rooms.length ?? 0,
      chunksBuilt: this.built.size,
      chunksTotal: this.allCoords.length,
      triangles: Math.round(this.rockTriangles + pStats.triangles + wStats.triangles),
      drawCalls: (this.rockMesh ? 1 : 0) + wStats.drawCalls + pStats.drawCalls,
      lanternOn: this.atmosphere.isLanternOn(),
    };
  }

  private buildChunk(c: ChunkCoord): SurfaceNetMeshData | null {
    const bundle = this.bundle!;
    return buildSurfaceNetChunk({
      originX: c.ox,
      originY: c.oy,
      originZ: c.oz,
      cells: INTERIOR_CHUNK_CELLS,
      voxelSizeM: INTERIOR_VOXEL_SIZE_M,
      heightAt: () => 80,
      sampleSolid: bundle.interiorSolid,
      sampleNormal: (x, y, z) => bundle.interiorNormal(x, y, z, 1.4),
    });
  }

  private rebuildMergedRock(px = 0, py = 0, pz = 0): void {
    const maxR2 = (INTERIOR_MESH_RADIUS_M + INTERIOR_CHUNK_SIZE_M) ** 2;
    const cs = INTERIOR_CHUNK_SIZE_M;
    const sorted = this.allCoords
      .filter((c) => this.built.get(c.key))
      .map((c) => ({
        c,
        d2: (c.ox + cs * 0.5 - px) ** 2 + (c.oy + cs * 0.5 - py) ** 2 + (c.oz + cs * 0.5 - pz) ** 2,
      }))
      .filter((e) => e.d2 <= maxR2)
      .sort((a, b) => a.d2 - b.d2);

    const list: SurfaceNetMeshData[] = [];
    let tris = 0;
    let verts = 0;
    let idxCount = 0;
    for (const e of sorted) {
      const m = this.built.get(e.c.key)!;
      if (tris + m.triangleCount > INTERIOR_MAX_TRIANGLES) break;
      list.push(m);
      tris += m.triangleCount;
      verts += m.vertexCount;
      idxCount += m.indices.length;
    }

    if (list.length === 0) {
      if (this.rockMesh) {
        this.scene.remove(this.rockMesh);
        this.rockMesh.geometry.dispose();
        this.rockMesh = null;
      }
      this.rockTriangles = 0;
      return;
    }

    const positions = new Float32Array(verts * 3);
    const normals = new Float32Array(verts * 3);
    const indices = new Uint32Array(idxCount);
    let vOff = 0;
    let iOff = 0;
    for (const m of list) {
      positions.set(m.positions, vOff * 3);
      normals.set(m.normals, vOff * 3);
      for (let i = 0; i < m.indices.length; i++) indices[iOff + i] = m.indices[i] + vOff;
      vOff += m.vertexCount;
      iOff += m.indices.length;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.computeBoundingSphere();

    if (!this.rockMesh) {
      this.rockMesh = new THREE.Mesh(geo, this.rockMat);
      this.rockMesh.name = 'interior-rock-merged';
      this.rockMesh.frustumCulled = false;
      this.scene.add(this.rockMesh);
    } else {
      this.rockMesh.geometry.dispose();
      this.rockMesh.geometry = geo;
    }
    this.rockTriangles = tris;
  }

  private clearMeshes(): void {
    this.water.clear(this.scene);
    this.built.clear();
    this.allCoords = [];
    this.buildQueue = [];
    this.meshDirty = false;
    this.rockTriangles = 0;
    if (this.rockMesh) {
      this.scene.remove(this.rockMesh);
      this.rockMesh.geometry.dispose();
      this.rockMesh = null;
    }
  }

  dispose(): void {
    this.clearMeshes();
    this.water.dispose(this.scene);
    this.props.dispose();
    this.atmosphere.dispose();
    this.textures.dispose();
    this.rockMat.dispose();
  }
}
