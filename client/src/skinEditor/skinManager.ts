import {
  ALL_SKIN_PART_NAMES,
  parseSkinBundleJson,
  type SkeletonData,
  type SkinExportBundle,
  type SkinSummary,
  type SkinVisibility,
} from '@chatscene/shared';
import { ApiRequestError } from '../editor/api.js';
import { showConfirmDialog, showErrorDialog, showPromptDialog } from '../editor/dialogs.js';
import { loadSkeleton } from '../skins.js';
import { uiButton } from '../ui/icons.js';
import { renderSkinPoseCanvas } from '../ui/skinPreview.js';
import type { SkinApiClient } from './api.js';

export type SkinManagerFilter = 'all' | 'builtin' | 'custom' | 'published' | 'draft' | 'private' | 'twitch';
export type SkinManagerSort = 'updated' | 'name';

const VISIBILITY_LABELS: Readonly<Record<SkinVisibility, string>> = {
  public: 'Публичный',
  private: 'Приватный',
  hidden: 'Скрытый',
  bot: 'Бот',
};

function formatDate(ts: number): string {
  try {
    return new Date(ts).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export interface SkinManagerCallbacks {
  api: SkinApiClient;
  onEdit: (skinId: string) => void;
  onBack: () => void;
  onNotify: (msg: string) => void;
  onCatalogMutated?: (skinId: string, version?: number) => void;
}

export class SkinManagerView {
  private readonly root = document.createElement('div');
  private readonly listGrid = document.createElement('div');
  private readonly noticeEl = document.createElement('div');
  private readonly importInput = document.createElement('input');

  private skins: SkinSummary[] = [];
  private searchQuery = '';
  private filter: SkinManagerFilter = 'all';
  private sort: SkinManagerSort = 'updated';
  private skeleton: SkeletonData | null = null;
  private loading = false;

  constructor(private readonly cb: SkinManagerCallbacks) {
    this.root.className = 'cs-studio-manager';
    this.importInput.type = 'file';
    this.importInput.accept = '.json,application/json';
    this.importInput.style.display = 'none';
    this.importInput.onchange = () => void this.handleImportFile();
    this.root.appendChild(this.importInput);
    this.buildShell();
  }

  get element(): HTMLElement {
    return this.root;
  }

  async refresh(): Promise<void> {
    this.loading = true;
    this.renderCards();
    try {
      const [res, skel] = await Promise.all([this.cb.api.listSkins(), loadSkeleton()]);
      this.skins = res.skins;
      if (skel) this.skeleton = skel;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Не удалось загрузить скины';
      this.cb.onNotify(msg);
    } finally {
      this.loading = false;
      this.renderCards();
    }
  }

  private buildShell(): void {
    const header = document.createElement('header');
    header.className = 'cs-studio-mgr-header';

    const left = document.createElement('div');
    left.className = 'cs-studio-mgr-title-wrap';
    const backBtn = uiButton('← Назад к сайту', this.cb.onBack, 'ghost', true);
    const title = document.createElement('h1');
    title.className = 'cs-studio-mgr-title';
    title.textContent = 'Редактор скинов';
    left.append(backBtn, title);

    const actions = document.createElement('div');
    actions.className = 'cs-studio-tb-group';
    const importBtn = uiButton('Импорт JSON', () => this.importInput.click(), 'default', true);
    const createBtn = uiButton('+ Создать скин', () => void this.handleCreateBlank(), 'primary', true);
    actions.append(importBtn, createBtn);
    header.append(left, actions);

    const body = document.createElement('div');
    body.className = 'cs-studio-mgr-body';

    this.noticeEl.className = 'cs-studio-mobile-notice';
    this.noticeEl.textContent =
      'Визуальное редактирование деталей, пивотов и рига доступно на экране шириной от 960 px. На мобильных можно просматривать скины, делать копии, сбрасывать или импортировать.';
    this.updateMobileNotice();
    window.addEventListener('resize', () => this.updateMobileNotice());

    const toolbar = document.createElement('div');
    toolbar.className = 'cs-studio-mgr-toolbar';

    const searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'cs-input cs-studio-search';
    searchInput.placeholder = 'Поиск по названию, ID или @логину…';
    searchInput.oninput = () => {
      this.searchQuery = searchInput.value.trim().toLowerCase();
      this.renderCards();
    };

    const filterGroup = document.createElement('div');
    filterGroup.className = 'cs-studio-segmented';
    const filters: Array<{ id: SkinManagerFilter; label: string }> = [
      { id: 'all', label: 'Все' },
      { id: 'builtin', label: 'Базовые' },
      { id: 'custom', label: 'Свои' },
      { id: 'published', label: 'Опубликованные' },
      { id: 'draft', label: 'Черновики' },
      { id: 'private', label: 'Приватные' },
      { id: 'twitch', label: 'Twitch' },
    ];
    for (const f of filters) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = this.filter === f.id ? 'cs-studio-seg-btn is-active' : 'cs-studio-seg-btn';
      btn.textContent = f.label;
      btn.onclick = () => {
        this.filter = f.id;
        for (const child of Array.from(filterGroup.children)) {
          child.classList.remove('is-active');
        }
        btn.classList.add('is-active');
        this.renderCards();
      };
      filterGroup.appendChild(btn);
    }

    const sortSel = document.createElement('select');
    sortSel.className = 'cs-select cs-studio-sort-select';
    sortSel.innerHTML =
      '<option value="updated">Сначала недавно обновлённые</option><option value="name">По названию (А–Я)</option>';
    sortSel.onchange = () => {
      this.sort = sortSel.value === 'name' ? 'name' : 'updated';
      this.renderCards();
    };

    toolbar.append(searchInput, filterGroup, sortSel);

    this.listGrid.className = 'cs-studio-cards-grid';
    body.append(this.noticeEl, toolbar, this.listGrid);
    this.root.append(header, body);
  }

  private updateMobileNotice(): void {
    this.noticeEl.style.display = window.innerWidth < 960 ? 'block' : 'none';
  }

  private filteredSkins(): SkinSummary[] {
    const q = this.searchQuery;
    const filtered = this.skins.filter((s) => {
      if (this.filter === 'builtin' && !s.isBuiltin) return false;
      if (this.filter === 'custom' && s.isBuiltin) return false;
      if (this.filter === 'published' && !s.isPublished) return false;
      if (this.filter === 'draft' && !s.hasDraft) return false;
      if (this.filter === 'private' && s.visibility === 'public') return false;
      if (this.filter === 'twitch' && s.twitchLogins.length === 0) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.twitchLogins.some((l) => l.toLowerCase().includes(q) || `@${l}`.toLowerCase().includes(q))
      );
    });
    filtered.sort((a, b) => {
      if (this.sort === 'name') return a.name.localeCompare(b.name, 'ru');
      return b.updatedAt - a.updatedAt;
    });
    return filtered;
  }

  private renderCards(): void {
    this.listGrid.replaceChildren();
    if (this.loading && this.skins.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cs-empty';
      empty.textContent = 'Загрузка списка скинов…';
      this.listGrid.appendChild(empty);
      return;
    }

    const items = this.filteredSkins();
    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cs-empty';
      empty.textContent = 'Подходящих скинов не найдено.';
      this.listGrid.appendChild(empty);
      return;
    }

    const isMobile = window.innerWidth < 960;
    for (const s of items) {
      const card = document.createElement('article');
      card.className = 'cs-studio-scene-card';

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'cs-skin-mgr-thumb';
      const placeholder = document.createElement('span');
      placeholder.className = 'cs-hint';
      placeholder.textContent = 'Превью…';
      thumbWrap.appendChild(placeholder);

      void this.loadThumbCanvas(s).then((canvas) => {
        if (!thumbWrap.isConnected) return;
        thumbWrap.replaceChildren();
        if (canvas) {
          thumbWrap.appendChild(canvas);
        } else {
          const emptyThumb = document.createElement('span');
          emptyThumb.className = 'cs-hint';
          emptyThumb.textContent = 'Нет графики';
          thumbWrap.appendChild(emptyThumb);
        }
      });

      const content = document.createElement('div');
      content.className = 'cs-studio-scene-content';

      const head = document.createElement('div');
      head.className = 'cs-studio-scene-head';
      const nameEl = document.createElement('h3');
      nameEl.className = 'cs-studio-scene-name';
      nameEl.textContent = s.name;
      nameEl.title = `${s.name} (${s.id})`;

      const typeEl = document.createElement('span');
      typeEl.className = s.isBuiltin ? 'cs-studio-tag is-builtin' : 'cs-studio-tag is-custom';
      typeEl.textContent = s.isBuiltin ? (s.hasOverride ? 'Базовый (изм.)' : 'Базовый') : 'Свой';
      head.append(nameEl, typeEl);

      const statusText = s.isPublished
        ? s.hasDraft
          ? 'Опубликован + черновик'
          : 'Опубликован'
        : 'Черновик';
      const metaParts = [
        s.id,
        statusText,
        VISIBILITY_LABELS[s.visibility],
        `частей ${s.partsCount}/${ALL_SKIN_PART_NAMES.length}`,
      ];
      if (s.twitchLogins.length > 0) {
        metaParts.push(`Twitch: ${s.twitchLogins.map((l) => `@${l}`).join(', ')}`);
      }
      const metaEl = document.createElement('div');
      metaEl.className = 'cs-studio-scene-meta';
      metaEl.textContent = metaParts.join(' · ');

      const updatedEl = document.createElement('div');
      updatedEl.className = 'cs-studio-scene-meta';
      updatedEl.textContent = `Обновлён: ${formatDate(s.updatedAt)}`;

      const actions = document.createElement('div');
      actions.className = 'cs-studio-scene-actions';

      const editBtn = uiButton('Редактировать', () => {
        if (window.innerWidth < 960) {
          this.cb.onNotify('Редактор скинов доступен только на экране шириной от 960 px');
          return;
        }
        this.cb.onEdit(s.id);
      }, 'primary', true);
      if (isMobile) editBtn.title = 'Доступно только на широком экране (≥ 960 px)';

      const copyBtn = uiButton('Копия', () => void this.handleDuplicate(s), 'default', true);
      const exportBtn = uiButton('Экспорт', () => void this.handleExport(s), 'ghost', true);
      actions.append(editBtn, copyBtn, exportBtn);

      if (s.isBuiltin && s.hasOverride) {
        const resetBtn = uiButton('Сбросить', () => void this.handleResetBuiltin(s), 'ghost', true);
        resetBtn.title = 'Вернуть оригинальный скин';
        actions.appendChild(resetBtn);
      }
      if (!s.isBuiltin) {
        const renameBtn = uiButton('Имя', () => void this.handleRename(s), 'ghost', true);
        const delBtn = uiButton('Удалить', () => void this.handleDelete(s), 'danger', true);
        actions.append(renameBtn, delBtn);
      }

      content.append(head, metaEl, updatedEl);
      if (s.description) {
        const desc = document.createElement('p');
        desc.className = 'cs-studio-scene-desc';
        desc.textContent = s.description;
        content.appendChild(desc);
      }
      content.appendChild(actions);

      card.append(thumbWrap, content);
      this.listGrid.appendChild(card);
    }
  }

  private async loadThumbCanvas(s: SkinSummary): Promise<HTMLCanvasElement | null> {
    if (!this.skeleton) {
      this.skeleton = await loadSkeleton();
    }
    if (!this.skeleton || s.partsCount === 0) return null;
    try {
      const useDraft = s.hasDraft || !s.isPublished;
      const atlasUrl = useDraft
        ? `/api/admin/skins/${encodeURIComponent(s.id)}/draft-atlas.png`
        : s.atlasUrl || `/api/skins/${encodeURIComponent(s.id)}/atlas.png`;
      const img = await this.cb.api.loadAtlasImage(atlasUrl, atlasUrl.startsWith('/api/admin/'));
      const c = renderSkinPoseCanvas(s.previewManifest, img, this.skeleton, {
        anim: 'idle',
        time: 0,
        hdScale: 2,
        frameWidth: 24,
        frameHeight: 34,
        anchorX: 12,
        anchorY: 31,
      });
      if (!c) return null;
      c.style.width = '72px';
      c.style.height = '102px';
      c.style.imageRendering = 'pixelated';
      return c;
    } catch {
      return null;
    }
  }

  private async handleCreateBlank(): Promise<void> {
    const name = await showPromptDialog('Новый скин', 'Название скина', 'Мой скин', 'Создать');
    if (!name) return;
    try {
      const res = await this.cb.api.createBlankSkin(name);
      this.cb.onNotify(`Создан скин «${res.skin.name}»`);
      await this.refresh();
      if (window.innerWidth >= 960) this.cb.onEdit(res.skin.id);
    } catch (err) {
      this.showApiErr('Не удалось создать скин', err);
    }
  }

  private async handleDuplicate(s: SkinSummary): Promise<void> {
    const name = await showPromptDialog('Копия скина', 'Название копии', `${s.name} (копия)`, 'Создать копию');
    if (!name) return;
    try {
      const res = await this.cb.api.duplicateSkin(s.id, name);
      this.cb.onNotify(`Создана копия «${res.skin.name}»`);
      await this.refresh();
      if (window.innerWidth >= 960) this.cb.onEdit(res.skin.id);
    } catch (err) {
      this.showApiErr('Не удалось скопировать скин', err);
    }
  }

  private async handleRename(s: SkinSummary): Promise<void> {
    const name = await showPromptDialog('Переименовать скин', 'Новое название', s.name, 'Сохранить');
    if (!name || name === s.name) return;
    try {
      await this.cb.api.renameSkin(s.id, name);
      this.cb.onNotify('Название обновлено');
      await this.refresh();
    } catch (err) {
      this.showApiErr('Не удалось переименовать скин', err);
    }
  }

  private async handleResetBuiltin(s: SkinSummary): Promise<void> {
    const ok = await showConfirmDialog(
      'Сбросить к исходному?',
      `Базовый скин «${s.name}» будет возвращён к заводскому атласу и настройкам, а черновик изменений — удалён.`,
      'Сбросить',
      true,
    );
    if (!ok) return;
    try {
      const res = await this.cb.api.resetBuiltinSkin(s.id);
      this.cb.onCatalogMutated?.(s.id, res.version);
      this.cb.onNotify(`Скин «${s.name}» возвращён к исходному`);
      await this.refresh();
    } catch (err) {
      this.showApiErr('Не удалось сбросить скин', err);
    }
  }

  private async handleDelete(s: SkinSummary): Promise<void> {
    const ok = await showConfirmDialog(
      'Удалить скин?',
      `Скин «${s.name}» (${s.id}) будет удалён без возможности восстановления.`,
      'Удалить',
      true,
    );
    if (!ok) return;
    try {
      await this.cb.api.deleteSkin(s.id);
      this.cb.onCatalogMutated?.(s.id, 0);
      this.cb.onNotify(`Скин «${s.name}» удалён`);
      await this.refresh();
    } catch (err) {
      this.showApiErr('Не удалось удалить скин', err);
    }
  }

  private async handleExport(s: SkinSummary): Promise<void> {
    try {
      const bundle: SkinExportBundle = await this.cb.api.exportBundle(s.id);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${s.id}.skin.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      this.showApiErr('Ошибка экспорта скина', err);
    }
  }

  private async handleImportFile(): Promise<void> {
    const file = this.importInput.files?.[0];
    this.importInput.value = '';
    if (!file) return;
    try {
      const rawJson = await file.text();
      const parsed = parseSkinBundleJson(rawJson);
      if (!parsed.ok) {
        showErrorDialog('Ошибка импорта скина', 'Файл JSON не прошёл проверку:', parsed.errors);
        return;
      }
      const res = await this.cb.api.importSkin(rawJson);
      this.cb.onNotify(`Импортирован скин «${res.skin.name}»`);
      await this.refresh();
    } catch (err) {
      this.showApiErr('Не удалось импортировать скин', err);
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
