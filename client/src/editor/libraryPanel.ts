import {
  ASSET_CATEGORY_LABELS,
  BUILTIN_ASSET_PRESETS,
  BUILTIN_BACKGROUNDS,
  type AssetCategory,
  type CustomAssetEntry,
  type SceneBackground,
  type SceneDocument,
  type SceneEffect,
  type SceneEffectType,
} from '@chatscene/shared';
import { getBuiltinAssetThumbUrl, resolveAssetSrcUrl } from '../scene/assetTextures.js';
import { trashIcon, uiButton } from '../ui/icons.js';
import { ApiRequestError, SceneApiClient } from './api.js';
import type { DropAssetPayload } from './canvasController.js';
import { showConfirmDialog, showErrorDialog } from './dialogs.js';

export type LibraryTab = 'assets' | 'backgrounds' | 'effects';

export interface LibraryPanelOptions {
  api: SceneApiClient;
  httpBase: string;
  getDoc: () => SceneDocument | null;
  getSelectedAssetIds: () => string[];
  onAddAsset: (payload: DropAssetPayload) => void;
  onSetBackground: (bg: SceneBackground, commit: boolean) => void;
  onAddEffect: (type: SceneEffectType, target: 'scene' | 'asset', assetId?: string) => void;
  onUpdateEffects: (effects: SceneEffect[], commit: boolean) => void;
  onNotify: (msg: string) => void;
}

const EFFECT_PRESETS: ReadonlyArray<{ type: SceneEffectType; label: string; targetable: boolean }> = [
  { type: 'snowfall', label: 'Снегопад', targetable: false },
  { type: 'twinkle', label: 'Гирлянда', targetable: true },
  { type: 'smoke', label: 'Дым', targetable: true },
  { type: 'glow', label: 'Свечение', targetable: true },
  { type: 'fog', label: 'Туман', targetable: false },
  { type: 'bokeh', label: 'Боке', targetable: false },
  { type: 'parallax', label: 'Параллакс', targetable: false },
  { type: 'colorGrading', label: 'Цветокоррекция', targetable: false },
];

export class LibraryPanelView {
  readonly el = document.createElement('aside');
  private tab: LibraryTab = 'assets';
  private search = '';
  private category: AssetCategory | 'all' | 'interactive' | 'uploads' = 'all';
  private customAssets: CustomAssetEntry[] = [];
  private uploadingAsset = false;
  private uploadingBg = false;

  constructor(private readonly opt: LibraryPanelOptions) {
    this.el.className = 'cs-studio-left';
  }

  async loadCustomAssets(): Promise<void> {
    try {
      const res = await this.opt.api.listAssets();
      this.customAssets = res.assets;
      this.render();
    } catch {
      /* ignore */
    }
  }

  private async handleUpload(file: File, usage: 'asset' | 'background' = 'asset'): Promise<void> {
    if (usage === 'background') this.uploadingBg = true;
    else this.uploadingAsset = true;
    this.render();
    try {
      const res = await this.opt.api.uploadAsset(file, usage);
      this.customAssets.unshift(res.asset);
      if (usage === 'background') {
        const bg = this.opt.getDoc()?.background;
        this.opt.onSetBackground(
          {
            kind: 'image',
            src: res.asset.url,
            fit: 'cover',
            blur: bg?.blur ?? 0,
            dim: bg?.dim ?? 0,
          },
          true,
        );
        this.opt.onNotify(`Загружен фон «${res.asset.name}»`);
      } else {
        this.category = 'uploads';
        this.opt.onNotify(`Загружен ассет «${res.asset.name}»`);
      }
    } catch (err) {
      showErrorDialog('Ошибка загрузки файла', err instanceof Error ? err.message : 'Не удалось загрузить файл');
    } finally {
      this.uploadingAsset = false;
      this.uploadingBg = false;
      this.render();
    }
  }

