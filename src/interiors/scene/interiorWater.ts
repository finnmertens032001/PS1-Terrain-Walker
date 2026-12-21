/**
 * Flat PS1-style translucent dithered ankle-deep water planes for flooded ('wet') cave rooms.
 * Builds a single merged BufferGeometry across all rooms with room.waterY != null
 * (zero draw calls when inactive, max 1 draw call when active) with slow UV scrolling.
 */

import * as THREE from 'three';
import type { InteriorLayout } from '../layout/types';

const WATER_SEGMENTS = 12;

export class InteriorWaterManager {
  private readonly mat: THREE.MeshLambertMaterial;
  private readonly tex: THREE.CanvasTexture;
  private mesh: THREE.Mesh | null = null;
  private triangles = 0;

  constructor(waterTexture: THREE.CanvasTexture) {
    this.tex = waterTexture;
    this.mat = new THREE.MeshLambertMaterial({
      map: this.tex,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      side: THREE.DoubleSide,
      color: 0xaad8c8,
      emissive: 0x091a16,
    });
  }

  build(scene: THREE.Scene, layout: InteriorLayout): void {
    this.clear(scene);
    if (layout.style !== 'wet') return;

    const flooded = layout.rooms.filter((r) => r.waterY != null);
    if (flooded.length === 0) return;

    const vertsPerRoom = WATER_SEGMENTS + 1;
    const trisPerRoom = WATER_SEGMENTS;
    const positions = new Float32Array(flooded.length * vertsPerRoom * 3);
    const normals = new Float32Array(flooded.length * vertsPerRoom * 3);
    const uvs = new Float32Array(flooded.length * vertsPerRoom * 2);
    const indices = new Uint16Array(flooded.length * trisPerRoom * 3);

    for (let ri = 0; ri < flooded.length; ri++) {
      const r = flooded[ri];
      const wy = r.waterY!;
      const cosY = Math.cos(r.yaw);
      const sinY = Math.sin(r.yaw);
      const radX = r.rx * 0.78;
      const radZ = r.rz * 0.78;
      const vBase = ri * vertsPerRoom;
      const iBase = ri * trisPerRoom * 3;

      positions[vBase * 3] = r.center.x;
      positions[vBase * 3 + 1] = wy;
      positions[vBase * 3 + 2] = r.center.z;
      normals[vBase * 3] = 0;
      normals[vBase * 3 + 1] = 1;
      normals[vBase * 3 + 2] = 0;
      uvs[vBase * 2] = r.center.x * 0.25;
      uvs[vBase * 2 + 1] = r.center.z * 0.25;

      for (let s = 0; s < WATER_SEGMENTS; s++) {
        const a = (s / WATER_SEGMENTS) * Math.PI * 2;
        const lx = Math.cos(a) * radX;
        const lz = Math.sin(a) * radZ;
        const wx = r.center.x + lx * cosY - lz * sinY;
        const wz = r.center.z + lx * sinY + lz * cosY;
        const vi = vBase + 1 + s;
        positions[vi * 3] = wx;
        positions[vi * 3 + 1] = wy;
        positions[vi * 3 + 2] = wz;
        normals[vi * 3] = 0;
        normals[vi * 3 + 1] = 1;
        normals[vi * 3 + 2] = 0;
        uvs[vi * 2] = wx * 0.25;
        uvs[vi * 2 + 1] = wz * 0.25;

        const next = ((s + 1) % WATER_SEGMENTS) + 1;
        indices[iBase + s * 3] = vBase;
        indices[iBase + s * 3 + 1] = vBase + 1 + s;
        indices[iBase + s * 3 + 2] = vBase + next;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.computeBoundingSphere();

    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.name = 'interior-wet-pools';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);
    this.triangles = flooded.length * trisPerRoom;
  }

  update(dt: number): void {
    if (!this.mesh) return;
    this.tex.offset.x = (this.tex.offset.x + dt * 0.035) % 1;
    this.tex.offset.y = (this.tex.offset.y + dt * 0.022) % 1;
  }

  getStats(): { triangles: number; drawCalls: number } {
    return {
      triangles: this.mesh ? this.triangles : 0,
      drawCalls: this.mesh ? 1 : 0,
    };
  }

  clear(scene: THREE.Scene): void {
    if (this.mesh) {
      scene.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh = null;
    }
    this.triangles = 0;
  }

  dispose(scene: THREE.Scene): void {
    this.clear(scene);
    this.mat.dispose();
  }
}
