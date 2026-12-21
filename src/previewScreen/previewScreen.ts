/**
 * Preview screen overlay & orbit-camera diorama controller:
 * 1. Loading bar during bake (or instant cache load notice)
 * 2. Low-res orbit-camera diorama of the entire 5x5 world (rendered via the main
 *    WebGLRenderer + LowResTarget + PostProcessPass — zero extra GL contexts)
 * 3. Stats panel: elevation range, water %, forest %, world size, cache/OSM source
 * 4. Click-to-pick spawn point on diorama + "Enter world" button
 */

import * as THREE from 'three';
import { parseCoordinates } from '../core/geo';
import { clamp } from '../core/math';
import type { PostProcessPass } from '../style/postProcess';
import type { LowResTarget } from '../style/renderTarget';
import type { BakeProgress, WorldData } from '../worldBake/types';
import { WorldDiorama, type PickedSpawn } from './dioramaBuilder';

export interface PreviewScreenCallbacks {
  onLoadCoords: (lat: number, lon: number, forceRebake: boolean) => void;
  onEnterWorld: (world: WorldData, spawn: PickedSpawn) => void;
  onCancel?: () => void;
  onStateChange?: () => void;
}

export type PreviewPhase = 'hidden' | 'idle' | 'loading' | 'preview';

export class PreviewScreen {
  private readonly root: HTMLElement;
  private host: HTMLElement;
  private readonly cb: PreviewScreenCallbacks;
  private readonly camera: THREE.PerspectiveCamera;

  private readonly idlePanel: HTMLElement;
  private readonly loadingPanel: HTMLElement;
  private readonly progressBar: HTMLElement;
  private readonly progressText: HTMLElement;
  private readonly progressPct: HTMLElement;
  private readonly orbitHint: HTMLElement;

  private phase: PreviewPhase = 'hidden';
  private world: WorldData | null = null;
  private diorama: WorldDiorama | null = null;
  private spawn: PickedSpawn | null = null;
  private fromCache = false;

  private yaw = 0.65;
  private pitch = 0.62;
  private radius = 108;
  private dragging = false;
  private pointerMoved = false;
  private downX = 0;
  private downY = 0;
  private lastX = 0;
  private lastY = 0;
  private lastStats = { tris: 0, calls: 0 };

  constructor(host: HTMLElement, aspect: number, cb: PreviewScreenCallbacks) {
    this.host = host;
    this.cb = cb;
    this.camera = new THREE.PerspectiveCamera(44, aspect, 0.5, 420);
    this.updateOrbitCamera();

    this.root = document.createElement('div');
    this.root.className = 'pointer-events-none absolute inset-0 z-10 hidden flex-col justify-between p-2.5 font-mono text-[11px] text-[#dcd4c0]';
    host.appendChild(this.root);

    // Idle panel (shown before first bake for current coords)
    this.idlePanel = document.createElement('div');
    this.idlePanel.className = 'pointer-events-auto m-auto hidden max-w-xs border border-[#5f5848] bg-[#14120e]/92 p-3 text-center';
    const idleTitle = document.createElement('div');
    idleTitle.className = 'text-[11px] font-bold uppercase tracking-wider text-[#e8be78]';
    idleTitle.textContent = '3D Terrain Preview';
    const idleSub = document.createElement('div');
    idleSub.className = 'mt-1 text-[10px] text-[#aba28d]';
    idleSub.textContent = 'Enter coordinates or pick a preset, then click Generate Preview.';
    this.idlePanel.append(idleTitle, idleSub);

    // Loading bar panel (centered inside preview window)
    this.loadingPanel = document.createElement('div');
    this.loadingPanel.className = 'pointer-events-auto m-auto hidden w-[90%] max-w-sm border border-[#7c6138] bg-[#14120e]/95 p-3';
    const loadTitle = document.createElement('div');
    loadTitle.className = 'mb-1.5 flex items-center justify-between text-[10px] uppercase tracking-wider text-[#e8be78]';
    const loadLabel = document.createElement('span');
    loadLabel.textContent = 'Baking 5x5 world...';
    this.progressPct = document.createElement('span');
    this.progressPct.className = 'tabular-nums';
    this.progressPct.textContent = '0%';
    loadTitle.append(loadLabel, this.progressPct);

    const barTrack = document.createElement('div');
    barTrack.className = 'h-2.5 w-full border border-[#5f5848] bg-[#0b0a08]';
    this.progressBar = document.createElement('div');
    this.progressBar.className = 'h-full w-0 bg-[#d8a760] transition-[width] duration-150';
    barTrack.appendChild(this.progressBar);

    this.progressText = document.createElement('div');
    this.progressText.className = 'mt-1.5 truncate text-[10px] text-[#aba28d]';
    this.progressText.textContent = 'Checking cache...';
    this.loadingPanel.append(loadTitle, barTrack, this.progressText);

    // Bottom orbit hint inside preview window
    this.orbitHint = document.createElement('div');
    this.orbitHint.className = 'mx-auto hidden border border-[#474236] bg-[#14120e]/85 px-2 py-0.5 text-[10px] text-[#aba28d]';
    this.orbitHint.textContent = 'Drag to orbit · Scroll to zoom · Click terrain to pick spawn';

    this.root.append(this.idlePanel, this.loadingPanel, this.orbitHint);

    this.bindHostEvents(this.host);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
  }

  private bindHostEvents(el: HTMLElement): void {
    el.addEventListener('pointerdown', this.onPointerDown);
    el.addEventListener('wheel', this.onWheel, { passive: false });
  }

  private unbindHostEvents(el: HTMLElement): void {
    el.removeEventListener('pointerdown', this.onPointerDown);
    el.removeEventListener('wheel', this.onWheel);
  }

