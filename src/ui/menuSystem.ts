/**
 * Main Menu, World Generator Menu (smaller 3D preview window + world options),
 * Load Game, Save Game, and Options screens in authentic PSX / early-2000s PC style.
 */

import { parseCoordinates } from '../core/geo';
import {
  createDefaultOptions,
  createDefaultWorldGenOptions,
  createSaveId,
  deleteGameSlot,
  listSaves,
} from '../game/saveManager';
import {
  LOCATION_PRESETS,
  type GameMode,
  type InternalResolutionKey,
  type OptionsData,
  type SaveSlotData,
  type WorldGenOptions,
} from '../game/types';
import type { PreviewScreen } from '../previewScreen/previewScreen';
import { TIME_SCALES } from '../world/timeOfDay';
import type { WorldData } from '../worldBake/types';
import type { PickedSpawn } from '../previewScreen/dioramaBuilder';

export type MenuScreenId = 'hidden' | 'main' | 'new_world' | 'load' | 'save' | 'options';

export interface ActiveWorldSummary {
  worldName: string;
  gameMode: GameMode;
  lat: number;
  lon: number;
  formattedTime: string;
  formattedDate: string;
}

export interface MenuSystemCallbacks {
  onResumeGame: () => void;
  onGeneratePreview: (lat: number, lon: number, forceRebake: boolean, opts: WorldGenOptions) => void;
  onEnterNewWorld: (world: WorldData, spawn: PickedSpawn, opts: WorldGenOptions) => void;
  onLoadSave: (slot: SaveSlotData) => void;
  onSaveToSlot: (id: string, name: string) => { ok: boolean; error?: string };
  onOptionsChanged: (opts: OptionsData) => void;
  onMountRendererToPreview: (previewContainer: HTMLElement | null) => void;
  getActiveWorldSummary: () => ActiveWorldSummary | null;
}

export class MenuSystem {
  private readonly root: HTMLElement;
  private readonly cb: MenuSystemCallbacks;
  private readonly preview: PreviewScreen;

  private readonly mainScreen: HTMLElement;
  private readonly newWorldScreen: HTMLElement;
  private readonly loadScreen: HTMLElement;
  private readonly saveScreen: HTMLElement;
  private readonly optionsScreen: HTMLElement;

  // Main menu refs
  private readonly resumeBtn: HTMLButtonElement;
  private readonly saveMenuBtn: HTMLButtonElement;
  private readonly mainContextEl: HTMLElement;

  // World generator refs
  private readonly previewViewportEl: HTMLElement;
  private readonly worldNameInput: HTMLInputElement;
  private readonly coordInput: HTMLInputElement;
  private readonly coordErrorEl: HTMLElement;
  private readonly freeModeBtn: HTMLButtonElement;
  private readonly survivalModeBtn: HTMLButtonElement;
  private readonly modeDescEl: HTMLElement;
  private readonly previewStatusBadge: HTMLElement;
  private readonly previewStatsEl: HTMLElement;
  private readonly previewSpawnEl: HTMLElement;
  private readonly enterWorldBtn: HTMLButtonElement;
  private readonly genPreviewBtn: HTMLButtonElement;
  private readonly rebakeBtn: HTMLButtonElement;

  // Load / Save refs
  private readonly loadListEl: HTMLElement;
  private readonly saveListEl: HTMLElement;
  private readonly saveNameInput: HTMLInputElement;
  private readonly saveSummaryEl: HTMLElement;
  private readonly saveFeedbackEl: HTMLElement;

  // Options container
  private readonly optionsBodyEl: HTMLElement;

  private screen: MenuScreenId = 'main';
  private returnToMainOrGame: 'main' | 'game' = 'main';
  private options: OptionsData;
  private worldGen: WorldGenOptions;
  private worldGenContainerEl: HTMLElement;

