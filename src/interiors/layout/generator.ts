/**
 * Pure deterministic graph & geometry generator for Skyrim-style cave interiors.
 * Local coordinates: y up, origin (0, 0, 0) at spawn floor, flat 15 m entrance corridor along -Z.
 * Reuses createCaveRng & rngRange from src/caves/noise3d.ts.
 * ZERO Three.js or DOM imports.
 */

import { createCaveRng, rngRange } from '../../caves/noise3d';
import { clamp, radToDeg } from '../../core/math';
import {
  INTERIOR_BOUND_PAD_M,
  INTERIOR_ENTRANCE_CORRIDOR_LEN_M,
  INTERIOR_ENTRANCE_CORRIDOR_RADIUS_M,
  INTERIOR_EXTRA_EDGE_PROB,
  INTERIOR_MAX_EXTENT_M,
  INTERIOR_MAX_EXTRA_EDGES,
  INTERIOR_SECONDARY_EXIT_PROB,
  INTERIOR_VERTICAL_RANGE_M,
} from './constants';
import { INTERIOR_STYLE_PROFILES } from './styleProfiles';
import type {
  InteriorAabb,
  InteriorExit,
  InteriorLayout,
  InteriorPassage,
  InteriorPoi,
  InteriorRoom,
  InteriorStyle,
  InteriorVec3,
} from './types';
import {
  validateInteriorLayoutWalkability,
  widenFailingPassages,
} from './walkValidator';

const MAX_REPAIR_ATTEMPTS = 2;
const MAX_RAMP_SLOPE_DEG = 19;

function mix32(h: number): number {
  let x = h | 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b);
  x ^= x >>> 16;
  return x >>> 0;
}

/** Deterministic seed derived from world cave seed, entrance id, and interior style. */
export function deriveInteriorSeed(
  worldSeed: number,
  entranceId: number,
  style: InteriorStyle = 'natural',
): number {
  let styleHash = 0;
  for (let i = 0; i < style.length; i++) {
    styleHash = Math.imul(styleHash ^ style.charCodeAt(i), 16777619) | 0;
  }
  let h = mix32(worldSeed ^ 0x3f84a21d);
  h = mix32(h ^ Math.imul((entranceId + 1) | 0, 2654435761));
  h = mix32(h ^ styleHash);
  return h >>> 0;
}

function makeRoomBounds(c: InteriorVec3, rx: number, ry: number, rz: number): InteriorAabb {
  const hr = Math.max(rx, rz);
  return {
    minX: c.x - hr,
    maxX: c.x + hr,
    minY: c.y - ry,
    maxY: c.y + ry,
    minZ: c.z - hr,
    maxZ: c.z + hr,
  };
}

function mergeBounds(dst: InteriorAabb, src: InteriorAabb): void {
  if (src.minX < dst.minX) dst.minX = src.minX;
  if (src.maxX > dst.maxX) dst.maxX = src.maxX;
  if (src.minY < dst.minY) dst.minY = src.minY;
  if (src.maxY > dst.maxY) dst.maxY = src.maxY;
  if (src.minZ < dst.minZ) dst.minZ = src.minZ;
  if (src.maxZ > dst.maxZ) dst.maxZ = src.maxZ;
}

export function computeRampFractions(a: InteriorRoom, b: InteriorRoom): {
  horiz: number;
  tStart: number;
  tEnd: number;
  rampHoriz: number;
} {
  const horiz = Math.hypot(b.center.x - a.center.x, b.center.z - a.center.z) || 1;
  const aSpan = Math.min(horiz * 0.28, Math.max(a.rx, a.rz) * 0.56);
  const bSpan = Math.min(horiz * 0.28, Math.max(b.rx, b.rz) * 0.56);
  let tStart = aSpan / horiz;
  let tEnd = 1 - bSpan / horiz;
  if (tEnd - tStart < 0.36) {
    tStart = 0.25;
    tEnd = 0.75;
  }
  return { horiz, tStart, tEnd, rampHoriz: Math.max(3.0, (tEnd - tStart) * horiz) };
}

