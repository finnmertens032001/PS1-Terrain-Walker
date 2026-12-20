/**
 * Pure water geometry, hydrology, coastline-to-sea polygonization, imagery water
 * mask vectorization, world-space level registry, and terrain carving model.
 * ZERO Three.js or DOM imports so it stays fast and unit-testable.
 */

import { latLonToWorld, type LatLon, type TileCoord, type WorldOrigin } from '../core/geo';
import type { CoastlineFeature, WaterFeature, WaterKind } from '../data/types';

export interface XZPt {
  x: number;
  z: number;
}

export interface TileWorldBounds {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export function defaultWaterWidthM(kind: WaterKind, osmWidthM?: number): number {
  if (typeof osmWidthM === 'number' && Number.isFinite(osmWidthM) && osmWidthM > 0) {
    return Math.max(2, Math.min(240, osmWidthM));
  }
  switch (kind) {
    case 'river':
      return 18;
    case 'canal':
      return 12;
    case 'stream':
      return 5.5;
    case 'drain':
    case 'ditch':
      return 3.0;
    default:
      return 14;
  }
}

export function computeChannelDepthM(widthM: number): number {
  // ~1.3 m for tiny streams, ~3.4 m for 18 m rivers, capped at 6 m for huge rivers
  return Math.max(1.2, Math.min(6.0, 1.0 + Math.sqrt(Math.max(1, widthM)) * 0.52));
}

export function isAreaWaterKind(kind: WaterKind): boolean {
  return (
    kind === 'lake' ||
    kind === 'riverbank' ||
    kind === 'wetland' ||
    kind === 'reservoir' ||
    kind === 'basin' ||
    kind === 'sea' ||
    kind === 'imagery'
  );
}

/** Perpendicular distance squared from p to segment a->b. */
function distSqToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  let t = 0;
  if (lenSq > 1e-8) {
    t = ((px - ax) * abx + (pz - az) * abz) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const dx = px - (ax + abx * t);
  const dz = pz - (az + abz * t);
  return dx * dx + dz * dz;
}

/** Iterative Douglas-Peucker simplification with hard maximum point cap. */
export function simplifyPolyline(
  pts: ReadonlyArray<XZPt>,
  toleranceM: number,
  maxPts = 256,
): XZPt[] {
  const n = pts.length;
  if (n <= 2) return pts.slice();
  const isClosed =
    n >= 4 &&
    Math.hypot(pts[0].x - pts[n - 1].x, pts[0].z - pts[n - 1].z) < 0.25;

  const runDp = (tol: number): XZPt[] => {
    const tolSq = tol * tol;
    const keep = new Uint8Array(n);
    keep[0] = 1;
    keep[n - 1] = 1;
    const stack: Array<[number, number]> = [[0, n - 1]];
    while (stack.length > 0) {
      const [s, e] = stack.pop()!;
      if (e - s <= 1) continue;
      const a = pts[s];
      const b = pts[e];
      let maxD = -1;
      let maxIdx = -1;
      for (let i = s + 1; i < e; i++) {
        const d = distSqToSegment(pts[i].x, pts[i].z, a.x, a.z, b.x, b.z);
        if (d > maxD) {
          maxD = d;
          maxIdx = i;
        }
      }
      if (maxD > tolSq && maxIdx > s) {
        keep[maxIdx] = 1;
        stack.push([s, maxIdx], [maxIdx, e]);
      }
    }
    const out: XZPt[] = [];
    for (let i = 0; i < n; i++) {
      if (keep[i]) out.push(pts[i]);
    }
    return out;
  };

  let tol = Math.max(0.1, toleranceM);
  let out = runDp(tol);
  let iter = 0;
  while (out.length > maxPts && iter < 6) {
    tol *= 1.8;
    out = runDp(tol);
    iter++;
  }
  if (out.length > maxPts) {
    const sampled: XZPt[] = [];
    const stride = (out.length - 1) / (maxPts - 1);
    for (let i = 0; i < maxPts - 1; i++) {
      sampled.push(out[Math.floor(i * stride)]);
    }
    sampled.push(out[out.length - 1]);
    out = sampled;
  }
  if (isClosed && out.length >= 3) {
    const f = out[0];
    const l = out[out.length - 1];
    if (Math.hypot(f.x - l.x, f.z - l.z) > 0.25) out.push({ x: f.x, z: f.z });
  }
  return out;
}

/** Signed polygon area in map XZ space (+x east, +z south). Positive = clockwise (water inside for OSM). */
export function signedAreaXZ(ring: ReadonlyArray<XZPt>): number {
  let a = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % n];
    a += p.x * q.z - q.x * p.z;
  }
  return a * 0.5;
}

