/**
 * Persistent localStorage manager for player options and saved game slots.
 */

import { DEFAULT_CONFIG } from '../config';
import type {
  InternalResolutionKey,
  OptionsData,
  SaveSlotData,
  WorldGenOptions,
} from './types';

const OPTIONS_STORAGE_KEY = 'rtw-psx-options-v1';
const SAVES_STORAGE_KEY = 'rtw-psx-saves-v1';

export const RESOLUTION_MAP: Record<InternalResolutionKey, { w: number; h: number }> = {
  '320x180': { w: 320, h: 180 },
  '480x270': { w: 480, h: 270 },
  '640x360': { w: 640, h: 360 },
  '854x480': { w: 854, h: 480 },
};

export function createDefaultOptions(): OptionsData {
  return {
    internalRes: '640x360',
    vertexSnap: DEFAULT_CONFIG.ENABLE_VERTEX_SNAP,
    affineWarp: DEFAULT_CONFIG.ENABLE_AFFINE_WARP,
    ditherStrength: DEFAULT_CONFIG.DITHER_STRENGTH,
    quantizeBits: DEFAULT_CONFIG.QUANTIZE_BITS,
    fogDensity: DEFAULT_CONFIG.FOG_DENSITY,
    shadowMode: DEFAULT_CONFIG.SHADOW_MODE,
    autoQuality: DEFAULT_CONFIG.ENABLE_AUTO_QUALITY,
    audioEnabled: DEFAULT_CONFIG.ENABLE_AUDIO,
    audioVolume: DEFAULT_CONFIG.AUDIO_VOLUME,
    headBob: DEFAULT_CONFIG.ENABLE_HEAD_BOB,
    mouseSensitivity: 1.0,
    reliefScale: DEFAULT_CONFIG.ENABLE_RELIEF_BOOST ? DEFAULT_CONFIG.RELIEF_BOOST_SCALE : 1.0,
    forestDensityScale: DEFAULT_CONFIG.FOREST_DENSITY_SCALE,
    enableNaturalize: DEFAULT_CONFIG.ENABLE_NATURALIZE,
    enableOsmRoads3d: DEFAULT_CONFIG.ENABLE_OSM_ROADS_3D,
    enableOsmBuildings3d: DEFAULT_CONFIG.ENABLE_OSM_BUILDINGS_3D,
    enableTreeCollision: DEFAULT_CONFIG.ENABLE_TREE_COLLISION,
  };
}

export function createDefaultWorldGenOptions(opts?: OptionsData): WorldGenOptions {
  return {
    worldName: 'Carpathian Ridge',
    lat: DEFAULT_CONFIG.DEFAULT_LAT,
    lon: DEFAULT_CONFIG.DEFAULT_LON,
    gameMode: 'free',
    startHour: DEFAULT_CONFIG.DEFAULT_START_HOUR,
    timeScaleIndex: DEFAULT_CONFIG.DEFAULT_TIME_SCALE_INDEX,
    reliefScale: opts?.reliefScale ?? 1.0,
    forestDensityScale: opts?.forestDensityScale ?? DEFAULT_CONFIG.FOREST_DENSITY_SCALE,
    enableNaturalize: opts?.enableNaturalize ?? DEFAULT_CONFIG.ENABLE_NATURALIZE,
    enableNaturalizeFarmland: DEFAULT_CONFIG.ENABLE_NATURALIZE_FARMLAND,
    enableWaterCarving: DEFAULT_CONFIG.ENABLE_WATER_CARVING,
    enableWater3d: DEFAULT_CONFIG.ENABLE_WATER_3D,
    enableOsmRoads3d: opts?.enableOsmRoads3d ?? DEFAULT_CONFIG.ENABLE_OSM_ROADS_3D,
    enableOsmBuildings3d: opts?.enableOsmBuildings3d ?? DEFAULT_CONFIG.ENABLE_OSM_BUILDINGS_3D,
    enableTreeCollision: opts?.enableTreeCollision ?? DEFAULT_CONFIG.ENABLE_TREE_COLLISION,
    cloudCoverage: -1,
  };
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors
  }
  return null;
}

export function loadOptions(storage: Storage | null = getSafeStorage()): OptionsData {
  const defaults = createDefaultOptions();
  if (!storage) return defaults;
  try {
    const raw = storage.getItem(OPTIONS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<OptionsData>;
    return {
      ...defaults,
      ...parsed,
      internalRes:
        parsed.internalRes && parsed.internalRes in RESOLUTION_MAP
          ? parsed.internalRes
          : defaults.internalRes,
      shadowMode:
        parsed.shadowMode === 'OFF' || parsed.shadowMode === 'BLOB' || parsed.shadowMode === 'REAL'
          ? parsed.shadowMode
          : defaults.shadowMode,
    };
  } catch {
    return defaults;
  }
}

export function saveOptions(options: OptionsData, storage: Storage | null = getSafeStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(OPTIONS_STORAGE_KEY, JSON.stringify(options));
  } catch {
    // Ignore quota errors
  }
}

export function listSaves(storage: Storage | null = getSafeStorage()): SaveSlotData[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(SAVES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return (parsed as SaveSlotData[])
      .filter((s) => s && typeof s.id === 'string' && typeof s.lat === 'number' && typeof s.lon === 'number')
      .sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
  } catch {
    return [];
  }
}

export function saveGameSlot(
  slot: SaveSlotData,
  storage: Storage | null = getSafeStorage(),
): { ok: boolean; error?: string } {
  if (!storage) return { ok: false, error: 'Local storage unavailable' };
  try {
    const current = listSaves(storage);
    const idx = current.findIndex((s) => s.id === slot.id);
    if (idx >= 0) current[idx] = slot;
    else current.unshift(slot);
    storage.setItem(SAVES_STORAGE_KEY, JSON.stringify(current));
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to write save slot',
    };
  }
}

export function loadGameSlot(
  id: string,
  storage: Storage | null = getSafeStorage(),
): SaveSlotData | null {
  const saves = listSaves(storage);
  return saves.find((s) => s.id === id) ?? null;
}

export function deleteGameSlot(id: string, storage: Storage | null = getSafeStorage()): void {
  if (!storage) return;
  try {
    const next = listSaves(storage).filter((s) => s.id !== id);
    storage.setItem(SAVES_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
}

export function createSaveId(): string {
  const rand = Math.random().toString(36).slice(2, 7);
  return `save-${Date.now()}-${rand}`;
}
