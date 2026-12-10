import {
  parseSceneDocumentJson,
  type SceneRouteAssignment,
  type SceneRouteConfig,
  type SceneSummary,
} from '@chatscene/shared';
import { renderSceneThumbnailDataUrl } from '../scene/renderer.js';
import { copyIcon, trashIcon, uiButton } from '../ui/icons.js';
import { ApiRequestError, SceneApiClient } from './api.js';
import { showConfirmDialog, showErrorDialog, showPromptDialog } from './dialogs.js';

export interface SceneManagerOptions {
  api: SceneApiClient;
  httpBase: string;
  onCloseStudio: () => void;
  onEditScene: (sceneId: string) => void;
  onNotify: (msg: string) => void;
}

type SceneFilter = 'all' | 'builtin' | 'custom' | 'published' | 'draft';
type SceneSort = 'updated' | 'name';

const dateFormatter = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

export class SceneManagerView {
  readonly el = document.createElement('div');
  private scenes: SceneSummary[] = [];
  private routes: SceneRouteConfig = { defaultSceneId: 'town', routes: [] };
  private thumbCache = new Map<string, string>();
  private loading = false;
  private filter: SceneFilter = 'all';
  private sort: SceneSort = 'updated';
  private query = '';
  private newRoutePath = '';
  private newRouteLabel = '';
  private newRouteSceneId = '';
  private routesDirty = false;

  constructor(private readonly opt: SceneManagerOptions) {
    this.el.className = 'cs-studio-manager';
  }

  async refresh(): Promise<void> {
    this.loading = true;
    this.render();
    try {
      const res = await this.opt.api.listAdminScenes();
      this.scenes = res.scenes;
      this.routes = {
        defaultSceneId: res.routes.defaultSceneId,
        routes: res.routes.routes.map((r) => ({ ...r })),
      };
      this.routesDirty = false;
      this.thumbCache.clear();
      this.loading = false;
      this.render();
      void this.loadThumbnails();
    } catch (err) {
      this.loading = false;
      this.render();
      this.opt.onNotify(err instanceof Error ? err.message : 'Не удалось загрузить список сцен');
    }
  }

  private async loadThumbnails(): Promise<void> {
    for (const s of this.scenes) {
      const key = `${s.id}:${s.updatedAt}`;
      if (this.thumbCache.has(key)) continue;
      const url = await renderSceneThumbnailDataUrl(s.previewDoc, this.opt.httpBase, 320, 180);
      this.thumbCache.set(key, url);
      const img = this.el.querySelector(`img[data-thumb-key="${CSS.escape(key)}"]`);
      if (img instanceof HTMLImageElement && url) img.src = url;
    }
  }

  private statusLabel(s: SceneSummary): string {
    if (!s.isPublished) return 'Черновик';
    if (s.hasDraft) return 'Опубликована · есть правки';
    return 'Опубликована';
  }

  private assignedRoutesFor(sceneId: string): string[] {
    const list: string[] = [];
    if (this.routes.defaultSceneId === sceneId) list.push('По умолчанию');
    for (const r of this.routes.routes) {
      if (r.sceneId === sceneId) list.push(r.route);
    }
    return list;
  }

