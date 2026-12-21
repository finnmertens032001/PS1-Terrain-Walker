/**
 * Survival Mode UI:
 * - Minecraft-style HUD: 10 hearts, 10 hunger icons, stamina bar, 9-slot hotbar, crosshair
 * - [E] Inventory & Crafting shell: empty 2x2 crafting grid + output slot, 27-slot backpack, 9-slot hotbar
 * - Death / Respawn overlay
 */

import { ESRI_ATTRIBUTION } from '../data/imagery';
import type { SurvivalSystem } from './survivalSystem';

export interface SurvivalUiCallbacks {
  onOpenMenu: () => void;
  onInventoryToggle: (open: boolean) => void;
  onRespawn: () => void;
  onExitToMainMenu: () => void;
}

function heartSvg(fillState: 'full' | 'half' | 'empty'): string {
  const left = fillState === 'empty' ? '#2c2623' : '#d93c3c';
  const right = fillState === 'full' ? '#d93c3c' : '#2c2623';
  const hi = fillState === 'empty' ? '#433b37' : '#ff8e8e';
  return `<svg width="13" height="12" viewBox="0 0 9 8" shape-rendering="crispEdges" aria-hidden="true">
    <path d="M1 0h2v1h1v1h1V1h1V0h2v1h1v3H8v1H7v1H6v1H5v1H4V7H3V6H2V5H1V4H0V1h1z" fill="#140e0d"/>
    <path d="M1 1h2v1h1v5H3V6H2V5H1V1z" fill="${left}"/>
    <path d="M6 1h2v4H7v1H6v1H5V2h1V1z" fill="${right}"/>
    <rect x="4" y="2" width="1" height="5" fill="${fillState === 'full' ? '#d93c3c' : left}"/>
    <rect x="1" y="1" width="1" height="1" fill="${hi}"/>
  </svg>`;
}

function hungerSvg(fillState: 'full' | 'half' | 'empty'): string {
  const body = fillState === 'empty' ? '#2c2623' : '#c97b36';
  const hi = fillState === 'full' ? '#f2b164' : fillState === 'half' ? '#8c5322' : '#423934';
  return `<svg width="13" height="12" viewBox="0 0 9 8" shape-rendering="crispEdges" aria-hidden="true">
    <rect x="3" y="1" width="5" height="5" fill="#140e0d"/>
    <rect x="1" y="5" width="3" height="2" fill="#140e0d"/>
    <rect x="4" y="2" width="3" height="3" fill="${body}"/>
    <rect x="5" y="2" width="2" height="2" fill="${hi}"/>
    <rect x="2" y="5" width="2" height="1" fill="${fillState === 'empty' ? '#4f4842' : '#e6dcc8'}"/>
  </svg>`;
}

export class SurvivalUi {
  private readonly root: HTMLElement;
  private readonly sys: SurvivalSystem;
  private readonly cb: SurvivalUiCallbacks;

  private readonly worldLabelEl: HTMLElement;
  private readonly coordEl: HTMLElement;
  private readonly timeEl: HTMLElement;
  private readonly toastEl: HTMLElement;
  private readonly heartsEl: HTMLElement;
  private readonly hungerEl: HTMLElement;
  private readonly staminaWrap: HTMLElement;
  private readonly staminaFill: HTMLElement;
  private readonly hotbarSlots: HTMLButtonElement[] = [];

  private readonly invModal: HTMLElement;
  private readonly modalHotbarSlots: HTMLButtonElement[] = [];
  private readonly deathOverlay: HTMLElement;

  private visible = false;
  private inventoryOpen = false;
  private lastHudSig = '';

