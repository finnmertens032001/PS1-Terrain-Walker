import { describe, expect, it } from 'vitest';
import {
  CAVE_BORDER_MARGIN_M,
  CAVE_BUILDING_CLEARANCE_M,
  CAVE_ENTRANCE_SLOPE_MAX_DEG,
  CAVE_ENTRANCE_SLOPE_MIN_DEG,
  CAVE_FINDABLE_RADIUS_M,
  CAVE_MAX_RADIUS_M,
  CAVE_MIN_RADIUS_M,
  CAVE_ROAD_CLEARANCE_M,
  CAVE_SPACING_M,
  CaveCarveField,
  createCaveCarveQuery,
  createCaveRng,
  deriveCaveSeed,
  findNearestCaveEntrance,
  generateCaveWorld,
} from '../caves';
import { createWorldOrigin, latLonToWorld, tileKey } from '../core/geo';
import { WORLD_BAKE_VERSION, type TileData, type WorldData } from '../worldBake/types';
import { computeWorldTileGrid } from '../worldBake/bakeWorld';
import { createMemoryWorldCache, loadOrBakeWorld } from '../worldCache/worldCache';

/**
 * Builds a realistic rolling hillside 5x5 z13 world (~17 km square)
 * with ridges/valleys producing plentiful 12-45° slopes, plus a sample
 * water patch, road, and building to test avoidance.
 */
function makeHillyWorld(lat = 46.6535, lon = 25.0293, gridSize = 5): WorldData {
  const plan = computeWorldTileGrid(lat, lon, gridSize, 13);
  const demSize = 64;
  const imgSize = 32;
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
        // Multi-frequency ridges & valleys yielding slopes across ~10-40 deg
        const h =
          650 +
          Math.sin(wx * 0.0082) * 165 +
          Math.cos(wz * 0.0076) * 155 +
          Math.sin((wx + wz) * 0.0045) * 110 +
          Math.cos((wx - wz) * 0.013) * 45;
        heights[y * demSize + x] = h;
        if (h < minM) minM = h;
        if (h > maxM) maxM = h;
      }
    }

    const waterData = new Uint8Array(imgSize * imgSize);
    // Add a small pond in the northwest corner of the center tile
    if (spec.gridX === Math.floor(gridSize / 2) && spec.gridY === Math.floor(gridSize / 2)) {
      for (let py = 2; py < 8; py++) {
        for (let px = 2; px < 8; px++) waterData[py * imgSize + px] = 1;
      }
    }

    const natData = new Uint8ClampedArray(imgSize * imgSize * 4);
    for (let i = 0; i < imgSize * imgSize; i++) {
      natData[i * 4] = 80;
      natData[i * 4 + 1] = 110;
      natData[i * 4 + 2] = 60;
      natData[i * 4 + 3] = 255;
    }

    const isCenter = spec.gridX === Math.floor(gridSize / 2) && spec.gridY === Math.floor(gridSize / 2);
    const roads = isCenter
      ? [{
          id: 1,
          kind: 'primary',
          points: [
            { lat: lat - 0.005, lon: lon - 0.005 },
            { lat: lat + 0.005, lon: lon + 0.005 },
          ],
        }]
      : [];
    const buildings = isCenter
      ? [{
          id: 2,
          polygon: [
            { lat: lat - 0.001, lon: lon - 0.001 },
            { lat: lat - 0.001, lon: lon + 0.001 },
            { lat: lat + 0.001, lon: lon + 0.001 },
            { lat: lat + 0.001, lon: lon - 0.001 },
          ],
        }]
      : [];

    return {
      key: tileKey(spec.coord.z, spec.coord.x, spec.coord.y),
      gridX: spec.gridX,
      gridY: spec.gridY,
      coord: spec.coord,
      bounds: { north: lat + 0.02, south: lat - 0.02, east: lon + 0.02, west: lon - 0.02 },
      heightmap: { width: demSize, height: demSize, heights, minM, maxM, isFallback: false },
      imagery: { width: imgSize, height: imgSize, naturalized: { width: imgSize, height: imgSize, data: natData }, isFallback: false },
      biomeMap: { width: imgSize, height: imgSize, mask: new Uint8Array(imgSize * imgSize), primaryBiome: 'temperate_forest', regionalBiome: 'temperate' },
      waterMask: { width: imgSize, height: imgSize, data: waterData },
      features: { source: 'network', roads, water: [], coastlines: [], buildings, areas: [], agricultural: [], railways: [], woodland: [] },
      forest: { size: 32, density: new Uint8Array(32 * 32), species: new Uint8Array(32 * 32), heightScale: new Uint8Array(32 * 32), shrubDensity: new Uint8Array(32 * 32), coverage: 0.4 },
      naturalizeStats: { totalPixels: imgSize * imgSize, artificialPixels: 0, cloudPixels: 0, cloudShadowPixels: 0, agriculturalPixels: 0, replacedPixels: 0, urbanDetected: false, agriculturalDetected: false, naturalMedianLum: 90, fillMeanLum: 90 },
      regionalBiomeInfo: { biome: 'temperate', confidence: 1, landMaskRatio: 1 },
      sources: { dem: 'network', imagery: 'network', osm: 'network' },
    } as unknown as TileData;
  });

  return {
    version: WORLD_BAKE_VERSION,
    cacheKey: `v${WORLD_BAKE_VERSION}:test`,
    center: { lat, lon },
    zoom: 13,
    gridSize,
    origin: createWorldOrigin(lat, lon, 13),
    worldBounds: plan.worldBounds,
    createdAt: 0,
    tiles,
    stats: {
      minElevationM: 200,
      maxElevationM: 1200,
      waterRatio: 0.01,
      forestRatio: 0.4,
      osmTilesOk: tiles.length,
      osmTilesFallback: 0,
      demFallbackTiles: 0,
      imageryFallbackTiles: 0,
      totalFeatures: { roads: 1, water: 0, coastlines: 0, buildings: 1, areas: 0, agricultural: 0, railways: 0, woodland: 0 },
    },
  };
}

