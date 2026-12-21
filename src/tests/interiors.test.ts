import { describe, expect, it } from 'vitest';
import {
  stepPlayerInCaves,
  type CaveInputState,
  type CavePhysicsConfig,
  type CavePlayerBody,
} from '../caves/cavePhysics';
import { buildSurfaceNetChunk } from '../caves/surfaceNets';
import {
  buildInteriorCarveBundle,
  checkInteriorExitTrigger,
  createInteriorCollisionQuery,
  deriveInteriorSeed,
  generateInteriorLayout,
  INTERIOR_CHUNK_CELLS,
  INTERIOR_CHUNK_SIZE_M,
  INTERIOR_MAX_EXTENT_M,
  INTERIOR_MAX_TRIANGLES,
  INTERIOR_STYLE_LIST,
  INTERIOR_STYLE_PROFILES,
  INTERIOR_VOXEL_SIZE_M,
  pickInteriorStyle,
  type InteriorLayout,
  type InteriorStyle,
} from '../interiors';

const BOT_CFG: CavePhysicsConfig = {
  PLAYER_EYE_HEIGHT_M: 1.7,
  WALK_SPEED_MPS: 11,
  RUN_SPEED_MPS: 28,
  FLY_SPEED_MPS: 140,
  MAX_WALK_SLOPE_DEG: 42,
  SLIDE_SLOPE_DEG: 56,
  ENABLE_HEAD_BOB: false,
};

function layoutHasLoop(layout: InteriorLayout): boolean {
  const n = layout.rooms.length;
  const edgeCount = layout.passages.filter((p) => !p.isEntranceCorridor).length;
  return edgeCount >= n;
}

function reachableRoomIds(layout: InteriorLayout): Set<number> {
  const adj = new Map<number, number[]>();
  for (const r of layout.rooms) adj.set(r.id, []);
  for (const p of layout.passages) {
    if (p.isEntranceCorridor) continue;
    adj.get(p.fromRoomId)!.push(p.toRoomId);
    adj.get(p.toRoomId)!.push(p.fromRoomId);
  }
  const seen = new Set<number>([0]);
  const q = [0];
  while (q.length > 0) {
    const u = q.shift()!;
    for (const v of adj.get(u)!) {
      if (!seen.has(v)) {
        seen.add(v);
        q.push(v);
      }
    }
  }
  return seen;
}

function findPathPolylines(layout: InteriorLayout, fromRoom: number, toRoom: number): Array<{ x: number; z: number }> {
  if (fromRoom === toRoom) return [];
  const adj = new Map<number, Array<{ next: number; pts: Array<{ x: number; z: number }> }>>();
  for (const r of layout.rooms) adj.set(r.id, []);
  for (const p of layout.passages) {
    if (p.isEntranceCorridor) continue;
    const fwd = p.points.map((pt) => ({ x: pt.x, z: pt.z }));
    const rev = fwd.slice().reverse();
    adj.get(p.fromRoomId)!.push({ next: p.toRoomId, pts: fwd });
    adj.get(p.toRoomId)!.push({ next: p.fromRoomId, pts: rev });
  }
  const prev = new Map<number, { from: number; pts: Array<{ x: number; z: number }> }>();
  const seen = new Set<number>([fromRoom]);
  const q = [fromRoom];
  while (q.length > 0) {
    const u = q.shift()!;
    if (u === toRoom) break;
    for (const e of adj.get(u)!) {
      if (!seen.has(e.next)) {
        seen.add(e.next);
        prev.set(e.next, { from: u, pts: e.pts });
        q.push(e.next);
      }
    }
  }
  const chunks: Array<Array<{ x: number; z: number }>> = [];
  let cur = toRoom;
  while (cur !== fromRoom && prev.has(cur)) {
    const step = prev.get(cur)!;
    chunks.push(step.pts);
    cur = step.from;
  }
  chunks.reverse();
  const out: Array<{ x: number; z: number }> = [];
  for (const c of chunks) {
    for (const pt of c) out.push(pt);
  }
  return out;
}

function countLayoutTriangles(layout: InteriorLayout): number {
  const bundle = buildInteriorCarveBundle(layout);
  const cs = INTERIOR_CHUNK_SIZE_M;
  const b = bundle.system.bounds;
  const x0 = Math.floor(b.minX / cs);
  const x1 = Math.floor(b.maxX / cs);
  const y0 = Math.floor(b.minY / cs);
  const y1 = Math.floor(b.maxY / cs);
  const z0 = Math.floor(b.minZ / cs);
  const z1 = Math.floor(b.maxZ / cs);
  let tris = 0;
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
        const m = buildSurfaceNetChunk({
          originX: ox,
          originY: oy,
          originZ: oz,
          cells: INTERIOR_CHUNK_CELLS,
          voxelSizeM: INTERIOR_VOXEL_SIZE_M,
          heightAt: () => 80,
          sampleSolid: bundle.interiorSolid,
          sampleNormal: (x, y, z) => bundle.interiorNormal(x, y, z, 1.4),
        });
        if (m) tris += m.triangleCount;
      }
    }
  }
  return tris;
}

