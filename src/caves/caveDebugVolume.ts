/**
 * Debug volume renderer for Cave Volume view (mode 5):
 *   - Translucent orange instanced spheres for tubes & chambers
 *   - Cyan wireframe for the portal plan footprint (apron + cut trench) or shaft ring
 *   - Yellow wireframe for exact removed-triangle XZ bounds
 *   - Magenta centre line running from 15 m outside the apron into the tunnel throat
 */

import * as THREE from 'three';
import type { WorldData } from '../worldBake/types';
import { sampleWorldHeight } from '../worldCells/cellSlicer';
import { CAVE_MESH_RADIUS_M, CAVE_PORTAL_TELEPORT_OUT_M } from './constants';
import {
  computeRemovedBoundsForFootprint,
  getEntranceMouthFootprint,
  getFootprintObbCornersXZ,
  resolveEntranceThroat,
  type MouthFootprintXZ,
} from './holeGeometry';
import type { PortalSpec } from './portal';
import type { CaveWorldData } from './types';

export interface RebuildCaveDebugOptions {
  group: THREE.Group;
  caves: CaveWorldData | null;
  world: WorldData | null;
  reliefScale: number;
  px: number;
  pz: number;
  gridOriginX: number;
  gridOriginZ: number;
  gridStepM: number;
  entranceFootprints: ReadonlyMap<number, MouthFootprintXZ>;
  entrancePortals: ReadonlyMap<number, PortalSpec>;
}

