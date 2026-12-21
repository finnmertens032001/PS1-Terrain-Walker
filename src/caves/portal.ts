/**
 * Pure 3D cave entrance portal density builder:
 *   - Flat apron shelf in front of the mouth (8 m long, mouthWidth + 6 m wide)
 *     blended smoothly into natural slope (<= 30 deg ramp edges)
 *   - Recessed hillside cut trench creating a steep rock face (3-6 m tall, up to ~75 deg)
 *     with a solid rock lintel above the arch
 *   - Flat-floored, vertical-sided, round-topped arch tunnel running 15-20 m horizontally
 *     into the hill (pitch <= 3.4 deg)
 *   - Exact equality with heightfield outside CAVE_PORTAL_OUTER_BLEND_M
 *   - Pure groundBelow() and centerline walkability validator
 *
 * ZERO Three.js or DOM imports (fully unit-testable in Node).
 */

import { clamp, radToDeg } from '../core/math';
import {
  CAVE_PORTAL_APRON_EXTRA_WIDTH_M,
  CAVE_PORTAL_APRON_LEN_M,
  CAVE_PORTAL_CUT_MAX_HEIGHT_M,
  CAVE_PORTAL_CUT_MIN_HEIGHT_M,
  CAVE_PORTAL_OUTER_BLEND_M,
  CAVE_PORTAL_RAMP_LEN_M,
  CAVE_PORTAL_RAMP_MAX_SLOPE_DEG,
  CAVE_THROAT_MAX_PITCH_RAD,
} from './constants';
import type { CaveEntrance } from './types';

/** Fast deterministic C-infinity 3D rock crag displacement in [-1, 1] for irregular stone walls. */
function portalRockNoise(x: number, y: number, z: number, seed: number): number {
  const ph = (seed % 1024) * 0.6180339;
  const a = Math.sin(x * 0.43 + z * 0.37 + ph) * Math.cos(y * 0.51 - x * 0.19 + ph * 0.5);
  const b = Math.sin(z * 0.79 - y * 0.67 + ph * 1.37);
  const c = Math.cos(x * 1.13 + y * 0.91 - z * 0.73 - ph * 0.83);
  return a * 0.52 + b * 0.32 + c * 0.16;
}

export interface PortalSpec {
  entranceId: number;
  /** World XZ anchor at the downhill front edge of the flat apron (floorY = terrain here). */
  originX: number;
  originZ: number;
  /** Unit horizontal axis pointing INTO the hillside (uphill). */
  dirX: number;
  dirZ: number;
  /** Flat floor elevation at s = 0 (front edge of the apron). */
  floorY: number;
  /** Pitch slope (dy/ds) along the flat-floored arch tunnel (|atan| <= 3.4 deg). */
  floorSlope: number;
  /** Distance from apron front (s=0) to the steep rock face / mouth line (8..18 m). */
  mouthFaceS: number;
  /** Distance from apron front (s=0) to the inner end of the arch throat. */
  throatEndS: number;
  /** Arch mouth width and height (meters). */
  mouthWidthM: number;
  mouthHeightM: number;
  halfWidth: number;
  /** Apron & cut trench half-width (mouthWidth * 0.5 + 3 m). */
  apronHalfWidth: number;
  /** Measured height (m) of the cut rock face directly behind the apron. */
  cutFaceHeightM: number;
}

export interface PortalObbXZ {
  kind: 'obb';
  cx: number;
  cz: number;
  ux: number;
  uz: number;
  halfLen: number;
  halfWidth: number;
}

export interface WalkabilityReport {
  ok: boolean;
  stepsChecked: number;
  maxStepDeltaM: number;
  maxSlopeDeg: number;
  minHeadClearanceM: number;
  reason?: string;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0.0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

function smax(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0.0) / k;
  return Math.max(a, b) + h * h * k * 0.25;
}

/**
 * Builds the deterministic PortalSpec for a hillside entrance.
 *
 * Local coordinate `s` starts at `0` on the downhill front edge of the apron
 * (where `floorY === heightAt(originX, originZ)` so the approach meets the
 * natural terrain with zero step!).
 * - `s ∈ [0, mouthFaceS]`: flat walkable apron shelf (at least 8 m long).
 * - `s = mouthFaceS`: steep rock cut face (3.5–6 m high) with arch opening.
 * - `s ∈ [mouthFaceS, throatEndS]`: flat-floored arch tunnel (15–20 m long).
 */
