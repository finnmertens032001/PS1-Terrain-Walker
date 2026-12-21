/**
 * Core game mode, world generation, options, and save/load data structures.
 */

import type { ShadowMode } from '../config';

export type GameMode = 'free' | 'survival';

export type InternalResolutionKey = '320x180' | '480x270' | '640x360' | '854x480';

export interface WorldGenOptions {
  worldName: string;
  lat: number;
  lon: number;
  gameMode: GameMode;
  startHour: number;
  timeScaleIndex: number;
  reliefScale: number;
  forestDensityScale: number;
  enableNaturalize: boolean;
  enableNaturalizeFarmland: boolean;
  enableWaterCarving: boolean;
  enableWater3d: boolean;
  enableOsmRoads3d: boolean;
  enableOsmBuildings3d: boolean;
  enableTreeCollision: boolean;
  cloudCoverage: number; // -1 = dynamic weather, 0..1 = fixed override
}

export interface OptionsData {
  internalRes: InternalResolutionKey;
  vertexSnap: boolean;
  affineWarp: boolean;
  ditherStrength: number;
  quantizeBits: number;
  fogDensity: number;
  shadowMode: ShadowMode;
  autoQuality: boolean;
  audioEnabled: boolean;
  audioVolume: number;
  headBob: boolean;
  mouseSensitivity: number; // multiplier around default 0.0022 (0.3..2.5)
  reliefScale: number;
  forestDensityScale: number;
  enableNaturalize: boolean;
  enableOsmRoads3d: boolean;
  enableOsmBuildings3d: boolean;
  enableTreeCollision: boolean;
}

export interface SurvivalSaveData {
  health: number;
  hunger: number;
  stamina: number;
  selectedSlot: number;
}

export interface SavePlayerSnapshot {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  flyMode: boolean;
  inCave: boolean;
  caveDepthM: number;
}

export interface SaveSlotData {
  id: string;
  worldName: string;
  gameMode: GameMode;
  lat: number;
  lon: number;
  savedAt: number;
  clockHour: number;
  clockDateIso: string;
  clockScaleIndex: number;
  player: SavePlayerSnapshot;
  worldOptions: WorldGenOptions;
  survival?: SurvivalSaveData;
}

export interface LocationPreset {
  name: string;
  region: string;
  lat: number;
  lon: number;
}

export const LOCATION_PRESETS: ReadonlyArray<LocationPreset> = [
  { name: 'Carpathian Ridge', region: 'Romania', lat: 46.6535098, lon: 25.0293113 },
  { name: 'Lauterbrunnen Alps', region: 'Switzerland', lat: 46.5775, lon: 7.9052 },
  { name: 'Yosemite Valley', region: 'California', lat: 37.7456, lon: -119.5936 },
  { name: 'Geirangerfjord', region: 'Norway', lat: 62.1049, lon: 7.2055 },
  { name: 'Glencoe Highlands', region: 'Scotland', lat: 56.6826, lon: -5.1023 },
  { name: 'Mount Fuji', region: 'Japan', lat: 35.3606, lon: 138.7274 },
];