export function clearCaveDebugMeshes(group: THREE.Group): void {
  const objs = group.children.slice();
  const mats = new Set<THREE.Material>();
  for (const obj of objs) {
    group.remove(obj);
    if ((obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh;
      m.geometry.dispose();
      if (m.material instanceof THREE.Material) mats.add(m.material);
    } else if ((obj as THREE.Line).isLine) {
      const l = obj as THREE.Line;
      l.geometry.dispose();
      if (l.material instanceof THREE.Material) mats.add(l.material);
    }
  }
  mats.forEach((m) => m.dispose());
}

export function rebuildCaveDebugVolume(opts: RebuildCaveDebugOptions): void {
  const {
    group,
    caves,
    world,
    reliefScale,
    px,
    pz,
    gridOriginX,
    gridOriginZ,
    gridStepM,
    entranceFootprints,
    entrancePortals,
  } = opts;
  clearCaveDebugMeshes(group);
  if (!caves) return;

  const r = CAVE_MESH_RADIUS_M + 120;
  const tubeMat = new THREE.MeshBasicMaterial({
    color: 0xff6a2b,
    transparent: true,
    opacity: 0.32,
    depthWrite: false,
    wireframe: false,
  });
  const sphereGeo = new THREE.SphereGeometry(1, 7, 5);
  const dummy = new THREE.Object3D();
  const matrices: THREE.Matrix4[] = [];

  const ringMat = new THREE.LineBasicMaterial({ color: 0x33ffd8, depthTest: false });
  const boxMat = new THREE.LineBasicMaterial({ color: 0xffe066, depthTest: false });
  const dirMat = new THREE.LineBasicMaterial({ color: 0xff44ee, depthTest: false });
  const ringSegs = 24;

  for (const sys of caves.systems) {
    const sb = sys.bounds;
    if (sb.maxX < px - r || sb.minX > px + r || sb.maxZ < pz - r || sb.minZ > pz + r) continue;

    for (const tube of sys.tubes) {
      for (const p of tube.points) {
        if (Math.hypot(p.x - px, p.z - pz) > r) continue;
        dummy.position.set(p.x, p.y, p.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.setScalar(p.r);
        dummy.updateMatrix();
        matrices.push(dummy.matrix.clone());
      }
    }
    for (const ch of sys.chambers) {
      if (Math.hypot(ch.center.x - px, ch.center.z - pz) > r) continue;
      dummy.position.set(ch.center.x, ch.center.y, ch.center.z);
      dummy.rotation.set(0, ch.yaw, 0);
      dummy.scale.set(ch.rx, ch.ry, ch.rz);
      dummy.updateMatrix();
      matrices.push(dummy.matrix.clone());
    }

    for (const e of sys.entrances) {
      if (Math.hypot(e.position.x - px, e.position.z - pz) > r) continue;

      const hAt = world
        ? (wx: number, wz: number) => sampleWorldHeight(world, wx, wz, reliefScale) ?? e.position.y
        : undefined;
      const fp = entranceFootprints.get(e.id) ?? getEntranceMouthFootprint(e, hAt);
      const portal = entrancePortals.get(e.id);

      // Cyan wireframe: portal footprint OBB (apron + cut trench) or circular shaft ring
      if (fp.kind === 'disc') {
        const ringPts = new Float32Array(ringSegs * 3);
        for (let i = 0; i < ringSegs; i++) {
          const a = (i / ringSegs) * Math.PI * 2;
          const rx = fp.cx + Math.cos(a) * fp.radius;
          const rz = fp.cz + Math.sin(a) * fp.radius;
          const ry = hAt ? hAt(rx, rz) : e.position.y;
          ringPts[i * 3] = rx;
          ringPts[i * 3 + 1] = ry + 0.35;
          ringPts[i * 3 + 2] = rz;
        }
        const ringGeo = new THREE.BufferGeometry();
        ringGeo.setAttribute('position', new THREE.BufferAttribute(ringPts, 3));
        const ring = new THREE.LineLoop(ringGeo, ringMat);
        ring.renderOrder = 20;
        ring.frustumCulled = false;
        group.add(ring);
      } else {
        const obbCorners = getFootprintObbCornersXZ(fp);
        const obbPts = new Float32Array(obbCorners.length * 3);
        for (let i = 0; i < obbCorners.length; i++) {
          const [cx, cz] = obbCorners[i];
          const cy = portal ? portal.floorY : (hAt ? hAt(cx, cz) : e.position.y);
          obbPts[i * 3] = cx;
          obbPts[i * 3 + 1] = cy + 0.45;
          obbPts[i * 3 + 2] = cz;
        }
        const obbGeo = new THREE.BufferGeometry();
        obbGeo.setAttribute('position', new THREE.BufferAttribute(obbPts, 3));
        const obbLoop = new THREE.LineLoop(obbGeo, ringMat);
        obbLoop.renderOrder = 20;
        obbLoop.frustumCulled = false;
        group.add(obbLoop);

        // Magenta centre line from 15 m outside apron across the mouth to throatEnd
        let dirPts: Float32Array;
        if (portal) {
          const sx0 = portal.originX - portal.dirX * CAVE_PORTAL_TELEPORT_OUT_M;
          const sz0 = portal.originZ - portal.dirZ * CAVE_PORTAL_TELEPORT_OUT_M;
          const sy0 = (hAt ? hAt(sx0, sz0) : portal.floorY) + 0.6;
          const fx = portal.originX;
          const fz = portal.originZ;
          const mx = portal.originX + portal.dirX * portal.mouthFaceS;
          const mz = portal.originZ + portal.dirZ * portal.mouthFaceS;
          const ex = portal.originX + portal.dirX * portal.throatEndS;
          const ez = portal.originZ + portal.dirZ * portal.throatEndS;
          const ey =
            portal.floorY + (portal.throatEndS - portal.mouthFaceS) * portal.floorSlope + 0.6;
          dirPts = new Float32Array([
            sx0, sy0, sz0,
            fx, portal.floorY + 0.6, fz,
            mx, portal.floorY + 0.6, mz,
            ex, ey, ez,
          ]);
        } else {
          const th = resolveEntranceThroat(e);
          dirPts = new Float32Array([
            th.start.x, th.start.y, th.start.z,
            th.end.x, th.end.y, th.end.z,
          ]);
        }
        const dirGeo = new THREE.BufferGeometry();
        dirGeo.setAttribute('position', new THREE.BufferAttribute(dirPts, 3));
        const dirLine = new THREE.Line(dirGeo, dirMat);
        dirLine.renderOrder = 21;
        dirLine.frustumCulled = false;
        group.add(dirLine);
      }

      // Yellow wireframe rectangle: exact XZ bounds of all removed LOD0 triangles
      const hb = computeRemovedBoundsForFootprint(fp, gridOriginX, gridOriginZ, gridStepM);
      const corners: Array<[number, number]> = [
        [hb.minX, hb.minZ],
        [hb.maxX, hb.minZ],
        [hb.maxX, hb.maxZ],
        [hb.minX, hb.maxZ],
      ];
      const boxPts = new Float32Array(corners.length * 3);
      for (let i = 0; i < corners.length; i++) {
        const [cx, cz] = corners[i];
        const cy = hAt ? hAt(cx, cz) : e.position.y;
        boxPts[i * 3] = cx;
        boxPts[i * 3 + 1] = cy + 0.45;
        boxPts[i * 3 + 2] = cz;
      }
      const boxGeo = new THREE.BufferGeometry();
      boxGeo.setAttribute('position', new THREE.BufferAttribute(boxPts, 3));
      const box = new THREE.LineLoop(boxGeo, boxMat);
      box.renderOrder = 19;
      box.frustumCulled = false;
      group.add(box);
    }
  }

  if (group.children.length === 0) {
    ringMat.dispose();
    boxMat.dispose();
    dirMat.dispose();
  }

  if (matrices.length === 0) {
    sphereGeo.dispose();
    tubeMat.dispose();
    return;
  }

  const inst = new THREE.InstancedMesh(sphereGeo, tubeMat, matrices.length);
  for (let i = 0; i < matrices.length; i++) inst.setMatrixAt(i, matrices[i]);
  inst.instanceMatrix.needsUpdate = true;
  inst.frustumCulled = false;
  group.add(inst);
}
