/**
 * Pure 3D density-based player collision and underground movement physics.
 * Uses the exact same sampleSolidDensity() field as Surface Nets meshing,
 * terrain hole cutting, and portal walkability validation so visual geometry
 * and physical walls/floors/ceilings match seamlessly.
 *
 * ZERO Three.js or DOM imports (fully unit-testable in Node).
 */

import { clamp, radToDeg } from '../core/math';
import type { WorldData } from '../worldBake/types';
import { sampleWorldHeight } from '../worldCells/cellSlicer';
import type { CaveCarveField } from './carveField';
import { CAVE_PORTAL_OUTER_BLEND_M } from './constants';
import { getEntrancesNearBounds, sampleSolidDensity, sampleSolidNormal } from './density';
import { buildEntrancePortal, groundBelow, type PortalSpec } from './portal';
import type { CaveAabb, CaveEntrance, CaveWorldData } from './types';

export interface CaveInputState {
  forward: boolean;
  back: boolean;
  left: boolean;
  right: boolean;
  run: boolean;
  jump: boolean;
  descend: boolean;
}

export interface CavePlayerBody {
  x: number;
  y: number; // eye position in world space
  z: number;
  vy: number;
  grounded: boolean;
  slopeDeg: number;
  inCave?: boolean;
  caveDepthM?: number;
  bobPhase?: number;
  bobOffsetY?: number;
  stepEvent?: boolean;
  moveSpeed?: number;
}

export interface CavePhysicsConfig {
  PLAYER_EYE_HEIGHT_M: number;
  WALK_SPEED_MPS: number;
  RUN_SPEED_MPS: number;
  FLY_SPEED_MPS: number;
  MAX_WALK_SLOPE_DEG: number;
  SLIDE_SLOPE_DEG: number;
  ENABLE_HEAD_BOB: boolean;
}

export interface CaveCollisionQuery {
  /** Fast XZ reject: true only near a cave system or hillside portal outer blend box. */
  isNearCaveXZ(x: number, z: number): boolean;
  /** Exact heightfield elevation at (x, z), or null outside the world. */
  heightAt(x: number, z: number): number | null;
  /** Continuous 3D solid density (>0 solid, <0 air/void). */
  sampleSolid(x: number, y: number, z: number): number;
  /** Outward unit normal pointing solid -> air/void. */
  sampleNormal(x: number, y: number, z: number, eps?: number): [number, number, number];
  /** True when (x, z) lies inside any hillside portal apron+cut+throat outer blend area. */
  isInsidePortalBlendXZ(x: number, z: number, extraPadM?: number): boolean;
  /** True when solid rock/roof sits directly overhead within `maxRoofDistM`. */
  hasRoofOverhead(eyeX: number, eyeY: number, eyeZ: number, maxRoofDistM?: number): boolean;
  /** Finds highest solid floor below (x, startY, z), or null if none within `maxDropM`. */
  floorBelow(x: number, startY: number, z: number, maxDropM?: number): number | null;
}

interface SystemPortalBounds {
  bounds: CaveAabb;
  entrances: CaveEntrance[];
  portals: PortalSpec[];
}

export const CAVE_GRAVITY = 24;
export const CAVE_JUMP_SPEED = 8.4;
/** Slightly wider than surface radius to cover 3.2 m Surface Nets linearization + 0.3 m camera near plane. */
export const CAVE_PLAYER_RADIUS_M = 0.68;
export const CAVE_HEAD_ABOVE_EYE_M = 0.36;
export const CAVE_MAX_STEP_UP_M = 0.72;
export const CAVE_MAX_STEP_DOWN_M = 0.85;
export const CAVE_SUBSTEP_MAX_DIST_M = 0.24;
export const CAVE_MAX_SUBSTEPS = 12;

const PORTAL_QUERY_PAD_M = CAVE_PORTAL_OUTER_BLEND_M + 8;
/** Minimum Euclidean air clearance (m) required at final candidate body positions. */
const CAVE_MIN_FINAL_CLEARANCE_M = 0.08;
/** Soft camera clearance (m) used when flying near solid rock walls/ceilings. */
const CAVE_FLY_ROCK_RADIUS_M = 0.52;

function expandBoundsXZ(a: CaveAabb, minX: number, maxX: number, minZ: number, maxZ: number): void {
  if (minX < a.minX) a.minX = minX;
  if (maxX > a.maxX) a.maxX = maxX;
  if (minZ < a.minZ) a.minZ = minZ;
  if (maxZ > a.maxZ) a.maxZ = maxZ;
}

