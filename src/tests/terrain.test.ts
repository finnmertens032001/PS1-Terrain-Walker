import { describe, expect, it } from 'vitest';
import { selectLodWithHysteresis } from '../terrain/lod';
import { QualityGuard } from '../core/quality';

describe('LOD hysteresis', () => {
  it('holds current LOD inside hysteresis deadband', () => {
    expect(selectLodWithHysteresis(2900, 0, 2800, 5800, 350)).toBe(0);
    expect(selectLodWithHysteresis(3200, 0, 2800, 5800, 350)).toBe(1);
    expect(selectLodWithHysteresis(2600, 1, 2800, 5800, 350)).toBe(1);
    expect(selectLodWithHysteresis(2300, 1, 2800, 5800, 350)).toBe(0);
  });
});

describe('QualityGuard automatic fallback', () => {
  it('lowers draw distance before internal resolution after cheaper effects shed', () => {
    const guard = new QualityGuard(2, 45, 3, 'OFF', 0);
    // Step 1 sheds lifeEnabled; subsequent steps shed drawRadius then resScale
    const step = () => {
      for (let i = 0; i < 120; i++) {
        const r = guard.sample(0.035, true); // ~28.5 FPS
        if (r) return r;
      }
      return null;
    };
    const lifeDropped = step();
    expect(lifeDropped?.lifeEnabled).toBe(false);

    const dropped = step();
    expect(dropped).not.toBeNull();
    expect(dropped!.drawRadius).toBe(1);
    expect(dropped!.resScale).toBe(1.0);

    const resDropped = step();
    expect(resDropped).not.toBeNull();
    expect(resDropped!.resScale).toBeLessThan(1.0);
  });
});
