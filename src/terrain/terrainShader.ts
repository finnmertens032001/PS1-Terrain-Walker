/**
 * PSX terrain material: quantized satellite tile multiplied with dual-scale procedural
 * grime detail up close, plus slope-based side-projected cliff rock strata on steep faces.
 */

import * as THREE from 'three';
import type { PsxSharedUniforms } from '../style/psxShaderChunks';

export function createTerrainMaterial(
  satTex: THREE.Texture,
  grimeMap: THREE.Texture,
  cliffMap: THREE.Texture,
  shared: PsxSharedUniforms,
): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({
    map: satTex,
    color: 0xffffff,
    vertexColors: true,
    flatShading: false,
  });

  mat.customProgramCacheKey = () => 'psx-terrain-v3-cloudshadow';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uGrimeMap = { value: grimeMap };
    shader.uniforms.uCliffMap = { value: cliffMap };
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
        uniform vec2 uResolution;
        uniform float uSnapEnabled;
        varying vec3 vTerrainWorldPos;
        varying vec3 vTerrainWorldNormal;
        varying vec3 vPsxTerrainAffine;`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vTerrainWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
        if (uSnapEnabled > 0.5) {
          vec2 grid = max(uResolution * 0.5, vec2(64.0));
          vec4 sn = gl_Position;
          sn.xy = floor((sn.xy / max(sn.w, 0.001)) * grid + 0.5) / grid * sn.w;
          gl_Position = sn;
        }
        vPsxTerrainAffine = vec3(vMapUv * gl_Position.w, gl_Position.w);`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uGrimeMap;
        uniform sampler2D uCliffMap;
        uniform float uAffineEnabled;
        uniform sampler2D uCloudShadowTex;
        uniform vec2 uCloudShadowOffset;
        uniform float uCloudShadowScale;
        uniform float uCloudCoverage;
        uniform float uCloudShadowsOn;
        varying vec3 vTerrainWorldPos;
        varying vec3 vTerrainWorldNormal;
        varying vec3 vPsxTerrainAffine;`,
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
          vec2 satUv = vMapUv;
          if (uAffineEnabled > 0.5) {
            float invW = 1.0 / max(abs(vPsxTerrainAffine.z), 0.35);
            vec2 aff = vPsxTerrainAffine.xy * invW;
            satUv = mix(vMapUv, aff, 0.45);
          }
          vec4 sampledDiffuseColor = texture2D( map, satUv );
          vec3 grime = texture2D( uGrimeMap, vTerrainWorldPos.xz * 0.045 ).rgb;
          vec3 grimeMicro = texture2D( uGrimeMap, vTerrainWorldPos.xz * 0.22 ).rgb;
          vec3 detail = clamp(grime * grimeMicro * 1.95, vec3(0.55), vec3(1.28));
          sampledDiffuseColor.rgb = max(sampledDiffuseColor.rgb * mix(vec3(1.0), detail, 0.55), vec3(0.035));

          // Side-projected cracked cliff rock on steep faces (prevents stretched satellite UVs)
          float slope = 1.0 - clamp(vTerrainWorldNormal.y, 0.0, 1.0);
          float cliffMask = smoothstep(0.14, 0.34, slope);
          if (cliffMask > 0.01) {
            vec3 nAbs = abs(vTerrainWorldNormal);
            vec2 cliffUv = (nAbs.x > nAbs.z)
              ? vTerrainWorldPos.zy * 0.032
              : vTerrainWorldPos.xy * 0.032;
            vec3 cliffCol = texture2D(uCliffMap, cliffUv).rgb;
            cliffCol *= mix(vec3(1.0), sampledDiffuseColor.rgb * 1.55 + vec3(0.18), 0.25);
            sampledDiffuseColor.rgb = mix(sampledDiffuseColor.rgb, cliffCol, cliffMask);
          }

          // Subtle moving ground cloud shadow multiply matching the sky cloud plane
          if (uCloudShadowsOn > 0.5) {
            vec2 cUv = vTerrainWorldPos.xz * uCloudShadowScale + uCloudShadowOffset;
            float cDen = texture2D(uCloudShadowTex, cUv).r;
            float cThresh = mix(0.76, 0.24, clamp(uCloudCoverage, 0.0, 1.0));
            float cMask = smoothstep(cThresh, cThresh + 0.22, cDen);
            sampledDiffuseColor.rgb *= mix(1.0, 0.80, cMask);
          }

          diffuseColor *= sampledDiffuseColor;
        #endif`,
      );
  };

  return mat;
}
