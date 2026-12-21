import { describe, expect, it } from 'vitest';
import {
  buildDoorTrigger,
  buildEntrancePortal,
  CAVE_PLAYER_RADIUS_M,
  CaveCarveField,
  checkDoorTriggers,
  computeExteriorExitSpawn,
  createCaveCollisionQuery,
  DoorTriggerLatch,
  generateCaveWorld,
  getAllCaveEntrances,
  shouldUseCavePhysics,
  stepPlayerInCaves,
  type CaveInputState,
  type CavePhysicsConfig,
  type CavePlayerBody,
} from '../caves';
import { createWorldOrigin, tileKey } from '../core/geo';
import { computeWorldTileGrid } from '../worldBake/bakeWorld';
import { WORLD_BAKE_VERSION, type TileData, type WorldData } from '../worldBake/types';
import { sampleWorldHeight } from '../worldCells/cellSlicer';

const TEST_CFG: CavePhysicsConfig = {
  PLAYER_EYE_HEIGHT_M: 1.7,
  WALK_SPEED_MPS: 11,
  RUN_SPEED_MPS: 28,
  FLY_SPEED_MPS: 140,
  MAX_WALK_SLOPE_DEG: 42,
  SLIDE_SLOPE_DEG: 56,
  ENABLE_HEAD_BOB: false,
};

function idleInput(): CaveInputState {
  return { forward: false, back: false, left: false, right: false, run: false, jump: false, descend: false };
}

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
    cacheKey: `v${WORLD_BAKE_VERSION}:collision-test`,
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