export function buildEntrancePortal(
  entrance: CaveEntrance,
  heightAt: (wx: number, wz: number) => number,
): PortalSpec | null {
  if (entrance.kind !== 'hillside') return null;

  const rawLen = Math.hypot(entrance.dir.x, entrance.dir.z);
  const dirX = rawLen > 1e-4 ? entrance.dir.x / rawLen : 1;
  const dirZ = rawLen > 1e-4 ? entrance.dir.z / rawLen : 0;

  const mouthWidthM = clamp(entrance.mouthWidthM ?? Math.max(5.0, entrance.radius * 2.1), 5.0, 8.0);
  const mouthHeightM = clamp(entrance.mouthHeightM ?? Math.max(3.5, entrance.radius * 1.2), 3.5, 5.0);
  const halfWidth = mouthWidthM * 0.5;
  const apronHalfWidth = halfWidth + CAVE_PORTAL_APRON_EXTRA_WIDTH_M * 0.5;

  // Front edge of the flat apron sits 8 m downhill of entrance.position
  const apronLen = CAVE_PORTAL_APRON_LEN_M;
  const originX = entrance.position.x - dirX * apronLen;
  const originZ = entrance.position.z - dirZ * apronLen;
  const floorY = heightAt(originX, originZ);

  // Locate the rock face behind the apron where terrain rises at least `targetFaceH` above floorY
  // so the arch sits cleanly inside a 3–6 m rock face with a solid lintel over the crown.
  const targetFaceH = Math.min(
    CAVE_PORTAL_CUT_MAX_HEIGHT_M,
    Math.max(CAVE_PORTAL_CUT_MIN_HEIGHT_M, mouthHeightM + 0.8),
  );
  let mouthFaceS = apronLen;
  let cutFaceHeightM = Math.max(0, heightAt(entrance.position.x, entrance.position.z) - floorY);
  const maxSearchS = apronLen + 14.0;
  for (let s = apronLen; s <= maxSearchS; s += 1.0) {
    const sx = originX + dirX * s;
    const sz = originZ + dirZ * s;
    const h = heightAt(sx, sz) - floorY;
    cutFaceHeightM = h;
    if (h >= targetFaceH) {
      mouthFaceS = s;
      break;
    }
    mouthFaceS = s;
  }

  // Keep floor pitch gently sloped (|pitch| <= 3.4 deg) across the 15-20 m throat tunnel
  const baseThroatLen = entrance.throatStart && entrance.throatEnd
    ? clamp(
        Math.hypot(
          entrance.throatEnd.x - entrance.throatStart.x,
          entrance.throatEnd.z - entrance.throatStart.z,
        ),
        16.5,
        20.0,
      )
    : 17.5;
  const maxSlope = Math.tan(CAVE_THROAT_MAX_PITCH_RAD * 0.75);
  const floorSlope = clamp(-0.015, -maxSlope, maxSlope);
  const throatEndS = mouthFaceS + baseThroatLen;

  return {
    entranceId: entrance.id,
    originX,
    originZ,
    dirX,
    dirZ,
    floorY,
    floorSlope,
    mouthFaceS,
    throatEndS,
    mouthWidthM,
    mouthHeightM,
    halfWidth,
    apronHalfWidth,
    cutFaceHeightM,
  };
}

/**
 * Returns the oriented XZ plan footprint covering the portal's flat apron + cut trench
 * (used for terrain hole cutting and vegetation exclusion).
 */
export function getPortalFootprintXZ(portal: PortalSpec, padM = 0): PortalObbXZ {
  const s0 = -padM;
  const s1 = portal.mouthFaceS + 1.5 + padM;
  const midS = (s0 + s1) * 0.5;
  return {
    kind: 'obb',
    cx: portal.originX + portal.dirX * midS,
    cz: portal.originZ + portal.dirZ * midS,
    ux: portal.dirX,
    uz: portal.dirZ,
    halfLen: (s1 - s0) * 0.5,
    halfWidth: portal.apronHalfWidth + padM,
  };
}

/** True if world point (wx, wz) lies inside the portal apron + cut footprint expanded by marginM. */
export function isPointInPortalFootprint(
  portal: PortalSpec,
  wx: number,
  wz: number,
  marginM = 0,
): boolean {
  const rx = wx - portal.originX;
  const rz = wz - portal.originZ;
  const s = rx * portal.dirX + rz * portal.dirZ;
  const u = Math.abs(rx * -portal.dirZ + rz * portal.dirX);
  return (
    s >= -marginM &&
    s <= portal.mouthFaceS + 1.5 + marginM &&
    u <= portal.apronHalfWidth + marginM
  );
}