export function pointInRingXZ(px: number, pz: number, ring: ReadonlyArray<XZPt>): boolean {
  let inside = false;
  const n = ring.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i].x;
    const zi = ring[i].z;
    const xj = ring[j].x;
    const zj = ring[j].z;
    if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function pointOnBounds(p: XZPt, b: TileWorldBounds, eps = 1e-3): boolean {
  return (
    Math.abs(p.x - b.minX) <= eps ||
    Math.abs(p.x - b.maxX) <= eps ||
    Math.abs(p.z - b.minZ) <= eps ||
    Math.abs(p.z - b.maxZ) <= eps
  );
}

/** Clockwise perimeter parameter in [0, 2*(W+H)) matching right-hand interior in XZ map space. */
function perimeterParam(p: XZPt, b: TileWorldBounds): number {
  const w = b.maxX - b.minX;
  const h = b.maxZ - b.minZ;
  const dN = Math.abs(p.z - b.minZ);
  const dE = Math.abs(p.x - b.maxX);
  const dS = Math.abs(p.z - b.maxZ);
  const dW = Math.abs(p.x - b.minX);
  const m = Math.min(dN, dE, dS, dW);
  if (m === dN) return Math.max(0, Math.min(w, p.x - b.minX));
  if (m === dE) return w + Math.max(0, Math.min(h, p.z - b.minZ));
  if (m === dS) return w + h + Math.max(0, Math.min(w, b.maxX - p.x));
  return 2 * w + h + Math.max(0, Math.min(h, b.maxZ - p.z));
}

function cornerAtParam(param: number, b: TileWorldBounds): XZPt {
  const w = b.maxX - b.minX;
  const h = b.maxZ - b.minZ;
  const perim = 2 * (w + h);
  const p = ((param % perim) + perim) % perim;
  if (p < w) return { x: b.minX + p, z: b.minZ };
  if (p < w + h) return { x: b.maxX, z: b.minZ + (p - w) };
  if (p < 2 * w + h) return { x: b.maxX - (p - w - h), z: b.maxZ };
  return { x: b.minX, z: b.maxZ - (p - 2 * w - h) };
}

function clipSegmentToBounds(
  a: XZPt,
  b: XZPt,
  bounds: TileWorldBounds,
): [XZPt, XZPt] | null {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  if (
    !clip(-dx, a.x - bounds.minX) ||
    !clip(dx, bounds.maxX - a.x) ||
    !clip(-dz, a.z - bounds.minZ) ||
    !clip(dz, bounds.maxZ - a.z)
  ) {
    return null;
  }
  const snap = (x: number, z: number): XZPt => ({
    x: Math.abs(x - bounds.minX) < 1e-3 ? bounds.minX : Math.abs(x - bounds.maxX) < 1e-3 ? bounds.maxX : x,
    z: Math.abs(z - bounds.minZ) < 1e-3 ? bounds.minZ : Math.abs(z - bounds.maxZ) < 1e-3 ? bounds.maxZ : z,
  });
  return [snap(a.x + dx * t0, a.z + dz * t0), snap(a.x + dx * t1, a.z + dz * t1)];
}

/** Stitches directed coastline polylines (do NOT reverse, preserves land-left/water-right!). */
function stitchDirectedLines(lines: XZPt[][]): XZPt[][] {
  const pool = lines.filter((l) => l.length >= 2).map((l) => l.slice());
  const out: XZPt[][] = [];
  const near = (a: XZPt, b: XZPt) => Math.hypot(a.x - b.x, a.z - b.z) < 0.75;

  while (pool.length > 0) {
    const cur = pool.shift()!;
    let extended = true;
    while (extended) {
      extended = false;
      const tail = cur[cur.length - 1];
      const head = cur[0];
      if (cur.length >= 4 && near(head, tail)) break;
      for (let i = 0; i < pool.length; i++) {
        const seg = pool[i];
        if (near(tail, seg[0])) {
          cur.push(...seg.slice(1));
          pool.splice(i, 1);
          extended = true;
          break;
        }
        if (near(head, seg[seg.length - 1])) {
          cur.unshift(...seg.slice(0, -1));
          pool.splice(i, 1);
          extended = true;
          break;
        }
      }
    }
    out.push(cur);
  }
  return out;
}

export interface SeaPolygonXZ {
  outer: XZPt[];
  inners: XZPt[][];
}

/**
 * Builds closed sea polygons inside `bounds` from directed OSM coastlines.
 * OSM convention: LAND is on the LEFT of the directed way, WATER (sea) is on the RIGHT.
 */
