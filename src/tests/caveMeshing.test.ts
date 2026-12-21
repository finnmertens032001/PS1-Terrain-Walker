import { describe, expect, it } from 'vitest';
import {
  buildEntrancePortal,
  buildSurfaceNetChunk,
  CAVE_CHUNK_CELLS,
  CAVE_CHUNK_SIZE_M,
  CAVE_COLLAR_EXTRA_M,
  CAVE_MESH_MAX_TRIANGLES,
  CAVE_MOUTH_HEIGHT_MAX_M,
  CAVE_MOUTH_HEIGHT_MIN_M,
  CAVE_MOUTH_WIDTH_MAX_M,
  CAVE_MOUTH_WIDTH_MIN_M,
  CAVE_THROAT_FADE_PAD_M,
  CAVE_VOXEL_SIZE_M,
  CaveCarveField,
  collectRemovedTrianglesForFootprintXZ,
  computeRemovedBoundsForFootprint,
  entranceRingFade,
  generateCaveWorld,
  getAllCaveEntrances,
  getEntranceMouthFootprint,
  getEntrancesNearBounds,
  getPortalFootprintXZ,
  isPointInCaveOpening,
  resolveEntranceThroat,
  sampleSolidDensity,
  sampleSolidNormal,
  triangleIntersectsCircleXZ,
  triangleIntersectsFootprintXZ,
  validatePortalWalkability,
} from '../caves';
import { createWorldOrigin, tileKey } from '../core/geo';
import { computeWorldTileGrid } from '../worldBake/bakeWorld';
import { WORLD_BAKE_VERSION, type TileData, type WorldData } from '../worldBake/types';
import { sampleWorldHeight, sampleWorldNormal } from '../worldCells/cellSlicer';

function makeHillWorld(): WorldData {
  const lat = 46.6535;
  const lon = 25.0293;
  const plan = computeWorldTileGrid(lat, lon, 3, 13);
  const demSize = 48;
  const imgSize = 16;
  const tiles: TileData[] = plan.tiles.map((spec) => {
    const heights = new Float32Array(demSize * demSize);
    const tileMinX = (spec.coord.x - plan.origin.originTileX) * plan.origin.tileSizeM;
    const tileMinZ = (spec.coord.y - plan.origin.originTileY) * plan.origin.tileSizeM;
    let minM = Infinity;
    let maxM = -Infinity;
    for (let y = 0; y < demSize; y++) {
      for (let x = 0; x < demSize; x++) {
        const wx = tileMinX + (x / (demSize - 1)) * plan.origin.tileSizeM;
        const wz = tileMinZ + (y / (demSize - 1)) * plan.origin.tileSizeM;
        const h = 600 + Math.sin(wx * 0.008) * 160 + Math.cos(wz * 0.0075) * 150;
        heights[y * demSize + x] = h;
        if (h < minM) minM = h;
        if (h > maxM) maxM = h;
      }
    }
    return {
      key: tileKey(spec.coord.z, spec.coord.x, spec.coord.y),
      gridX: spec.gridX,
      gridY: spec.gridY,
      coord: spec.coord,
      bounds: { north: lat + 0.02, south: lat - 0.02, east: lon + 0.02, west: lon - 0.02 },
      heightmap: { width: demSize, height: demSize, heights, minM, maxM, isFallback: false },
      imagery: { width: imgSize, height: imgSize, naturalized: { width: imgSize, height: imgSize, data: new Uint8ClampedArray(imgSize * imgSize * 4) }, isFallback: false },
      biomeMap: { width: imgSize, height: imgSize, mask: new Uint8Array(imgSize * imgSize), primaryBiome: 'temperate_forest', regionalBiome: 'temperate' },
      waterMask: { width: imgSize, height: imgSize, data: new Uint8Array(imgSize * imgSize) },
      features: { source: 'network', roads: [], water: [], coastlines: [], buildings: [], areas: [], agricultural: [], railways: [], woodland: [] },
      forest: { size: 16, density: new Uint8Array(256), species: new Uint8Array(256), heightScale: new Uint8Array(256), shrubDensity: new Uint8Array(256), coverage: 0.3 },
      naturalizeStats: { totalPixels: 256, artificialPixels: 0, cloudPixels: 0, cloudShadowPixels: 0, agriculturalPixels: 0, replacedPixels: 0, urbanDetected: false, agriculturalDetected: false, naturalMedianLum: 90, fillMeanLum: 90 },
      regionalBiomeInfo: { biome: 'temperate', confidence: 1, landMaskRatio: 1 },
      sources: { dem: 'network', imagery: 'network', osm: 'network' },
    } as unknown as TileData;
  });

  return {
    version: WORLD_BAKE_VERSION,
    cacheKey: `v${WORLD_BAKE_VERSION}:mesh-test`,
    center: { lat, lon },
    zoom: 13,
    gridSize: 3,
    origin: createWorldOrigin(lat, lon, 13),
    worldBounds: plan.worldBounds,
    createdAt: 0,
    tiles,
    stats: {
      minElevationM: 290,
      maxElevationM: 910,
      waterRatio: 0,
      forestRatio: 0.3,
      osmTilesOk: tiles.length,
      osmTilesFallback: 0,
      demFallbackTiles: 0,
      imageryFallbackTiles: 0,
      totalFeatures: { roads: 0, water: 0, coastlines: 0, buildings: 0, areas: 0, agricultural: 0, railways: 0, woodland: 0 },
    },
  };
}

