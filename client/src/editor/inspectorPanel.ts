import {
  BUILTIN_ASSET_BY_ID,
  convertAssetUnit,
  deriveAssetInteraction,
  effectiveAssetInteractive,
  ensureNavigationDefaults,
  sceneToLocation,
  validateLocation,
  type Rect,
  type SceneAnchor,
  type SceneAssetInstance,
  type SceneAssetInteractiveKind,
  type SceneDocument,
  type SceneGroup,
  type Vec2,
} from '@chatscene/shared';
import { copyIcon, eyeIcon, flipHIcon, flipVIcon, lockIcon, trashIcon, uiButton } from '../ui/icons.js';
import type { EditorMode, ZoneSelection } from './canvasController.js';

export interface InspectorPanelOptions {
  getDoc: () => SceneDocument | null;
  getMode: () => EditorMode;
  getSelectedAssetIds: () => string[];
  getSelectedZone: () => ZoneSelection;
  onSelectAssets: (ids: string[]) => void;
  onSelectZone: (zone: ZoneSelection) => void;
  onPatchDoc: (mutator: (doc: SceneDocument) => void, commit: boolean) => void;
  onFocusAssetInDecor?: (assetId: string) => void;
  onDuplicateSelected: () => void;
  onDeleteSelected: () => void;
  onAlignGroup: (op: 'left' | 'cx' | 'right' | 'top' | 'cy' | 'bottom' | 'distX' | 'distY') => void;
  onGroupToggle: () => void;
}

const ANCHOR_GRID: readonly SceneAnchor[] = [
  'top-left',
  'top-center',
  'top-right',
  'center-left',
  'center',
  'center-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
];

export class InspectorPanelView {
  readonly el = document.createElement('aside');

  constructor(private readonly opt: InspectorPanelOptions) {
    this.el.className = 'cs-studio-right';
  }

  render(): void {
    const doc = this.opt.getDoc();
    const layersBox = this.el.querySelector('[data-role="layers"]');
    const propsBox = this.el.querySelector('[data-role="props"]');
    const layersScroll = layersBox ? layersBox.scrollTop : 0;
    const propsScroll = propsBox ? propsBox.scrollTop : 0;

    this.el.replaceChildren();
    if (!doc) return;

    const layersSec = document.createElement('div');
    layersSec.className = 'cs-studio-right-layers';
    layersSec.dataset.role = 'layers';

    const propsSec = document.createElement('div');
    propsSec.className = 'cs-studio-right-props';
    propsSec.dataset.role = 'props';

    if (this.opt.getMode() === 'zones') {
      this.renderZonesList(layersSec, doc);
      this.renderZoneInspector(propsSec, doc);
    } else {
      this.renderLayersList(layersSec, doc);
      this.renderAssetInspector(propsSec, doc);
    }

    this.el.append(layersSec, propsSec);
    layersSec.scrollTop = layersScroll;
    propsSec.scrollTop = propsScroll;
  }

