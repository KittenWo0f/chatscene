import {
  resolveAssetRect,
  type SceneAssetInstance,
  type SceneBackground,
  type SceneDocument,
  type SceneEffect,
  type SceneEffectType,
} from '@chatscene/shared';
import {
  fitIcon,
  gridIcon,
  redoIcon,
  uiButton,
  undoIcon,
} from '../ui/icons.js';
import { ApiRequestError, SceneApiClient } from './api.js';
import {
  EditorCanvasController,
  type DropAssetPayload,
  type EditorMode,
  type ZoneSelection,
} from './canvasController.js';
import { showConfirmDialog, showErrorDialog, showHotkeysDialog } from './dialogs.js';
import { HistoryStore } from './history.js';
import { InspectorPanelView } from './inspectorPanel.js';
import { LibraryPanelView } from './libraryPanel.js';
import { openScenePreviewModal } from './preview.js';
import { SceneManagerView } from './sceneManager.js';

export interface SceneStudioOptions {
  httpBase: string;
  onNotify: (msg: string) => void;
  onVisibilityChange?: (open: boolean) => void;
}

function makeUid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function cloneDoc(doc: SceneDocument): SceneDocument {
  return JSON.parse(JSON.stringify(doc)) as SceneDocument;
}

function isInputFocused(target: EventTarget | null): boolean {
  return target instanceof HTMLElement &&
    (target.isContentEditable || target.closest('input, textarea, select') !== null);
}

export class SceneStudioController {
  private readonly api: SceneApiClient;
  private readonly root = document.createElement('div');
  private readonly manager: SceneManagerView;
  private readonly history = new HistoryStore<SceneDocument>(80);

  private openState = false;
  private view: 'manager' | 'editor' = 'manager';
  private draftDoc: SceneDocument | null = null;
  private dirty = false;
  private saving = false;
  private publishing = false;
  private saveStatusText = 'Сохранено';
  private autosaveTimer: number | null = null;

  private mode: EditorMode = 'decor';
  private gridEnabled = true;
  private snapEnabled = true;
  private selectedAssetIds: string[] = [];
  private selectedZone: ZoneSelection = null;
  private clipboard: SceneAssetInstance[] = [];

  private editorShell: HTMLDivElement | null = null;
  private topbarEl: HTMLDivElement | null = null;
  private canvas: EditorCanvasController | null = null;
  private library: LibraryPanelView | null = null;
  private inspector: InspectorPanelView | null = null;
  private ctxMenuEl: HTMLDivElement | null = null;

  constructor(private readonly opt: SceneStudioOptions) {
    this.api = new SceneApiClient(opt.httpBase);
    this.root.className = 'cs-studio-root';
    this.root.style.display = 'none';
    this.stopSceneLeakEvents(this.root);

    this.manager = new SceneManagerView({
      api: this.api,
      httpBase: opt.httpBase,
      onCloseStudio: () => void this.close(),
      onEditScene: (id) => void this.openSceneEditor(id),
      onNotify: opt.onNotify,
    });
    this.root.appendChild(this.manager.el);
    document.body.appendChild(this.root);
  }

  private stopSceneLeakEvents(el: HTMLElement): void {
    for (const ev of ['pointerdown', 'pointerup', 'click', 'wheel'] as const) {
      el.addEventListener(ev, (e) => e.stopPropagation());
    }
  }

  isOpen(): boolean {
    return this.openState;
  }

  async open(): Promise<void> {
    if (this.openState) return;
    this.openState = true;
    this.view = 'manager';
    this.root.style.display = 'flex';
    this.opt.onVisibilityChange?.(true);
    window.addEventListener('beforeunload', this.onBeforeUnload);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('pointerdown', this.onGlobalPointerDown, true);
    await this.showManager();
  }

  async close(): Promise<void> {
    if (!this.openState) return;
    if (this.view === 'editor' && this.dirty) {
      const saved = await this.saveDraftNow();
      if (!saved) {
        const leave = await showConfirmDialog(
          'Выйти без сохранения?',
          'Не удалось сохранить последние изменения черновика. Выйти из редактора?',
          'Выйти',
          true,
        );
        if (!leave) return;
      }
    }
    this.destroyEditorView();
    this.openState = false;
    this.root.style.display = 'none';
    window.removeEventListener('beforeunload', this.onBeforeUnload);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('pointerdown', this.onGlobalPointerDown, true);
    this.opt.onVisibilityChange?.(false);
  }