  setViewportHost(el: HTMLElement): void {
    if (this.host === el) return;
    this.unbindHostEvents(this.host);
    this.host = el;
    el.appendChild(this.root);
    this.bindHostEvents(el);
  }

  get isActive(): boolean {
    return this.phase !== 'hidden';
  }

  getPhase(): PreviewPhase {
    return this.phase;
  }

  getWorld(): WorldData | null {
    return this.world;
  }

  getSpawn(): PickedSpawn | null {
    return this.spawn;
  }

  isFromCache(): boolean {
    return this.fromCache;
  }

  getLastRenderStats(): { tris: number; calls: number } {
    return this.lastStats;
  }

  setAspect(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  showIdle(): void {
    this.phase = 'idle';
    this.root.classList.remove('hidden');
    this.root.classList.add('flex');
    this.idlePanel.classList.remove('hidden');
    this.loadingPanel.classList.add('hidden');
    this.orbitHint.classList.add('hidden');
    this.cb.onStateChange?.();
  }

  showLoading(_lat: number, _lon: number): void {
    this.phase = 'loading';
    this.root.classList.remove('hidden');
    this.root.classList.add('flex');
    this.idlePanel.classList.add('hidden');
    this.loadingPanel.classList.remove('hidden');
    this.orbitHint.classList.add('hidden');
    this.progressBar.style.width = '2%';
    this.progressPct.textContent = '0%';
    this.progressText.textContent = 'Checking IndexedDB cache...';
    this.cb.onStateChange?.();
  }

  setProgress(p: BakeProgress): void {
    const pct = Math.round(clamp(p.fraction, 0, 1) * 100);
    this.progressBar.style.width = `${Math.max(2, pct)}%`;
    this.progressPct.textContent = `${pct}%`;
    this.progressText.textContent = p.message;
  }

  showWorld(world: WorldData, fromCache: boolean): void {
    this.diorama?.dispose();
    this.world = world;
    this.fromCache = fromCache;
    this.diorama = new WorldDiorama(world);
    this.spawn = this.diorama.setSpawnWorld(
      (world.worldBounds.minX + world.worldBounds.maxX) * 0.5,
      (world.worldBounds.minZ + world.worldBounds.maxZ) * 0.5,
    );

    this.phase = 'preview';
    this.root.classList.remove('hidden');
    this.root.classList.add('flex');
    this.idlePanel.classList.add('hidden');
    this.loadingPanel.classList.add('hidden');
    this.orbitHint.classList.remove('hidden');
    this.updateOrbitCamera();
    this.cb.onStateChange?.();
  }

  clearWorld(): void {
    this.diorama?.dispose();
    this.diorama = null;
    this.world = null;
    this.spawn = null;
    this.fromCache = false;
  }

  hide(): void {
    this.phase = 'hidden';
    this.root.classList.add('hidden');
    this.root.classList.remove('flex');
    this.idlePanel.classList.add('hidden');
    this.loadingPanel.classList.add('hidden');
    this.orbitHint.classList.add('hidden');
    this.cb.onStateChange?.();
  }

  private updateOrbitCamera(): void {
    const cosP = Math.cos(this.pitch);
    const x = Math.sin(this.yaw) * cosP * this.radius;
    const y = Math.sin(this.pitch) * this.radius;
    const z = Math.cos(this.yaw) * cosP * this.radius;
    this.camera.position.set(x, y, z);
    this.camera.lookAt(0, 2, 0);
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (this.phase !== 'preview') return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, select')) return;
    this.dragging = true;
    this.pointerMoved = false;
    this.downX = this.lastX = e.clientX;
    this.downY = this.lastY = e.clientY;
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.dragging || this.phase !== 'preview') return;
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    if (Math.hypot(e.clientX - this.downX, e.clientY - this.downY) > 5) {
      this.pointerMoved = true;
    }
    this.yaw -= dx * 0.008;
    this.pitch = clamp(this.pitch + dy * 0.007, 0.22, 1.42);
    this.updateOrbitCamera();
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (!this.dragging) return;
    this.dragging = false;
    if (this.phase !== 'preview' || this.pointerMoved || !this.diorama) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, select')) return;
    const rect = this.host.getBoundingClientRect();
    const ndcX = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    const ndcY = -(((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);
    const picked = this.diorama.pickSpawn(ndcX, ndcY, this.camera);
    if (picked) {
      this.spawn = picked;
      this.cb.onStateChange?.();
    }
  };

  private readonly onWheel = (e: WheelEvent): void => {
    if (this.phase !== 'preview') return;
    e.preventDefault();
    this.radius = clamp(this.radius + e.deltaY * 0.08, 42, 185);
    this.updateOrbitCamera();
  };

  render(
    renderer: THREE.WebGLRenderer,
    lowRes: LowResTarget,
    post: PostProcessPass,
    elapsed: number,
  ): void {
    if (this.phase !== 'preview' || !this.diorama) {
      renderer.setRenderTarget(lowRes.target);
      renderer.setClearColor(0x0d0c0a, 1);
      renderer.clear();
      post.setFrameExposure(1.0);
      post.render(renderer, renderer.domElement.width, renderer.domElement.height);
      this.lastStats = { tris: 0, calls: 0 };
      return;
    }
    this.diorama.update(elapsed);
    post.setTime(elapsed);
    post.setFrameExposure(1.12);
    renderer.setRenderTarget(lowRes.target);
    renderer.clear();
    renderer.render(this.diorama.scene, this.camera);
    this.lastStats = {
      tris: renderer.info.render.triangles,
      calls: renderer.info.render.calls,
    };
    post.render(renderer, renderer.domElement.width, renderer.domElement.height);
  }

  dispose(): void {
    this.unbindHostEvents(this.host);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    this.diorama?.dispose();
    this.root.remove();
  }
}
