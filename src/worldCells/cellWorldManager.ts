/**
 * Bounded-world cell manager:
 * - Slices baked 5x5 z13 WorldData into ~256 m cells
 * - Reuses existing PSX terrain shader (createTerrainMaterial), shared per z13 tile
 * - Distance LOD (0/1/2) with hysteresis + frustum culling
 * - Hi-res imagery ONLY within a radius of the player (cropped from z13 tile with
 *   optional crisp nearest/linear upgrade, reverting to shared low-res tile outside)
 * - Instanced vegetation batches per cell (CellVegetationSystem)
 * - Hard border handling: void apron, fog fade factor, and invisible wall clamp
 */

import * as THREE from 'three';
import { CaveCarveField, findNearestCaveEntrance } from '../caves/carveField';
import { CaveMeshManager, type CaveMeshStats } from '../caves/caveMeshManager';
import { createCaveCollisionQuery, type CaveCollisionQuery } from '../caves/cavePhysics';
import { CavePropsMeshManager } from '../caves/cavePropsMesh';
import {
  CAVE_HOLE_CUT_RADIUS_M,
  CAVE_OVERLAP_MARGIN_M,
  CAVE_VEG_EXCLUSION_MARGIN_M,
} from '../caves/constants';
import {
  getEntrancesNearBounds,
  isPointInCaveOpening,
} from '../caves/density';
import { findCaveEntranceById, type DoorTriggerVolume } from '../caves/doorTrigger';
import {
  getEntranceMouthFootprint,
  triangleIntersectsAnyFootprint,
  type MouthFootprintXZ,
} from '../caves/holeGeometry';
import { buildEntrancePortal, type PortalSpec } from '../caves/portal';
import type { CaveEntrance, CaveWorldData } from '../caves/types';
import type { PsxSharedUniforms } from '../style/psxShaderChunks';
import { createTerrainMaterial } from '../terrain/terrainShader';
import type { BarkTextureSet } from '../textures/bark';
import type { FoliageTextureSet } from '../textures/foliage';
import { createGroundDetailTextures, type GroundDetailTextureSet } from '../textures/groundDetail';
import type { TileData, WorldData } from '../worldBake/types';
import { buildBorderVoidGroup, buildCellGeometry } from './cellMesh';
import {
  chooseCellLod,
  clampToWorldBorder,
  computeBorderFogFade,
  sampleWorldHeight,
  sampleWorldNormal,
  sliceWorldIntoCells,
} from './cellSlicer';
import {
  makeCellHiResTexture,
  makeForestDensityTexture,
  makeTileSatTexture,
  makeWaterBedTexture,
} from './cellTextures';
import { CellVegetationSystem } from './cellVegetation';
import { FarForestSystem } from './farForest';
import {
  DEFAULT_CELL_LOD_CONFIG,
  DEFAULT_CELL_SIZE_M,
  type CellGrid,
  type CellLod,
  type CellLodConfig,
  type CellSpec,
  type CellWorldStats,
} from './types';

interface TileRenderResources {
  tileTex: THREE.DataTexture;
  forestTex: THREE.DataTexture;
  waterBedTex: THREE.DataTexture;
  material: THREE.MeshLambertMaterial;
}

interface CellRuntime {
  spec: CellSpec;
  mesh: THREE.Mesh | null;
  lod: CellLod | null;
  hiResActive: boolean;
  hiResTex: THREE.DataTexture | null;
  hiResMat: THREE.MeshLambertMaterial | null;
  geoCache: Map<string, THREE.BufferGeometry>;
  sphere: THREE.Sphere;
}

export interface CellTerrainTextures {
  grimeOverlay: THREE.Texture;
  cliff: THREE.Texture;
  forestCanopy: THREE.Texture;
  forestFloor: THREE.Texture;
  foliage: FoliageTextureSet;
  bark: THREE.Texture;
  barks?: BarkTextureSet;
}

