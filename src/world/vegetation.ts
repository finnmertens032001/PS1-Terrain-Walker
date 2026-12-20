/**
 * Deterministic instanced vegetation system:
 * - Seeded hash placement per chunk (zero popping)
 * - Species chosen from satellite color + altitude + slope (treeline ~1800m)
 * - Crowns are EXACTLY TWO alpha-cut vertical cards crossing in an X with trunk running up
 * - Global WeatherSystem wind sway on crowns/bushes (trunks remain static)
 * - Alpha-tested customDepthMaterial for crisp REAL tree card shadows
 * - Exposes nearby tree positions for BLOB shadow decals & ambient particles
 */

import * as THREE from 'three';
import { latLonToWorld, tileBoundsWorld, type TileCoord, type WorldOrigin } from '../core/geo';
import { hash2D } from '../core/noise';
import type { OsmChunkData, RgbaImage } from '../data/types';
import type { HeightSampler } from '../terrain/heightSampler';
import type { FoliageTextureSet } from '../textures/foliage';
import type { BlobCaster } from './blobShadows';
import { classifyVegetation, isPointNearPolyline } from './vegetationClassifier';
import type { WeatherState } from './weather';

interface ExclusionSeg {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  pad: number;
}

function buildCrossedCardGeometry(width: number, height: number, yCenter: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const hh = height * 0.5;
  const positions = new Float32Array([
    -hw, yCenter - hh, 0, hw, yCenter - hh, 0, -hw, yCenter + hh, 0,
    hw, yCenter - hh, 0, hw, yCenter + hh, 0, -hw, yCenter + hh, 0,
    0, yCenter - hh, -hw, 0, yCenter - hh, hw, 0, yCenter + hh, -hw,
    0, yCenter - hh, hw, 0, yCenter + hh, hw, 0, yCenter + hh, -hw,
  ]);
  const uvs = new Float32Array([
    0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1,
    0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

interface WindUniforms {
  uWindTime: THREE.IUniform<number>;
  uWindDir: THREE.IUniform<THREE.Vector2>;
  uWindStrength: THREE.IUniform<number>;
}

function makeWindMaterial(map: THREE.Texture, wind: WindUniforms, swayAmp: number): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({
    map,
    color: 0xffffff,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () => `psx-foliage-wind-v2-${swayAmp.toFixed(2)}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = wind.uWindTime;
    shader.uniforms.uWindDir = wind.uWindDir;
    shader.uniforms.uWindStrength = wind.uWindStrength;
    shader.uniforms.uSwayAmp = { value: swayAmp };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uWindTime;
        uniform vec2 uWindDir;
        uniform float uWindStrength;
        uniform float uSwayAmp;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float weight = clamp(uv.y, 0.0, 1.0);
        float phase = 0.0;
        #ifdef USE_INSTANCING
          phase = instanceMatrix[3].x * 0.11 + instanceMatrix[3].z * 0.15;
        #endif
        float gust = sin(uWindTime * 1.9 + phase) * 0.65 + sin(uWindTime * 3.8 + phase * 1.7) * 0.35;
        float sway = gust * weight * weight * uSwayAmp * uWindStrength;
        transformed.x += uWindDir.x * sway;
        transformed.z += uWindDir.y * sway;`,
      );
  };
  return mat;
}

function makeDepthMat(map: THREE.Texture): THREE.MeshDepthMaterial {
  return new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    map,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
  });
}

const _m4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _euler = new THREE.Euler();
const _norm = { x: 0, y: 1, z: 0 };

export class VegetationSystem {
  private readonly group = new THREE.Group();
  private readonly chunkGroups = new Map<string, THREE.Group>();
  private readonly chunkCasters = new Map<string, BlobCaster[]>();
  private readonly exclusions = new Map<string, ExclusionSeg[]>();
  private readonly wind: WindUniforms = {
    uWindTime: { value: 0 },
    uWindDir: { value: new THREE.Vector2(0.86, 0.51) },
    uWindStrength: { value: 1.0 },
  };
  private readonly sampler: HeightSampler;
  private readonly trunkGeo: THREE.CylinderGeometry;
  private readonly trunkMat: THREE.MeshLambertMaterial;
  private readonly coniferGeo: THREE.BufferGeometry;
  private readonly coniferMat: THREE.MeshLambertMaterial;
  private readonly coniferDepth: THREE.MeshDepthMaterial;
  private readonly broadGeo: THREE.BufferGeometry;
  private readonly broadMat: THREE.MeshLambertMaterial;
  private readonly broadDepth: THREE.MeshDepthMaterial;
  private readonly birchMat: THREE.MeshLambertMaterial;
  private readonly birchDepth: THREE.MeshDepthMaterial;
  private readonly bushGeo: THREE.BufferGeometry;
  private readonly bushMat: THREE.MeshLambertMaterial;
  private castShadows = false;