describe('caves 3D collision & player physics (Phase 3)', () => {
  const world = makeHillWorld();
  const caves = generateCaveWorld(world);
  const field = new CaveCarveField(caves);
  const query = createCaveCollisionQuery(world, caves, field, 1);
  const heightAt = (wx: number, wz: number) => sampleWorldHeight(world, wx, wz, 1) ?? 0;
  const hillsideEntrances = getAllCaveEntrances(caves).filter((e) => e.kind === 'hillside');

  it('walks smoothly from 18 m outside apron into ALL hillside cave mouths and back out', () => {
    let enteredAll = 0;
    let exitedAll = 0;
    const fails: string[] = [];

    for (const e of hillsideEntrances) {
      const p = buildEntrancePortal(e, heightAt)!;
      const startX = p.originX - p.dirX * 18;
      const startZ = p.originZ - p.dirZ * 18;
      const startY = (query.heightAt(startX, startZ) ?? p.floorY) + TEST_CFG.PLAYER_EYE_HEIGHT_M;
      const yawIn = Math.atan2(-p.dirX, -p.dirZ);

      const state: CavePlayerBody = {
        x: startX,
        y: startY,
        z: startZ,
        vy: 0,
        grounded: true,
        slopeDeg: 0,
      };
      const inp = { ...idleInput(), forward: true };

      // Walk inward ~5.5 s @ 11 m/s (~60.5 m) -> crosses approach, apron, and deep into arch
      let sawInCave = false;
      let maxInS = -999;
      for (let f = 0; f < 220; f++) {
        stepPlayerInCaves(state, inp, yawIn, false, TEST_CFG, query, 0.025);
        const s = (state.x - p.originX) * p.dirX + (state.z - p.originZ) * p.dirZ;
        if (s > maxInS) maxInS = s;
        if (state.inCave && s >= p.mouthFaceS + 6) {
          sawInCave = true;
          expect(query.sampleSolid(state.x, state.y, state.z)).toBeLessThan(0);
          break;
        }
      }
      if (sawInCave) enteredAll++;
      else fails.push(`#${e.id}: did not enter (maxS=${maxInS.toFixed(1)}, mouthFaceS=${p.mouthFaceS.toFixed(1)}, inCave=${state.inCave})`);

      // Walk back out facing downhill (-dir)
      const yawOut = Math.atan2(p.dirX, p.dirZ);
      let leftCave = false;
      for (let f = 0; f < 220; f++) {
        stepPlayerInCaves(state, inp, yawOut, false, TEST_CFG, query, 0.025);
        const s = (state.x - p.originX) * p.dirX + (state.z - p.originZ) * p.dirZ;
        if (s < -4 && !state.inCave) {
          leftCave = true;
          break;
        }
      }
      if (leftCave) exitedAll++;
      else fails.push(`#${e.id}: failed to exit`);
    }

    console.log(
      `[CAVES Phase 3 Walk-In/Out] hillside=${hillsideEntrances.length} | entered=${enteredAll}/${hillsideEntrances.length} | exited=${exitedAll}/${hillsideEntrances.length}`,
    );
    if (fails.length) console.log('  fails:', fails.slice(0, 8));

    expect(hillsideEntrances.length).toBeGreaterThan(0);
    expect(enteredAll).toBe(hillsideEntrances.length);
    expect(exitedAll).toBe(hillsideEntrances.length);
  });

  it('prevents wall clipping and anti-tunnels even when sprinting straight into a cave wall', () => {
    const e = hillsideEntrances[0];
    const p = buildEntrancePortal(e, heightAt)!;
    const midS = p.mouthFaceS + 6.0;
    const state: CavePlayerBody = {
      x: p.originX + p.dirX * midS,
      y: p.floorY + 6.0 * p.floorSlope + TEST_CFG.PLAYER_EYE_HEIGHT_M,
      z: p.originZ + p.dirZ * midS,
      vy: 0,
      grounded: true,
      slopeDeg: 0,
      inCave: true,
    };

    // Sprint straight sideways into the right rock wall (+u) at 28 m/s with large dt=0.05
    const rightX = -p.dirZ;
    const rightZ = p.dirX;
    const yawWall = Math.atan2(-rightX, -rightZ);
    const inp = { ...idleInput(), forward: true, run: true };

    for (let f = 0; f < 40; f++) {
      stepPlayerInCaves(state, inp, yawWall, false, TEST_CFG, query, 0.05);
      const u = (state.x - p.originX) * rightX + (state.z - p.originZ) * rightZ;
      expect(Math.abs(u)).toBeLessThanOrEqual(p.halfWidth + 0.15);
      expect(query.sampleSolid(state.x, state.y, state.z)).toBeLessThan(0);
    }

    // Also test angled sprint sliding along the wall without getting stuck
    const yawDiag = Math.atan2(-(rightX * 0.6 + p.dirX * 0.8), -(rightZ * 0.6 + p.dirZ * 0.8));
    const startS = (state.x - p.originX) * p.dirX + (state.z - p.originZ) * p.dirZ;
    for (let f = 0; f < 20; f++) {
      stepPlayerInCaves(state, inp, yawDiag, false, TEST_CFG, query, 0.03);
      expect(query.sampleSolid(state.x, state.y, state.z)).toBeLessThan(0);
    }
    const endS = (state.x - p.originX) * p.dirX + (state.z - p.originZ) * p.dirZ;
    expect(endS).toBeGreaterThan(startS + 3.0);
  });

  it('clamps jumps against the cave ceiling and lands safely back on the tunnel floor', () => {
    const e = hillsideEntrances[0];
    const p = buildEntrancePortal(e, heightAt)!;
    const midS = p.mouthFaceS + 6.0;
    const floorY = p.floorY + 6.0 * p.floorSlope;
    const state: CavePlayerBody = {
      x: p.originX + p.dirX * midS,
      y: floorY + TEST_CFG.PLAYER_EYE_HEIGHT_M,
      z: p.originZ + p.dirZ * midS,
      vy: 0,
      grounded: true,
      slopeDeg: 0,
      inCave: true,
    };

    const jumpInp = { ...idleInput(), jump: true };
    stepPlayerInCaves(state, jumpInp, 0, false, TEST_CFG, query, 0.02);
    expect(state.grounded).toBe(false);
    expect(state.vy).toBeGreaterThan(0);

    let maxHeadY = 0;
    let landed = false;
    const holdIdle = idleInput();
    for (let f = 0; f < 100; f++) {
      stepPlayerInCaves(state, holdIdle, 0, false, TEST_CFG, query, 0.02);
      const headY = state.y + 0.2;
      if (headY > maxHeadY) maxHeadY = headY;
      // Head must never penetrate solid rock roof
      expect(query.sampleSolid(state.x, headY, state.z)).toBeLessThan(0.05);
      if (f > 5 && state.grounded) {
        landed = true;
        break;
      }
    }
    expect(maxHeadY).toBeGreaterThan(floorY + TEST_CFG.PLAYER_EYE_HEIGHT_M + 0.4);
    expect(maxHeadY).toBeLessThanOrEqual(floorY + p.mouthHeightM + 0.15);
    expect(landed).toBe(true);
    expect(Math.abs(state.y - (floorY + TEST_CFG.PLAYER_EYE_HEIGHT_M))).toBeLessThan(0.15);
  });

  it('triggers doorway volumes once with debounce at the dark end of throat and spawns outside on return', () => {
    const e = hillsideEntrances[0];
    const p = buildEntrancePortal(e, heightAt)!;
    const trig = buildDoorTrigger(e, p);
    const latch = new DoorTriggerLatch();

    // Approaching inside throat shows hint without triggering yet
    const hintPosX = trig.centerX - trig.dirX * 5.0;
    const hintPosZ = trig.centerZ - trig.dirZ * 5.0;
    const nearRes = checkDoorTriggers([trig], hintPosX, trig.floorY, hintPosZ);
    expect(nearRes.hint).not.toBeNull();
    expect(nearRes.triggered).toBeNull();

    // Entering the dark doorway triggers exactly once; immediate repeat is debounced
    const insideRes = checkDoorTriggers([trig], trig.centerX, trig.floorY, trig.centerZ);
    expect(insideRes.triggered?.entranceId).toBe(e.id);
    expect(latch.update(0.016, insideRes.triggered)).toEqual(trig);
    expect(latch.update(0.016, insideRes.triggered)).toBeNull();

    // Leaving doorway & letting cooldown expire allows re-entering later
    expect(latch.update(2.0, null)).toBeNull();
    expect(latch.update(0.016, insideRes.triggered)).toEqual(trig);

    // Exterior exit spawn sits safely outside trigger on flat apron facing downhill
    const sp = computeExteriorExitSpawn(p, (wx, wz) => query.heightAt(wx, wz), 5.0);
    expect(checkDoorTriggers([trig], sp.x, sp.footY, sp.z).triggered).toBeNull();
    expect(sp.footY).toBeGreaterThanOrEqual(p.floorY - 0.1);
    expect(CAVE_PLAYER_RADIUS_M).toBeGreaterThan(0.3);
  });

  it('allows fly mode to descend below terrain surface inside cave mouths and preserves fast reject outside', () => {
    // Far outside any cave system -> fast reject returns false
    const farState: CavePlayerBody = {
      x: world.worldBounds.minX + 10,
      y: 600,
      z: world.worldBounds.minZ + 10,
      vy: 0,
      grounded: true,
      slopeDeg: 0,
    };
    expect(shouldUseCavePhysics(farState, TEST_CFG, query)).toBe(false);

    // Inside a cave mouth, fly mode descends freely below surfaceY
    const e = hillsideEntrances[0];
    const p = buildEntrancePortal(e, heightAt)!;
    const midS = p.mouthFaceS + 8.0;
    const fx = p.originX + p.dirX * midS;
    const fz = p.originZ + p.dirZ * midS;
    const surfY = query.heightAt(fx, fz)!;
    const flyState: CavePlayerBody = {
      x: fx,
      y: p.floorY + 2.0,
      z: fz,
      vy: 0,
      grounded: false,
      slopeDeg: 0,
      inCave: true,
    };
    const descendInp = { ...idleInput(), descend: true };
    stepPlayerInCaves(flyState, descendInp, 0, true, TEST_CFG, query, 0.02);
    expect(flyState.y).toBeLessThan(surfY);
    expect(flyState.inCave).toBe(true);

    // Flying sideways into a cave wall keeps the camera outside solid stone
    const rightX = -p.dirZ;
    const rightZ = p.dirX;
    const yawWall = Math.atan2(-rightX, -rightZ);
    const flyWallInp = { ...idleInput(), forward: true };
    for (let f = 0; f < 25; f++) {
      stepPlayerInCaves(flyState, flyWallInp, yawWall, true, TEST_CFG, query, 0.02);
      expect(query.sampleSolid(flyState.x, flyState.y, flyState.z)).toBeLessThan(0.02);
    }
  });
});
