/**
 * Rock-only PS1 cave interior material supporting dynamic per-style procedural
 * rock variants + dark damp floor slope blending via uniforms (no shader recompile).
 * Keeps triplanar projection, nearest filtering, grime variation, and PS1 clip-space vertex snap.
 */

import * as THREE from 'three';
import type { PsxSharedUniforms } from '../../style/psxShaderChunks';
import type { InteriorRockVariant } from '../layout/types';
import type { InteriorTexturePack } from './interiorTextures';

export interface InteriorRockMaterialHandle {
  material: THREE.MeshLambertMaterial;
  setStyleVariant: (variant: InteriorRockVariant, floorBlendStrength?: number) => void;
}

export function createInteriorRockMaterial(
  textures: InteriorTexturePack,
  shared: PsxSharedUniforms,
): InteriorRockMaterialHandle {
  const mat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    flatShading: false,
    side: THREE.FrontSide,
  });

  const uRockMap: THREE.IUniform<THREE.Texture> = { value: textures.natural };
  const uFloorMap: THREE.IUniform<THREE.Texture> = { value: textures.dampFloor };
  const uGrimeMap: THREE.IUniform<THREE.Texture> = { value: textures.grime };
  const uFloorBlendStrength: THREE.IUniform<number> = { value: 0.55 };

  mat.customProgramCacheKey = () => 'psx-interior-rock-v2';

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRockMap = uRockMap;
    shader.uniforms.uFloorMap = uFloorMap;
    shader.uniforms.uGrimeMap = uGrimeMap;
    shader.uniforms.uFloorBlendStrength = uFloorBlendStrength;
    shader.uniforms.uResolution = shared.uResolution;
    shader.uniforms.uSnapEnabled = shared.uSnapEnabled;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec2 uResolution;
        uniform float uSnapEnabled;
        varying vec3 vIntWorldPos;
        varying vec3 vIntWorldNormal;`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vIntWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vIntWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
        if (uSnapEnabled > 0.5) {
          vec2 grid = max(uResolution * 0.5, vec2(64.0));
          vec4 sn = gl_Position;
          sn.xy = floor((sn.xy / max(sn.w, 0.001)) * grid + 0.5) / grid * sn.w;
          gl_Position = sn;
        }`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uRockMap;
        uniform sampler2D uFloorMap;
        uniform sampler2D uGrimeMap;
        uniform float uFloorBlendStrength;
        varying vec3 vIntWorldPos;
        varying vec3 vIntWorldNormal;`,
      )
      .replace(
        '#include <map_fragment>',
        `vec3 nAbs = abs(vIntWorldNormal);
        vec3 wTri = pow(max(nAbs, vec3(0.001)), vec3(3.0));
        wTri /= (wTri.x + wTri.y + wTri.z);
        float rockScale = 0.068;
        vec3 rockX = texture2D(uRockMap, vIntWorldPos.zy * rockScale).rgb;
        vec3 rockY = texture2D(uRockMap, vIntWorldPos.xz * rockScale).rgb;
        vec3 rockZ = texture2D(uRockMap, vIntWorldPos.xy * rockScale).rgb;
        vec3 rockCol = rockX * wTri.x + rockY * wTri.y + rockZ * wTri.z;

        // Smooth triplanar blend toward dark damp mineral floor by slope and depth (zero seams)
        vec3 flr = texture2D(uFloorMap, vIntWorldPos.xz * 0.085).rgb;
        vec3 gr = texture2D(uGrimeMap, vIntWorldPos.xz * 0.09 + vec2(vIntWorldPos.y * 0.05, 0.0)).rgb;
        float depthWet = clamp((-vIntWorldPos.y + 4.0) * 0.04, 0.0, 0.35);
        float floorMask = smoothstep(0.32, 0.86, vIntWorldNormal.y) * clamp(uFloorBlendStrength + depthWet, 0.0, 0.92);
        rockCol = mix(rockCol, flr * 1.12, floorMask);

        rockCol *= mix(vec3(0.84, 0.86, 0.90), vec3(1.12, 1.08, 1.02), clamp(vIntWorldNormal.y * 0.5 + 0.5, 0.0, 1.0));
        rockCol *= clamp(gr * 1.40, vec3(0.64), vec3(1.14));

        float floorBoost = mix(0.68, 1.08, smoothstep(-0.35, 0.72, vIntWorldNormal.y));
        diffuseColor.rgb *= rockCol * floorBoost;`,
      );
  };

  const setStyleVariant = (variant: InteriorRockVariant, floorBlendStrength = 0.55) => {
    uFloorBlendStrength.value = floorBlendStrength;
    if (variant === 'basalt') uRockMap.value = textures.basalt;
    else if (variant === 'banded_limestone') uRockMap.value = textures.bandedLimestone;
    else if (variant === 'geode') uRockMap.value = textures.geode;
    else if (variant === 'mossy') uRockMap.value = textures.mossy;
    else uRockMap.value = textures.natural;
  };

  return { material: mat, setStyleVariant };
}