export class CellWorldManager {
  private readonly scene: THREE.Scene;
  private readonly group = new THREE.Group();
  private readonly shared: PsxSharedUniforms;
  private readonly tex: CellTerrainTextures;
  private readonly cfg: CellLodConfig;
  private readonly groundDetail: GroundDetailTextureSet;
  readonly vegetation: CellVegetationSystem;
  private readonly farForest: FarForestSystem;
  private readonly caveMeshes: CaveMeshManager;
  private readonly caveProps: CavePropsMeshManager;

  private world: WorldData | null = null;
  private grid: CellGrid | null = null;
  private caveField: CaveCarveField | null = null;
  private caveCollision: CaveCollisionQuery | null = null;
  private readonly caveHoleEntrances = new Map<number, CaveEntrance[]>();
  private tileRes: TileRenderResources[] = [];
  private cells: CellRuntime[] = [];
  private borderVoid: THREE.Group | null = null;
  private reliefScale = 1;
  private baseElevation = 0;
  private visible = false;

  private readonly _frustum = new THREE.Frustum();
  private readonly _projScreen = new THREE.Matrix4();
  private stats: CellWorldStats = {
    totalCells: 0,
    visibleCells: 0,
    lod0Cells: 0,
    lod1Cells: 0,
    lod2Cells: 0,
    hiResCells: 0,
    vegCells: 0,
    vegInstances: 0,
    farVegInstances: 0,
    triangles: 0,
    drawCalls: 0,
    borderFadeFactor: 0,
  };

  constructor(
    scene: THREE.Scene,
    tex: CellTerrainTextures,
    shared: PsxSharedUniforms,
    cfg: Partial<CellLodConfig> = {},
  ) {
    this.scene = scene;
    this.tex = tex;
    this.shared = shared;
    this.cfg = { ...DEFAULT_CELL_LOD_CONFIG, ...cfg };
    this.groundDetail = createGroundDetailTextures();
    this.group.name = 'bounded-cell-world';
    this.group.visible = false;
    scene.add(this.group);
    this.vegetation = new CellVegetationSystem(scene, tex.foliage, tex.barks ?? tex.bark);
    this.vegetation.setVisible(false);
    this.farForest = new FarForestSystem(scene, tex.foliage, this.cfg.vegMidRadiusM, this.cfg.maxDrawM);
    this.farForest.setVisible(false);
    this.caveMeshes = new CaveMeshManager(scene, tex.cliff, tex.grimeOverlay, shared);
    this.caveMeshes.setVisible(false);
    this.caveProps = new CavePropsMeshManager(scene, tex.cliff);
    this.caveProps.setVisible(false);
  }