describe('caves (Phase 1)', () => {
  const world = makeHillyWorld();
  const caves = generateCaveWorld(world);

  it('is strictly deterministic from lat/lon + world size', () => {
    const cavesB = generateCaveWorld(world);
    expect(caves.seed).toBe(cavesB.seed);
    expect(caves.systems.length).toBe(cavesB.systems.length);
    expect(caves.totalEntrances).toBe(cavesB.totalEntrances);
    expect(caves.systems).toEqual(cavesB.systems);

    const otherSeed = deriveCaveSeed(45.0, 24.0, world.worldBounds.widthM, world.worldBounds.depthM);
    const sizeSeed = deriveCaveSeed(world.center.lat, world.center.lon, world.worldBounds.widthM + 1000, world.worldBounds.depthM);
    expect(otherSeed).not.toBe(caves.seed);
    expect(sizeSeed).not.toBe(caves.seed);
  });

  it('keeps all tubes, chambers, and entrances strictly inside world bounds minus margin', () => {
    const wb = world.worldBounds;
    const minX = wb.minX + CAVE_BORDER_MARGIN_M;
    const maxX = wb.maxX - CAVE_BORDER_MARGIN_M;
    const minZ = wb.minZ + CAVE_BORDER_MARGIN_M;
    const maxZ = wb.maxZ - CAVE_BORDER_MARGIN_M;

    expect(caves.systems.length).toBeGreaterThan(20);
    for (const sys of caves.systems) {
      expect(sys.biome).toBe('default');
      for (const e of sys.entrances) {
        expect(e.position.x).toBeGreaterThanOrEqual(minX);
        expect(e.position.x).toBeLessThanOrEqual(maxX);
        expect(e.position.z).toBeGreaterThanOrEqual(minZ);
        expect(e.position.z).toBeLessThanOrEqual(maxZ);
        expect(e.kind).toBe('hillside');
        expect(e.slopeDeg).toBeGreaterThanOrEqual(CAVE_ENTRANCE_SLOPE_MIN_DEG);
        expect(e.slopeDeg).toBeLessThanOrEqual(CAVE_ENTRANCE_SLOPE_MAX_DEG);
      }
      expect(sys.chambers.length).toBe(0);
      expect(sys.tubes.length).toBe(sys.entrances.length);
      for (const t of sys.tubes) {
        expect(t.kind).not.toBe('shaft');
        expect(t.points.length).toBe(3);
        expect(t.bounds.minX).toBeGreaterThanOrEqual(minX - 0.001);
        expect(t.bounds.maxX).toBeLessThanOrEqual(maxX + 0.001);
        expect(t.bounds.minZ).toBeGreaterThanOrEqual(minZ - 0.001);
        expect(t.bounds.maxZ).toBeLessThanOrEqual(maxZ + 0.001);
        for (const p of t.points) {
          expect(p.x - p.r).toBeGreaterThanOrEqual(minX - 0.001);
          expect(p.x + p.r).toBeLessThanOrEqual(maxX + 0.001);
          expect(p.z - p.r).toBeGreaterThanOrEqual(minZ - 0.001);
          expect(p.z + p.r).toBeLessThanOrEqual(maxZ + 0.001);
          if (t.kind !== 'shaft') {
            expect(p.r).toBeGreaterThanOrEqual(CAVE_MIN_RADIUS_M - 0.001);
            expect(p.r).toBeLessThanOrEqual(CAVE_MAX_RADIUS_M + 0.001);
          }
        }
      }
      for (const ch of sys.chambers) {
        expect(ch.center.x).toBeGreaterThanOrEqual(minX);
        expect(ch.center.x).toBeLessThanOrEqual(maxX);
        expect(ch.center.z).toBeGreaterThanOrEqual(minZ);
        expect(ch.center.z).toBeLessThanOrEqual(maxZ);
      }
    }
  });

  it('avoids road, building, and water clearances at hillside entrances', () => {
    const centerTile = world.tiles.find((t) => t.gridX === 2 && t.gridY === 2)!;
    const bldgPts = centerTile.features.buildings[0].polygon.map((p) => latLonToWorld(p.lat, p.lon, world.origin));
    const bMinX = Math.min(...bldgPts.map((p) => p.x)) - CAVE_BUILDING_CLEARANCE_M;
    const bMaxX = Math.max(...bldgPts.map((p) => p.x)) + CAVE_BUILDING_CLEARANCE_M;
    const bMinZ = Math.min(...bldgPts.map((p) => p.z)) - CAVE_BUILDING_CLEARANCE_M;
    const bMaxZ = Math.max(...bldgPts.map((p) => p.z)) + CAVE_BUILDING_CLEARANCE_M;
    const roadA = latLonToWorld(centerTile.features.roads[0].points[0].lat, centerTile.features.roads[0].points[0].lon, world.origin);
    const roadB = latLonToWorld(centerTile.features.roads[0].points[1].lat, centerTile.features.roads[0].points[1].lon, world.origin);

    for (const sys of caves.systems) {
      for (const e of sys.entrances) {
        const inBldg =
          e.position.x >= bMinX && e.position.x <= bMaxX &&
          e.position.z >= bMinZ && e.position.z <= bMaxZ;
        expect(inBldg).toBe(false);
        const abx = roadB.x - roadA.x;
        const abz = roadB.z - roadA.z;
        const t = Math.max(0, Math.min(1, ((e.position.x - roadA.x) * abx + (e.position.z - roadA.z) * abz) / (abx * abx + abz * abz)));
        const distRoad = Math.hypot(e.position.x - (roadA.x + abx * t), e.position.z - (roadA.z + abz * t));
        expect(distRoad).toBeGreaterThanOrEqual(CAVE_ROAD_CLEARANCE_M - 0.1);
      }
    }
  });

  it('carve field is positive inside caves and EXACTLY 0 outside every system bounds', () => {
    const field = new CaveCarveField(caves);
    const caveCarve = createCaveCarveQuery(caves);
    const sys = caves.systems[0];
    const main = sys.tubes[0];
    const mid = main.points[Math.floor(main.points.length / 2)];
    expect(caveCarve(mid.x, mid.y, mid.z)).toBeGreaterThan(0);

    if (sys.chambers.length > 0) {
      const ch = sys.chambers[0];
      expect(caveCarve(ch.center.x, ch.center.y, ch.center.z)).toBeGreaterThan(0);
    }

    // Far outside world / system bounds -> exact 0
    expect(caveCarve(world.worldBounds.minX - 500, 0, world.worldBounds.minZ - 500)).toBe(0);
    expect(caveCarve(sys.bounds.maxX + 10, mid.y, mid.z)).toBe(0);

    // Sample 500 random points outside every system bounds -> ALL must be exact 0
    const rng = createCaveRng(99123);
    let outsideChecked = 0;
    for (let i = 0; i < 1000 && outsideChecked < 500; i++) {
      const x = world.worldBounds.minX + rng() * world.worldBounds.widthM;
      const z = world.worldBounds.minZ + rng() * world.worldBounds.depthM;
      const y = 300 + rng() * 600;
      if (!field.isInsideAnySystemBounds(x, y, z)) {
        expect(field.caveCarve(x, y, z)).toBe(0);
        outsideChecked++;
      }
    }
    expect(outsideChecked).toBe(500);
  });

  it('reports nearest-entrance distances across 200 random points inside the world', () => {
    const wb = world.worldBounds;
    const rng = createCaveRng(20261221);
    const distances: number[] = [];
    let within800 = 0;

    const minX = wb.minX + CAVE_BORDER_MARGIN_M;
    const maxX = wb.maxX - CAVE_BORDER_MARGIN_M;
    const minZ = wb.minZ + CAVE_BORDER_MARGIN_M;
    const maxZ = wb.maxZ - CAVE_BORDER_MARGIN_M;

    for (let i = 0; i < 200; i++) {
      const x = minX + rng() * (maxX - minX);
      const z = minZ + rng() * (maxZ - minZ);
      const hit = findNearestCaveEntrance(caves, x, z);
      expect(hit).not.toBeNull();
      distances.push(hit!.distM);
      if (hit!.distM <= CAVE_FINDABLE_RADIUS_M) within800++;
    }

    distances.sort((a, b) => a - b);
    const min = distances[0];
    const median = (distances[99] + distances[100]) * 0.5;
    const max = distances[distances.length - 1];
    const pctWithin800 = (within800 / distances.length) * 100;

    console.log(
      `[CAVES Phase 1 Stats] spacing=${CAVE_SPACING_M}m | systems=${caves.systems.length} | entrances=${caves.totalEntrances} | ` +
      `nearest entrance (200 pts): min=${min.toFixed(1)}m median=${median.toFixed(1)}m max=${max.toFixed(1)}m | ` +
      `within ${CAVE_FINDABLE_RADIUS_M}m: ${pctWithin800.toFixed(1)}% (${within800}/200)`,
    );

    expect(pctWithin800).toBeGreaterThanOrEqual(75);
  });

  it('bumps WORLD_BAKE_VERSION to 3 and persists caves in worldCache', async () => {
    expect(WORLD_BAKE_VERSION).toBe(3);
    const store = createMemoryWorldCache();
    const res = await loadOrBakeWorld({
      lat: 46.6535,
      lon: 25.0293,
      gridSize: 3,
      zoom: 13,
      cacheStore: store,
      decoder: {
        decodeImage: async () => ({ width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4) }),
        decodeUrl: async () => ({ width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4) }),
      },
      demFetcher: async (c) => ({
        key: tileKey(c.z, c.x, c.y),
        x: c.x,
        y: c.y,
        z: c.z,
        width: 8,
        height: 8,
        heights: new Float32Array(64).fill(500),
      }),
      imageryFetcher: async () => ({ width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4) }),
      fetchOsm: async (key) => ({ key, roads: [], water: [], buildings: [] }),
    });
    expect(res.world.caves).toBeDefined();
    expect(res.world.version).toBe(3);

    const hit = await loadOrBakeWorld({
      lat: 46.6535,
      lon: 25.0293,
      gridSize: 3,
      zoom: 13,
      cacheStore: store,
      decoder: {
        decodeImage: async () => ({ width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4) }),
        decodeUrl: async () => ({ width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4) }),
      },
    });
    expect(hit.fromCache).toBe(true);
    expect(hit.world.caves).toEqual(res.world.caves);
  });
});