  private async handleDeleteAsset(entry: CustomAssetEntry): Promise<void> {
    try {
      await this.opt.api.deleteAsset(entry.id, false);
      this.customAssets = this.customAssets.filter((a) => a.id !== entry.id);
      this.render();
      this.opt.onNotify(`Ассет «${entry.name}» удалён`);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        const used = Array.isArray(err.extra?.inUseBy) ? (err.extra!.inUseBy as string[]) : [];
        const ok = await showConfirmDialog(
          'Ассет используется в сценах',
          `Файл «${entry.name}» используется в сценах: ${used.join(', ')}. Удалить его принудительно?`,
          'Удалить',
          true,
        );
        if (!ok) return;
        try {
          await this.opt.api.deleteAsset(entry.id, true);
          this.customAssets = this.customAssets.filter((a) => a.id !== entry.id);
          this.render();
          this.opt.onNotify(`Ассет «${entry.name}» удалён`);
        } catch (err2) {
          showErrorDialog('Ошибка удаления', err2 instanceof Error ? err2.message : 'Не удалось удалить файл');
        }
        return;
      }
      showErrorDialog('Ошибка удаления', err instanceof Error ? err.message : 'Не удалось удалить файл');
    }
  }

  render(): void {
    const scrollEl = this.el.querySelector('.cs-studio-left-body');
    const prevScroll = scrollEl ? scrollEl.scrollTop : 0;
    this.el.replaceChildren();

    const tabs = document.createElement('div');
    tabs.className = 'cs-studio-left-tabs';
    for (const [id, label] of [
      ['assets', 'Ассеты'],
      ['backgrounds', 'Фоны'],
      ['effects', 'Эффекты'],
    ] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = this.tab === id ? 'cs-studio-tab is-active' : 'cs-studio-tab';
      b.textContent = label;
      b.onclick = () => {
        this.tab = id;
        this.render();
      };
      tabs.appendChild(b);
    }

    const body = document.createElement('div');
    body.className = 'cs-studio-left-body';

    if (this.tab === 'assets') this.renderAssetsTab(body);
    else if (this.tab === 'backgrounds') this.renderBackgroundsTab(body);
    else this.renderEffectsTab(body);

    this.el.append(tabs, body);
    body.scrollTop = prevScroll;
  }

  private renderAssetsTab(body: HTMLElement): void {
    const topControls = document.createElement('div');
    topControls.className = 'cs-studio-lib-controls';

    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'cs-input';
    search.placeholder = 'Поиск ассета…';
    search.value = this.search;
    search.oninput = () => {
      this.search = search.value;
      this.renderAssetGrid(grid);
    };

    const cats = document.createElement('div');
    cats.className = 'cs-studio-cat-row';
    const catList: ReadonlyArray<[AssetCategory | 'all' | 'interactive' | 'uploads', string]> = [
      ['all', 'Все'],
      ['interactive', 'Интерактивные'],
      ['holiday', ASSET_CATEGORY_LABELS.holiday],
      ['nature', ASSET_CATEGORY_LABELS.nature],
      ['street', ASSET_CATEGORY_LABELS.street],
      ['uploads', 'Загруженные'],
    ];
    for (const [id, lbl] of catList) {
      const cBtn = document.createElement('button');
      cBtn.type = 'button';
      cBtn.className = this.category === id ? 'cs-studio-cat-btn is-active' : 'cs-studio-cat-btn';
      cBtn.textContent = lbl;
      cBtn.onclick = () => {
        this.category = id;
        this.render();
      };
      cats.appendChild(cBtn);
    }

    const uploadInput = document.createElement('input');
    uploadInput.type = 'file';
    uploadInput.accept = '.png,.svg,.jpg,.jpeg,.webp,image/png,image/svg+xml,image/jpeg,image/webp';
    uploadInput.style.display = 'none';
    uploadInput.onchange = () => {
      const f = uploadInput.files?.[0];
      if (f) void this.handleUpload(f, 'asset');
      uploadInput.value = '';
    };
    const uploadBtn = uiButton(
      this.uploadingAsset ? 'Загрузка…' : '+ Загрузить изображение',
      () => uploadInput.click(),
      'default',
      true,
    );
    uploadBtn.disabled = this.uploadingAsset;
    uploadBtn.style.width = '100%';

    topControls.append(search, cats, uploadInput, uploadBtn);

    const grid = document.createElement('div');
    grid.className = 'cs-studio-asset-grid';
    this.renderAssetGrid(grid);

    body.append(topControls, grid);
  }

  private renderAssetGrid(grid: HTMLElement): void {
    grid.replaceChildren();
    const q = this.search.trim().toLowerCase();

    const makeCard = (
      title: string,
      imgUrl: string,
      payload: DropAssetPayload,
      roleHint?: string,
      onDelete?: () => void,
    ): HTMLElement => {
      const card = document.createElement('div');
      card.className = 'cs-studio-asset-card';
      card.draggable = true;
      card.title = `${title} — нажмите или перетащите на холст`;
      card.addEventListener('dragstart', (e) => {
        e.dataTransfer?.setData('application/x-chatscene-asset', JSON.stringify(payload));
        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy';
      });

      const preview = document.createElement('button');
      preview.type = 'button';
      preview.className = 'cs-studio-asset-btn';
      preview.onclick = () => this.opt.onAddAsset(payload);

      const img = document.createElement('img');
      img.src = imgUrl;
      img.alt = title;
      img.loading = 'lazy';

      const lbl = document.createElement('span');
      lbl.className = 'cs-studio-asset-name';
      lbl.textContent = title;

      preview.append(img, lbl);
      if (roleHint) {
        const roleEl = document.createElement('span');
        roleEl.className = 'cs-studio-asset-role';
        roleEl.textContent = roleHint;
        preview.appendChild(roleEl);
      }
      card.appendChild(preview);

      if (onDelete) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'cs-studio-asset-del';
        del.title = 'Удалить файл';
        del.setAttribute('aria-label', `Удалить ${title}`);
        del.appendChild(trashIcon());
        del.onclick = (e) => {
          e.stopPropagation();
          onDelete();
        };
        card.appendChild(del);
      }

      return card;
    };

    const uploadedAssets = this.customAssets.filter((u) => u.usage !== 'background');
    if (this.category === 'all' || this.category === 'uploads') {
      for (const u of uploadedAssets) {
        if (q && !u.name.toLowerCase().includes(q)) continue;
        grid.appendChild(
          makeCard(
            u.name,
            resolveAssetSrcUrl(u.url, this.opt.httpBase),
            {
              kind: 'upload',
              assetKey: u.url,
              name: u.name,
              width: Math.min(240, Math.max(24, u.width)),
              height: Math.min(240, Math.max(24, u.height)),
            },
            undefined,
            () => void this.handleDeleteAsset(u),
          ),
        );
      }
    }

    if (this.category !== 'uploads') {
      for (const p of BUILTIN_ASSET_PRESETS) {
        if (this.category === 'interactive') {
          if (!p.interactive) continue;
        } else if (this.category !== 'all' && p.category !== this.category) {
          continue;
        }
        if (q && !p.name.toLowerCase().includes(q) && !p.description.toLowerCase().includes(q)) continue;
        grid.appendChild(
          makeCard(
            p.name,
            getBuiltinAssetThumbUrl(p.id),
            {
              kind: 'preset',
              assetKey: p.id,
              name: p.name,
              width: p.width,
              height: p.height,
              variant: p.defaultVariant,
            },
            p.interactive ? 'Интерактивный' : undefined,
          ),
        );
      }
    }

    if (grid.childElementCount === 0) {
      const empty = document.createElement('div');
      empty.className = 'cs-empty';
      empty.textContent = 'Ничего не найдено';
      grid.appendChild(empty);
    }
  }

  private renderBackgroundsTab(body: HTMLElement): void {
    const doc = this.opt.getDoc();
    if (!doc) return;
    const bg = doc.background;

    const uploadWrap = document.createElement('div');
    uploadWrap.className = 'cs-studio-lib-controls';
    const bgInput = document.createElement('input');
    bgInput.type = 'file';
    bgInput.accept = '.png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml';
    bgInput.style.display = 'none';
    bgInput.onchange = () => {
      const f = bgInput.files?.[0];
      if (f) void this.handleUpload(f, 'background');
      bgInput.value = '';
    };
    const uploadBgBtn = uiButton(
      this.uploadingBg ? 'Загрузка фона…' : '+ Загрузить свой фон',
      () => bgInput.click(),
      'primary',
      true,
    );
    uploadBgBtn.disabled = this.uploadingBg;
    uploadBgBtn.style.width = '100%';
    const bgHint = document.createElement('div');
    bgHint.className = 'cs-hint';
    bgHint.textContent = 'PNG, JPEG, WebP или SVG (до 5 МБ)';
    uploadWrap.append(bgInput, uploadBgBtn, bgHint);
    body.appendChild(uploadWrap);

    const customBgs = this.customAssets.filter((u) => u.usage === 'background');
    if (customBgs.length > 0) {
      const customTitle = document.createElement('div');
      customTitle.className = 'cs-label';
      customTitle.textContent = 'Загруженные фоны';
      const customGrid = document.createElement('div');
      customGrid.className = 'cs-studio-bg-grid';

      for (const u of customBgs) {
        const wrap = document.createElement('div');
        wrap.className = 'cs-studio-bg-wrap';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = bg.kind === 'image' && bg.src === u.url ? 'cs-studio-bg-card is-active' : 'cs-studio-bg-card';
        const swatch = document.createElement('div');
        swatch.className = 'cs-studio-bg-swatch';
        swatch.style.backgroundImage = `url(${resolveAssetSrcUrl(u.url, this.opt.httpBase)})`;
        swatch.style.backgroundSize = 'cover';
        swatch.style.backgroundPosition = 'center';
        const lbl = document.createElement('span');
        lbl.className = 'cs-studio-asset-name';
        lbl.textContent = u.name;
        btn.append(swatch, lbl);
        btn.onclick = () => {
          this.opt.onSetBackground({ kind: 'image', src: u.url, fit: 'cover', blur: bg.blur ?? 0, dim: bg.dim ?? 0 }, true);
        };

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'cs-studio-asset-del';
        delBtn.title = 'Удалить фон';
        delBtn.setAttribute('aria-label', `Удалить фон ${u.name}`);
        delBtn.appendChild(trashIcon());
        delBtn.onclick = (e) => {
          e.stopPropagation();
          void this.handleDeleteAsset(u);
        };

        wrap.append(btn, delBtn);
        customGrid.appendChild(wrap);
      }
      body.append(customTitle, customGrid);
    }

    const presetsTitle = document.createElement('div');
    presetsTitle.className = 'cs-label';
    presetsTitle.textContent = 'Пресеты фонов';
    const grid = document.createElement('div');
    grid.className = 'cs-studio-bg-grid';

    for (const p of BUILTIN_BACKGROUNDS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cs-studio-bg-card';
      const active =
        (p.kind === 'image' && bg.kind === 'image' && bg.src === p.src) ||
        (p.kind === 'solid' && bg.kind === 'solid' && bg.color === p.color);
      if (active) btn.classList.add('is-active');

      const swatch = document.createElement('div');
      swatch.className = 'cs-studio-bg-swatch';
      if (p.kind === 'image' && p.src) {
        swatch.style.backgroundImage = `url(${resolveAssetSrcUrl(p.src, this.opt.httpBase)})`;
        swatch.style.backgroundSize = 'cover';
      } else if (p.kind === 'gradient' && p.stops) {
        swatch.style.background = `linear-gradient(${p.angle ?? 180}deg, ${p.stops.map((s) => `${s.color} ${Math.round(s.offset * 100)}%`).join(', ')})`;
      } else if (p.kind === 'solid') {
        swatch.style.background = p.color ?? '#14161a';
      }

      const lbl = document.createElement('span');
      lbl.className = 'cs-studio-asset-name';
      lbl.textContent = p.name;
      btn.append(swatch, lbl);
      btn.onclick = () => {
        if (p.kind === 'image' && p.src) {
          this.opt.onSetBackground({ kind: 'image', src: p.src, fit: 'stretch', blur: bg.blur ?? 0, dim: bg.dim ?? 0 }, true);
        } else if (p.kind === 'gradient' && p.stops) {
          this.opt.onSetBackground({
            kind: 'gradient',
            angle: p.angle ?? 180,
            stops: p.stops.map((s) => ({ ...s })),
            blur: bg.blur ?? 0,
            dim: bg.dim ?? 0,
          }, true);
        } else {
          this.opt.onSetBackground({ kind: 'solid', color: p.color ?? '#14161a', blur: bg.blur ?? 0, dim: bg.dim ?? 0 }, true);
        }
      };
      grid.appendChild(btn);
    }

    body.append(presetsTitle, grid);

    // Настройки выбранного фона
    const settingsSec = document.createElement('div');
    settingsSec.className = 'cs-section';
    const settingsTitle = document.createElement('div');
    settingsTitle.className = 'cs-label';
    settingsTitle.textContent = 'Настройки фона';
    settingsSec.appendChild(settingsTitle);

    if (bg.kind === 'image') {
      const fitRow = document.createElement('div');
      fitRow.className = 'cs-studio-prop-row';
      const fitLbl = document.createElement('span');
      fitLbl.textContent = 'Заполнение';
      const fitSel = document.createElement('select');
      fitSel.className = 'cs-select';
      for (const [val, lbl] of [
        ['stretch', 'Растянуть'],
        ['cover', 'Заполнить (cover)'],
        ['contain', 'Вместить (contain)'],
      ] as const) {
        const o = document.createElement('option');
        o.value = val;
        o.textContent = lbl;
        o.selected = (bg.fit ?? 'stretch') === val;
        fitSel.appendChild(o);
      }
      fitSel.onchange = () => {
        this.opt.onSetBackground({ ...bg, fit: fitSel.value as 'cover' | 'contain' | 'stretch' }, true);
      };
      fitRow.append(fitLbl, fitSel);
      settingsSec.appendChild(fitRow);
    } else if (bg.kind === 'solid') {
      const colRow = document.createElement('div');
      colRow.className = 'cs-studio-prop-row';
      const lbl = document.createElement('span');
      lbl.textContent = 'Цвет';
      const inp = document.createElement('input');
      inp.type = 'color';
      inp.className = 'cs-studio-color';
      inp.value = bg.color;
      inp.oninput = () => this.opt.onSetBackground({ ...bg, color: inp.value }, false);
      inp.onchange = () => this.opt.onSetBackground({ ...bg, color: inp.value }, true);
      colRow.append(lbl, inp);
      settingsSec.appendChild(colRow);
    } else if (bg.kind === 'gradient') {
      const angRow = document.createElement('div');
      angRow.className = 'cs-studio-prop-row';
      const lbl = document.createElement('span');
      lbl.textContent = `Угол (${bg.angle}°)`;
      const rng = document.createElement('input');
      rng.type = 'range';
      rng.className = 'cs-range';
      rng.min = '0';
      rng.max = '360';
      rng.value = String(bg.angle);
      rng.oninput = () => {
        lbl.textContent = `Угол (${rng.value}°)`;
        this.opt.onSetBackground({ ...bg, angle: Number(rng.value) }, false);
      };
      rng.onchange = () => this.opt.onSetBackground({ ...bg, angle: Number(rng.value) }, true);
      angRow.append(lbl, rng);
      settingsSec.appendChild(angRow);

      bg.stops.forEach((st, idx) => {
        const row = document.createElement('div');
        row.className = 'cs-studio-prop-row';
        const sLbl = document.createElement('span');
        sLbl.textContent = `Стоп ${idx + 1} (${Math.round(st.offset * 100)}%)`;
        const col = document.createElement('input');
        col.type = 'color';
        col.className = 'cs-studio-color';
        col.value = st.color;
        const updateStop = (commit: boolean): void => {
          const next = bg.stops.map((s, i) => (i === idx ? { ...s, color: col.value } : s));
          this.opt.onSetBackground({ ...bg, stops: next }, commit);
        };
        col.oninput = () => updateStop(false);
        col.onchange = () => updateStop(true);
        row.append(sLbl, col);
        settingsSec.appendChild(row);
      });
    }

    // Размытие и затемнение
    const blurRow = document.createElement('div');
    blurRow.className = 'cs-studio-prop-row';
    const blurLbl = document.createElement('span');
    blurLbl.textContent = `Размытие (${bg.blur ?? 0})`;
    const blurRng = document.createElement('input');
    blurRng.type = 'range';
    blurRng.className = 'cs-range';
    blurRng.min = '0';
    blurRng.max = '16';
    blurRng.step = '0.5';
    blurRng.value = String(bg.blur ?? 0);
    blurRng.oninput = () => {
      blurLbl.textContent = `Размытие (${blurRng.value})`;
      this.opt.onSetBackground({ ...bg, blur: Number(blurRng.value) }, false);
    };
    blurRng.onchange = () => this.opt.onSetBackground({ ...bg, blur: Number(blurRng.value) }, true);
    blurRow.append(blurLbl, blurRng);

    const dimRow = document.createElement('div');
    dimRow.className = 'cs-studio-prop-row';
    const dimLbl = document.createElement('span');
    dimLbl.textContent = `Затемнение (${Math.round((bg.dim ?? 0) * 100)}%)`;
    const dimRng = document.createElement('input');
    dimRng.type = 'range';
    dimRng.className = 'cs-range';
    dimRng.min = '0';
    dimRng.max = '0.85';
    dimRng.step = '0.05';
    dimRng.value = String(bg.dim ?? 0);
    dimRng.oninput = () => {
      dimLbl.textContent = `Затемнение (${Math.round(Number(dimRng.value) * 100)}%)`;
      this.opt.onSetBackground({ ...bg, dim: Number(dimRng.value) }, false);
    };
    dimRng.onchange = () => this.opt.onSetBackground({ ...bg, dim: Number(dimRng.value) }, true);
    dimRow.append(dimLbl, dimRng);

    settingsSec.append(blurRow, dimRow);
    body.appendChild(settingsSec);
  }

  private renderEffectsTab(body: HTMLElement): void {
    const doc = this.opt.getDoc();
    if (!doc) return;
    const selectedIds = this.opt.getSelectedAssetIds();
    const targetAssetId = selectedIds.length === 1 ? selectedIds[0] : undefined;
    const targetAsset = targetAssetId ? doc.assets.find((a) => a.id === targetAssetId) : undefined;

    const addTitle = document.createElement('div');
    addTitle.className = 'cs-label';
    addTitle.textContent = 'Добавить на сцену';
    const chips = document.createElement('div');
    chips.className = 'cs-studio-effect-chips';
    for (const p of EFFECT_PRESETS) {
      chips.appendChild(uiButton(`+ ${p.label}`, () => this.opt.onAddEffect(p.type, 'scene'), 'default', true));
    }
    body.append(addTitle, chips);

    if (targetAsset) {
      const aSec = document.createElement('div');
      aSec.className = 'cs-section';
      const aLbl = document.createElement('div');
      aLbl.className = 'cs-label';
      aLbl.textContent = `К объекту «${targetAsset.name}»`;
      const aChips = document.createElement('div');
      aChips.className = 'cs-studio-effect-chips';
      for (const p of EFFECT_PRESETS.filter((x) => x.targetable)) {
        aChips.appendChild(uiButton(`+ ${p.label}`, () => this.opt.onAddEffect(p.type, 'asset', targetAsset.id), 'default', true));
      }
      aSec.append(aLbl, aChips);
      body.appendChild(aSec);
    }

    const listSec = document.createElement('div');
    listSec.className = 'cs-section';
    const listTitle = document.createElement('div');
    listTitle.className = 'cs-label';
    listTitle.textContent = `Активные эффекты (${doc.effects.length})`;
    listSec.appendChild(listTitle);

    if (doc.effects.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cs-hint';
      empty.textContent = 'Эффекты ещё не добавлены';
      listSec.appendChild(empty);
    } else {
      for (const ef of doc.effects) {
        listSec.appendChild(this.buildEffectCard(ef, doc));
      }
    }
    body.appendChild(listSec);
  }

  private buildEffectCard(ef: SceneEffect, doc: SceneDocument): HTMLElement {
    const card = document.createElement('div');
    card.className = 'cs-studio-effect-card';

    const head = document.createElement('div');
    head.className = 'cs-studio-effect-head';
    const checkWrap = document.createElement('label');
    checkWrap.className = 'cs-studio-check-inline';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = ef.enabled;
    chk.onchange = () => {
      const next = doc.effects.map((x) => (x.id === ef.id ? { ...x, enabled: chk.checked } : x));
      this.opt.onUpdateEffects(next, true);
    };
    const nameEl = document.createElement('span');
    nameEl.textContent = ef.name;
    checkWrap.append(chk, nameEl);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'cs-icon-btn cs-studio-sm-icon';
    delBtn.title = 'Удалить эффект';
    delBtn.appendChild(trashIcon());
    delBtn.onclick = () => {
      this.opt.onUpdateEffects(doc.effects.filter((x) => x.id !== ef.id), true);
    };
    head.append(checkWrap, delBtn);
    card.appendChild(head);

    const updateParam = (key: string, val: unknown, commit: boolean): void => {
      const next = doc.effects.map((x) =>
        x.id === ef.id ? { ...x, params: { ...x.params, [key]: val } } : x,
      );
      this.opt.onUpdateEffects(next, commit);
    };

    const addSlider = (key: string, label: string, min: number, max: number, step: number, fallback: number): void => {
      const row = document.createElement('div');
      row.className = 'cs-studio-prop-row';
      const val = Number(ef.params[key] ?? fallback);
      const lbl = document.createElement('span');
      lbl.textContent = `${label} (${val})`;
      const inp = document.createElement('input');
      inp.type = 'range';
      inp.className = 'cs-range';
      inp.min = String(min);
      inp.max = String(max);
      inp.step = String(step);
      inp.value = String(val);
      inp.oninput = () => {
        lbl.textContent = `${label} (${inp.value})`;
        updateParam(key, Number(inp.value), false);
      };
      inp.onchange = () => updateParam(key, Number(inp.value), true);
      row.append(lbl, inp);
      card.appendChild(row);
    };

    const addColor = (key: string, label: string, fallback: string): void => {
      const row = document.createElement('div');
      row.className = 'cs-studio-prop-row';
      const lbl = document.createElement('span');
      lbl.textContent = label;
      const inp = document.createElement('input');
      inp.type = 'color';
      inp.className = 'cs-studio-color';
      inp.value = typeof ef.params[key] === 'string' && /^#[0-9a-fA-F]{6}$/.test(ef.params[key] as string)
        ? (ef.params[key] as string)
        : fallback;
      inp.oninput = () => updateParam(key, inp.value, false);
      inp.onchange = () => updateParam(key, inp.value, true);
      row.append(lbl, inp);
      card.appendChild(row);
    };

    if (ef.type === 'snowfall') {
      addSlider('density', 'Плотность', 15, 250, 5, 110);
      addSlider('speed', 'Скорость', 0.2, 2.5, 0.1, 1);
      addSlider('wind', 'Ветер', -40, 40, 1, -5);
      addSlider('size', 'Размер', 0.8, 3, 0.2, 1.4);
      addColor('color', 'Цвет', '#ffffff');
    } else if (ef.type === 'twinkle') {
      addSlider('speed', 'Скорость', 0.5, 8, 0.2, 2.8);
      addSlider('intensity', 'Яркость', 0.2, 2, 0.1, 1);
    } else if (ef.type === 'smoke') {
      addSlider('rate', 'Интенсивность', 1, 12, 1, 5);
      addSlider('speed', 'Скорость', 0.3, 2.5, 0.1, 1);
      addSlider('wind', 'Ветер', -20, 20, 1, 4);
      addColor('color', 'Цвет', '#eef5ff');
    } else if (ef.type === 'glow') {
      addSlider('radius', 'Радиус', 16, 180, 4, 60);
      addSlider('intensity', 'Интенсивность', 0.1, 1, 0.05, 0.5);
      addColor('color', 'Цвет', '#ffe58f');
    } else if (ef.type === 'fog') {
      addSlider('density', 'Плотность', 0.1, 1, 0.05, 0.4);
      addSlider('speed', 'Скорость', 0.2, 2.5, 0.1, 0.8);
      addColor('color', 'Цвет', '#dbeafe');
    } else if (ef.type === 'bokeh') {
      addSlider('count', 'Количество', 6, 48, 2, 18);
      addSlider('size', 'Размер', 8, 42, 2, 18);
      addColor('color', 'Цвет', '#ffe8a3');
    } else if (ef.type === 'parallax') {
      addSlider('strength', 'Сила сдвига', 0, 20, 1, 6);
    } else if (ef.type === 'colorGrading') {
      addSlider('brightness', 'Яркость', 0.5, 1.6, 0.05, 1);
      addSlider('contrast', 'Контраст', 0.5, 1.6, 0.05, 1);
      addSlider('saturation', 'Насыщенность', 0, 2, 0.05, 1);
      addSlider('vignette', 'Виньетка', 0, 0.85, 0.05, 0.25);
      addColor('tint', 'Оттенок', '#ffffff');
    }

    return card;
  }
}
