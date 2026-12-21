/**
 * Deterministic procedural cave system generator (Minecraft-style worm tunnels,
 * ellipsoid chambers, branching passages, secondary openings, and rare vertical shafts).
 * Pure TypeScript — zero Three.js dependencies.
 */

import { clamp } from '../core/math';
import type { WorldData } from '../worldBake/types';
import { sampleWorldHeight } from '../worldCells/cellSlicer';
import {
  CAVE_BORDER_MARGIN_M,
  CAVE_BOUND_PAD_M,
  CAVE_BRANCH_MAX_STEPS,
  CAVE_BRANCH_MIN_STEPS,
  CAVE_BRANCH_PROB,
  CAVE_CHAMBER_DIAMETER_MAX_M,
  CAVE_CHAMBER_DIAMETER_MIN_M,
  CAVE_CHAMBER_HEIGHT_RATIO_MAX,
  CAVE_CHAMBER_HEIGHT_RATIO_MIN,
  CAVE_GRID_JITTER,
  CAVE_MAX_BRANCHES,
  CAVE_MAX_BRANCH_DEPTH,
  CAVE_MAX_DEPTH_M,
  CAVE_MAX_RADIUS_M,
  CAVE_MIN_INTERIOR_COVER_M,
  CAVE_MIN_RADIUS_M,
  CAVE_NOISE_AMP_M,
  CAVE_SECOND_ENTRANCE_PROB,
  CAVE_SHAFT_DEPTH_MAX_M,
  CAVE_SHAFT_DEPTH_MIN_M,
  CAVE_SHAFT_PROB,
  CAVE_SHAFT_RADIUS_MAX_M,
  CAVE_SHAFT_RADIUS_MIN_M,
  CAVE_SMOOTH_MIN_K,
  CAVE_SPACING_M,
  CAVE_WORM_MAX_PITCH_RAD,
  CAVE_WORM_MAX_PITCH_TURN_RAD,
  CAVE_WORM_MAX_STEPS,
  CAVE_WORM_MAX_YAW_TURN_RAD,
  CAVE_WORM_MIN_STEPS,
  CAVE_WORM_STEP_M,
} from './constants';
import { createCaveRng, deriveCaveSeed, rngRange } from './noise3d';
import { CaveSiteIndex } from './siteFinder';
import {
  createEmptyAabb,
  expandAabb,
  mergeAabb,
  type CaveChamber,
  type CaveEntrance,
  type CaveSystem,
  type CaveTube,
  type CaveTubeKind,
  type CaveTubePoint,
  type CaveWorldData,
} from './types';

export interface GenerateCavesOptions {
  spacingM?: number;
  borderMarginM?: number;
  seedOverride?: number;
}

const PAD_EXTRA = CAVE_NOISE_AMP_M + CAVE_SMOOTH_MIN_K + CAVE_BOUND_PAD_M;

function wrapAngle(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function makeTubeBounds(points: ReadonlyArray<CaveTubePoint>): CaveTube['bounds'] {
  const b = createEmptyAabb();
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    expandAabb(b, p.x, p.y, p.z, p.r + PAD_EXTRA);
  }
  return b;
}

function makeChamber(
  id: number,
  x: number,
  y: number,
  z: number,
  rng: () => number,
): CaveChamber {
  const diamX = rngRange(rng, CAVE_CHAMBER_DIAMETER_MIN_M, CAVE_CHAMBER_DIAMETER_MAX_M);
  const diamZ = rngRange(rng, CAVE_CHAMBER_DIAMETER_MIN_M, CAVE_CHAMBER_DIAMETER_MAX_M);
  const rx = diamX * 0.5;
  const rz = diamZ * 0.5;
  const ry = Math.max(
    3.6,
    ((rx + rz) * 0.5) * rngRange(rng, CAVE_CHAMBER_HEIGHT_RATIO_MIN, CAVE_CHAMBER_HEIGHT_RATIO_MAX),
  );
  const yaw = rngRange(rng, 0, Math.PI * 2);
  const horiz = Math.max(rx, rz);
  const bounds = createEmptyAabb();
  expandAabb(bounds, x, y, z, horiz + PAD_EXTRA);
  bounds.minY = y - ry - PAD_EXTRA;
  bounds.maxY = y + ry + PAD_EXTRA;
  return { id, center: { x, y, z }, rx, ry, rz, yaw, bounds };
}