  constructor(host: HTMLElement, sys: SurvivalSystem, cb: SurvivalUiCallbacks) {
    this.sys = sys;
    this.cb = cb;

    this.root = document.createElement('div');
    this.root.className = 'pointer-events-none fixed inset-0 z-10 hidden flex-col justify-between p-3 text-[11px] text-[#e6dec9]';
    host.appendChild(this.root);

    // Top bar
    const topBar = document.createElement('div');
    topBar.className = 'flex flex-wrap items-start justify-between gap-2';

    const topLeft = document.createElement('div');
    topLeft.className = 'pointer-events-auto flex flex-wrap items-center gap-2 border border-[#5f5848] bg-[#161410]/90 px-2.5 py-1.5';
    this.worldLabelEl = document.createElement('span');
    this.worldLabelEl.className = 'font-bold text-[#e8be78]';
    this.worldLabelEl.textContent = 'Survival';
    this.coordEl = document.createElement('span');
    this.coordEl.className = 'font-mono text-[10px] tabular-nums text-[#b8b09c]';
    this.timeEl = document.createElement('span');
    this.timeEl.className = 'font-mono text-[10px] tabular-nums text-[#f2cf8e]';
    topLeft.append(this.worldLabelEl, this.coordEl, this.timeEl);

    const topRight = document.createElement('div');
    topRight.className = 'pointer-events-auto flex items-center gap-1.5';
    const invBtn = this.makeBtn('Inventory [E]', () => this.openInventory());
    const menuBtn = this.makeBtn('Menu [Esc]', () => cb.onOpenMenu());
    topRight.append(invBtn, menuBtn);
    topBar.append(topLeft, topRight);

    // Center crosshair
    const centerWrap = document.createElement('div');
    centerWrap.className = 'flex flex-col items-center justify-center';
    const crosshair = document.createElement('div');
    crosshair.className = 'relative h-4 w-4';
    crosshair.innerHTML =
      '<div class="absolute left-1/2 top-0 h-4 w-0.5 -translate-x-1/2 bg-white/85 shadow-[0_0_2px_#000]"></div>' +
      '<div class="absolute top-1/2 left-0 h-0.5 w-4 -translate-y-1/2 bg-white/85 shadow-[0_0_2px_#000]"></div>';
    centerWrap.appendChild(crosshair);

    // Bottom Minecraft-style HUD
    const bottomWrap = document.createElement('div');
    bottomWrap.className = 'flex flex-col items-center gap-1.5';

    this.toastEl = document.createElement('div');
    this.toastEl.className = 'hidden border border-[#7c6138] bg-[#171511]/95 px-3 py-1 text-[11px] text-[#f2cf8e]';

    const statusBarWrap = document.createElement('div');
    statusBarWrap.className = 'flex w-[396px] max-w-[96vw] flex-col gap-1';

    const vitalsRow = document.createElement('div');
    vitalsRow.className = 'flex items-center justify-between gap-4';
    this.heartsEl = document.createElement('div');
    this.heartsEl.className = 'flex items-center gap-0.5';
    this.hungerEl = document.createElement('div');
    this.hungerEl.className = 'flex items-center gap-0.5';
    vitalsRow.append(this.heartsEl, this.hungerEl);

    this.staminaWrap = document.createElement('div');
    this.staminaWrap.className = 'hidden h-1 w-full border border-[#443e32] bg-[#171511]/90';
    this.staminaFill = document.createElement('div');
    this.staminaFill.className = 'h-full w-full bg-[#6eb567]';
    this.staminaWrap.appendChild(this.staminaFill);
    statusBarWrap.append(vitalsRow, this.staminaWrap);

    const hotbarRow = document.createElement('div');
    hotbarRow.className = 'pointer-events-auto flex items-center gap-1 border-2 border-[#5f5848] bg-[#161410]/95 p-1';
    for (let i = 0; i < 9; i++) {
      const slotBtn = document.createElement('button');
      slotBtn.type = 'button';
      slotBtn.className =
        'relative flex h-10 w-10 cursor-pointer items-center justify-center border border-[#474135] bg-[#242019] hover:bg-[#2f2a21]';
      slotBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.sys.selectHotbarSlot(i);
        this.renderHudNow();
      });
      this.hotbarSlots.push(slotBtn);
      hotbarRow.appendChild(slotBtn);
    }

    const footerRow = document.createElement('div');
    footerRow.className = 'flex w-full items-center justify-between gap-2 text-[10px] text-[#9b9380]';
    const controlsHint = document.createElement('span');
    controlsHint.textContent = '1-9 Hotbar · Scroll · E Inventory · Esc Menu';
    const attr = document.createElement('span');
    attr.textContent = ESRI_ATTRIBUTION;
    footerRow.append(controlsHint, attr);

    bottomWrap.append(this.toastEl, statusBarWrap, hotbarRow, footerRow);
    this.root.append(topBar, centerWrap, bottomWrap);

    // [E] Inventory & Crafting Shell Modal
    this.invModal = document.createElement('div');
    this.invModal.className =
      'pointer-events-auto fixed inset-0 z-30 hidden items-center justify-center bg-black/72 p-4 text-[11px] text-[#e6dec9]';
    this.invModal.addEventListener('click', (e) => {
      if (e.target === this.invModal) this.closeInventory();
    });
    this.invModal.addEventListener('contextmenu', (e) => e.preventDefault());

    const modalCard = document.createElement('div');
    modalCard.className =
      'flex max-h-[92vh] w-full max-w-md flex-col gap-3 overflow-y-auto border-2 border-[#7c6138] bg-[#171511] p-4 shadow-2xl';
    modalCard.addEventListener('click', (e) => e.stopPropagation());

    const modalHeader = document.createElement('div');
    modalHeader.className = 'flex items-center justify-between border-b border-[#3f392d] pb-2';
    const modalTitle = document.createElement('div');
    modalTitle.className = 'text-sm font-bold uppercase tracking-wider text-[#e8be78]';
    modalTitle.textContent = 'Inventory & Crafting';
    const closeInvBtn = this.makeBtn('Close [E]', () => this.closeInventory());
    modalHeader.append(modalTitle, closeInvBtn);

    // Empty 2x2 Crafting Grid -> Output Slot
    const craftBox = document.createElement('div');
    craftBox.className = 'flex items-center justify-between gap-4 border border-[#4a4335] bg-[#12100d] p-3';
    const craftLeft = document.createElement('div');
    craftLeft.className = 'text-[10px] uppercase tracking-wider text-[#b8b09c]';
    craftLeft.textContent = 'Crafting (2x2)';

    const craftGridWrap = document.createElement('div');
    craftGridWrap.className = 'flex items-center gap-3';
    const craftGridEl = document.createElement('div');
    craftGridEl.className = 'grid grid-cols-2 gap-1';
    for (let i = 0; i < 4; i++) {
      craftGridEl.appendChild(this.makeEmptySlotEl());
    }
    const arrowEl = document.createElement('div');
    arrowEl.className = 'px-1 font-mono text-base text-[#e8be78]';
    arrowEl.textContent = '->';
    const craftOutputEl = document.createElement('div');
    craftOutputEl.className = 'flex h-11 w-11 items-center justify-center border-2 border-[#7c6138] bg-[#242019]';
    craftGridWrap.append(craftGridEl, arrowEl, craftOutputEl);
    craftBox.append(craftLeft, craftGridWrap);

    // Empty 27-slot Backpack (9x3)
    const invLabel = document.createElement('div');
    invLabel.className = 'text-[10px] uppercase tracking-wider text-[#b8b09c]';
    invLabel.textContent = 'Backpack';
    const backpackGridEl = document.createElement('div');
    backpackGridEl.className = 'grid grid-cols-9 gap-1';
    for (let i = 0; i < 27; i++) {
      backpackGridEl.appendChild(this.makeEmptySlotEl());
    }

    // 9-slot Hotbar
    const hotbarLabel = document.createElement('div');
    hotbarLabel.className = 'text-[10px] uppercase tracking-wider text-[#e8be78]';
    hotbarLabel.textContent = 'Hotbar (1-9)';
    const modalHotbarEl = document.createElement('div');
    modalHotbarEl.className = 'grid grid-cols-9 gap-1';
    for (let i = 0; i < 9; i++) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        'relative flex h-10 w-10 cursor-pointer items-center justify-center border border-[#4f483b] bg-[#242019] hover:border-[#b89559] hover:bg-[#312a20]';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.sys.selectHotbarSlot(i);
        this.renderModalHotbar();
        this.renderHudNow();
      });
      this.modalHotbarSlots.push(btn);
      modalHotbarEl.appendChild(btn);
    }

    modalCard.append(modalHeader, craftBox, invLabel, backpackGridEl, hotbarLabel, modalHotbarEl);
    this.invModal.appendChild(modalCard);
    host.appendChild(this.invModal);

    // Death Overlay
    this.deathOverlay = document.createElement('div');
    this.deathOverlay.className =
      'pointer-events-auto fixed inset-0 z-30 hidden flex-col items-center justify-center gap-4 bg-[#260909]/82 p-6 text-center';
    const deathTitle = document.createElement('div');
    deathTitle.className = 'text-2xl font-bold uppercase tracking-widest text-[#ff8d7a]';
    deathTitle.textContent = 'You Died';
    const deathSub = document.createElement('div');
    deathSub.className = 'text-xs text-[#e6dec9]';
    deathSub.textContent = 'Your journey ended on the trail. Respawn at world origin or return to menu.';
    const deathBtns = document.createElement('div');
    deathBtns.className = 'flex items-center gap-3';
    const respawnBtn = this.makeBtn('Respawn', () => cb.onRespawn());
    respawnBtn.className += ' border-[#a98448] bg-[#362916] px-4 py-2 text-xs font-bold text-[#f2cf8e]';
    const deathMenuBtn = this.makeBtn('Main Menu', () => cb.onExitToMainMenu());
    deathMenuBtn.className += ' px-4 py-2 text-xs';
    deathBtns.append(respawnBtn, deathMenuBtn);
    this.deathOverlay.append(deathTitle, deathSub, deathBtns);
    host.appendChild(this.deathOverlay);
  }

  private makeBtn(text: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.className =
      'cursor-pointer border border-[#5f5848] bg-[#221f19] px-2.5 py-1 text-[10px] uppercase tracking-wider text-[#e6dec9] hover:bg-[#322c22]';
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  private makeEmptySlotEl(): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'flex h-10 w-10 items-center justify-center border border-[#4f483b] bg-[#242019]';
    return el;
  }

  setVisible(v: boolean): void {
    this.visible = v;
    this.root.classList.toggle('hidden', !v);
    this.root.classList.toggle('flex', v);
    if (!v) {
      this.closeInventory(true);
      this.deathOverlay.classList.add('hidden');
      this.deathOverlay.classList.remove('flex');
    } else {
      this.renderHudNow();
    }
  }

  isInventoryOpen(): boolean {
    return this.inventoryOpen;
  }

  setWorldInfo(worldName: string, lat: number, lon: number, elevM: number, timeStr: string): void {
    this.worldLabelEl.textContent = worldName;
    this.coordEl.textContent = `${lat.toFixed(4)}, ${lon.toFixed(4)} · ${Math.round(elevM)}m`;
    this.timeEl.textContent = timeStr;
  }

  openInventory(): void {
    if (!this.visible || this.sys.isDead) return;
    this.inventoryOpen = true;
    if (document.pointerLockElement) document.exitPointerLock?.();
    this.invModal.classList.remove('hidden');
    this.invModal.classList.add('flex');
    this.renderModalHotbar();
    this.cb.onInventoryToggle(true);
  }

  closeInventory(silent = false): void {
    if (!this.inventoryOpen) return;
    this.inventoryOpen = false;
    this.invModal.classList.add('hidden');
    this.invModal.classList.remove('flex');
    this.renderHudNow();
    if (!silent) this.cb.onInventoryToggle(false);
  }

  toggleInventory(): void {
    if (this.inventoryOpen) this.closeInventory();
    else this.openInventory();
  }

  private renderHotbarSlotBtn(btn: HTMLButtonElement, index: number, selected: boolean): void {
    btn.innerHTML = '';
    btn.classList.toggle('border-[#e8be78]', selected);
    btn.classList.toggle('bg-[#342c1d]', selected);
    btn.classList.toggle('border-[#474135]', !selected);
    btn.classList.toggle('bg-[#242019]', !selected);

    const badge = document.createElement('span');
    badge.className = 'pointer-events-none absolute left-0.5 top-0 text-[9px] text-[#8f8775]';
    badge.textContent = String(index + 1);
    btn.appendChild(badge);
  }

  private renderModalHotbar(): void {
    for (let i = 0; i < 9; i++) {
      this.renderHotbarSlotBtn(this.modalHotbarSlots[i], i, i === this.sys.selectedSlot);
    }
  }

  renderHudNow(): void {
    if (!this.visible) return;

    this.deathOverlay.classList.toggle('hidden', !this.sys.isDead);
    this.deathOverlay.classList.toggle('flex', this.sys.isDead);

    this.toastEl.textContent = this.sys.toastText;
    this.toastEl.classList.toggle('hidden', !this.sys.toastText);

    const sig = `${this.sys.health}:${this.sys.hunger}:${Math.round(this.sys.stamina)}:${this.sys.selectedSlot}`;
    if (sig === this.lastHudSig) return;
    this.lastHudSig = sig;

    let heartsHtml = '';
    for (let i = 0; i < 10; i++) {
      const hpVal = this.sys.health - i * 2;
      heartsHtml += heartSvg(hpVal >= 2 ? 'full' : hpVal === 1 ? 'half' : 'empty');
    }
    this.heartsEl.innerHTML = heartsHtml;

    let hungerHtml = '';
    for (let i = 0; i < 10; i++) {
      const hgVal = this.sys.hunger - i * 2;
      hungerHtml += hungerSvg(hgVal >= 2 ? 'full' : hgVal === 1 ? 'half' : 'empty');
    }
    this.hungerEl.innerHTML = hungerHtml;

    const showStam = this.sys.stamina < 99.5;
    this.staminaWrap.classList.toggle('hidden', !showStam);
    if (showStam) {
      this.staminaFill.style.width = `${Math.round(this.sys.stamina)}%`;
    }

    for (let i = 0; i < 9; i++) {
      this.renderHotbarSlotBtn(this.hotbarSlots[i], i, i === this.sys.selectedSlot);
    }
  }

  dispose(): void {
    this.root.remove();
    this.invModal.remove();
    this.deathOverlay.remove();
  }
}