function computePassagePolyline(
  a: InteriorRoom,
  b: InteriorRoom,
  radius: number,
  bendFactor: number,
  rng: () => number,
): { points: InteriorVec3[]; maxSlopeDeg: number } {
  const dx = b.center.x - a.center.x;
  const dz = b.center.z - a.center.z;
  const { horiz, tStart, tEnd } = computeRampFractions(a, b);
  const perpX = -dz / horiz;
  const perpZ = dx / horiz;

  // Position tunnel centres so passage bottoms sit flush with chamber floorY (zero vertical step lip),
  // staying flat inside each room before ramping smoothly across the inter-room span.
  const startY = a.floorY + radius * 0.94;
  const endY = b.floorY + radius * 0.94;
  const segs = clamp(Math.round(horiz / 6.5), 4, 9);
  const bendAmp =
    bendFactor > 0.01
      ? Math.min(horiz * 0.12, 4.8) * bendFactor * (rng() < 0.5 ? -1 : 1) * rngRange(rng, 0.25, 0.9)
      : 0;

  const points: InteriorVec3[] = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const rampU = clamp((t - tStart) / (tEnd - tStart), 0, 1);
    // Keep XZ bend confined strictly between chamber edges so entrances never graze walls
    const arch = rampU > 0 && rampU < 1 ? Math.sin(rampU * Math.PI) : 0;
    const px = a.center.x + dx * t + perpX * bendAmp * arch;
    const pz = a.center.z + dz * t + perpZ * bendAmp * arch;
    const py = startY + (endY - startY) * rampU;
    points.push({ x: px, y: py, z: pz });
  }

  let maxSlopeDeg = 0;
  for (let i = 1; i < points.length; i++) {
    const p0 = points[i - 1];
    const p1 = points[i];
    const dh = Math.hypot(p1.x - p0.x, p1.z - p0.z);
    const dy = Math.abs(p1.y - p0.y);
    const sDeg = dh > 1e-4 ? radToDeg(Math.atan2(dy, dh)) : 0;
    if (sDeg > maxSlopeDeg) maxSlopeDeg = sDeg;
  }
  return { points, maxSlopeDeg };
}

function edgeRampSlopeDeg(a: InteriorRoom, b: InteriorRoom): number {
  const { rampHoriz } = computeRampFractions(a, b);
  const dy = Math.abs(b.floorY - a.floorY);
  return radToDeg(Math.atan2(dy, rampHoriz));
}

function roomCenterY(floorY: number, ry: number): number {
  return floorY + Math.min(ry * 0.92, ry * 0.56 + 1.6);
}

function pointToSegmentDistXZ(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const vx = bx - ax;
  const vz = bz - az;
  const lenSq = vx * vx + vz * vz;
  if (lenSq < 1e-6) return Math.hypot(px - ax, pz - az);
  const t = clamp(((px - ax) * vx + (pz - az) * vz) / lenSq, 0, 1);
  return Math.hypot(px - (ax + vx * t), pz - (az + vz * t));
}

function segmentClearsOtherRooms(
  rooms: ReadonlyArray<InteriorRoom>,
  aId: number,
  bId: number,
): boolean {
  const a = rooms[aId];
  const b = rooms[bId];
  for (let k = 0; k < rooms.length; k++) {
    if (k === aId || k === bId) continue;
    const o = rooms[k];
    const d = pointToSegmentDistXZ(o.center.x, o.center.z, a.center.x, a.center.z, b.center.x, b.center.z);
    if (d < Math.max(o.rx, o.rz) + 5.2) return false;
  }
  return true;
}

function orient2D(ax: number, az: number, bx: number, bz: number, cx: number, cz: number): number {
  return (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
}

function segmentsIntersectXZ(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number,
): boolean {
  const o1 = orient2D(ax, az, bx, bz, cx, cz);
  const o2 = orient2D(ax, az, bx, bz, dx, dz);
  const o3 = orient2D(cx, cz, dx, dz, ax, az);
  const o4 = orient2D(cx, cz, dx, dz, bx, bz);
  return ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0));
}