  private renderLayersList(host: HTMLElement, doc: SceneDocument): void {
    const head = document.createElement('div');
    head.className = 'cs-studio-panel-head';
    const title = document.createElement('span');
    title.className = 'cs-label';
    title.textContent = `Слои (${doc.assets.length})`;

    const selectedIds = this.opt.getSelectedAssetIds();
    const grpBtn = uiButton(
      selectedIds.length >= 2 ? 'Сгруппировать' : 'Разгрупп.',
      () => this.opt.onGroupToggle(),
      'ghost',
      true,
    );
    grpBtn.disabled = selectedIds.length === 0;
    head.append(title, grpBtn);
    host.appendChild(head);

    if (doc.assets.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cs-hint';
      empty.textContent = 'На холсте пока нет объектов. Добавьте их из библиотеки слева.';
      host.appendChild(empty);
      return;
    }

    const list = document.createElement('div');
    list.className = 'cs-studio-layers-list';

    const sorted = [...doc.assets].sort((a, b) => b.zOrder - a.zOrder);
    const groupMap = new Map<string, SceneGroup>(doc.groups.map((g) => [g.id, g]));

    for (let i = 0; i < sorted.length; i++) {
      const asset = sorted[i]!;
      const selected = selectedIds.includes(asset.id);
      const row = document.createElement('div');
      row.className = selected ? 'cs-studio-layer-row is-selected' : 'cs-studio-layer-row';
      row.draggable = true;

      row.addEventListener('dragstart', (e) => {
        e.dataTransfer?.setData('application/x-chatscene-layer', asset.id);
      });
      row.addEventListener('dragover', (e) => {
        if (e.dataTransfer?.types.includes('application/x-chatscene-layer')) {
          e.preventDefault();
          row.classList.add('is-drop-target');
        }
      });
      row.addEventListener('dragleave', () => row.classList.remove('is-drop-target'));
      row.addEventListener('drop', (e) => {
        row.classList.remove('is-drop-target');
        const draggedId = e.dataTransfer?.getData('application/x-chatscene-layer');
        if (!draggedId || draggedId === asset.id) return;
        e.preventDefault();
        this.opt.onPatchDoc((d) => {
          const order = [...d.assets].sort((a, b) => b.zOrder - a.zOrder);
          const fromIdx = order.findIndex((x) => x.id === draggedId);
          const toIdx = order.findIndex((x) => x.id === asset.id);
          if (fromIdx < 0 || toIdx < 0) return;
          const [moved] = order.splice(fromIdx, 1);
          order.splice(toIdx, 0, moved!);
          order.forEach((item, idx) => {
            item.zOrder = (order.length - idx) * 10;
          });
        }, true);
      });

      const nameBtn = document.createElement('button');
      nameBtn.type = 'button';
      nameBtn.className = 'cs-studio-layer-name';
      const grp = asset.groupId ? groupMap.get(asset.groupId) : undefined;
      nameBtn.textContent = grp ? `[${grp.name}] ${asset.name}` : asset.name;
      nameBtn.title = 'Клик — выбрать · Двойной клик — переименовать';
      nameBtn.onclick = (e) => {
        if (e.shiftKey) {
          const next = selected ? selectedIds.filter((id) => id !== asset.id) : [...selectedIds, asset.id];
          this.opt.onSelectAssets(next);
        } else {
          this.opt.onSelectAssets([asset.id]);
        }
      };
      nameBtn.ondblclick = () => {
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'cs-input cs-studio-layer-rename';
        inp.value = asset.name;
        inp.maxLength = 64;
        nameBtn.replaceWith(inp);
        inp.focus();
        inp.select();
        const commitRename = (): void => {
          const nextName = inp.value.trim();
          if (nextName && nextName !== asset.name) {
            this.opt.onPatchDoc((d) => {
              const found = d.assets.find((x) => x.id === asset.id);
              if (found) found.name = nextName;
            }, true);
          } else {
            this.render();
          }
        };
        inp.onblur = commitRename;
        inp.onkeydown = (ev) => {
          if (ev.key === 'Enter') inp.blur();
          else if (ev.key === 'Escape') this.render();
        };
      };

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'cs-studio-mini-btn';
      upBtn.textContent = '↑';
      upBtn.title = 'Выше по слою';
      upBtn.disabled = i === 0;
      upBtn.onclick = () => {
        const prev = sorted[i - 1];
        if (!prev) return;
        this.opt.onPatchDoc((d) => {
          const a1 = d.assets.find((x) => x.id === asset.id);
          const a2 = d.assets.find((x) => x.id === prev.id);
          if (!a1 || !a2) return;
          const tmp = a1.zOrder;
          a1.zOrder = a2.zOrder === tmp ? tmp + 1 : a2.zOrder;
          a2.zOrder = tmp;
        }, true);
      };

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'cs-studio-mini-btn';
      downBtn.textContent = '↓';
      downBtn.title = 'Ниже по слою';
      downBtn.disabled = i === sorted.length - 1;
      downBtn.onclick = () => {
        const next = sorted[i + 1];
        if (!next) return;
        this.opt.onPatchDoc((d) => {
          const a1 = d.assets.find((x) => x.id === asset.id);
          const a2 = d.assets.find((x) => x.id === next.id);
          if (!a1 || !a2) return;
          const tmp = a1.zOrder;
          a1.zOrder = a2.zOrder === tmp ? tmp - 1 : a2.zOrder;
          a2.zOrder = tmp;
        }, true);
      };

      const visBtn = document.createElement('button');
      visBtn.type = 'button';
      visBtn.className = asset.hidden ? 'cs-studio-mini-btn is-muted' : 'cs-studio-mini-btn';
      visBtn.title = asset.hidden ? 'Показать слой' : 'Скрыть слой';
      visBtn.appendChild(eyeIcon(!asset.hidden));
      visBtn.onclick = () => {
        this.opt.onPatchDoc((d) => {
          const f = d.assets.find((x) => x.id === asset.id);
          if (f) f.hidden = !f.hidden;
        }, true);
      };

      const lockBtn = document.createElement('button');
      lockBtn.type = 'button';
      lockBtn.className = asset.locked ? 'cs-studio-mini-btn is-warn' : 'cs-studio-mini-btn';
      lockBtn.title = asset.locked ? 'Разблокировать' : 'Заблокировать';
      lockBtn.appendChild(lockIcon(asset.locked));
      lockBtn.onclick = () => {
        this.opt.onPatchDoc((d) => {
          const f = d.assets.find((x) => x.id === asset.id);
          if (f) f.locked = !f.locked;
        }, true);
      };

      row.append(nameBtn, upBtn, downBtn, visBtn, lockBtn);
      list.appendChild(row);
    }

    host.appendChild(list);
  }