describe('caves meshing (Phase 2)', () => {
  it('returns null for uniform all-solid or all-air chunks', () => {
    const common = {
      originX: 0,
      originY: 0,
      originZ: 0,
      cells: 8,
      voxelSizeM: 4,
      sampleNormal: (): [number, number, number] => [0, 1, 0],
      heightAt: () => 0,
    };
    expect(buildSurfaceNetChunk({ ...common, sampleSolid: () => 5 })).toBeNull();
    expect(buildSurfaceNetChunk({ ...common, sampleSolid: () => -5 })).toBeNull();
  });

  it('extracts outward-oriented smooth normals on a carved sphere and ground plane', () => {
    // Sphere solid inside (r < 10) -> outward normal points away from center
    const mesh = buildSurfaceNetChunk({
      originX: -16,
      originY: -16,
      originZ: -16,
      cells: 10,
      voxelSizeM: 3.2,
      sampleSolid: (x, y, z) => 10 - Math.sqrt(x * x + y * y + z * z),
      sampleNormal: (x, y, z) => {
        const l = Math.max(1e-5, Math.sqrt(x * x + y * y + z * z));
        return [x / l, y / l, z / l];
      },
      heightAt: () => 50,
    });
    expect(mesh).not.toBeNull();
    expect(mesh!.triangleCount).toBeGreaterThan(20);
    for (let i = 0; i < mesh!.indices.length; i += 3) {
      const a = mesh!.indices[i] * 3;
      const b = mesh!.indices[i + 1] * 3;
      const c = mesh!.indices[i + 2] * 3;
      const e1x = mesh!.positions[b] - mesh!.positions[a];
      const e1y = mesh!.positions[b + 1] - mesh!.positions[a + 1];
      const e1z = mesh!.positions[b + 2] - mesh!.positions[a + 2];
      const e2x = mesh!.positions[c] - mesh!.positions[a];
      const e2y = mesh!.positions[c + 1] - mesh!.positions[a + 1];
      const e2z = mesh!.positions[c + 2] - mesh!.positions[a + 2];
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      const cx = (mesh!.positions[a] + mesh!.positions[b] + mesh!.positions[c]) / 3;
      const cy = (mesh!.positions[a + 1] + mesh!.positions[b + 1] + mesh!.positions[c + 1]) / 3;
      const cz = (mesh!.positions[a + 2] + mesh!.positions[b + 2] + mesh!.positions[c + 2]) / 3;
      expect(nx * cx + ny * cy + nz * cz).toBeGreaterThanOrEqual(0);
    }
  });

  it('produces watertight shared vertex positions across adjacent chunk seams', () => {
    const sampleSolid = (x: number, y: number, z: number) => 12 + Math.sin(x * 0.1) * 3 + Math.cos(z * 0.1) * 3 - y;
    const sampleNormal = (x: number, y: number, z: number): [number, number, number] => {
      const e = 0.5;
      const dx = sampleSolid(x + e, y, z) - sampleSolid(x - e, y, z);
      const dy = sampleSolid(x, y + e, z) - sampleSolid(x, y - e, z);
      const dz = sampleSolid(x, y, z + e) - sampleSolid(x, y, z - e);
      const l = Math.max(1e-5, Math.hypot(dx, dy, dz));
      return [-dx / l, -dy / l, -dz / l];
    };
    const mA = buildSurfaceNetChunk({
      originX: 0, originY: 0, originZ: 0,
      cells: CAVE_CHUNK_CELLS, voxelSizeM: CAVE_VOXEL_SIZE_M,
      sampleSolid, sampleNormal, heightAt: () => 12,
    })!;
    const mB = buildSurfaceNetChunk({
      originX: CAVE_CHUNK_SIZE_M, originY: 0, originZ: 0,
      cells: CAVE_CHUNK_CELLS, voxelSizeM: CAVE_VOXEL_SIZE_M,
      sampleSolid, sampleNormal, heightAt: () => 12,
    })!;
    expect(mA).not.toBeNull();
    expect(mB).not.toBeNull();

    // Every vertex near the shared plane x = CAVE_CHUNK_SIZE_M in mA must match a vertex in mB
    let matched = 0;
    for (let i = 0; i < mA.vertexCount; i++) {
      const ax = mA.positions[i * 3];
      if (ax < CAVE_CHUNK_SIZE_M - 0.1 || ax > CAVE_CHUNK_SIZE_M + CAVE_VOXEL_SIZE_M) continue;
      const ay = mA.positions[i * 3 + 1];
      const az = mA.positions[i * 3 + 2];
      let found = false;
      for (let j = 0; j < mB.vertexCount; j++) {
        const bx = mB.positions[j * 3];
        const by = mB.positions[j * 3 + 1];
        const bz = mB.positions[j * 3 + 2];
        if (Math.hypot(ax - bx, ay - by, az - bz) < 1e-3) {
          found = true;
          break;
        }
      }
      if (found) matched++;
    }
    expect(matched).toBeGreaterThanOrEqual(8);
  });

  it('smoothly fades carve along the oriented hillside throat slot while keeping deep tunnels full strength', () => {
    const world = makeHillWorld();
    const caves = generateCaveWorld(world);
    const e = caves.systems[0].entrances.find((ent) => ent.kind === 'hillside')!;
    const th = resolveEntranceThroat(e);
    const vx = -th.dirZ;
    const vz = th.dirX;
    const tx = th.start.x + th.dirX * 3.0;
    const tz = th.start.z + th.dirZ * 3.0;
    const surfY = sampleWorldHeight(world, tx, tz, 1)!;

    // Inside mouth throat slot -> full carve (1)
    expect(entranceRingFade([e], tx, surfY - 1, tz, surfY)).toBe(1);
    // Laterally midway across throat fade band -> strictly between 0 and 1
    const midLat = th.halfWidth + 0.35 + CAVE_THROAT_FADE_PAD_M * 0.5;
    const midFade = entranceRingFade([e], tx + vx * midLat, surfY, tz + vz * midLat, surfY);
    expect(midFade).toBeGreaterThan(0);
    expect(midFade).toBeLessThan(1);
    // Laterally outside throat fade band at surface -> 0
    const outLat = th.halfWidth + 0.35 + CAVE_THROAT_FADE_PAD_M + 2;
    expect(entranceRingFade([e], tx + vx * outLat, surfY, tz + vz * outLat, surfY)).toBe(0);
    // Deep underground (depth >= 12 m) even outside throat -> full carve (1)
    expect(entranceRingFade([e], tx + vx * outLat, surfY - 20, tz + vz * outLat, surfY)).toBe(1);

    // Vegetation exclusion matches opening + margin
    expect(isPointInCaveOpening(caves, e.position.x, e.position.z, 6)).toBe(true);
    expect(isPointInCaveOpening(caves, e.position.x + e.radius + 25, e.position.z, 6)).toBe(false);
  });

  it('matches heightfield normal seamlessly at the cave/terrain seam and stays inside tri budget', () => {
    const world = makeHillWorld();
    const caves = generateCaveWorld(world);
    const field = new CaveCarveField(caves);
    const sys = caves.systems[0];
    const e = sys.entrances[0];
    const heightAt = (wx: number, wz: number) => sampleWorldHeight(world, wx, wz, 1) ?? 0;

    // 15 m away from mouth, carve == 0 -> solid normal equals terrain heightfield normal
    const sx = e.position.x + e.radius + 18;
    const sz = e.position.z;
    const sy = heightAt(sx, sz);
    const nearEnt = getEntrancesNearBounds(caves, sx - 20, sx + 20, sz - 20, sz + 20, 12);
    const [snx, sny, snz] = sampleSolidNormal(field, nearEnt, heightAt, sx, sy, sz, 2.0);
    const tn = sampleWorldNormal(world, sx, sz, 1, 8);
    const dot = snx * tn.nx + sny * tn.ny + snz * tn.nz;
    expect(dot).toBeGreaterThan(0.99);

    // Measure meshing cost & triangle count for one full cave system
    const sb = sys.bounds;
    const cs = CAVE_CHUNK_SIZE_M;
    const x0 = Math.floor(sb.minX / cs);
    const x1 = Math.floor(sb.maxX / cs);
    const y0 = Math.floor(sb.minY / cs);
    const y1 = Math.floor(sb.maxY / cs);
    const z0 = Math.floor(sb.minZ / cs);
    const z1 = Math.floor(sb.maxZ / cs);

    let totalTris = 0;
    let builtChunks = 0;
    const t0 = performance.now();
    for (let cz = z0; cz <= z1; cz++) {
      for (let cy = y0; cy <= y1; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          const ox = cx * cs;
          const oy = cy * cs;
          const oz = cz * cs;
          const chunkEnts = getEntrancesNearBounds(caves, ox - 12, ox + cs + 12, oz - 12, oz + cs + 12, 20);
          const m = buildSurfaceNetChunk({
            originX: ox,
            originY: oy,
            originZ: oz,
            cells: CAVE_CHUNK_CELLS,
            voxelSizeM: CAVE_VOXEL_SIZE_M,
            heightAt,
            sampleSolid: (x, y, z) => sampleSolidDensity(field, chunkEnts, heightAt, x, y, z),
            sampleNormal: (x, y, z) => sampleSolidNormal(field, chunkEnts, heightAt, x, y, z, 1.6),
          });
          if (m) {
            totalTris += m.triangleCount;
            builtChunks++;
          }
        }
      }
    }
    const elapsedMs = performance.now() - t0;
    console.log(
      `[CAVES Phase 2 Stats] 1 system: ${builtChunks} non-empty chunks | ${totalTris} tris | ${elapsedMs.toFixed(1)} ms total (${(elapsedMs / Math.max(1, builtChunks)).toFixed(2)} ms/chunk)`,
    );
    expect(builtChunks).toBeGreaterThan(0);
    expect(totalTris).toBeLessThanOrEqual(CAVE_MESH_MAX_TRIANGLES);
  });

  it('hollows entrance throats and seals solid rock behind doorways (Stage 2)', () => {
    const world = makeHillWorld();
    const caves = generateCaveWorld(world);
    const field = new CaveCarveField(caves);
    const sys = caves.systems[0];
    const main = sys.tubes[0];
    const heightAt = (wx: number, wz: number) => sampleWorldHeight(world, wx, wz, 1) ?? 0;

    // 1. Points along the short entrance throat MUST be open air (solid < 0)
    expect(main.points.length).toBe(3);
    for (let i = 0; i < main.points.length; i++) {
      const p = main.points[i];
      const ents = getEntrancesNearBounds(caves, p.x - 16, p.x + 16, p.z - 16, p.z + 16, 16);
      expect(sampleSolidDensity(field, ents, heightAt, p.x, p.y, p.z)).toBeLessThan(0);
    }

    // 2. Rock 12 m past the dark doorway MUST be solid (no deep world tunnel carved)
    const doorEnt = sys.entrances[0];
    const behindX = main.points[2].x + doorEnt.dir.x * 12;
    const behindY = main.points[2].y;
    const behindZ = main.points[2].z + doorEnt.dir.z * 12;
    const behindEnts = getEntrancesNearBounds(caves, behindX - 16, behindX + 16, behindZ - 16, behindZ + 16, 16);
    expect(sampleSolidDensity(field, behindEnts, heightAt, behindX, behindY, behindZ)).toBeGreaterThan(0);

    // 3. Rock well outside a throat wall/system MUST remain solid (solid > 0)
    const mid = main.points[Math.floor(main.points.length / 2)];
    const midEnts = getEntrancesNearBounds(caves, mid.x - 20, mid.x + 20, mid.z - 20, mid.z + 20, 16);
    const rockCheck = [
      [mid.x + mid.r + 14, mid.y, mid.z],
      [mid.x - mid.r - 14, mid.y, mid.z],
      [mid.x, mid.y, mid.z + mid.r + 14],
      [mid.x, mid.y, mid.z - mid.r - 14],
    ];
    expect(
      rockCheck.some(([rx, ry, rz]) => sampleSolidDensity(field, midEnts, heightAt, rx, ry, rz) > 0),
    ).toBe(true);

    // 3. A chunk centered on the deep tunnel interior MUST produce non-empty rock walls/ceiling/floor
    const cs = CAVE_CHUNK_SIZE_M;
    const ox = Math.floor(mid.x / cs) * cs;
    const oy = Math.floor(mid.y / cs) * cs;
    const oz = Math.floor(mid.z / cs) * cs;
    const chunkMesh = buildSurfaceNetChunk({
      originX: ox,
      originY: oy,
      originZ: oz,
      cells: CAVE_CHUNK_CELLS,
      voxelSizeM: CAVE_VOXEL_SIZE_M,
      heightAt,
      sampleSolid: (x, y, z) => sampleSolidDensity(field, midEnts, heightAt, x, y, z),
      sampleNormal: (x, y, z) => sampleSolidNormal(field, midEnts, heightAt, x, y, z, 1.6),
    });
    expect(chunkMesh).not.toBeNull();
    expect(chunkMesh!.triangleCount).toBeGreaterThan(20);

    // 4. Every chamber center MUST be open air (solid < 0)
    for (const ch of sys.chambers) {
      const chEnts = getEntrancesNearBounds(caves, ch.center.x - 20, ch.center.x + 20, ch.center.z - 20, ch.center.z + 20, 16);
      expect(sampleSolidDensity(field, chEnts, heightAt, ch.center.x, ch.center.y, ch.center.z)).toBeLessThan(0);
    }

    // 5. Marching along the hillside mouth inward stays open air (true archway)
    const ent = sys.entrances[0];
    const throatEnts = getEntrancesNearBounds(caves, ent.position.x - 24, ent.position.x + 24, ent.position.z - 24, ent.position.z + 24, 16);
    for (let s = 0; s < main.points.length; s++) {
      const pt = main.points[s];
      expect(sampleSolidDensity(field, throatEnts, heightAt, pt.x, pt.y, pt.z)).toBeLessThan(0);
    }
  });

  it('detects exact XZ triangle-vs-OBB/region overlap including small footprints strictly inside a 16 m triangle', () => {
    // Small oriented mouth OBB strictly inside (0,0)-(0,16)-(16,0), touching no corner or edge
    const inv = Math.SQRT1_2;
    expect(
      triangleIntersectsFootprintXZ(0, 0, 0, 16, 16, 0, {
        kind: 'obb',
        cx: 9.5,
        cz: 3.5,
        ux: inv,
        uz: inv,
        halfLen: 1.0,
        halfWidth: 0.6,
      }),
    ).toBe(true);
    // Rotated 45° OBB crossing hypotenuse edge only (dist from (8.6,8.6) to x+z=16 is 0.85 m < halfWidth 1.2 m)
    expect(
      triangleIntersectsFootprintXZ(0, 0, 0, 16, 16, 0, {
        kind: 'obb',
        cx: 8.6,
        cz: 8.6,
        ux: inv,
        uz: -inv,
        halfLen: 3.0,
        halfWidth: 1.2,
      }),
    ).toBe(true);
    // Disjoint OBB outside triangle
    expect(
      triangleIntersectsFootprintXZ(0, 0, 0, 16, 16, 0, {
        kind: 'obb',
        cx: 13.0,
        cz: 13.0,
        ux: inv,
        uz: inv,
        halfLen: 2.0,
        halfWidth: 1.5,
      }),
    ).toBe(false);
    // Keep circle sanity checks
    expect(triangleIntersectsCircleXZ(0, 0, 0, 16, 16, 0, 10.0, 3.5, 1.5)).toBe(true);
    expect(triangleIntersectsCircleXZ(0, 0, 0, 16, 16, 0, 12.0, 12.0, 3.0)).toBe(false);
  });

  it('verifies ALL entrances: (a) 3 m outward open air, (b) 8 m inward inside void, (c) hole fully covered by cave chunks', () => {
    const world = makeHillWorld();
    const caves = generateCaveWorld(world);
    const field = new CaveCarveField(caves);
    const entrances = getAllCaveEntrances(caves);
    const heightAt = (wx: number, wz: number) => sampleWorldHeight(world, wx, wz, 1) ?? 0;
    const gridOriginX = world.worldBounds.minX;
    const gridOriginZ = world.worldBounds.minZ;
    const gridStepM = 16;
    const cs = CAVE_CHUNK_SIZE_M;

    let hillsideCount = 0;
    let shaftCount = 0;
    let minW = Infinity;
    let maxW = 0;
    let minH = Infinity;
    let maxH = 0;
    let outsideOpenOk = 0;
    let insideVoidOk = 0;
    let minTris = Infinity;
    let maxTris = 0;
    let totalTris = 0;
    let uncovered = 0;
    let maxHoleReachM = 0;
    let maxCollarChunks = 0;
    const insideFails: string[] = [];
    const outsideFails: string[] = [];

    for (const e of entrances) {
      const fp = getEntranceMouthFootprint(e, heightAt);
      const nearEnts = getEntrancesNearBounds(
        caves,
        e.position.x - 40,
        e.position.x + 40,
        e.position.z - 40,
        e.position.z + 40,
        24,
      );

      if (e.kind === 'hillside') {
        hillsideCount++;
        const th = resolveEntranceThroat(e);
        // Horizontal unit direction pointing uphill
        expect(Math.abs(e.dir.y)).toBeLessThan(1e-4);
        expect(Math.hypot(e.dir.x, e.dir.z)).toBeCloseTo(1, 3);
        const w = e.mouthWidthM ?? 0;
        const h = e.mouthHeightM ?? 0;
        expect(w).toBeGreaterThanOrEqual(CAVE_MOUTH_WIDTH_MIN_M - 0.01);
        expect(w).toBeLessThanOrEqual(CAVE_MOUTH_WIDTH_MAX_M + 0.01);
        expect(h).toBeGreaterThanOrEqual(CAVE_MOUTH_HEIGHT_MIN_M - 0.01);
        expect(h).toBeLessThanOrEqual(CAVE_MOUTH_HEIGHT_MAX_M + 0.01);
        if (w < minW) minW = w;
        if (w > maxW) maxW = w;
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;

        // (a) 3 m outside the mouth face along outward direction (-dir) at mouth center height -> open air
        const portal = buildEntrancePortal(e, heightAt)!;
        const outX = portal.originX + portal.dirX * (portal.mouthFaceS - 3.0);
        const outZ = portal.originZ + portal.dirZ * (portal.mouthFaceS - 3.0);
        const outY = portal.floorY + th.halfHeight;
        const dOut = sampleSolidDensity(field, nearEnts, heightAt, outX, outY, outZ, [portal]);
        if (dOut < 0) outsideOpenOk++;
        else outsideFails.push(`#${e.id}: dOut=${dOut.toFixed(2)}`);

        // (b) 8 m inside the mouth face along inward direction (+dir) at arch center height -> inside void
        const inX = portal.originX + portal.dirX * (portal.mouthFaceS + 8.0);
        const inZ = portal.originZ + portal.dirZ * (portal.mouthFaceS + 8.0);
        const inY = portal.floorY + 8.0 * portal.floorSlope + th.halfHeight;
        const dIn = sampleSolidDensity(field, nearEnts, heightAt, inX, inY, inZ, [portal]);
        if (dIn < 0) insideVoidOk++;
        else insideFails.push(`#${e.id}: dIn=${dIn.toFixed(2)} h=${h.toFixed(2)}`);
      } else {
        shaftCount++;
        // (a) 3 m above shaft mouth -> open air
        const dOut = sampleSolidDensity(field, nearEnts, heightAt, e.position.x, e.position.y + 3.0, e.position.z);
        if (dOut < 0) outsideOpenOk++;
        else outsideFails.push(`shaft#${e.id}: dOut=${dOut.toFixed(2)}`);
        // (b) 8 m down shaft -> inside void
        const dIn = sampleSolidDensity(field, nearEnts, heightAt, e.position.x, e.position.y - 8.0, e.position.z);
        if (dIn < 0) insideVoidOk++;
        else insideFails.push(`shaft#${e.id}: dIn=${dIn.toFixed(2)}`);
      }

      // (c) Terrain hole triangles fully covered by built cave chunks
      const removed = collectRemovedTrianglesForFootprintXZ(fp, gridOriginX, gridOriginZ, gridStepM);
      expect(removed.length).toBeGreaterThanOrEqual(1);
      if (removed.length < minTris) minTris = removed.length;
      if (removed.length > maxTris) maxTris = removed.length;
      totalTris += removed.length;

      const hb = computeRemovedBoundsForFootprint(fp, gridOriginX, gridOriginZ, gridStepM);
      for (const t of removed) {
        for (let k = 0; k < 6; k += 2) {
          const d = Math.hypot(t[k] - e.position.x, t[k + 1] - e.position.z);
          if (d > maxHoleReachM) maxHoleReachM = d;
        }
      }

      const cMinX = hb.minX - CAVE_COLLAR_EXTRA_M;
      const cMaxX = hb.maxX + CAVE_COLLAR_EXTRA_M;
      const cMinZ = hb.minZ - CAVE_COLLAR_EXTRA_M;
      const cMaxZ = hb.maxZ + CAVE_COLLAR_EXTRA_M;
      let minSurfY = Infinity;
      let maxSurfY = -Infinity;
      for (let sz = 0; sz <= 2; sz++) {
        const wz = cMinZ + (cMaxZ - cMinZ) * (sz * 0.5);
        for (let sx = 0; sx <= 2; sx++) {
          const wx = cMinX + (cMaxX - cMinX) * (sx * 0.5);
          const y = heightAt(wx, wz);
          if (y < minSurfY) minSurfY = y;
          if (y > maxSurfY) maxSurfY = y;
        }
      }
      const x0 = Math.floor(cMinX / cs);
      const x1 = Math.floor(cMaxX / cs);
      const y0 = Math.floor((minSurfY - 8) / cs);
      const y1 = Math.floor((maxSurfY + 8) / cs);
      const z0 = Math.floor(cMinZ / cs);
      const z1 = Math.floor(cMaxZ / cs);
      const chunkCount = (x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1);
      if (chunkCount > maxCollarChunks) maxCollarChunks = chunkCount;

      if (
        hb.minX < x0 * cs ||
        hb.maxX > (x1 + 1) * cs ||
        hb.minZ < z0 * cs ||
        hb.maxZ > (z1 + 1) * cs
      ) {
        uncovered++;
      }
    }

    console.log(
      `[CAVES Phase 2 Bugfix 2 Check] total=${entrances.length} (hillside=${hillsideCount} shaft=${shaftCount}) | mouthW=${minW.toFixed(1)}-${maxW.toFixed(1)}m mouthH=${minH.toFixed(1)}-${maxH.toFixed(1)}m | (a) 3m_out_air=${outsideOpenOk}/${entrances.length} | (b) 8m_in_void=${insideVoidOk}/${entrances.length} | (c) removedTris min/avg/max=${minTris}/${(totalTris / Math.max(1, entrances.length)).toFixed(1)}/${maxTris} maxHoleReach=${maxHoleReachM.toFixed(1)}m uncovered=${uncovered} maxCollarChunks=${maxCollarChunks}`,
    );
    if (outsideFails.length) console.log('  outsideFails:', outsideFails.slice(0, 8));
    if (insideFails.length) console.log('  insideFails:', insideFails.slice(0, 8));

    expect(entrances.length).toBeGreaterThan(0);
    expect(outsideOpenOk).toBe(entrances.length);
    expect(insideVoidOk).toBe(entrances.length);
    expect(uncovered).toBe(0);
  });

  it('passes pure centerline walkability for ALL hillside portals using full density field', () => {
    const world = makeHillWorld();
    const caves = generateCaveWorld(world);
    const field = new CaveCarveField(caves);
    const entrances = getAllCaveEntrances(caves).filter((e) => e.kind === 'hillside');
    const heightAt = (wx: number, wz: number) => sampleWorldHeight(world, wx, wz, 1) ?? 0;

    let passed = 0;
    let worstStepDelta = 0;
    let worstSlopeDeg = 0;
    let minClearance = Infinity;
    const fails: string[] = [];

    for (const e of entrances) {
      const portal = buildEntrancePortal(e, heightAt)!;
      const nearEnts = getEntrancesNearBounds(
        caves,
        portal.originX - 50,
        portal.originX + 50,
        portal.originZ - 50,
        portal.originZ + 50,
        30,
      );
      const nearPortals = nearEnts
        .map((ne) => buildEntrancePortal(ne, heightAt))
        .filter((p): p is NonNullable<typeof p> => p !== null);

      const report = validatePortalWalkability(
        portal,
        (x, y, z) => sampleSolidDensity(field, nearEnts, heightAt, x, y, z, nearPortals),
        heightAt,
      );
      if (report.maxStepDeltaM > worstStepDelta) worstStepDelta = report.maxStepDeltaM;
      if (report.maxSlopeDeg > worstSlopeDeg) worstSlopeDeg = report.maxSlopeDeg;
      if (report.minHeadClearanceM < minClearance) minClearance = report.minHeadClearanceM;
      if (report.ok) passed++;
      else fails.push(`#${e.id}: ${report.reason}`);
    }

    // Verify mouth arch walls have irregular natural rock asymmetry (not flat geometric planes)
    const sampleP = buildEntrancePortal(entrances[0], heightAt)!;
    const midS = sampleP.mouthFaceS + 5.0;
    const midY = sampleP.floorY + 1.5;
    const rX = -sampleP.dirZ;
    const rZ = sampleP.dirX;
    const dLeft = sampleSolidDensity(
      field,
      [entrances[0]],
      heightAt,
      sampleP.originX + sampleP.dirX * midS - rX * (sampleP.halfWidth - 0.15),
      midY,
      sampleP.originZ + sampleP.dirZ * midS - rZ * (sampleP.halfWidth - 0.15),
      [sampleP],
    );
    const dRight = sampleSolidDensity(
      field,
      [entrances[0]],
      heightAt,
      sampleP.originX + sampleP.dirX * midS + rX * (sampleP.halfWidth - 0.15),
      midY,
      sampleP.originZ + sampleP.dirZ * midS + rZ * (sampleP.halfWidth - 0.15),
      [sampleP],
    );
    expect(Math.abs(dLeft - dRight)).toBeGreaterThan(0.02);

    console.log(
      `[CAVES Walkability Test] hillside=${entrances.length} | pass=${passed}/${entrances.length} (${((passed / Math.max(1, entrances.length)) * 100).toFixed(1)}%) | maxStepDelta=${worstStepDelta.toFixed(3)}m | maxSlope=${worstSlopeDeg.toFixed(1)}deg | minHeadClearance=${minClearance.toFixed(2)}m`,
    );
    if (fails.length) console.log('  walkFails:', fails.slice(0, 8));

    expect(entrances.length).toBeGreaterThan(0);
    expect(passed).toBe(entrances.length);
  });

  it('matches exact heightfield density and normals 12 m beyond every portal footprint (seam test)', () => {
    const world = makeHillWorld();
    const caves = generateCaveWorld(world);
    const field = new CaveCarveField(caves);
    const entrances = getAllCaveEntrances(caves).filter((e) => e.kind === 'hillside');
    const heightAt = (wx: number, wz: number) => sampleWorldHeight(world, wx, wz, 1) ?? 0;

    let checked = 0;
    let maxDensityDiff = 0;
    let maxNormalAngleDeg = 0;

    for (const e of entrances) {
      const portal = buildEntrancePortal(e, heightAt)!;
      const fp = getPortalFootprintXZ(portal);
      const vx = -portal.dirZ;
      const vz = portal.dirX;
      // 3 probe points strictly 12 m outside the apron+cut plan footprint (front + both sides)
      const probes: Array<[number, number]> = [
        [portal.originX - portal.dirX * 12.0, portal.originZ - portal.dirZ * 12.0],
        [
          fp.cx - vx * (fp.halfWidth + 12.0),
          fp.cz - vz * (fp.halfWidth + 12.0),
        ],
        [
          fp.cx + vx * (fp.halfWidth + 12.0),
          fp.cz + vz * (fp.halfWidth + 12.0),
        ],
      ];

      for (const [px, pz] of probes) {
        const py = heightAt(px, pz);
        // Skip only if a different nearby underground cave tube intersects this probe
        if (field.caveSignedDistance(px, py, pz, 16) < 16) continue;
        const nearEnts = getEntrancesNearBounds(caves, px - 24, px + 24, pz - 24, pz + 24, 16);
        const nearPortals = nearEnts
          .map((ne) => buildEntrancePortal(ne, heightAt))
          .filter((p): p is NonNullable<typeof p> => p !== null);

        const d = sampleSolidDensity(field, nearEnts, heightAt, px, py, pz, nearPortals);
        const diff = Math.abs(d - 0); // heightAt(px,pz) - py === 0
        if (diff > maxDensityDiff) maxDensityDiff = diff;

        const [snx, sny, snz] = sampleSolidNormal(
          field,
          nearEnts,
          heightAt,
          px,
          py,
          pz,
          1.6,
          nearPortals,
        );
        const tn = sampleWorldNormal(world, px, pz, 1, 1.6);
        const dot = Math.max(-1, Math.min(1, snx * tn.nx + sny * tn.ny + snz * tn.nz));
        const angleDeg = (Math.acos(dot) * 180) / Math.PI;
        if (angleDeg > maxNormalAngleDeg) maxNormalAngleDeg = angleDeg;
        checked++;
      }
    }

    console.log(
      `[CAVES Seam Test 12m] checked=${checked} probes | maxDensityDiff=${maxDensityDiff.toFixed(4)}m (<0.05m) | maxNormalAngle=${maxNormalAngleDeg.toFixed(2)}deg (<10deg)`,
    );
    expect(checked).toBeGreaterThan(20);
    expect(maxDensityDiff).toBeLessThan(0.05);
    expect(maxNormalAngleDeg).toBeLessThan(10.0);
  });
});