  loadWorld(world: WorldData, reliefScale = 1, targetCellSizeM = DEFAULT_CELL_SIZE_M): void {
    this.clearWorld();
    this.world = world;
    this.reliefScale = reliefScale;
    this.caveField = world.caves ? new CaveCarveField(world.caves) : null;
    this.caveCollision =
      world.caves && this.caveField
        ? createCaveCollisionQuery(world, world.caves, this.caveField, reliefScale)
        : null;
    this.baseElevation = (world.stats.minElevationM + world.stats.maxElevationM) * 0.5 * reliefScale;
    this.grid = sliceWorldIntoCells(world, targetCellSizeM);

    // One shared PSX terrain material per z13 tile (<= 25 materials for entire world)
    this.tileRes = world.tiles.map((tile) => {
      const tileTex = makeTileSatTexture(tile);
      const forestTex = makeForestDensityTexture(tile);
      const waterBedTex = makeWaterBedTexture(tile);
      const material = createTerrainMaterial(
        tileTex,
        this.tex.grimeOverlay,
        this.tex.cliff,
        this.shared,
        forestTex,
        this.tex.forestCanopy,
        this.tex.forestFloor,
        waterBedTex,
        null,
        this.groundDetail,
      );
      return { tileTex, forestTex, waterBedTex, material };
    });

    this.cells = this.grid.cells.map((spec) => ({
      spec,
      mesh: null,
      lod: null,
      hiResActive: false,
      hiResTex: null,
      hiResMat: null,
      geoCache: new Map(),
      sphere: new THREE.Sphere(
        new THREE.Vector3(spec.centerX, (spec.minY + spec.maxY) * 0.5 * reliefScale, spec.centerZ),
        spec.boundingRadius * Math.max(1, reliefScale),
      ),
    }));

    this.caveHoleEntrances.clear();
    if (world.caves && world.caves.totalEntrances > 0) {
      for (const spec of this.grid.cells) {
        const near = getEntrancesNearBounds(
          world.caves,
          spec.minX,
          spec.maxX,
          spec.minZ,
          spec.maxZ,
          CAVE_OVERLAP_MARGIN_M,
        );
        if (near.length > 0) this.caveHoleEntrances.set(spec.index, near);
      }
      const caves = world.caves;
      const hAt = (wx: number, wz: number) =>
        sampleWorldHeight(world, wx, wz, reliefScale) ?? 0;
      const portals: PortalSpec[] = [];
      for (const sys of caves.systems) {
        for (const e of sys.entrances) {
          const p = buildEntrancePortal(e, hAt);
          if (p) portals.push(p);
        }
      }
      const excludeFn = (wx: number, wz: number) =>
        isPointInCaveOpening(caves, wx, wz, CAVE_VEG_EXCLUSION_MARGIN_M, portals);
      this.vegetation.setExclusionPredicate(excludeFn);
      this.farForest.setExclusionPredicate(excludeFn);
    } else {
      this.vegetation.setExclusionPredicate(null);
      this.farForest.setExclusionPredicate(undefined);
    }

    this.borderVoid = buildBorderVoidGroup(world.worldBounds, 0x0b0d10);
    this.group.add(this.borderVoid);
    this.vegetation.setWorld(world, this.grid, reliefScale, 1.0);
    this.farForest.setWorld(world, reliefScale, (wx, wz) => this.vegetation.sampleForestAt(wx, wz));
    this.caveMeshes.setWorld(
      world,
      world.caves ?? null,
      this.caveField,
      reliefScale,
      this.tileRes.map((r) => r.tileTex),
      this.grid.worldBounds.minX,
      this.grid.worldBounds.minZ,
      this.grid.cellSizeM / this.cfg.segments[0],
    );
    this.caveProps.setWorld(world, world.caves ?? null, this.caveField, reliefScale);
    this.stats.totalCells = this.cells.length;
  }

  hasWorld(): boolean {
    return this.world !== null;
  }

  getWorld(): WorldData | null {
    return this.world;
  }

  getGrid(): CellGrid | null {
    return this.grid;
  }

  getCaves(): CaveWorldData | null {
    return this.world?.caves ?? null;
  }

  getCaveField(): CaveCarveField | null {
    return this.caveField;
  }

  getCaveCollision(): CaveCollisionQuery | null {
    return this.caveCollision;
  }

  findNearestCaveEntrance(wx: number, wz: number): { entrance: CaveEntrance; distM: number } | null {
    if (!this.world?.caves) return null;
    return findNearestCaveEntrance(this.world.caves, wx, wz);
  }

  getEntrancePortal(entrance: CaveEntrance): PortalSpec | null {
    const cached = this.caveMeshes.getEntrancePortal(entrance.id);
    if (cached) return cached;
    if (!this.world) return null;
    return buildEntrancePortal(
      entrance,
      (wx, wz) => sampleWorldHeight(this.world!, wx, wz, this.reliefScale) ?? entrance.position.y,
    );
  }

  getDoorTriggers(): ReadonlyArray<DoorTriggerVolume> {
    return this.caveMeshes.getDoorTriggers();
  }

  findEntranceById(entranceId: number): CaveEntrance | null {
    return findCaveEntranceById(this.world?.caves ?? null, entranceId);
  }