  private renderAssetInspector(host: HTMLElement, doc: SceneDocument): void {
    const selectedIds = this.opt.getSelectedAssetIds();
    const selected = selectedIds
      .map((id) => doc.assets.find((a) => a.id === id))
      .filter((a): a is SceneAssetInstance => Boolean(a));

    if (selected.length === 0) {
      const title = document.createElement('div');
      title.className = 'cs-label';
      title.textContent = 'Настройки сцены';
      host.appendChild(title);

      const addTextRow = (label: string, value: string, onCommit: (v: string) => void): void => {
        const sec = document.createElement('div');
        sec.className = 'cs-studio-field';
        const lbl = document.createElement('label');
        lbl.className = 'cs-studio-field-lbl';
        lbl.textContent = label;
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'cs-input';
        inp.value = value;
        inp.onchange = () => onCommit(inp.value);
        sec.append(lbl, inp);
        host.appendChild(sec);
      };

      addTextRow('Название сцены', doc.meta.name, (v) => {
        if (!v.trim()) return;
        this.opt.onPatchDoc((d) => { d.meta.name = v.trim().slice(0, 80); }, true);
      });
      addTextRow('Описание', doc.meta.description, (v) => {
        this.opt.onPatchDoc((d) => { d.meta.description = v.trim().slice(0, 400); }, true);
      });

      const addCheck = (label: string, checked: boolean, onChange: (v: boolean) => void): void => {
        const row = document.createElement('label');
        row.className = 'cs-checkbox-row';
        const inp = document.createElement('input');
        inp.type = 'checkbox';
        inp.checked = checked;
        inp.onchange = () => onChange(inp.checked);
        const span = document.createElement('span');
        span.textContent = label;
        row.append(inp, span);
        host.appendChild(row);
      };

      addCheck('Разрешить снежки на сцене', doc.settings.enableSnowballs, (v) => {
        this.opt.onPatchDoc((d) => { d.settings.enableSnowballs = v; }, true);
      });
      addCheck('Учитывать prefers-reduced-motion', doc.settings.respectReducedMotion, (v) => {
        this.opt.onPatchDoc((d) => { d.settings.respectReducedMotion = v; }, true);
      });

      const pRow = document.createElement('div');
      pRow.className = 'cs-studio-prop-row';
      const pLbl = document.createElement('span');
      pLbl.textContent = `Параллакс (${doc.settings.mouseParallax} px)`;
      const pRng = document.createElement('input');
      pRng.type = 'range';
      pRng.className = 'cs-range';
      pRng.min = '0';
      pRng.max = '24';
      pRng.value = String(doc.settings.mouseParallax);
      pRng.oninput = () => {
        pLbl.textContent = `Параллакс (${pRng.value} px)`;
        this.opt.onPatchDoc((d) => { d.settings.mouseParallax = Number(pRng.value); }, false);
      };
      pRng.onchange = () => this.opt.onPatchDoc((d) => { d.settings.mouseParallax = Number(pRng.value); }, true);
      pRow.append(pLbl, pRng);
      host.appendChild(pRow);
      return;
    }

    if (selected.length > 1) {
      const title = document.createElement('div');
      title.className = 'cs-label';
      title.textContent = `Выбрано объектов: ${selected.length}`;
      host.appendChild(title);

      const alignLabel = document.createElement('div');
      alignLabel.className = 'cs-studio-field-lbl';
      alignLabel.textContent = 'Выравнивание и распределение';
      const alignGrid = document.createElement('div');
      alignGrid.className = 'cs-studio-align-grid';
      const ops: ReadonlyArray<[Parameters<InspectorPanelOptions['onAlignGroup']>[0], string]> = [
        ['left', 'Левый край'],
        ['cx', 'Центр X'],
        ['right', 'Правый край'],
        ['top', 'Верх'],
        ['cy', 'Центр Y'],
        ['bottom', 'Низ'],
        ['distX', 'Распред. X'],
        ['distY', 'Распред. Y'],
      ];
      for (const [op, lbl] of ops) {
        const b = uiButton(lbl, () => this.opt.onAlignGroup(op), 'default', true);
        if ((op === 'distX' || op === 'distY') && selected.length < 3) b.disabled = true;
        alignGrid.appendChild(b);
      }

      const actRow = document.createElement('div');
      actRow.className = 'cs-row';
      actRow.append(
        uiButton('Сгруппировать', () => this.opt.onGroupToggle(), 'default', true),
        uiButton('Дублировать', () => this.opt.onDuplicateSelected(), 'default', true),
        uiButton('Удалить', () => this.opt.onDeleteSelected(), 'danger', true),
      );
      host.append(alignLabel, alignGrid, actRow);
      return;
    }

    // Одиночный объект
    const asset = selected[0]!;
    const head = document.createElement('div');
    head.className = 'cs-studio-panel-head';
    const title = document.createElement('span');
    title.className = 'cs-label';
    title.textContent = 'Свойства объекта';
    const unitWrap = document.createElement('div');
    unitWrap.className = 'cs-studio-segmented';
    for (const u of ['px', '%'] as const) {
      const ub = document.createElement('button');
      ub.type = 'button';
      ub.className = asset.unit === u ? 'cs-studio-seg-btn is-active' : 'cs-studio-seg-btn';
      ub.textContent = u;
      ub.onclick = () => {
        if (asset.unit === u) return;
        this.opt.onPatchDoc((d) => {
          const idx = d.assets.findIndex((x) => x.id === asset.id);
          if (idx >= 0) d.assets[idx] = convertAssetUnit(d.assets[idx]!, u, d.settings.width, d.settings.height);
        }, true);
      };
      unitWrap.appendChild(ub);
    }
    head.append(title, unitWrap);
    host.appendChild(head);

    // Кнопки быстрых действий
    const quick = document.createElement('div');
    quick.className = 'cs-row';
    const flipH = document.createElement('button');
    flipH.type = 'button';
    flipH.className = asset.flipX ? 'cs-icon-btn cs-studio-sm-icon is-active' : 'cs-icon-btn cs-studio-sm-icon';
    flipH.title = 'Отразить по горизонтали';
    flipH.appendChild(flipHIcon());
    flipH.onclick = () => this.opt.onPatchDoc((d) => {
      const f = d.assets.find((x) => x.id === asset.id);
      if (f) f.flipX = !f.flipX;
    }, true);

    const flipV = document.createElement('button');
    flipV.type = 'button';
    flipV.className = asset.flipY ? 'cs-icon-btn cs-studio-sm-icon is-active' : 'cs-icon-btn cs-studio-sm-icon';
    flipV.title = 'Отразить по вертикали';
    flipV.appendChild(flipVIcon());
    flipV.onclick = () => this.opt.onPatchDoc((d) => {
      const f = d.assets.find((x) => x.id === asset.id);
      if (f) f.flipY = !f.flipY;
    }, true);

    const dupBtn = document.createElement('button');
    dupBtn.type = 'button';
    dupBtn.className = 'cs-icon-btn cs-studio-sm-icon';
    dupBtn.title = 'Дублировать (Ctrl+D)';
    dupBtn.appendChild(copyIcon());
    dupBtn.onclick = () => this.opt.onDuplicateSelected();

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'cs-icon-btn cs-studio-sm-icon cs-btn-danger';
    delBtn.title = 'Удалить (Del)';
    delBtn.appendChild(trashIcon());
    delBtn.onclick = () => this.opt.onDeleteSelected();

    quick.append(flipH, flipV, dupBtn, delBtn);
    host.appendChild(quick);

    // Координаты и размеры
    const grid = document.createElement('div');
    grid.className = 'cs-studio-num-grid';
    const addNum = (label: string, val: number, step: number, onCommit: (n: number) => void): void => {
      const cell = document.createElement('label');
      cell.className = 'cs-studio-num-cell';
      const span = document.createElement('span');
      span.textContent = label;
      const inp = document.createElement('input');
      inp.type = 'number';
      inp.className = 'cs-input';
      inp.step = String(step);
      inp.value = String(Math.round(val * 100) / 100);
      inp.onchange = () => {
        const parsed = Number(inp.value);
        if (Number.isFinite(parsed)) onCommit(parsed);
      };
      cell.append(span, inp);
      grid.appendChild(cell);
    };

    const uSuffix = asset.unit;
    addNum(`X (${uSuffix})`, asset.x, asset.unit === '%' ? 0.5 : 1, (v) => {
      this.opt.onPatchDoc((d) => { const f = d.assets.find((x) => x.id === asset.id); if (f) f.x = v; }, true);
    });
    addNum(`Y (${uSuffix})`, asset.y, asset.unit === '%' ? 0.5 : 1, (v) => {
      this.opt.onPatchDoc((d) => { const f = d.assets.find((x) => x.id === asset.id); if (f) f.y = v; }, true);
    });
    addNum(`Ширина (${uSuffix})`, asset.width, 1, (v) => {
      this.opt.onPatchDoc((d) => { const f = d.assets.find((x) => x.id === asset.id); if (f) f.width = Math.max(1, v); }, true);
    });
    addNum(`Высота (${uSuffix})`, asset.height, 1, (v) => {
      this.opt.onPatchDoc((d) => { const f = d.assets.find((x) => x.id === asset.id); if (f) f.height = Math.max(1, v); }, true);
    });
    addNum('Поворот °', asset.rotation, 1, (v) => {
      this.opt.onPatchDoc((d) => { const f = d.assets.find((x) => x.id === asset.id); if (f) f.rotation = v; }, true);
    });
    addNum('Глубина (Z)', asset.zOrder, 5, (v) => {
      this.opt.onPatchDoc((d) => { const f = d.assets.find((x) => x.id === asset.id); if (f) f.zOrder = Math.round(v); }, true);
    });
    host.appendChild(grid);

    // Выбор якоря 3x3
    const anchorRow = document.createElement('div');
    anchorRow.className = 'cs-studio-anchor-row';
    const anchorLbl = document.createElement('span');
    anchorLbl.className = 'cs-studio-field-lbl';
    anchorLbl.textContent = `Якорь: ${asset.anchor}`;
    const anchorBox = document.createElement('div');
    anchorBox.className = 'cs-studio-anchor-grid';
    for (const anc of ANCHOR_GRID) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = asset.anchor === anc ? 'cs-studio-anchor-dot is-active' : 'cs-studio-anchor-dot';
      b.title = anc;
      b.onclick = () => {
        this.opt.onPatchDoc((d) => {
          const f = d.assets.find((x) => x.id === asset.id);
          if (f) f.anchor = anc;
        }, true);
      };
      anchorBox.appendChild(b);
    }
    anchorRow.append(anchorLbl, anchorBox);
    host.appendChild(anchorRow);