/**
 * Organic flat-floored arch tunnel SDF in portal local coords with natural rock crags
 * along the side jambs and ceiling. Negative inside walkable void; positive in rock.
 */
export function portalArchSignedDist(
  portal: PortalSpec,
  s: number,
  u: number,
  y: number,
): number {
  const sStart = portal.mouthFaceS - 1.5;
  const sEnd = portal.throatEndS + 1.5;
  const localFloorY = portal.floorY + Math.max(0, s - portal.mouthFaceS) * portal.floorSlope;
  const springY = localFloorY + portal.mouthHeightM * 0.45;
  const archRy = portal.mouthHeightM * 0.55;
  const hw = portal.halfWidth;

  const heightSafe = clamp((y - (localFloorY + 0.3)) / 0.9, 0, 1);
  const nearWallOrRoof = heightSafe > 0 && (Math.abs(u) > hw - 1.1 || y > springY - 0.3);
  let inwardBump = 0;
  if (nearWallOrRoof) {
    const wx = portal.originX + portal.dirX * s - portal.dirZ * u;
    const wz = portal.originZ + portal.dirZ * s + portal.dirX * u;
    const archNoise = portalRockNoise(wx, y, wz, portal.entranceId * 131 + 17);
    const ceilingSafe = clamp(Math.abs(u) / 1.6, 0.25, 1.0);
    inwardBump = (0.5 + 0.5 * archNoise) * 0.42 * heightSafe * ceilingSafe;
  }
  // Inward-only rock crag & lower-wall batter so walls look organically weathered without widening bounds
  const wallTaper =
    (1.0 - clamp((y - localFloorY) / Math.max(0.5, springY - localFloorY), 0, 1)) * 0.26 * heightSafe;

  // Natural curving side walls below springY, rounded elliptical arch roof above springY
  let dSideOrArch: number;
  if (y <= springY) {
    dSideOrArch = Math.abs(u) - hw + inwardBump + wallTaper;
  } else {
    const ny = (y - springY) / archRy;
    const nx = u / hw;
    dSideOrArch = (Math.hypot(nx, ny) - 1.0) * Math.min(hw, archRy) + inwardBump;
  }
  const dFloor = localFloorY - y;
  const dCross = smax(dSideOrArch, dFloor, 0.28);

  const sSigned = Math.max(sStart - s, s - sEnd);
  return (
    Math.hypot(Math.max(dCross, 0), Math.max(sSigned, 0)) +
    Math.min(Math.max(dCross, sSigned), 0)
  );
}

/**
 * Evaluates the combined solid density for a single hillside portal:
 *   1. Starts from `terrainSolid = surfY - y`
 *   2. Adds flat APRON shelf solid (top at `floorY`, <= 30 deg ramped edges)
 *   3. Subtracts recessed CUT trench in front of the mouth face (~75 deg rock wall + flanking walls)
 *   4. Subtracts flat-floored ARCH tunnel running 15–20 m into the hill
 *
 * Guaranteed to return `terrainSolid` EXACTLY wherever outside the portal outer blend region.
 */
