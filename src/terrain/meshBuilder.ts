/**
 * Builds crack-free chunk BufferGeometry with exact diagonal split matching HeightSampler,
 * downward edge skirts for LOD seams, and baked-AO vertex colors.
 */

import * as THREE from 'three';
import type { DemTile } from '../data/types';
import { sampleDemBilinear } from '../data/elevation';
import type { TerrainGridSource } from './heightSampler';

export interface ChunkMeshResult {
  geometry: THREE.BufferGeometry;
  grid: TerrainGridSource;
  minY: number;
  maxY: number;
}

export function buildChunkGeometry(
  key: string,
  minX: number,
  minZ: number,
  sizeM: number,
  segments: number,
  dem: DemTile,
  skirtDepthM: number,
  reliefScale: number,
  baseElevation: number,
  riverCarveFn?: (wx: number, wz: number) => number,
): ChunkMeshResult {
  const stride = segments + 1;
  const gridCount = stride * stride;
  const heights = new Float32Array(gridCount);

  let minY = Infinity;
  let maxY = -Infinity;

  const cellSize = sizeM / segments;

  for (let iz = 0; iz <= segments; iz++) {
    const v = iz / segments;
    const wz = minZ + iz * cellSize;
    for (let ix = 0; ix <= segments; ix++) {
      const u = ix / segments;
      const wx = minX + ix * cellSize;
      const rawH = sampleDemBilinear(dem, u, v);
      let h = baseElevation + (rawH - baseElevation) * reliefScale;
      if (riverCarveFn) h -= riverCarveFn(wx, wz);
      heights[iz * stride + ix] = h;
      if (h < minY) minY = h;
      if (h > maxY) maxY = h;
    }
  }

  // Skirt vertices around all 4 edges (4 * stride extra vertices)
  const skirtCount = stride * 4;
  const totalVerts = gridCount + skirtCount;
  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const colors = new Float32Array(totalVerts * 3);

  // Main surface grid
  for (let iz = 0; iz <= segments; iz++) {
    const v = iz / segments;
    const wz = minZ + iz * cellSize;
    for (let ix = 0; ix <= segments; ix++) {
      const u = ix / segments;
      const wx = minX + ix * cellSize;
      const idx = iz * stride + ix;
      const h = heights[idx];

      positions[idx * 3] = wx;
      positions[idx * 3 + 1] = h;
      positions[idx * 3 + 2] = wz;

      // Esri row 0 = north (minZ); flipY=true maps uv.y=1 to row 0
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = 1 - v;

      // Baked-looking vertex AO from local concavity & gentle slope shading
      const hL = heights[iz * stride + Math.max(0, ix - 1)];
      const hR = heights[iz * stride + Math.min(segments, ix + 1)];
      const hU = heights[Math.max(0, iz - 1) * stride + ix];
      const hD = heights[Math.min(segments, iz + 1) * stride + ix];
      const avg = (hL + hR + hU + hD) * 0.25;
      const concavity = Math.max(-1, Math.min(1, (h - avg) / Math.max(4, cellSize * 0.35)));
      const ao = Math.max(0.68, Math.min(1.04, 0.94 + concavity * 0.24));
      colors[idx * 3] = ao;
      colors[idx * 3 + 1] = ao * 0.99;
      colors[idx * 3 + 2] = ao * 0.96;
    }
  }

  // Main surface indices — exact diagonal split (i00, i01, i10) & (i10, i01, i11)
  const mainTriIndices = segments * segments * 6;
  const skirtTriIndices = segments * 4 * 6;
  const indices = new Uint32Array(mainTriIndices + skirtTriIndices);
  let ptr = 0;

  for (let iz = 0; iz < segments; iz++) {
    for (let ix = 0; ix < segments; ix++) {
      const i00 = iz * stride + ix;
      const i10 = i00 + 1;
      const i01 = i00 + stride;
      const i11 = i01 + 1;

      indices[ptr++] = i00;
      indices[ptr++] = i01;
      indices[ptr++] = i10;

      indices[ptr++] = i10;
      indices[ptr++] = i01;
      indices[ptr++] = i11;
    }
  }

  // Build 4 downward edge skirts to hide cracks between adjacent chunks or LOD levels
  let skirtCursor = gridCount;
  const addSkirtEdge = (
    topIndexFn: (i: number) => number,
    flipWinding: boolean,
  ) => {
    const startVert = skirtCursor;
    for (let i = 0; i < stride; i++) {
      const top = topIndexFn(i);
      const sv = skirtCursor++;
      positions[sv * 3] = positions[top * 3];
      positions[sv * 3 + 1] = positions[top * 3 + 1] - skirtDepthM;
      positions[sv * 3 + 2] = positions[top * 3 + 2];
      uvs[sv * 2] = uvs[top * 2];
      uvs[sv * 2 + 1] = uvs[top * 2 + 1];
      // Darken bottom of skirt slightly for natural seam shading
      colors[sv * 3] = colors[top * 3] * 0.65;
      colors[sv * 3 + 1] = colors[top * 3 + 1] * 0.65;
      colors[sv * 3 + 2] = colors[top * 3 + 2] * 0.65;
    }
    for (let i = 0; i < segments; i++) {
      const t0 = topIndexFn(i);
      const t1 = topIndexFn(i + 1);
      const b0 = startVert + i;
      const b1 = startVert + i + 1;
      if (flipWinding) {
        indices[ptr++] = t0;
        indices[ptr++] = t1;
        indices[ptr++] = b0;
        indices[ptr++] = t1;
        indices[ptr++] = b1;
        indices[ptr++] = b0;
      } else {
        indices[ptr++] = t0;
        indices[ptr++] = b0;
        indices[ptr++] = t1;
        indices[ptr++] = t1;
        indices[ptr++] = b0;
        indices[ptr++] = b1;
      }
    }
  };

  addSkirtEdge((i) => i, true); // North edge (z = minZ)
  addSkirtEdge((i) => segments * stride + i, false); // South edge (z = maxZ)
  addSkirtEdge((i) => i * stride, false); // West edge (x = minX)
  addSkirtEdge((i) => i * stride + segments, true); // East edge (x = maxX)

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();

  return {
    geometry,
    grid: { key, minX, minZ, sizeM, segments, heights },
    minY,
    maxY,
  };
}