  getStyleContextForEntrance(entrance: CaveEntrance): {
    elevationM: number;
    slopeDeg: number;
    regionalBiome?: 'arid' | 'semi_arid' | 'temperate' | 'boreal' | 'snow';
    aridity?: number;
    latitude?: number;
  } {
    const world = this.world;
    if (!world || world.tiles.length === 0) {
      return { elevationM: entrance.position.y, slopeDeg: entrance.slopeDeg };
    }
    const wb = world.worldBounds;
    const gs = world.gridSize;
    const u = Math.max(0, Math.min(0.999, (entrance.position.x - wb.minX) / Math.max(1, wb.widthM)));
    const v = Math.max(0, Math.min(0.999, (entrance.position.z - wb.minZ) / Math.max(1, wb.depthM)));
    const tx = Math.floor(u * gs);
    const ty = Math.floor(v * gs);
    const tile = world.tiles[ty * gs + tx] ?? world.tiles[0];
    return {
      elevationM: entrance.position.y,
      slopeDeg: entrance.slopeDeg,
      regionalBiome: tile?.regionalBiomeInfo?.biome,
      aridity: tile?.regionalBiomeInfo?.aridity,
      latitude: world.center.lat,
    };
  }

  getBaseElevation(): number {
    return this.baseElevation;
  }

  getStats(): CellWorldStats {
    return this.stats;
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.group.visible = visible;
    this.vegetation.setVisible(visible);
    this.farForest.setVisible(visible);
    this.caveMeshes.setVisible(visible);
    this.caveProps.setVisible(visible);
  }

  setCaveDebugVisible(visible: boolean): void {
    this.caveMeshes.setDebugVisible(visible);
  }

  getCaveStats(): CaveMeshStats {
    return this.caveMeshes.getStats();
  }

  setFarTreesMaxRadius(radiusM: number): void {
    this.farForest.setMaxRadius(radiusM);
  }

  setQualityScale(densityScale: number, radiusScale: number): void {
    this.farForest.setQualityScale(densityScale, radiusScale);
  }

  setReliefScale(scale: number): void {
    if (!this.world || Math.abs(scale - this.reliefScale) < 0.01) return;
    const prev = this.world;
    this.loadWorld(prev, scale);
    this.setVisible(this.visible);
  }

  heightAt(wx: number, wz: number): number | null {
    if (!this.world) return null;
    return sampleWorldHeight(this.world, wx, wz, this.reliefScale);
  }

  normalAt(wx: number, wz: number): { nx: number; ny: number; nz: number } {
    if (!this.world) return { nx: 0, ny: 1, nz: 0 };
    return sampleWorldNormal(this.world, wx, wz, this.reliefScale);
  }

  clampPlayerToBorder(wx: number, wz: number): { x: number; z: number; clamped: boolean } {
    if (!this.world) return { x: wx, z: wz, clamped: false };
    return clampToWorldBorder(wx, wz, this.world.worldBounds, this.cfg.borderWallMarginM);
  }