export function samplePortalSolid(
  portal: PortalSpec,
  terrainSolid: number,
  x: number,
  y: number,
  z: number,
): number {
  const rx = x - portal.originX;
  const rz = z - portal.originZ;
  const s = rx * portal.dirX + rz * portal.dirZ;
  const u = rx * -portal.dirZ + rz * portal.dirX;
  const absU = Math.abs(u);

  const sMinOuter = -CAVE_PORTAL_OUTER_BLEND_M;
  const sMaxOuter = portal.throatEndS + CAVE_PORTAL_OUTER_BLEND_M;
  const uMaxOuter = portal.apronHalfWidth + CAVE_PORTAL_OUTER_BLEND_M;
  if (s <= sMinOuter || s >= sMaxOuter || absU >= uMaxOuter) return terrainSolid;

  const localFloorY = portal.floorY + Math.max(0, s - portal.mouthFaceS) * portal.floorSlope;
  // Horizontal distance outside the apron+cut plan footprint [0..mouthFaceS+1.5] x [-apronHalfW..+apronHalfW]
  const dPlanS = s < 0 ? -s : s > portal.mouthFaceS + 1.5 ? s - (portal.mouthFaceS + 1.5) : 0;
  const dPlanU = Math.max(0, absU - portal.apronHalfWidth);
  const dPlan = Math.hypot(dPlanS, dPlanU);

  let result = terrainSolid;

  // 1. APRON + CUT trench operate strictly within `dPlan < CAVE_PORTAL_OUTER_BLEND_M`
  if (dPlan < CAVE_PORTAL_OUTER_BLEND_M) {
    const outerBlend = 1.0 - smoothstep(0.0, CAVE_PORTAL_OUTER_BLEND_M, dPlan);
    const maxRampTan = Math.tan((CAVE_PORTAL_RAMP_MAX_SLOPE_DEG - 2) * (Math.PI / 180));

    // Flat apron added solid (top at floorY, edges gently ramped <= 30 deg)
    const dApronS = s < 0 ? -s : s > portal.mouthFaceS ? s - portal.mouthFaceS : 0;
    const dApron = Math.hypot(dApronS, dPlanU);
    const apronTopY = portal.floorY - Math.max(0, dApron) * maxRampTan;
    const apronSolid = apronTopY - y;
    const withApron = smax(terrainSolid, apronSolid, 0.45);

    // Irregular natural rock cut trench above floorY in front of mouthFaceS:
    // Flanking cliff shoulders & rear rock face rise organically without straight planar edges
    const faceMask = smoothstep(portal.floorY + 0.45, portal.floorY + 2.0, y);
    const nearCutFace =
      faceMask > 0 && (s > portal.mouthFaceS - 1.5 || absU > portal.apronHalfWidth - 1.2);
    const cutNoise = nearCutFace
      ? portalRockNoise(x * 0.68, y * 0.72, z * 0.68, portal.entranceId * 97 + 19)
      : 0;
    const organicMouthS = portal.mouthFaceS + cutNoise * 1.05 * faceMask;
    const organicApronHalfW = portal.apronHalfWidth + cutNoise * 0.85 * faceMask;
    const dBack = Math.max(0, s - organicMouthS);
    const dSide = Math.max(0, absU - organicApronHalfW);
    const dFront = Math.max(0, -s);
    // Keep front edge wide open toward downhill terrain; irregular rock crags on flanking walls & face
    const baseRaise = Math.hypot(dBack, dSide) * 3.2 + dFront * maxRampTan;
    const rockCrag =
      faceMask > 0 && absU > 1.6 && baseRaise > 0.6
        ? cutNoise * 0.72 * smoothstep(0.6, 2.4, baseRaise) * smoothstep(1.6, 3.0, absU)
        : 0;
    const cutFloorY = portal.floorY + Math.max(0, baseRaise + rockCrag);
    // Slight feathering over CAVE_PORTAL_RAMP_LEN_M at apron edges
    const cutFloorEdge = dPlan > 0 ? smoothstep(0.0, CAVE_PORTAL_RAMP_LEN_M, dPlan) * 0.25 : 0;
    const cutVoidSdf = y - (cutFloorY - cutFloorEdge);
    const carved = smin(withApron, -cutVoidSdf, 0.55);

    result = terrainSolid + (carved - terrainSolid) * outerBlend;
  }

  // 2. Flat-floored ARCH tunnel (always active along [mouthFaceS - 1.5 .. throatEndS])
  const dArch = portalArchSignedDist(portal, s, u, y);
  if (dArch < 2.2) {
    // Smoothly blend arch mouth through the rock face so the lintel stays solid overhead
    result = smin(result, dArch, 0.45);
    // Guarantee clean walkable flat floor at localFloorY across the entire arch interior
    if (s >= 0 && s <= portal.throatEndS && absU <= portal.halfWidth - 0.15 && y < localFloorY) {
      result = Math.max(result, localFloorY - y);
    }
  }

  return result;
}

/**
 * Pure downward density march + binary refinement returning the highest solid floor Y
 * directly below (x, startY, z), or null if no solid ground is found within maxDropM.
 */