export function buildSeaPolygonsFromCoastlinesXZ(
  coastlines: ReadonlyArray<ReadonlyArray<XZPt>>,
  bounds: TileWorldBounds,
): SeaPolygonXZ[] {
  if (coastlines.length === 0) return [];
  const w = bounds.maxX - bounds.minX;
  const h = bounds.maxZ - bounds.minZ;
  const perim = 2 * (w + h);
  if (perim <= 0) return [];

  const clippedChains: XZPt[][] = [];
  for (const line of coastlines) {
    let cur: XZPt[] = [];
    for (let i = 0; i < line.length - 1; i++) {
      const seg = clipSegmentToBounds(line[i], line[i + 1], bounds);
      if (!seg) {
        if (cur.length >= 2) clippedChains.push(cur);
        cur = [];
        continue;
      }
      const [s, e] = seg;
      if (cur.length === 0) {
        cur.push(s, e);
      } else {
        const last = cur[cur.length - 1];
        if (Math.hypot(last.x - s.x, last.z - s.z) < 0.75) {
          cur.push(e);
        } else {
          if (cur.length >= 2) clippedChains.push(cur);
          cur = [s, e];
        }
      }
    }
    if (cur.length >= 2) clippedChains.push(cur);
  }

  const stitched = stitchDirectedLines(clippedChains);
  const openChains: Array<{ pts: XZPt[]; pStart: number; pEnd: number }> = [];
  const closedWaterRings: XZPt[][] = [];
  const closedLandIslands: XZPt[][] = [];

  for (const c of stitched) {
    if (c.length < 2) continue;
    const isClosed =
      c.length >= 4 && Math.hypot(c[0].x - c[c.length - 1].x, c[0].z - c[c.length - 1].z) < 0.75;
    if (isClosed) {
      const area = signedAreaXZ(c);
      if (Math.abs(area) < 4) continue;
      if (area > 0) closedWaterRings.push(c); // clockwise => water inside
      else closedLandIslands.push(c); // counter-clockwise => island (land inside)
    } else if (pointOnBounds(c[0], bounds, 1.0) && pointOnBounds(c[c.length - 1], bounds, 1.0)) {
      openChains.push({
        pts: c,
        pStart: perimeterParam(c[0], bounds),
        pEnd: perimeterParam(c[c.length - 1], bounds),
      });
    }
  }

  const outers: XZPt[][] = [...closedWaterRings];

  if (openChains.length > 0) {
    const used = new Uint8Array(openChains.length);
    const cornerParams = [0, w, w + h, 2 * w + h];
    const appendBoundaryArc = (ring: XZPt[], fromP: number, toP: number) => {
      const dist = ((toP - fromP) % perim + perim) % perim;
      const steps: number[] = [];
      for (const cp of cornerParams) {
        const d = ((cp - fromP) % perim + perim) % perim;
        if (d > 1e-3 && d < dist - 1e-3) steps.push(d);
      }
      steps.sort((a, b) => a - b);
      for (const d of steps) ring.push(cornerAtParam(fromP + d, bounds));
    };

    for (let startIdx = 0; startIdx < openChains.length; startIdx++) {
      if (used[startIdx]) continue;
      const ring: XZPt[] = [];
      let curIdx = startIdx;
      for (let guard = 0; guard <= openChains.length; guard++) {
        used[curIdx] = 1;
        const ch = openChains[curIdx];
        if (ring.length === 0) ring.push(...ch.pts);
        else ring.push(...ch.pts);
        // Walk clockwise along tile boundary from pEnd to nearest next openChain's pStart
        let bestIdx = -1;
        let bestDist = Infinity;
        for (let j = 0; j < openChains.length; j++) {
          if (j !== startIdx && used[j]) continue;
          const d = ((openChains[j].pStart - ch.pEnd) % perim + perim) % perim;
          if (d < bestDist) {
            bestDist = d;
            bestIdx = j;
          }
        }
        if (bestIdx < 0) break;
        appendBoundaryArc(ring, ch.pEnd, openChains[bestIdx].pStart);
        if (bestIdx === startIdx) break;
        curIdx = bestIdx;
      }
      if (ring.length >= 3) {
        ring.push({ x: ring[0].x, z: ring[0].z });
        if (signedAreaXZ(ring) > 2) outers.push(ring);
      }
    }
  } else if (closedLandIslands.length > 0 && closedWaterRings.length === 0) {
    // Only islands inside tile => entire tile is sea surrounding the islands
    outers.push([
      { x: bounds.minX, z: bounds.minZ },
      { x: bounds.maxX, z: bounds.minZ },
      { x: bounds.maxX, z: bounds.maxZ },
      { x: bounds.minX, z: bounds.maxZ },
      { x: bounds.minX, z: bounds.minZ },
    ]);
  }

  return outers.map((outer) => {
    const inners = closedLandIslands.filter((isl) => pointInRingXZ(isl[0].x, isl[0].z, outer));
    return { outer, inners };
  });
}

export function buildSeaPolygonsFromOsmCoastlines(
  coastlines: ReadonlyArray<CoastlineFeature>,
  bounds: TileWorldBounds,
  origin: WorldOrigin,
  tileKeyHash: number,
): { features: WaterFeature[]; worldPolys: SeaPolygonXZ[] } {
  const xzLines = coastlines.map((c) => c.points.map((p) => latLonToWorld(p.lat, p.lon, origin)));
  const polys = buildSeaPolygonsFromCoastlinesXZ(xzLines, bounds);
  const features: WaterFeature[] = polys.map((poly, i) => ({
    id: -1_000_000 - tileKeyHash * 16 - i,
    kind: 'sea',
    isArea: true,
    source: 'coastline',
    points: [],
  }));
  return { features, worldPolys: polys };
}