  /**
   * Updates frustum culling, cell LOD meshes, hi-res imagery radius, and
   * instanced vegetation batches around the player.
   */
  update(
    playerX: number,
    playerZ: number,
    camera: THREE.PerspectiveCamera,
    playerY = 0,
  ): CellWorldStats {
    if (!this.world || !this.grid || !this.visible) {
      return this.stats;
    }

    camera.updateMatrixWorld();
    this._projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this._frustum.setFromProjectionMatrix(this._projScreen);

    // Update cave chunks BEFORE deciding terrain hole cutouts so no frame ever shows an unbacked hole
    const cave = this.caveMeshes.update(playerX, playerY, playerZ);
    this.caveProps.update(playerX, playerZ);
    const propStats = this.caveProps.getStats();

    let visibleCells = 0;
    let lod0Cells = 0;
    let lod1Cells = 0;
    let lod2Cells = 0;
    let hiResCells = 0;
    let terrainTris = 0;
    let terrainCalls = 0;
    const buildBudgetPerFrame = 10;
    let builtThisFrame = 0;

    for (let i = 0; i < this.cells.length; i++) {
      const rt = this.cells[i];
      const spec = rt.spec;
      const distM = Math.hypot(spec.centerX - playerX, spec.centerZ - playerZ);
      const nextLod = chooseCellLod(distM, rt.lod, this.cfg);

      if (nextLod === null) {
        if (rt.mesh) rt.mesh.visible = false;
        if (rt.hiResActive) this.releaseHiRes(rt);
        rt.lod = null;
        continue;
      }

      const inFrustum = this._frustum.intersectsSphere(rt.sphere);
      if (!inFrustum) {
        if (rt.mesh) rt.mesh.visible = false;
        if (rt.hiResActive && distM > this.cfg.hiResRadiusM + 260) {
          this.releaseHiRes(rt);
        }
        continue;
      }

      // Hi-res imagery strictly inside player radius; cut cave holes only within 350 m
      // and only once every collar cave chunk for that entrance is built & batched.
      const wantHiRes = distM <= this.cfg.hiResRadiusM;
      const cellEnts =
        distM <= CAVE_HOLE_CUT_RADIUS_M ? this.caveHoleEntrances.get(spec.index) : undefined;
      let readyEnts: CaveEntrance[] | undefined;
      let holeKey = '';
      if (cellEnts && cellEnts.length > 0) {
        const filtered = cellEnts.filter((e) => this.caveMeshes.areEntranceChunksReady(e.id));
        if (filtered.length > 0) {
          readyEnts = filtered;
          holeKey = filtered
            .map((e) => e.id)
            .sort((a, b) => a - b)
            .join(',');
        }
      }
      const curHoleKey = (rt.mesh?.userData?.caveHoleKey as string | undefined) ?? '';
      const needSwapGeo =
        rt.lod !== nextLod || rt.hiResActive !== wantHiRes || curHoleKey !== holeKey;
      if ((!rt.mesh || needSwapGeo) && builtThisFrame < buildBudgetPerFrame) {
        this.ensureCellMesh(rt, nextLod, wantHiRes, holeKey, readyEnts);
        builtThisFrame++;
      } else if (rt.mesh && !wantHiRes && rt.hiResActive) {
        this.releaseHiRes(rt);
        this.ensureCellMesh(rt, nextLod, false, holeKey, readyEnts);
      }

      if (!rt.mesh) continue;
      rt.mesh.visible = true;
      visibleCells++;
      if (rt.lod === 0) lod0Cells++;
      else if (rt.lod === 1) lod1Cells++;
      else lod2Cells++;
      if (rt.hiResActive) hiResCells++;

      const idxAttr = rt.mesh.geometry.getIndex();
      if (idxAttr) terrainTris += idxAttr.count / 3;
      terrainCalls++;
    }

    const veg = this.vegetation.update(
      playerX,
      playerZ,
      this.cfg.vegNearRadiusM,
      this.cfg.vegMidRadiusM,
      2.0,
    );
    const far = this.farForest.update(playerX, playerZ);

    const borderFadeFactor = computeBorderFogFade(
      playerX,
      playerZ,
      this.world.worldBounds,
      this.cfg.borderFogFadeM,
    );

    this.stats = {
      totalCells: this.cells.length,
      visibleCells,
      lod0Cells,
      lod1Cells,
      lod2Cells,
      hiResCells,
      vegCells: veg.cells,
      vegInstances: veg.instances,
      farVegInstances: far.instances,
      triangles: Math.round(terrainTris + veg.triangles + far.triangles + cave.triangles + propStats.triangles),
      drawCalls: terrainCalls + veg.drawCalls + far.drawCalls + cave.drawCalls + propStats.drawCalls,
      borderFadeFactor,
    };
    return this.stats;
  }