/**
 * Builds a fast, zero-Three.js CaveCollisionQuery bound to a baked world and carve field.
 */
export function createCaveCollisionQuery(
  world: WorldData,
  caves: CaveWorldData,
  field: CaveCarveField,
  reliefScale = 1,
): CaveCollisionQuery {
  const heightAtNullable = (wx: number, wz: number): number | null =>
    sampleWorldHeight(world, wx, wz, reliefScale);
  const heightAt = (wx: number, wz: number): number => heightAtNullable(wx, wz) ?? 0;

  const allPortals: PortalSpec[] = [];
  const systemList: SystemPortalBounds[] = [];
  const portalGridPad = PORTAL_QUERY_PAD_M;

  for (const sys of caves.systems) {
    const bounds: CaveAabb = {
      minX: sys.bounds.minX - 10,
      minY: sys.bounds.minY - 10,
      minZ: sys.bounds.minZ - 10,
      maxX: sys.bounds.maxX + 10,
      maxY: sys.bounds.maxY + 10,
      maxZ: sys.bounds.maxZ + 10,
    };
    const portals: PortalSpec[] = [];
    for (const e of sys.entrances) {
      const p = buildEntrancePortal(e, heightAt);
      if (!p) continue;
      portals.push(p);
      allPortals.push(p);
      const ax = p.originX;
      const az = p.originZ;
      const bx = p.originX + p.dirX * p.throatEndS;
      const bz = p.originZ + p.dirZ * p.throatEndS;
      const pad = p.apronHalfWidth + portalGridPad;
      expandBoundsXZ(
        bounds,
        Math.min(ax, bx) - pad,
        Math.max(ax, bx) + pad,
        Math.min(az, bz) - pad,
        Math.max(az, bz) + pad,
      );
    }
    systemList.push({ bounds, entrances: sys.entrances, portals });
  }

  const collectLocal = (
    x: number,
    z: number,
    padM = 28,
  ): { entrances: CaveEntrance[]; portals: PortalSpec[] } => {
    const entrances = getEntrancesNearBounds(caves, x - padM, x + padM, z - padM, z + padM, 24);
    const portals: PortalSpec[] = [];
    if (entrances.length > 0) {
      for (let i = 0; i < entrances.length; i++) {
        const eid = entrances[i].id;
        for (let j = 0; j < allPortals.length; j++) {
          if (allPortals[j].entranceId === eid) {
            portals.push(allPortals[j]);
            break;
          }
        }
      }
    }
    return { entrances, portals };
  };

  const isNearCaveXZ = (x: number, z: number): boolean => {
    if (field.isNearAnySystemXZ(x, z)) return true;
    for (let i = 0; i < systemList.length; i++) {
      const b = systemList[i].bounds;
      if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) return true;
    }
    return false;
  };

  const isInsidePortalBlendXZ = (x: number, z: number, extraPadM = 0): boolean => {
    const pad = CAVE_PORTAL_OUTER_BLEND_M + extraPadM;
    for (let i = 0; i < allPortals.length; i++) {
      const p = allPortals[i];
      const rx = x - p.originX;
      const rz = z - p.originZ;
      const s = rx * p.dirX + rz * p.dirZ;
      if (s < -pad || s > p.throatEndS + pad) continue;
      const u = Math.abs(rx * -p.dirZ + rz * p.dirX);
      if (u <= p.apronHalfWidth + pad) return true;
    }
    return false;
  };

  const sampleSolid = (x: number, y: number, z: number): number => {
    const local = collectLocal(x, z);
    return sampleSolidDensity(field, local.entrances, heightAt, x, y, z, local.portals);
  };

  const sampleNormal = (x: number, y: number, z: number, eps = 0.85): [number, number, number] => {
    const local = collectLocal(x, z);
    return sampleSolidNormal(field, local.entrances, heightAt, x, y, z, eps, local.portals);
  };

  const hasRoofOverhead = (
    eyeX: number,
    eyeY: number,
    eyeZ: number,
    maxRoofDistM = 20,
  ): boolean => {
    for (let h = 0.4; h <= maxRoofDistM; h += 0.9) {
      if (sampleSolid(eyeX, eyeY + h, eyeZ) > 0) return true;
    }
    return false;
  };

  const floorBelow = (x: number, startY: number, z: number, maxDropM = 28): number | null =>
    groundBelow(sampleSolid, x, startY, z, maxDropM, 0.35);

  return {
    isNearCaveXZ,
    heightAt: heightAtNullable,
    sampleSolid,
    sampleNormal,
    isInsidePortalBlendXZ,
    hasRoofOverhead,
    floorBelow,
  };
}