function segmentToSegmentDistXZ(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  cx: number,
  cz: number,
  dx: number,
  dz: number,
): number {
  if (segmentsIntersectXZ(ax, az, bx, bz, cx, cz, dx, dz)) return 0;
  return Math.min(
    pointToSegmentDistXZ(ax, az, cx, cz, dx, dz),
    pointToSegmentDistXZ(bx, bz, cx, cz, dx, dz),
    pointToSegmentDistXZ(cx, cz, ax, az, bx, bz),
    pointToSegmentDistXZ(dx, dz, ax, az, bx, bz),
  );
}

function edgeClearsExistingEdgesXZ(
  rooms: ReadonlyArray<InteriorRoom>,
  edges: ReadonlyArray<[number, number, boolean]>,
  aId: number,
  bId: number,
  minDistM = 11.5,
): boolean {
  const a = rooms[aId];
  const b = rooms[bId];
  // Clear entrance corridor (0, 0) -> rooms[0].center when neither endpoint is room 0
  if (aId !== 0 && bId !== 0) {
    const r0 = rooms[0];
    if (segmentToSegmentDistXZ(a.center.x, a.center.z, b.center.x, b.center.z, 0, 2, r0.center.x, r0.center.z) < minDistM) {
      return false;
    }
  }
  for (let i = 0; i < edges.length; i++) {
    const [uId, vId] = edges[i];
    if (uId === aId || uId === bId || vId === aId || vId === bId) continue;
    const u = rooms[uId];
    const v = rooms[vId];
    const dist = segmentToSegmentDistXZ(
      a.center.x,
      a.center.z,
      b.center.x,
      b.center.z,
      u.center.x,
      u.center.z,
      v.center.x,
      v.center.z,
    );
    if (dist < minDistM) return false;
  }
  return true;
}

function maxIncidentCosXZ(
  rooms: ReadonlyArray<InteriorRoom>,
  edges: ReadonlyArray<[number, number, boolean]>,
  aId: number,
  bId: number,
): number {
  const a = rooms[aId];
  const b = rooms[bId];
  const abx = b.center.x - a.center.x;
  const abz = b.center.z - a.center.z;
  const abLen = Math.hypot(abx, abz) || 1;
  let maxCos = -1;

  // Check angle against entrance corridor leaving Room 0 toward (0, 0)
  if (aId === 0 || bId === 0) {
    const other = aId === 0 ? b : a;
    const r0 = rooms[0];
    const ox = other.center.x - r0.center.x;
    const oz = other.center.z - r0.center.z;
    const oLen = Math.hypot(ox, oz) || 1;
    const ex = -r0.center.x;
    const ez = -r0.center.z;
    const eLen = Math.hypot(ex, ez) || 1;
    const c = (ox * ex + oz * ez) / (oLen * eLen);
    if (c > maxCos) maxCos = c;
  }

  for (let i = 0; i < edges.length; i++) {
    const [uId, vId] = edges[i];
    let shared: InteriorRoom | null = null;
    let p1: InteriorRoom | null = null;
    let p2: InteriorRoom | null = null;
    if (uId === aId) {
      shared = a;
      p1 = b;
      p2 = rooms[vId];
    } else if (vId === aId) {
      shared = a;
      p1 = b;
      p2 = rooms[uId];
    } else if (uId === bId) {
      shared = b;
      p1 = a;
      p2 = rooms[vId];
    } else if (vId === bId) {
      shared = b;
      p1 = a;
      p2 = rooms[uId];
    }
    if (!shared || !p1 || !p2 || abLen < 0) continue;
    const x1 = p1.center.x - shared.center.x;
    const z1 = p1.center.z - shared.center.z;
    const x2 = p2.center.x - shared.center.x;
    const z2 = p2.center.z - shared.center.z;
    const l1 = Math.hypot(x1, z1) || 1;
    const l2 = Math.hypot(x2, z2) || 1;
    const cos = (x1 * x2 + z1 * z2) / (l1 * l2);
    if (cos > maxCos) maxCos = cos;
  }
  return maxCos;
}

