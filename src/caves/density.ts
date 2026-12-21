/**
 * Seamless 3D cave density field, surface opening falloff, gradient normals,
 * and fast opening-footprint predicates (for terrain holes & vegetation exclusion).
 * Pure TypeScript — zero Three.js dependencies.
 */

import { clamp } from '../core/math';
import {
  CAVE_ENTRANCE_RING_FADE_M,
  CAVE_OVERLAP_MARGIN_M,
  CAVE_PORTAL_OUTER_BLEND_M,
  CAVE_THROAT_FADE_PAD_M,
} from './constants';
import type { CaveCarveField } from './carveField';
import { resolveEntranceThroat } from './holeGeometry';
import {
  buildEntrancePortal,
  isPointInPortalFootprint,
  samplePortalSolid,
  type PortalSpec,
} from './portal';
import type { CaveEntrance, CaveWorldData } from './types';

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Collects entrances whose expanded XZ footprint intersects [minX..maxX, minZ..maxZ]. */
export function getEntrancesNearBounds(
  caves: CaveWorldData,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  padM = 0,
): CaveEntrance[] {
  const out: CaveEntrance[] = [];
  for (let i = 0; i < caves.systems.length; i++) {
    const sys = caves.systems[i];
    const sb = sys.bounds;
    if (sb.maxX + padM < minX || sb.minX - padM > maxX || sb.maxZ + padM < minZ || sb.minZ - padM > maxZ) {
      continue;
    }
    for (let j = 0; j < sys.entrances.length; j++) {
      const e = sys.entrances[j];
      const r = e.radius + padM;
      if (
        e.position.x + r >= minX &&
        e.position.x - r <= maxX &&
        e.position.z + r >= minZ &&
        e.position.z - r <= maxZ
      ) {
        out.push(e);
      }
    }
  }
  return out;
}

/**
 * Returns true if (wx, wz) falls inside any cave entrance footprint expanded by `marginM`.
 * Used for vegetation exclusion and terrain hole-cutting.
 */
export function isPointInCaveOpening(
  caves: CaveWorldData,
  wx: number,
  wz: number,
  marginM = 0,
  portals?: ReadonlyArray<PortalSpec>,
): boolean {
  if (portals) {
    for (let i = 0; i < portals.length; i++) {
      if (isPointInPortalFootprint(portals[i], wx, wz, marginM)) return true;
    }
  }
  for (let i = 0; i < caves.systems.length; i++) {
    const sys = caves.systems[i];
    const sb = sys.bounds;
    const p = marginM + 20;
    if (wx < sb.minX - p || wx > sb.maxX + p || wz < sb.minZ - p || wz > sb.maxZ + p) continue;
    for (let j = 0; j < sys.entrances.length; j++) {
      const e = sys.entrances[j];
      const r = e.radius + marginM;
      const dx = wx - e.position.x;
      const dz = wz - e.position.z;
      if (dx * dx + dz * dz <= r * r) return true;
    }
  }
  return false;
}

/**
 * Returns true if (wx, wz) falls inside an opening's **hole** footprint where
 * heightfield triangles should be removed so the 3D cave mouth is exposed.
 * Uses a slightly tight radius so intact terrain overlaps cleanly on top of the
 * cave mesh's outer margin ring with zero cracks.
 */
export function isPointInOpeningHole(
  entrances: ReadonlyArray<CaveEntrance>,
  wx: number,
  wz: number,
  extraPadM = 0,
): boolean {
  for (let i = 0; i < entrances.length; i++) {
    const e = entrances[i];
    const r = Math.max(2.0, e.radius + extraPadM);
    const dx = wx - e.position.x;
    const dz = wz - e.position.z;
    if (dx * dx + dz * dz <= r * r) return true;
  }
  return false;
}

/**
 * Smooth entrance fade multiplier applied ONLY near the ground surface
 * (depth < 12 m) so `carve` fades cleanly to 0 around the entrance throat slot
 * while keeping deep underground tunnels 100% untouched.
 *
 * Hillside entrances fade by distance to the horizontal throat segment (creating
 * an elongated arch opening cut into the slope face rather than a circular bowl).
 * Vertical shafts retain a circular sinkhole fade.
 */
