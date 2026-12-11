import {
  ALL_SKIN_PART_NAMES,
  SKIN_PART_META,
  isDefaultSkinSlotOrder,
  missingRequiredSkinParts,
  normalizeSkinSlotOrder,
  type AtlasRegion,
  type RigPartName,
  type RigSlotName,
  type SkinDocument,
} from '@chatscene/shared';
import { ApiRequestError } from '../editor/api.js';
import { showConfirmDialog, showErrorDialog } from '../editor/dialogs.js';
import { HistoryStore } from '../editor/history.js';
import { uiButton } from '../ui/icons.js';
import { SkinApiClient } from './api.js';
import {
  decodeValidatedPartToCanvas,
  extractPartsFromAtlas,
  packSkinPartsToAtlas,
  pngBase64ToDataUrl,
  transformPartCanvas,
  type PartGraphicMap,
  type PartPivotMap,
} from './atlasPacker.js';
import { SkinCanvasController } from './canvasController.js';
import { SkinInspectorPanel } from './inspectorPanel.js';
import { SkinPartsPanel } from './partsPanel.js';
import { SkinManagerView } from './skinManager.js';

interface SkinSnapshot {
  doc: SkinDocument;
  partGraphics: PartGraphicMap;
}

function cloneCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, 0, 0);
  }
  return c;
}

function cloneSnapshot(s: SkinSnapshot): SkinSnapshot {
  const partGraphics: PartGraphicMap = {};
  for (const k of ALL_SKIN_PART_NAMES) {
    const c = s.partGraphics[k];
    if (c) partGraphics[k] = cloneCanvas(c);
  }
  return {
    doc: structuredClone(s.doc),
    partGraphics,
  };
}

export interface SkinStudioOptions {
  httpBase?: string;
  onNotify: (msg: string) => void;
  onVisibilityChange?: (open: boolean) => void;
  onCatalogMutated?: (skinId: string, version?: number) => void;
}

export class SkinStudioController {
  private readonly root = document.createElement('div');
  private readonly api: SkinApiClient;
  private readonly manager: SkinManagerView;

  private workspaceHost: HTMLDivElement | null = null;
  private partsPanel: SkinPartsPanel | null = null;
  private canvasCtrl: SkinCanvasController | null = null;
  private inspectorPanel: SkinInspectorPanel | null = null;

  private titleInput: HTMLInputElement | null = null;
  private saveStateEl: HTMLSpanElement | null = null;
  private undoBtn: HTMLButtonElement | null = null;
  private redoBtn: HTMLButtonElement | null = null;
  private publishBtn: HTMLButtonElement | null = null;

  private openState = false;
  private mode: 'manager' | 'editor' = 'manager';
  private editingId: string | null = null;
  private doc: SkinDocument | null = null;
  private partGraphics: PartGraphicMap = {};
  private atlasCanvas: HTMLCanvasElement | null = null;
  private atlasPngBase64: string | undefined;
  private selectedPart: RigPartName = 'head';

  private dirty = false;
  private atlasDirty = false;
  private saving = false;
  private autosaveTimer: number | null = null;
  private readonly history = new HistoryStore<SkinSnapshot>(50, cloneSnapshot);