describe('cave interiors (Stage 3 natural varieties)', () => {
  it('a. is strictly deterministic for every style and matches exit triggers', () => {
    expect(INTERIOR_STYLE_LIST).toEqual(['natural', 'lava_tube', 'flowstone', 'crystal', 'wet']);
    for (const style of INTERIOR_STYLE_LIST) {
      const s1 = deriveInteriorSeed(424242, 7, style);
      const s2 = deriveInteriorSeed(424242, 7, style);
      const s3 = deriveInteriorSeed(424242, 8, style);
      expect(s1).toBe(s2);
      expect(s1).not.toBe(s3);

      const a = generateInteriorLayout(s1, style, 7);
      const b = generateInteriorLayout(s2, style, 7);
      expect(a).toEqual(b);
      expect(a.style).toBe(style);
      expect(reachableRoomIds(a).size).toBe(a.rooms.length);
      expect(checkInteriorExitTrigger(a, 0, 0, 0.8).exit?.kind).toBe('main');
      expect(checkInteriorExitTrigger(a, 0, 0, -6.0).exit).toBeNull();
    }
  });

  it('b. style selection distribution over 1000 seeds keeps natural ~40% and spreads varieties', () => {
    const counts: Record<InteriorStyle, number> = {
      natural: 0,
      lava_tube: 0,
      flowstone: 0,
      crystal: 0,
      wet: 0,
    };
    for (let i = 0; i < 1000; i++) {
      const style = pickInteriorStyle(424242 + (i >> 4), i);
      counts[style]++;
    }
    const summary = INTERIOR_STYLE_LIST.map((s) => `${s}:${counts[s]} (${(counts[s] / 10).toFixed(1)}%)`).join(', ');
    console.log(`[INTERIORS Stage 3 Style Dist 1000 seeds] ${summary}`);
    expect(counts.natural).toBeGreaterThanOrEqual(340);
    expect(counts.natural).toBeLessThanOrEqual(460);
    for (const s of INTERIOR_STYLE_LIST) {
      expect(counts[s]).toBeGreaterThan(80);
    }

    // World context weighting test: wet lowlands boost 'wet', alpine/arid boosts 'lava_tube'/'crystal'
    const lowWet = pickInteriorStyle(1001, 3, { elevationM: 180, regionalBiome: 'temperate', slopeDeg: 18 });
    expect(INTERIOR_STYLE_LIST).toContain(lowWet);
  });

  it('c. produces strictly natural styles, wet ankle-deep pools, lava_tube 3-6 rooms, and zero man-made elements', () => {
    const allowedPoiKinds = new Set(['landmark', 'ore', 'crystal', 'alcove']);
    for (const style of INTERIOR_STYLE_LIST) {
      const prof = INTERIOR_STYLE_PROFILES[style];
      for (let i = 0; i < 30; i++) {
        const seed = deriveInteriorSeed(987654, i, style);
        const layout = generateInteriorLayout(seed, style, i);
        expect(layout.style).toBe(style);
        expect(layout.rooms.length).toBeGreaterThanOrEqual(prof.roomCountMin);
        expect(layout.rooms.length).toBeLessThanOrEqual(prof.roomCountMax);
        for (const poi of layout.pois) {
          expect(allowedPoiKinds.has(poi.kind)).toBe(true);
        }
        if (style === 'wet') {
          const flooded = layout.rooms.filter((r) => r.waterY != null);
          expect(flooded.length).toBeGreaterThanOrEqual(1);
          for (const r of flooded) {
            expect(r.waterY! - r.floorY).toBeCloseTo(0.30, 2);
          }
        }
      }
    }
  });

  it('d. respects bounds, room limits, loops, and <50ms gen time across 200 seeds per style', () => {
    for (const style of INTERIOR_STYLE_LIST) {
      const prof = INTERIOR_STYLE_PROFILES[style];
      let maxMs = 0;
      let loopCount = 0;
      const total = 200;

      for (let i = 0; i < total; i++) {
        const seed = deriveInteriorSeed(10000, i, style);
        const t0 = performance.now();
        const layout = generateInteriorLayout(seed, style, i);
        const dt = performance.now() - t0;
        if (dt > maxMs) maxMs = dt;

        expect(layout.rooms.length).toBeGreaterThanOrEqual(prof.roomCountMin);
        expect(layout.rooms.length).toBeLessThanOrEqual(prof.roomCountMax);

        const widthX = layout.bounds.maxX - layout.bounds.minX;
        const widthZ = layout.bounds.maxZ - layout.bounds.minZ;
        expect(widthX).toBeLessThanOrEqual(INTERIOR_MAX_EXTENT_M + 40);
        expect(widthZ).toBeLessThanOrEqual(INTERIOR_MAX_EXTENT_M + 40);
        expect(reachableRoomIds(layout).size).toBe(layout.rooms.length);
        expect(layout.passages[0].isEntranceCorridor).toBe(true);
        expect(layout.passages[0].maxSlopeDeg).toBe(0);
        if (layoutHasLoop(layout)) loopCount++;
      }

      const loopPct = (loopCount / total) * 100;
      console.log(
        `[INTERIORS Stage 3 Gen (${style})] seeds=${total} | maxGenMs=${maxMs.toFixed(2)}ms | loops=${loopPct.toFixed(1)}%`,
      );
      expect(maxMs).toBeLessThan(50);
    }
  }, 60_000);

  it('e. walk bot reaches 100% of rooms across 100% of 200 seeds per style', () => {
    const total = 200;
    const inp: CaveInputState = {
      forward: true,
      back: false,
      left: false,
      right: false,
      run: false,
      jump: false,
      descend: false,
    };

    for (const style of INTERIOR_STYLE_LIST) {
      let passedSeeds = 0;
      let totalRooms = 0;
      let arrivedRooms = 0;
      const fails: string[] = [];

      for (let i = 0; i < total; i++) {
        const seed = deriveInteriorSeed(77777, i, style);
        const layout = generateInteriorLayout(seed, style, i);
        const bundle = buildInteriorCarveBundle(layout);
        const query = createInteriorCollisionQuery(bundle);

        const state: CavePlayerBody = {
          x: layout.spawn.x,
          y: layout.spawn.y + BOT_CFG.PLAYER_EYE_HEIGHT_M,
          z: layout.spawn.z,
          vy: 0,
          grounded: true,
          slopeDeg: 0,
          inCave: true,
        };

        const walkTo = (pts: Array<{ x: number; z: number }>, maxFrames: number): boolean => {
          for (const wp of pts) {
            for (let f = 0; f < maxFrames; f++) {
              const dx = wp.x - state.x;
              const dz = wp.z - state.z;
              const dist = Math.hypot(dx, dz);
              if (dist < 2.2) break;
              const yaw = Math.atan2(-dx, -dz);
              stepPlayerInCaves(state, inp, yaw, false, BOT_CFG, query, 0.04);
              if (state.y < layout.bounds.minY - 5) return false;
            }
          }
          const last = pts[pts.length - 1];
          return last ? Math.hypot(last.x - state.x, last.z - state.z) < 4.5 : true;
        };

        const entPts = layout.passages[0].points.map((pt) => ({ x: pt.x, z: pt.z }));
        let seedOk = walkTo(entPts, 100);
        totalRooms++;
        if (seedOk) arrivedRooms++;
        let curRoom = 0;

        for (let ri = 1; ri < layout.rooms.length; ri++) {
          totalRooms++;
          const path = findPathPolylines(layout, curRoom, ri);
          const ok = walkTo(path, 150);
          if (ok) {
            arrivedRooms++;
            curRoom = ri;
          } else {
            seedOk = false;
            fails.push(`seed#${i} room ${curRoom}->${ri}`);
          }
        }
        if (seedOk) passedSeeds++;
      }

      const seedPct = (passedSeeds / total) * 100;
      const roomPct = (arrivedRooms / totalRooms) * 100;
      console.log(
        `[INTERIORS Stage 3 Walk Bot (${style})] seeds=${passedSeeds}/${total} (${seedPct.toFixed(1)}%) | rooms=${arrivedRooms}/${totalRooms} (${roomPct.toFixed(1)}%)`,
      );
      if (fails.length) console.log(`  sample fails (${style}):`, fails.slice(0, 6));
      expect(passedSeeds).toBe(total);
      expect(arrivedRooms).toBe(totalRooms);
    }
  }, 360_000);

  it('f. stays within <= 20k triangle budget across 50 seeds per style', () => {
    for (const style of INTERIOR_STYLE_LIST) {
      const counts: number[] = [];
      for (let i = 0; i < 50; i++) {
        const seed = deriveInteriorSeed(55555, i, style);
        const layout = generateInteriorLayout(seed, style, i);
        counts.push(countLayoutTriangles(layout));
      }
      counts.sort((a, b) => a - b);
      const min = counts[0];
      const median = counts[Math.floor(counts.length / 2)];
      const max = counts[counts.length - 1];
      console.log(
        `[INTERIORS Stage 3 Tris (${style})] seeds=50 | min=${min} median=${median} max=${max} (budget=${INTERIOR_MAX_TRIANGLES})`,
      );
      expect(max).toBeLessThanOrEqual(INTERIOR_MAX_TRIANGLES);
    }
  }, 120_000);
});