export function entranceRingFade(
  entrances: ReadonlyArray<CaveEntrance>,
  x: number,
  y: number,
  z: number,
  surfY: number,
): number {
  const depth = surfY - y;
  // Deeper underground, never attenuate tunnel carve
  if (depth >= 12 || entrances.length === 0) return 1.0;

  let best = 0;
  for (let i = 0; i < entrances.length; i++) {
    const e = entrances[i];
    if (e.kind === 'shaft') {
      const dx = x - e.position.x;
      const dz = z - e.position.z;
      const dist = Math.sqrt(dx * dx + dz * dz);
      const inner = e.radius + 0.5;
      const outer = inner + CAVE_ENTRANCE_RING_FADE_M;
      if (dist <= inner) {
        best = 1.0;
        break;
      }
      if (dist < outer) {
        const f = 1.0 - smoothstep(inner, outer, dist);
        if (f > best) best = f;
      }
      continue;
    }

    // Hillside entrance: distance to the oriented horizontal arch throat slot
    const th = resolveEntranceThroat(e);
    const rx = x - th.start.x;
    const rz = z - th.start.z;
    const s = rx * th.dirX + rz * th.dirZ;
    const lat = Math.abs(rx * -th.dirZ + rz * th.dirX);
    const ds = s < 0 ? -s : s > th.length ? s - th.length : 0;
    const dl = Math.max(0, lat - (th.halfWidth + 0.35));
    const dSlot = Math.hypot(ds, dl);
    if (dSlot <= 0) {
      best = 1.0;
      break;
    }
    if (dSlot < CAVE_THROAT_FADE_PAD_M) {
      const f = 1.0 - smoothstep(0, CAVE_THROAT_FADE_PAD_M, dSlot);
      if (f > best) best = f;
    }
  }

  // Blend smoothly from surface-gated throat fade (at depth=0) to full carve (depth>=12)
  const depthBlend = smoothstep(5.0, 12.0, depth);
  return best + (1.0 - best) * depthBlend;
}

/**
 * Evaluates effective carve depth with smooth opening-collar attenuation near the surface.
 */
export function sampleEffectiveCarve(
  field: CaveCarveField,
  nearbyEntrances: ReadonlyArray<CaveEntrance>,
  surfY: number,
  x: number,
  y: number,
  z: number,
): number {
  const raw = field.caveCarve(x, y, z);
  if (raw <= 0) return 0;
  const fade = entranceRingFade(nearbyEntrances, x, y, z, surfY);
  return raw * fade;
}

const MAX_CAVE_SDF_M = 16.0;

function resolvePortals(
  nearbyEntrances: ReadonlyArray<CaveEntrance>,
  heightAt: (wx: number, wz: number) => number,
  portals?: ReadonlyArray<PortalSpec>,
): ReadonlyArray<PortalSpec> {
  if (portals !== undefined) return portals;
  const out: PortalSpec[] = [];
  for (let i = 0; i < nearbyEntrances.length; i++) {
    const p = buildEntrancePortal(nearbyEntrances[i], heightAt);
    if (p) out.push(p);
  }
  return out;
}

/**
 * Continuous 3D solid density field combining:
 *   1. Exact heightfield: `terrainSolid = surfaceHeight(x, z) - y`
 *   2. Interior worm tunnels / chambers / shafts via smooth-min SDF
 *   3. Hillside entrance portals (flat apron shelf + steep rock cut + flat-floor arch)
 *
 * Positive = solid rock/ground, negative = open air or hollow cave void.
 * Outside every cave and outside CAVE_PORTAL_OUTER_BLEND_M of every portal,
 * equals the exact heightfield `surfaceHeight(x, z) - y`.
 */