function generateCandidateLayout(
  normSeed: number,
  style: InteriorStyle,
  entranceId: number,
  attemptOffset: number,
): InteriorLayout {
  const profile = INTERIOR_STYLE_PROFILES[style];
  const vertRange = Math.max(4.5, INTERIOR_VERTICAL_RANGE_M * profile.verticalScale);
  const rng = createCaveRng((normSeed ^ Math.imul(attemptOffset + 1, 0x9e3779b1)) >>> 0);
  const maxSlopeTan = Math.tan((MAX_RAMP_SLOPE_DEG - 2.0) * (Math.PI / 180));
  const halfExtent = INTERIOR_MAX_EXTENT_M * 0.5;
  const spawn: InteriorVec3 = { x: 0, y: 0, z: 0 };

  // Room 0 sits at the end of the flat 15 m entrance corridor along -Z
  const rooms: InteriorRoom[] = [];
  const r0Rx = rngRange(rng, Math.max(5.0, profile.roomWidthMin * 0.45), Math.min(7.8, profile.roomWidthMax * 0.46));
  const r0Rz = rngRange(rng, Math.max(5.0, profile.roomWidthMin * 0.45), Math.min(7.8, profile.roomWidthMax * 0.46));
  const r0Ry = Math.max(3.2, Math.min(r0Rx, r0Rz) * rngRange(rng, profile.heightRatioMin, profile.heightRatioMax));
  const r0Center: InteriorVec3 = {
    x: 0,
    y: roomCenterY(0, r0Ry),
    z: -(INTERIOR_ENTRANCE_CORRIDOR_LEN_M + r0Rz * 0.45),
  };
  rooms.push({
    id: 0,
    center: r0Center,
    floorY: 0,
    rx: r0Rx,
    ry: r0Ry,
    rz: r0Rz,
    yaw: rngRange(rng, 0, Math.PI),
    isSpawn: true,
    isDeadEnd: false,
    isBiggest: false,
    degree: 0,
    bounds: makeRoomBounds(r0Center, r0Rx, r0Ry, r0Rz),
  });

  // Place remaining rooms respecting per-style count, width, height, and spacing profile
  const targetCount = Math.floor(rngRange(rng, profile.roomCountMin, profile.roomCountMax + 0.99));
  let attempts = 0;
  const maxAttempts = 560;

  while (rooms.length < targetCount && attempts < maxAttempts) {
    attempts++;
    const parent = rooms[Math.floor(rng() * rooms.length)];
    let w = rngRange(rng, profile.roomWidthMin, profile.roomWidthMax);
    if (style === 'lava_tube' && rooms.length === targetCount - 1) {
      w = Math.max(w, profile.roomWidthMax * 0.85);
    }
    const rx = w * 0.5;
    const rz = clamp(
      rx * rngRange(rng, 0.74, 1.24),
      profile.roomWidthMin * 0.5,
      profile.roomWidthMax * 0.5,
    );
    const ry = Math.max(
      3.1,
      Math.min(rx, rz) * rngRange(rng, profile.heightRatioMin, profile.heightRatioMax),
    );
    const hr = Math.max(rx, rz);

    const ang = rngRange(rng, 0, Math.PI * 2);
    const parentHr = Math.max(parent.rx, parent.rz);
    const gap = rngRange(rng, profile.roomMinGapM, Math.max(profile.roomMinGapM + 4, profile.roomSpacingMaxM));
    const dist = parentHr + hr + gap;
    const cx = parent.center.x + Math.cos(ang) * dist;
    const cz = parent.center.z + Math.sin(ang) * dist;

    // Keep well inside total extent (±100 m) and away from the entrance corridor behind spawn
    if (Math.abs(cx) + hr + 6 > halfExtent || Math.abs(cz) + hr + 6 > halfExtent) continue;
    if (cz + hr > -4 && Math.abs(cx) < hr + 8) continue;

    // Estimate available ramp length (~55% of center distance) so initial floorY stays gentle
    const approxRamp = Math.max(3.5, dist * 0.52);
    const maxDy = Math.min(vertRange * 0.65, approxRamp * maxSlopeTan);
    const floorY = clamp(
      parent.floorY + rngRange(rng, -maxDy, maxDy),
      -vertRange + ry * 0.4,
      vertRange - ry,
    );

    // Reject overlap with any existing room
    let overlaps = false;
    for (let i = 0; i < rooms.length; i++) {
      const o = rooms[i];
      const minD = Math.max(o.rx, o.rz) + hr + Math.min(profile.roomMinGapM, 6.5);
      if (Math.hypot(cx - o.center.x, cz - o.center.z) < minD) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) continue;

    const center: InteriorVec3 = { x: cx, y: roomCenterY(floorY, ry), z: cz };
    rooms.push({
      id: rooms.length,
      center,
      floorY,
      rx,
      ry,
      rz,
      yaw: rngRange(rng, 0, Math.PI),
      isSpawn: false,
      isDeadEnd: false,
      isBiggest: false,
      degree: 0,
      bounds: makeRoomBounds(center, rx, ry, rz),
    });
  }

  // Prim's MST guarantees every room is reachable from room 0
  const inTree = new Set<number>([0]);
  const edges: Array<[number, number, boolean]> = [];
  const edgeKeys = new Set<string>();
  const addEdge = (a: number, b: number, isLoop: boolean) => {
    const k = a < b ? `${a}-${b}` : `${b}-${a}`;
    if (edgeKeys.has(k)) return;
    edgeKeys.add(k);
    edges.push([a, b, isLoop]);
  };

  while (inTree.size < rooms.length) {
    let bestA = 0;
    let bestB = -1;
    let bestScore = Infinity;
    for (const aId of inTree) {
      for (let bId = 0; bId < rooms.length; bId++) {
        if (inTree.has(bId)) continue;
        const d = Math.hypot(
          rooms[aId].center.x - rooms[bId].center.x,
          rooms[aId].center.z - rooms[bId].center.z,
        );
        const slope = edgeRampSlopeDeg(rooms[aId], rooms[bId]);
        const clearPenalty = segmentClearsOtherRooms(rooms, aId, bId) ? 0 : 80;
        const crossPenalty = edgeClearsExistingEdgesXZ(rooms, edges, aId, bId, 10.5) ? 0 : 250;
        const score = d + (slope > MAX_RAMP_SLOPE_DEG ? 120 : 0) + clearPenalty + crossPenalty;
        if (score < bestScore) {
          bestScore = score;
          bestA = aId;
          bestB = bId;
        }
      }
    }
    if (bestB < 0) break;
    addEdge(bestA, bestB, false);
    inTree.add(bestB);
  }

  // Clamp child room floors gently along MST edges using actual ramp span so every ramp stays <= 20 deg
  const clampTan = Math.tan((MAX_RAMP_SLOPE_DEG - 1.5) * (Math.PI / 180));
  for (let pass = 0; pass < 3; pass++) {
    for (const [aId, bId] of edges) {
      const a = rooms[aId];
      const b = rooms[bId];
      const { rampHoriz } = computeRampFractions(a, b);
      const maxDy = rampHoriz * clampTan;
      const diff = b.floorY - a.floorY;
      if (Math.abs(diff) > maxDy && !b.isSpawn) {
        const clampedFloor = clamp(
          a.floorY + Math.sign(diff) * maxDy,
          -vertRange + b.ry * 0.4,
          vertRange - b.ry,
        );
        b.floorY = clampedFloor;
        b.center.y = roomCenterY(clampedFloor, b.ry);
        b.bounds = makeRoomBounds(b.center, b.rx, b.ry, b.rz);
      }
    }
  }

  // Add extra loop edges between nearby walkable rooms so most layouts have cycles
  const maxLoopDist = Math.max(68, profile.roomSpacingMaxM * 3.0);
  const candidates: Array<{ a: number; b: number; dist: number }> = [];
  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      const k = `${i}-${j}`;
      if (edgeKeys.has(k)) continue;
      if (edgeRampSlopeDeg(rooms[i], rooms[j]) > MAX_RAMP_SLOPE_DEG - 1.0) continue;
      if (!segmentClearsOtherRooms(rooms, i, j)) continue;
      const dist = Math.hypot(
        rooms[i].center.x - rooms[j].center.x,
        rooms[i].center.z - rooms[j].center.z,
      );
      if (dist <= maxLoopDist) candidates.push({ a: i, b: j, dist });
    }
  }
  candidates.sort((u, v) => u.dist - v.dist);

  let extraAdded = 0;
  for (let i = 0; i < candidates.length && extraAdded < INTERIOR_MAX_EXTRA_EDGES; i++) {
    const c = candidates[i];
    if (!edgeClearsExistingEdgesXZ(rooms, edges, c.a, c.b, 11.5)) continue;
    if (maxIncidentCosXZ(rooms, edges, c.a, c.b) > 0.743) continue;
    if (extraAdded === 0 || rng() < INTERIOR_EXTRA_EDGE_PROB) {
      addEdge(c.a, c.b, true);
      extraAdded++;
    }
  }

  // Build passages starting with the flat 15 m entrance corridor from spawn (0, 0, 0) to room 0
  const passages: InteriorPassage[] = [
    {
      id: 0,
      fromRoomId: -1,
      toRoomId: 0,
      radius: INTERIOR_ENTRANCE_CORRIDOR_RADIUS_M,
      points: [
        { x: 0, y: INTERIOR_ENTRANCE_CORRIDOR_RADIUS_M * 0.94, z: 2.4 },
        { x: 0, y: INTERIOR_ENTRANCE_CORRIDOR_RADIUS_M * 0.94, z: -INTERIOR_ENTRANCE_CORRIDOR_LEN_M * 0.5 },
        { x: 0, y: INTERIOR_ENTRANCE_CORRIDOR_RADIUS_M * 0.94, z: -INTERIOR_ENTRANCE_CORRIDOR_LEN_M },
        { x: r0Center.x, y: INTERIOR_ENTRANCE_CORRIDOR_RADIUS_M * 0.94, z: r0Center.z },
      ],
      isLoopEdge: false,
      isEntranceCorridor: true,
      maxSlopeDeg: 0,
    },
  ];

  for (let i = 0; i < edges.length; i++) {
    const [aId, bId, isLoop] = edges[i];
    const radius = rngRange(rng, profile.passageRadiusMin, profile.passageRadiusMax);
    const poly = computePassagePolyline(rooms[aId], rooms[bId], radius, profile.bendFactor, rng);
    passages.push({
      id: passages.length,
      fromRoomId: aId,
      toRoomId: bId,
      radius,
      points: poly.points,
      isLoopEdge: isLoop,
      isEntranceCorridor: false,
      maxSlopeDeg: poly.maxSlopeDeg,
    });
    rooms[aId].degree++;
    rooms[bId].degree++;
  }

  // Mark dead ends, biggest room, and wet shallow ankle-deep pools (~0.30 m above room floor)
  let biggestIdx = 0;
  let biggestArea = 0;
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i];
    r.isDeadEnd = !r.isSpawn && r.degree <= 1;
    const area = r.rx * r.rz;
    if (area > biggestArea) {
      biggestArea = area;
      biggestIdx = i;
    }
  }
  rooms[biggestIdx].isBiggest = true;

  if (style === 'wet') {
    let poolCount = 0;
    for (let i = 0; i < rooms.length; i++) {
      const r = rooms[i];
      if (r.isSpawn) continue;
      if (r.isBiggest || rng() < 0.65) {
        r.waterY = r.floorY + 0.30;
        poolCount++;
      }
    }
    if (poolCount === 0 && rooms.length > 1) {
      rooms[rooms.length - 1].waterY = rooms[rooms.length - 1].floorY + 0.30;
    }
  }

  // Exits: main exit at spawn + optional secondary exit in a dead-end or farthest room
  const exits: InteriorExit[] = [
    {
      id: 0,
      kind: 'main',
      roomId: 0,
      position: { x: 0, y: 0, z: 0 },
      dir: { x: 0, y: 0, z: -1 },
    },
  ];
  if (rooms.length >= 4 && rng() < INTERIOR_SECONDARY_EXIT_PROB) {
    let bestSec: InteriorRoom | null = null;
    let bestDist = -1;
    for (const r of rooms) {
      if (r.isSpawn) continue;
      const d = Math.hypot(r.center.x, r.center.z) + (r.isDeadEnd ? 25 : 0);
      if (d > bestDist) {
        bestDist = d;
        bestSec = r;
      }
    }
    if (bestSec) {
      const len = Math.hypot(-bestSec.center.x, -bestSec.center.z) || 1;
      exits.push({
        id: 1,
        kind: 'secondary',
        roomId: bestSec.id,
        position: { x: bestSec.center.x, y: bestSec.floorY, z: bestSec.center.z },
        dir: { x: -bestSec.center.x / len, y: 0, z: -bestSec.center.z / len },
      });
    }
  }

  // POIs in dead ends and big rooms
  const pois: InteriorPoi[] = [];
  for (const r of rooms) {
    if (r.isDeadEnd) {
      const kinds: InteriorPoi['kind'][] = ['crystal', 'ore', 'alcove'];
      pois.push({
        id: pois.length,
        kind: kinds[Math.floor(rng() * kinds.length)],
        roomId: r.id,
        position: { x: r.center.x, y: r.floorY, z: r.center.z },
      });
    } else if (r.isBiggest) {
      pois.push({
        id: pois.length,
        kind: rng() < 0.55 ? 'landmark' : 'ore',
        roomId: r.id,
        position: { x: r.center.x, y: r.floorY, z: r.center.z },
      });
    }
  }

  const bounds = computeLayoutBounds(rooms, passages);

  return {
    id: `${style}-${entranceId}-${normSeed.toString(16)}`,
    seed: normSeed,
    style,
    rooms,
    passages,
    exits,
    pois,
    bounds,
    spawn,
  };
}

