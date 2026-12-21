/**
 * Low-poly PS1 merged prop renderer for natural cave formations:
 * - Hanging stalactites, rising stalagmites, boulders, flowstone columns, rimstone ledges
 * - Glowing cyan/amber/violet crystal clusters (unlit vertex-colored, zero extra PointLights)
 * - Damp moss patches & hanging water drips
 *
 * Merges active instances into at most 3 material batches (rockProps, crystals, mossDrips)
 * so total scene draw calls stay well within the <= 6 budget even alongside water + cave shell.
 */

import * as THREE from 'three';
import type { WorldData } from '../worldBake/types';
import { sampleWorldHeight } from '../worldCells/cellSlicer';
import type { CaveCarveField } from './carveField';
import {
  generatePropsForSystem,
  type CavePropInstance,
  type CavePropKind,
  type CavePropOptions,
  type CaveSystemProps,
} from './caveProps';
import type { CaveWorldData } from './types';

const PROP_ACTIVE_RADIUS_M = 210;

interface MergedBatchItem {
  item: CavePropInstance;
  color: THREE.Color;
}

const _mat4 = new THREE.Matrix4();
const _normMat3 = new THREE.Matrix3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _v = new THREE.Vector3();
const _n = new THREE.Vector3();

function toNonIndexedPrim(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (!g.attributes.normal) g.computeVertexNormals();
  return g;
}

export class CavePropsMeshManager {
  private readonly group = new THREE.Group();
  private readonly rockMat: THREE.MeshLambertMaterial;
  private readonly crystalMat: THREE.MeshBasicMaterial;
  private readonly mossDripMat: THREE.MeshLambertMaterial;

  private readonly geoByKind: Record<CavePropKind, THREE.BufferGeometry>;
  private readonly disposedTemplates: THREE.BufferGeometry[] = [];

  private world: WorldData | null = null;
  private caves: CaveWorldData | null = null;
  private field: CaveCarveField | null = null;
  private customHeightAt: ((wx: number, wz: number) => number) | null = null;
  private propOptions: CavePropOptions | undefined;
  private reliefScale = 1;
  private visible = false;

  private readonly cache = new Map<number, CaveSystemProps>();
  private renderedSig = '';
  private lastX = NaN;
  private lastZ = NaN;
  private mergedMeshes: THREE.Mesh[] = [];
  private activeTriangles = 0;

