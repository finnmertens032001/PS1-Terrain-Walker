/**
 * Deterministic low-poly cave prop generator (pure TypeScript, zero Three.js):
 * All props are strictly natural formations:
 * - Stalactites & stalagmites
 * - Floor boulders
 * - Natural mineral crystal clusters (cyan, amber, violet)
 * - Flowstone columns (ceiling-to-floor pillars) & travertine rimstone ledges
 * - Damp moss patches & hanging water drips
 *
 * Keeps the walking center lane clear so props enrich atmosphere without blocking movement.
 */

import { clamp } from '../core/math';
import type { CaveCarveField } from './carveField';
import { getEntrancesNearBounds, sampleSolidDensity } from './density';
import { createCaveRng } from './noise3d';
import type { CaveSystem, CaveWorldData } from './types';

export type CavePropKind =
  | 'stalactite'
  | 'stalagmite'
  | 'boulder'
  | 'crystal_cyan'
  | 'crystal_amber'
  | 'crystal_violet'
  | 'column'
  | 'rimstone'
  | 'moss'
  | 'drip';

export interface CavePropMixConfig {
  stalactiteProb: number;
  stalagmiteProb: number;
  boulderProb: number;
  crystalProb: number;
  columnProb: number;
  rimstoneProb: number;
  mossProb: number;
  dripProb: number;
  violetCrystalShare: number;
}

export const DEFAULT_CAVE_PROP_MIX: CavePropMixConfig = {
  stalactiteProb: 0.72,
  stalagmiteProb: 0.45,
  boulderProb: 0.38,
  crystalProb: 0.28,
  columnProb: 0.0,
  rimstoneProb: 0.0,
  mossProb: 0.0,
  dripProb: 0.0,
  violetCrystalShare: 0.0,
};

export interface CavePropOptions {
  propMix?: CavePropMixConfig;
  customSampleSolid?: (x: number, y: number, z: number) => number;
}

export interface CavePropInstance {
  kind: CavePropKind;
  x: number;
  y: number;
  z: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  yaw: number;
  tiltX: number;
  tiltZ: number;
}

export interface CaveSystemProps {
  systemId: number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  items: CavePropInstance[];
}

const MIN_CEILING_GAP_M = 3.2;
const MIN_ENTRANCE_KEEP_CLEAR_M = 12.0;

function findVerticalSurface(
  sampleSolid: (x: number, y: number, z: number) => number,
  x: number,
  startY: number,
  z: number,
  dir: 1 | -1,
  maxDistM: number,
): number | null {
  let prevY = startY;
  if (sampleSolid(x, prevY, z) >= 0) return null;
  const step = 0.5;
  for (let d = step; d <= maxDistM; d += step) {
    const curY = startY + dir * d;
    if (sampleSolid(x, curY, z) >= 0) {
      let air = prevY;
      let sol = curY;
      for (let i = 0; i < 6; i++) {
        const mid = (air + sol) * 0.5;
        if (sampleSolid(x, mid, z) >= 0) sol = mid;
        else air = mid;
      }
      return (air + sol) * 0.5;
    }
    prevY = curY;
  }
  return null;
}

function distToAnyEntranceXZ(sys: CaveSystem, x: number, z: number): number {
  let best = Infinity;
  for (let i = 0; i < sys.entrances.length; i++) {
    const e = sys.entrances[i].position;
    const d = Math.hypot(x - e.x, z - e.z);
    if (d < best) best = d;
  }
  return best;
}

function pickCrystalKind(rng: () => number, violetShare: number): CavePropKind {
  const r = rng();
  if (r < violetShare) return 'crystal_violet';
  return r < violetShare + (1 - violetShare) * 0.68 ? 'crystal_cyan' : 'crystal_amber';
}

/**
 * Generates deterministic natural props for a single cave system.
 */