  private readonly onBeforeUnload = (e: BeforeUnloadEvent): void => {
    if (this.openState && this.view === 'editor' && this.dirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  };

  private readonly onGlobalPointerDown = (e: PointerEvent): void => {
    if (this.ctxMenuEl && e.target instanceof Node && !this.ctxMenuEl.contains(e.target)) {
      this.closeContextMenu();
    }
  };

  private closeContextMenu(): void {
    if (this.ctxMenuEl) {
      this.ctxMenuEl.remove();
      this.ctxMenuEl = null;
    }
  }

  private async showManager(): Promise<void> {
    this.destroyEditorView();
    this.view = 'manager';
    this.manager.el.style.display = 'flex';
    await this.manager.refresh();
  }

  private destroyEditorView(): void {
    if (this.autosaveTimer !== null) {
      window.clearTimeout(this.autosaveTimer);
      this.autosaveTimer = null;
    }
    this.closeContextMenu();
    this.canvas?.destroy();
    this.canvas = null;
    this.library = null;
    this.inspector = null;
    this.topbarEl = null;
    this.editorShell?.remove();
    this.editorShell = null;
    this.draftDoc = null;
    this.dirty = false;
    this.selectedAssetIds = [];
    this.selectedZone = null;
  }

  private async openSceneEditor(sceneId: string): Promise<void> {
    if (window.innerWidth < 960) {
      this.opt.onNotify('Редактор холста доступен только на большом экране (от 960 px)');
      return;
    }
    try {
      const res = await this.api.getAdminScene(sceneId);
      if (res.isBuiltin) {
        this.opt.onNotify('Базовую сцену нельзя редактировать — сначала создайте её копию');
        return;
      }

      this.manager.el.style.display = 'none';
      this.view = 'editor';
      this.draftDoc = cloneDoc(res.draft);
      this.history.reset(this.draftDoc);
      this.dirty = false;
      this.saveStatusText = 'Сохранено';
      this.mode = 'decor';
      this.selectedAssetIds = [];
      this.selectedZone = null;

      await this.mountEditorShell();
      await this.library?.loadCustomAssets();
    } catch (err) {
      showErrorDialog('Не удалось открыть сцену', err instanceof Error ? err.message : 'Ошибка загрузки');
    }
  }

  private async mountEditorShell(): Promise<void> {
    const shell = document.createElement('div');
    shell.className = 'cs-studio-workspace';
    this.editorShell = shell;

    const topbar = document.createElement('div');
    topbar.className = 'cs-studio-topbar';
    this.topbarEl = topbar;

    const mainArea = document.createElement('div');
    mainArea.className = 'cs-studio-main';

    const canvasHost = document.createElement('div');
    canvasHost.className = 'cs-studio-canvas-host';

    this.library = new LibraryPanelView({
      api: this.api,
      httpBase: this.opt.httpBase,
      getDoc: () => this.draftDoc,
      getSelectedAssetIds: () => this.selectedAssetIds,
      onAddAsset: (payload) => {
        if (!this.draftDoc) return;
        this.addAssetFromPayload(payload, Math.round(this.draftDoc.settings.width / 2), Math.round(this.draftDoc.settings.height / 2));
      },
      onSetBackground: (bg, commit) => this.updateBackground(bg, commit),
      onAddEffect: (type, target, assetId) => this.addEffect(type, target, assetId),
      onUpdateEffects: (effects, commit) => this.patchDoc((d) => { d.effects = effects; }, commit),
      onNotify: this.opt.onNotify,
    });

    this.inspector = new InspectorPanelView({
      getDoc: () => this.draftDoc,
      getMode: () => this.mode,
      getSelectedAssetIds: () => this.selectedAssetIds,
      getSelectedZone: () => this.selectedZone,
      onSelectAssets: (ids) => {
        this.selectedAssetIds = ids;
        this.canvas?.setSelection(ids, this.selectedZone);
        this.inspector?.render();
        this.library?.render();
      },
      onSelectZone: (zone) => {
        this.selectedZone = zone;
        this.canvas?.setSelection(this.selectedAssetIds, zone);
        this.inspector?.render();
      },
      onPatchDoc: (mutator, commit) => this.patchDoc(mutator, commit),
      onFocusAssetInDecor: (assetId) => {
        this.mode = 'decor';
        this.selectedAssetIds = [assetId];
        this.selectedZone = null;
        this.canvas?.setMode('decor');
        this.canvas?.setSelection([assetId], null);
        this.renderTopbar();
        this.inspector?.render();
        this.library?.render();
      },
      onDuplicateSelected: () => this.duplicateSelected(),
      onDeleteSelected: () => this.deleteSelected(),
      onAlignGroup: (op) => this.alignSelected(op),
      onGroupToggle: () => this.toggleGroupSelected(),
    });

    mainArea.append(this.library.el, canvasHost, this.inspector.el);
    shell.append(topbar, mainArea);
    this.root.appendChild(shell);

    this.canvas = await EditorCanvasController.create({
      host: canvasHost,
      httpBase: this.opt.httpBase,
      onSelectAssets: (ids) => {
        this.selectedAssetIds = ids;
        this.inspector?.render();
        this.library?.render();
      },
      onSelectZone: (zone) => {
        this.selectedZone = zone;
        this.inspector?.render();
      },
      onLiveDocChange: (liveDoc) => {
        this.draftDoc = liveDoc;
        this.inspector?.render();
      },
      onCommitDoc: (committedDoc) => {
        this.commitNewDoc(committedDoc, false);
      },
      onDropLibraryAsset: (payload, wx, wy) => this.addAssetFromPayload(payload, wx, wy),
      onContextMenu: (cx, cy, _wx, _wy, hitId) => this.openContextMenu(cx, cy, hitId),
      onZoomChange: () => this.renderTopbar(),
    });

    if (this.draftDoc) {
      await this.canvas.setDocument(this.draftDoc, false);
      this.canvas.setGrid(this.gridEnabled);
      this.canvas.setSnap(this.snapEnabled);
      this.canvas.setMode(this.mode);
    }

    this.renderTopbar();
    this.library.render();
    this.inspector.render();
  }

  private renderTopbar(): void {
    if (!this.topbarEl || !this.draftDoc) return;
    this.topbarEl.replaceChildren();

    const left = document.createElement('div');
    left.className = 'cs-studio-tb-group';

    const backBtn = uiButton('← Сцены', async () => {
      if (this.dirty) {
        await this.saveDraftNow();
      }
      await this.showManager();
    }, 'ghost', true);
    backBtn.title = 'Вернуться к списку сцен';

    const nameInp = document.createElement('input');
    nameInp.type = 'text';
    nameInp.className = 'cs-input cs-studio-title-input';
    nameInp.value = this.draftDoc.meta.name;
    nameInp.maxLength = 80;
    nameInp.title = 'Название сцены';
    nameInp.onchange = () => {
      const next = nameInp.value.trim();
      if (!next) {
        nameInp.value = this.draftDoc?.meta.name ?? '';
        return;
      }
      this.patchDoc((d) => { d.meta.name = next; }, true);
    };

    const status = document.createElement('span');
    status.className = this.dirty ? 'cs-studio-save-state is-dirty' : 'cs-studio-save-state';
    status.textContent = this.saving ? 'Сохранение…' : this.dirty ? 'Есть правки' : this.saveStatusText;

    left.append(backBtn, nameInp, status);

    const center = document.createElement('div');
    center.className = 'cs-studio-tb-group';

    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'cs-icon-btn cs-studio-sm-icon';
    undoBtn.title = 'Отменить (Ctrl+Z)';
    undoBtn.disabled = !this.history.canUndo();
    undoBtn.appendChild(undoIcon());
    undoBtn.onclick = () => this.undo();

    const redoBtn = document.createElement('button');
    redoBtn.type = 'button';
    redoBtn.className = 'cs-icon-btn cs-studio-sm-icon';
    redoBtn.title = 'Повторить (Ctrl+Shift+Z)';
    redoBtn.disabled = !this.history.canRedo();
    redoBtn.appendChild(redoIcon());
    redoBtn.onclick = () => this.redo();

    const zoomPct = Math.round((this.canvas?.getZoom() ?? 1) * 100);
    const zoomOutBtn = uiButton('−', () => this.canvas?.setZoom((this.canvas.getZoom() || 1) / 1.15), 'ghost', true);
    zoomOutBtn.title = 'Уменьшить зум';
    const zoomLbl = document.createElement('span');
    zoomLbl.className = 'cs-studio-zoom-val';
    zoomLbl.textContent = `${zoomPct}%`;
    const zoomInBtn = uiButton('+', () => this.canvas?.setZoom((this.canvas.getZoom() || 1) * 1.15), 'ghost', true);
    zoomInBtn.title = 'Увеличить зум';
    const fitBtn = document.createElement('button');
    fitBtn.type = 'button';
    fitBtn.className = 'cs-icon-btn cs-studio-sm-icon';
    fitBtn.title = 'Вписать в экран';
    fitBtn.appendChild(fitIcon());
    fitBtn.onclick = () => this.canvas?.fitToScreen();

    const gridBtn = document.createElement('button');
    gridBtn.type = 'button';
    gridBtn.className = this.gridEnabled ? 'cs-icon-btn cs-studio-sm-icon is-active' : 'cs-icon-btn cs-studio-sm-icon';
    gridBtn.title = 'Показать/скрыть сетку';
    gridBtn.appendChild(gridIcon());
    gridBtn.onclick = () => {
      this.gridEnabled = !this.gridEnabled;
      this.canvas?.setGrid(this.gridEnabled);
      this.renderTopbar();
    };

    const snapBtn = uiButton(this.snapEnabled ? 'Привязка' : 'Без привязки', () => {
      this.snapEnabled = !this.snapEnabled;
      this.canvas?.setSnap(this.snapEnabled);
      this.renderTopbar();
    }, this.snapEnabled ? 'default' : 'ghost', true);
    snapBtn.title = 'Привязка к сетке и направляющим';

    const modeWrap = document.createElement('div');
    modeWrap.className = 'cs-studio-segmented';
    for (const [m, lbl] of [
      ['decor', 'Декор'],
      ['zones', 'Игровые зоны'],
    ] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = this.mode === m ? 'cs-studio-seg-btn is-active' : 'cs-studio-seg-btn';
      b.textContent = lbl;
      b.onclick = () => {
        this.mode = m;
        this.canvas?.setMode(m);
        this.renderTopbar();
        this.inspector?.render();
      };
      modeWrap.appendChild(b);
    }

    center.append(undoBtn, redoBtn, zoomOutBtn, zoomLbl, zoomInBtn, fitBtn, gridBtn, snapBtn, modeWrap);

    const right = document.createElement('div');
    right.className = 'cs-studio-tb-group';

    const helpBtn = uiButton('?', () => showHotkeysDialog(), 'ghost', true);
    helpBtn.title = 'Горячие клавиши';

    const previewBtn = uiButton('Превью', () => {
      if (this.draftDoc) void openScenePreviewModal(this.draftDoc, this.opt.httpBase);
    }, 'default', true);

    const saveBtn = uiButton(this.saving ? 'Сохраняю…' : 'Сохранить', () => void this.saveDraftNow(), 'default', true);
    saveBtn.disabled = this.saving || !this.dirty;

    const pubBtn = uiButton(this.publishing ? 'Публикую…' : 'Опубликовать', () => void this.publishNow(), 'primary', true);
    pubBtn.disabled = this.publishing;

    right.append(helpBtn, previewBtn, saveBtn, pubBtn);
    this.topbarEl.append(left, center, right);
  }

  private commitNewDoc(nextDoc: SceneDocument, reapplyCanvas = true): void {
    this.draftDoc = cloneDoc(nextDoc);
    this.history.push(this.draftDoc);
    this.dirty = true;
    this.saveStatusText = 'Не сохранено';
    if (reapplyCanvas) {
      void this.canvas?.setDocument(this.draftDoc, true);
    }
    this.renderTopbar();
    this.library?.render();
    this.inspector?.render();
    this.scheduleAutosave();
  }

  private patchDoc(mutator: (doc: SceneDocument) => void, commit: boolean): void {
    if (!this.draftDoc) return;
    if (commit) {
      const next = cloneDoc(this.draftDoc);
      mutator(next);
      this.commitNewDoc(next, true);
    } else {
      mutator(this.draftDoc);
      this.dirty = true;
      void this.canvas?.setDocument(this.draftDoc, true);
      this.renderTopbar();
    }
  }

  private scheduleAutosave(): void {
    if (this.autosaveTimer !== null) window.clearTimeout(this.autosaveTimer);
    this.autosaveTimer = window.setTimeout(() => {
      this.autosaveTimer = null;
      if (this.openState && this.view === 'editor' && this.dirty) {
        void this.saveDraftNow();
      }
    }, 2200);
  }

  private async saveDraftNow(): Promise<boolean> {
    if (!this.draftDoc || this.saving) return false;
    if (this.autosaveTimer !== null) {
      window.clearTimeout(this.autosaveTimer);
      this.autosaveTimer = null;
    }
    this.saving = true;
    this.renderTopbar();
    try {
      const res = await this.api.saveDraft(this.draftDoc.meta.id, this.draftDoc);
      this.draftDoc.meta.updatedAt = res.draft.meta.updatedAt;
      this.dirty = false;
      this.saveStatusText = 'Сохранено';
      return true;
    } catch (err) {
      this.saveStatusText = 'Ошибка сохранения';
      this.opt.onNotify(err instanceof Error ? err.message : 'Не удалось сохранить черновик');
      return false;
    } finally {
      this.saving = false;
      this.renderTopbar();
    }
  }

  private async publishNow(): Promise<void> {
    if (!this.draftDoc || this.publishing) return;
    this.publishing = true;
    this.renderTopbar();
    try {
      if (this.dirty) {
        const ok = await this.saveDraftNow();
        if (!ok) return;
      }
      const res = await this.api.publishScene(this.draftDoc.meta.id);
      this.draftDoc.meta.publishedAt = res.published.meta.publishedAt;
      this.saveStatusText = 'Опубликовано';
      this.opt.onNotify(`Сцена «${this.draftDoc.meta.name}» опубликована на сайт`);
    } catch (err) {
      const details = err instanceof ApiRequestError ? err.details : [];
      showErrorDialog('Ошибка публикации сцены', err instanceof Error ? err.message : 'Не удалось опубликовать сцену', details);
    } finally {
      this.publishing = false;
      this.renderTopbar();
    }
  }

  private undo(): void {
    const prev = this.history.undo();
    if (!prev) return;
    this.draftDoc = prev;
    this.dirty = true;
    this.selectedAssetIds = this.selectedAssetIds.filter((id) => prev.assets.some((a) => a.id === id));
    this.canvas?.setSelection(this.selectedAssetIds, this.selectedZone);
    void this.canvas?.setDocument(prev, true);
    this.renderTopbar();
    this.library?.render();
    this.inspector?.render();
    this.scheduleAutosave();
  }

  private redo(): void {
    const next = this.history.redo();
    if (!next) return;
    this.draftDoc = next;
    this.dirty = true;
    this.selectedAssetIds = this.selectedAssetIds.filter((id) => next.assets.some((a) => a.id === id));
    this.canvas?.setSelection(this.selectedAssetIds, this.selectedZone);
    void this.canvas?.setDocument(next, true);
    this.renderTopbar();
    this.library?.render();
    this.inspector?.render();
    this.scheduleAutosave();
  }

  private addAssetFromPayload(payload: DropAssetPayload, wx: number, wy: number): void {
    if (!this.draftDoc) return;
    const id = makeUid('asset');
    const maxZ = this.draftDoc.assets.reduce((m, a) => Math.max(m, a.zOrder), 0);
    const nextAsset: SceneAssetInstance = {
      id,
      name: payload.name,
      kind: payload.kind,
      assetKey: payload.assetKey,
      unit: 'px',
      anchor: 'center',
      x: Math.max(0, Math.min(this.draftDoc.settings.width, wx)),
      y: Math.max(0, Math.min(this.draftDoc.settings.height, wy)),
      width: payload.width,
      height: payload.height,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      flipX: false,
      flipY: false,
      ...(payload.variant ? { variant: payload.variant } : {}),
      hidden: false,
      locked: false,
      zOrder: maxZ + 10,
    };
    this.mode = 'decor';
    this.selectedAssetIds = [id];
    this.canvas?.setMode('decor');
    this.canvas?.setSelection([id], this.selectedZone);
    this.patchDoc((d) => {
      d.assets.push(nextAsset);
      if (payload.kind === 'preset' && payload.assetKey === 'tree' && (payload.variant ?? 'decorated') === 'decorated') {
        d.effects.push({
          id: makeUid('fx'),
          name: 'Гирлянда ёлки',
          type: 'twinkle',
          target: 'asset',
          assetId: id,
          enabled: true,
          params: { shape: 'tree_garland', speed: 3.1, intensity: 1, mode: 'wave', star: true },
        });
      }
      if (payload.kind === 'preset' && payload.assetKey === 'snowman' && !d.settings.enableSnowballs) {
        d.settings.enableSnowballs = true;
      }
    }, true);
  }

  private updateBackground(bg: SceneBackground, commit: boolean): void {
    this.patchDoc((d) => { d.background = bg; }, commit);
  }

  private addEffect(type: SceneEffectType, target: 'scene' | 'asset', assetId?: string): void {
    const defaults: Record<SceneEffectType, { name: string; params: Record<string, unknown> }> = {
      snowfall: { name: 'Снегопад', params: { density: 110, speed: 1, wind: -5, size: 1.4, color: '#ffffff' } },
      twinkle: { name: 'Гирлянда', params: { shape: 'strip', speed: 2.8, intensity: 1, mode: 'wave', palette: ['#ff5964', '#ffe066', '#4dd2ff', '#6ef7a7'] } },
      smoke: { name: 'Дым', params: { rate: 5, speed: 1, wind: 4, color: '#eef5ff' } },
      glow: { name: 'Свечение', params: { radius: 64, intensity: 0.55, color: '#ffe58f' } },
      fog: { name: 'Туман', params: { density: 0.4, speed: 0.8, color: '#dbeafe' } },
      bokeh: { name: 'Боке', params: { count: 18, size: 18, color: '#ffe8a3' } },
      parallax: { name: 'Параллакс', params: { strength: 6 } },
      colorGrading: { name: 'Цветокоррекция', params: { brightness: 1, contrast: 1, saturation: 1, vignette: 0.25, tint: '#ffffff' } },
    };
    const spec = defaults[type];
    const ef: SceneEffect = {
      id: makeUid('fx'),
      name: spec.name,
      type,
      target,
      ...(target === 'asset' && assetId ? { assetId } : {}),
      enabled: true,
      params: { ...spec.params },
    };
    this.patchDoc((d) => { d.effects.push(ef); }, true);
  }

  private duplicateSelected(): void {
    if (!this.draftDoc || this.selectedAssetIds.length === 0) return;
    const newIds: string[] = [];
    this.patchDoc((d) => {
      let maxZ = d.assets.reduce((m, a) => Math.max(m, a.zOrder), 0);
      for (const id of this.selectedAssetIds) {
        const src = d.assets.find((a) => a.id === id);
        if (!src) continue;
        const copy = JSON.parse(JSON.stringify(src)) as SceneAssetInstance;
        copy.id = makeUid('asset');
        copy.name = `${src.name} (копия)`;
        copy.x += src.unit === '%' ? 2.5 : 16;
        copy.y += src.unit === '%' ? 2.5 : 16;
        copy.locked = false;
        maxZ += 10;
        copy.zOrder = maxZ;
        d.assets.push(copy);
        newIds.push(copy.id);
      }
    }, true);
    this.selectedAssetIds = newIds;
    this.canvas?.setSelection(newIds, this.selectedZone);
    this.inspector?.render();
  }

  private deleteSelected(): void {
    if (!this.draftDoc) return;
    if (this.mode === 'zones' && this.selectedZone) {
      const z = this.selectedZone;
      this.patchDoc((d) => {
        if (z.kind === 'walkable' && d.navigation.walkable.length > 1) d.navigation.walkable.splice(z.index, 1);
        else if (z.kind === 'obstacle') d.navigation.obstacles.splice(z.index, 1);
        else if (z.kind === 'benchHit') delete d.navigation.bench;
        else if (z.kind === 'snowman') delete d.navigation.snowman;
        else if (z.kind === 'christmasTree') delete d.navigation.christmasTree;
        else if (z.kind === 'idleSpot' && d.navigation.idleSpots.length > 1) d.navigation.idleSpots.splice(z.index, 1);
        else if (z.kind === 'gatherSpot' && d.navigation.gatherSpots.length > 1) d.navigation.gatherSpots.splice(z.index, 1);
      }, true);
      this.selectedZone = null;
      this.canvas?.setSelection(this.selectedAssetIds, null);
      this.inspector?.render();
      return;
    }

    if (this.selectedAssetIds.length === 0) return;
    const delSet = new Set(this.selectedAssetIds);
    this.selectedAssetIds = [];
    this.canvas?.setSelection([], this.selectedZone);
    this.patchDoc((d) => {
      d.assets = d.assets.filter((a) => !delSet.has(a.id));
      d.effects = d.effects.filter((ef) => !ef.assetId || !delSet.has(ef.assetId));
    }, true);
  }

  private toggleGroupSelected(): void {
    if (!this.draftDoc || this.selectedAssetIds.length === 0) return;
    const selSet = new Set(this.selectedAssetIds);
    const items = this.draftDoc.assets.filter((a) => selSet.has(a.id));
    if (items.length === 0) return;
    const sharedGroup = items[0]!.groupId;
    if (sharedGroup && items.every((a) => a.groupId === sharedGroup)) {
      this.patchDoc((d) => {
        for (const a of d.assets) {
          if (selSet.has(a.id)) delete a.groupId;
        }
        d.groups = d.groups.filter((g) => d.assets.some((a) => a.groupId === g.id));
      }, true);
    } else if (items.length >= 2) {
      const gid = makeUid('grp');
      this.patchDoc((d) => {
        d.groups.push({ id: gid, name: `Группа ${d.groups.length + 1}` });
        for (const a of d.assets) {
          if (selSet.has(a.id)) a.groupId = gid;
        }
      }, true);
    }
  }

  private alignSelected(op: 'left' | 'cx' | 'right' | 'top' | 'cy' | 'bottom' | 'distX' | 'distY'): void {
    if (!this.draftDoc || this.selectedAssetIds.length < 2) return;
    const selSet = new Set(this.selectedAssetIds);
    this.patchDoc((d) => {
      const { width: sw, height: sh } = d.settings;
      const items = d.assets
        .filter((a) => selSet.has(a.id) && !a.locked)
        .map((a) => ({ a, r: resolveAssetRect(a, sw, sh) }));
      if (items.length < 2) return;

      const minLeft = Math.min(...items.map((x) => x.r.left));
      const maxRight = Math.max(...items.map((x) => x.r.left + x.r.scaledWidth));
      const minTop = Math.min(...items.map((x) => x.r.top));
      const maxBottom = Math.max(...items.map((x) => x.r.top + x.r.scaledHeight));
      const setLeft = (x: { a: SceneAssetInstance; r: ReturnType<typeof resolveAssetRect> }, targetLeft: number): void => {
        const axPos = targetLeft + x.r.ax * x.r.scaledWidth;
        x.a.x = x.a.unit === '%' ? Math.round((axPos / sw) * 10000) / 100 : Math.round(axPos * 100) / 100;
      };
      const setTop = (x: { a: SceneAssetInstance; r: ReturnType<typeof resolveAssetRect> }, targetTop: number): void => {
        const ayPos = targetTop + x.r.ay * x.r.scaledHeight;
        x.a.y = x.a.unit === '%' ? Math.round((ayPos / sh) * 10000) / 100 : Math.round(ayPos * 100) / 100;
      };

      if (op === 'left') items.forEach((x) => setLeft(x, minLeft));
      else if (op === 'right') items.forEach((x) => setLeft(x, maxRight - x.r.scaledWidth));
      else if (op === 'cx') {
        const mid = (minLeft + maxRight) / 2;
        items.forEach((x) => setLeft(x, mid - x.r.scaledWidth / 2));
      } else if (op === 'top') items.forEach((x) => setTop(x, minTop));
      else if (op === 'bottom') items.forEach((x) => setTop(x, maxBottom - x.r.scaledHeight));
      else if (op === 'cy') {
        const mid = (minTop + maxBottom) / 2;
        items.forEach((x) => setTop(x, mid - x.r.scaledHeight / 2));
      } else if (op === 'distX' && items.length >= 3) {
        items.sort((u, v) => u.r.left - v.r.left);
        const totalW = items.reduce((s, x) => s + x.r.scaledWidth, 0);
        const gap = (maxRight - minLeft - totalW) / (items.length - 1);
        let cur = minLeft;
        for (const x of items) {
          setLeft(x, cur);
          cur += x.r.scaledWidth + gap;
        }
      } else if (op === 'distY' && items.length >= 3) {
        items.sort((u, v) => u.r.top - v.r.top);
        const totalH = items.reduce((s, x) => s + x.r.scaledHeight, 0);
        const gap = (maxBottom - minTop - totalH) / (items.length - 1);
        let cur = minTop;
        for (const x of items) {
          setTop(x, cur);
          cur += x.r.scaledHeight + gap;
        }
      }
    }, true);
  }

  private openContextMenu(clientX: number, clientY: number, hitAssetId: string | null): void {
    this.closeContextMenu();
    if (!this.draftDoc || this.mode !== 'decor') return;
    if (!hitAssetId && this.selectedAssetIds.length === 0) return;

    const menu = document.createElement('div');
    menu.className = 'cs-studio-ctx';
    menu.style.left = `${Math.min(window.innerWidth - 210, clientX)}px`;
    menu.style.top = `${Math.min(window.innerHeight - 240, clientY)}px`;

    const addItem = (label: string, onClick: () => void, danger = false): void => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = danger ? 'cs-studio-ctx-item is-danger' : 'cs-studio-ctx-item';
      b.textContent = label;
      b.onclick = () => {
        this.closeContextMenu();
        onClick();
      };
      menu.appendChild(b);
    };

    addItem('Дублировать', () => this.duplicateSelected());
    addItem('На передний план', () => {
      const sel = new Set(this.selectedAssetIds);
      this.patchDoc((d) => {
        let maxZ = d.assets.reduce((m, a) => Math.max(m, a.zOrder), 0);
        for (const a of d.assets) {
          if (sel.has(a.id)) { maxZ += 10; a.zOrder = maxZ; }
        }
      }, true);
    });
    addItem('На задний план', () => {
      const sel = new Set(this.selectedAssetIds);
      this.patchDoc((d) => {
        let minZ = d.assets.reduce((m, a) => Math.min(m, a.zOrder), 0);
        for (const a of d.assets) {
          if (sel.has(a.id)) { minZ -= 10; a.zOrder = minZ; }
        }
      }, true);
    });
    addItem('Отразить по горизонтали', () => {
      const sel = new Set(this.selectedAssetIds);
      this.patchDoc((d) => {
        d.assets.forEach((a) => { if (sel.has(a.id)) a.flipX = !a.flipX; });
      }, true);
    });
    addItem('Отразить по вертикали', () => {
      const sel = new Set(this.selectedAssetIds);
      this.patchDoc((d) => {
        d.assets.forEach((a) => { if (sel.has(a.id)) a.flipY = !a.flipY; });
      }, true);
    });
    addItem('Сгруппировать / Разгрупп.', () => this.toggleGroupSelected());
    addItem('Удалить', () => this.deleteSelected(), true);

    this.ctxMenuEl = menu;
    document.body.appendChild(menu);
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!this.openState) return;
    if (e.key === 'Escape') {
      if (this.ctxMenuEl) {
        e.stopPropagation();
        this.closeContextMenu();
      }
      return;
    }
    if (this.view !== 'editor' || !this.draftDoc || isInputFocused(e.target)) return;

    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.code === 'KeyZ' && !e.shiftKey) {
      e.preventDefault();
      this.undo();
      return;
    }
    if ((mod && e.code === 'KeyZ' && e.shiftKey) || (mod && e.code === 'KeyY')) {
      e.preventDefault();
      this.redo();
      return;
    }
    if (mod && e.code === 'KeyS') {
      e.preventDefault();
      void this.saveDraftNow();
      return;
    }
    if (mod && e.code === 'KeyD') {
      e.preventDefault();
      this.duplicateSelected();
      return;
    }
    if (mod && e.code === 'KeyC') {
      if (this.selectedAssetIds.length > 0) {
        const set = new Set(this.selectedAssetIds);
        this.clipboard = this.draftDoc.assets
          .filter((a) => set.has(a.id))
          .map((a) => JSON.parse(JSON.stringify(a)) as SceneAssetInstance);
      }
      return;
    }
    if (mod && e.code === 'KeyV') {
      if (this.clipboard.length > 0) {
        e.preventDefault();
        const pastedIds: string[] = [];
        this.patchDoc((d) => {
          let maxZ = d.assets.reduce((m, a) => Math.max(m, a.zOrder), 0);
          for (const src of this.clipboard) {
            const c = JSON.parse(JSON.stringify(src)) as SceneAssetInstance;
            c.id = makeUid('asset');
            c.x += src.unit === '%' ? 2 : 12;
            c.y += src.unit === '%' ? 2 : 12;
            c.locked = false;
            maxZ += 10;
            c.zOrder = maxZ;
            d.assets.push(c);
            pastedIds.push(c.id);
          }
        }, true);
        this.selectedAssetIds = pastedIds;
        this.canvas?.setSelection(pastedIds, this.selectedZone);
        this.inspector?.render();
      }
      return;
    }
    if (e.code === 'Delete' || e.code === 'Backspace') {
      e.preventDefault();
      this.deleteSelected();
      return;
    }

    const step = e.shiftKey ? 10 : 1;
    let dx = 0;
    let dy = 0;
    if (e.code === 'ArrowLeft') dx = -step;
    else if (e.code === 'ArrowRight') dx = step;
    else if (e.code === 'ArrowUp') dy = -step;
    else if (e.code === 'ArrowDown') dy = step;
    if ((dx !== 0 || dy !== 0) && this.mode === 'decor' && this.selectedAssetIds.length > 0) {
      e.preventDefault();
      const set = new Set(this.selectedAssetIds);
      this.patchDoc((d) => {
        for (const a of d.assets) {
          if (!set.has(a.id) || a.locked) continue;
          if (a.unit === '%') {
            a.x = Math.round((a.x + (dx / d.settings.width) * 100) * 100) / 100;
            a.y = Math.round((a.y + (dy / d.settings.height) * 100) * 100) / 100;
          } else {
            a.x += dx;
            a.y += dy;
          }
        }
      }, true);
    }
  };
}