/**
 * Marching-squares vectorization of a binary imagery water mask into simplified closed polygons.
 * Excludes cells already covered by `osmWaterMask`. Enforces `maxVertices` total cap per chunk.
 */
export function vectorizeWaterMaskXZ(
  waterMask: Uint8Array,
  maskW: number,
  maskH: number,
  bounds: TileWorldBounds,
  osmWaterMask?: Uint8Array | null,
  gridRes = 40,
  maxVertices = 900,
): XZPt[][] {
  if (maskW <= 0 || maskH <= 0 || waterMask.length < maskW * maskH) return [];
  const g = Math.max(12, Math.min(64, gridRes));
  const field = new Uint8Array((g + 1) * (g + 1));

  // Sample mask onto (g+1)x(g+1) grid; mark 1 if imagery water and NOT already OSM water
  let waterCount = 0;
  for (let gz = 0; gz <= g; gz++) {
    const v = Math.min(maskH - 1, Math.floor((gz / g) * (maskH - 1)));
    for (let gx = 0; gx <= g; gx++) {
      const u = Math.min(maskW - 1, Math.floor((gx / g) * (maskW - 1)));
      const idx = v * maskW + u;
      // Ignore border ring slightly to guarantee closed contours inside tile bounds
      if (gx === 0 || gx === g || gz === 0 || gz === g) {
        field[gz * (g + 1) + gx] = 0;
        continue;
      }
      const isWater = waterMask[idx] > 0;
      const isOsm = osmWaterMask ? osmWaterMask[idx] > 0 : false;
      if (isWater && !isOsm) {
        // Also require tiny 3x3 majority so single stray dark pixels never spawn water meshes
        let nb = 0;
        for (let dz = -1; dz <= 1; dz++) {
          const nv = Math.max(0, Math.min(maskH - 1, v + dz));
          for (let dx = -1; dx <= 1; dx++) {
            const nu = Math.max(0, Math.min(maskW - 1, u + dx));
            if (waterMask[nv * maskW + nu] > 0) nb++;
          }
        }
        if (nb >= 5) {
          field[gz * (g + 1) + gx] = 1;
          waterCount++;
        }
      }
    }
  }
  if (waterCount < 4) return [];

  const cellW = (bounds.maxX - bounds.minX) / g;
  const cellH = (bounds.maxZ - bounds.minZ) / g;

  // Build directed contour segments (water kept on the RIGHT)
  const segments: Array<[XZPt, XZPt]> = [];
  const edgePt = (cx: number, cz: number, edge: number): XZPt => {
    const x0 = bounds.minX + cx * cellW;
    const z0 = bounds.minZ + cz * cellH;
    // 0=top(N), 1=right(E), 2=bottom(S), 3=left(W)
    if (edge === 0) return { x: x0 + cellW * 0.5, z: z0 };
    if (edge === 1) return { x: x0 + cellW, z: z0 + cellH * 0.5 };
    if (edge === 2) return { x: x0 + cellW * 0.5, z: z0 + cellH };
    return { x: x0, z: z0 + cellH * 0.5 };
  };

  // Standard MS lookup: bit0=TL(NW), bit1=TR(NE), bit2=BR(SE), bit3=BL(SW)
  // Oriented so bit=1 (water) lies on the RIGHT side of segment a -> b in XZ map space (+X east, +Z south).
  const MS_TABLE: ReadonlyArray<ReadonlyArray<[number, number]>> = [
    [],               // 0
    [[0, 3]],         // 1: TL (N->W, NW is right)
    [[1, 0]],         // 2: TR (E->N, NE is right)
    [[1, 3]],         // 3: TL,TR (E->W, N is right)
    [[2, 1]],         // 4: BR (S->E, SE is right)
    [[0, 3], [2, 1]], // 5: TL,BR
    [[2, 0]],         // 6: TR,BR (S->N, E is right)
    [[2, 3]],         // 7: TL,TR,BR (S->W, NE/BR is right)
    [[3, 2]],         // 8: BL (W->S, SW is right)
    [[0, 2]],         // 9: TL,BL (N->S, W is right)
    [[1, 0], [3, 2]], // 10: TR,BL
    [[1, 2]],         // 11: TL,TR,BL (E->S, NW/BL is right)
    [[3, 1]],         // 12: BR,BL (W->E, S is right)
    [[0, 1]],         // 13: TL,BR,BL (N->E, SW/TL is right)
    [[3, 0]],         // 14: TR,BR,BL (W->N, SE/TR is right)
    [],               // 15
  ];

  const stride = g + 1;
  for (let cz = 0; cz < g; cz++) {
    for (let cx = 0; cx < g; cx++) {
      const tl = field[cz * stride + cx];
      const tr = field[cz * stride + cx + 1];
      const br = field[(cz + 1) * stride + cx + 1];
      const bl = field[(cz + 1) * stride + cx];
      const code = tl | (tr << 1) | (br << 2) | (bl << 3);
      const pairs = MS_TABLE[code];
      for (const [e0, e1] of pairs) {
        segments.push([edgePt(cx, cz, e0), edgePt(cx, cz, e1)]);
      }
    }
  }
  if (segments.length === 0) return [];

  // Chain segments using quantized vertex keys
  const keyOf = (p: XZPt) => `${Math.round(p.x * 10)},${Math.round(p.z * 10)}`;
  const byStart = new Map<string, number[]>();
  for (let i = 0; i < segments.length; i++) {
    const k = keyOf(segments[i][0]);
    const list = byStart.get(k);
    if (list) list.push(i);
    else byStart.set(k, [i]);
  }

  const used = new Uint8Array(segments.length);
  const rawPolys: Array<{ ring: XZPt[]; area: number }> = [];
  const minAreaM2 = cellW * cellH * 2.5;

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const ring: XZPt[] = [segments[i][0], segments[i][1]];
    const startKey = keyOf(segments[i][0]);
    let curKey = keyOf(segments[i][1]);
    let guard = 0;
    while (curKey !== startKey && guard++ < segments.length + 2) {
      const cands = byStart.get(curKey);
      if (!cands) break;
      let nextIdx = -1;
      for (const c of cands) {
        if (!used[c]) {
          nextIdx = c;
          break;
        }
      }
      if (nextIdx < 0) break;
      used[nextIdx] = 1;
      ring.push(segments[nextIdx][1]);
      curKey = keyOf(segments[nextIdx][1]);
    }
    if (ring.length >= 4 && curKey === startKey) {
      const area = signedAreaXZ(ring);
      if (area > minAreaM2) {
        rawPolys.push({ ring, area });
      }
    }
  }

  // Largest water bodies first, simplify & cap total vertices
  rawPolys.sort((a, b) => b.area - a.area);
  const out: XZPt[][] = [];
  let usedVerts = 0;
  const tolM = Math.max(8, cellW * 0.28);
  for (const p of rawPolys) {
    const remaining = maxVertices - usedVerts;
    if (remaining < 8) break;
    const simp = simplifyPolyline(p.ring, tolM, Math.min(180, remaining));
    if (simp.length >= 4) {
      out.push(simp);
      usedVerts += simp.length;
    }
  }
  return out;
}