  constructor(scene: THREE.Scene, cliffMap: THREE.Texture) {
    this.group.name = 'cave-props';
    this.group.visible = false;
    scene.add(this.group);

    this.rockMat = new THREE.MeshLambertMaterial({
      map: cliffMap,
      color: 0xffffff,
      vertexColors: true,
      flatShading: true,
    });
    this.crystalMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
    });
    this.mossDripMat = new THREE.MeshLambertMaterial({
      vertexColors: true,
      flatShading: true,
    });

    const stRaw = new THREE.ConeGeometry(1, 1, 5, 1);
    stRaw.rotateX(Math.PI);
    stRaw.translate(0, -0.5, 0);
    const stalactiteGeo = toNonIndexedPrim(stRaw);

    const sgRaw = new THREE.ConeGeometry(1, 1, 5, 1);
    sgRaw.translate(0, 0.5, 0);
    const stalagmiteGeo = toNonIndexedPrim(sgRaw);

    const boulderGeo = toNonIndexedPrim(new THREE.OctahedronGeometry(1, 0));

    const colRaw = new THREE.CylinderGeometry(0.76, 0.96, 1, 6, 1, true);
    colRaw.translate(0, 0.5, 0);
    const columnGeo = toNonIndexedPrim(colRaw);

    const rimRaw = new THREE.CylinderGeometry(0.92, 1.0, 1, 5, 1);
    const rimstoneGeo = toNonIndexedPrim(rimRaw);

    const crRaw = new THREE.ConeGeometry(1, 1, 4, 1);
    crRaw.translate(0, 0.5, 0);
    const crystalGeo = toNonIndexedPrim(crRaw);

    const mossRaw = new THREE.CylinderGeometry(0.95, 1.12, 0.14, 5, 1);
    const mossGeo = toNonIndexedPrim(mossRaw);

    const dripGeo = toNonIndexedPrim(new THREE.OctahedronGeometry(1, 0));

    this.geoByKind = {
      stalactite: stalactiteGeo,
      stalagmite: stalagmiteGeo,
      boulder: boulderGeo,
      column: columnGeo,
      rimstone: rimstoneGeo,
      crystal_cyan: crystalGeo,
      crystal_amber: crystalGeo,
      crystal_violet: crystalGeo,
      moss: mossGeo,
      drip: dripGeo,
    };
    this.disposedTemplates.push(
      stalactiteGeo,
      stalagmiteGeo,
      boulderGeo,
      columnGeo,
      rimstoneGeo,
      crystalGeo,
      mossGeo,
      dripGeo,
    );
  }

  setRockTint(hex: number): void {
    this.rockMat.color.setHex(hex);
  }

  setRockTexture(map: THREE.Texture): void {
    if (this.rockMat.map !== map) {
      this.rockMat.map = map;
      this.rockMat.needsUpdate = true;
    }
  }

  setWorld(
    world: WorldData,
    caves: CaveWorldData | null,
    field: CaveCarveField | null,
    reliefScale: number,
  ): void {
    this.clear();
    this.world = world;
    this.caves = caves;
    this.field = field;
    this.reliefScale = reliefScale;
    this.customHeightAt = null;
    this.propOptions = undefined;
    this.rockMat.color.setHex(0xb8bcc2);
    this.lastX = NaN;
    this.lastZ = NaN;
  }

  /** Attach an isolated cave interior without a terrain WorldData heightfield. */
  setCustomWorld(
    caves: CaveWorldData,
    field: CaveCarveField,
    heightAt: (wx: number, wz: number) => number,
    options?: CavePropOptions,
  ): void {
    this.clear();
    this.caves = caves;
    this.field = field;
    this.customHeightAt = heightAt;
    this.propOptions = options;
    this.lastX = NaN;
    this.lastZ = NaN;
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.group.visible = visible;
  }

  getStats(): { triangles: number; drawCalls: number } {
    return {
      triangles: this.visible ? this.activeTriangles : 0,
      drawCalls: this.visible ? this.mergedMeshes.length : 0,
    };
  }

  update(playerX: number, playerZ: number): void {
    if (!this.visible || (!this.world && !this.customHeightAt) || !this.caves || !this.field) return;
    if (
      !Number.isNaN(this.lastX) &&
      Math.hypot(playerX - this.lastX, playerZ - this.lastZ) < 28
    ) {
      return;
    }
    this.lastX = playerX;
    this.lastZ = playerZ;

    const r = PROP_ACTIVE_RADIUS_M;
    const activeIds: number[] = [];
    const hAt = this.customHeightAt
      ? this.customHeightAt
      : (wx: number, wz: number) =>
          sampleWorldHeight(this.world!, wx, wz, this.reliefScale) ?? 0;

    for (let i = 0; i < this.caves.systems.length; i++) {
      const sys = this.caves.systems[i];
      const b = sys.bounds;
      if (b.maxX < playerX - r || b.minX > playerX + r || b.maxZ < playerZ - r || b.minZ > playerZ + r) {
        continue;
      }
      activeIds.push(sys.id);
      if (!this.cache.has(sys.id)) {
        this.cache.set(
          sys.id,
          generatePropsForSystem(sys, this.caves, this.field, hAt, this.propOptions),
        );
      }
    }

    const sig = activeIds.join(',');
    if (sig === this.renderedSig) return;
    this.renderedSig = sig;
    this.rebuildMergedBatches(activeIds);
  }

  private clearMeshes(): void {
    for (const m of this.mergedMeshes) {
      this.group.remove(m);
      m.geometry.dispose();
    }
    this.mergedMeshes = [];
    this.activeTriangles = 0;
  }

  private buildMergedMesh(
    name: string,
    items: MergedBatchItem[],
    mat: THREE.Material,
    includeUv: boolean,
  ): void {
    if (items.length === 0) return;

    let totalVerts = 0;
    for (let i = 0; i < items.length; i++) {
      const g = this.geoByKind[items[i].item.kind];
      totalVerts += g.attributes.position.count;
    }

    const positions = new Float32Array(totalVerts * 3);
    const normals = new Float32Array(totalVerts * 3);
    const colors = new Float32Array(totalVerts * 3);
    const uvs = includeUv ? new Float32Array(totalVerts * 2) : null;

    let offset = 0;
    for (let i = 0; i < items.length; i++) {
      const { item, color } = items[i];
      const g = this.geoByKind[item.kind];
      const posAttr = g.attributes.position;
      const normAttr = g.attributes.normal;
      const uvAttr = g.attributes.uv;
      const count = posAttr.count;

      _pos.set(item.x, item.y, item.z);
      _euler.set(item.tiltX, item.yaw, item.tiltZ);
      _quat.setFromEuler(_euler);
      _scale.set(item.scaleX, item.scaleY, item.scaleZ);
      _mat4.compose(_pos, _quat, _scale);
      _normMat3.getNormalMatrix(_mat4);

      const isCrystal = item.kind.startsWith('crystal_');
      for (let v = 0; v < count; v++) {
        _v.fromBufferAttribute(posAttr, v).applyMatrix4(_mat4);
        _n.fromBufferAttribute(normAttr, v).applyMatrix3(_normMat3).normalize();
        const vi3 = (offset + v) * 3;
        positions[vi3] = _v.x;
        positions[vi3 + 1] = _v.y;
        positions[vi3 + 2] = _v.z;
        normals[vi3] = _n.x;
        normals[vi3 + 1] = _n.y;
        normals[vi3 + 2] = _n.z;
        const facet = isCrystal
          ? Math.max(0.45, Math.min(1.12, 0.72 + _n.y * 0.24 + _n.x * 0.16 + (posAttr.getY(v) > 0.4 ? 0.12 : -0.14)))
          : 1.0;
        colors[vi3] = Math.min(1, color.r * facet);
        colors[vi3 + 1] = Math.min(1, color.g * facet);
        colors[vi3 + 2] = Math.min(1, color.b * facet);
        if (uvs && uvAttr) {
          const vi2 = (offset + v) * 2;
          uvs[vi2] = uvAttr.getX(v);
          uvs[vi2 + 1] = uvAttr.getY(v);
        }
      }
      offset += count;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    if (uvs) geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.computeBoundingSphere();

    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.frustumCulled = false;
    this.group.add(mesh);
    this.mergedMeshes.push(mesh);
    this.activeTriangles += Math.floor(totalVerts / 3);
  }

  private rebuildMergedBatches(activeIds: number[]): void {
    this.clearMeshes();
    if (activeIds.length === 0) return;

    const rockBatch: MergedBatchItem[] = [];
    const crystalBatch: MergedBatchItem[] = [];
    const mossDripBatch: MergedBatchItem[] = [];

    const colRockBase = new THREE.Color(0xb4b8be);
    const colColumn = new THREE.Color(0xe6dcc4);
    const colRimstone = new THREE.Color(0xdccca8);
    const colCyan = new THREE.Color(0x66eee2);
    const colAmber = new THREE.Color(0xf0b264);
    const colViolet = new THREE.Color(0xbe82f4);
    const colMoss = new THREE.Color(0x3a5430);
    const colDrip = new THREE.Color(0x88c4bc);

    for (const id of activeIds) {
      const entry = this.cache.get(id);
      if (!entry) continue;
      for (const it of entry.items) {
        if (it.kind === 'crystal_cyan') crystalBatch.push({ item: it, color: colCyan });
        else if (it.kind === 'crystal_amber') crystalBatch.push({ item: it, color: colAmber });
        else if (it.kind === 'crystal_violet') crystalBatch.push({ item: it, color: colViolet });
        else if (it.kind === 'moss') mossDripBatch.push({ item: it, color: colMoss });
        else if (it.kind === 'drip') mossDripBatch.push({ item: it, color: colDrip });
        else if (it.kind === 'column') rockBatch.push({ item: it, color: colColumn });
        else if (it.kind === 'rimstone') rockBatch.push({ item: it, color: colRimstone });
        else rockBatch.push({ item: it, color: colRockBase });
      }
    }

    this.buildMergedMesh('cave-props-rock', rockBatch, this.rockMat, true);
    this.buildMergedMesh('cave-props-crystals', crystalBatch, this.crystalMat, false);
    this.buildMergedMesh('cave-props-moss-drips', mossDripBatch, this.mossDripMat, false);
  }

  private clear(): void {
    this.clearMeshes();
    this.cache.clear();
    this.renderedSig = '';
    this.world = null;
    this.caves = null;
    this.field = null;
    this.customHeightAt = null;
    this.propOptions = undefined;
  }

  dispose(): void {
    this.clear();
    for (const g of this.disposedTemplates) g.dispose();
    this.rockMat.dispose();
    this.crystalMat.dispose();
    this.mossDripMat.dispose();
    this.group.parent?.remove(this.group);
  }
}