    // Прозрачность
    const opRow = document.createElement('div');
    opRow.className = 'cs-studio-prop-row';
    const opLbl = document.createElement('span');
    opLbl.textContent = `Непрозрачность (${Math.round(asset.opacity * 100)}%)`;
    const opRng = document.createElement('input');
    opRng.type = 'range';
    opRng.className = 'cs-range';
    opRng.min = '0';
    opRng.max = '1';
    opRng.step = '0.02';
    opRng.value = String(asset.opacity);
    opRng.oninput = () => {
      opLbl.textContent = `Непрозрачность (${Math.round(Number(opRng.value) * 100)}%)`;
      this.opt.onPatchDoc((d) => { const f = d.assets.find((x) => x.id === asset.id); if (f) f.opacity = Number(opRng.value); }, false);
    };
    opRng.onchange = () => {
      this.opt.onPatchDoc((d) => { const f = d.assets.find((x) => x.id === asset.id); if (f) f.opacity = Number(opRng.value); }, true);
    };
    opRow.append(opLbl, opRng);
    host.appendChild(opRow);

    // Оттенок (tint)
    const tintRow = document.createElement('div');
    tintRow.className = 'cs-studio-prop-row';
    const tintLbl = document.createElement('span');
    tintLbl.textContent = 'Оттенок';
    const tintCtrl = document.createElement('div');
    tintCtrl.className = 'cs-row';
    const tintInp = document.createElement('input');
    tintInp.type = 'color';
    tintInp.className = 'cs-studio-color';
    tintInp.value = asset.tint ?? '#ffffff';
    tintInp.oninput = () => this.opt.onPatchDoc((d) => { const f = d.assets.find((x) => x.id === asset.id); if (f) f.tint = tintInp.value; }, false);
    tintInp.onchange = () => this.opt.onPatchDoc((d) => { const f = d.assets.find((x) => x.id === asset.id); if (f) f.tint = tintInp.value; }, true);
    const resetTint = uiButton('Сброс', () => {
      this.opt.onPatchDoc((d) => { const f = d.assets.find((x) => x.id === asset.id); if (f) delete f.tint; }, true);
    }, 'ghost', true);
    tintCtrl.append(tintInp, resetTint);
    tintRow.append(tintLbl, tintCtrl);
    host.appendChild(tintRow);