  private visibleScenes(): SceneSummary[] {
    const q = this.query.trim().toLowerCase();
    const list = this.scenes.filter((s) => {
      if (this.filter === 'builtin' && !s.isBuiltin) return false;
      if (this.filter === 'custom' && s.isBuiltin) return false;
      if (this.filter === 'published' && !s.isPublished) return false;
      if (this.filter === 'draft' && (s.isPublished && !s.hasDraft)) return false;
      if (q && !s.name.toLowerCase().includes(q) && !s.id.toLowerCase().includes(q) && !s.description.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
    list.sort((a, b) => {
      if (this.sort === 'name') return a.name.localeCompare(b.name, 'ru', { sensitivity: 'base' });
      return b.updatedAt - a.updatedAt;
    });
    return list;
  }

  private async handleCreateBlank(): Promise<void> {
    const name = await showPromptDialog('Новая сцена', 'Название сцены', 'Новая площадь', 'Создать');
    if (!name) return;
    try {
      const res = await this.opt.api.createBlankScene(name);
      await this.refresh();
      if (window.innerWidth >= 960) {
        this.opt.onEditScene(res.summary.id);
      } else {
        this.opt.onNotify(`Сцена «${res.summary.name}» создана`);
      }
    } catch (err) {
      showErrorDialog('Ошибка создания сцены', err instanceof Error ? err.message : 'Не удалось создать сцену');
    }
  }

  private async handleDuplicate(s: SceneSummary): Promise<void> {
    const name = await showPromptDialog('Создать копию сцены', 'Название новой сцены', `${s.name} (копия)`, 'Создать копию');
    if (!name) return;
    try {
      const res = await this.opt.api.duplicateScene(s.id, name);
      await this.refresh();
      this.opt.onNotify(`Создана копия «${res.summary.name}»`);
    } catch (err) {
      showErrorDialog('Ошибка копирования', err instanceof Error ? err.message : 'Не удалось скопировать сцену');
    }
  }

  private async handleRename(s: SceneSummary): Promise<void> {
    const name = await showPromptDialog('Переименовать сцену', 'Новое название', s.name, 'Переименовать');
    if (!name || name === s.name) return;
    try {
      await this.opt.api.renameScene(s.id, name);
      await this.refresh();
      this.opt.onNotify('Название сцены обновлено');
    } catch (err) {
      showErrorDialog('Ошибка переименования', err instanceof Error ? err.message : 'Не удалось переименовать сцену');
    }
  }

  private async handlePublish(s: SceneSummary): Promise<void> {
    try {
      await this.opt.api.publishScene(s.id);
      await this.refresh();
      this.opt.onNotify(`Сцена «${s.name}» опубликована`);
    } catch (err) {
      const details = err instanceof ApiRequestError ? err.details : [];
      showErrorDialog('Не удалось опубликовать сцену', err instanceof Error ? err.message : 'Ошибка публикации', details);
    }
  }

  private async handleDelete(s: SceneSummary): Promise<void> {
    const used = this.assignedRoutesFor(s.id);
    const warn =
      used.length > 0
        ? ` Эта сцена сейчас назначена на маршруты: ${used.join(', ')}. При удалении они переключатся на сцену по умолчанию.`
        : '';
    const ok = await showConfirmDialog(
      'Удалить сцену?',
      `Сцена «${s.name}» и её черновик будут удалены безвозвратно.${warn}`,
      'Удалить',
      true,
    );
    if (!ok) return;
    try {
      await this.opt.api.deleteScene(s.id);
      await this.refresh();
      this.opt.onNotify(`Сцена «${s.name}» удалена`);
    } catch (err) {
      showErrorDialog('Ошибка удаления', err instanceof Error ? err.message : 'Не удалось удалить сцену');
    }
  }

  private handleExport(s: SceneSummary): void {
    const json = JSON.stringify(s.previewDoc, null, 2);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${s.id}.scene.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  private handleImportFile(file: File): void {
    void file.text().then(async (text) => {
      const parsed = parseSceneDocumentJson(text);
      if (!parsed.ok) {
        showErrorDialog('Неверный JSON сцены', 'Файл не прошёл проверку схемы сцены:', parsed.errors);
        return;
      }
      try {
        const res = await this.opt.api.importScene(parsed.doc);
        await this.refresh();
        this.opt.onNotify(`Импортирована сцена «${res.summary.name}»`);
      } catch (err) {
        const details = err instanceof ApiRequestError ? err.details : [];
        showErrorDialog('Ошибка импорта сцены', err instanceof Error ? err.message : 'Не удалось импортировать файл', details);
      }
    });
  }

  private async handleSaveRoutes(): Promise<void> {
    try {
      const res = await this.opt.api.updateRoutes(this.routes);
      this.routes = res.routes;
      this.routesDirty = false;
      this.render();
      this.opt.onNotify('Назначение сцен сохранено');
    } catch (err) {
      showErrorDialog('Ошибка сохранения маршрутов', err instanceof Error ? err.message : 'Не удалось сохранить маршруты');
    }
  }

  render(): void {
    const scrollTop = this.el.scrollTop;
    this.el.replaceChildren();

    const isMobile = window.innerWidth < 960;

    // Шапка менеджера сцен
    const header = document.createElement('header');
    header.className = 'cs-studio-mgr-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'cs-studio-mgr-title-wrap';
    const backBtn = uiButton('← На сайт', this.opt.onCloseStudio, 'ghost', true);
    const title = document.createElement('h1');
    title.className = 'cs-studio-mgr-title';
    title.textContent = 'Сцены и маршруты';
    titleWrap.append(backBtn, title);

    const actions = document.createElement('div');
    actions.className = 'cs-row';

    const importInput = document.createElement('input');
    importInput.type = 'file';
    importInput.accept = '.json,application/json';
    importInput.style.display = 'none';
    importInput.onchange = () => {
      const f = importInput.files?.[0];
      if (f) this.handleImportFile(f);
      importInput.value = '';
    };

    const importBtn = uiButton('Импорт JSON', () => importInput.click(), 'default', true);
    const createBtn = uiButton('+ Пустая сцена', () => void this.handleCreateBlank(), 'primary', true);
    actions.append(importInput, importBtn, createBtn);
    header.append(titleWrap, actions);

    const body = document.createElement('div');
    body.className = 'cs-studio-mgr-body';

    if (isMobile) {
      const banner = document.createElement('div');
      banner.className = 'cs-studio-mobile-notice';
      banner.textContent =
        'Визуальный редактор холста доступен на большом экране (от 960 px). Здесь можно создавать копии, публиковать, импортировать и назначать сцены на маршруты сайта.';
      body.appendChild(banner);
    }

    // Фильтры и поиск
    const toolbar = document.createElement('div');
    toolbar.className = 'cs-studio-mgr-toolbar';

    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'cs-input cs-studio-search';
    search.placeholder = 'Поиск по названию или id…';
    search.value = this.query;
    search.oninput = () => {
      this.query = search.value;
      this.renderCardsOnly();
    };

    const filters = document.createElement('div');
    filters.className = 'cs-studio-segmented';
    const filterList: ReadonlyArray<[SceneFilter, string]> = [
      ['all', 'Все'],
      ['builtin', 'Базовые'],
      ['custom', 'Свои'],
      ['published', 'Опубликованные'],
      ['draft', 'Черновики'],
    ];
    for (const [id, lbl] of filterList) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = this.filter === id ? 'cs-studio-seg-btn is-active' : 'cs-studio-seg-btn';
      b.textContent = lbl;
      b.onclick = () => {
        this.filter = id;
        this.render();
      };
      filters.appendChild(b);
    }

    const sortSel = document.createElement('select');
    sortSel.className = 'cs-select cs-studio-sort-select';
    sortSel.setAttribute('aria-label', 'Сортировка сцен');
    for (const [val, lbl] of [
      ['updated', 'Сначала изменённые'],
      ['name', 'По названию'],
    ] as const) {
      const o = document.createElement('option');
      o.value = val;
      o.textContent = lbl;
      o.selected = this.sort === val;
      sortSel.appendChild(o);
    }
    sortSel.onchange = () => {
      this.sort = sortSel.value === 'name' ? 'name' : 'updated';
      this.renderCardsOnly();
    };

    toolbar.append(search, filters, sortSel);
    body.appendChild(toolbar);

    const gridWrap = document.createElement('div');
    gridWrap.className = 'cs-studio-cards-grid';
    gridWrap.dataset.role = 'cards-grid';
    body.appendChild(gridWrap);
    this.fillCardsGrid(gridWrap, isMobile);

    // Секция маршрутов сайта
    body.appendChild(this.buildRoutesSection());

    this.el.append(header, body);
    this.el.scrollTop = scrollTop;
  }

  private renderCardsOnly(): void {
    const gridWrap = this.el.querySelector('[data-role="cards-grid"]');
    if (gridWrap instanceof HTMLElement) {
      this.fillCardsGrid(gridWrap, window.innerWidth < 960);
    }
  }

  private fillCardsGrid(gridWrap: HTMLElement, isMobile: boolean): void {
    gridWrap.replaceChildren();
    if (this.loading) {
      const empty = document.createElement('div');
      empty.className = 'cs-empty';
      empty.textContent = 'Загрузка списка сцен…';
      gridWrap.appendChild(empty);
      return;
    }

    const list = this.visibleScenes();
    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cs-empty';
      empty.textContent = 'Подходящие сцены не найдены';
      gridWrap.appendChild(empty);
      return;
    }

    for (const s of list) {
      const card = document.createElement('article');
      card.className = 'cs-studio-scene-card';

      const thumbBox = document.createElement('div');
      thumbBox.className = 'cs-studio-scene-thumb';
      const thumbKey = `${s.id}:${s.updatedAt}`;
      const img = document.createElement('img');
      img.alt = s.name;
      img.dataset.thumbKey = thumbKey;
      const cachedUrl = this.thumbCache.get(thumbKey);
      if (cachedUrl) img.src = cachedUrl;
      thumbBox.appendChild(img);

      const content = document.createElement('div');
      content.className = 'cs-studio-scene-content';

      const nameRow = document.createElement('div');
      nameRow.className = 'cs-studio-scene-head';
      const nameEl = document.createElement('h3');
      nameEl.className = 'cs-studio-scene-name';
      nameEl.textContent = s.name;
      const badgeEl = document.createElement('span');
      badgeEl.className = s.isBuiltin ? 'cs-studio-tag is-builtin' : 'cs-studio-tag is-custom';
      badgeEl.textContent = s.isBuiltin ? 'Базовая' : 'Своя';
      nameRow.append(nameEl, badgeEl);

      const metaLine = document.createElement('div');
      metaLine.className = 'cs-studio-scene-meta';
      const routes = this.assignedRoutesFor(s.id);
      const routeNote = routes.length > 0 ? ` · ${routes.join(', ')}` : '';
      metaLine.textContent = `${this.statusLabel(s)} · ${dateFormatter.format(s.updatedAt)}${routeNote}`;

      content.append(nameRow, metaLine);
      if (s.description) {
        const desc = document.createElement('p');
        desc.className = 'cs-studio-scene-desc';
        desc.textContent = s.description;
        content.appendChild(desc);
      }

      const cardActions = document.createElement('div');
      cardActions.className = 'cs-studio-scene-actions';

      if (s.isBuiltin) {
        const copyBtn = uiButton('Создать копию', () => void this.handleDuplicate(s), 'primary', true);
        const exportBtn = uiButton('JSON', () => this.handleExport(s), 'ghost', true);
        exportBtn.title = 'Экспорт в JSON';
        cardActions.append(copyBtn, exportBtn);
      } else {
        const editBtn = uiButton(
          'Редактировать',
          () => {
            if (isMobile) {
              this.opt.onNotify('Редактирование холста доступно на экране от 960 px');
              return;
            }
            this.opt.onEditScene(s.id);
          },
          'primary',
          true,
        );
        if (isMobile) editBtn.disabled = true;
        cardActions.appendChild(editBtn);

        if (!s.isPublished || s.hasDraft) {
          cardActions.appendChild(uiButton('Опубликовать', () => void this.handlePublish(s), 'success', true));
        }

        const dupBtn = document.createElement('button');
        dupBtn.type = 'button';
        dupBtn.className = 'cs-icon-btn cs-studio-sm-icon';
        dupBtn.title = 'Дублировать сцену';
        dupBtn.setAttribute('aria-label', 'Дублировать сцену');
        dupBtn.appendChild(copyIcon());
        dupBtn.onclick = () => void this.handleDuplicate(s);

        const renameBtn = uiButton('Изм.', () => void this.handleRename(s), 'ghost', true);
        renameBtn.title = 'Переименовать';

        const exportBtn = uiButton('JSON', () => this.handleExport(s), 'ghost', true);
        exportBtn.title = 'Экспорт в JSON';

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'cs-icon-btn cs-studio-sm-icon cs-btn-danger';
        delBtn.title = 'Удалить сцену';
        delBtn.setAttribute('aria-label', 'Удалить сцену');
        delBtn.appendChild(trashIcon());
        delBtn.onclick = () => void this.handleDelete(s);

        cardActions.append(dupBtn, renameBtn, exportBtn, delBtn);
      }

      content.appendChild(cardActions);
      card.append(thumbBox, content);
      gridWrap.appendChild(card);
    }
  }

  private buildRoutesSection(): HTMLElement {
    const sec = document.createElement('section');
    sec.className = 'cs-studio-routes-sec';

    const head = document.createElement('div');
    head.className = 'cs-studio-routes-head';
    const titleWrap = document.createElement('div');
    const h2 = document.createElement('h2');
    h2.className = 'cs-modal-title';
    h2.textContent = 'Назначение сцен сайта';
    const sub = document.createElement('p');
    sub.className = 'cs-hint';
    sub.textContent = 'На сайт и маршруты можно назначать только опубликованные версии сцен.';
    titleWrap.append(h2, sub);

    const saveBtn = uiButton(
      this.routesDirty ? 'Сохранить маршруты *' : 'Сохранить маршруты',
      () => void this.handleSaveRoutes(),
      this.routesDirty ? 'primary' : 'default',
      true,
    );
    saveBtn.disabled = !this.routesDirty;
    head.append(titleWrap, saveBtn);
    sec.appendChild(head);

    const published = this.scenes.filter((s) => s.isPublished);
    const makeSceneSelect = (currentId: string, onChange: (id: string) => void): HTMLSelectElement => {
      const sel = document.createElement('select');
      sel.className = 'cs-select';
      for (const s of published) {
        const opt = document.createElement('option');
        opt.value = s.id;
        opt.textContent = s.isBuiltin ? `${s.name} (Базовая)` : s.name;
        opt.selected = s.id === currentId;
        sel.appendChild(opt);
      }
      sel.onchange = () => onChange(sel.value);
      return sel;
    };

    const table = document.createElement('div');
    table.className = 'cs-studio-routes-list';

    // По умолчанию
    const defRow = document.createElement('div');
    defRow.className = 'cs-studio-route-row';
    const defRoute = document.createElement('div');
    defRoute.className = 'cs-studio-route-path';
    defRoute.textContent = 'По умолчанию';
    const defLabel = document.createElement('div');
    defLabel.className = 'cs-studio-route-label';
    defLabel.textContent = 'Главная и неизвестные пути';
    const defSel = makeSceneSelect(this.routes.defaultSceneId, (id) => {
      this.routes.defaultSceneId = id;
      this.routesDirty = true;
      this.render();
    });
    defRow.append(defRoute, defLabel, defSel);
    table.appendChild(defRow);

    // Маршруты
    this.routes.routes.forEach((r, idx) => {
      const row = document.createElement('div');
      row.className = 'cs-studio-route-row';
      const pathEl = document.createElement('div');
      pathEl.className = 'cs-studio-route-path';
      pathEl.textContent = r.route;
      const lblEl = document.createElement('input');
      lblEl.type = 'text';
      lblEl.className = 'cs-input';
      lblEl.value = r.label;
      lblEl.maxLength = 60;
      lblEl.onchange = () => {
        r.label = lblEl.value.trim() || r.route;
        this.routesDirty = true;
        this.render();
      };
      const sel = makeSceneSelect(r.sceneId, (id) => {
        r.sceneId = id;
        this.routesDirty = true;
        this.render();
      });
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'cs-icon-btn cs-studio-sm-icon cs-btn-danger';
      del.title = 'Удалить маршрут';
      del.disabled = r.route === '/';
      del.appendChild(trashIcon());
      del.onclick = () => {
        this.routes.routes.splice(idx, 1);
        this.routesDirty = true;
        this.render();
      };
      row.append(pathEl, lblEl, sel, del);
      table.appendChild(row);
    });

    // Добавление нового маршрута
    const addForm = document.createElement('form');
    addForm.className = 'cs-studio-route-add';
    const pathInp = document.createElement('input');
    pathInp.type = 'text';
    pathInp.className = 'cs-input';
    pathInp.placeholder = '/event';
    pathInp.value = this.newRoutePath;
    pathInp.oninput = () => {
      this.newRoutePath = pathInp.value;
    };

    const lblInp = document.createElement('input');
    lblInp.type = 'text';
    lblInp.className = 'cs-input';
    lblInp.placeholder = 'Название секции';
    lblInp.value = this.newRouteLabel;
    lblInp.oninput = () => {
      this.newRouteLabel = lblInp.value;
    };

    const defaultNewId = this.newRouteSceneId && published.some((s) => s.id === this.newRouteSceneId)
      ? this.newRouteSceneId
      : published[0]?.id ?? this.routes.defaultSceneId;
    const newSel = makeSceneSelect(defaultNewId, (id) => {
      this.newRouteSceneId = id;
    });
    const addBtn = uiButton('Добавить', () => undefined, 'default', true);
    addBtn.type = 'submit';
    addForm.onsubmit = (e) => {
      e.preventDefault();
      let route = this.newRoutePath.trim();
      if (!route) return;
      if (!route.startsWith('/')) route = `/${route}`;
      if (!/^\/[a-z0-9/_-]{0,48}$/i.test(route)) {
        this.opt.onNotify('Маршрут должен начинаться с / и содержать только латиницу, цифры, - и _');
        return;
      }
      if (this.routes.routes.some((x) => x.route === route)) {
        this.opt.onNotify(`Маршрут ${route} уже существует`);
        return;
      }
      const next: SceneRouteAssignment = {
        route,
        label: this.newRouteLabel.trim() || route,
        sceneId: newSel.value || this.routes.defaultSceneId,
      };
      this.routes.routes.push(next);
      this.newRoutePath = '';
      this.newRouteLabel = '';
      this.routesDirty = true;
      this.render();
    };
    addForm.append(pathInp, lblInp, newSel, addBtn);

    sec.append(table, addForm);
    return sec;
  }
}