/**
 * Returns true when the player at (x, y, z) should use full 3D density physics
 * instead of the fast surface heightfield path.
 */
export function shouldUseCavePhysics(
  state: CavePlayerBody,
  cfg: CavePhysicsConfig,
  env: CaveCollisionQuery,
): boolean {
  if (!env.isNearCaveXZ(state.x, state.z)) return false;
  const surfY = env.heightAt(state.x, state.z);
  if (surfY === null) return false;
  const footY = state.y - cfg.PLAYER_EYE_HEIGHT_M;
  if (state.inCave) return true;
  if (env.isInsidePortalBlendXZ(state.x, state.z, 8.0)) return true;
  // Below the surface (e.g. descending a vertical shaft or already underground)
  if (footY < surfY - 0.35) return true;
  // Right above a shaft/cave opening void
  if (footY < surfY + 1.5 && env.sampleSolid(state.x, surfY - 0.6, state.z) < 0) return true;
  return false;
}

interface GradSample {
  d: number;
  /** True Euclidean signed distance estimate in meters (`d / gradLen`). */
  meters: number;
  /** Outward unit normal pointing solid -> air/void. */
  nx: number;
  ny: number;
  nz: number;
  gradLen: number;
}

function sampleSolidWithGrad(
  env: CaveCollisionQuery,
  x: number,
  y: number,
  z: number,
  eps = 0.3,
): GradSample {
  const d = env.sampleSolid(x, y, z);
  const dx = env.sampleSolid(x + eps, y, z) - env.sampleSolid(x - eps, y, z);
  const dy = env.sampleSolid(x, y + eps, z) - env.sampleSolid(x, y - eps, z);
  const dz = env.sampleSolid(x, y, z + eps) - env.sampleSolid(x, y, z - eps);
  const inv2Eps = 0.5 / eps;
  const gx = dx * inv2Eps;
  const gy = dy * inv2Eps;
  const gz = dz * inv2Eps;
  const gradLen = Math.hypot(gx, gy, gz);
  // Clamp so a nearby 3.2x steep cut face never shrinks flat-floor clearance into a false wall hit
  const safeGrad = Math.max(0.55, Math.min(1.65, gradLen));
  if (gradLen < 1e-5) {
    return { d, meters: d, nx: 0, ny: 1, nz: 0, gradLen: 1 };
  }
  return {
    d,
    meters: d / safeGrad,
    nx: -gx / gradLen,
    ny: -gy / gradLen,
    nz: -gz / gradLen,
    gradLen: safeGrad,
  };
}

/**
 * Pure downward density march that NEVER scans upward through walls or overhangs.
 * If `startY` itself is inside solid rock, returns `null` immediately (it's a wall).
 */
function floorBelowStrict(
  sampleSolid: (x: number, y: number, z: number) => number,
  x: number,
  startY: number,
  z: number,
  maxDropM: number,
  stepM = 0.25,
): number | null {
  let prevY = startY;
  const prevS = sampleSolid(x, prevY, z);
  if (prevS >= 0) return null;

  for (let d = stepM; d <= maxDropM; d += stepM) {
    const curY = startY - d;
    const curS = sampleSolid(x, curY, z);
    if (curS >= 0) {
      let hi = prevY;
      let lo = curY;
      for (let it = 0; it < 12; it++) {
        const mid = (lo + hi) * 0.5;
        if (sampleSolid(x, mid, z) >= 0) lo = mid;
        else hi = mid;
      }
      return (lo + hi) * 0.5;
    }
    prevY = curY;
  }
  return null;
}

function refineVerticalHit(
  sampleSolid: (x: number, y: number, z: number) => number,
  x: number,
  z: number,
  airY: number,
  solidY: number,
): number {
  let lo = airY;
  let hi = solidY;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) * 0.5;
    if (sampleSolid(x, mid, z) >= 0) hi = mid;
    else lo = mid;
  }
  return lo;
}

