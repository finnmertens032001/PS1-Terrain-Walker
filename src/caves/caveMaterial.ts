/**
 * PSX cave material matching the terrain heightfield seamlessly at openings:
 * - Outer surface uses exact parent z13 satellite UVs from world (x, z)
 * - Steep and underground faces blend smoothly into triplanar 128x128 cliff rock
 * - Shares vertex snapping, affine UV warp, cloud shadows, and fog uniforms
 * - Small polygonOffset avoids z-fighting on the terrain overlap ring
 */

import * as THREE from 'three';
import type { PsxSharedUniforms } from '../style/psxShaderChunks';

export function createCaveMaterial(
  satTex: THREE.Texture,
  cliffMap: THREE.Texture,
  grimeMap: THREE.Texture,
  shared: PsxSharedUniforms,
): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({
    map: satTex,
    color: 0xffffff,
    flatShading: false,
    side: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });

  mat.customProgramCacheKey = () => 'psx-cave-v1';

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uCliffMap = { value: cliffMap };
    shader.uniforms.uGrimeMap = { value: grimeMap };
    shader.uniforms.uResolution = shared.uResolution;
    shader.uniforms.uSnapEnabled = shared.uSnapEnabled;
    shader.uniforms.uAffineEnabled = shared.uAffineEnabled;
    shader.uniforms.uCloudShadowTex = shared.uCloudShadowTex;
    shader.uniforms.uCloudShadowOffset = shared.uCloudShadowOffset;
    shader.uniforms.uCloudShadowScale = shared.uCloudShadowScale;
    shader.uniforms.uCloudCoverage = shared.uCloudCoverage;
    shader.uniforms.uCloudShadowsOn = shared.uCloudShadowsOn;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aCaveDepth;
        uniform vec2 uResolution;
        uniform float uSnapEnabled;
        varying vec3 vCaveWorldPos;
        varying vec3 vCaveWorldNormal;
        varying float vCaveDepth;
        varying vec3 vPsxCaveAffine;`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vCaveWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vCaveWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
        vCaveDepth = aCaveDepth;
        if (uSnapEnabled > 0.5) {
          vec2 grid = max(uResolution * 0.5, vec2(64.0));
          vec4 sn = gl_Position;
          sn.xy = floor((sn.xy / max(sn.w, 0.001)) * grid + 0.5) / grid * sn.w;
          gl_Position = sn;
        }
        vPsxCaveAffine = vec3(vMapUv * gl_Position.w, gl_Position.w);`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uCliffMap;
        uniform sampler2D uGrimeMap;
        uniform float uAffineEnabled;
        uniform sampler2D uCloudShadowTex;
        uniform vec2 uCloudShadowOffset;
        uniform float uCloudShadowScale;
        uniform float uCloudCoverage;
        uniform float uCloudShadowsOn;
        varying vec3 vCaveWorldPos;
        varying vec3 vCaveWorldNormal;
        varying float vCaveDepth;
        varying vec3 vPsxCaveAffine;`,
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
          vec2 satUv = vMapUv;
          if (uAffineEnabled > 0.5) {
            float invW = 1.0 / max(abs(vPsxCaveAffine.z), 0.35);
            vec2 aff = vPsxCaveAffine.xy * invW;
            satUv = mix(vMapUv, aff, 0.45);
          }
          vec4 sampledDiffuseColor = texture2D(map, satUv);

          // Match terrain grime micro-detail on the surface overlap collar
          vec3 grimeA = texture2D(uGrimeMap, vCaveWorldPos.xz * 0.045).rgb;
          vec3 grimeB = texture2D(uGrimeMap, vCaveWorldPos.xz * 0.22).rgb;
          vec3 detail = clamp(grimeA * grimeB * 1.95, vec3(0.58), vec3(1.25));
          vec3 surfCol = max(sampledDiffuseColor.rgb * mix(vec3(1.0), detail, 0.48), vec3(0.035));

          // Triplanar rock projection for steep walls and underground faces
          vec3 nAbs = abs(vCaveWorldNormal);
          vec3 wTri = pow(max(nAbs, vec3(0.001)), vec3(3.0));
          wTri /= (wTri.x + wTri.y + wTri.z);
          float rockScale = 0.048;
          vec3 rockX = texture2D(uCliffMap, vCaveWorldPos.zy * rockScale).rgb;
          vec3 rockY = texture2D(uCliffMap, vCaveWorldPos.xz * rockScale).rgb;
          vec3 rockZ = texture2D(uCliffMap, vCaveWorldPos.xy * rockScale).rgb;
          vec3 rockCol = rockX * wTri.x + rockY * wTri.y + rockZ * wTri.z;

          // Steep rock cut face & arch walls show triplanar rock immediately;
          // flat apron top keeps satellite terrain color and blends to rock over ~4 m
          float slope = 1.0 - clamp(vCaveWorldNormal.y, 0.0, 1.0);
          float mouthT = smoothstep(0.0, 4.0, vCaveDepth);
          float steepCutMask = smoothstep(0.18, 0.48, slope);
          float rockBlend = clamp(max(steepCutMask, mouthT * 0.94), 0.0, 1.0);

          // Deeper stone gets cooler/darker for strong natural cave-mouth shadow contrast
          float deepDim = mix(1.0, 0.14, smoothstep(2.0, 16.0, vCaveDepth));
          rockCol *= mix(vec3(1.0), vec3(0.72, 0.78, 0.88), mouthT * 0.65) * deepDim;

          // Keep crisp rock texture on steep walls while blending flat apron/mouth smoothly over 4 m
          vec3 mouthRockCol = mix(surfCol * 0.92, rockCol, max(steepCutMask * 0.92, smoothstep(0.25, 4.0, vCaveDepth)));
          float depthMask = mouthT;
          sampledDiffuseColor.rgb = mix(surfCol, mouthRockCol, rockBlend);

          // Cloud shadow only on surface-exposed collar
          if (uCloudShadowsOn > 0.5 && depthMask < 0.99) {
            vec2 cUv = vCaveWorldPos.xz * uCloudShadowScale + uCloudShadowOffset;
            float cDen = texture2D(uCloudShadowTex, cUv).r;
            float cThresh = mix(0.76, 0.24, clamp(uCloudCoverage, 0.0, 1.0));
            float cMask = smoothstep(cThresh, cThresh + 0.22, cDen);
            sampledDiffuseColor.rgb *= mix(1.0, 0.80, cMask * (1.0 - depthMask));
          }

          diffuseColor *= sampledDiffuseColor;
        #endif`,
      );
  };

  return mat;
}