    // Вариант и цвета частей пресета
    if (asset.kind === 'preset') {
      const preset = BUILTIN_ASSET_BY_ID.get(asset.assetKey);
      if (preset) {
        if (preset.variants.length > 0) {
          const varRow = document.createElement('div');
          varRow.className = 'cs-studio-prop-row';
          const vLbl = document.createElement('span');
          vLbl.textContent = 'Вариант';
          const vSel = document.createElement('select');
          vSel.className = 'cs-select';
          for (const v of preset.variants) {
            const o = document.createElement('option');
            o.value = v.id;
            o.textContent = v.label;
            o.selected = (asset.variant ?? preset.defaultVariant) === v.id;
            vSel.appendChild(o);
          }
          vSel.onchange = () => {
            this.opt.onPatchDoc((d) => {
              const f = d.assets.find((x) => x.id === asset.id);
              if (f) f.variant = vSel.value;
            }, true);
          };
          varRow.append(vLbl, vSel);
          host.appendChild(varRow);
        }

        if (preset.parts.length > 0) {
          const pHead = document.createElement('div');
          pHead.className = 'cs-studio-panel-head';
          const pTitle = document.createElement('span');
          pTitle.className = 'cs-label';
          pTitle.textContent = 'Цвета частей';
          const pReset = uiButton('Сброс', () => {
            this.opt.onPatchDoc((d) => {
              const f = d.assets.find((x) => x.id === asset.id);
              if (f) delete f.partColors;
            }, true);
          }, 'ghost', true);
          pHead.append(pTitle, pReset);
          host.appendChild(pHead);

          for (const part of preset.parts) {
            const row = document.createElement('div');
            row.className = 'cs-studio-prop-row';
            const lbl = document.createElement('span');
            lbl.textContent = part.label;
            const col = document.createElement('input');
            col.type = 'color';
            col.className = 'cs-studio-color';
            col.value = asset.partColors?.[part.key] ?? part.defaultColor;
            col.onchange = () => {
              this.opt.onPatchDoc((d) => {
                const f = d.assets.find((x) => x.id === asset.id);
                if (!f) return;
                f.partColors = { ...(f.partColors ?? {}), [part.key]: col.value };
              }, true);
            };
            row.append(lbl, col);
            host.appendChild(row);
          }
        }
      }
    }

    // Интерактивность объекта (ёлка, скамейка, снеговик в любом количестве экземпляров)
    const interSec = document.createElement('div');
    interSec.className = 'cs-section';
    const interTitle = document.createElement('div');
    interTitle.className = 'cs-label';
    interTitle.textContent = 'Интерактивность';
    interSec.appendChild(interTitle);

