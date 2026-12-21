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
  CAVE_GRID_JITTER,
  CAVE_MAX_RADIUS_M,
  CAVE_MIN_RADIUS_M,
  CAVE_MOUTH_HEIGHT_MAX_M,
  CAVE_MOUTH_HEIGHT_MIN_M,
  CAVE_MOUTH_WIDTH_MAX_M,
  CAVE_MOUTH_WIDTH_MIN_M,
  CAVE_NOISE_AMP_M,
  CAVE_PORTAL_OUTER_BLEND_M,
  CAVE_SECOND_ENTRANCE_PROB,
  CAVE_SMOOTH_MIN_K,
  CAVE_SPACING_M,
  CAVE_THROAT_RUN_MAX_M,
  CAVE_THROAT_RUN_MIN_M,
} from './constants';
import { createCaveRng, deriveCaveSeed, rngRange } from './noise3d';
import { buildEntrancePortal, samplePortalSolid, validatePortalWalkability } from './portal';
import { CaveSiteIndex } from './siteFinder';
import {
  createEmptyAabb,
  expandAabb,
  mergeAabb,
  type CaveChamber,
  type CaveEntrance,
  type CaveSystem,
  type CaveTube,
  type CaveTubePoint,
  type CaveWorldData,
} from './types';

export interface GenerateCavesOptions {
  spacingM?: number;
  borderMarginM?: number;
  seedOverride?: number;
}

const PAD_EXTRA = CAVE_NOISE_AMP_M + CAVE_SMOOTH_MIN_K + CAVE_BOUND_PAD_M;