/** Ensures a 1D river profile is monotonically non-increasing from index 0 to n-1. */
export function enforceMonotonicProfile(heights: ReadonlyArray<number>): number[] {
  const n = heights.length;
  if (n === 0) return [];
  const out = new Array<number>(n);
  let cur = heights[0];
  out[0] = cur;
  for (let i = 1; i < n; i++) {
    if (heights[i] < cur) cur = heights[i];
    out[i] = cur;
  }
  return out;
}

/**
 * Resolves and caches world-space water levels keyed by OSM feature ID so
 * rivers and lakes stay continuous across chunk borders.
 */
export class WorldWaterRegistry {
  private readonly lakeLevels = new Map<number, number>();
  private readonly riverProfiles = new Map<number, { pts: XZPt[]; ys: number[] }>();

  clear(): void {
    this.lakeLevels.clear();
    this.riverProfiles.clear();
  }

  resolveLakeLevel(id: number, kind: WaterKind, shoreHeights: ReadonlyArray<number>): number {
    if (kind === 'sea') {
      this.lakeLevels.set(id, 0.0);
      return 0.0;
    }
    const cached = this.lakeLevels.get(id);
    if (cached !== undefined) return cached;

    if (shoreHeights.length === 0) {
      this.lakeLevels.set(id, 0);
      return 0;
    }
    const sorted = shoreHeights.slice().sort((a, b) => a - b);
    // ~15th percentile minus 0.30 m keeps water safely inside banks on gentle slopes
    const idx = Math.floor((sorted.length - 1) * 0.15);
    const level = sorted[idx] - 0.3;
    this.lakeLevels.set(id, level);
    return level;
  }

  getLakeLevel(id: number): number | undefined {
    return this.lakeLevels.get(id);
  }

  resolveRiverProfile(
    id: number,
    worldPts: ReadonlyArray<XZPt>,
    sampleTerrain: (wx: number, wz: number) => number,
  ): { pts: XZPt[]; ys: number[] } {
    const cached = this.riverProfiles.get(id);
    if (cached && cached.pts.length === worldPts.length) return cached;

    const n = worldPts.length;
    if (n === 0) return { pts: [], ys: [] };

    const raw = worldPts.map((p) => sampleTerrain(p.x, p.z));
    let pts = worldPts.slice();
    let hs = raw;

    // Reverse only if the OSM way clearly runs uphill (end significantly higher than start)
    if (n >= 2 && hs[n - 1] - hs[0] > 1.5) {
      pts = pts.slice().reverse();
      hs = hs.slice().reverse();
    }

    // Light 3-tap smoothing before monotonic enforcement to reduce DEM pixel jitter
    const smoothed = hs.slice();
    for (let i = 1; i < n - 1; i++) {
      smoothed[i] = hs[i - 1] * 0.25 + hs[i] * 0.5 + hs[i + 1] * 0.25;
    }

    // Monotonic non-increasing downstream, slightly recessed below bank DEM
    const mono = enforceMonotonicProfile(smoothed);
    const ys = mono.map((h) => h - 0.35);
    const profile = { pts, ys };
    this.riverProfiles.set(id, profile);
    return profile;
  }
}