function computeLayoutBounds(
  rooms: ReadonlyArray<InteriorRoom>,
  passages: ReadonlyArray<InteriorPassage>,
): InteriorAabb {
  const bounds: InteriorAabb = {
    minX: Infinity,
    maxX: -Infinity,
    minY: Infinity,
    maxY: -Infinity,
    minZ: Infinity,
    maxZ: -Infinity,
  };
  for (const r of rooms) mergeBounds(bounds, r.bounds);
  for (const p of passages) {
    for (const pt of p.points) {
      if (pt.x - p.radius < bounds.minX) bounds.minX = pt.x - p.radius;
      if (pt.x + p.radius > bounds.maxX) bounds.maxX = pt.x + p.radius;
      if (pt.y - p.radius < bounds.minY) bounds.minY = pt.y - p.radius;
      if (pt.y + p.radius > bounds.maxY) bounds.maxY = pt.y + p.radius;
      if (pt.z - p.radius < bounds.minZ) bounds.minZ = pt.z - p.radius;
      if (pt.z + p.radius > bounds.maxZ) bounds.maxZ = pt.z + p.radius;
    }
  }
  bounds.minX -= INTERIOR_BOUND_PAD_M;
  bounds.maxX += INTERIOR_BOUND_PAD_M;
  bounds.minY -= INTERIOR_BOUND_PAD_M;
  bounds.maxY += INTERIOR_BOUND_PAD_M;
  bounds.minZ -= INTERIOR_BOUND_PAD_M;
  bounds.maxZ += INTERIOR_BOUND_PAD_M;
  return bounds;
}

/**
 * Generates a complete, connected, walkable natural cave interior layout,
 * validated against the pure 3D SDF with automatic regeneration & widening fallback.
 */
export function generateInteriorLayout(
  seed: number,
  style: InteriorStyle = 'natural',
  entranceId = 0,
): InteriorLayout {
  const normSeed = seed >>> 0;
  let lastLayout: InteriorLayout | null = null;
  let lastIssues: ReturnType<typeof validateInteriorLayoutWalkability>['issues'] = [];

  for (let attempt = 0; attempt < MAX_REPAIR_ATTEMPTS; attempt++) {
    const candidate = generateCandidateLayout(normSeed, style, entranceId, attempt);
    const check = validateInteriorLayoutWalkability(candidate);
    if (check.ok) return candidate;
    lastLayout = candidate;
    lastIssues = check.issues;
  }

  // Final guaranteed fallback: widen any remaining failing passages & preserve deterministic id
  const repaired = lastLayout!;
  widenFailingPassages(repaired, lastIssues);
  repaired.bounds = computeLayoutBounds(repaired.rooms, repaired.passages);
  return repaired;
}