function clampInsideXZ(
  x: number,
  z: number,
  r: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
): { x: number; z: number; hit: boolean } {
  const pad = r + PAD_EXTRA;
  const cx = clamp(x, minX + pad, maxX - pad);
  const cz = clamp(z, minZ + pad, maxZ - pad);
  return { x: cx, z: cz, hit: cx !== x || cz !== z };
}

/**
 * Generates deterministic CaveWorldData for a baked bounded WorldData.
 */
export function generateCaveWorld(
  world: WorldData,
  opts: GenerateCavesOptions = {},
): CaveWorldData {
  const spacingM = opts.spacingM ?? CAVE_SPACING_M;
  const borderMarginM = opts.borderMarginM ?? CAVE_BORDER_MARGIN_M;
  const wb = world.worldBounds;
  const seed =
    opts.seedOverride ??
    deriveCaveSeed(world.center.lat, world.center.lon, wb.widthM, wb.depthM);

  const usableW = wb.widthM - borderMarginM * 2;
  const usableD = wb.depthM - borderMarginM * 2;
  if (usableW <= 40 || usableD <= 40) {
    return { seed, spacingM, borderMarginM, systems: [], totalEntrances: 0 };
  }

  const siteIndex = new CaveSiteIndex(world);
  const cols = Math.max(1, Math.floor(usableW / spacingM));
  const rows = Math.max(1, Math.floor(usableD / spacingM));
  const cellW = usableW / cols;
  const cellD = usableD / rows;

  const minBoundX = wb.minX + borderMarginM;
  const maxBoundX = wb.maxX - borderMarginM;
  const minBoundZ = wb.minZ + borderMarginM;
  const maxBoundZ = wb.maxZ - borderMarginM;

  const systems: CaveSystem[] = [];
  let nextSystemId = 1;
  let nextEntranceId = 1;
  let totalEntrances = 0;

  for (let gz = 0; gz < rows; gz++) {
    for (let gx = 0; gx < cols; gx++) {
      const cellSeed = (seed ^ Math.imul(gx + 1, 0x9e3779b1) ^ Math.imul(gz + 1, 0x85ebca77)) >>> 0;
      const rng = createCaveRng(cellSeed);

      const baseX = minBoundX + (gx + 0.5) * cellW;
      const baseZ = minBoundZ + (gz + 0.5) * cellD;
      const jx = (rng() - 0.5) * cellW * CAVE_GRID_JITTER;
      const jz = (rng() - 0.5) * cellD * CAVE_GRID_JITTER;
      const site = siteIndex.findNearestValidSite(
        baseX + jx,
        baseZ + jz,
        borderMarginM,
        rngRange(rng, 0, Math.PI * 2),
      );
      if (!site) continue;

      const entranceY = sampleWorldHeight(world, site.x, site.z, 1);
      if (entranceY === null) continue;

      const systemId = nextSystemId++;
      const tubes: CaveTube[] = [];
      const chambers: CaveChamber[] = [];
      const entrances: CaveEntrance[] = [];
      let nextTubeId = 1;
      let nextChamberId = 1;
      let branchCount = 0;

      // Inward horizontal direction goes into the hillside (opposite surface normal XZ)
      const hLen = Math.hypot(site.nx, site.nz);
      const inX = hLen > 1e-4 ? -site.nx / hLen : Math.cos(rngRange(rng, 0, Math.PI * 2));
      const inZ = hLen > 1e-4 ? -site.nz / hLen : Math.sin(rngRange(rng, 0, Math.PI * 2));
      const initYaw = Math.atan2(inZ, inX);
      const initRadius = rngRange(rng, 2.8, 4.4);

      entrances.push({
        id: nextEntranceId++,
        systemId,
        position: { x: site.x, y: entranceY, z: site.z },
        dir: { x: inX, y: -0.24, z: inZ },
        radius: initRadius,
        slopeDeg: site.slopeDeg,
        kind: 'hillside',
      });

      const walkTube = (
        startX: number,
        startY: number,
        startZ: number,
        startYaw: number,
        startPitch: number,
        startRadius: number,
        steps: number,
        kind: CaveTubeKind,
        depth: number,
      ): CaveTube => {
        const points: CaveTubePoint[] = [
          { x: startX, y: startY, z: startZ, r: startRadius },
        ];
        let x = startX;
        let y = startY;
        let z = startZ;
        let yaw = startYaw;
        let pitch = startPitch;
        let radius = startRadius;
        let yawVel = 0;
        let pitchVel = 0;
        const tubeId = nextTubeId++;

        for (let i = 1; i <= steps; i++) {
          // Smooth random steering with limited turn rate
          yawVel = yawVel * 0.55 + rngRange(rng, -CAVE_WORM_MAX_YAW_TURN_RAD, CAVE_WORM_MAX_YAW_TURN_RAD) * 0.45;
          pitchVel =
            pitchVel * 0.55 +
            rngRange(rng, -CAVE_WORM_MAX_PITCH_TURN_RAD, CAVE_WORM_MAX_PITCH_TURN_RAD) * 0.45;

          // Bias gently downward in the first half of main tunnel so caves descend nicely
          const progress = i / steps;
          if (kind === 'tunnel' && progress < 0.55) pitchVel -= 0.04;
          else if (kind === 'tunnel' && progress > 0.78) pitchVel += 0.025;

          yaw = wrapAngle(yaw + clamp(yawVel, -CAVE_WORM_MAX_YAW_TURN_RAD, CAVE_WORM_MAX_YAW_TURN_RAD));
          pitch = clamp(
            pitch + clamp(pitchVel, -CAVE_WORM_MAX_PITCH_TURN_RAD, CAVE_WORM_MAX_PITCH_TURN_RAD),
            -CAVE_WORM_MAX_PITCH_RAD,
            CAVE_WORM_MAX_PITCH_RAD * 0.65,
          );

          radius = clamp(
            radius + rngRange(rng, -0.55, 0.55),
            CAVE_MIN_RADIUS_M,
            CAVE_MAX_RADIUS_M,
          );

          const cosP = Math.cos(pitch);
          let nx = x + Math.cos(yaw) * cosP * CAVE_WORM_STEP_M;
          let ny = y + Math.sin(pitch) * CAVE_WORM_STEP_M;
          let nz = z + Math.sin(yaw) * cosP * CAVE_WORM_STEP_M;

          const cl = clampInsideXZ(nx, nz, radius, minBoundX, maxBoundX, minBoundZ, maxBoundZ);
          if (cl.hit) {
            // Steer inward away from border margin
            const cx = (minBoundX + maxBoundX) * 0.5;
            const cz = (minBoundZ + maxBoundZ) * 0.5;
            yaw = Math.atan2(cz - z, cx - x);
            nx = cl.x;
            nz = cl.z;
          }

          const surf = sampleWorldHeight(world, nx, nz, 1);
          if (surf !== null) {
            const minAllowedY = surf - CAVE_MAX_DEPTH_M + radius + CAVE_NOISE_AMP_M;
            // After entrance throat (i >= 3), keep tunnel covered underground
            const maxAllowedY =
              kind === 'tunnel' && i <= 2
                ? surf - 0.5
                : surf - CAVE_MIN_INTERIOR_COVER_M - radius;
            if (ny < minAllowedY) {
              ny = minAllowedY;
              pitch = Math.max(pitch, 0.08);
            } else if (ny > maxAllowedY) {
              ny = maxAllowedY;
              pitch = Math.min(pitch, -0.1);
            }
          }

          x = nx;
          y = ny;
          z = nz;
          points.push({ x, y, z, r: radius });

          // Occasional branching + junction chamber
          if (
            depth < CAVE_MAX_BRANCH_DEPTH &&
            branchCount < CAVE_MAX_BRANCHES &&
            i >= 4 &&
            i <= steps - 3 &&
            rng() < CAVE_BRANCH_PROB
          ) {
            branchCount++;
            const side = rng() < 0.5 ? -1 : 1;
            const bYaw = wrapAngle(yaw + side * rngRange(rng, 0.65, 1.35));
            const bPitch = clamp(pitch + rngRange(rng, -0.22, 0.14), -0.45, 0.25);
            const bSteps = Math.round(rngRange(rng, CAVE_BRANCH_MIN_STEPS, CAVE_BRANCH_MAX_STEPS));
            const jChamber = makeChamber(nextChamberId++, x, y, z, rng);
            const jPad = Math.max(jChamber.rx, jChamber.rz) + PAD_EXTRA;
            jChamber.center.x = clamp(jChamber.center.x, minBoundX + jPad, maxBoundX - jPad);
            jChamber.center.z = clamp(jChamber.center.z, minBoundZ + jPad, maxBoundZ - jPad);
            jChamber.bounds.minX = jChamber.center.x - jPad;
            jChamber.bounds.maxX = jChamber.center.x + jPad;
            jChamber.bounds.minZ = jChamber.center.z - jPad;
            jChamber.bounds.maxZ = jChamber.center.z + jPad;
            chambers.push(jChamber);
            tubes.push(
              walkTube(x, y, z, bYaw, bPitch, Math.max(CAVE_MIN_RADIUS_M, radius * 0.85), bSteps, 'branch', depth + 1),
            );
          }
        }

        const tube: CaveTube = {
          id: tubeId,
          kind,
          points,
          bounds: makeTubeBounds(points),
        };
        return tube;
      };

      // Main worm tunnel starts just outside the hillside so it punches cleanly out of the slope
      const throatStartX = site.x - inX * 2.5;
      const throatStartZ = site.z - inZ * 2.5;
      const throatClamped = clampInsideXZ(
        throatStartX,
        throatStartZ,
        initRadius,
        minBoundX,
        maxBoundX,
        minBoundZ,
        maxBoundZ,
      );
      const mainSteps = Math.round(rngRange(rng, CAVE_WORM_MIN_STEPS, CAVE_WORM_MAX_STEPS));
      const mainTube = walkTube(
        throatClamped.x,
        entranceY + 0.6,
        throatClamped.z,
        initYaw,
        rngRange(rng, -0.34, -0.14),
        initRadius,
        mainSteps,
        'tunnel',
        0,
      );
      tubes.unshift(mainTube);

      // End cavern chamber at tail of main tunnel
      const tail = mainTube.points[mainTube.points.length - 1];
      if (tail) {
        const surfTail = sampleWorldHeight(world, tail.x, tail.z, 1);
        const endChamber = makeChamber(nextChamberId++, tail.x, tail.y, tail.z, rng);
        if (surfTail !== null && endChamber.center.y + endChamber.ry > surfTail - 3) {
          endChamber.center.y = Math.min(endChamber.center.y, surfTail - endChamber.ry - 3);
          endChamber.bounds.minY = endChamber.center.y - endChamber.ry - PAD_EXTRA;
          endChamber.bounds.maxY = endChamber.center.y + endChamber.ry + PAD_EXTRA;
        }
        // Keep chamber strictly within XZ border margin
        const chPad = Math.max(endChamber.rx, endChamber.rz) + PAD_EXTRA;
        endChamber.center.x = clamp(endChamber.center.x, minBoundX + chPad, maxBoundX - chPad);
        endChamber.center.z = clamp(endChamber.center.z, minBoundZ + chPad, maxBoundZ - chPad);
        endChamber.bounds.minX = endChamber.center.x - chPad;
        endChamber.bounds.maxX = endChamber.center.x + chPad;
        endChamber.bounds.minZ = endChamber.center.z - chPad;
        endChamber.bounds.maxZ = endChamber.center.z + chPad;
        chambers.push(endChamber);
      }

      // Optional secondary entrance branching upward to a nearby valid hillside
      if (tail && rng() < CAVE_SECOND_ENTRANCE_PROB && mainTube.points.length >= 6) {
        const pivot = mainTube.points[Math.floor(mainTube.points.length * 0.68)];
        const exitSite = siteIndex.findNearestValidSite(
          pivot.x + rngRange(rng, -110, 110),
          pivot.z + rngRange(rng, -110, 110),
          borderMarginM,
          rngRange(rng, 0, Math.PI * 2),
          2,
          12,
          55,
        );
        if (exitSite) {
          const dist = Math.hypot(exitSite.x - pivot.x, exitSite.z - pivot.z);
          const exitY = sampleWorldHeight(world, exitSite.x, exitSite.z, 1);
          if (exitY !== null && dist >= 35 && dist <= 185) {
            const exitSteps = Math.max(4, Math.ceil(dist / 12));
            const exitPoints: CaveTubePoint[] = [];
            const rExit = rngRange(rng, 2.5, 4.0);
            for (let i = 0; i <= exitSteps; i++) {
              const t = i / exitSteps;
              const bend = Math.sin(t * Math.PI) * 10;
              const px = pivot.x + (exitSite.x - pivot.x) * t + bend * (rng() - 0.5) * 0.2;
              const pz = pivot.z + (exitSite.z - pivot.z) * t;
              const py = pivot.y + (exitY + 0.4 - pivot.y) * Math.pow(t, 1.15);
              const rad = i === exitSteps ? rExit : clamp(pivot.r * (1 - t) + rExit * t, CAVE_MIN_RADIUS_M, CAVE_MAX_RADIUS_M);
              const cl = clampInsideXZ(px, pz, rad, minBoundX, maxBoundX, minBoundZ, maxBoundZ);
              exitPoints.push({ x: cl.x, y: py, z: cl.z, r: rad });
            }
            const eh = Math.hypot(exitSite.nx, exitSite.nz);
            const eInX = eh > 1e-4 ? -exitSite.nx / eh : 0;
            const eInZ = eh > 1e-4 ? -exitSite.nz / eh : 1;
            tubes.push({
              id: nextTubeId++,
              kind: 'exit',
              points: exitPoints,
              bounds: makeTubeBounds(exitPoints),
            });
            entrances.push({
              id: nextEntranceId++,
              systemId,
              position: { x: exitSite.x, y: exitY, z: exitSite.z },
              dir: { x: eInX, y: -0.25, z: eInZ },
              radius: rExit,
              slopeDeg: exitSite.slopeDeg,
              kind: 'hillside',
            });
          }
        }
      }

      // Rare vertical shaft / sinkhole opening
      if (mainTube.points.length >= 6 && rng() < CAVE_SHAFT_PROB) {
        const anchor = mainTube.points[Math.floor(rngRange(rng, 3, mainTube.points.length - 2))];
        const surfA = sampleWorldHeight(world, anchor.x, anchor.z, 1);
        const sRad = rngRange(rng, CAVE_SHAFT_RADIUS_MIN_M, CAVE_SHAFT_RADIUS_MAX_M);
        const clA = clampInsideXZ(anchor.x, anchor.z, sRad, minBoundX, maxBoundX, minBoundZ, maxBoundZ);
        if (
          surfA !== null &&
          !siteIndex.isNearWater(clA.x, clA.z) &&
          !siteIndex.isNearRoadOrBuilding(clA.x, clA.z)
        ) {
          const depth = surfA - anchor.y;
          if (depth >= CAVE_SHAFT_DEPTH_MIN_M && depth <= CAVE_SHAFT_DEPTH_MAX_M + 10) {
            const shaftPts: CaveTubePoint[] = [
              { x: clA.x, y: anchor.y, z: clA.z, r: sRad },
              { x: clA.x + rngRange(rng, -1.5, 1.5), y: anchor.y + depth * 0.5, z: clA.z + rngRange(rng, -1.5, 1.5), r: sRad * 0.92 },
              { x: clA.x, y: surfA + 1.0, z: clA.z, r: sRad * 1.1 },
            ];
            tubes.push({
              id: nextTubeId++,
              kind: 'shaft',
              points: shaftPts,
              bounds: makeTubeBounds(shaftPts),
            });
            entrances.push({
              id: nextEntranceId++,
              systemId,
              position: { x: clA.x, y: surfA, z: clA.z },
              dir: { x: 0, y: -1, z: 0 },
              radius: sRad * 1.1,
              slopeDeg: siteIndex.evaluateSlope(clA.x, clA.z).slopeDeg,
              kind: 'shaft',
            });
          }
        }
      }

      // Compute combined system AABB
      const sysBounds = createEmptyAabb();
      for (const t of tubes) mergeAabb(sysBounds, t.bounds);
      for (const c of chambers) mergeAabb(sysBounds, c.bounds);

      systems.push({
        id: systemId,
        bounds: sysBounds,
        tubes,
        chambers,
        entrances,
        biome: 'default',
      });
      totalEntrances += entrances.length;
    }
  }

  return { seed, spacingM, borderMarginM, systems, totalEntrances };
}
