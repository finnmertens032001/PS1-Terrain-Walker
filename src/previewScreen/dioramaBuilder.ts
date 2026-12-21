/**
 * Low-res tabletop diorama mesh of an entire baked 5x5 z13 world for orbit preview
 * and click-to-pick spawn selection.
 * Keeps geometry compact (~18.4k terrain tris, ~3 draw calls total).
 */

import * as THREE from 'three';
import { worldToLatLon } from '../core/geo';
import { clamp } from '../core/math';
import { getAllCaveEntrances } from '../caves/carveField';
import type { WorldData } from '../worldBake/types';
import { sampleWorldHeight } from '../worldCells/cellSlicer';

export interface PickedSpawn {
  wx: number;
  wy: number;
  wz: number;
  lat: number;
  lon: number;
}

const DIORAMA_SIZE = 100; // normalized tabletop units wide (~17 km -> 100 units)
const DIORAMA_SEGMENTS = 96; // 96x96*2 = 18,432 tris (single draw call)

function buildStitchedDioramaTexture(world: WorldData): THREE.DataTexture {
  const gs = world.gridSize;
  const tilePx = 64; // 5 * 64 = 320x320 crisp PSX overview texture
  const outW = gs * tilePx;
  const outH = gs * tilePx;
  const data = new Uint8Array(outW * outH * 4);

  for (let gy = 0; gy < gs; gy++) {
    for (let gx = 0; gx < gs; gx++) {
      const tile = world.tiles[gy * gs + gx];
      if (!tile) continue;
      const src = tile.imagery.stylized ?? tile.imagery.naturalized;
      const wm = tile.waterMask;
      for (let py = 0; py < tilePx; py++) {
        const sy = Math.min(src.height - 1, Math.floor((py * src.height) / tilePx));
        const wy = Math.min(wm.height - 1, Math.floor((py * wm.height) / tilePx));
        const dstRow = ((gy * tilePx + py) * outW + gx * tilePx) * 4;
        for (let px = 0; px < tilePx; px++) {
          const sx = Math.min(src.width - 1, Math.floor((px * src.width) / tilePx));
          const wx = Math.min(wm.width - 1, Math.floor((px * wm.width) / tilePx));
          const si = (sy * src.width + sx) * 4;
          const di = dstRow + px * 4;
          const isWater = wm.data[wy * wm.width + wx] > 0;
          if (isWater) {
            data[di] = Math.round(src.data[si] * 0.45 + 32 * 0.55);
            data[di + 1] = Math.round(src.data[si + 1] * 0.45 + 78 * 0.55);
            data[di + 2] = Math.round(src.data[si + 2] * 0.45 + 122 * 0.55);
          } else {
            data[di] = src.data[si];
            data[di + 1] = src.data[si + 1];
            data[di + 2] = src.data[si + 2];
          }
          data[di + 3] = 255;
        }
      }
    }
  }

  const tex = new THREE.DataTexture(data, outW, outH, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.flipY = true;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

export class WorldDiorama {
  readonly scene = new THREE.Scene();
  private readonly world: WorldData;
  private readonly terrainMesh: THREE.Mesh;
  private readonly plinthMesh: THREE.Mesh;
  private readonly pinGroup = new THREE.Group();
  private readonly caveMarkers: THREE.InstancedMesh | null = null;
  private readonly texture: THREE.DataTexture;
  private readonly scaleXZ: number;
  private readonly scaleY: number;
  private readonly baseY: number;
  private readonly cx: number;
  private readonly cz: number;
  private readonly raycaster = new THREE.Raycaster();
  private readonly _ndc = new THREE.Vector2();

  constructor(world: WorldData) {
    this.world = world;
    this.scene.background = new THREE.Color(0x0d0c0a);
    this.scene.fog = new THREE.Fog(0x0d0c0a, 145, 290);

    const hemi = new THREE.HemisphereLight(0xb8d4f4, 0x4c4638, 1.05);
    const sun = new THREE.DirectionalLight(0xffe9c4, 1.75);
    sun.position.set(60, 85, 45);
    this.scene.add(hemi, sun);

    const wb = world.worldBounds;
    this.cx = (wb.minX + wb.maxX) * 0.5;
    this.cz = (wb.minZ + wb.maxZ) * 0.5;
    const span = Math.max(100, Math.max(wb.widthM, wb.depthM));
    this.scaleXZ = DIORAMA_SIZE / span;

    const minE = world.stats.minElevationM;
    const maxE = world.stats.maxElevationM;
    const relief = Math.max(25, maxE - minE);
    // Gentle readable vertical exaggeration clamped so flat plains & Alps both look great
    this.scaleY = clamp(16 / relief, this.scaleXZ * 1.4, this.scaleXZ * 5.0);
    this.baseY = minE;

    this.texture = buildStitchedDioramaTexture(world);
    const seg = DIORAMA_SEGMENTS;
    const row = seg + 1;
    const pos = new Float32Array(row * row * 3);
    const uvs = new Float32Array(row * row * 2);
    const idx = new Uint32Array(seg * seg * 6);

    for (let iz = 0; iz <= seg; iz++) {
      const tz = iz / seg;
      const wz = wb.minZ + tz * wb.depthM;
      const dz = (wz - this.cz) * this.scaleXZ;
      for (let ix = 0; ix <= seg; ix++) {
        const tx = ix / seg;
        const wx = wb.minX + tx * wb.widthM;
        const dx = (wx - this.cx) * this.scaleXZ;
        const h = sampleWorldHeight(world, wx, wz, 1) ?? minE;
        const dy = (h - this.baseY) * this.scaleY;
        const vi = iz * row + ix;
        pos[vi * 3] = dx;
        pos[vi * 3 + 1] = dy;
        pos[vi * 3 + 2] = dz;
        uvs[vi * 2] = tx;
        uvs[vi * 2 + 1] = 1 - tz;
      }
    }

    let p = 0;
    for (let iz = 0; iz < seg; iz++) {
      for (let ix = 0; ix < seg; ix++) {
        const a = iz * row + ix;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        idx[p++] = a; idx[p++] = c; idx[p++] = b;
        idx[p++] = b; idx[p++] = c; idx[p++] = d;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();

    const mat = new THREE.MeshLambertMaterial({ map: this.texture, color: 0xffffff });
    this.terrainMesh = new THREE.Mesh(geo, mat);
    this.scene.add(this.terrainMesh);

    // Dark tabletop plinth skirt framing the bounded world edges
    const wScaled = wb.widthM * this.scaleXZ;
    const dScaled = wb.depthM * this.scaleXZ;
    const plinthGeo = new THREE.BoxGeometry(wScaled + 0.4, 5, dScaled + 0.4);
    const plinthMat = new THREE.MeshLambertMaterial({ color: 0x262119 });
    this.plinthMesh = new THREE.Mesh(plinthGeo, plinthMat);
    this.plinthMesh.position.y = -2.6;
    this.scene.add(this.plinthMesh);

    // Spawn marker pin + ring
    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.32, 0.32, 7, 6),
      new THREE.MeshBasicMaterial({ color: 0xe8be78 }),
    );
    pole.position.y = 3.5;
    const head = new THREE.Mesh(
      new THREE.OctahedronGeometry(1.15, 0),
      new THREE.MeshBasicMaterial({ color: 0xffd98a }),
    );
    head.position.y = 7.6;
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(1.6, 2.35, 16),
      new THREE.MeshBasicMaterial({ color: 0xe8be78, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.25;
    this.pinGroup.add(pole, head, ring);
    this.scene.add(this.pinGroup);

    // Cave entrance markers (single instanced draw call)
    if (world.caves && world.caves.totalEntrances > 0) {
      const entrances = getAllCaveEntrances(world.caves);
      const mGeo = new THREE.OctahedronGeometry(0.65, 0);
      const mMat = new THREE.MeshBasicMaterial({ color: 0xc86d42 });
      const inst = new THREE.InstancedMesh(mGeo, mMat, entrances.length);
      const dummy = new THREE.Object3D();
      for (let i = 0; i < entrances.length; i++) {
        const e = entrances[i];
        const h = sampleWorldHeight(world, e.position.x, e.position.z, 1) ?? e.position.y;
        dummy.position.set(
          (e.position.x - this.cx) * this.scaleXZ,
          (h - this.baseY) * this.scaleY + 1.15,
          (e.position.z - this.cz) * this.scaleXZ,
        );
        dummy.scale.setScalar(e.kind === 'shaft' ? 1.15 : 0.9);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
      this.caveMarkers = inst;
      this.scene.add(inst);
    }

    this.setSpawnWorld(this.cx, this.cz);
  }

  setSpawnWorld(wx: number, wz: number): PickedSpawn {
    const wb = this.world.worldBounds;
    const cx = clamp(wx, wb.minX + 12, wb.maxX - 12);
    const cz = clamp(wz, wb.minZ + 12, wb.maxZ - 12);
    const h = sampleWorldHeight(this.world, cx, cz, 1) ?? this.baseY;
    this.pinGroup.position.set(
      (cx - this.cx) * this.scaleXZ,
      (h - this.baseY) * this.scaleY,
      (cz - this.cz) * this.scaleXZ,
    );
    const ll = worldToLatLon(cx, cz, this.world.origin);
    return { wx: cx, wy: h, wz: cz, lat: ll.lat, lon: ll.lon };
  }

  pickSpawn(ndcX: number, ndcY: number, camera: THREE.PerspectiveCamera): PickedSpawn | null {
    this._ndc.set(ndcX, ndcY);
    this.raycaster.setFromCamera(this._ndc, camera);
    const hits = this.raycaster.intersectObject(this.terrainMesh, false);
    if (hits.length === 0) return null;
    const pt = hits[0].point;
    const wx = pt.x / this.scaleXZ + this.cx;
    const wz = pt.z / this.scaleXZ + this.cz;
    return this.setSpawnWorld(wx, wz);
  }

  update(elapsed: number): void {
    const head = this.pinGroup.children[1];
    if (head) {
      head.rotation.y = elapsed * 2.2;
      head.position.y = 7.6 + Math.sin(elapsed * 3.5) * 0.4;
    }
  }

  dispose(): void {
    this.texture.dispose();
    this.terrainMesh.geometry.dispose();
    (this.terrainMesh.material as THREE.Material).dispose();
    this.plinthMesh.geometry.dispose();
    (this.plinthMesh.material as THREE.Material).dispose();
    this.caveMarkers?.geometry.dispose();
    if (this.caveMarkers) (this.caveMarkers.material as THREE.Material).dispose();
    this.pinGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      }
    });
  }
}