function bodyHeights(footY: number, eyeH: number): [number, number, number, number] {
  return [
    footY + CAVE_MAX_STEP_UP_M + 0.18,
    footY + eyeH * 0.72,
    footY + eyeH,
    footY + eyeH + CAVE_HEAD_ABOVE_EYE_M * 0.72,
  ];
}

function isBodyHorizClear(
  x: number,
  footY: number,
  z: number,
  eyeH: number,
  minClearM: number,
  env: CaveCollisionQuery,
): boolean {
  const heights = bodyHeights(footY, eyeH);
  for (let i = 0; i < heights.length; i++) {
    if (env.sampleSolid(x, heights[i], z) > -minClearM) return false;
  }
  return true;
}

function resolveHorizontalCapsule(
  x: number,
  footY: number,
  z: number,
  eyeH: number,
  radius: number,
  env: CaveCollisionQuery,
): { x: number; z: number; hitNormalX: number; hitNormalZ: number; hit: boolean } {
  let cx = x;
  let cz = z;
  let hit = false;
  let hitNX = 0;
  let hitNZ = 0;

  // Check waist, chest, eye, and crown against solid rock walls (above step-up lip)
  const sampleHeights = bodyHeights(footY, eyeH);

  for (let pass = 0; pass < 5; pass++) {
    let pushedAny = false;
    for (let i = 0; i < sampleHeights.length; i++) {
      const sy = sampleHeights[i];
      // Fast-skip finite-difference gradient when raw density cannot cross -radius
      if (env.sampleSolid(cx, sy, cz) <= -radius * 1.65) continue;
      const g = sampleSolidWithGrad(env, cx, sy, cz, 0.3);
      // True Euclidean signed distance > -radius means capsule may overlap rock surface
      if (g.meters > -radius) {
        // Ignore floors, gentle ramps, and flat ceilings for horizontal wall push-out
        if (Math.abs(g.ny) > 0.72) continue;
        const hLen = Math.hypot(g.nx, g.nz);
        if (hLen < 1e-4) continue;
        const ux = g.nx / hLen;
        const uz = g.nz / hLen;
        // Verify a real solid rock wall actually lies within `radius` m along -normal
        // (prevents phantom push-out from distant smoothstep/SDF gradient spikes)
        if (g.d < -0.02 && env.sampleSolid(cx - ux * radius, sy, cz - uz * radius) <= -0.02) {
          continue;
        }
        const pen = g.meters + radius;
        const push = Math.min(Math.max(pen, 0.015), 1.15);
        cx += ux * push;
        cz += uz * push;
        hit = true;
        hitNX = ux;
        hitNZ = uz;
        pushedAny = true;
      }
    }
    if (!pushedAny) break;
  }

  return { x: cx, z: cz, hitNormalX: hitNX, hitNormalZ: hitNZ, hit };
}

function maxBodyPenetrationMeters(
  x: number,
  footY: number,
  z: number,
  eyeH: number,
  env: CaveCollisionQuery,
): number {
  const heights = bodyHeights(footY, eyeH);
  let worst = -Infinity;
  for (let i = 0; i < heights.length; i++) {
    const raw = env.sampleSolid(x, heights[i], z);
    if (raw <= -0.5) {
      if (raw > worst) worst = raw;
      continue;
    }
    const g = sampleSolidWithGrad(env, x, heights[i], z, 0.4);
    if (g.meters > worst) worst = g.meters;
  }
  return worst;
}