  constructor(
    host: HTMLElement,
    preview: PreviewScreen,
    initialOptions: OptionsData,
    cb: MenuSystemCallbacks,
  ) {
    this.preview = preview;
    this.options = { ...initialOptions };
    this.worldGen = createDefaultWorldGenOptions(this.options);
    this.cb = cb;

    this.root = document.createElement('div');
    this.root.className =
      'pointer-events-auto fixed inset-0 z-40 flex items-center justify-center bg-[#0b0a08]/92 p-4 font-mono text-[12px] text-[#dcd4c0]';
    this.root.addEventListener('keydown', (e) => e.stopPropagation());
    host.appendChild(this.root);

    // 1. MAIN MENU
    this.mainScreen = document.createElement('div');
    this.mainScreen.className =
      'flex w-full max-w-md flex-col gap-5 border-2 border-[#7c6138] bg-[#15130f]/95 p-6 shadow-2xl';

    const brandWrap = document.createElement('div');
    brandWrap.className = 'border-b border-[#3d3629] pb-4 text-center';
    const titleEl = document.createElement('h1');
    titleEl.className = 'text-xl font-bold uppercase tracking-widest text-[#e8be78]';
    titleEl.textContent = 'Real Terrain Walker';
    const subEl = document.createElement('p');
    subEl.className = 'mt-1 text-[11px] text-[#9b9380]';
    subEl.textContent = '1:1 Real-World Coordinates & Procedural Caverns';
    this.mainContextEl = document.createElement('div');
    this.mainContextEl.className = 'mt-2 hidden text-[11px] text-[#b9df92]';
    brandWrap.append(titleEl, subEl, this.mainContextEl);

    const mainBtns = document.createElement('div');
    mainBtns.className = 'flex flex-col gap-2.5';

    this.resumeBtn = this.makeMenuBtn('Resume Game', () => this.cb.onResumeGame(), true);
    this.resumeBtn.classList.add('hidden');
    const newGameBtn = this.makeMenuBtn('New Game', () => this.showScreen('new_world'), true);
    const loadGameBtn = this.makeMenuBtn('Load Game', () => this.showScreen('load'));
    this.saveMenuBtn = this.makeMenuBtn('Save Game', () => this.showScreen('save'));
    const optionsBtn = this.makeMenuBtn('Options', () => this.showScreen('options'));

    mainBtns.append(this.resumeBtn, newGameBtn, loadGameBtn, this.saveMenuBtn, optionsBtn);

    const mainFooter = document.createElement('div');
    mainFooter.className = 'border-t border-[#3d3629] pt-3 text-center text-[10px] text-[#7c7462]';
    mainFooter.textContent = 'Select New Game to generate any coordinates on Earth.';

    this.mainScreen.append(brandWrap, mainBtns, mainFooter);

    // 2. WORLD GENERATOR MENU (smaller preview window + everything else for world options)
    this.newWorldScreen = document.createElement('div');
    this.newWorldScreen.className =
      'hidden max-h-[94vh] w-full max-w-6xl flex-col gap-3 overflow-y-auto border-2 border-[#7c6138] bg-[#15130f]/98 p-4 shadow-2xl';

    const wgHeader = document.createElement('div');
    wgHeader.className = 'flex flex-wrap items-center justify-between gap-2 border-b border-[#3d3629] pb-2.5';
    const wgTitle = document.createElement('h2');
    wgTitle.className = 'text-base font-bold uppercase tracking-wider text-[#e8be78]';
    wgTitle.textContent = 'World Generator';
    const wgBackBtn = this.makeSmallBtn('Back to Menu', () => this.showScreen('main'));
    wgHeader.append(wgTitle, wgBackBtn);

    const wgColumns = document.createElement('div');
    wgColumns.className = 'grid grid-cols-1 gap-4 lg:grid-cols-[1.25fr_0.95fr]';

    // Left Column: Everything for World Options
    const optionsCol = document.createElement('div');
    optionsCol.className = 'flex flex-col gap-3';

    // Identity + Coordinates card
    const locBox = document.createElement('div');
    locBox.className = 'flex flex-col gap-2.5 border border-[#4a4335] bg-[#110f0c] p-3';

    const nameRow = document.createElement('div');
    nameRow.className = 'grid grid-cols-1 gap-2 sm:grid-cols-2';

    const nameLabel = document.createElement('label');
    nameLabel.className = 'flex flex-col gap-1';
    const nameCap = document.createElement('span');
    nameCap.className = 'text-[10px] uppercase tracking-wider text-[#b8b09c]';
    nameCap.textContent = 'World Name';
    this.worldNameInput = document.createElement('input');
    this.worldNameInput.type = 'text';
    this.worldNameInput.value = this.worldGen.worldName;
    this.worldNameInput.maxLength = 42;
    this.worldNameInput.className =
      'border border-[#544d3e] bg-[#0b0a08] px-2.5 py-1.5 text-xs text-[#f0e9d6] focus:border-[#e8be78] focus:outline-none';
    this.worldNameInput.addEventListener('input', () => {
      this.worldGen.worldName = this.worldNameInput.value.trim() || 'Untitled World';
    });
    nameLabel.append(nameCap, this.worldNameInput);

    const coordLabel = document.createElement('label');
    coordLabel.className = 'flex flex-col gap-1';
    const coordCap = document.createElement('span');
    coordCap.className = 'text-[10px] uppercase tracking-wider text-[#b8b09c]';
    coordCap.textContent = 'Coordinates (lat, lon or Google Maps URL)';
    this.coordInput = document.createElement('input');
    this.coordInput.type = 'text';
    this.coordInput.value = `${this.worldGen.lat.toFixed(6)}, ${this.worldGen.lon.toFixed(6)}`;
    this.coordInput.placeholder = 'e.g. 46.6535, 25.0293';
    this.coordInput.className =
      'border border-[#544d3e] bg-[#0b0a08] px-2.5 py-1.5 text-xs text-[#f0e9d6] focus:border-[#e8be78] focus:outline-none';
    this.coordInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.triggerPreviewBake(false);
    });
    coordLabel.append(coordCap, this.coordInput);
    nameRow.append(nameLabel, coordLabel);

    this.coordErrorEl = document.createElement('div');
    this.coordErrorEl.className = 'hidden text-[11px] text-[#e07b65]';

    // Quick location presets
    const presetRow = document.createElement('div');
    presetRow.className = 'flex flex-wrap items-center gap-1.5';
    const presetLbl = document.createElement('span');
    presetLbl.className = 'text-[10px] text-[#8d8574]';
    presetLbl.textContent = 'Presets:';
    presetRow.appendChild(presetLbl);
    for (const p of LOCATION_PRESETS) {
      const btn = this.makeSmallBtn(p.name, () => {
        this.worldGen.lat = p.lat;
        this.worldGen.lon = p.lon;
        this.worldGen.worldName = p.name;
        this.worldNameInput.value = p.name;
        this.coordInput.value = `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}`;
        this.coordErrorEl.classList.add('hidden');
        this.triggerPreviewBake(false);
      });
      presetRow.appendChild(btn);
    }

    const bakeBtnRow = document.createElement('div');
    bakeBtnRow.className = 'flex flex-wrap items-center gap-2 pt-0.5';
    this.genPreviewBtn = this.makeSmallBtn('Generate Preview', () => this.triggerPreviewBake(false), true);
    this.rebakeBtn = this.makeSmallBtn('Force Re-bake', () => this.triggerPreviewBake(true));
    bakeBtnRow.append(this.genPreviewBtn, this.rebakeBtn);

    locBox.append(nameRow, this.coordErrorEl, presetRow, bakeBtnRow);

    // Gamemode Selector card
    const modeBox = document.createElement('div');
    modeBox.className = 'flex flex-col gap-2 border border-[#4a4335] bg-[#110f0c] p-3';
    const modeCap = document.createElement('div');
    modeCap.className = 'text-[10px] uppercase tracking-wider text-[#b8b09c]';
    modeCap.textContent = 'Game Mode';

    const modeGrid = document.createElement('div');
    modeGrid.className = 'grid grid-cols-2 gap-2';

    this.freeModeBtn = document.createElement('button');
    this.freeModeBtn.type = 'button';
    this.freeModeBtn.className = 'cursor-pointer border px-3 py-2 text-left transition-colors';
    this.freeModeBtn.innerHTML =
      '<div class="text-xs font-bold uppercase tracking-wider">FREE Mode</div>' +
      '<div class="mt-0.5 text-[10px] opacity-80">Exact original HUD, free flight & debug tools</div>';
    this.freeModeBtn.addEventListener('click', () => this.setSelectedGameMode('free'));

    this.survivalModeBtn = document.createElement('button');
    this.survivalModeBtn.type = 'button';
    this.survivalModeBtn.className = 'cursor-pointer border px-3 py-2 text-left transition-colors';
    this.survivalModeBtn.innerHTML =
      '<div class="text-xs font-bold uppercase tracking-wider">Survival Mode</div>' +
      '<div class="mt-0.5 text-[10px] opacity-80">9-slot hotbar, E inventory & crafting, health & hunger</div>';
    this.survivalModeBtn.addEventListener('click', () => this.setSelectedGameMode('survival'));

    modeGrid.append(this.freeModeBtn, this.survivalModeBtn);
    this.modeDescEl = document.createElement('div');
    this.modeDescEl.className = 'text-[10px] text-[#9b9380]';
    modeBox.append(modeCap, modeGrid, this.modeDescEl);

    // Tweakable World Options container
    this.worldGenContainerEl = document.createElement('div');
    this.worldGenContainerEl.className = 'flex flex-col gap-2.5 border border-[#4a4335] bg-[#110f0c] p-3';
    this.rebuildWorldGenOptionsUi();

    optionsCol.append(locBox, modeBox, this.worldGenContainerEl);

    // Right Column: Smaller Preview Window + Stats + Enter World
    const previewCol = document.createElement('div');
    previewCol.className = 'flex flex-col gap-2.5';

    const previewCard = document.createElement('div');
    previewCard.className = 'flex flex-col gap-2 border border-[#5f5848] bg-[#110f0c] p-3';

    const pvHeader = document.createElement('div');
    pvHeader.className = 'flex items-center justify-between gap-2';
    const pvTitle = document.createElement('span');
    pvTitle.className = 'text-[11px] font-bold uppercase tracking-wider text-[#e8be78]';
    pvTitle.textContent = 'World Preview';
    this.previewStatusBadge = document.createElement('span');
    this.previewStatusBadge.className = 'border border-[#544d3e] bg-[#1d1a14] px-2 py-0.5 text-[10px] text-[#c7bfa8]';
    this.previewStatusBadge.textContent = '5x5 z13 (~17 km)';
    pvHeader.append(pvTitle, this.previewStatusBadge);

    // The smaller 16:9 preview viewport window
    this.previewViewportEl = document.createElement('div');
    this.previewViewportEl.className =
      'relative aspect-video w-full overflow-hidden border border-[#4f483b] bg-[#0a0907]';

    this.previewStatsEl = document.createElement('div');
    this.previewStatsEl.className = 'text-[11px] tabular-nums text-[#dcd4c0]';
    this.previewStatsEl.textContent = 'Generate preview to inspect elevation, water, forest, and caves.';

    this.previewSpawnEl = document.createElement('div');
    this.previewSpawnEl.className = 'text-[10px] tabular-nums text-[#9b9380]';
    this.previewSpawnEl.textContent = 'Spawn: Click anywhere on the 3D terrain preview to set spawn.';

    previewCard.append(
      pvHeader,
      this.previewViewportEl,
      this.previewStatsEl,
      this.previewSpawnEl,
    );

    const enterRow = document.createElement('div');
    enterRow.className = 'flex items-center justify-end gap-2 pt-1';
    const cancelNewBtn = this.makeSmallBtn('Cancel', () => this.showScreen('main'));
    this.enterWorldBtn = this.makeMenuBtn('Enter World', () => this.handleEnterWorldClick(), true);
    this.enterWorldBtn.className += ' flex-1 py-2.5 text-center text-xs';
    enterRow.append(cancelNewBtn, this.enterWorldBtn);

    previewCol.append(previewCard, enterRow);

    wgColumns.append(optionsCol, previewCol);
    this.newWorldScreen.append(wgHeader, wgColumns);

    // 3. LOAD GAME SCREEN
    this.loadScreen = document.createElement('div');
    this.loadScreen.className =
      'hidden max-h-[88vh] w-full max-w-2xl flex-col gap-3 border-2 border-[#7c6138] bg-[#15130f]/98 p-5 shadow-2xl';
    const loadHeader = document.createElement('div');
    loadHeader.className = 'flex items-center justify-between border-b border-[#3d3629] pb-2';
    const loadTitle = document.createElement('h2');
    loadTitle.className = 'text-base font-bold uppercase tracking-wider text-[#e8be78]';
    loadTitle.textContent = 'Load Game';
    const loadBackBtn = this.makeSmallBtn('Back', () => this.showScreen('main'));
    loadHeader.append(loadTitle, loadBackBtn);
    this.loadListEl = document.createElement('div');
    this.loadListEl.className = 'flex max-h-[60vh] flex-col gap-2 overflow-y-auto pr-1';
    this.loadScreen.append(loadHeader, this.loadListEl);

    // 4. SAVE GAME SCREEN
    this.saveScreen = document.createElement('div');
    this.saveScreen.className =
      'hidden max-h-[88vh] w-full max-w-2xl flex-col gap-3 border-2 border-[#7c6138] bg-[#15130f]/98 p-5 shadow-2xl';
    const saveHeader = document.createElement('div');
    saveHeader.className = 'flex items-center justify-between border-b border-[#3d3629] pb-2';
    const saveTitle = document.createElement('h2');
    saveTitle.className = 'text-base font-bold uppercase tracking-wider text-[#e8be78]';
    saveTitle.textContent = 'Save Game';
    const saveBackBtn = this.makeSmallBtn('Back', () => this.showScreen('main'));
    saveHeader.append(saveTitle, saveBackBtn);

    this.saveSummaryEl = document.createElement('div');
    this.saveSummaryEl.className = 'border border-[#4a4335] bg-[#110f0c] p-2.5 text-[11px] text-[#c7bfa8]';

    const newSaveRow = document.createElement('div');
    newSaveRow.className = 'flex flex-wrap items-center gap-2';
    this.saveNameInput = document.createElement('input');
    this.saveNameInput.type = 'text';
    this.saveNameInput.placeholder = 'Save slot name...';
    this.saveNameInput.className =
      'flex-1 border border-[#544d3e] bg-[#0b0a08] px-2.5 py-1.5 text-xs text-[#f0e9d6] focus:border-[#e8be78] focus:outline-none';
    const saveNewBtn = this.makeSmallBtn('Save New Slot', () => {
      const name = this.saveNameInput.value.trim() || 'Saved World';
      const res = this.cb.onSaveToSlot(createSaveId(), name);
      this.showSaveFeedback(res.ok ? `Saved "${name}"` : res.error ?? 'Save failed', res.ok);
      this.renderSaveList();
    }, true);
    newSaveRow.append(this.saveNameInput, saveNewBtn);

    this.saveFeedbackEl = document.createElement('div');
    this.saveFeedbackEl.className = 'hidden text-[11px]';

    this.saveListEl = document.createElement('div');
    this.saveListEl.className = 'flex max-h-[45vh] flex-col gap-2 overflow-y-auto pr-1';
    this.saveScreen.append(saveHeader, this.saveSummaryEl, newSaveRow, this.saveFeedbackEl, this.saveListEl);

    // 5. OPTIONS SCREEN
    this.optionsScreen = document.createElement('div');
    this.optionsScreen.className =
      'hidden max-h-[90vh] w-full max-w-3xl flex-col gap-3 border-2 border-[#7c6138] bg-[#15130f]/98 p-5 shadow-2xl';
    const optHeader = document.createElement('div');
    optHeader.className = 'flex items-center justify-between border-b border-[#3d3629] pb-2';
    const optTitle = document.createElement('h2');
    optTitle.className = 'text-base font-bold uppercase tracking-wider text-[#e8be78]';
    optTitle.textContent = 'Options';
    const optBtns = document.createElement('div');
    optBtns.className = 'flex items-center gap-2';
    const resetOptBtn = this.makeSmallBtn('Reset Defaults', () => {
      this.options = createDefaultOptions();
      this.cb.onOptionsChanged(this.options);
      this.renderOptionsUi();
    });
    const optBackBtn = this.makeSmallBtn('Back', () => this.showScreen('main'));
    optBtns.append(resetOptBtn, optBackBtn);
    optHeader.append(optTitle, optBtns);

    this.optionsBodyEl = document.createElement('div');
    this.optionsBodyEl.className = 'grid grid-cols-1 gap-3 overflow-y-auto pr-1 md:grid-cols-2';
    this.optionsScreen.append(optHeader, this.optionsBodyEl);

    this.root.append(
      this.mainScreen,
      this.newWorldScreen,
      this.loadScreen,
      this.saveScreen,
      this.optionsScreen,
    );

    this.setSelectedGameMode('free');
    this.renderOptionsUi();
    this.showScreen('main');
  }

  private makeMenuBtn(label: string, onClick: () => void, accent = false): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.className = accent
      ? 'cursor-pointer border-2 border-[#a98448] bg-[#332715] px-4 py-2.5 text-xs font-bold uppercase tracking-widest text-[#f2cf8e] hover:bg-[#46351d] active:bg-[#533f22]'
      : 'cursor-pointer border border-[#5f5848] bg-[#211d17] px-4 py-2 text-xs font-semibold uppercase tracking-widest text-[#dcd4c0] hover:bg-[#2f2a21] active:bg-[#3a3328]';
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  private makeSmallBtn(label: string, onClick: () => void, accent = false): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.className = accent
      ? 'cursor-pointer border border-[#a98448] bg-[#362916] px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-[#f2cf8e] hover:bg-[#4a381f]'
      : 'cursor-pointer border border-[#544d3e] bg-[#221f19] px-2.5 py-1 text-[10px] uppercase tracking-wider text-[#d8d0be] hover:bg-[#312c22]';
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  private setSelectedGameMode(gm: GameMode): void {
    this.worldGen.gameMode = gm;
    const isFree = gm === 'free';
    this.freeModeBtn.className = isFree
      ? 'cursor-pointer border-2 border-[#e8be78] bg-[#302515] px-3 py-2 text-left text-[#f5deb0]'
      : 'cursor-pointer border border-[#4a4335] bg-[#161410] px-3 py-2 text-left text-[#9b9380] hover:bg-[#1f1c16]';
    this.survivalModeBtn.className = !isFree
      ? 'cursor-pointer border-2 border-[#7eb86f] bg-[#1c2919] px-3 py-2 text-left text-[#daf2d0]'
      : 'cursor-pointer border border-[#4a4335] bg-[#161410] px-3 py-2 text-left text-[#9b9380] hover:bg-[#1f1c16]';
    this.modeDescEl.textContent = isFree
      ? 'FREE Mode uses the exact classic RTW-PSX HUD, flight mode [F], tile debug, and live tuning panel.'
      : 'Survival Mode features health, hunger, stamina, 9-slot hotbar, and [E] inventory & crafting.';
  }

  private rebuildWorldGenOptionsUi(): void {
    const el = this.worldGenContainerEl;
    el.innerHTML = '';

    const cap = document.createElement('div');
    cap.className = 'border-b border-[#353027] pb-1 text-[10px] uppercase tracking-wider text-[#e8be78]';
    cap.textContent = 'World Options';
    el.appendChild(cap);

    const grid = document.createElement('div');
    grid.className = 'grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2';

    // Start Time of Day
    grid.appendChild(
      this.makeSliderControl(
        'Start Time',
        0,
        24,
        0.5,
        this.worldGen.startHour,
        (v) => {
          this.worldGen.startHour = v;
        },
        (v) => {
          const hh = Math.floor(v) % 24;
          const mm = Math.round((v - Math.floor(v)) * 60);
          return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
        },
      ),
    );

    // Time Speed select
    const speedWrap = document.createElement('label');
    speedWrap.className = 'flex items-center justify-between gap-2 text-[11px]';
    const speedLbl = document.createElement('span');
    speedLbl.className = 'text-[#b8b09c]';
    speedLbl.textContent = 'Time Speed';
    const speedSel = document.createElement('select');
    speedSel.className = 'border border-[#4f483b] bg-[#0b0a08] px-2 py-1 text-[11px] text-[#e6dec9]';
    TIME_SCALES.forEach((sc, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = sc === 0 ? 'Paused (0x)' : `${sc}x`;
      if (idx === this.worldGen.timeScaleIndex) opt.selected = true;
      speedSel.appendChild(opt);
    });
    speedSel.addEventListener('change', () => {
      this.worldGen.timeScaleIndex = Number(speedSel.value);
    });
    speedWrap.append(speedLbl, speedSel);
    grid.appendChild(speedWrap);

    // Relief Scale
    grid.appendChild(
      this.makeSliderControl(
        'Relief Scale',
        1.0,
        2.5,
        0.1,
        this.worldGen.reliefScale,
        (v) => {
          this.worldGen.reliefScale = v;
        },
        (v) => `${v.toFixed(1)}x`,
      ),
    );

    // Forest Density
    grid.appendChild(
      this.makeSliderControl(
        'Forest Density',
        0.2,
        1.8,
        0.1,
        this.worldGen.forestDensityScale,
        (v) => {
          this.worldGen.forestDensityScale = v;
        },
        (v) => `${v.toFixed(1)}x`,
      ),
    );

    // Cloud Coverage
    grid.appendChild(
      this.makeSliderControl(
        'Cloud Cover',
        -0.1,
        1.0,
        0.1,
        this.worldGen.cloudCoverage < 0 ? -0.1 : this.worldGen.cloudCoverage,
        (v) => {
          this.worldGen.cloudCoverage = v < 0 ? -1 : v;
        },
        (v) => (v < 0 ? 'Auto' : `${Math.round(v * 100)}%`),
      ),
    );

    el.appendChild(grid);

    const toggles = document.createElement('div');
    toggles.className = 'grid grid-cols-1 gap-x-4 gap-y-1.5 border-t border-[#353027] pt-2 sm:grid-cols-2';
    toggles.append(
      this.makeToggleControl('Naturalize Satellite', this.worldGen.enableNaturalize, (v) => {
        this.worldGen.enableNaturalize = v;
      }),
      this.makeToggleControl('Rewild Farmland', this.worldGen.enableNaturalizeFarmland, (v) => {
        this.worldGen.enableNaturalizeFarmland = v;
      }),
      this.makeToggleControl('Carve Rivers & Lakes', this.worldGen.enableWaterCarving, (v) => {
        this.worldGen.enableWaterCarving = v;
      }),
      this.makeToggleControl('3D Water Surfaces', this.worldGen.enableWater3d, (v) => {
        this.worldGen.enableWater3d = v;
      }),
      this.makeToggleControl('3D OSM Roads', this.worldGen.enableOsmRoads3d, (v) => {
        this.worldGen.enableOsmRoads3d = v;
      }),
      this.makeToggleControl('3D OSM Buildings', this.worldGen.enableOsmBuildings3d, (v) => {
        this.worldGen.enableOsmBuildings3d = v;
      }),
      this.makeToggleControl('Tree Trunk Collision', this.worldGen.enableTreeCollision, (v) => {
        this.worldGen.enableTreeCollision = v;
      }),
    );
    el.appendChild(toggles);
  }

  private renderOptionsUi(): void {
    const el = this.optionsBodyEl;
    el.innerHTML = '';

    const videoBox = document.createElement('div');
    videoBox.className = 'flex flex-col gap-2 border border-[#4a4335] bg-[#110f0c] p-3';
    videoBox.innerHTML =
      '<div class="border-b border-[#353027] pb-1 text-[10px] font-bold uppercase tracking-wider text-[#e8be78]">Graphics & PSX</div>';

    // Internal resolution
    const resWrap = document.createElement('label');
    resWrap.className = 'flex items-center justify-between gap-2 text-[11px]';
    const resLbl = document.createElement('span');
    resLbl.className = 'text-[#b8b09c]';
    resLbl.textContent = 'Internal Resolution';
    const resSel = document.createElement('select');
    resSel.className = 'border border-[#4f483b] bg-[#0b0a08] px-2 py-1 text-[11px] text-[#e6dec9]';
    (['320x180', '480x270', '640x360', '854x480'] as InternalResolutionKey[]).forEach((k) => {
      const opt = document.createElement('option');
      opt.value = k;
      opt.textContent = k;
      if (this.options.internalRes === k) opt.selected = true;
      resSel.appendChild(opt);
    });
    resSel.addEventListener('change', () => {
      this.options.internalRes = resSel.value as InternalResolutionKey;
      this.cb.onOptionsChanged(this.options);
    });
    resWrap.append(resLbl, resSel);

    // Shadow Mode
    const shdWrap = document.createElement('label');
    shdWrap.className = 'flex items-center justify-between gap-2 text-[11px]';
    const shdLbl = document.createElement('span');
    shdLbl.className = 'text-[#b8b09c]';
    shdLbl.textContent = 'Shadow Mode';
    const shdSel = document.createElement('select');
    shdSel.className = 'border border-[#4f483b] bg-[#0b0a08] px-2 py-1 text-[11px] text-[#e6dec9]';
    (['OFF', 'BLOB', 'REAL'] as const).forEach((m) => {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = m;
      if (this.options.shadowMode === m) opt.selected = true;
      shdSel.appendChild(opt);
    });
    shdSel.addEventListener('change', () => {
      this.options.shadowMode = shdSel.value as OptionsData['shadowMode'];
      this.cb.onOptionsChanged(this.options);
    });
    shdWrap.append(shdLbl, shdSel);

    videoBox.append(
      resWrap,
      shdWrap,
      this.makeToggleControl('PS1 Vertex Snap', this.options.vertexSnap, (v) => {
        this.options.vertexSnap = v;
        this.cb.onOptionsChanged(this.options);
      }),
      this.makeToggleControl('PS1 Affine UV Warp', this.options.affineWarp, (v) => {
        this.options.affineWarp = v;
        this.cb.onOptionsChanged(this.options);
      }),
      this.makeToggleControl('Auto FPS Quality', this.options.autoQuality, (v) => {
        this.options.autoQuality = v;
        this.cb.onOptionsChanged(this.options);
      }),
      this.makeSliderControl('Dither Strength', 0, 1, 0.05, this.options.ditherStrength, (v) => {
        this.options.ditherStrength = v;
        this.cb.onOptionsChanged(this.options);
      }, (v) => `${Math.round(v * 100)}%`),
      this.makeSliderControl('Color Bits/Ch', 4, 8, 1, this.options.quantizeBits, (v) => {
        this.options.quantizeBits = v;
        this.cb.onOptionsChanged(this.options);
      }, (v) => `${v}-bit`),
      this.makeSliderControl('Fog Density', 0.3, 2.0, 0.1, this.options.fogDensity, (v) => {
        this.options.fogDensity = v;
        this.cb.onOptionsChanged(this.options);
      }, (v) => `${v.toFixed(1)}x`),
    );

    const audioCtrlBox = document.createElement('div');
    audioCtrlBox.className = 'flex flex-col gap-2 border border-[#4a4335] bg-[#110f0c] p-3';
    audioCtrlBox.innerHTML =
      '<div class="border-b border-[#353027] pb-1 text-[10px] font-bold uppercase tracking-wider text-[#e8be78]">Audio & Controls</div>';

    audioCtrlBox.append(
      this.makeToggleControl('Ambient Sound', this.options.audioEnabled, (v) => {
        this.options.audioEnabled = v;
        this.cb.onOptionsChanged(this.options);
      }),
      this.makeSliderControl('Master Volume', 0, 1, 0.05, this.options.audioVolume, (v) => {
        this.options.audioVolume = v;
        this.cb.onOptionsChanged(this.options);
      }, (v) => `${Math.round(v * 100)}%`),
      this.makeSliderControl('Mouse Sensitivity', 0.3, 2.5, 0.1, this.options.mouseSensitivity, (v) => {
        this.options.mouseSensitivity = v;
        this.cb.onOptionsChanged(this.options);
      }, (v) => `${v.toFixed(1)}x`),
      this.makeToggleControl('Walking Head Bob', this.options.headBob, (v) => {
        this.options.headBob = v;
        this.cb.onOptionsChanged(this.options);
      }),
      this.makeToggleControl('Tree Collision', this.options.enableTreeCollision, (v) => {
        this.options.enableTreeCollision = v;
        this.cb.onOptionsChanged(this.options);
      }),
      this.makeToggleControl('3D OSM Roads', this.options.enableOsmRoads3d, (v) => {
        this.options.enableOsmRoads3d = v;
        this.cb.onOptionsChanged(this.options);
      }),
      this.makeToggleControl('3D OSM Buildings', this.options.enableOsmBuildings3d, (v) => {
        this.options.enableOsmBuildings3d = v;
        this.cb.onOptionsChanged(this.options);
      }),
    );

    el.append(videoBox, audioCtrlBox);
  }

  private makeSliderControl(
    label: string,
    min: number,
    max: number,
    step: number,
    initial: number,
    onChange: (val: number) => void,
    fmt: (val: number) => string,
  ): HTMLElement {
    const row = document.createElement('label');
    row.className = 'flex items-center justify-between gap-2 text-[11px]';
    const lbl = document.createElement('span');
    lbl.className = 'text-[#b8b09c] whitespace-nowrap';
    lbl.textContent = label;
    const right = document.createElement('div');
    right.className = 'flex items-center gap-2';
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(initial);
    input.className = 'w-24 cursor-pointer accent-[#d8a760]';
    const val = document.createElement('span');
    val.className = 'w-12 text-right font-mono text-[10px] tabular-nums text-[#e6dec9]';
    val.textContent = fmt(initial);
    input.addEventListener('input', () => {
      const n = Number(input.value);
      val.textContent = fmt(n);
      onChange(n);
    });
    right.append(input, val);
    row.append(lbl, right);
    return row;
  }

  private makeToggleControl(
    label: string,
    initial: boolean,
    onChange: (val: boolean) => void,
  ): HTMLElement {
    const row = document.createElement('label');
    row.className = 'flex cursor-pointer items-center justify-between gap-2 text-[11px]';
    const lbl = document.createElement('span');
    lbl.className = 'text-[#b8b09c]';
    lbl.textContent = label;
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = initial;
    cb.className = 'cursor-pointer accent-[#d8a760]';
    cb.addEventListener('change', () => onChange(cb.checked));
    row.append(lbl, cb);
    return row;
  }

  private triggerPreviewBake(forceRebake: boolean): void {
    const parsed = parseCoordinates(this.coordInput.value);
    if (!parsed) {
      this.coordErrorEl.textContent = 'Invalid coordinates. Enter "lat, lon" or paste a Google Maps URL.';
      this.coordErrorEl.classList.remove('hidden');
      return;
    }
    this.coordErrorEl.classList.add('hidden');
    this.worldGen.lat = parsed.lat;
    this.worldGen.lon = parsed.lon;
    this.worldGen.worldName = this.worldNameInput.value.trim() || 'Untitled World';
    this.cb.onGeneratePreview(parsed.lat, parsed.lon, forceRebake, { ...this.worldGen });
  }

  private handleEnterWorldClick(): void {
    const w = this.preview.getWorld();
    const sp = this.preview.getSpawn();
    const parsed = parseCoordinates(this.coordInput.value);
    if (!parsed) {
      this.coordErrorEl.textContent = 'Invalid coordinates. Enter "lat, lon" or paste a Google Maps URL.';
      this.coordErrorEl.classList.remove('hidden');
      return;
    }
    this.worldGen.lat = parsed.lat;
    this.worldGen.lon = parsed.lon;
    this.worldGen.worldName = this.worldNameInput.value.trim() || 'Untitled World';

    // If preview is ready for these coordinates, enter immediately
    if (
      w &&
      sp &&
      this.preview.getPhase() === 'preview' &&
      Math.abs(w.center.lat - parsed.lat) < 0.0005 &&
      Math.abs(w.center.lon - parsed.lon) < 0.0005
    ) {
      this.cb.onEnterNewWorld(w, sp, { ...this.worldGen });
      return;
    }

    // Otherwise start preview bake first
    this.triggerPreviewBake(false);
  }

  syncPreviewPanel(): void {
    const phase = this.preview.getPhase();
    const w = this.preview.getWorld();
    const sp = this.preview.getSpawn();

    if (phase === 'loading') {
      this.previewStatusBadge.textContent = 'BAKING...';
      this.previewStatsEl.textContent = 'Downloading DEM, satellite imagery, and OSM features...';
      this.previewSpawnEl.textContent = 'Spawn will be ready once terrain preview finishes.';
      this.enterWorldBtn.textContent = 'Baking...';
      this.enterWorldBtn.disabled = true;
      return;
    }

    this.enterWorldBtn.disabled = false;

    if (phase === 'preview' && w) {
      const st = w.stats;
      const kmW = (w.worldBounds.widthM / 1000).toFixed(1);
      const kmD = (w.worldBounds.depthM / 1000).toFixed(1);
      const caveNote = w.caves ? ` · ${w.caves.systems.length} caves` : '';
      this.previewStatusBadge.textContent = this.preview.isFromCache()
        ? `CACHED · OSM ${st.osmTilesOk}/${w.tiles.length}`
        : `BAKED · OSM ${st.osmTilesOk}/${w.tiles.length}`;
      this.previewStatsEl.textContent =
        `Elev ${Math.round(st.minElevationM)}–${Math.round(st.maxElevationM)} m · ` +
        `Water ${(st.waterRatio * 100).toFixed(1)}% · Forest ${(st.forestRatio * 100).toFixed(1)}% · ` +
        `${kmW}×${kmD} km${caveNote}`;
      if (sp) {
        this.previewSpawnEl.textContent =
          `Spawn: ${sp.lat.toFixed(5)}, ${sp.lon.toFixed(5)} · ${Math.round(sp.wy)} m (click terrain to move)`;
      }
      this.enterWorldBtn.textContent = 'Enter World';
    } else {
      this.previewStatusBadge.textContent = '5x5 z13 (~17 km)';
      this.previewStatsEl.textContent = 'Generate preview to inspect elevation, water, forest, and caves.';
      this.previewSpawnEl.textContent = 'Spawn: Click anywhere on the 3D terrain preview to set spawn.';
      this.enterWorldBtn.textContent = 'Bake & Enter World';
    }
  }

  private renderLoadList(): void {
    const saves = listSaves();
    this.loadListEl.innerHTML = '';
    if (saves.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'border border-[#3d3629] bg-[#110f0c] p-4 text-center text-xs text-[#9b9380]';
      empty.textContent = 'No saved worlds yet. Start a New Game and use Save Game from the menu.';
      this.loadListEl.appendChild(empty);
      return;
    }
    for (const s of saves) {
      this.loadListEl.appendChild(this.makeSaveCard(s, 'load'));
    }
  }

  private renderSaveList(): void {
    const summary = this.cb.getActiveWorldSummary();
    if (summary) {
      this.saveSummaryEl.textContent =
        `Active World: ${summary.worldName} · ${summary.gameMode.toUpperCase()} Mode · ` +
        `${summary.lat.toFixed(4)}, ${summary.lon.toFixed(4)} · ${summary.formattedDate} ${summary.formattedTime}`;
      if (!this.saveNameInput.value) {
        this.saveNameInput.value = summary.worldName;
      }
    }

    const saves = listSaves();
    this.saveListEl.innerHTML = '';
    if (saves.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'border border-[#3d3629] bg-[#110f0c] p-3 text-center text-[11px] text-[#9b9380]';
      empty.textContent = 'No existing save slots. Enter a name above and click Save New Slot.';
      this.saveListEl.appendChild(empty);
      return;
    }
    for (const s of saves) {
      this.saveListEl.appendChild(this.makeSaveCard(s, 'save'));
    }
  }

  private makeSaveCard(slot: SaveSlotData, mode: 'load' | 'save'): HTMLElement {
    const card = document.createElement('div');
    card.className =
      'flex flex-wrap items-center justify-between gap-2 border border-[#4a4335] bg-[#110f0c] p-2.5';

    const info = document.createElement('div');
    info.className = 'flex flex-col gap-0.5';
    const title = document.createElement('div');
    title.className = 'text-xs font-bold text-[#e8be78]';
    title.textContent = `${slot.worldName} · ${slot.gameMode.toUpperCase()}`;
    const meta = document.createElement('div');
    meta.className = 'text-[10px] tabular-nums text-[#9b9380]';
    const dtStr = new Date(slot.savedAt).toLocaleString();
    meta.textContent =
      `${slot.lat.toFixed(4)}, ${slot.lon.toFixed(4)} · Game Time ${slot.clockDateIso} · Saved ${dtStr}`;
    info.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'flex items-center gap-1.5';
    if (mode === 'load') {
      actions.appendChild(this.makeSmallBtn('Load', () => this.cb.onLoadSave(slot), true));
    } else {
      actions.appendChild(
        this.makeSmallBtn('Overwrite', () => {
          const name = this.saveNameInput.value.trim() || slot.worldName;
          const res = this.cb.onSaveToSlot(slot.id, name);
          this.showSaveFeedback(res.ok ? `Overwrote "${name}"` : res.error ?? 'Save failed', res.ok);
          this.renderSaveList();
        }, true),
      );
    }
    actions.appendChild(
      this.makeSmallBtn('Delete', () => {
        deleteGameSlot(slot.id);
        if (mode === 'load') this.renderLoadList();
        else this.renderSaveList();
      }),
    );

    card.append(info, actions);
    return card;
  }

  private showSaveFeedback(msg: string, ok: boolean): void {
    this.saveFeedbackEl.textContent = msg;
    this.saveFeedbackEl.className = ok ? 'text-[11px] text-[#9ec48e]' : 'text-[11px] text-[#e07b65]';
  }

  getPreviewViewport(): HTMLElement {
    return this.previewViewportEl;
  }

  getCurrentScreen(): MenuScreenId {
    return this.screen;
  }

  isOpen(): boolean {
    return this.screen !== 'hidden';
  }

  showScreen(next: MenuScreenId): void {
    this.screen = next;
    const isHidden = next === 'hidden';
    this.root.classList.toggle('hidden', isHidden);
    this.root.classList.toggle('flex', !isHidden);

    this.mainScreen.classList.toggle('hidden', next !== 'main');
    this.mainScreen.classList.toggle('flex', next === 'main');

    this.newWorldScreen.classList.toggle('hidden', next !== 'new_world');
    this.newWorldScreen.classList.toggle('flex', next === 'new_world');

    this.loadScreen.classList.toggle('hidden', next !== 'load');
    this.loadScreen.classList.toggle('flex', next === 'load');

    this.saveScreen.classList.toggle('hidden', next !== 'save');
    this.saveScreen.classList.toggle('flex', next === 'save');

    this.optionsScreen.classList.toggle('hidden', next !== 'options');
    this.optionsScreen.classList.toggle('flex', next === 'options');

    const active = this.cb.getActiveWorldSummary();
    if (next === 'main') {
      this.resumeBtn.classList.toggle('hidden', !active);
      this.saveMenuBtn.disabled = !active;
      this.saveMenuBtn.classList.toggle('opacity-45', !active);
      this.saveMenuBtn.classList.toggle('cursor-not-allowed', !active);
      if (active) {
        this.mainContextEl.textContent = `Current: ${active.worldName} (${active.gameMode.toUpperCase()})`;
        this.mainContextEl.classList.remove('hidden');
      } else {
        this.mainContextEl.classList.add('hidden');
      }
      // Make background semi-transparent when paused in a world, opaque when no world active
      this.root.classList.toggle('bg-[#0b0a08]/75', Boolean(active));
      this.root.classList.toggle('bg-[#0b0a08]/95', !active);
    } else if (next === 'new_world') {
      this.root.classList.remove('bg-[#0b0a08]/75');
      this.root.classList.add('bg-[#0b0a08]/95');
      this.cb.onMountRendererToPreview(this.previewViewportEl);
      if (this.preview.getPhase() === 'hidden') {
        if (this.preview.getWorld()) {
          this.preview.showWorld(this.preview.getWorld()!, this.preview.isFromCache());
        } else {
          this.preview.showIdle();
        }
      }
      this.syncPreviewPanel();
    } else if (next === 'load') {
      this.renderLoadList();
    } else if (next === 'save') {
      this.saveFeedbackEl.className = 'hidden';
      this.renderSaveList();
    }

    if (next !== 'new_world') {
      this.cb.onMountRendererToPreview(null);
      if (this.preview.isActive) this.preview.hide();
    }
  }

  openPauseMenu(): void {
    this.returnToMainOrGame = 'game';
    if (document.pointerLockElement) document.exitPointerLock?.();
    this.showScreen('main');
  }

  dispose(): void {
    this.root.remove();
  }
}