function makeTubeBounds(points: ReadonlyArray<CaveTubePoint>): CaveTube['bounds'] {
  const b = createEmptyAabb();
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    expandAabb(b, p.x, p.y, p.z, p.r + PAD_EXTRA);
  }
  return b;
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

  const heightAt = (wx: number, wz: number): number => sampleWorldHeight(world, wx, wz, 1) ?? 0;

  const tryBuildHillsideEntrance = (
    id: number,
    systemId: number,
    site: { x: number; z: number; nx: number; nz: number; slopeDeg: number },
    mouthWidthM: number,
    mouthHeightM: number,
    throatLen: number,
  ): { entrance: CaveEntrance; inX: number; inZ: number; initRadius: number } | null => {
    const entranceY = sampleWorldHeight(world, site.x, site.z, 1);
    if (entranceY === null) return null;
    const hLen = Math.hypot(site.nx, site.nz);
    const inX = hLen > 1e-4 ? -site.nx / hLen : 1;
    const inZ = hLen > 1e-4 ? -site.nz / hLen : 0;
    const mouthHalfH = mouthHeightM * 0.5;
    const mouthHalfW = mouthWidthM * 0.5;
    const initRadius = clamp(mouthHalfH * 1.15, CAVE_MIN_RADIUS_M, Math.min(CAVE_MAX_RADIUS_M, 3.6));
    const draft: CaveEntrance = {
      id,
      systemId,
      position: { x: site.x, y: entranceY, z: site.z },
      dir: { x: inX, y: 0, z: inZ },
      radius: initRadius,
      mouthWidthM,
      mouthHeightM,
      throatStart: { x: site.x, y: entranceY + mouthHalfH * 0.5, z: site.z },
      throatEnd: {
        x: site.x + inX * throatLen,
        y: entranceY + mouthHalfH * 0.5 - 0.015 * throatLen,
        z: site.z + inZ * throatLen,
      },
      slopeDeg: site.slopeDeg,
      kind: 'hillside',
    };
    const portal = buildEntrancePortal(draft, heightAt);
    if (!portal) return null;

    // Guarantee the hillside actually rises high enough above the arch for a solid lintel & roof
    const minRoofH = portal.mouthHeightM + 0.5;
    const roofAtMouth = heightAt(
      portal.originX + portal.dirX * (portal.mouthFaceS + 2.0),
      portal.originZ + portal.dirZ * (portal.mouthFaceS + 2.0),
    ) - portal.floorY;
    const roofInside = heightAt(
      portal.originX + portal.dirX * (portal.mouthFaceS + 8.0),
      portal.originZ + portal.dirZ * (portal.mouthFaceS + 8.0),
    ) - portal.floorY;
    if (portal.cutFaceHeightM < minRoofH || roofAtMouth < minRoofH || roofInside < minRoofH) {
      return null;
    }

    const tStartCl = clampInsideXZ(
      portal.originX + portal.dirX * (portal.mouthFaceS + 1.5),
      portal.originZ + portal.dirZ * (portal.mouthFaceS + 1.5),
      Math.max(initRadius, mouthHalfW),
      minBoundX,
      maxBoundX,
      minBoundZ,
      maxBoundZ,
    );
    const tEndCl = clampInsideXZ(
      portal.originX + portal.dirX * portal.throatEndS,
      portal.originZ + portal.dirZ * portal.throatEndS,
      Math.max(initRadius, mouthHalfW),
      minBoundX,
      maxBoundX,
      minBoundZ,
      maxBoundZ,
    );
    const runLen = Math.max(1, portal.throatEndS - portal.mouthFaceS);
    const startArchY = portal.floorY + mouthHalfH * 0.5;
    const endArchY = portal.floorY + runLen * portal.floorSlope + mouthHalfH * 0.5;
    draft.throatStart = { x: tStartCl.x, y: startArchY, z: tStartCl.z };
    draft.throatEnd = { x: tEndCl.x, y: endArchY, z: tEndCl.z };

    // Require pure density walkability check to pass before shipping any hillside entrance
    const report = validatePortalWalkability(
      portal,
      (x, y, z) => samplePortalSolid(portal, heightAt(x, z) - y, x, y, z),
      heightAt,
    );
    if (!report.ok) return null;
    return { entrance: draft, inX: portal.dirX, inZ: portal.dirZ, initRadius };
  };

  for (let gz = 0; gz < rows; gz++) {
    for (let gx = 0; gx < cols; gx++) {
      const cellSeed = (seed ^ Math.imul(gx + 1, 0x9e3779b1) ^ Math.imul(gz + 1, 0x85ebca77)) >>> 0;
      const rng = createCaveRng(cellSeed);

      const baseX = minBoundX + (gx + 0.5) * cellW;
      const baseZ = minBoundZ + (gz + 0.5) * cellD;
      const jx = (rng() - 0.5) * cellW * CAVE_GRID_JITTER;
      const jz = (rng() - 0.5) * cellD * CAVE_GRID_JITTER;
      const mouthWidthM = rngRange(rng, CAVE_MOUTH_WIDTH_MIN_M, CAVE_MOUTH_WIDTH_MAX_M);
      const mouthHeightM = rngRange(rng, CAVE_MOUTH_HEIGHT_MIN_M, CAVE_MOUTH_HEIGHT_MAX_M);
      const throatLen = rngRange(rng, CAVE_THROAT_RUN_MIN_M, CAVE_THROAT_RUN_MAX_M);
      const startAngle = rngRange(rng, 0, Math.PI * 2);

      // Search candidate sites and reject any whose portal fails the walkability check
      const systemId = nextSystemId;
      let builtPrimary: ReturnType<typeof tryBuildHillsideEntrance> = null;
      const attempts = [
        [0, 0],
        [95, 0],
        [-95, 0],
        [0, 95],
        [0, -95],
        [150, 150],
        [-150, -150],
      ];
      for (let ai = 0; ai < attempts.length; ai++) {
        const [ox, oz] = attempts[ai];
        const site = siteIndex.findNearestValidSite(
          baseX + jx + ox,
          baseZ + jz + oz,
          borderMarginM,
          startAngle + ai * 0.9,
        );
        if (!site) continue;
        builtPrimary = tryBuildHillsideEntrance(
          nextEntranceId,
          systemId,
          site,
          mouthWidthM,
          mouthHeightM,
          throatLen,
        );
        if (builtPrimary) break;
      }
      if (!builtPrimary) continue;

      nextSystemId++;
      nextEntranceId++;
      const tubes: CaveTube[] = [];
      const chambers: CaveChamber[] = [];
      const entrances: CaveEntrance[] = [builtPrimary.entrance];
      let nextTubeId = 1;

      // Primary entrance throat only (15-20 m arch running into the hill, ending in a dark doorway)
      const pStart = builtPrimary.entrance.throatStart!;
      const pEnd = builtPrimary.entrance.throatEnd!;
      const pRad = builtPrimary.initRadius;
      const pPoints: CaveTubePoint[] = [
        { x: pStart.x, y: pStart.y, z: pStart.z, r: pRad },
        {
          x: (pStart.x + pEnd.x) * 0.5,
          y: (pStart.y + pEnd.y) * 0.5,
          z: (pStart.z + pEnd.z) * 0.5,
          r: pRad,
        },
        { x: pEnd.x, y: pEnd.y, z: pEnd.z, r: pRad },
      ];
      tubes.push({
        id: nextTubeId++,
        kind: 'tunnel',
        points: pPoints,
        bounds: makeTubeBounds(pPoints),
      });

      // Optional paired secondary hillside entrance (no connecting underground tunnel carved in world)
      if (rng() < CAVE_SECOND_ENTRANCE_PROB) {
        const exitSite = siteIndex.findNearestValidSite(
          pEnd.x + rngRange(rng, -110, 110),
          pEnd.z + rngRange(rng, -110, 110),
          borderMarginM,
          rngRange(rng, 0, Math.PI * 2),
          2,
          12,
          55,
        );
        if (exitSite) {
          const dist = Math.hypot(exitSite.x - builtPrimary.entrance.position.x, exitSite.z - builtPrimary.entrance.position.z);
          if (dist >= 75 && dist <= 220) {
            const eWidth = rngRange(rng, CAVE_MOUTH_WIDTH_MIN_M, CAVE_MOUTH_WIDTH_MAX_M);
            const eHeight = rngRange(rng, CAVE_MOUTH_HEIGHT_MIN_M, CAVE_MOUTH_HEIGHT_MAX_M);
            const eThroatLen = rngRange(rng, CAVE_THROAT_RUN_MIN_M, CAVE_THROAT_RUN_MAX_M);
            const builtExit = tryBuildHillsideEntrance(
              nextEntranceId,
              systemId,
              exitSite,
              eWidth,
              eHeight,
              eThroatLen,
            );
            if (builtExit) {
              nextEntranceId++;
              builtPrimary.entrance.linkedEntranceId = builtExit.entrance.id;
              builtExit.entrance.linkedEntranceId = builtPrimary.entrance.id;
              const eStart = builtExit.entrance.throatStart!;
              const eEnd = builtExit.entrance.throatEnd!;
              const rExit = builtExit.initRadius;
              const exitPts: CaveTubePoint[] = [
                { x: eStart.x, y: eStart.y, z: eStart.z, r: rExit },
                {
                  x: (eStart.x + eEnd.x) * 0.5,
                  y: (eStart.y + eEnd.y) * 0.5,
                  z: (eStart.z + eEnd.z) * 0.5,
                  r: rExit,
                },
                { x: eEnd.x, y: eEnd.y, z: eEnd.z, r: rExit },
              ];
              tubes.push({
                id: nextTubeId++,
                kind: 'exit',
                points: exitPts,
                bounds: makeTubeBounds(exitPts),
              });
              entrances.push(builtExit.entrance);
            }
          }
        }
      }

      // Compute combined system AABB (include hillside arch throats)
      const sysBounds = createEmptyAabb();
      for (const t of tubes) mergeAabb(sysBounds, t.bounds);
      for (const e of entrances) {
        if (e.kind === 'hillside' && e.throatStart && e.throatEnd) {
          const pad = Math.max((e.mouthWidthM ?? 6) * 0.5, (e.mouthHeightM ?? 4) * 0.5) + CAVE_PORTAL_OUTER_BLEND_M + PAD_EXTRA;
          expandAabb(sysBounds, e.position.x, e.position.y, e.position.z, pad);
          expandAabb(sysBounds, e.throatStart.x, e.throatStart.y, e.throatStart.z, pad);
          expandAabb(sysBounds, e.throatEnd.x, e.throatEnd.y, e.throatEnd.z, pad);
        }
      }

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
