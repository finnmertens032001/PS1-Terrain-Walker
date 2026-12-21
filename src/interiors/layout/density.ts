/**
 * Converts an InteriorLayout into the existing CaveSystem/CaveCarveField shapes
 * and provides a pure zero-Three.js signed distance function & CaveCollisionQuery
 * adapter so existing meshing, props, and stepPlayerInCaves() work unchanged.
 *
 * Sign convention: interiorSolid(x, y, z) > 0 in solid rock (including far away),
 * < 0 inside carved cave voids.
 */

import { CaveCarveField } from '../../caves/carveField';
import type { CaveCollisionQuery } from '../../caves/cavePhysics';
import { groundBelow } from '../../caves/portal';
import {
  createEmptyAabb,
  expandAabb,
  mergeAabb,
  type CaveChamber,
  type CaveSystem,
  type CaveTube,
  type CaveWorldData,
} from '../../caves/types';
import {
  INTERIOR_BOUND_PAD_M,
  INTERIOR_NOISE_AMP_M,
  INTERIOR_NOISE_FREQ,
  INTERIOR_SMOOTH_MIN_K,
  INTERIOR_SPATIAL_CELL_OVERRIDE_M,
} from './interiorDensityConfig';
import { INTERIOR_STYLE_PROFILES } from './styleProfiles';
import type { InteriorLayout } from './types';

export interface InteriorCarveBundle {
  caveWorld: CaveWorldData;
  system: CaveSystem;
  field: CaveCarveField;
  /** Signed distance: > 0 solid rock (everywhere including far outside), < 0 cave void. */
  interiorSolid: (x: number, y: number, z: number) => number;
  /** Smooth outward normal pointing solid -> void. */
  interiorNormal: (x: number, y: number, z: number, eps?: number) => [number, number, number];
}

const MAX_INTERIOR_SDF_M = 16.0;

/**
 * Converts an InteriorLayout into a CaveSystem + CaveCarveField reusing the
 * exact organic cave wall noise and smooth-min SDF from src/caves/carveField.ts.
 */