    const activeKind = effectiveAssetInteractive(asset) ?? 'none';
    const kindRow = document.createElement('div');
    kindRow.className = 'cs-studio-prop-row';
    const kindLbl = document.createElement('span');
    kindLbl.textContent = 'Роль на сцене';
    const kindSel = document.createElement('select');
    kindSel.className = 'cs-select';
    for (const [val, lbl] of [
      ['none', 'Обычный декор'],
      ['bench', 'Скамейка (можно сидеть)'],
      ['snowman', 'Снеговик (снежки)'],
      ['christmasTree', 'Новогодняя ёлка'],
    ] as const) {
      const o = document.createElement('option');
      o.value = val;
      o.textContent = lbl;
      o.selected = activeKind === val;
      kindSel.appendChild(o);
    }
    kindSel.onchange = () => {
      const chosen = kindSel.value as SceneAssetInteractiveKind;
      this.opt.onPatchDoc((d) => {
        const f = d.assets.find((x) => x.id === asset.id);
        if (!f) return;
        f.interactive = chosen;
        if (chosen === 'snowman' && !d.settings.enableSnowballs) {
          d.settings.enableSnowballs = true;
        }
      }, true);
    };
    kindRow.append(kindLbl, kindSel);
    interSec.appendChild(kindRow);

    if (activeKind !== 'none') {
      const obsRow = document.createElement('label');
      obsRow.className = 'cs-checkbox-row';
      const obsChk = document.createElement('input');
      obsChk.type = 'checkbox';
      obsChk.checked = asset.interactiveObstacle !== false;
      obsChk.onchange = () => {
        this.opt.onPatchDoc((d) => {
          const f = d.assets.find((x) => x.id === asset.id);
          if (f) f.interactiveObstacle = obsChk.checked;
        }, true);
      };
      const obsSpan = document.createElement('span');
      obsSpan.textContent = 'Блокировать проход (препятствие)';
      obsRow.append(obsChk, obsSpan);
      interSec.appendChild(obsRow);

      const hint = document.createElement('div');
      hint.className = 'cs-hint';
      hint.textContent =
        activeKind === 'bench'
          ? 'Персонажи смогут садиться на любую размещённую скамейку.'
          : activeKind === 'snowman'
            ? 'Каждый снеговик отдельно растёт от снежков и рассыпается на 20-м попадании.'
            : 'Отображается на сцене как интерактивная новогодняя ёлка с препятствием у основания.';
      interSec.appendChild(hint);
    }