export function sampleSolidDensity(
  field: CaveCarveField,
  nearbyEntrances: ReadonlyArray<CaveEntrance>,
  heightAt: (wx: number, wz: number) => number,
  x: number,
  y: number,
  z: number,
  portals?: ReadonlyArray<PortalSpec>,
): number {
  const surfY = heightAt(x, z);
  const terrainSolid = surfY - y;
  const activePortals = resolvePortals(nearbyEntrances, heightAt, portals);

  // Smoothly suppress interior worm-tunnel carving over hillside aprons so floor stays flat
  // without creating a hard density discontinuity at the mouth line (s = mouthFaceS + 2.0).
  let apronCarveWeight = 1.0;
  if (surfY - y < 12.0 && activePortals.length > 0) {
    for (let i = 0; i < activePortals.length; i++) {
      const p = activePortals[i];
      const rx = x - p.originX;
      const rz = z - p.originZ;
      const s = rx * p.dirX + rz * p.dirZ;
      if (s > -CAVE_PORTAL_OUTER_BLEND_M && s < p.mouthFaceS + 5.0) {
        const u = Math.abs(rx * -p.dirZ + rz * p.dirX);
        const uMax = p.apronHalfWidth + CAVE_PORTAL_OUTER_BLEND_M;
        if (u < uMax) {
          const sAllow = smoothstep(p.mouthFaceS + 0.5, p.mouthFaceS + 5.0, s);
          const uAllow = smoothstep(p.apronHalfWidth, uMax, u);
          const dAllow = smoothstep(6.0, 12.0, surfY - y);
          const allow = Math.max(sAllow, Math.max(uAllow, dAllow));
          if (allow < apronCarveWeight) apronCarveWeight = allow;
        }
      }
    }
  }

  let solid = terrainSolid;
  if (apronCarveWeight > 0.001) {
    const rawSdf = field.caveSignedDistance(x, y, z, MAX_CAVE_SDF_M);
    if (rawSdf < MAX_CAVE_SDF_M) {
      const fade = entranceRingFade(nearbyEntrances, x, y, z, surfY) * apronCarveWeight;
      const caveSdf = rawSdf + (1.0 - fade) * MAX_CAVE_SDF_M;
      solid = terrainSolid < caveSdf ? terrainSolid : caveSdf;
    }
  }

  for (let i = 0; i < activePortals.length; i++) {
    solid = samplePortalSolid(activePortals[i], solid, x, y, z);
  }
  return solid;
}

/**
 * Smooth unit normal pointing from solid -> air/void (`normalize(-grad(solid))`).
 * Where carve == 0 and outside portal blends, equals the exact heightfield surface
 * normal so lighting is continuous across the cave/terrain seam.
 */
export function sampleSolidNormal(
  field: CaveCarveField,
  nearbyEntrances: ReadonlyArray<CaveEntrance>,
  heightAt: (wx: number, wz: number) => number,
  x: number,
  y: number,
  z: number,
  eps = 1.6,
  portals?: ReadonlyArray<PortalSpec>,
): [number, number, number] {
  const activePortals = resolvePortals(nearbyEntrances, heightAt, portals);
  const dx =
    sampleSolidDensity(field, nearbyEntrances, heightAt, x + eps, y, z, activePortals) -
    sampleSolidDensity(field, nearbyEntrances, heightAt, x - eps, y, z, activePortals);
  const dy =
    sampleSolidDensity(field, nearbyEntrances, heightAt, x, y + eps, z, activePortals) -
    sampleSolidDensity(field, nearbyEntrances, heightAt, x, y - eps, z, activePortals);
  const dz =
    sampleSolidDensity(field, nearbyEntrances, heightAt, x, y, z + eps, activePortals) -
    sampleSolidDensity(field, nearbyEntrances, heightAt, x, y, z - eps, activePortals);
  const nx = -dx;
  const ny = -dy;
  const nz = -dz;
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (len < 1e-6) return [0, 1, 0];
  return [nx / len, ny / len, nz / len];
}

/** Fast helper checking whether a terrain cell intersects any opening overlap ring. */
export function cellHasCaveOpening(
  caves: CaveWorldData,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  padM = CAVE_OVERLAP_MARGIN_M,
): boolean {
  return getEntrancesNearBounds(caves, minX, maxX, minZ, maxZ, padM).length > 0;
}
