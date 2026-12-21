/**
 * Style profiles and deterministic world-aware selection for all 5 natural cave varieties:
 * 'natural', 'lava_tube', 'flowstone', 'crystal', and 'wet'.
 * Pure TypeScript — zero Three.js dependencies.
 */

import type {
  InteriorPropMix,
  InteriorRockVariant,
  InteriorStyle,
  InteriorStyleContext,
} from './types';

export interface InteriorStyleProfile {
  style: InteriorStyle;
  label: string;
  /** Target room count bounds. */
  roomCountMin: number;
  roomCountMax: number;
  /** Minimum shell gap and max center spacing when placing rooms. */
  roomMinGapM: number;
  roomSpacingMaxM: number;
  /** Passage radius bounds (meters). */
  passageRadiusMin: number;
  passageRadiusMax: number;
  /** Room width bounds (meters). */
  roomWidthMin: number;
  roomWidthMax: number;
  /** Room vertical height ratio relative to horizontal radius. */
  heightRatioMin: number;
  heightRatioMax: number;
  /** Organic rock wall noise amplitude (meters). */
  noiseAmpM: number;
  /** Smooth-min blend radius between rooms and passages. */
  smoothMinK: number;
  /** Passage bend lateral amplitude factor. */
  bendFactor: number;
  /** Fog / ambient palette hex colors. */
  fogColor: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  fillColor: number;
  fillIntensity: number;
  rockTint: number;
  /** Mineral crystal / loading core accent hex color. */
  accentColor: number;
  /** Procedural rock texture variant. */
  rockVariant: InteriorRockVariant;
  /** Maximum room floor slope variance factor. */
  verticalScale: number;
  /** Per-style natural prop mix weights. */
  propMix: InteriorPropMix;
}

export const INTERIOR_STYLE_LIST: ReadonlyArray<InteriorStyle> = [
  'natural',
  'lava_tube',
  'flowstone',
  'crystal',
  'wet',
];

export const INTERIOR_STYLE_PROFILES: Record<InteriorStyle, InteriorStyleProfile> = {
  natural: {
    style: 'natural',
    label: 'Natural Cavern',
    roomCountMin: 6,
    roomCountMax: 14,
    roomMinGapM: 4.5,
    roomSpacingMaxM: 22,
    passageRadiusMin: 2.85,
    passageRadiusMax: 4.1,
    roomWidthMin: 9,
    roomWidthMax: 24,
    heightRatioMin: 0.50,
    heightRatioMax: 0.72,
    noiseAmpM: 0.62,
    smoothMinK: 2.5,
    bendFactor: 0.95,
    fogColor: 0x030406,
    hemiSky: 0x364459,
    hemiGround: 0x1f1914,
    hemiIntensity: 0.64,
    fillColor: 0x6c7c96,
    fillIntensity: 0.16,
    rockTint: 0xffffff,
    accentColor: 0x62d9ce,
    rockVariant: 'natural',
    verticalScale: 0.92,
    propMix: {
      stalactiteProb: 0.72,
      stalagmiteProb: 0.48,
      boulderProb: 0.36,
      crystalProb: 0.24,
      columnProb: 0.08,
      rimstoneProb: 0,
      mossProb: 0.05,
      dripProb: 0.1,
      violetCrystalShare: 0.1,
    },
  },
  lava_tube: {
    style: 'lava_tube',
    label: 'Lava Tube',
    roomCountMin: 3,
    roomCountMax: 6,
    roomMinGapM: 11.0,
    roomSpacingMaxM: 32,
    passageRadiusMin: 3.1,
    passageRadiusMax: 4.6,
    roomWidthMin: 12,
    roomWidthMax: 26,
    heightRatioMin: 0.52,
    heightRatioMax: 0.68,
    noiseAmpM: 0.26,
    smoothMinK: 2.8,
    bendFactor: 0.72,
    fogColor: 0x020305,
    hemiSky: 0x262f42,
    hemiGround: 0x121217,
    hemiIntensity: 0.56,
    fillColor: 0x4f6180,
    fillIntensity: 0.15,
    rockTint: 0xd8dde8,
    accentColor: 0x869cc4,
    rockVariant: 'basalt',
    verticalScale: 0.65,
    propMix: {
      stalactiteProb: 0.24,
      stalagmiteProb: 0.16,
      boulderProb: 0.85,
      crystalProb: 0.05,
      columnProb: 0,
      rimstoneProb: 0,
      mossProb: 0,
      dripProb: 0,
      violetCrystalShare: 0,
    },
  },
  flowstone: {
    style: 'flowstone',
    label: 'Flowstone Grotto',
    roomCountMin: 6,
    roomCountMax: 11,
    roomMinGapM: 4.8,
    roomSpacingMaxM: 22,
    passageRadiusMin: 2.95,
    passageRadiusMax: 4.2,
    roomWidthMin: 13,
    roomWidthMax: 26,
    heightRatioMin: 0.72,
    heightRatioMax: 0.96,
    noiseAmpM: 0.54,
    smoothMinK: 2.6,
    bendFactor: 0.82,
    fogColor: 0x060403,
    hemiSky: 0x625440,
    hemiGround: 0x2d2318,
    hemiIntensity: 0.72,
    fillColor: 0xd8bd92,
    fillIntensity: 0.20,
    rockTint: 0xf4ead8,
    accentColor: 0xe6b468,
    rockVariant: 'banded_limestone',
    verticalScale: 0.95,
    propMix: {
      stalactiteProb: 0.82,
      stalagmiteProb: 0.68,
      boulderProb: 0.22,
      crystalProb: 0.10,
      columnProb: 0.88,
      rimstoneProb: 0.76,
      mossProb: 0,
      dripProb: 0.15,
      violetCrystalShare: 0,
    },
  },
  crystal: {
    style: 'crystal',
    label: 'Crystal Geode',
    roomCountMin: 6,
    roomCountMax: 12,
    roomMinGapM: 4.5,
    roomSpacingMaxM: 20,
    passageRadiusMin: 2.85,
    passageRadiusMax: 3.75,
    roomWidthMin: 8.5,
    roomWidthMax: 16.5,
    heightRatioMin: 0.64,
    heightRatioMax: 0.88,
    noiseAmpM: 0.66,
    smoothMinK: 2.15,
    bendFactor: 0.88,
    fogColor: 0x020307,
    hemiSky: 0x2a365c,
    hemiGround: 0x101220,
    hemiIntensity: 0.52,
    fillColor: 0x6584d8,
    fillIntensity: 0.22,
    rockTint: 0xc8d0e4,
    accentColor: 0x5ff2e6,
    rockVariant: 'geode',
    verticalScale: 0.88,
    propMix: {
      stalactiteProb: 0.42,
      stalagmiteProb: 0.34,
      boulderProb: 0.24,
      crystalProb: 0.96,
      columnProb: 0.06,
      rimstoneProb: 0,
      mossProb: 0,
      dripProb: 0,
      violetCrystalShare: 0.34,
    },
  },
  wet: {
    style: 'wet',
    label: 'Flooded Cavern',
    roomCountMin: 6,
    roomCountMax: 11,
    roomMinGapM: 4.8,
    roomSpacingMaxM: 21,
    passageRadiusMin: 2.85,
    passageRadiusMax: 3.9,
    roomWidthMin: 10,
    roomWidthMax: 21,
    heightRatioMin: 0.44,
    heightRatioMax: 0.60,
    noiseAmpM: 0.55,
    smoothMinK: 2.55,
    bendFactor: 1.0,
    fogColor: 0x020504,
    hemiSky: 0x2a453f,
    hemiGround: 0x121d18,
    hemiIntensity: 0.62,
    fillColor: 0x538275,
    fillIntensity: 0.17,
    rockTint: 0xc6d6cd,
    accentColor: 0x54d6a8,
    rockVariant: 'mossy',
    verticalScale: 0.52,
    propMix: {
      stalactiteProb: 0.62,
      stalagmiteProb: 0.35,
      boulderProb: 0.28,
      crystalProb: 0.14,
      columnProb: 0.08,
      rimstoneProb: 0,
      mossProb: 0.86,
      dripProb: 0.82,
      violetCrystalShare: 0,
    },
  },
};