function depenetrateIfEmbedded(
  x: number,
  footY: number,
  z: number,
  eyeH: number,
  env: CaveCollisionQuery,
): { x: number; footY: number; z: number } {
  let cx = x;
  let cfy = footY;
  let cz = z;
  let bestPen = maxBodyPenetrationMeters(cx, cfy, cz, eyeH, env);
  if (bestPen <= 0.0) return { x: cx, footY: cfy, z: cz };

  const heights = bodyHeights(cfy, eyeH);
  for (let iter = 0; iter < 8 && bestPen > -0.05; iter++) {
    // Find the deepest penetrating sample on the body
    let worstIdx = 0;
    let worstG: GradSample | null = null;
    for (let i = 0; i < heights.length; i++) {
      const sy = cfy + (heights[i] - footY);
      const g = sampleSolidWithGrad(env, cx, sy, cz, 0.75);
      if (!worstG || g.meters > worstG.meters) {
        worstG = g;
        worstIdx = i;
      }
    }
    if (!worstG || worstG.meters <= -0.05) break;
    const step = Math.min(Math.max(worstG.meters + 0.16, 0.08), 1.25);
    const nx = cx + worstG.nx * step;
    const ny = cfy + worstG.ny * (worstIdx === 0 ? Math.max(0, step) : step);
    const nz = cz + worstG.nz * step;
    const nextPen = maxBodyPenetrationMeters(nx, ny, nz, eyeH, env);
    if (nextPen < bestPen - 0.01) {
      cx = nx;
      cfy = ny;
      cz = nz;
      bestPen = nextPen;
    } else {
      // Try horizontal-only escape as fallback
      const hLen = Math.hypot(worstG.nx, worstG.nz);
      if (hLen < 1e-4) break;
      const hx = cx + (worstG.nx / hLen) * step;
      const hz = cz + (worstG.nz / hLen) * step;
      const hPen = maxBodyPenetrationMeters(hx, cfy, hz, eyeH, env);
      if (hPen < bestPen - 0.01) {
        cx = hx;
        cz = hz;
        bestPen = hPen;
      } else {
        break;
      }
    }
  }
  return { x: cx, footY: cfy, z: cz };
}

function pushFlyPointOutOfRock(
  x: number,
  y: number,
  z: number,
  radius: number,
  env: CaveCollisionQuery,
): { x: number; y: number; z: number } {
  let cx = x;
  let cy = y;
  let cz = z;
  for (let pass = 0; pass < 4; pass++) {
    const g = sampleSolidWithGrad(env, cx, cy, cz, 0.65);
    if (g.meters > -radius) {
      const push = Math.min(Math.max(g.meters + radius, 0.03), 1.4);
      cx += g.nx * push;
      cy += g.ny * push;
      cz += g.nz * push;
    } else {
      break;
    }
  }
  return { x: cx, y: cy, z: cz };
}

/**
 * Steps player movement using the continuous 3D cave density field.
 * Handles horizontal wall push-out & sliding, step-up onto aprons/floors,
 * head clearance & ceiling bumping, vertical shafts, jumping, gravity,
 * rock-safe fly mode below surface, and seamless transitions back onto heightfield terrain.
 */
