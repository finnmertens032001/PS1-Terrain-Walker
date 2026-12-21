/**
 * Pure TypeScript Surface Nets smooth isosurface mesher for 3D cave chunks.
 * Produces indexed triangles oriented strictly outward from solid into air/void
 * using the negative density gradient. Zero Three.js dependencies.
 */

export interface SurfaceNetMeshData {
  /** World-space vertex positions (x, y, z triples). */
  positions: Float32Array;
  /** Smooth vertex normals pointing from solid into air/void. */
  normals: Float32Array;
  /** Optional depth below surface (meters) per vertex for rock/grass blending. */
  depths: Float32Array;
  /** Triangle index buffer (3 indices per triangle). */
  indices: Uint32Array;
  vertexCount: number;
  triangleCount: number;
}

export interface BuildSurfaceNetOptions {
  originX: number;
  originY: number;
  originZ: number;
  cells: number;
  voxelSizeM: number;
  /** Density field: > 0 solid, < 0 air/cave void. */
  sampleSolid: (x: number, y: number, z: number) => number;
  /** Unit normal pointing from solid into air/void. */
  sampleNormal: (x: number, y: number, z: number) => [number, number, number];
  /** Surface height query used to populate per-vertex depth below surface. */
  heightAt: (x: number, z: number) => number;
}

// Cube corner offsets (bit layout: x = bit 0, y = bit 1, z = bit 2)
const CORNER_OFFSETS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [1, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [0, 1, 1],
  [1, 1, 1],
];

// 12 edges of a unit cube as pairs of corner indices
const CUBE_EDGES: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [2, 3], [4, 5], [6, 7], // X edges
  [0, 2], [1, 3], [4, 6], [5, 7], // Y edges
  [0, 4], [1, 5], [2, 6], [3, 7], // Z edges
];

/**
 * Extracts a smooth Surface Nets mesh from a cubic chunk of `cells^3` voxels.
 * Returns null if the chunk does not cross the isosurface (all solid or all air).
 */
