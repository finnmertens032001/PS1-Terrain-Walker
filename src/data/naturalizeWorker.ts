/**
 * Web Worker running pure pixel + OSM naturalization off the main thread.
 * Uses transferable ArrayBuffers so 1024x1024 tiles stay zero-copy fast.
 */

import { naturalizeSatelliteBuffer, type NaturalizeOptions, type NaturalizeResult } from './naturalize';
import type { RgbaImage } from './types';

export interface NaturalizeWorkerRequest {
  id: number;
  image: RgbaImage;
  opts: NaturalizeOptions;
}

export interface NaturalizeWorkerResponse {
  id: number;
  result?: NaturalizeResult;
  error?: string;
}

const ctx = self as unknown as {
  onmessage: ((ev: MessageEvent<NaturalizeWorkerRequest>) => void) | null;
  postMessage: (msg: NaturalizeWorkerResponse, transfer?: Transferable[]) => void;
};

ctx.onmessage = (ev: MessageEvent<NaturalizeWorkerRequest>) => {
  const { id, image, opts } = ev.data;
  try {
    const result = naturalizeSatelliteBuffer(image, opts);
    ctx.postMessage({ id, result }, [result.image.data.buffer, result.mask.buffer]);
  } catch (err) {
    ctx.postMessage({
      id,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
