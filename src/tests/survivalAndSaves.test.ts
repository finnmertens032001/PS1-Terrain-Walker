import { describe, expect, it } from 'vitest';
import {
  createDefaultOptions,
  createDefaultWorldGenOptions,
  deleteGameSlot,
  listSaves,
  loadGameSlot,
  loadOptions,
  saveGameSlot,
  saveOptions,
} from '../game/saveManager';
import type { SaveSlotData } from '../game/types';
import { SurvivalSystem } from '../survival/survivalSystem';

function createMockStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe('saveManager', () => {
  it('saves, loads, lists, and deletes game slots cleanly', () => {
    const storage = createMockStorage();
    const opts = createDefaultWorldGenOptions();
    opts.worldName = 'Alpine Outpost';
    opts.gameMode = 'survival';

    const slot: SaveSlotData = {
      id: 'slot-1',
      worldName: 'Alpine Outpost',
      gameMode: 'survival',
      lat: 46.5775,
      lon: 7.9052,
      savedAt: 1700000000000,
      clockHour: 14.5,
      clockDateIso: '2026-06-21',
      clockScaleIndex: 3,
      player: {
        x: 12,
        y: 850,
        z: -24,
        yaw: 0.4,
        pitch: -0.05,
        flyMode: false,
        inCave: false,
        caveDepthM: 0,
      },
      worldOptions: opts,
      survival: {
        health: 18,
        hunger: 16,
        stamina: 90,
        selectedSlot: 2,
      },
    };

    const res = saveGameSlot(slot, storage);
    expect(res.ok).toBe(true);
    expect(listSaves(storage)).toHaveLength(1);

    const loaded = loadGameSlot('slot-1', storage);
    expect(loaded?.worldName).toBe('Alpine Outpost');
    expect(loaded?.gameMode).toBe('survival');
    expect(loaded?.survival?.health).toBe(18);

    deleteGameSlot('slot-1', storage);
    expect(listSaves(storage)).toHaveLength(0);
  });

  it('persists and restores player options', () => {
    const storage = createMockStorage();
    const opts = createDefaultOptions();
    opts.internalRes = '480x270';
    opts.vertexSnap = true;
    opts.mouseSensitivity = 1.6;
    saveOptions(opts, storage);

    const loaded = loadOptions(storage);
    expect(loaded.internalRes).toBe('480x270');
    expect(loaded.vertexSnap).toBe(true);
    expect(loaded.mouseSensitivity).toBe(1.6);
  });
});

describe('SurvivalSystem', () => {
  it('cycles hotbar slots cleanly and preserves vitals across export/import', () => {
    const sys = new SurvivalSystem();
    expect(sys.selectedSlot).toBe(0);
    sys.cycleHotbarSlot(-1);
    expect(sys.selectedSlot).toBe(8);
    sys.selectHotbarSlot(4);
    expect(sys.selectedSlot).toBe(4);

    sys.health = 14;
    sys.hunger = 12;
    sys.stamina = 55;
    const saved = sys.exportState();

    const restored = new SurvivalSystem();
    restored.importState(saved);
    expect(restored.health).toBe(14);
    expect(restored.hunger).toBe(12);
    expect(restored.stamina).toBe(55);
    expect(restored.selectedSlot).toBe(4);
  });
});