export interface RiverCarveBody {
  kind: 'river';
  id: number;
  ax: number;
  az: number;
  ay: number;
  bx: number;
  bz: number;
  by: number;
  halfWidthM: number;
  bankOuterM: number;
  depthM: number;
}

export interface AreaCarveBody {
  kind: 'area';
  id: number;
  waterKind: WaterKind;
  waterY: number;
  maxDepthM: number;
  bankFalloffM: number;
  outer: XZPt[];
  inners: XZPt[][];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export type WaterCarveBody = RiverCarveBody | AreaCarveBody;

export interface ResolvedWaterArea {
  id: number;
  kind: WaterKind;
  waterY: number;
  outer: XZPt[];
  inners: XZPt[][];
}

export interface ResolvedWaterRiver {
  id: number;
  kind: WaterKind;
  pts: XZPt[];
  ys: number[];
  halfWidthM: number;
  depthM: number;
}

function bboxOfRing(ring: ReadonlyArray<XZPt>): { minX: number; maxX: number; minZ: number; maxZ: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of ring) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  return { minX, maxX, minZ, maxZ };
}

function minEdgeDistXZ(px: number, pz: number, ring: ReadonlyArray<XZPt>, maxDist = Infinity): number {
  let best = maxDist === Infinity ? Infinity : maxDist * maxDist;
  const pad = maxDist;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    if (pad < Infinity) {
      const sMinX = a.x < b.x ? a.x : b.x;
      const sMaxX = a.x > b.x ? a.x : b.x;
      if (px < sMinX - pad || px > sMaxX + pad) continue;
      const sMinZ = a.z < b.z ? a.z : b.z;
      const sMaxZ = a.z > b.z ? a.z : b.z;
      if (pz < sMinZ - pad || pz > sMaxZ + pad) continue;
    }
    const dSq = distSqToSegment(px, pz, a.x, a.z, b.x, b.z);
    if (dSq < best) best = dSq;
  }
  return Math.sqrt(best);
}

