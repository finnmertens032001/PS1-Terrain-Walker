/**
 * Pure doorway trigger detection for isolated cave interiors.
 * ZERO Three.js or DOM imports.
 */

import type { InteriorExit, InteriorLayout } from './types';

export interface InteriorExitCheck {
  exit: InteriorExit | null;
  hint: InteriorExit | null;
}

/** Pure trigger check for interior main (at spawn z >= 0.15) and secondary exits. */
export function checkInteriorExitTrigger(
  layout: InteriorLayout,
  x: number,
  footY: number,
  z: number,
): InteriorExitCheck {
  const exit: InteriorExit | null = null;
  let hint: InteriorExit | null = null;

  for (let i = 0; i < layout.exits.length; i++) {
    const ex = layout.exits[i];
    if (ex.kind === 'main') {
      const distX = Math.abs(x - ex.position.x);
      const dy = Math.abs(footY - ex.position.y);
      if (z >= ex.position.z + 0.15 && z <= ex.position.z + 2.8 && distX <= 2.5 && dy <= 2.6) {
        return { exit: ex, hint: ex };
      }
      if (!hint && z >= ex.position.z - 5.5 && z <= ex.position.z + 2.8 && distX <= 3.6 && dy <= 3.5) {
        hint = ex;
      }
    } else {
      const dist = Math.hypot(x - ex.position.x, z - ex.position.z);
      const dy = Math.abs(footY - ex.position.y);
      if (dist <= 2.2 && dy <= 2.6) {
        return { exit: ex, hint: ex };
      }
      if (!hint && dist <= 7.0 && dy <= 3.5) {
        hint = ex;
      }
    }
  }
  return { exit, hint };
}
