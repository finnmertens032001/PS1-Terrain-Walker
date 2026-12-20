/**
 * Queued, single-flight Overpass API client with pauses, retries, and mirror fallback.
 * Ready for Phase 5/6 water, roads, and buildings. ZERO Three.js imports.
 */

import type { BuildingFeature, OsmChunkData, RoadFeature, WaterFeature } from './types';

export interface OverpassBounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

const DEFAULT_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

export function buildOverpassQuery(b: OverpassBounds): string {
  const bbox = `${b.south.toFixed(6)},${b.west.toFixed(6)},${b.north.toFixed(6)},${b.east.toFixed(6)}`;
  return (
    `[out:json][timeout:25];(` +
    `way["highway"](${bbox});` +
    `way["waterway"](${bbox});` +
    `way["natural"="water"](${bbox});` +
    `way["building"](${bbox});` +
    `);out geom;`
  );
}

interface RawOverpassElement {
  type: string;
  id: number;
  tags?: Record<string, string>;
  geometry?: Array<{ lat: number; lon: number }>;
}

export function parseOverpassJson(key: string, json: unknown): OsmChunkData {
  const roads: RoadFeature[] = [];
  const water: WaterFeature[] = [];
  const buildings: BuildingFeature[] = [];

  const elements = (json as { elements?: RawOverpassElement[] })?.elements;
  if (!Array.isArray(elements)) {
    return { key, roads, water, buildings };
  }

  for (const el of elements) {
    if (el.type !== 'way' || !el.tags || !Array.isArray(el.geometry) || el.geometry.length < 2) {
      continue;
    }
    const tags = el.tags;
    const pts = el.geometry.map((p) => ({ lat: p.lat, lon: p.lon }));

    if (tags.highway) {
      roads.push({ id: el.id, kind: tags.highway, points: pts });
    } else if (tags.natural === 'water' || tags.waterway === 'riverbank') {
      water.push({ id: el.id, kind: 'lake', isArea: true, points: pts });
    } else if (tags.waterway) {
      const kind = tags.waterway === 'river' || tags.waterway === 'canal' ? 'river' : 'stream';
      water.push({ id: el.id, kind, isArea: false, points: pts });
    } else if (tags.building && pts.length >= 4) {
      const levels = tags['building:levels'] ? Number(tags['building:levels']) : undefined;
      const heightM = tags.height ? parseFloat(tags.height) : undefined;
      buildings.push({
        id: el.id,
        levels: Number.isFinite(levels) ? levels : undefined,
        heightM: Number.isFinite(heightM) ? heightM : undefined,
        polygon: pts,
      });
    }
  }

  return { key, roads, water, buildings };
}

interface PendingOsmRequest {
  key: string;
  bounds: OverpassBounds;
  priority: number;
  resolve: (data: OsmChunkData) => void;
  reject: (err: unknown) => void;
}

export class OverpassClient {
  private readonly pauseMs: number;
  private readonly mirrors: string[];
  private readonly queue: PendingOsmRequest[] = [];
  private busy = false;
  private lastRequestAt = 0;

  constructor(pauseMs = 1800, mirrors: string[] = DEFAULT_MIRRORS) {
    this.pauseMs = pauseMs;
    this.mirrors = mirrors;
  }

  requestChunk(key: string, bounds: OverpassBounds, priority: number): Promise<OsmChunkData> {
    return new Promise<OsmChunkData>((resolve, reject) => {
      const existing = this.queue.find((q) => q.key === key);
      if (existing) {
        existing.priority = Math.min(existing.priority, priority);
        const r0 = existing.resolve;
        const j0 = existing.reject;
        existing.resolve = (d) => { r0(d); resolve(d); };
        existing.reject = (e) => { j0(e); reject(e); };
        return;
      }
      this.queue.push({ key, bounds, priority, resolve, reject });
      void this.pump();
    });
  }

  clearPending(): void {
    while (this.queue.length > 0) {
      this.queue.pop()!.reject(new Error('Overpass queue cleared'));
    }
  }

  private async pump(): Promise<void> {
    if (this.busy || this.queue.length === 0) return;
    this.busy = true;

    while (this.queue.length > 0) {
      this.queue.sort((a, b) => a.priority - b.priority);
      const req = this.queue.shift()!;
      const wait = Math.max(0, this.pauseMs - (Date.now() - this.lastRequestAt));
      if (wait > 0) {
        await new Promise((r) => setTimeout(r, wait));
      }
      this.lastRequestAt = Date.now();
      try {
        const data = await this.fetchWithMirrors(req.key, req.bounds);
        req.resolve(data);
      } catch (err) {
        req.reject(err);
      }
    }

    this.busy = false;
  }

  private async fetchWithMirrors(key: string, bounds: OverpassBounds): Promise<OsmChunkData> {
    const body = `data=${encodeURIComponent(buildOverpassQuery(bounds))}`;
    let lastErr: unknown = null;
    for (const mirror of this.mirrors) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await fetch(mirror, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body,
          });
          if (!res.ok) {
            lastErr = new Error(`Overpass HTTP ${res.status}`);
            if (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) break;
            throw lastErr;
          }
          const json: unknown = await res.json();
          return parseOverpassJson(key, json);
        } catch (err) {
          lastErr = err;
          await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        }
      }
    }
    throw lastErr ?? new Error('All Overpass mirrors failed');
  }
}