export function buildInteriorCarveBundle(layout: InteriorLayout): InteriorCarveBundle {
  const profile = INTERIOR_STYLE_PROFILES[layout.style];
  const noiseAmp = profile.noiseAmpM ?? INTERIOR_NOISE_AMP_M;
  const smoothK = profile.smoothMinK ?? INTERIOR_SMOOTH_MIN_K;
  const sysBounds = createEmptyAabb();

  const chambers: CaveChamber[] = layout.rooms.map((r) => {
    const b = createEmptyAabb();
    const hr = Math.max(r.rx, r.rz);
    const pad = noiseAmp + smoothK + 2;
    expandAabb(b, r.center.x, r.center.y, r.center.z, Math.max(hr, r.ry) + pad);
    mergeAabb(sysBounds, b);
    return {
      id: r.id,
      center: { ...r.center },
      rx: r.rx,
      ry: r.ry,
      rz: r.rz,
      yaw: r.yaw,
      bounds: b,
    };
  });

  const tubes: CaveTube[] = layout.passages.map((p) => {
    const b = createEmptyAabb();
    const pad = p.radius + noiseAmp + smoothK + 2;
    const pts = p.points.map((pt) => {
      expandAabb(b, pt.x, pt.y, pt.z, pad);
      return { x: pt.x, y: pt.y, z: pt.z, r: p.radius };
    });
    mergeAabb(sysBounds, b);
    return {
      id: p.id,
      kind: p.isLoopEdge ? 'branch' : 'tunnel',
      points: pts,
      bounds: b,
    };
  });

  // Expand slightly so rock surrounds the entire interior cleanly
  sysBounds.minX -= INTERIOR_BOUND_PAD_M;
  sysBounds.maxX += INTERIOR_BOUND_PAD_M;
  sysBounds.minY -= INTERIOR_BOUND_PAD_M;
  sysBounds.maxY += INTERIOR_BOUND_PAD_M;
  sysBounds.minZ -= INTERIOR_BOUND_PAD_M;
  sysBounds.maxZ += INTERIOR_BOUND_PAD_M;

  const system: CaveSystem = {
    id: 0,
    bounds: sysBounds,
    tubes,
    chambers,
    entrances: [],
    biome: 'default',
  };

  const caveWorld: CaveWorldData = {
    seed: layout.seed,
    spacingM: 0,
    borderMarginM: 0,
    systems: [system],
    totalEntrances: 0,
  };

  const field = new CaveCarveField(
    caveWorld,
    INTERIOR_SPATIAL_CELL_OVERRIDE_M,
    smoothK,
    noiseAmp,
    INTERIOR_NOISE_FREQ,
  );

  const roomFloors = layout.rooms.map((r) => ({
    cx: r.center.x,
    cz: r.center.z,
    floorY: r.floorY,
    rx: r.rx,
    rz: r.rz,
    ry: r.ry,
    invRx: 1 / Math.max(1, r.rx),
    invRz: 1 / Math.max(1, r.rz),
    cosY: Math.cos(-r.yaw),
    sinY: Math.sin(-r.yaw),
    isFlowstoneTerrace: layout.style === 'flowstone' && Math.min(r.rx, r.rz) >= 5.2 && r.ry >= 3.8,
    isWetPool: layout.style === 'wet' && r.waterY != null,
    isTallDome: r.ry >= 5.2,
  }));

  // Continuous walkable room floors (plus flowstone rimstone terraces, wet pool basins,
  // and tall-dome bowl flattening), flat entrance corridor floor clamp, and back doorway wall.
  const interiorSolid = (x: number, y: number, z: number): number => {
    let d = field.caveSignedDistance(x, y, z, MAX_INTERIOR_SDF_M);

    for (let i = 0; i < roomFloors.length; i++) {
      const rf = roomFloors[i];
      if (!rf.isFlowstoneTerrace && !rf.isWetPool && !rf.isTallDome) continue;
      if (y < rf.floorY - rf.ry - 6.0 || y > rf.floorY + 0.75) continue;
      const dx = x - rf.cx;
      const dz = z - rf.cz;
      if (Math.abs(dx) > rf.rx || Math.abs(dz) > rf.rz) continue;
      const ux = (dx * rf.cosY - dz * rf.sinY) * rf.invRx;
      const uz = (dx * rf.sinY + dz * rf.cosY) * rf.invRz;
      const radSq = ux * ux + uz * uz;
      if (radSq >= 0.88 * 0.88) continue;

      const rad = Math.sqrt(radSq);
      const radialFade = Math.min(1, (0.88 - rad) / 0.48);
      let targetFloorY = rf.floorY - (rf.isWetPool ? 0.14 : 0.45);
      if (rf.isFlowstoneTerrace) {
        // Gentle smoothed rimstone terraces (each step <= 0.16 m, walkable <= 24 deg slope)
        const s1 = Math.max(0, Math.min(1, (rad - 0.18) / 0.08));
        const s2 = Math.max(0, Math.min(1, (rad - 0.36) / 0.08));
        const terrace = (s1 * s1 * (3 - 2 * s1) + s2 * s2 * (3 - 2 * s2)) * 0.15;
        targetFloorY += terrace * radialFade;
      }
      const rampedFloorY = targetFloorY - (1 - radialFade) * 1.45;
      const floorSolid = rampedFloorY - y;
      if (floorSolid > d) d = floorSolid;
    }

    if (z <= 4.5 && z >= -8.0 && Math.abs(x) <= 4.2 && y < 0.2) {
      const xFade = Math.max(0, Math.min(1, (4.2 - Math.abs(x)) / 1.5));
      const zFade = Math.max(0, Math.min(1, (z + 8.0) / 4.5));
      const rampedY = -0.18 - (1 - xFade * zFade) * 1.65;
      const floorSolid = rampedY - y;
      if (floorSolid > d) d = floorSolid;
    }
    // Doorway back wall strictly sealing the entrance corridor mouth behind spawn
    if (z > 2.2 && z < 9.5 && Math.abs(x) < 5.5 && y > -2.5 && y < 8.5) {
      const xFade = Math.max(0, Math.min(1, (5.5 - Math.abs(x)) / 1.5));
      const zBackFade = Math.max(0, Math.min(1, (9.5 - z) / 2.0));
      const yFade = Math.max(0, Math.min(1, Math.min((y + 2.5) / 1.0, (8.5 - y) / 1.5)));
      const wall = (z - 2.2) * xFade * zBackFade * yFade;
      if (wall > d) d = wall;
    }
    return d;
  };

  const interiorNormal = (
    x: number,
    y: number,
    z: number,
    eps = 1.2,
  ): [number, number, number] => {
    const dx = interiorSolid(x + eps, y, z) - interiorSolid(x - eps, y, z);
    const dy = interiorSolid(x, y + eps, z) - interiorSolid(x, y - eps, z);
    const dz = interiorSolid(x, y, z + eps) - interiorSolid(x, y, z - eps);
    const nx = -dx;
    const ny = -dy;
    const nz = -dz;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (len < 1e-6) return [0, 1, 0];
    return [nx / len, ny / len, nz / len];
  };

  return { caveWorld, system, field, interiorSolid, interiorNormal };
}

/**
 * Pure adapter exposing an isolated interior SDF through CaveCollisionQuery
 * so stepPlayerInCaves() runs unchanged with zero heightfield and zero portal.
 */
export function createInteriorCollisionQuery(bundle: InteriorCarveBundle): CaveCollisionQuery {
  return {
    isNearCaveXZ: () => true,
    heightAt: () => null,
    sampleSolid: bundle.interiorSolid,
    sampleNormal: bundle.interiorNormal,
    isInsidePortalBlendXZ: () => false,
    hasRoofOverhead: () => true,
    floorBelow: (x, startY, z, maxDropM = 28) =>
      groundBelow(bundle.interiorSolid, x, startY, z, maxDropM, 0.35),
  };
}