function hashStyleSeed(worldSeed: number, entranceId: number): number {
  let h = (worldSeed ^ Math.imul(entranceId + 1, 0x9e3779b1)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/**
 * Deterministically picks one of the 5 natural interior styles using worldSeed,
 * entranceId, and available world context (elevation, slope, regionalBiome, latitude).
 * Keeps 'natural' most common (~40%) and spreads the rest across natural varieties.
 */
export function pickInteriorStyle(
  worldSeed: number,
  entranceId: number,
  ctx?: InteriorStyleContext,
): InteriorStyle {
  // Baseline weights (sum = 100): ~40% natural, ~15% each of the 4 specialty varieties
  let wNatural = 40;
  let wLava = 15;
  let wFlowstone = 15;
  let wCrystal = 15;
  let wWet = 15;

  if (ctx) {
    const elev = ctx.elevationM;
    const slope = ctx.slopeDeg;
    const biome = ctx.regionalBiome;
    const aridity = ctx.aridity;
    const absLat = ctx.latitude !== undefined ? Math.abs(ctx.latitude) : undefined;

    if (elev !== undefined) {
      if (elev >= 600) {
        wLava += 6;
        wCrystal += 6;
        wWet -= 6;
      } else if (elev <= 320) {
        wWet += 7;
        wFlowstone += 4;
        wLava -= 4;
      }
    }

    if (slope !== undefined && slope >= 23) {
      wCrystal += 3;
      wLava += 3;
    }

    if (biome === 'arid' || biome === 'semi_arid' || (aridity !== undefined && aridity > 0.62)) {
      wWet = Math.max(5, wWet - 8);
      wLava += 5;
      wCrystal += 4;
    } else if (biome === 'temperate' || biome === 'boreal') {
      wWet += 6;
      wFlowstone += 3;
    } else if (biome === 'snow') {
      wCrystal += 5;
      wLava += 3;
      wWet = Math.max(6, wWet - 5);
    }

    if (absLat !== undefined && absLat < 30 && biome !== 'arid') {
      wFlowstone += 3;
    }
  }

  const total = wNatural + wLava + wFlowstone + wCrystal + wWet;
  const roll = (hashStyleSeed(worldSeed, entranceId) / 4294967296) * total;

  let acc = wNatural;
  if (roll < acc) return 'natural';
  acc += wLava;
  if (roll < acc) return 'lava_tube';
  acc += wFlowstone;
  if (roll < acc) return 'flowstone';
  acc += wCrystal;
  if (roll < acc) return 'crystal';
  return 'wet';
}