export function generatePropsForSystem(
  sys: CaveSystem,
  caves: CaveWorldData,
  field: CaveCarveField,
  heightAt: (wx: number, wz: number) => number,
  options?: CavePropOptions,
): CaveSystemProps {
  const rng = createCaveRng(caves.seed ^ ((sys.id + 1) * 0x9e3779b1));
  const mix = options?.propMix ?? DEFAULT_CAVE_PROP_MIX;
  const items: CavePropInstance[] = [];

  const localEntrances = getEntrancesNearBounds(
    caves,
    sys.bounds.minX - 24,
    sys.bounds.maxX + 24,
    sys.bounds.minZ - 24,
    sys.bounds.maxZ + 24,
    24,
  );
  const sampleSolid =
    options?.customSampleSolid ??
    ((x: number, y: number, z: number) =>
      sampleSolidDensity(field, localEntrances, heightAt, x, y, z, []));

  // 1. Tube formations: stalactites, side stalagmites, boulders, moss/drips & crystals
  for (let ti = 0; ti < sys.tubes.length; ti++) {
    const pts = sys.tubes[ti].points;
    for (let pi = 2; pi < pts.length - 1; pi++) {
      const p = pts[pi];
      if (p.r < 2.1) continue;
      if (distToAnyEntranceXZ(sys, p.x, p.z) < MIN_ENTRANCE_KEEP_CLEAR_M) continue;

      const prev = pts[pi - 1];
      const dx = p.x - prev.x;
      const dz = p.z - prev.z;
      const hLen = Math.hypot(dx, dz) || 1;
      const perpX = -dz / hLen;
      const perpZ = dx / hLen;

      // Stalactites & drips on ceilings
      const stalCount = rng() < mix.stalactiteProb ? 1 + (rng() < 0.42 ? 1 : 0) : 0;
      for (let k = 0; k < stalCount; k++) {
        const lat = (rng() * 2 - 1) * p.r * 0.56;
        const along = (rng() * 2 - 1) * 2.1;
        const sx = p.x + perpX * lat + (dx / hLen) * along;
        const sz = p.z + perpZ * lat + (dz / hLen) * along;
        if (heightAt(sx, sz) - p.y < 4.0) continue;

        const ceilY = findVerticalSurface(sampleSolid, sx, p.y, sz, 1, p.r * 1.9 + 2);
        const floorY = findVerticalSurface(sampleSolid, sx, p.y, sz, -1, p.r * 1.9 + 2);
        if (ceilY === null || floorY === null || ceilY - floorY < MIN_CEILING_GAP_M) continue;

        const len = clamp((ceilY - floorY) * (0.16 + rng() * 0.18), 0.55, 2.2);
        const rad = clamp(len * (0.2 + rng() * 0.12), 0.16, 0.52);
        items.push({
          kind: 'stalactite',
          x: sx,
          y: ceilY + 0.15,
          z: sz,
          scaleX: rad,
          scaleY: len,
          scaleZ: rad * (0.85 + rng() * 0.3),
          yaw: rng() * Math.PI * 2,
          tiltX: (rng() - 0.5) * 0.08,
          tiltZ: (rng() - 0.5) * 0.08,
        });

        if (rng() < mix.dripProb * 0.65) {
          items.push({
            kind: 'drip',
            x: sx,
            y: ceilY - len - 0.25 - rng() * 0.5,
            z: sz,
            scaleX: 0.06,
            scaleY: 0.12,
            scaleZ: 0.06,
            yaw: rng() * Math.PI * 2,
            tiltX: 0,
            tiltZ: 0,
          });
        }
      }

      // Edge-tucked stalagmite, boulder, or moss (stay clear of centerline walking lane!)
      const edgeProb = Math.max(mix.stalagmiteProb, mix.boulderProb, mix.mossProb * 0.8);
      if (rng() < edgeProb) {
        const side = rng() < 0.5 ? -1 : 1;
        const lat = side * (p.r * 0.58 + rng() * p.r * 0.18);
        const sx = p.x + perpX * lat;
        const sz = p.z + perpZ * lat;
        const floorY = findVerticalSurface(sampleSolid, sx, p.y, sz, -1, p.r * 1.7 + 2);
        if (floorY !== null && heightAt(sx, sz) - floorY > 4.0) {
          if (rng() < mix.mossProb * 0.55) {
            const mr = 0.45 + rng() * 0.45;
            items.push({
              kind: 'moss',
              x: sx,
              y: floorY + 0.04,
              z: sz,
              scaleX: mr,
              scaleY: 1,
              scaleZ: mr * (0.75 + rng() * 0.5),
              yaw: rng() * Math.PI * 2,
              tiltX: (rng() - 0.5) * 0.16,
              tiltZ: (rng() - 0.5) * 0.16,
            });
          } else if (rng() < mix.stalagmiteProb / (mix.stalagmiteProb + mix.boulderProb + 0.01)) {
            const h = 0.55 + rng() * 1.1;
            const r = 0.18 + rng() * 0.26;
            items.push({
              kind: 'stalagmite',
              x: sx,
              y: floorY - 0.12,
              z: sz,
              scaleX: r,
              scaleY: h,
              scaleZ: r * (0.85 + rng() * 0.3),
              yaw: rng() * Math.PI * 2,
              tiltX: (rng() - 0.5) * 0.1,
              tiltZ: (rng() - 0.5) * 0.1,
            });
          } else {
            const r = 0.36 + rng() * 0.52;
            items.push({
              kind: 'boulder',
              x: sx,
              y: floorY + r * 0.16,
              z: sz,
              scaleX: r * (0.85 + rng() * 0.5),
              scaleY: r * (0.55 + rng() * 0.35),
              scaleZ: r * (0.85 + rng() * 0.5),
              yaw: rng() * Math.PI * 2,
              tiltX: (rng() - 0.5) * 0.35,
              tiltZ: (rng() - 0.5) * 0.35,
            });
          }
        }
      }

      // Natural mineral crystals along walls
      if (pi % 3 === 0 && rng() < mix.crystalProb && heightAt(p.x, p.z) - p.y > 10.0) {
        const side = rng() < 0.5 ? -1 : 1;
        const lat = side * p.r * 0.62;
        const sx = p.x + perpX * lat;
        const sz = p.z + perpZ * lat;
        const floorY = findVerticalSurface(sampleSolid, sx, p.y, sz, -1, p.r * 1.6 + 2);
        if (floorY !== null) {
          const cluster = mix.crystalProb > 0.7 ? 2 : 1;
          for (let c = 0; c < cluster; c++) {
            items.push({
              kind: pickCrystalKind(rng, mix.violetCrystalShare),
              x: sx + (rng() - 0.5) * 0.35,
              y: floorY - 0.04,
              z: sz + (rng() - 0.5) * 0.35,
              scaleX: 0.16 + rng() * 0.14,
              scaleY: 0.44 + rng() * 0.50,
              scaleZ: 0.16 + rng() * 0.14,
              yaw: rng() * Math.PI * 2,
              tiltX: (rng() - 0.5) * 0.46,
              tiltZ: (rng() - 0.5) * 0.46,
            });
          }
        }
      }
    }
  }

  // 2. Cavern chambers: columns, rimstone, boulders, moss, drips & geode crystal clusters
  for (let ci = 0; ci < sys.chambers.length; ci++) {
    const ch = sys.chambers[ci];
    const cosY = Math.cos(ch.yaw);
    const sinY = Math.sin(ch.yaw);
    const count = clamp(Math.round((ch.rx + ch.rz) * 0.65), 6, 18);

    for (let k = 0; k < count; k++) {
      const ang = rng() * Math.PI * 2;
      const radFrac = 0.38 + rng() * 0.48;
      const lx = Math.cos(ang) * ch.rx * radFrac;
      const lz = Math.sin(ang) * ch.rz * radFrac;
      const sx = ch.center.x + lx * cosY - lz * sinY;
      const sz = ch.center.z + lx * sinY + lz * cosY;
      if (heightAt(sx, sz) - ch.center.y < 5.0) continue;

      const ceilY = findVerticalSurface(sampleSolid, sx, ch.center.y, sz, 1, ch.ry * 1.5 + 3);
      const floorY = findVerticalSurface(sampleSolid, sx, ch.center.y, sz, -1, ch.ry * 1.5 + 3);
      if (ceilY === null || floorY === null) continue;
      const gap = ceilY - floorY;
      if (gap < MIN_CEILING_GAP_M) continue;

      // Tall natural floor-to-ceiling columns in flowstone chambers (keep away from tight entrance rim)
      if (radFrac > 0.48 && radFrac < 0.78 && k % 3 === 0 && gap >= 4.0 && rng() < mix.columnProb) {
        const colR = clamp(0.45 + rng() * 0.45, 0.42, 0.95);
        items.push({
          kind: 'column',
          x: sx,
          y: floorY - 0.15,
          z: sz,
          scaleX: colR,
          scaleY: gap + 0.35,
          scaleZ: colR * (0.85 + rng() * 0.3),
          yaw: rng() * Math.PI * 2,
          tiltX: (rng() - 0.5) * 0.05,
          tiltZ: (rng() - 0.5) * 0.05,
        });
        continue;
      }

      if (rng() < mix.stalactiteProb * 0.85) {
        const len = clamp(gap * (0.14 + rng() * 0.19), 0.7, 2.7);
        const rad = clamp(len * (0.18 + rng() * 0.12), 0.2, 0.65);
        items.push({
          kind: 'stalactite',
          x: sx,
          y: ceilY + 0.18,
          z: sz,
          scaleX: rad,
          scaleY: len,
          scaleZ: rad,
          yaw: rng() * Math.PI * 2,
          tiltX: 0,
          tiltZ: 0,
        });

        if (rng() < mix.dripProb * 0.85) {
          items.push({
            kind: 'drip',
            x: sx + (rng() - 0.5) * 0.2,
            y: ceilY - len - 0.35 - rng() * 0.7,
            z: sz + (rng() - 0.5) * 0.2,
            scaleX: 0.07,
            scaleY: 0.14,
            scaleZ: 0.07,
            yaw: rng() * Math.PI * 2,
            tiltX: 0,
            tiltZ: 0,
          });
        }
      }

      if (radFrac > 0.50 && rng() < mix.rimstoneProb * 0.75) {
        items.push({
          kind: 'rimstone',
          x: sx,
          y: floorY + 0.08,
          z: sz,
          scaleX: 0.9 + rng() * 0.8,
          scaleY: 0.22 + rng() * 0.16,
          scaleZ: 0.7 + rng() * 0.6,
          yaw: rng() * Math.PI * 2,
          tiltX: 0,
          tiltZ: 0,
        });
      }

      if (radFrac > 0.52 && rng() < mix.stalagmiteProb * 0.75) {
        const h = 0.6 + rng() * 1.5;
        const r = 0.22 + rng() * 0.32;
        items.push({
          kind: 'stalagmite',
          x: sx,
          y: floorY - 0.12,
          z: sz,
          scaleX: r,
          scaleY: h,
          scaleZ: r,
          yaw: rng() * Math.PI * 2,
          tiltX: 0,
          tiltZ: 0,
        });
      } else if (radFrac > 0.45 && rng() < mix.boulderProb * 0.72) {
        const r = 0.42 + rng() * 0.55;
        items.push({
          kind: 'boulder',
          x: sx,
          y: floorY + r * 0.18,
          z: sz,
          scaleX: r * (0.9 + rng() * 0.4),
          scaleY: r * (0.52 + rng() * 0.32),
          scaleZ: r * (0.9 + rng() * 0.4),
          yaw: rng() * Math.PI * 2,
          tiltX: (rng() - 0.5) * 0.35,
          tiltZ: (rng() - 0.5) * 0.35,
        });
      }

      if (radFrac > 0.42 && rng() < mix.mossProb * 0.85) {
        const mr = 0.55 + rng() * 0.65;
        items.push({
          kind: 'moss',
          x: sx,
          y: floorY + 0.04,
          z: sz,
          scaleX: mr,
          scaleY: 1,
          scaleZ: mr * (0.7 + rng() * 0.5),
          yaw: rng() * Math.PI * 2,
          tiltX: (rng() - 0.5) * 0.15,
          tiltZ: (rng() - 0.5) * 0.15,
        });
      }

      // Crystals in geode chambers spawn in vibrant multi-shard clusters along outer wall
      const crystalSlotLimit = mix.crystalProb >= 0.85 ? 7 : 2;
      if (k < crystalSlotLimit && rng() < mix.crystalProb) {
        const cluster = mix.crystalProb >= 0.85 ? 3 : 1;
        for (let c = 0; c < cluster; c++) {
          items.push({
            kind: pickCrystalKind(rng, mix.violetCrystalShare),
            x: sx + (rng() - 0.5) * 0.55,
            y: floorY - 0.04,
            z: sz + (rng() - 0.5) * 0.55,
            scaleX: 0.20 + rng() * 0.18,
            scaleY: 0.52 + rng() * 0.68,
            scaleZ: 0.20 + rng() * 0.18,
            yaw: rng() * Math.PI * 2,
            tiltX: (rng() - 0.5) * 0.50,
            tiltZ: (rng() - 0.5) * 0.50,
          });
        }
      }
    }
  }

  return {
    systemId: sys.id,
    bounds: {
      minX: sys.bounds.minX,
      maxX: sys.bounds.maxX,
      minZ: sys.bounds.minZ,
      maxZ: sys.bounds.maxZ,
    },
    items,
  };
}