  private ensureCellMesh(
    rt: CellRuntime,
    lod: CellLod,
    wantHiRes: boolean,
    holeKey = '',
    holeEnts?: CaveEntrance[],
  ): void {
    const world = this.world!;
    const tile = world.tiles[rt.spec.tileIndex];
    const tRes = this.tileRes[rt.spec.tileIndex];
    const segs = this.cfg.segments[lod];
    const geoKey = `${lod}:${wantHiRes ? 1 : 0}:${holeKey}`;
    let geo = rt.geoCache.get(geoKey);
    if (!geo) {
      const holeFootprints: MouthFootprintXZ[] = [];
      if (holeEnts && holeEnts.length > 0) {
        const hAt = (wx: number, wz: number) =>
          sampleWorldHeight(world, wx, wz, this.reliefScale) ?? 0;
        for (const e of holeEnts) {
          holeFootprints.push(
            this.caveMeshes.getEntranceFootprint(e.id) ?? getEntranceMouthFootprint(e, hAt),
          );
        }
      }
      const holeTriFn =
        holeFootprints.length > 0
          ? (
              x0: number,
              z0: number,
              x1: number,
              z1: number,
              x2: number,
              z2: number,
            ) => triangleIntersectsAnyFootprint(holeFootprints, x0, z0, x1, z1, x2, z2)
          : undefined;
      geo = buildCellGeometry(
        world,
        rt.spec,
        segs,
        this.reliefScale,
        wantHiRes,
        18,
        280,
        undefined,
        holeTriFn,
      );
      rt.geoCache.set(geoKey, geo);
    }

    if (wantHiRes && !rt.hiResActive) {
      rt.hiResTex = makeCellHiResTexture(tile, rt.spec);
      rt.hiResMat = createTerrainMaterial(
        rt.hiResTex,
        this.tex.grimeOverlay,
        this.tex.cliff,
        this.shared,
        tRes.forestTex,
        this.tex.forestCanopy,
        this.tex.forestFloor,
        tRes.waterBedTex,
        null,
        this.groundDetail,
      );
      rt.hiResActive = true;
    } else if (!wantHiRes && rt.hiResActive) {
      this.releaseHiRes(rt);
    }

    const mat = rt.hiResActive && rt.hiResMat ? rt.hiResMat : tRes.material;
    if (!rt.mesh) {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(rt.spec.centerX, 0, rt.spec.centerZ);
      m.frustumCulled = false; // We already frustum-cull via CellRuntime.sphere
      m.userData.caveHoleKey = holeKey;
      this.group.add(m);
      rt.mesh = m;
    } else {
      rt.mesh.geometry = geo;
      rt.mesh.material = mat;
      rt.mesh.userData.caveHoleKey = holeKey;
    }
    rt.lod = lod;
  }

  private releaseHiRes(rt: CellRuntime): void {
    if (rt.hiResMat) {
      rt.hiResMat.dispose();
      rt.hiResMat = null;
    }
    if (rt.hiResTex) {
      rt.hiResTex.dispose();
      rt.hiResTex = null;
    }
    rt.hiResActive = false;
  }

  private clearWorld(): void {
    for (const rt of this.cells) {
      if (rt.mesh) {
        this.group.remove(rt.mesh);
        rt.mesh = null;
      }
      this.releaseHiRes(rt);
      for (const g of rt.geoCache.values()) g.dispose();
      rt.geoCache.clear();
    }
    this.cells = [];
    for (const tr of this.tileRes) {
      tr.material.dispose();
      tr.tileTex.dispose();
      tr.forestTex.dispose();
      tr.waterBedTex.dispose();
    }
    this.tileRes = [];
    if (this.borderVoid) {
      this.group.remove(this.borderVoid);
      const mats = new Set<THREE.Material>();
      this.borderVoid.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.geometry.dispose();
          if (m.material instanceof THREE.Material) mats.add(m.material);
        }
      });
      mats.forEach((m) => m.dispose());
      this.borderVoid = null;
    }
    this.world = null;
    this.grid = null;
    this.caveField = null;
    this.caveCollision = null;
    this.caveHoleEntrances.clear();
  }

  dispose(): void {
    this.clearWorld();
    this.caveMeshes.dispose();
    this.caveProps.dispose();
    this.vegetation.dispose();
    this.farForest.dispose();
    this.groundDetail.dispose();
    this.scene.remove(this.group);
  }
}