  constructor(scene: THREE.Scene, foliage: FoliageTextureSet, bark: THREE.Texture, sampler: HeightSampler) {
    this.sampler = sampler;
    this.trunkGeo = new THREE.CylinderGeometry(0.14, 0.34, 8.8, 5);
    this.trunkGeo.translate(0, 4.4, 0);
    this.trunkMat = new THREE.MeshLambertMaterial({ map: bark, color: 0xffffff });

    this.coniferGeo = buildCrossedCardGeometry(7.2, 13.5, 7.6);
    this.coniferMat = makeWindMaterial(foliage.conifer, this.wind, 0.32);
    this.coniferDepth = makeDepthMat(foliage.conifer);

    this.broadGeo = buildCrossedCardGeometry(8.2, 9.4, 7.2);
    this.broadMat = makeWindMaterial(foliage.broadleaf, this.wind, 0.38);
    this.broadDepth = makeDepthMat(foliage.broadleaf);

    this.birchMat = makeWindMaterial(foliage.birch, this.wind, 0.42);
    this.birchDepth = makeDepthMat(foliage.birch);

    this.bushGeo = buildCrossedCardGeometry(2.6, 2.2, 1.0);
    this.bushMat = makeWindMaterial(foliage.bush, this.wind, 0.24);

    this.group.name = 'vegetation';
    scene.add(this.group);
  }

  setVisible(v: boolean): void {
    this.group.visible = v;
  }

  setCastShadows(cast: boolean): void {
    if (this.castShadows === cast) return;
    this.castShadows = cast;
    for (const cg of this.chunkGroups.values()) {
      for (const child of cg.children) {
        if (child instanceof THREE.InstancedMesh && child.geometry !== this.bushGeo) {
          child.castShadow = cast;
        }
      }
    }
  }

  setExclusionsFromOsm(key: string, osm: OsmChunkData, origin: WorldOrigin): void {
    const segs: ExclusionSeg[] = [];
    for (const r of osm.roads) {
      const pad = r.kind === 'track' || r.kind === 'path' ? 4 : 9;
      for (let i = 0; i < r.points.length - 1; i++) {
        const a = latLonToWorld(r.points[i].lat, r.points[i].lon, origin);
        const b = latLonToWorld(r.points[i + 1].lat, r.points[i + 1].lon, origin);
        segs.push({ ax: a.x, az: a.z, bx: b.x, bz: b.z, pad });
      }
    }
    for (const w of osm.water) {
      for (let i = 0; i < w.points.length - 1; i++) {
        const a = latLonToWorld(w.points[i].lat, w.points[i].lon, origin);
        const b = latLonToWorld(w.points[i + 1].lat, w.points[i + 1].lon, origin);
        segs.push({ ax: a.x, az: a.z, bx: b.x, bz: b.z, pad: w.isArea ? 18 : 11 });
      }
    }
    for (const bd of osm.buildings) {
      for (let i = 0; i < bd.polygon.length - 1; i++) {
        const a = latLonToWorld(bd.polygon[i].lat, bd.polygon[i].lon, origin);
        const b = latLonToWorld(bd.polygon[i + 1].lat, bd.polygon[i + 1].lon, origin);
        segs.push({ ax: a.x, az: a.z, bx: b.x, bz: b.z, pad: 8 });
      }
    }
    this.exclusions.set(key, segs);
  }