export function buildSurfaceNetChunk(opts: BuildSurfaceNetOptions): SurfaceNetMeshData | null {
  const { originX, originY, originZ, cells, voxelSizeM, sampleSolid, sampleNormal, heightAt } = opts;
  const n = cells;
  const nc = n + 1; // cells indexed 0..n (n is ghost ring shared with + neighbor)
  const np = n + 2; // samples indexed 0..n+1
  const slice = np * np;
  const field = new Float32Array(np * np * np);

  let anyPos = false;
  let anyNeg = false;

  // Sample (n+2)^3 corner densities once (1 ghost layer on +X/+Y/+Z for watertight seams)
  for (let iz = 0; iz <= nc; iz++) {
    const wz = originZ + iz * voxelSizeM;
    const zOff = iz * slice;
    for (let iy = 0; iy <= nc; iy++) {
      const wy = originY + iy * voxelSizeM;
      const yOff = zOff + iy * np;
      for (let ix = 0; ix <= nc; ix++) {
        const wx = originX + ix * voxelSizeM;
        const v = sampleSolid(wx, wy, wz);
        field[yOff + ix] = v;
        if (v > 0) anyPos = true;
        else if (v <= 0) anyNeg = true;
      }
    }
  }

  if (!anyPos || !anyNeg) return null;

  // Map active voxel (ix, iy, iz) in 0..n -> emitted vertex index (-1 if inactive)
  const cellVert = new Int32Array(nc * nc * nc).fill(-1);
  const positions: number[] = [];
  const normals: number[] = [];
  const depths: number[] = [];
  const cornerVals = new Float32Array(8);

  const cellIdx = (x: number, y: number, z: number) => (z * nc + y) * nc + x;
  const fieldIdx = (x: number, y: number, z: number) => z * slice + y * np + x;

  // Step 1: place one smooth vertex per sign-changing voxel in 0..n
  for (let iz = 0; iz < nc; iz++) {
    for (let iy = 0; iy < nc; iy++) {
      for (let ix = 0; ix < nc; ix++) {
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const co = CORNER_OFFSETS[c];
          const val = field[fieldIdx(ix + co[0], iy + co[1], iz + co[2])];
          cornerVals[c] = val;
          if (val > 0) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;

        let sx = 0;
        let sy = 0;
        let sz = 0;
        let crossings = 0;

        for (let e = 0; e < 12; e++) {
          const [c0, c1] = CUBE_EDGES[e];
          const v0 = cornerVals[c0];
          const v1 = cornerVals[c1];
          if ((v0 > 0) === (v1 > 0)) continue;
          const denom = v0 - v1;
          const t = Math.abs(denom) > 1e-6 ? v0 / denom : 0.5;
          const a = CORNER_OFFSETS[c0];
          const b = CORNER_OFFSETS[c1];
          sx += a[0] + (b[0] - a[0]) * t;
          sy += a[1] + (b[1] - a[1]) * t;
          sz += a[2] + (b[2] - a[2]) * t;
          crossings++;
        }

        if (crossings === 0) continue;
        const inv = 1 / crossings;
        const wx = originX + (ix + sx * inv) * voxelSizeM;
        const wy = originY + (iy + sy * inv) * voxelSizeM;
        const wz = originZ + (iz + sz * inv) * voxelSizeM;
        const [nx, ny, nz] = sampleNormal(wx, wy, wz);
        const surfY = heightAt(wx, wz);
        const depth = Math.max(0, surfY - wy);

        const vi = positions.length / 3;
        cellVert[cellIdx(ix, iy, iz)] = vi;
        positions.push(wx, wy, wz);
        normals.push(nx, ny, nz);
        depths.push(depth);
      }
    }
  }

  if (positions.length === 0) return null;

  const indices: number[] = [];
  const emitOrientedQuad = (i0: number, i1: number, i2: number, i3: number) => {
    if (i0 < 0 || i1 < 0 || i2 < 0 || i3 < 0) return;

    const p0x = positions[i0 * 3];
    const p0y = positions[i0 * 3 + 1];
    const p0z = positions[i0 * 3 + 2];
    const e1x = positions[i1 * 3] - p0x;
    const e1y = positions[i1 * 3 + 1] - p0y;
    const e1z = positions[i1 * 3 + 2] - p0z;
    const e2x = positions[i2 * 3] - p0x;
    const e2y = positions[i2 * 3 + 1] - p0y;
    const e2z = positions[i2 * 3 + 2] - p0z;

    // Cross product of first triangle
    const fx = e1y * e2z - e1z * e2y;
    const fy = e1z * e2x - e1x * e2z;
    const fz = e1x * e2y - e1y * e2x;

    // Average outward density-gradient normal across the 4 vertices
    const anx = normals[i0 * 3] + normals[i1 * 3] + normals[i2 * 3] + normals[i3 * 3];
    const any = normals[i0 * 3 + 1] + normals[i1 * 3 + 1] + normals[i2 * 3 + 1] + normals[i3 * 3 + 1];
    const anz = normals[i0 * 3 + 2] + normals[i1 * 3 + 2] + normals[i2 * 3 + 2] + normals[i3 * 3 + 2];

    if (fx * anx + fy * any + fz * anz >= 0) {
      indices.push(i0, i1, i2, i0, i2, i3);
    } else {
      indices.push(i0, i2, i1, i0, i3, i2);
    }
  };

  // Step 2: each chunk uniquely owns its interior edges AND its +X/+Y/+Z boundary edges
  // X-axis edges: ix in [0..n-1], iy in [1..n], iz in [1..n]
  for (let iz = 1; iz <= n; iz++) {
    for (let iy = 1; iy <= n; iy++) {
      for (let ix = 0; ix < n; ix++) {
        const a = field[fieldIdx(ix, iy, iz)] > 0;
        const b = field[fieldIdx(ix + 1, iy, iz)] > 0;
        if (a === b) continue;
        emitOrientedQuad(
          cellVert[cellIdx(ix, iy - 1, iz - 1)],
          cellVert[cellIdx(ix, iy, iz - 1)],
          cellVert[cellIdx(ix, iy, iz)],
          cellVert[cellIdx(ix, iy - 1, iz)],
        );
      }
    }
  }

  // Y-axis edges: iy in [0..n-1], ix in [1..n], iz in [1..n]
  for (let iz = 1; iz <= n; iz++) {
    for (let iy = 0; iy < n; iy++) {
      for (let ix = 1; ix <= n; ix++) {
        const a = field[fieldIdx(ix, iy, iz)] > 0;
        const b = field[fieldIdx(ix, iy + 1, iz)] > 0;
        if (a === b) continue;
        emitOrientedQuad(
          cellVert[cellIdx(ix - 1, iy, iz - 1)],
          cellVert[cellIdx(ix - 1, iy, iz)],
          cellVert[cellIdx(ix, iy, iz)],
          cellVert[cellIdx(ix, iy, iz - 1)],
        );
      }
    }
  }

  // Z-axis edges: iz in [0..n-1], ix in [1..n], iy in [1..n]
  for (let iz = 0; iz < n; iz++) {
    for (let iy = 1; iy <= n; iy++) {
      for (let ix = 1; ix <= n; ix++) {
        const a = field[fieldIdx(ix, iy, iz)] > 0;
        const b = field[fieldIdx(ix, iy, iz + 1)] > 0;
        if (a === b) continue;
        emitOrientedQuad(
          cellVert[cellIdx(ix - 1, iy - 1, iz)],
          cellVert[cellIdx(ix, iy - 1, iz)],
          cellVert[cellIdx(ix, iy, iz)],
          cellVert[cellIdx(ix - 1, iy, iz)],
        );
      }
    }
  }

  if (indices.length === 0) return null;

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    depths: new Float32Array(depths),
    indices: new Uint32Array(indices),
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
  };
}
