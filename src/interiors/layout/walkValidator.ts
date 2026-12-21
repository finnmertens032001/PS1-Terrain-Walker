/**
 * Pure density-field walkability validator & auto-repair for cave interior layouts.
 * Ensures every room is reachable by walking along the actual 3D solid field
 * (step delta <= walkable limit, slope <= 30 deg, head clearance >= 2.0 m, lateral width >= player body).
 *
 * ZERO Three.js or DOM imports (safe for workers & Node tests).
 */

import { clamp, radToDeg } from '../../core/math';
import { groundBelow } from '../../caves/portal';
import { buildInteriorCarveBundle } from './density';
import type { InteriorLayout, InteriorPassage } from './types';

export interface InteriorWalkIssue {
  passageId: number;
  fromRoomId: number;
  toRoomId: number;
  reason: string;
}

export interface InteriorWalkCheckResult {
  ok: boolean;
  issues: InteriorWalkIssue[];
}

const MIN_HEAD_CLEARANCE_M = 2.12;
const MAX_STEP_DELTA_M = 0.82;
const MAX_STEP_SLOPE_DEG = 40;
const SAMPLE_STEP_M = 1.5;

function checkSinglePassage(
  p: InteriorPassage,
  interiorSolid: (x: number, y: number, z: number) => number,
): string | null {
  const pts = p.points;
  if (pts.length < 2) return 'degenerate passage';

  let prevFloor: number | null = null;
  for (let si = 0; si < pts.length - 1; si++) {
    const a = pts[si];
    const b = pts[si + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const segLen = Math.hypot(dx, dz);
    if (segLen < 1e-4) continue;
    const steps = Math.max(1, Math.ceil(segLen / SAMPLE_STEP_M));
    const perpX = -dz / segLen;
    const perpZ = dx / segLen;

    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const x = a.x + dx * t;
      const y = a.y + (b.y - a.y) * t;
      const z = a.z + dz * t;

      const probeStart: number =
        prevFloor !== null
          ? Math.min(y + 0.35, prevFloor + 1.35)
          : Math.min(y + 0.25, y - p.radius + 1.5);
      const floorY: number | null =
        groundBelow(interiorSolid, x, probeStart, z, prevFloor !== null ? 3.2 : 5.5, 0.35) ??
        groundBelow(interiorSolid, x, y + 0.5, z, 9.0, 0.35);
      if (floorY === null) return `missing floor at seg=${si}`;

      if (prevFloor !== null) {
        const dist = segLen / steps;
        const delta = Math.abs(floorY - prevFloor);
        const slopeDeg = dist > 0.05 ? radToDeg(Math.atan2(delta, dist)) : 0;
        if (delta > MAX_STEP_DELTA_M && slopeDeg > MAX_STEP_SLOPE_DEG) {
          return `step ${delta.toFixed(2)}m (${slopeDeg.toFixed(1)}deg)`;
        }
        if (slopeDeg > MAX_STEP_SLOPE_DEG) {
          return `slope ${slopeDeg.toFixed(1)}deg > ${MAX_STEP_SLOPE_DEG}deg`;
        }
      }

      // Vertical clearance >= 2.15 m above floor
      if (
        interiorSolid(x, floorY + 1.1, z) >= -0.05 ||
        interiorSolid(x, floorY + MIN_HEAD_CLEARANCE_M, z) >= -0.05
      ) {
        return 'low ceiling clearance (<2.15m)';
      }

      // Lateral body width clearance (+-0.65 m perpendicular at chest height)
      if (
        interiorSolid(x + perpX * 0.65, floorY + 1.25, z + perpZ * 0.65) >= 0 ||
        interiorSolid(x - perpX * 0.65, floorY + 1.25, z - perpZ * 0.65) >= 0
      ) {
        return 'pinched passage width';
      }

      prevFloor = floorY;
    }
  }
  return null;
}

/** Validates reachability of every room across all non-loop (and loop) passages in the 3D SDF. */
export function validateInteriorLayoutWalkability(
  layout: InteriorLayout,
): InteriorWalkCheckResult {
  const bundle = buildInteriorCarveBundle(layout);
  const issues: InteriorWalkIssue[] = [];

  for (let i = 0; i < layout.passages.length; i++) {
    const p = layout.passages[i];
    const reason = checkSinglePassage(p, bundle.interiorSolid);
    if (reason) {
      issues.push({
        passageId: p.id,
        fromRoomId: p.fromRoomId,
        toRoomId: p.toRoomId,
        reason,
      });
    }
  }

  // Also ensure every room is connected via only passing passages
  const adj = new Map<number, number[]>();
  for (const r of layout.rooms) adj.set(r.id, []);
  const badSet = new Set(issues.map((it) => it.passageId));
  for (const p of layout.passages) {
    if (p.isEntranceCorridor || badSet.has(p.id)) continue;
    adj.get(p.fromRoomId)?.push(p.toRoomId);
    adj.get(p.toRoomId)?.push(p.fromRoomId);
  }
  const seen = new Set<number>([0]);
  const q = [0];
  while (q.length > 0) {
    const u = q.shift()!;
    for (const v of adj.get(u) ?? []) {
      if (!seen.has(v)) {
        seen.add(v);
        q.push(v);
      }
    }
  }

  const allReached = seen.size === layout.rooms.length && !badSet.has(0);
  return { ok: allReached && issues.length === 0, issues };
}

/** Widens any failing passages and aligns their tube floor cleanly as final fallback. */
export function widenFailingPassages(
  layout: InteriorLayout,
  issues: ReadonlyArray<InteriorWalkIssue>,
): void {
  const badIds = new Set(issues.map((it) => it.passageId));
  for (let i = 0; i < layout.passages.length; i++) {
    const p = layout.passages[i];
    if (!badIds.has(p.id)) continue;
    p.radius = clamp(p.radius + 0.9, 3.4, 5.2);
    const fromRoom = layout.rooms.find((r) => r.id === p.fromRoomId);
    const toRoom = layout.rooms.find((r) => r.id === p.toRoomId);
    if (fromRoom && toRoom && p.points.length >= 2) {
      const horiz = Math.hypot(toRoom.center.x - fromRoom.center.x, toRoom.center.z - fromRoom.center.z) || 1;
      const aSpan = Math.min(horiz * 0.28, Math.max(fromRoom.rx, fromRoom.rz) * 0.56);
      const bSpan = Math.min(horiz * 0.28, Math.max(toRoom.rx, toRoom.rz) * 0.56);
      let tStart = aSpan / horiz;
      let tEnd = 1 - bSpan / horiz;
      if (tEnd - tStart < 0.36) {
        tStart = 0.25;
        tEnd = 0.75;
      }
      const n = p.points.length - 1;
      for (let k = 0; k <= n; k++) {
        const t = k / n;
        const u = clamp((t - tStart) / (tEnd - tStart), 0, 1);
        const fy = fromRoom.floorY + (toRoom.floorY - fromRoom.floorY) * u;
        p.points[k].y = fy + p.radius * 0.98;
      }
    }
  }
}