/** Smoothstep [0,1] -> [0,1]. */
function smoothstep01(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

const CARVE_CELL_M = 64;

export interface WaterCarveIndex {
  readonly bodies: ReadonlyArray<WaterCarveBody>;
  readonly cellSizeM: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly grid: Map<number, WaterCarveBody[]>;
}

function packCellKey(gx: number, gz: number): number {
  return (gx + 32768) * 65536 + (gz + 32768);
}

/** Builds a lightweight spatial grid index over water carve bodies for O(1) per-vertex queries. */
export function createWaterCarveIndex(
  bodies: ReadonlyArray<WaterCarveBody>,
  extraPadM = 0,
  cellSizeM = CARVE_CELL_M,
): WaterCarveIndex {
  const grid = new Map<number, WaterCarveBody[]>();
  let gMinX = Infinity;
  let gMaxX = -Infinity;
  let gMinZ = Infinity;
  let gMaxZ = -Infinity;

  for (let i = 0; i < bodies.length; i++) {
    const body = bodies[i];
    let minX: number;
    let maxX: number;
    let minZ: number;
    let maxZ: number;
    if (body.kind === 'river') {
      const r = body.bankOuterM + extraPadM;
      minX = Math.min(body.ax, body.bx) - r;
      maxX = Math.max(body.ax, body.bx) + r;
      minZ = Math.min(body.az, body.bz) - r;
      maxZ = Math.max(body.az, body.bz) + r;
    } else {
      const r = body.bankFalloffM + extraPadM;
      minX = body.minX - r;
      maxX = body.maxX + r;
      minZ = body.minZ - r;
      maxZ = body.maxZ + r;
    }
    if (minX < gMinX) gMinX = minX;
    if (maxX > gMaxX) gMaxX = maxX;
    if (minZ < gMinZ) gMinZ = minZ;
    if (maxZ > gMaxZ) gMaxZ = maxZ;

    const x0 = Math.floor(minX / cellSizeM);
    const x1 = Math.floor(maxX / cellSizeM);
    const z0 = Math.floor(minZ / cellSizeM);
    const z1 = Math.floor(maxZ / cellSizeM);
    // Avoid exploding huge sea polygons into thousands of tiny cells by capping bucket spans
    if ((x1 - x0 + 1) * (z1 - z0 + 1) > 4096) {
      // Fallback: mark body into global search list via key -1
      let globalList = grid.get(-1);
      if (!globalList) {
        globalList = [];
        grid.set(-1, globalList);
      }
      globalList.push(body);
      continue;
    }
    for (let gz = z0; gz <= z1; gz++) {
      for (let gx = x0; gx <= x1; gx++) {
        const k = packCellKey(gx, gz);
        let list = grid.get(k);
        if (!list) {
          list = [];
          grid.set(k, list);
        }
        list.push(body);
      }
    }
  }

  return { bodies, cellSizeM, minX: gMinX, maxX: gMaxX, minZ: gMinZ, maxZ: gMaxZ, grid };
}

function evalCarveAgainstList(
  wx: number,
  wz: number,
  baseH: number,
  bodies: ReadonlyArray<WaterCarveBody>,
  initialTarget: number,
): number {
  let targetH = initialTarget;

  for (let i = 0; i < bodies.length; i++) {
    const body = bodies[i];
    if (body.kind === 'river') {
      const r = body.bankOuterM;
      const rMinX = (body.ax < body.bx ? body.ax : body.bx) - r;
      const rMaxX = (body.ax > body.bx ? body.ax : body.bx) + r;
      if (wx < rMinX || wx > rMaxX) continue;
      const rMinZ = (body.az < body.bz ? body.az : body.bz) - r;
      const rMaxZ = (body.az > body.bz ? body.az : body.bz) + r;
      if (wz < rMinZ || wz > rMaxZ) continue;

      const abx = body.bx - body.ax;
      const abz = body.bz - body.az;
      const lenSq = abx * abx + abz * abz;
      let t = 0;
      if (lenSq > 1e-6) {
        t = ((wx - body.ax) * abx + (wz - body.az) * abz) / lenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
      }
      const cx = body.ax + abx * t;
      const cz = body.az + abz * t;
      const d = Math.hypot(wx - cx, wz - cz);
      if (d >= body.bankOuterM) continue;

      const waterY = body.ay + (body.by - body.ay) * t;
      let riverTarget: number;
      if (d <= body.halfWidthM) {
        const rNorm = d / Math.max(0.5, body.halfWidthM);
        const depth = body.depthM * (0.45 + 0.55 * (1 - rNorm * rNorm));
        riverTarget = waterY - depth;
      } else {
        const u = (d - body.halfWidthM) / Math.max(0.5, body.bankOuterM - body.halfWidthM);
        const edgeBed = waterY - body.depthM * 0.45;
        riverTarget = edgeBed + (baseH - edgeBed) * smoothstep01(u);
      }
      if (riverTarget < targetH) targetH = riverTarget;
    } else {
      const pad = body.bankFalloffM;
      if (
        wx < body.minX - pad ||
        wx > body.maxX + pad ||
        wz < body.minZ - pad ||
        wz > body.maxZ + pad
      ) {
        continue;
      }
      // Skip if this body cannot lower targetH below current best
      if (body.waterY - body.maxDepthM >= targetH) continue;

      let inside = pointInRingXZ(wx, wz, body.outer);
      if (inside && body.inners.length > 0) {
        for (let h = 0; h < body.inners.length; h++) {
          if (pointInRingXZ(wx, wz, body.inners[h])) {
            inside = false;
            break;
          }
        }
      }
      // Only need edge distance up to bankFalloffM outside, or maxBowlDist inside
      const maxEdgeNeed = inside
        ? Math.max(1, (body.maxDepthM - 0.45) / 0.08 + 1)
        : body.bankFalloffM;
      let edgeD = minEdgeDistXZ(wx, wz, body.outer, maxEdgeNeed);
      if (body.inners.length > 0) {
        for (let h = 0; h < body.inners.length; h++) {
          const hd = minEdgeDistXZ(wx, wz, body.inners[h], Math.min(maxEdgeNeed, edgeD));
          if (hd < edgeD) edgeD = hd;
        }
      }
      let areaTarget: number;
      if (inside) {
        const bowlDepth = Math.min(body.maxDepthM, 0.45 + edgeD * 0.08);
        areaTarget = body.waterY - bowlDepth;
      } else if (edgeD < body.bankFalloffM) {
        const u = edgeD / Math.max(1, body.bankFalloffM);
        const shoreBed = body.waterY - 0.45;
        areaTarget = shoreBed + (baseH - shoreBed) * smoothstep01(u);
      } else {
        continue;
      }
      if (areaTarget < targetH) targetH = areaTarget;
    }
  }

  return targetH;
}

/** Fast O(1)-bucketed carve delta query using a prebuilt WaterCarveIndex. */
export function computeWaterCarveDeltaIndexed(
  wx: number,
  wz: number,
  baseH: number,
  index: WaterCarveIndex,
): number {
  if (
    index.bodies.length === 0 ||
    wx < index.minX ||
    wx > index.maxX ||
    wz < index.minZ ||
    wz > index.maxZ
  ) {
    return 0;
  }
  let targetH = baseH;
  const globalList = index.grid.get(-1);
  if (globalList) {
    targetH = evalCarveAgainstList(wx, wz, baseH, globalList, targetH);
  }
  const bucket = index.grid.get(
    packCellKey(Math.floor(wx / index.cellSizeM), Math.floor(wz / index.cellSizeM)),
  );
  if (bucket) {
    targetH = evalCarveAgainstList(wx, wz, baseH, bucket, targetH);
  }
  return baseH > targetH ? baseH - targetH : 0;
}

/**
 * Computes how many meters to LOWER terrain at (wx, wz) given pre-carve `baseH`
 * so rivers form smoothstepped channels and lakes/sea form recessed bowls.
 * Never returns a negative value (never raises terrain above original DEM).
 */
export function computeWaterCarveDelta(
  wx: number,
  wz: number,
  baseH: number,
  bodies: ReadonlyArray<WaterCarveBody>,
): number {
  if (bodies.length === 0) return 0;
  const targetH = evalCarveAgainstList(wx, wz, baseH, bodies, baseH);
  return baseH > targetH ? baseH - targetH : 0;
}

export function buildAreaCarveBody(area: ResolvedWaterArea): AreaCarveBody {
  const bb = bboxOfRing(area.outer);
  const span = Math.hypot(bb.maxX - bb.minX, bb.maxZ - bb.minZ);
  const maxDepthM =
    area.kind === 'sea'
      ? 6.0
      : area.kind === 'wetland'
        ? 1.4
        : Math.max(1.8, Math.min(5.5, 1.5 + span * 0.015));
  const bankFalloffM =
    area.kind === 'sea'
      ? 24
      : area.kind === 'wetland'
        ? 10
        : Math.max(12, Math.min(28, 10 + span * 0.04));
  return {
    kind: 'area',
    id: area.id,
    waterKind: area.kind,
    waterY: area.waterY,
    maxDepthM,
    bankFalloffM,
    outer: area.outer,
    inners: area.inners,
    ...bb,
  };
}

export function buildRiverCarveBodies(river: ResolvedWaterRiver): RiverCarveBody[] {
  const out: RiverCarveBody[] = [];
  const bankOuterM = river.halfWidthM * 1.8;
  for (let i = 0; i < river.pts.length - 1; i++) {
    out.push({
      kind: 'river',
      id: river.id,
      ax: river.pts[i].x,
      az: river.pts[i].z,
      ay: river.ys[i],
      bx: river.pts[i + 1].x,
      bz: river.pts[i + 1].z,
      by: river.ys[i + 1],
      halfWidthM: river.halfWidthM,
      bankOuterM,
      depthM: river.depthM,
    });
  }
  return out;
}

/**
 * Generates a compact R8 texture buffer (0 = dry, 1..255 = carved/submerged bed intensity)
 * for darkening underwater terrain beds & blending baked satellite water pixels.
 */
export function sampleWaterBedMask(
  bodies: ReadonlyArray<WaterCarveBody>,
  minX: number,
  minZ: number,
  sizeM: number,
  sampleBaseH: (wx: number, wz: number) => number,
  maskSize = 64,
  preIndex?: WaterCarveIndex,
): Uint8Array {
  const out = new Uint8Array(maskSize * maskSize);
  if (bodies.length === 0) return out;
  const idx = preIndex ?? createWaterCarveIndex(bodies);
  if (
    idx.maxX < minX ||
    idx.minX > minX + sizeM ||
    idx.maxZ < minZ ||
    idx.minZ > minZ + sizeM
  ) {
    return out;
  }
  for (let z = 0; z < maskSize; z++) {
    const wz = minZ + ((z + 0.5) / maskSize) * sizeM;
    for (let x = 0; x < maskSize; x++) {
      const wx = minX + ((x + 0.5) / maskSize) * sizeM;
      const baseH = sampleBaseH(wx, wz);
      const delta = computeWaterCarveDeltaIndexed(wx, wz, baseH, idx);
      if (delta > 0.08) {
        out[z * maskSize + x] = Math.min(255, Math.round((delta / 4.0) * 255));
      }
    }
  }
  return out;
}

/** Converts an OSM LatLon polygon ring into XZ points. */
export function ringLatLonToXZ(ring: ReadonlyArray<LatLon>, origin: WorldOrigin): XZPt[] {
  return ring.map((p) => latLonToWorld(p.lat, p.lon, origin));
}

export function tileWorldBounds(tile: TileCoord, origin: WorldOrigin, tileBoundsFn: (t: TileCoord) => { north: number; south: number; west: number; east: number }): TileWorldBounds {
  const b = tileBoundsFn(tile);
  const nw = latLonToWorld(b.north, b.west, origin);
  const se = latLonToWorld(b.south, b.east, origin);
  return { minX: nw.x, minZ: nw.z, maxX: se.x, maxZ: se.z };
}

export function hashTileKey(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 65536;
}
