import { describe, expect, it } from 'vitest';
import { generatePropsForSystem, type CavePropKind } from '../caves';
import {
  buildInteriorCarveBundle,
  deriveInteriorSeed,
  generateInteriorLayout,
  INTERIOR_STYLE_LIST,
  INTERIOR_STYLE_PROFILES,
} from '../interiors';

const ALLOWED_NATURAL_KINDS = new Set<CavePropKind>([
  'stalactite',
  'stalagmite',
  'boulder',
  'crystal_cyan',
  'crystal_amber',
  'crystal_violet',
  'column',
  'rimstone',
  'moss',
  'drip',
]);

describe('caves props generator (Phase 4 + Stage 3)', () => {
  it('generates strictly natural per-style props deterministically across all 5 styles', () => {
    const heightAt = () => 80;
    let flowColumns = 0;
    let crystalGeodes = 0;
    let wetMossDrips = 0;
    let lavaBoulders = 0;

    for (const style of INTERIOR_STYLE_LIST) {
      const prof = INTERIOR_STYLE_PROFILES[style];
      for (let i = 0; i < 6; i++) {
        const seed = deriveInteriorSeed(424242, i, style);
        const layout = generateInteriorLayout(seed, style, i);
        const bundle = buildInteriorCarveBundle(layout);

        const opts = { propMix: prof.propMix, customSampleSolid: bundle.interiorSolid };
        const a = generatePropsForSystem(bundle.system, bundle.caveWorld, bundle.field, heightAt, opts);
        const b = generatePropsForSystem(bundle.system, bundle.caveWorld, bundle.field, heightAt, opts);
        expect(a.items.length).toBe(b.items.length);
        if (a.items.length > 0) expect(a.items[0]).toEqual(b.items[0]);

        for (const it of a.items) {
          expect(ALLOWED_NATURAL_KINDS.has(it.kind)).toBe(true);
          expect(Number.isFinite(it.x)).toBe(true);
          expect(Number.isFinite(it.y)).toBe(true);
          expect(Number.isFinite(it.z)).toBe(true);
          if (style === 'flowstone' && (it.kind === 'column' || it.kind === 'rimstone')) flowColumns++;
          if (style === 'crystal' && it.kind.startsWith('crystal_')) crystalGeodes++;
          if (style === 'wet' && (it.kind === 'moss' || it.kind === 'drip')) wetMossDrips++;
          if (style === 'lava_tube' && it.kind === 'boulder') lavaBoulders++;
        }
      }
    }

    console.log(
      `[CAVES Stage 3 Props] flowstoneColumnsOrRimstone=${flowColumns} | crystalGeodeShards=${crystalGeodes} | wetMossDrips=${wetMossDrips} | lavaBoulders=${lavaBoulders}`,
    );
    expect(flowColumns).toBeGreaterThan(0);
    expect(crystalGeodes).toBeGreaterThan(0);
    expect(wetMossDrips).toBeGreaterThan(0);
    expect(lavaBoulders).toBeGreaterThan(0);
  });
});
