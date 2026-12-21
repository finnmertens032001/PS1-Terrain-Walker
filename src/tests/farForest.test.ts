import { describe, expect, it } from 'vitest';
import {
  SPECIES_BROADLEAF,
  SPECIES_CONIFER,
  SPECIES_NONE,
  type ForestSample,
  type ForestSpeciesCode,
} from '../world/forestField';
import {
  FAR_GRID_SPACING_M,
  FAR_INST_STRIDE,
  FAR_MAX_INSTANCES,
  FAR_SUBCELL_M,
  FAR_TOTAL_MAX_INSTANCES,
  FarSubCellCache,
  XFAR_GRID_SPACING_M,
  XFAR_MAX_INSTANCES,
  XFAR_SUBCELL_M,
  generateFarSubCellInstances,
} from '../worldCells/farForest';

function makeForestSampler(density: number, species: ForestSpeciesCode, heightM = 20) {
  return (_wx: number, _wz: number): ForestSample => ({
    density,
    species,
    heightM,
    shrubDensity: 0.25,
  });
}

describe('farForest generation', () => {
  it('is deterministic and independent of call order or player position', () => {
    const sampleAt = (wx: number, wz: number): ForestSample => ({
      density: Math.sin(wx * 0.01) * 0.4 + 0.55,
      species: (Math.floor(wx / 64) + Math.floor(wz / 64)) % 2 === 0 ? SPECIES_CONIFER : SPECIES_BROADLEAF,
      heightM: 18 + Math.cos(wz * 0.02) * 5,
      shrubDensity: 0.2,
    });
    const heightAt = (wx: number, wz: number) => 500 + wx * 0.02 - wz * 0.01;

    const a = generateFarSubCellInstances({
      band: 'far',
      sx: 12,
      sz: -7,
      cellSizeM: FAR_SUBCELL_M,
      originX: -8000 + 12 * FAR_SUBCELL_M,
      originZ: -8000 - 7 * FAR_SUBCELL_M,
      spacingM: FAR_GRID_SPACING_M,
      sampleAt,
      heightAt,
    });

    // Generate unrelated sub-cells in between to simulate player moving across the world
    generateFarSubCellInstances({
      band: 'xfar',
      sx: 3,
      sz: 4,
      cellSizeM: XFAR_SUBCELL_M,
      originX: -8000 + 3 * XFAR_SUBCELL_M,
      originZ: -8000 + 4 * XFAR_SUBCELL_M,
      spacingM: XFAR_GRID_SPACING_M,
      sampleAt,
      heightAt,
    });

    const b = generateFarSubCellInstances({
      band: 'far',
      sx: 12,
      sz: -7,
      cellSizeM: FAR_SUBCELL_M,
      originX: -8000 + 12 * FAR_SUBCELL_M,
      originZ: -8000 - 7 * FAR_SUBCELL_M,
      spacingM: FAR_GRID_SPACING_M,
      sampleAt,
      heightAt,
    });

    expect(a.length).toBeGreaterThan(0);
    expect(a.length % FAR_INST_STRIDE).toBe(0);
    expect(Array.from(a)).toEqual(Array.from(b));
  });

  it('keeps every generated instance strictly inside its sub-cell bounds', () => {
    const sampleAt = makeForestSampler(0.95, SPECIES_CONIFER, 24);
    const heightAt = () => 720;

    for (const [band, cellSizeM, spacingM] of [
      ['far', FAR_SUBCELL_M, FAR_GRID_SPACING_M],
      ['xfar', XFAR_SUBCELL_M, XFAR_GRID_SPACING_M],
    ] as const) {
      const originX = -4096;
      const originZ = 2048;
      const packed = generateFarSubCellInstances({
        band,
        sx: 5,
        sz: 9,
        cellSizeM,
        originX,
        originZ,
        spacingM,
        sampleAt,
        heightAt,
      });

      expect(packed.length).toBeGreaterThan(0);
      for (let i = 0; i < packed.length; i += FAR_INST_STRIDE) {
        const wx = packed[i];
        const y = packed[i + 1];
        const wz = packed[i + 2];
        const w = packed[i + 3];
        const h = packed[i + 4];
        const sp = packed[i + 5];
        expect(wx).toBeGreaterThanOrEqual(originX);
        expect(wx).toBeLessThan(originX + cellSizeM);
        expect(wz).toBeGreaterThanOrEqual(originZ);
        expect(wz).toBeLessThan(originZ + cellSizeM);
        expect(y).toBe(720);
        expect(w).toBeGreaterThan(spacingM);
        expect(h).toBeGreaterThan(0);
        expect(sp === 0 || sp === 1).toBe(true);
      }
    }
  });

  it('respects forest exclusions (SPECIES_NONE, low density, null height)', () => {
    const originX = 0;
    const originZ = 0;

    const none = generateFarSubCellInstances({
      band: 'far',
      sx: 0,
      sz: 0,
      cellSizeM: FAR_SUBCELL_M,
      originX,
      originZ,
      spacingM: FAR_GRID_SPACING_M,
      sampleAt: makeForestSampler(0.95, SPECIES_NONE),
      heightAt: () => 500,
    });
    expect(none.length).toBe(0);

    const sparse = generateFarSubCellInstances({
      band: 'far',
      sx: 0,
      sz: 0,
      cellSizeM: FAR_SUBCELL_M,
      originX,
      originZ,
      spacingM: FAR_GRID_SPACING_M,
      sampleAt: makeForestSampler(0.05, SPECIES_CONIFER),
      heightAt: () => 500,
    });
    expect(sparse.length).toBe(0);

    const missingH = generateFarSubCellInstances({
      band: 'xfar',
      sx: 0,
      sz: 0,
      cellSizeM: XFAR_SUBCELL_M,
      originX,
      originZ,
      spacingM: XFAR_GRID_SPACING_M,
      sampleAt: makeForestSampler(0.9, SPECIES_BROADLEAF),
      heightAt: () => null,
    });
    expect(missingH.length).toBe(0);
  });

  it('enforces the 25k combined pool cap constants and LRU eviction', () => {
    expect(FAR_MAX_INSTANCES + XFAR_MAX_INSTANCES).toBe(FAR_TOTAL_MAX_INSTANCES);
    expect(FAR_TOTAL_MAX_INSTANCES).toBeLessThanOrEqual(25_000);

    const cache = new FarSubCellCache(8);
    for (let i = 0; i < 8; i++) {
      cache.set(`k${i}`, new Float32Array([i]));
    }
    expect(cache.size).toBe(8);

    // Touch k0 so it becomes most recently used; k1 should be evicted next
    expect(cache.get('k0')?.[0]).toBe(0);
    cache.set('k8', new Float32Array([8]));
    expect(cache.size).toBe(8);
    expect(cache.get('k0')?.[0]).toBe(0);
    expect(cache.get('k1')).toBeUndefined();
    expect(cache.get('k8')?.[0]).toBe(8);
  });
});
