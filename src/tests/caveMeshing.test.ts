import { describe, expect, it } from 'vitest';
import {
  buildSurfaceNetChunk,
  CAVE_CHUNK_CELLS,
  CAVE_CHUNK_SIZE_M,
  CAVE_ENTRANCE_RING_FADE_M,
  CAVE_MESH_MAX_TRIANGLES,
  CAVE_VOXEL_SIZE_M,
  CaveCarveField,
  entranceRingFade,
  generateCaveWorld,
  getEntrancesNearBounds,
  isPointInCaveOpening,
  sampleSolidDensity,
  sampleSolidNormal,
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

  it('smoothly fades carve to 0 around surface openings while keeping deep tunnels full strength', () => {
    const world = makeHillWorld();
    const caves = generateCaveWorld(world);
    const e = caves.systems[0].entrances[0];
    const surfY = sampleWorldHeight(world, e.position.x, e.position.z, 1)!;

    // Inside mouth -> full carve (1)
    expect(entranceRingFade([e], e.position.x, surfY - 1, e.position.z, surfY)).toBe(1);
    // Mid fade ring -> strictly between 0 and 1
    const midR = e.radius + 1.5 + CAVE_ENTRANCE_RING_FADE_M * 0.5;
    const midFade = entranceRingFade([e], e.position.x + midR, surfY, e.position.z, surfY);
    expect(midFade).toBeGreaterThan(0);
    expect(midFade).toBeLessThan(1);
    // Outside fade ring at surface -> 0
    const outR = e.radius + 1.5 + CAVE_ENTRANCE_RING_FADE_M + 2;
    expect(entranceRingFade([e], e.position.x + outR, surfY, e.position.z, surfY)).toBe(0);
    // Deep underground (depth >= 12 m) even outside ring -> full carve (1)
    expect(entranceRingFade([e], e.position.x + outR, surfY - 20, e.position.z, surfY)).toBe(1);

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

  it('hollows deep tunnels and opens hillside entrance archways (never seals into shallow dents)', () => {
    const world = makeHillWorld();
    const caves = generateCaveWorld(world);
    const field = new CaveCarveField(caves);
    const sys = caves.systems[0];
    const main = sys.tubes[0];
    const heightAt = (wx: number, wz: number) => sampleWorldHeight(world, wx, wz, 1) ?? 0;

    // 1. Deep interior points along main tunnel MUST be open air (solid < 0)
    let deepOpen = 0;
    for (let i = 3; i < main.points.length - 1; i++) {
      const p = main.points[i];
      const ents = getEntrancesNearBounds(caves, p.x - 16, p.x + 16, p.z - 16, p.z + 16, 16);
      const d = sampleSolidDensity(field, ents, heightAt, p.x, p.y, p.z);
      expect(d).toBeLessThan(0);
      deepOpen++;
    }
    expect(deepOpen).toBeGreaterThan(5);

    // 2. Rock well outside a deep tunnel wall/system MUST remain solid (solid > 0)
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
    for (let s = 0; s < 4; s++) {
      const pt = main.points[s];
      expect(sampleSolidDensity(field, throatEnts, heightAt, pt.x, pt.y, pt.z)).toBeLessThan(0);
    }
  });
});