export function groundBelow(
  sampleSolid: (x: number, y: number, z: number) => number,
  x: number,
  startY: number,
  z: number,
  maxDropM = 28,
  stepM = 0.5,
): number | null {
  let prevY = startY;
  let prevS = sampleSolid(x, prevY, z);
  // If startY happened to sit slightly inside solid (e.g. a lip), scan up briefly first
  if (prevS > 0) {
    for (let u = stepM; u <= 6.0; u += stepM) {
      const y = startY + u;
      const s = sampleSolid(x, y, z);
      if (s <= 0) {
        prevY = y;
        prevS = s;
        break;
      }
    }
  }
  if (prevS > 0) return null;

  for (let d = stepM; d <= maxDropM; d += stepM) {
    const curY = startY - d;
    const curS = sampleSolid(x, curY, z);
    if (curS >= 0) {
      // Refine zero-crossing via binary search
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
    prevS = curS;
  }
  return null;
}

/**
 * Pure walkability validator: walks the portal centre line from 20 m outside the apron
 * to 15 m inside the tunnel in 1 m steps using `groundBelow`, asserting:
 *  - step height change <= 0.6 m per 1 m step
 *  - local floor slope <= 30 deg
 *  - head clearance >= 2.0 m once inside the mouth
 */
export function validatePortalWalkability(
  portal: PortalSpec,
  sampleSolid: (x: number, y: number, z: number) => number,
  heightAt: (wx: number, wz: number) => number,
): WalkabilityReport {
  const sStart = -20;
  const sEnd = portal.mouthFaceS + 15;
  let prevFloor: number | null = null;
  let maxStepDeltaM = 0;
  let maxSlopeDeg = 0;
  let minHeadClearanceM = Infinity;
  let stepsChecked = 0;

  for (let s = sStart; s <= sEnd; s += 1) {
    const x = portal.originX + portal.dirX * s;
    const z = portal.originZ + portal.dirZ * s;
    const insideMouth = s >= portal.mouthFaceS;
    const searchTop = insideMouth
      ? portal.floorY + Math.max(0, s - portal.mouthFaceS) * portal.floorSlope + 2.2
      : Math.max(heightAt(x, z), portal.floorY) + 4.0;

    const floorY = groundBelow(sampleSolid, x, searchTop, z, 28, 0.4);
    if (floorY === null) {
      return {
        ok: false,
        stepsChecked,
        maxStepDeltaM,
        maxSlopeDeg,
        minHeadClearanceM: Number.isFinite(minHeadClearanceM) ? minHeadClearanceM : 0,
        reason: `missing floor at s=${s}`,
      };
    }

    if (prevFloor !== null) {
      const delta = Math.abs(floorY - prevFloor);
      const slopeDeg = radToDeg(Math.atan(delta));
      if (delta > maxStepDeltaM) maxStepDeltaM = delta;
      if (slopeDeg > maxSlopeDeg) maxSlopeDeg = slopeDeg;
      if (delta > 0.6) {
        return {
          ok: false,
          stepsChecked,
          maxStepDeltaM,
          maxSlopeDeg,
          minHeadClearanceM: Number.isFinite(minHeadClearanceM) ? minHeadClearanceM : 0,
          reason: `step delta ${delta.toFixed(2)}m > 0.6m at s=${s}`,
        };
      }
      if (slopeDeg > 30.0) {
        return {
          ok: false,
          stepsChecked,
          maxStepDeltaM,
          maxSlopeDeg,
          minHeadClearanceM: Number.isFinite(minHeadClearanceM) ? minHeadClearanceM : 0,
          reason: `slope ${slopeDeg.toFixed(1)}deg > 30deg at s=${s}`,
        };
      }
    }

    if (insideMouth) {
      // March upward from floorY + 0.2 m to measure ceiling head clearance
      let clearance = 6.0;
      for (let h = 0.25; h <= 6.0; h += 0.25) {
        if (sampleSolid(x, floorY + h, z) >= 0) {
          clearance = h;
          break;
        }
      }
      if (clearance < minHeadClearanceM) minHeadClearanceM = clearance;
      if (clearance < 2.0) {
        return {
          ok: false,
          stepsChecked,
          maxStepDeltaM,
          maxSlopeDeg,
          minHeadClearanceM,
          reason: `head clearance ${clearance.toFixed(2)}m < 2.0m at s=${s}`,
        };
      }
    }

    prevFloor = floorY;
    stepsChecked++;
  }

  return {
    ok: true,
    stepsChecked,
    maxStepDeltaM,
    maxSlopeDeg,
    minHeadClearanceM: Number.isFinite(minHeadClearanceM) ? minHeadClearanceM : 6.0,
  };
}