  constructor(private readonly opts: SkinStudioOptions) {
    this.api = new SkinApiClient(opts.httpBase ?? '');
    this.root.className = 'cs-studio-root';
    this.root.style.display = 'none';
    for (const ev of ['pointerdown', 'pointerup', 'wheel', 'click', 'contextmenu']) {
      this.root.addEventListener(ev, (e) => e.stopPropagation());
    }
    document.body.appendChild(this.root);

    this.manager = new SkinManagerView({
      api: this.api,
      onEdit: (id) => void this.openSkinEditor(id),
      onBack: () => void this.close(),
      onNotify: opts.onNotify,
      onCatalogMutated: opts.onCatalogMutated,
    });

    window.addEventListener('keydown', (e) => this.handleKeyDown(e));
    window.addEventListener('beforeunload', (e) => {
      if (this.openState && this.mode === 'editor' && this.dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }

  isOpen(): boolean {
    return this.openState;
  }

  async open(): Promise<void> {
    this.openState = true;
    this.opts.onVisibilityChange?.(true);
    this.root.style.display = 'flex';
    await this.showManager();
  }

  async close(): Promise<void> {
    if (this.mode === 'editor' && this.dirty) {
      await this.flushSave(false);
    }
    this.teardownEditor();
    this.openState = false;
    this.mode = 'manager';
    this.root.style.display = 'none';
    this.opts.onVisibilityChange?.(false);
  }

  private async showManager(): Promise<void> {
    if (this.mode === 'editor' && this.dirty) {
      await this.flushSave(false);
    }
    this.teardownEditor();
    this.mode = 'manager';
    this.root.replaceChildren(this.manager.element);
    await this.manager.refresh();
  }

  private teardownEditor(): void {
    if (this.autosaveTimer !== null) {
      window.clearTimeout(this.autosaveTimer);
      this.autosaveTimer = null;
    }
    this.canvasCtrl?.destroy();
    this.canvasCtrl = null;
    this.partsPanel = null;
    this.inspectorPanel = null;
    this.workspaceHost = null;
    this.editingId = null;
    this.doc = null;
    this.partGraphics = {};
    this.atlasCanvas = null;
    this.atlasPngBase64 = undefined;
    this.dirty = false;
    this.atlasDirty = false;
  }

  private async openSkinEditor(id: string): Promise<void> {
    if (window.innerWidth < 960) {
      this.opts.onNotify('Редактор скинов доступен только на большом экране (≥ 960 px)');
      return;
    }
    try {
      const details = await this.api.getAdminSkin(id);
      const atlasUrl =
        details.draftAtlasUrl ||
        details.draft?.atlasUrl ||
        details.summary?.atlasUrl ||
        `/api/admin/skins/${encodeURIComponent(id)}/draft-atlas.png`;
      const atlasImg = await this.api.loadAtlasImage(atlasUrl, true);
      const doc = details.draft;
      const partGraphics = extractPartsFromAtlas(atlasImg, doc.parts);

      const atlasCanvas = document.createElement('canvas');
      atlasCanvas.width = atlasImg.naturalWidth || 64;
      atlasCanvas.height = atlasImg.naturalHeight || 64;
      const ctx = atlasCanvas.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(atlasImg, 0, 0);
      }

      this.teardownEditor();
      this.mode = 'editor';
      this.editingId = id;
      this.doc = doc;
      this.partGraphics = partGraphics;
      this.atlasCanvas = atlasCanvas;
      this.atlasPngBase64 = undefined;
      this.selectedPart = 'head';
      this.dirty = false;
      this.atlasDirty = false;
      this.history.reset({ doc, partGraphics });

      this.mountEditorWorkspace();
      this.syncEditorUi();
    } catch (err) {
      this.showApiErr('Не удалось открыть скин для редактирования', err);
    }
  }

  private mountEditorWorkspace(): void {
    const ws = document.createElement('div');
    ws.className = 'cs-studio-workspace';
    this.workspaceHost = ws;

    // Верхняя панель инструментов
    const topbar = document.createElement('header');
    topbar.className = 'cs-studio-topbar';

    const leftGrp = document.createElement('div');
    leftGrp.className = 'cs-studio-tb-group';
    const backBtn = uiButton('← К скинам', () => void this.showManager(), 'ghost', true);

    const titleIn = document.createElement('input');
    titleIn.type = 'text';
    titleIn.className = 'cs-input cs-studio-title-input';
    titleIn.maxLength = 64;
    titleIn.value = this.doc?.meta.name ?? '';
    titleIn.oninput = () => {
      if (!this.doc) return;
      this.doc.meta.name = titleIn.value;
      this.markDirty(false);
    };
    titleIn.onchange = () => {
      if (!this.doc) return;
      this.doc.meta.name = titleIn.value.trim() || this.doc.meta.id;
      this.commitHistory();
      this.syncEditorUi();
    };
    this.titleInput = titleIn;

    const saveEl = document.createElement('span');
    saveEl.className = 'cs-studio-save-state';
    this.saveStateEl = saveEl;
    leftGrp.append(backBtn, titleIn, saveEl);

    const midGrp = document.createElement('div');
    midGrp.className = 'cs-studio-tb-group';
    const undoBtn = uiButton('↶ Отменить', () => this.undo(), 'ghost', true);
    const redoBtn = uiButton('↷ Повторить', () => this.redo(), 'ghost', true);
    this.undoBtn = undoBtn;
    this.redoBtn = redoBtn;
    midGrp.append(undoBtn, redoBtn);

    const rightGrp = document.createElement('div');
    rightGrp.className = 'cs-studio-tb-group';
    const saveBtn = uiButton('Сохранить', () => void this.flushSave(true), 'default', true);
    const publishBtn = uiButton('Опубликовать', () => void this.publish(), 'primary', true);
    this.publishBtn = publishBtn;
    rightGrp.append(saveBtn, publishBtn);

    topbar.append(leftGrp, midGrp, rightGrp);

    // Основная 3-колоночная область
    const main = document.createElement('div');
    main.className = 'cs-studio-main';

    this.partsPanel = new SkinPartsPanel({
      onSelectPart: (part) => {
        this.selectedPart = part;
        this.syncEditorUi();
      },
      onUploadSinglePart: (part, file) => this.handleUploadSinglePart(part, file),
      onUploadBatchFiles: (items) => this.handleBatchFiles(items),
      onUploadFullAtlas: (file) => this.handleUploadFullAtlas(file),
      onCopyPartFrom: (target, source) => this.handleCopyPart(target, source),
      onClearPart: (part) => this.handleClearPart(part),
      onChangeSlotOrder: (slotOrder, commit) => this.updateSlotOrder(slotOrder, commit),
      onNotify: this.opts.onNotify,
    });

    this.canvasCtrl = new SkinCanvasController({
      onSelectPart: (part) => {
        this.selectedPart = part;
        this.syncEditorUi();
      },
      onChangePivot: (part, ax, ay, commit) => this.updateRegion(part, { ax, ay }, commit),
      onChangeRegionRect: (part, rect, commit) => this.updateRegion(part, rect, commit),
      onRepackAtlas: () => this.repackAtlas(true),
    });

    this.inspectorPanel = new SkinInspectorPanel({
      onUpdateRegion: (part, patch, commit) => this.updateRegion(part, patch, commit ?? false),
      onFlipPartX: (part) => this.flipPartX(part),
      onBakePartScale: (part) => this.bakePartScale(part),
      onCopyScaleToHeadVariants: (part) => this.copyScaleToHeadVariants(part),
      onMoveSlotDepth: (slot, delta) => this.moveSlotDepth(slot, delta),
      onUpdateSettings: (patch, commit) => this.updateSettings(patch, commit ?? false),
      onResetBuiltin: () => void this.resetBuiltinFromEditor(),
      onNotify: this.opts.onNotify,
    });

    main.append(this.partsPanel.element, this.canvasCtrl.element, this.inspectorPanel.element);
    ws.append(topbar, main);
    this.root.replaceChildren(ws);
  }

  private repackAtlas(commit: boolean): void {
    if (!this.doc) return;
    const pivots: Partial<Record<RigPartName, { ax: number; ay: number; sx?: number; sy?: number }>> = {};
    for (const k of ALL_SKIN_PART_NAMES) {
      const r = this.doc.parts[k];
      if (r) {
        pivots[k] = {
          ax: r.ax,
          ay: r.ay,
          ...(r.sx !== undefined ? { sx: r.sx } : {}),
          ...(r.sy !== undefined ? { sy: r.sy } : {}),
        };
      }
    }
    const packed = packSkinPartsToAtlas(this.partGraphics, pivots, 2);
    this.atlasCanvas = packed.atlasCanvas;
    this.atlasPngBase64 = packed.atlasPngBase64;
    this.doc.parts = packed.parts;
    this.atlasDirty = true;
    if (commit) this.commitHistory();
    else this.markDirty(true);
    this.syncEditorUi();
  }

  private async handleUploadSinglePart(part: RigPartName, file: File): Promise<void> {
    if (!this.doc) return;
    try {
      const valid = await this.api.validatePartUpload(file);
      const canvas = await decodeValidatedPartToCanvas(valid.mime, valid.dataBase64, { maxSide: 512 });
      this.partGraphics[part] = canvas;
      const meta = SKIN_PART_META[part];
      const existing = this.doc.parts[part];
      this.doc.parts[part] = {
        x: existing?.x ?? 0,
        y: existing?.y ?? 0,
        w: canvas.width,
        h: canvas.height,
        ax: existing ? Math.min(canvas.width, Math.max(0, existing.ax)) : Math.round(canvas.width * (meta.defaultPivot[0] / meta.defaultSize[0])),
        ay: existing ? Math.min(canvas.height, Math.max(0, existing.ay)) : Math.round(canvas.height * (meta.defaultPivot[1] / meta.defaultSize[1])),
      };
      this.selectedPart = part;
      this.repackAtlas(true);
      this.opts.onNotify(`Загружена деталь «${meta.label}» (${canvas.width}×${canvas.height})`);
    } catch (err) {
      this.showApiErr('Не удалось загрузить деталь', err);
    }
  }

  private async handleBatchFiles(items: Array<{ part: RigPartName; file: File }>): Promise<void> {
    if (!this.doc) return;
    let count = 0;
    for (const { part, file } of items) {
      try {
        const valid = await this.api.validatePartUpload(file);
        const canvas = await decodeValidatedPartToCanvas(valid.mime, valid.dataBase64, { maxSide: 512 });
        this.partGraphics[part] = canvas;
        const meta = SKIN_PART_META[part];
        const existing = this.doc.parts[part];
        this.doc.parts[part] = {
          x: 0,
          y: 0,
          w: canvas.width,
          h: canvas.height,
          ax: existing ? existing.ax : Math.round(canvas.width * (meta.defaultPivot[0] / meta.defaultSize[0])),
          ay: existing ? existing.ay : Math.round(canvas.height * (meta.defaultPivot[1] / meta.defaultSize[1])),
        };
        count++;
      } catch (err) {
        this.opts.onNotify(`${file.name}: ${err instanceof Error ? err.message : 'ошибка загрузки'}`);
      }
    }
    if (count > 0) {
      this.repackAtlas(true);
      this.opts.onNotify(`Загружено деталей: ${count}`);
    }
  }

  private async handleUploadFullAtlas(file: File): Promise<void> {
    if (!this.doc) return;
    try {
      const valid = await this.api.validatePartUpload(file);
      if (valid.mime !== 'image/png') {
        this.opts.onNotify('Общий атлас должен быть в формате PNG');
        return;
      }
      const img = new Image();
      img.src = pngBase64ToDataUrl(valid.dataBase64);
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, 0, 0);
      }
      this.atlasCanvas = canvas;
      this.atlasPngBase64 = valid.dataBase64;
      this.partGraphics = extractPartsFromAtlas(img, this.doc.parts);
      this.atlasDirty = true;
      this.commitHistory();
      this.syncEditorUi();
      this.opts.onNotify(`Загружен новый атлас (${canvas.width}×${canvas.height})`);
    } catch (err) {
      this.showApiErr('Не удалось загрузить atlas.png', err);
    }
  }