  populateChunk(
    key: string,
    tile: TileCoord,
    origin: WorldOrigin,
    satRaw: RgbaImage,
    _baseElevation: number,
    treeLineM: number,
  ): void {
    this.removeChunk(key);
    const b = tileBoundsWorld(tile, origin);
    const excl = this.exclusions.get(key) ?? [];

    const trunks: THREE.Matrix4[] = [];
    const conifers: THREE.Matrix4[] = [];
    const broads: THREE.Matrix4[] = [];
    const birches: THREE.Matrix4[] = [];
    const bushes: THREE.Matrix4[] = [];
    const casters: BlobCaster[] = [];

    const grid = 24;
    const cell = b.sizeM / grid;
    const maxTrees = 280;
    let totalTrees = 0;

    for (let gy = 0; gy < grid; gy++) {
      for (let gx = 0; gx < grid; gx++) {
        if (totalTrees >= maxTrees) break;
        const keepRoll = hash2D(tile.x * 43 + gx, tile.y * 43 + gy, 6047);
        if (keepRoll > 0.56) continue;
        const rx = hash2D(tile.x * 31 + gx, tile.y * 31 + gy, 6001);
        const rz = hash2D(tile.x * 31 + gx, tile.y * 31 + gy, 6011);
        const wx = b.minX + (gx + 0.15 + rx * 0.7) * cell;
        const wz = b.minZ + (gy + 0.15 + rz * 0.7) * cell;

        if (excl.length > 0 && isPointNearPolyline(wx, wz, excl)) continue;

        const h = this.sampler.heightAt(wx, wz);
        if (h === null) continue;
        this.sampler.normalAt(wx, wz, _norm);
        const slopeDeg = (Math.acos(Math.max(0, Math.min(1, _norm.y))) * 180) / Math.PI;

        const u = Math.max(0, Math.min(1, (wx - b.minX) / b.sizeM));
        const v = Math.max(0, Math.min(1, (wz - b.minZ) / b.sizeM));
        const sx = Math.min(satRaw.width - 1, Math.floor(u * satRaw.width));
        const sy = Math.min(satRaw.height - 1, Math.floor(v * satRaw.height));
        const si = (sy * satRaw.width + sx) * 4;
        const species = classifyVegetation(satRaw.data[si], satRaw.data[si + 1], satRaw.data[si + 2], h, slopeDeg, treeLineM);
        if (species === 'none') continue;

        const sRand = hash2D(tile.x * 17 + gx, tile.y * 17 + gy, 6029);
        const rot = sRand * Math.PI * 2;
        const scale = 1.0 + sRand * 0.85;
        _pos.set(wx, h - 0.35, wz);
        _euler.set(0, rot, 0);
        _quat.setFromEuler(_euler);
        _scale.set(scale, scale, scale);
        _m4.compose(_pos, _quat, _scale);

        trunks.push(_m4.clone());
        casters.push({ x: wx, y: h, z: wz, radius: 3.1 * scale });
        if (species === 'conifer') conifers.push(_m4.clone());
        else if (species === 'birch') birches.push(_m4.clone());
        else broads.push(_m4.clone());
        totalTrees += 1;

        if (sRand > 0.62 && bushes.length < 70) {
          _pos.set(wx + (rx - 0.5) * 16, h - 0.2, wz + (rz - 0.5) * 16);
          _scale.set(1.0 + sRand * 0.6, 1.0 + sRand * 0.5, 1.0 + sRand * 0.6);
          _m4.compose(_pos, _quat, _scale);
          bushes.push(_m4.clone());
        }
      }
    }

    const cg = new THREE.Group();
    const addInst = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      list: THREE.Matrix4[],
      depthMat?: THREE.MeshDepthMaterial,
      allowShadow = true,
    ) => {
      if (list.length === 0) return;
      const im = new THREE.InstancedMesh(geo, mat, list.length);
      for (let i = 0; i < list.length; i++) im.setMatrixAt(i, list[i]);
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
      if (depthMat) im.customDepthMaterial = depthMat;
      im.castShadow = allowShadow && this.castShadows;
      cg.add(im);
    };

    addInst(this.trunkGeo, this.trunkMat, trunks, undefined, true);
    addInst(this.coniferGeo, this.coniferMat, conifers, this.coniferDepth, true);
    addInst(this.broadGeo, this.broadMat, broads, this.broadDepth, true);
    addInst(this.broadGeo, this.birchMat, birches, this.birchDepth, true);
    addInst(this.bushGeo, this.bushMat, bushes, undefined, false);

    if (cg.children.length > 0) {
      this.group.add(cg);
      this.chunkGroups.set(key, cg);
      this.chunkCasters.set(key, casters);
    }
  }

  collectNearbyCasters(px: number, pz: number, maxDist: number, limit: number, out: BlobCaster[]): void {
    const maxSq = maxDist * maxDist;
    for (const list of this.chunkCasters.values()) {
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        const dx = c.x - px;
        const dz = c.z - pz;
        if (dx * dx + dz * dz <= maxSq) {
          out.push(c);
          if (out.length >= limit * 2) return;
        }
      }
    }
  }

  update(elapsed: number, weather: WeatherState): void {
    this.wind.uWindTime.value = elapsed;
    this.wind.uWindDir.value.set(weather.windDirX, weather.windDirZ);
    this.wind.uWindStrength.value = weather.windSpeed;
  }

  removeChunk(key: string): void {
    const cg = this.chunkGroups.get(key);
    if (!cg) return;
    this.group.remove(cg);
    this.chunkGroups.delete(key);
    this.chunkCasters.delete(key);
  }

  clear(): void {
    for (const k of [...this.chunkGroups.keys()]) this.removeChunk(k);
    this.exclusions.clear();
  }

  dispose(): void {
    this.clear();
    this.trunkGeo.dispose();
    this.trunkMat.dispose();
    this.coniferGeo.dispose();
    this.coniferMat.dispose();
    this.coniferDepth.dispose();
    this.broadGeo.dispose();
    this.broadMat.dispose();
    this.broadDepth.dispose();
    this.birchMat.dispose();
    this.birchDepth.dispose();
    this.bushGeo.dispose();
    this.bushMat.dispose();
    this.group.parent?.remove(this.group);
  }
}