    host.appendChild(interSec);
  }

  private renderZonesList(host: HTMLElement, doc: SceneDocument): void {
    const errors = validateLocation(sceneToLocation(doc));
    const status = document.createElement('div');
    status.className = errors.length === 0 ? 'cs-studio-zone-ok' : 'cs-studio-zone-err';
    status.textContent = errors.length === 0 ? 'Все игровые зоны корректны' : errors[0]!;
    host.appendChild(status);

    if (errors.length > 0) {
      const fixBtn = uiButton('Поправить точки автоматически', () => {
        this.opt.onPatchDoc((d) => {
          d.navigation = ensureNavigationDefaults(d.navigation, d.settings.width, d.settings.height);
        }, true);
      }, 'primary', true);
      fixBtn.style.width = '100%';
      host.appendChild(fixBtn);
    }

    const addBar = document.createElement('div');
    addBar.className = 'cs-studio-effect-chips';
    addBar.append(
      uiButton('+ Зона ходьбы', () => {
        this.opt.onPatchDoc((d) => {
          d.navigation.walkable.push({ x: 80, y: 200, w: 220, h: 110 });
          this.opt.onSelectZone({ kind: 'walkable', index: d.navigation.walkable.length - 1 });
        }, true);
      }, 'default', true),
      uiButton('+ Препятствие', () => {
        this.opt.onPatchDoc((d) => {
          d.navigation.obstacles.push({ x: 280, y: 230, w: 56, h: 32 });
          this.opt.onSelectZone({ kind: 'obstacle', index: d.navigation.obstacles.length - 1 });
        }, true);
      }, 'default', true),
      uiButton('+ Ожидание', () => {
        this.opt.onPatchDoc((d) => {
          d.navigation.idleSpots.push({ x: Math.round(d.settings.width / 2), y: Math.round(d.settings.height * 0.72) });
          this.opt.onSelectZone({ kind: 'idleSpot', index: d.navigation.idleSpots.length - 1 });
        }, true);
      }, 'default', true),
      uiButton('+ Сбор', () => {
        this.opt.onPatchDoc((d) => {
          d.navigation.gatherSpots.push({ x: Math.round(d.settings.width / 2), y: Math.round(d.settings.height * 0.78) });
          this.opt.onSelectZone({ kind: 'gatherSpot', index: d.navigation.gatherSpots.length - 1 });
        }, true);
      }, 'default', true),
    );
    host.appendChild(addBar);

    const hintEl = document.createElement('div');
    hintEl.className = 'cs-hint';
    hintEl.textContent = 'Ёлки, скамейки и снеговики добавляются в любом количестве через вкладку «Ассеты».';
    host.appendChild(hintEl);

    const list = document.createElement('div');
    list.className = 'cs-studio-layers-list';
    const sel = this.opt.getSelectedZone();

    const addItem = (label: string, target: NonNullable<ZoneSelection>, active: boolean): void => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = active ? 'cs-studio-zone-item is-selected' : 'cs-studio-zone-item';
      b.textContent = label;
      b.onclick = () => this.opt.onSelectZone(target);
      list.appendChild(b);
    };

    doc.navigation.walkable.forEach((r, i) =>
      addItem(`Ходьба #${i + 1} (${r.w}×${r.h})`, { kind: 'walkable', index: i }, sel?.kind === 'walkable' && sel.index === i),
    );
    doc.navigation.obstacles.forEach((r, i) =>
      addItem(`Препятствие #${i + 1} (${r.w}×${r.h})`, { kind: 'obstacle', index: i }, sel?.kind === 'obstacle' && sel.index === i),
    );
    if (doc.navigation.bench) {
      addItem('Скамейка фона (область)', { kind: 'benchHit' }, sel?.kind === 'benchHit');
      doc.navigation.bench.seats.forEach((s, i) =>
        addItem(`Место скамейки фона #${i + 1} (${s.x},${s.y})`, { kind: 'benchSeat', index: i }, sel?.kind === 'benchSeat' && sel.index === i),
      );
    }

    const groupHidden = new Set(doc.groups.filter((g) => g.hidden).map((g) => g.id));
    for (const a of doc.assets) {
      if (a.hidden || (a.groupId && groupHidden.has(a.groupId))) continue;
      const d = deriveAssetInteraction(a, doc.settings.width, doc.settings.height);
      if (!d) continue;
      const active = sel?.kind === 'assetInteractive' && sel.assetId === a.id;
      if (d.kind === 'bench') {
        addItem(`Скамейка: ${a.name} (${d.bench.seats.length} мест)`, { kind: 'assetInteractive', assetId: a.id }, active);
      } else if (d.kind === 'snowman') {
        addItem(`Снеговик: ${a.name} (${d.snowman.x},${d.snowman.y})`, { kind: 'assetInteractive', assetId: a.id }, active);
      } else if (d.kind === 'christmasTree') {
        addItem(`Ёлка: ${a.name} (${d.pos.x},${d.pos.y})`, { kind: 'assetInteractive', assetId: a.id }, active);
      }
    }

    addItem(`Вход (${doc.navigation.entrance.x},${doc.navigation.entrance.y})`, { kind: 'entrance' }, sel?.kind === 'entrance');
    addItem(`Выход (${doc.navigation.exit.x},${doc.navigation.exit.y})`, { kind: 'exit' }, sel?.kind === 'exit');
    if (doc.navigation.snowman) {
      addItem(`Снеговик (точка) (${doc.navigation.snowman.x},${doc.navigation.snowman.y})`, { kind: 'snowman' }, sel?.kind === 'snowman');
    }
    if (doc.navigation.christmasTree) {
      addItem(`Ёлка (точка) (${doc.navigation.christmasTree.x},${doc.navigation.christmasTree.y})`, { kind: 'christmasTree' }, sel?.kind === 'christmasTree');
    }
    doc.navigation.idleSpots.forEach((p, i) =>
      addItem(`Ожидание #${i + 1} (${p.x},${p.y})`, { kind: 'idleSpot', index: i }, sel?.kind === 'idleSpot' && sel.index === i),
    );
    doc.navigation.gatherSpots.forEach((p, i) =>
      addItem(`Сбор #${i + 1} (${p.x},${p.y})`, { kind: 'gatherSpot', index: i }, sel?.kind === 'gatherSpot' && sel.index === i),
    );

    host.appendChild(list);
  }

  private renderZoneInspector(host: HTMLElement, doc: SceneDocument): void {
    const sel = this.opt.getSelectedZone();
    if (!sel) {
      const p = document.createElement('p');
      p.className = 'cs-hint';
      p.textContent = 'Выберите зону или точку на холсте либо в списке выше, чтобы перетащить её или изменить размеры.';
      host.appendChild(p);
      return;
    }

    if (sel.kind === 'assetInteractive') {
      const asset = doc.assets.find((a) => a.id === sel.assetId);
      if (!asset) return;
      const derived = deriveAssetInteraction(asset, doc.settings.width, doc.settings.height);
      const title = document.createElement('div');
      title.className = 'cs-label';
      title.textContent = `Объект: ${asset.name}`;
      host.appendChild(title);

      const info = document.createElement('p');
      info.className = 'cs-hint';
      if (derived?.kind === 'bench') {
        info.textContent = `Интерактивная скамейка · мест: ${derived.bench.seats.length}. Переместите или масштабируйте сам объект на вкладке «Декор».`;
      } else if (derived?.kind === 'snowman') {
        info.textContent = `Интерактивный снеговик (${derived.snowman.x}, ${derived.snowman.y}). Положение и размер задаются на вкладке «Декор».`;
      } else if (derived?.kind === 'christmasTree') {
        info.textContent = `Интерактивная ёлка (${derived.pos.x}, ${derived.pos.y}). Положение и размер задаются на вкладке «Декор».`;
      } else {
        info.textContent = 'Параметры зоны привязаны к объекту на холсте.';
      }
      host.appendChild(info);

      if (this.opt.onFocusAssetInDecor) {
        host.appendChild(uiButton('Редактировать в «Декоре»', () => this.opt.onFocusAssetInDecor?.(asset.id), 'primary', true));
      }
      return;
    }

    const nav = doc.navigation;
    const title = document.createElement('div');
    title.className = 'cs-label';
    title.textContent = 'Параметры зоны';
    host.appendChild(title);

    const grid = document.createElement('div');
    grid.className = 'cs-studio-num-grid';

    const editRect = (getR: (d: SceneDocument) => Rect | undefined, allowDelete?: (d: SceneDocument) => void): void => {
      const r = getR(doc);
      if (!r) return;
      for (const [k, lbl, minVal] of [
        ['x', 'X', 0],
        ['y', 'Y', 0],
        ['w', 'Ширина', 10],
        ['h', 'Высота', 10],
      ] as const) {
        const cell = document.createElement('label');
        cell.className = 'cs-studio-num-cell';
        const s = document.createElement('span');
        s.textContent = lbl;
        const inp = document.createElement('input');
        inp.type = 'number';
        inp.className = 'cs-input';
        inp.value = String(r[k]);
        inp.onchange = () => {
          const val = Number(inp.value);
          if (!Number.isFinite(val)) return;
          this.opt.onPatchDoc((d) => {
            const target = getR(d);
            if (target) target[k] = Math.max(minVal, Math.round(val));
          }, true);
        };
        cell.append(s, inp);
        grid.appendChild(cell);
      }
      host.appendChild(grid);
      if (allowDelete) {
        host.appendChild(uiButton('Удалить элемент', () => {
          this.opt.onPatchDoc((d) => allowDelete(d), true);
          this.opt.onSelectZone(null);
        }, 'danger', true));
      }
    };

    const editPoint = (getP: (d: SceneDocument) => Vec2 | undefined, allowDelete?: (d: SceneDocument) => void): void => {
      const pt = getP(doc);
      if (!pt) return;
      for (const [k, lbl] of [['x', 'X'], ['y', 'Y']] as const) {
        const cell = document.createElement('label');
        cell.className = 'cs-studio-num-cell';
        const s = document.createElement('span');
        s.textContent = lbl;
        const inp = document.createElement('input');
        inp.type = 'number';
        inp.className = 'cs-input';
        inp.value = String(pt[k]);
        inp.onchange = () => {
          const val = Number(inp.value);
          if (!Number.isFinite(val)) return;
          this.opt.onPatchDoc((d) => {
            const target = getP(d);
            if (target) target[k] = Math.round(val);
          }, true);
        };
        cell.append(s, inp);
        grid.appendChild(cell);
      }
      host.appendChild(grid);
      if (allowDelete) {
        host.appendChild(uiButton('Удалить точку', () => {
          this.opt.onPatchDoc((d) => allowDelete(d), true);
          this.opt.onSelectZone(null);
        }, 'danger', true));
      }
    };

    if (sel.kind === 'walkable') {
      editRect(
        (d) => d.navigation.walkable[sel.index],
        nav.walkable.length > 1 ? (d) => { d.navigation.walkable.splice(sel.index, 1); } : undefined,
      );
    } else if (sel.kind === 'obstacle') {
      editRect(
        (d) => d.navigation.obstacles[sel.index],
        (d) => { d.navigation.obstacles.splice(sel.index, 1); },
      );
    } else if (sel.kind === 'benchHit') {
      editRect(
        (d) => d.navigation.bench?.hitArea,
        (d) => { delete d.navigation.bench; },
      );
    } else if (sel.kind === 'benchSeat') {
      editPoint((d) => d.navigation.bench?.seats[sel.index]);
    } else if (sel.kind === 'entrance') {
      editPoint((d) => d.navigation.entrance);
    } else if (sel.kind === 'exit') {
      editPoint((d) => d.navigation.exit);
    } else if (sel.kind === 'snowman') {
      editPoint((d) => d.navigation.snowman, (d) => { delete d.navigation.snowman; });
    } else if (sel.kind === 'christmasTree') {
      editPoint((d) => d.navigation.christmasTree, (d) => { delete d.navigation.christmasTree; });
    } else if (sel.kind === 'idleSpot') {
      editPoint(
        (d) => d.navigation.idleSpots[sel.index],
        nav.idleSpots.length > 1 ? (d) => { d.navigation.idleSpots.splice(sel.index, 1); } : undefined,
      );
    } else if (sel.kind === 'gatherSpot') {
      editPoint(
        (d) => d.navigation.gatherSpots[sel.index],
        nav.gatherSpots.length > 1 ? (d) => { d.navigation.gatherSpots.splice(sel.index, 1); } : undefined,
      );
    }
  }
}