  private handleCopyPart(target: RigPartName, source: RigPartName): void {
    if (!this.doc) return;
    const srcCanvas = this.partGraphics[source];
    const srcRegion = this.doc.parts[source];
    if (!srcCanvas || !srcRegion) return;
    this.partGraphics[target] = cloneCanvas(srcCanvas);
    this.doc.parts[target] = { ...srcRegion };
    this.selectedPart = target;
    this.repackAtlas(true);
  }

  private handleClearPart(part: RigPartName): void {
    if (!this.doc || SKIN_PART_META[part].required) return;
    delete this.partGraphics[part];
    delete this.doc.parts[part];
    this.repackAtlas(true);
  }

  private updateRegion(part: RigPartName, patch: Partial<AtlasRegion>, commit: boolean): void {
    if (!this.doc) return;
    const cur = this.doc.parts[part];
    if (!cur) return;
    const next: AtlasRegion = { ...cur, ...patch };
    if (next.sx !== undefined && Math.abs(next.sx - 1) < 0.005) delete next.sx;
    if (next.sy !== undefined && Math.abs(next.sy - 1) < 0.005) delete next.sy;
    this.doc.parts[part] = next;
    // Если изменилась рамка (x, y, w, h) на существующем атласе — обновляем срез детали для превью.
    if (this.atlasCanvas && (patch.x !== undefined || patch.y !== undefined || patch.w !== undefined || patch.h !== undefined)) {
      const slice = document.createElement('canvas');
      slice.width = Math.max(1, next.w);
      slice.height = Math.max(1, next.h);
      const ctx = slice.getContext('2d');
      if (ctx) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(this.atlasCanvas, next.x, next.y, next.w, next.h, 0, 0, slice.width, slice.height);
        this.partGraphics[part] = slice;
      }
    }
    if (commit) this.commitHistory();
    else this.markDirty(false);
    this.syncEditorUi();
  }

  private flipPartX(part: RigPartName): void {
    if (!this.doc) return;
    const src = this.partGraphics[part];
    const cur = this.doc.parts[part];
    if (!src || !cur) return;
    this.partGraphics[part] = transformPartCanvas(src, { flipX: true });
    this.doc.parts[part] = { ...cur, ax: Math.round((cur.w - cur.ax) * 10) / 10 };
    this.repackAtlas(true);
  }

  private bakePartScale(part: RigPartName): void {
    if (!this.doc) return;
    const src = this.partGraphics[part];
    const cur = this.doc.parts[part];
    if (!src || !cur) return;
    const sx = cur.sx ?? 1;
    const sy = cur.sy ?? 1;
    if (Math.abs(sx - 1) < 0.005 && Math.abs(sy - 1) < 0.005) return;
    const nw = Math.max(1, Math.min(512, Math.round(src.width * sx)));
    const nh = Math.max(1, Math.min(512, Math.round(src.height * sy)));
    this.partGraphics[part] = transformPartCanvas(src, { width: nw, height: nh });
    const nextRegion: AtlasRegion = {
      ...cur,
      w: nw,
      h: nh,
      ax: Math.round(cur.ax * (nw / src.width) * 10) / 10,
      ay: Math.round(cur.ay * (nh / src.height) * 10) / 10,
    };
    delete nextRegion.sx;
    delete nextRegion.sy;
    this.doc.parts[part] = nextRegion;
    this.repackAtlas(true);
    this.opts.onNotify(`Масштаб детали «${SKIN_PART_META[part].label}» запечён в атлас (${nw}×${nh})`);
  }

  private copyScaleToHeadVariants(sourcePart: RigPartName): void {
    if (!this.doc) return;
    const src = this.doc.parts[sourcePart];
    if (!src) return;
    let updated = 0;
    for (const k of ALL_SKIN_PART_NAMES) {
      if (k === sourcePart || !k.startsWith('head')) continue;
      const target = this.doc.parts[k];
      if (!target) continue;
      const next: AtlasRegion = { ...target };
      if (src.sx !== undefined && Math.abs(src.sx - 1) >= 0.005) next.sx = src.sx;
      else delete next.sx;
      if (src.sy !== undefined && Math.abs(src.sy - 1) >= 0.005) next.sy = src.sy;
      else delete next.sy;
      this.doc.parts[k] = next;
      updated++;
    }
    if (updated === 0) {
      this.opts.onNotify('Других вариантов головы/эмоций в скине нет');
      return;
    }
    this.commitHistory();
    this.syncEditorUi();
    this.opts.onNotify(`Масштаб скопирован на все эмоции головы (${updated})`);
  }

  private updateSlotOrder(order: RigSlotName[], commit: boolean): void {
    if (!this.doc) return;
    const norm = normalizeSkinSlotOrder(order);
    if (isDefaultSkinSlotOrder(norm)) delete this.doc.slotOrder;
    else this.doc.slotOrder = norm;
    if (commit) this.commitHistory();
    else this.markDirty(false);
    this.syncEditorUi();
  }

  private moveSlotDepth(slot: RigSlotName, delta: 1 | -1): void {
    if (!this.doc) return;
    const order = normalizeSkinSlotOrder(this.doc.slotOrder);
    const idx = order.indexOf(slot);
    if (idx < 0) return;
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= order.length) return;
    [order[idx], order[nextIdx]] = [order[nextIdx]!, order[idx]!];
    this.updateSlotOrder(order, true);
  }

  private updateSettings(
    patch: Partial<Pick<SkinDocument, 'rigScale' | 'height'>> & {
      name?: string;
      description?: string;
      visibility?: SkinDocument['access']['visibility'];
      inDefaults?: boolean;
      twitchLogins?: string[];
    },
    commit: boolean,
  ): void {
    if (!this.doc) return;
    if (patch.name !== undefined) this.doc.meta.name = patch.name;
    if (patch.description !== undefined) this.doc.meta.description = patch.description;
    if (patch.rigScale !== undefined) this.doc.rigScale = Math.max(0.1, Math.min(2.5, patch.rigScale));
    if (patch.height !== undefined) this.doc.height = Math.max(14, Math.min(96, Math.round(patch.height)));
    if (patch.visibility !== undefined) this.doc.access.visibility = patch.visibility;
    if (patch.inDefaults !== undefined) this.doc.access.inDefaults = patch.inDefaults;
    if (patch.twitchLogins !== undefined) this.doc.access.twitchLogins = [...patch.twitchLogins];
    if (commit) this.commitHistory();
    else this.markDirty(false);
    this.syncEditorUi();
  }

  private commitHistory(): void {
    if (!this.doc) return;
    this.history.push({ doc: this.doc, partGraphics: this.partGraphics });
    this.markDirty(false);
  }

  private markDirty(atlasChanged: boolean): void {
    this.dirty = true;
    if (atlasChanged) this.atlasDirty = true;
    this.syncSaveStatus();
    if (this.autosaveTimer !== null) window.clearTimeout(this.autosaveTimer);
    this.autosaveTimer = window.setTimeout(() => {
      this.autosaveTimer = null;
      void this.flushSave(false);
    }, 2000);
  }

  private undo(): void {
    const snap = this.history.undo();
    if (!snap) return;
    this.applySnapshot(snap);
  }

  private redo(): void {
    const snap = this.history.redo();
    if (!snap) return;
    this.applySnapshot(snap);
  }

  private applySnapshot(snap: SkinSnapshot): void {
    this.doc = snap.doc;
    this.partGraphics = snap.partGraphics;
    const pivots: Partial<Record<RigPartName, { ax: number; ay: number; sx?: number; sy?: number }>> = {};
    for (const k of ALL_SKIN_PART_NAMES) {
      const r = this.doc.parts[k];
      if (r) {
        pivots[k] = {
          ax: r.ax,
          ay: r.ay,
          ...(r.sx !== undefined ? { sx: r.sx } : {}),
          ...(r.sy !== undefined ? { sy: r.sy } : {}),
        };
      }
    }
    const packed = packSkinPartsToAtlas(this.partGraphics, pivots, 2);
    this.atlasCanvas = packed.atlasCanvas;
    this.atlasPngBase64 = packed.atlasPngBase64;
    this.doc.parts = packed.parts;
    this.markDirty(true);
    this.syncEditorUi();
  }

  private syncEditorUi(): void {
    if (!this.doc) return;
    if (this.titleInput && document.activeElement !== this.titleInput) {
      this.titleInput.value = this.doc.meta.name;
    }
    if (this.undoBtn) this.undoBtn.disabled = !this.history.canUndo();
    if (this.redoBtn) this.redoBtn.disabled = !this.history.canRedo();
    const missing = missingRequiredSkinParts(this.doc);
    if (this.publishBtn) {
      this.publishBtn.title = missing.length > 0
        ? `Недостаёт обязательных деталей: ${missing.join(', ')}`
        : 'Опубликовать скин для всех игроков';
    }
    this.partsPanel?.setState(this.doc, this.partGraphics, this.selectedPart);
    this.canvasCtrl?.setState(this.doc, this.partGraphics, this.atlasCanvas, this.selectedPart);
    this.inspectorPanel?.setState(this.doc, this.selectedPart);
    this.syncSaveStatus();
  }

  private syncSaveStatus(): void {
    if (!this.saveStateEl) return;
    if (this.saving) {
      this.saveStateEl.textContent = 'Сохранение…';
      this.saveStateEl.classList.remove('is-dirty');
    } else if (this.dirty) {
      this.saveStateEl.textContent = 'Есть несохранённые правки';
      this.saveStateEl.classList.add('is-dirty');
    } else {
      this.saveStateEl.textContent = 'Черновик сохранён';
      this.saveStateEl.classList.remove('is-dirty');
    }
  }

  private async flushSave(manual: boolean): Promise<boolean> {
    if (!this.editingId || !this.doc || this.saving) return !this.dirty;
    if (this.autosaveTimer !== null) {
      window.clearTimeout(this.autosaveTimer);
      this.autosaveTimer = null;
    }
    this.saving = true;
    this.syncSaveStatus();
    try {
      const res = await this.api.saveDraft(
        this.editingId,
        this.doc,
        this.atlasDirty ? this.atlasPngBase64 : undefined,
      );
      this.doc = res.draft;
      this.dirty = false;
      this.atlasDirty = false;
      this.syncSaveStatus();
      if (manual) this.opts.onNotify('Черновик скина сохранён');
      return true;
    } catch (err) {
      if (manual) this.showApiErr('Не удалось сохранить скин', err);
      return false;
    } finally {
      this.saving = false;
      this.syncSaveStatus();
    }
  }

  private async publish(): Promise<void> {
    if (!this.editingId || !this.doc) return;
    const missing = missingRequiredSkinParts(this.doc);
    if (missing.length > 0) {
      const names = missing.map((k) => `${SKIN_PART_META[k].label} (${k})`);
      showErrorDialog(
        'Нельзя опубликовать неполный скин',
        'Загрузите обязательные части перед публикацией:',
        names,
      );
      return;
    }
    const saved = await this.flushSave(false);
    if (!saved) {
      this.opts.onNotify('Сначала исправьте ошибки сохранения черновика');
      return;
    }
    try {
      const res = await this.api.publishSkin(this.editingId);
      this.doc.meta.publishedAt = res.published.meta.publishedAt;
      this.opts.onCatalogMutated?.(this.editingId, res.version);
      this.opts.onNotify(`Скин «${res.summary.name}» опубликован`);
      this.syncEditorUi();
    } catch (err) {
      this.showApiErr('Не удалось опубликовать скин', err);
    }
  }

  private async resetBuiltinFromEditor(): Promise<void> {
    if (!this.editingId || !this.doc?.meta.isBuiltin) return;
    const ok = await showConfirmDialog(
      'Сбросить к исходному?',
      'Все изменения этого базового скина будут сброшены, а на сайте восстановится оригинальный вид.',
      'Сбросить',
      true,
    );
    if (!ok) return;
    try {
      const res = await this.api.resetBuiltinSkin(this.editingId);
      this.opts.onCatalogMutated?.(this.editingId, res.version);
      this.opts.onNotify('Базовый скин сброшен к исходному');
      await this.openSkinEditor(this.editingId);
    } catch (err) {
      this.showApiErr('Не удалось сбросить скин', err);
    }
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (!this.openState || this.mode !== 'editor') return;
    const target = e.target as HTMLElement | null;
    const editingInput = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
    const mod = e.ctrlKey || e.metaKey;

    if (mod && e.code === 'KeyS') {
      e.preventDefault();
      void this.flushSave(true);
      return;
    }
    if (editingInput) return;

    if (mod && e.code === 'KeyZ' && !e.shiftKey) {
      e.preventDefault();
      this.undo();
      return;
    }
    if (mod && ((e.code === 'KeyZ' && e.shiftKey) || e.code === 'KeyY')) {
      e.preventDefault();
      this.redo();
      return;
    }
    const step = e.shiftKey ? 5 : 1;
    if (e.key === 'ArrowLeft' && this.canvasCtrl?.nudgeSelectedPivot(-step, 0)) {
      e.preventDefault();
    } else if (e.key === 'ArrowRight' && this.canvasCtrl?.nudgeSelectedPivot(step, 0)) {
      e.preventDefault();
    } else if (e.key === 'ArrowUp' && this.canvasCtrl?.nudgeSelectedPivot(0, -step)) {
      e.preventDefault();
    } else if (e.key === 'ArrowDown' && this.canvasCtrl?.nudgeSelectedPivot(0, step)) {
      e.preventDefault();
    }
  }

  private showApiErr(title: string, err: unknown): void {
    if (err instanceof ApiRequestError) {
      showErrorDialog(title, err.message, err.details);
    } else {
      showErrorDialog(title, err instanceof Error ? err.message : 'Неизвестная ошибка');
    }
  }
}