export function stepPlayerInCaves(
  state: CavePlayerBody,
  inp: CaveInputState,
  yaw: number,
  flyMode: boolean,
  cfg: CavePhysicsConfig,
  env: CaveCollisionQuery,
  dt: number,
): void {
  const eyeH = cfg.PLAYER_EYE_HEIGHT_M;
  const fwdX = -Math.sin(yaw);
  const fwdZ = -Math.cos(yaw);
  const rightX = Math.cos(yaw);
  const rightZ = -Math.sin(yaw);

  let moveX = 0;
  let moveZ = 0;
  if (inp.forward) {
    moveX += fwdX;
    moveZ += fwdZ;
  }
  if (inp.back) {
    moveX -= fwdX;
    moveZ -= fwdZ;
  }
  if (inp.right) {
    moveX += rightX;
    moveZ += rightZ;
  }
  if (inp.left) {
    moveX -= rightX;
    moveZ -= rightZ;
  }
  const mag = Math.hypot(moveX, moveZ);
  if (mag > 0) {
    moveX /= mag;
    moveZ /= mag;
  }

  // Fly mode near caves: allow descending freely into cave voids/portals while keeping
  // the camera outside solid rock walls/ceilings so flying never glitches inside stone.
  if (flyMode) {
    const speed = inp.run ? cfg.FLY_SPEED_MPS * 2.2 : cfg.FLY_SPEED_MPS;
    const targetDx = moveX * speed * dt;
    const targetDz = moveZ * speed * dt;
    let moveY = 0;
    if (inp.jump) moveY += 1;
    if (inp.descend) moveY -= 1;
    const targetDy = moveY * speed * 0.65 * dt;

    const totalDist = Math.hypot(targetDx, targetDy, targetDz);
    const flySteps = clamp(Math.ceil(totalDist / 0.85), 1, 10);
    const sx = targetDx / flySteps;
    const sy = targetDy / flySteps;
    const sz = targetDz / flySteps;

    let fx = state.x;
    let fy = state.y;
    let fz = state.z;
    for (let i = 0; i < flySteps; i++) {
      fx += sx;
      fy += sy;
      fz += sz;
      const surfHere = env.heightAt(fx, fz);
      if (surfHere !== null && fy < surfHere + 1.0) {
        const inVoid =
          env.sampleSolid(fx, fy, fz) < 0 || env.isInsidePortalBlendXZ(fx, fz, 2.5);
        if (!inVoid) {
          fy = surfHere + 1.0;
        } else {
          // Keep flying camera gently clear of solid cave walls, lintels, and ceilings
          const pushed = pushFlyPointOutOfRock(fx, fy, fz, CAVE_FLY_ROCK_RADIUS_M, env);
          fx = pushed.x;
          fy = pushed.y;
          fz = pushed.z;
        }
      }
    }

    const surf = env.heightAt(fx, fz);
    state.x = fx;
    state.y = fy;
    state.z = fz;
    state.grounded = false;
    state.vy = 0;
    state.slopeDeg = 0;
    state.bobOffsetY = 0;
    state.stepEvent = false;
    state.moveSpeed = speed * mag;
    state.inCave = env.hasRoofOverhead(state.x, state.y, state.z);
    state.caveDepthM = surf !== null ? Math.max(0, surf - state.y) : 0;
    return;
  }

  let curX = state.x;
  let curFootY = state.y - eyeH;
  let curZ = state.z;

  // Recover cleanly if player somehow started embedded inside solid rock
  if (maxBodyPenetrationMeters(curX, curFootY, curZ, eyeH, env) > 0.02) {
    const fixed = depenetrateIfEmbedded(curX, curFootY, curZ, eyeH, env);
    curX = fixed.x;
    curFootY = fixed.footY;
    curZ = fixed.z;
  }

  const speed = inp.run ? cfg.RUN_SPEED_MPS : cfg.WALK_SPEED_MPS;
  const totalDx = moveX * speed * dt;
  const totalDz = moveZ * speed * dt;
  const totalHoriz = Math.hypot(totalDx, totalDz);
  const steps = clamp(
    Math.ceil(Math.max(totalHoriz, Math.abs(state.vy * dt)) / CAVE_SUBSTEP_MAX_DIST_M),
    1,
    CAVE_MAX_SUBSTEPS,
  );
  const subDt = dt / steps;
  const stepDx = totalDx / steps;
  const stepDz = totalDz / steps;

  let curVy = state.vy;
  let grounded = state.grounded;
  let justJumped = false;

  if (grounded && inp.jump) {
    curVy = CAVE_JUMP_SPEED;
    grounded = false;
    justJumped = true;
  }

  let remDx = stepDx;
  let remDz = stepDz;

  for (let s = 0; s < steps; s++) {
    const prevX = curX;
    const prevZ = curZ;

    // 1. Horizontal move + gradient-normalized wall push-out / sliding
    let candX = curX + remDx;
    let candZ = curZ + remDz;
    const wall = resolveHorizontalCapsule(
      candX,
      curFootY,
      candZ,
      eyeH,
      CAVE_PLAYER_RADIUS_M,
      env,
    );
    candX = wall.x;
    candZ = wall.z;

    if (wall.hit) {
      // Remove inward component so remaining sub-steps slide smoothly along curved walls
      const into = remDx * wall.hitNormalX + remDz * wall.hitNormalZ;
      if (into < 0) {
        remDx -= into * wall.hitNormalX;
        remDz -= into * wall.hitNormalZ;
      }
    }

    // Hard anti-glitch guard: never accept a horizontal position that still penetrates stone
    if (!isBodyHorizClear(candX, curFootY, candZ, eyeH, CAVE_MIN_FINAL_CLEARANCE_M, env)) {
      const prevStillBad = !isBodyHorizClear(prevX, curFootY, prevZ, eyeH, CAVE_MIN_FINAL_CLEARANCE_M, env);
      if (!prevStillBad) {
        candX = prevX;
        candZ = prevZ;
      } else {
        // Only accept if strictly less embedded than before
        if (
          maxBodyPenetrationMeters(candX, curFootY, candZ, eyeH, env) >=
          maxBodyPenetrationMeters(prevX, curFootY, prevZ, eyeH, env)
        ) {
          candX = prevX;
          candZ = prevZ;
        }
      }
    }

    // Check head clearance and strict downward floor probe (never climbs up through overhangs/walls)
    if (grounded && !justJumped) {
      const probeTopY = curFootY + CAVE_MAX_STEP_UP_M;
      if (env.sampleSolid(candX, probeTopY, candZ) >= 0) {
        // Step-up lip is inside solid rock -> wall / steep cut face, block horizontal step
        candX = prevX;
        candZ = prevZ;
      } else {
        const nextFloor = floorBelowStrict(
          env.sampleSolid,
          candX,
          probeTopY,
          candZ,
          CAVE_MAX_STEP_UP_M + CAVE_MAX_STEP_DOWN_M,
          0.25,
        );
        if (nextFloor !== null) {
          const rise = nextFloor - curFootY;
          const headClear =
            sampleSolidWithGrad(
              env,
              candX,
              nextFloor + eyeH + CAVE_HEAD_ABOVE_EYE_M,
              candZ,
              0.55,
            ).meters < -0.06;
          if (rise <= CAVE_MAX_STEP_UP_M && headClear) {
            curX = candX;
            curZ = candZ;
            curFootY = nextFloor;
          }
          // Otherwise block (too steep or low ceiling) — stay at prevX, prevZ
        } else {
          // Stepping off a ledge or shaft rim -> allow horizontal move and start falling
          curX = candX;
          curZ = candZ;
          grounded = false;
        }
      }
    } else {
      // Airborne: move freely horizontally (already wall-resolved & clearance-checked)
      curX = candX;
      curZ = candZ;
    }

    // 2. Vertical gravity, ceiling bump, and floor landing
    if (!grounded) {
      curVy -= CAVE_GRAVITY * subDt;
      const nextFootY = curFootY + curVy * subDt;
      if (curVy > 0) {
        const prevHeadY = curFootY + eyeH + CAVE_HEAD_ABOVE_EYE_M;
        const nextHeadY = nextFootY + eyeH + CAVE_HEAD_ABOVE_EYE_M;
        if (env.sampleSolid(curX, nextHeadY, curZ) >= 0) {
          const hitHead = refineVerticalHit(env.sampleSolid, curX, curZ, prevHeadY, nextHeadY);
          curFootY = Math.min(curFootY, hitHead - (eyeH + CAVE_HEAD_ABOVE_EYE_M) - 0.02);
          curVy = 0;
        } else {
          curFootY = nextFootY;
        }
      } else {
        if (env.sampleSolid(curX, nextFootY, curZ) >= 0) {
          const prevAir = curFootY + 0.05;
          curFootY = refineVerticalHit(env.sampleSolid, curX, curZ, prevAir, nextFootY);
          curVy = 0;
          grounded = true;
        } else {
          curFootY = nextFootY;
        }
      }
    }
  }

  // Final emergency depenetration safety net so the camera eye never sits inside stone
  if (sampleSolidWithGrad(env, curX, curFootY + eyeH, curZ, 0.55).meters > -0.04) {
    const fixed = depenetrateIfEmbedded(curX, curFootY, curZ, eyeH, env);
    curX = fixed.x;
    curFootY = fixed.footY;
    curZ = fixed.z;
  }

  // Final slope readout at floor contact
  const [, fny] = env.sampleNormal(curX, curFootY - 0.1, curZ, 0.85);
  const slopeDeg = radToDeg(Math.acos(clamp(fny, 0, 1)));

  state.x = curX;
  state.y = curFootY + eyeH;
  state.z = curZ;
  state.vy = curVy;
  state.grounded = grounded;
  state.slopeDeg = slopeDeg;

  const surfY = env.heightAt(curX, curZ);
  state.inCave = env.hasRoofOverhead(curX, state.y, curZ);
  state.caveDepthM = surfY !== null ? Math.max(0, surfY - state.y) : 0;

  // Walking head-bob + footstep cycle event for ambient audio
  state.stepEvent = false;
  const movingSpeed = grounded ? speed * mag : 0;
  state.moveSpeed = movingSpeed;
  if (movingSpeed > 0.5) {
    const prevPhase = state.bobPhase ?? 0;
    const freq = inp.run ? 11.5 : 8.2;
    const nextPhase = prevPhase + dt * freq;
    state.bobPhase = nextPhase;
    state.bobOffsetY = cfg.ENABLE_HEAD_BOB ? Math.sin(nextPhase) * (inp.run ? 0.085 : 0.055) : 0;
    if (Math.sin(prevPhase) <= 0 && Math.sin(nextPhase) > 0) {
      state.stepEvent = true;
    }
  } else {
    state.bobOffsetY = (state.bobOffsetY ?? 0) * Math.max(0, 1 - dt * 10);
  }
}
