import {
  SKIN_PART_META,
  normalizeSkinSlotOrder,
  normalizeTwitchLogin,
  slotForSkinPart,
  type AtlasRegion,
  type RigPartName,
  type RigSlotName,
  type SkinDocument,
  type SkinVisibility,
} from '@chatscene/shared';
import { uiButton } from '../ui/icons.js';

export interface SkinInspectorCallbacks {
  onUpdateRegion: (part: RigPartName, patch: Partial<AtlasRegion>, commitHistory?: boolean) => void;
  onFlipPartX: (part: RigPartName) => void;
  onBakePartScale: (part: RigPartName) => void;
  onCopyScaleToHeadVariants: (sourcePart: RigPartName) => void;
  onMoveSlotDepth: (slot: RigSlotName, delta: 1 | -1) => void;
  onUpdateSettings: (patch: Partial<Pick<SkinDocument, 'rigScale' | 'height'>> & {
    name?: string;
    description?: string;
    visibility?: SkinVisibility;
    inDefaults?: boolean;
    twitchLogins?: string[];
  }, commitHistory?: boolean) => void;
  onResetBuiltin: () => void;
  onNotify: (msg: string) => void;
}

interface LiveBindings {
  sync: (doc: SkinDocument, part: RigPartName) => void;
}

const SCALE_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

export class SkinInspectorPanel {
  private readonly root = document.createElement('div');
  private readonly body = document.createElement('div');
  private doc: SkinDocument | null = null;
  private selectedPart: RigPartName = 'head';
  private lockAspect = true;
  private renderedKey = '';
  private live: LiveBindings | null = null;

  constructor(private readonly cb: SkinInspectorCallbacks) {
    this.root.className = 'cs-studio-right';
    this.body.className = 'cs-studio-right-props';
    this.root.appendChild(this.body);
  }

  get element(): HTMLElement {
    return this.root;
  }

  setState(doc: SkinDocument, selectedPart: RigPartName): void {
    this.doc = doc;
    this.selectedPart = selectedPart;
    const region = doc.parts[selectedPart];
    const hasGraphic = Boolean(region && region.w > 0 && region.h > 0);
    const nextKey = [
      doc.meta.id,
      selectedPart,
      hasGraphic ? '1' : '0',
      this.lockAspect ? 'L' : 'F',
      doc.meta.isBuiltin && doc.meta.hasOverride ? 'R' : '0',
      doc.access.twitchLogins.join(','),
    ].join('|');

    if (this.renderedKey === nextKey && this.live) {
      this.live.sync(doc, selectedPart);
      return;
    }
    this.renderedKey = nextKey;
    this.render();
  }

  private numField(
    label: string,
    val: number,
    opts: { min?: number; max?: number; step?: number; onInput: (v: number) => void; onCommit?: (v: number) => void },
  ): { cell: HTMLElement; input: HTMLInputElement } {
    const cell = document.createElement('label');
    cell.className = 'cs-studio-num-cell';
    const span = document.createElement('span');
    span.textContent = label;
    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'cs-input';
    input.value = String(val);
    if (opts.min !== undefined) input.min = String(opts.min);
    if (opts.max !== undefined) input.max = String(opts.max);
    if (opts.step !== undefined) input.step = String(opts.step);
    input.oninput = () => {
      const n = Number(input.value);
      if (Number.isFinite(n)) opts.onInput(n);
    };
    input.onchange = () => {
      const n = Number(input.value);
      if (Number.isFinite(n)) (opts.onCommit ?? opts.onInput)(n);
    };
    cell.append(span, input);
    return { cell, input };
  }

  private setInputIfIdle(input: HTMLInputElement, nextVal: string): void {
    if (document.activeElement === input) return;
    if (input.value !== nextVal) input.value = nextVal;
  }

  private render(): void {
    this.body.replaceChildren();
    const doc = this.doc;
    if (!doc) return;

    const part = this.selectedPart;
    const meta = SKIN_PART_META[part];
    const region = doc.parts[part];
    const slot = slotForSkinPart(part);

    const updaters: Array<(d: SkinDocument, p: RigPartName) => void> = [];

    // 1. Выбранная деталь: глубина, масштаб, пивот, рамка в атласе
    const partSec = document.createElement('div');
    partSec.className = 'cs-section';

    const pTitle = document.createElement('div');
    pTitle.className = 'cs-label';
    pTitle.textContent = `Деталь: ${meta.label}`;
    partSec.appendChild(pTitle);

    // Быстрое управление глубиной (порядком слоёв)
    const depthRow = document.createElement('div');
    depthRow.className = 'cs-skin-depth-row';
    const depthLabel = document.createElement('span');
    depthLabel.className = 'cs-skin-depth-label';
    const depthBtns = document.createElement('div');
    depthBtns.className = 'cs-skin-part-actions';
    const depthBackBtn = uiButton('↓ Дальше', () => this.cb.onMoveSlotDepth(slot, -1), 'ghost', true);
    const depthFwdBtn = uiButton('↑ Ближе', () => this.cb.onMoveSlotDepth(slot, 1), 'ghost', true);
    depthBtns.append(depthBackBtn, depthFwdBtn);
    depthRow.append(depthLabel, depthBtns);
    partSec.appendChild(depthRow);

    updaters.push((d, p) => {
      const s = slotForSkinPart(p);
      const order = normalizeSkinSlotOrder(d.slotOrder);
      const idx = order.indexOf(s);
      depthLabel.textContent = `Глубина (${s}): ${idx + 1} из ${order.length}`;
      depthBackBtn.disabled = idx <= 0;
      depthFwdBtn.disabled = idx >= order.length - 1;
    });

    if (region && region.w > 0 && region.h > 0) {
      // Гибкое масштабирование элемента
      const scaleBox = document.createElement('div');
      scaleBox.className = 'cs-skin-scale-box';

      const scaleHead = document.createElement('div');
      scaleHead.className = 'cs-skin-scale-head';
      const scaleTitle = document.createElement('span');
      scaleTitle.className = 'cs-studio-field-lbl';
      scaleTitle.textContent = 'Масштаб элемента';

      const scaleHeadBtns = document.createElement('div');
      scaleHeadBtns.className = 'cs-skin-part-actions';
      const lockBtn = document.createElement('button');
      lockBtn.type = 'button';
      lockBtn.className = this.lockAspect ? 'cs-studio-cat-btn is-active' : 'cs-studio-cat-btn';
      lockBtn.textContent = this.lockAspect ? '🔒 Пропорции' : '🔓 Свободно';
      lockBtn.title = 'Связывать или раздельно менять масштаб по X и Y';
      lockBtn.onclick = () => {
        this.lockAspect = !this.lockAspect;
        this.renderedKey = '';
        this.render();
      };
      const resetScaleBtn = document.createElement('button');
      resetScaleBtn.type = 'button';
      resetScaleBtn.className = 'cs-studio-cat-btn';
      resetScaleBtn.textContent = '100%';
      resetScaleBtn.title = 'Сбросить масштаб элемента к 100%';
      resetScaleBtn.onclick = () => this.cb.onUpdateRegion(part, { sx: undefined, sy: undefined }, true);
      scaleHeadBtns.append(lockBtn, resetScaleBtn);
      scaleHead.append(scaleTitle, scaleHeadBtns);

      const sliderRow = document.createElement('div');
      sliderRow.className = 'cs-skin-slider-row';
      const scaleSlider = document.createElement('input');
      scaleSlider.type = 'range';
      scaleSlider.className = 'cs-skin-range';
      scaleSlider.min = '10';
      scaleSlider.max = '300';
      scaleSlider.step = '1';

      const effectivePxEl = document.createElement('span');
      effectivePxEl.className = 'cs-skin-scale-readout';

      const applyUniformPct = (pct: number, commit: boolean): void => {
        const d = this.doc;
        const cur = d?.parts[part];
        if (!cur) return;
        const clampedPct = Math.max(10, Math.min(500, pct));
        const curSx = cur.sx ?? 1;
        const curSy = cur.sy ?? 1;
        const base = Math.max(0.05, (curSx + curSy) / 2);
        const factor = (clampedPct / 100) / base;
        const nextSx = this.lockAspect
          ? Math.max(0.1, Math.min(5, Math.round(curSx * factor * 100) / 100))
          : Math.max(0.1, Math.min(5, Math.round((clampedPct / 100) * 100) / 100));
        const nextSy = this.lockAspect
          ? Math.max(0.1, Math.min(5, Math.round(curSy * factor * 100) / 100))
          : nextSx;
        this.cb.onUpdateRegion(
          part,
          {
            sx: Math.abs(nextSx - 1) < 0.005 ? undefined : nextSx,
            sy: Math.abs(nextSy - 1) < 0.005 ? undefined : nextSy,
          },
          commit,
        );
      };

      scaleSlider.oninput = () => applyUniformPct(Number(scaleSlider.value) || 100, false);
      scaleSlider.onchange = () => applyUniformPct(Number(scaleSlider.value) || 100, true);
      sliderRow.append(scaleSlider, effectivePxEl);

      const scaleXYGrid = document.createElement('div');
      scaleXYGrid.className = 'cs-studio-num-grid';

      const applyAxisPct = (axis: 'sx' | 'sy', rawPct: number, commit: boolean): void => {
        const cur = this.doc?.parts[part];
        if (!cur) return;
        const val = Math.max(0.1, Math.min(5, Math.round((rawPct / 100) * 100) / 100));
        if (this.lockAspect) {
          const curVal = axis === 'sx' ? (cur.sx ?? 1) : (cur.sy ?? 1);
          const otherVal = axis === 'sx' ? (cur.sy ?? 1) : (cur.sx ?? 1);
          const ratio = curVal > 0.05 ? otherVal / curVal : 1;
          const otherNext = Math.max(0.1, Math.min(5, Math.round(val * ratio * 100) / 100));
          const sx = axis === 'sx' ? val : otherNext;
          const sy = axis === 'sy' ? val : otherNext;
          this.cb.onUpdateRegion(
            part,
            {
              sx: Math.abs(sx - 1) < 0.005 ? undefined : sx,
              sy: Math.abs(sy - 1) < 0.005 ? undefined : sy,
            },
            commit,
          );
        } else {
          this.cb.onUpdateRegion(
            part,
            { [axis]: Math.abs(val - 1) < 0.005 ? undefined : val },
            commit,
          );
        }
      };

      const scaleXField = this.numField('Масштаб X (%)', Math.round((region.sx ?? 1) * 100), {
        min: 10,
        max: 500,
        step: 1,
        onInput: (v) => applyAxisPct('sx', v, false),
        onCommit: (v) => applyAxisPct('sx', v, true),
      });
      const scaleYField = this.numField('Масштаб Y (%)', Math.round((region.sy ?? 1) * 100), {
        min: 10,
        max: 500,
        step: 1,
        onInput: (v) => applyAxisPct('sy', v, false),
        onCommit: (v) => applyAxisPct('sy', v, true),
      });
      scaleXYGrid.append(scaleXField.cell, scaleYField.cell);

      const scalePresetsRow = document.createElement('div');
      scalePresetsRow.className = 'cs-studio-cat-row';
      const presetBtns: Array<{ btn: HTMLButtonElement; val: number }> = [];
      for (const s of SCALE_PRESETS) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'cs-studio-cat-btn';
        b.textContent = `${Math.round(s * 100)}%`;
        b.onclick = () => this.cb.onUpdateRegion(
          part,
          {
            sx: Math.abs(s - 1) < 0.005 ? undefined : s,
            sy: Math.abs(s - 1) < 0.005 ? undefined : s,
          },
          true,
        );
        scalePresetsRow.appendChild(b);
        presetBtns.push({ btn: b, val: s });
      }

      const xformRow = document.createElement('div');
      xformRow.className = 'cs-studio-cat-row';
      const flipBtn = uiButton('Отразить ↔', () => this.cb.onFlipPartX(part), 'default', true);
      const bakeBtn = uiButton('Запечь в атлас', () => this.cb.onBakePartScale(part), 'ghost', true);
      bakeBtn.title = 'Пересчитать размер пикселей в атласе и сбросить масштаб к 100%';
      xformRow.append(flipBtn, bakeBtn);
      if (part.startsWith('head')) {
        const headSyncBtn = uiButton('→ Все лица', () => this.cb.onCopyScaleToHeadVariants(part), 'ghost', true);
        headSyncBtn.title = 'Применить текущий масштаб к морганию и всем эмоциям лица';
        xformRow.appendChild(headSyncBtn);
      }

      scaleBox.append(scaleHead, sliderRow, scaleXYGrid, scalePresetsRow, xformRow);

      // Пивот и рамка в атласе
      const pivotGrid = document.createElement('div');
      pivotGrid.className = 'cs-studio-num-grid';
      const axField = this.numField('Пивот X (ax)', region.ax, {
        min: -256,
        max: 2048,
        step: 0.5,
        onInput: (v) => this.cb.onUpdateRegion(part, { ax: Math.round(v * 10) / 10 }, false),
        onCommit: (v) => this.cb.onUpdateRegion(part, { ax: Math.round(v * 10) / 10 }, true),
      });
      const ayField = this.numField('Пивот Y (ay)', region.ay, {
        min: -256,
        max: 2048,
        step: 0.5,
        onInput: (v) => this.cb.onUpdateRegion(part, { ay: Math.round(v * 10) / 10 }, false),
        onCommit: (v) => this.cb.onUpdateRegion(part, { ay: Math.round(v * 10) / 10 }, true),
      });
      pivotGrid.append(axField.cell, ayField.cell);

      const quickPivots = document.createElement('div');
      quickPivots.className = 'cs-studio-cat-row';
      const presets: Array<{ label: string; get: (r: AtlasRegion) => { ax: number; ay: number } }> = [
        { label: 'Центр', get: (r) => ({ ax: Math.round(r.w / 2), ay: Math.round(r.h / 2) }) },
        { label: 'Низ-центр', get: (r) => ({ ax: Math.round(r.w / 2), ay: Math.max(1, r.h - 2) }) },
        { label: 'Верх-центр', get: (r) => ({ ax: Math.round(r.w / 2), ay: 2 }) },
      ];
      for (const pr of presets) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'cs-studio-cat-btn';
        b.textContent = pr.label;
        b.onclick = () => {
          const cur = this.doc?.parts[part];
          if (cur) this.cb.onUpdateRegion(part, pr.get(cur), true);
        };
        quickPivots.appendChild(b);
      }

      const rectGrid = document.createElement('div');
      rectGrid.className = 'cs-studio-num-grid';
      const xField = this.numField('Атлас X', region.x, {
        min: 0,
        max: 4096,
        step: 1,
        onInput: (v) => this.cb.onUpdateRegion(part, { x: Math.max(0, Math.round(v)) }, false),
        onCommit: (v) => this.cb.onUpdateRegion(part, { x: Math.max(0, Math.round(v)) }, true),
      });
      const yField = this.numField('Атлас Y', region.y, {
        min: 0,
        max: 4096,
        step: 1,
        onInput: (v) => this.cb.onUpdateRegion(part, { y: Math.max(0, Math.round(v)) }, false),
        onCommit: (v) => this.cb.onUpdateRegion(part, { y: Math.max(0, Math.round(v)) }, true),
      });
      const wField = this.numField('Ширина W', region.w, {
        min: 1,
        max: 2048,
        step: 1,
        onInput: (v) => this.cb.onUpdateRegion(part, { w: Math.max(1, Math.round(v)) }, false),
        onCommit: (v) => this.cb.onUpdateRegion(part, { w: Math.max(1, Math.round(v)) }, true),
      });
      const hField = this.numField('Высота H', region.h, {
        min: 1,
        max: 2048,
        step: 1,
        onInput: (v) => this.cb.onUpdateRegion(part, { h: Math.max(1, Math.round(v)) }, false),
        onCommit: (v) => this.cb.onUpdateRegion(part, { h: Math.max(1, Math.round(v)) }, true),
      });
      rectGrid.append(xField.cell, yField.cell, wField.cell, hField.cell);

      partSec.append(scaleBox, pivotGrid, quickPivots, rectGrid);

      updaters.push((d, p) => {
        const r = d.parts[p];
        if (!r) return;
        const sx = r.sx ?? 1;
        const sy = r.sy ?? 1;
        const avgPct = Math.round(((sx + sy) / 2) * 100);
        this.setInputIfIdle(scaleSlider, String(Math.max(10, Math.min(300, avgPct))));
        this.setInputIfIdle(scaleXField.input, String(Math.round(sx * 100)));
        this.setInputIfIdle(scaleYField.input, String(Math.round(sy * 100)));
        effectivePxEl.textContent = `${Math.round(r.w * sx)}×${Math.round(r.h * sy)} px`;
        const isDefaultScale = Math.abs(sx - 1) < 0.005 && Math.abs(sy - 1) < 0.005;
        resetScaleBtn.disabled = isDefaultScale;
        bakeBtn.disabled = isDefaultScale;
        for (const item of presetBtns) {
          item.btn.classList.toggle('is-active', Math.abs(sx - item.val) < 0.01 && Math.abs(sy - item.val) < 0.01);
        }
        this.setInputIfIdle(axField.input, String(r.ax));
        this.setInputIfIdle(ayField.input, String(r.ay));
        this.setInputIfIdle(xField.input, String(r.x));
        this.setInputIfIdle(yField.input, String(r.y));
        this.setInputIfIdle(wField.input, String(r.w));
        this.setInputIfIdle(hField.input, String(r.h));
      });
    } else {
      const empty = document.createElement('p');
      empty.className = 'cs-hint';
      empty.textContent = 'Для этой детали ещё не загружена графика. Загрузите PNG/SVG или скопируйте из другой детали.';
      partSec.appendChild(empty);
    }

    const divider = document.createElement('hr');
    divider.className = 'cs-skin-divider';

    // 2. Свойства скина, общий масштаб, доступ и привязка Twitch
    const setSec = document.createElement('div');
    setSec.className = 'cs-section';

    const sTitle = document.createElement('div');
    sTitle.className = 'cs-label';
    sTitle.textContent = 'Параметры скина и доступ';
    setSec.appendChild(sTitle);

    const nameField = document.createElement('label');
    nameField.className = 'cs-studio-field';
    const nameLbl = document.createElement('span');
    nameLbl.className = 'cs-studio-field-lbl';
    nameLbl.textContent = 'Название';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'cs-input';
    nameInput.maxLength = 64;
    nameInput.value = doc.meta.name;
    nameInput.oninput = () => this.cb.onUpdateSettings({ name: nameInput.value }, false);
    nameInput.onchange = () => this.cb.onUpdateSettings({ name: nameInput.value.trim() || doc.meta.id }, true);
    nameField.append(nameLbl, nameInput);

    const descField = document.createElement('label');
    descField.className = 'cs-studio-field';
    const descLbl = document.createElement('span');
    descLbl.className = 'cs-studio-field-lbl';
    descLbl.textContent = 'Описание';
    const descInput = document.createElement('input');
    descInput.type = 'text';
    descInput.className = 'cs-input';
    descInput.maxLength = 200;
    descInput.placeholder = 'Короткое описание скина…';
    descInput.value = doc.meta.description;
    descInput.oninput = () => this.cb.onUpdateSettings({ description: descInput.value }, false);
    descInput.onchange = () => this.cb.onUpdateSettings({ description: descInput.value.trim() }, true);
    descField.append(descLbl, descInput);

    const metricsGrid = document.createElement('div');
    metricsGrid.className = 'cs-studio-num-grid';
    const rigScaleField = this.numField('Масштаб рига', doc.rigScale, {
      min: 0.1,
      max: 2.5,
      step: 0.05,
      onInput: (v) => this.cb.onUpdateSettings({ rigScale: v }, false),
      onCommit: (v) => this.cb.onUpdateSettings({ rigScale: v }, true),
    });
    const heightField = this.numField('Высота (мир)', doc.height, {
      min: 14,
      max: 96,
      step: 1,
      onInput: (v) => this.cb.onUpdateSettings({ height: Math.round(v) }, false),
      onCommit: (v) => this.cb.onUpdateSettings({ height: Math.round(v) }, true),
    });
    metricsGrid.append(rigScaleField.cell, heightField.cell);

    const rigSliderRow = document.createElement('div');
    rigSliderRow.className = 'cs-skin-slider-row';
    const rigSlider = document.createElement('input');
    rigSlider.type = 'range';
    rigSlider.className = 'cs-skin-range';
    rigSlider.min = '0.1';
    rigSlider.max = '2.5';
    rigSlider.step = '0.02';
    rigSlider.value = String(doc.rigScale);
    rigSlider.oninput = () => this.cb.onUpdateSettings({ rigScale: Number(rigSlider.value) || 0.5 }, false);
    rigSlider.onchange = () => this.cb.onUpdateSettings({ rigScale: Number(rigSlider.value) || 0.5 }, true);
    const rigReadout = document.createElement('span');
    rigReadout.className = 'cs-skin-scale-readout';
    rigSliderRow.append(rigSlider, rigReadout);

    const scalePresets = document.createElement('div');
    scalePresets.className = 'cs-studio-cat-row';
    const rigPresetBtns: Array<{ btn: HTMLButtonElement; v: number }> = [];
    for (const preset of [
      { label: '0.25 (4× HD)', v: 0.25 },
      { label: '0.5 (2×)', v: 0.5 },
      { label: '1.0 (1×)', v: 1 },
      { label: '1.5', v: 1.5 },
    ]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'cs-studio-cat-btn';
      b.textContent = preset.label;
      b.onclick = () => this.cb.onUpdateSettings({ rigScale: preset.v }, true);
      scalePresets.appendChild(b);
      rigPresetBtns.push({ btn: b, v: preset.v });
    }

    const visField = document.createElement('label');
    visField.className = 'cs-studio-field';
    const visLbl = document.createElement('span');
    visLbl.className = 'cs-studio-field-lbl';
    visLbl.textContent = 'Режим видимости';
    const visSel = document.createElement('select');
    visSel.className = 'cs-select';
    const visOptions: Array<{ v: SkinVisibility; label: string }> = [
      { v: 'public', label: 'Публичный — доступен всем в пикере' },
      { v: 'private', label: 'Приватный — владельцам и админам' },
      { v: 'hidden', label: 'Скрытый — не показывать в общем списке' },
      { v: 'bot', label: 'Бот — служебный скин' },
    ];
    for (const o of visOptions) {
      const opt = document.createElement('option');
      opt.value = o.v;
      opt.textContent = o.label;
      opt.selected = doc.access.visibility === o.v;
      visSel.appendChild(opt);
    }
    visSel.onchange = () => this.cb.onUpdateSettings({ visibility: visSel.value as SkinVisibility }, true);
    visField.append(visLbl, visSel);

    const defRow = document.createElement('label');
    defRow.className = 'cs-checkbox-row';
    const defCb = document.createElement('input');
    defCb.type = 'checkbox';
    defCb.checked = doc.access.inDefaults;
    defCb.onchange = () => this.cb.onUpdateSettings({ inDefaults: defCb.checked }, true);
    const defText = document.createElement('span');
    defText.textContent = 'Выдавать случайным гостям/новичкам (defaults)';
    defRow.append(defCb, defText);

    // Привязка Twitch-логинов
    const twitchField = document.createElement('div');
    twitchField.className = 'cs-studio-field';
    const twitchLbl = document.createElement('span');
    twitchLbl.className = 'cs-studio-field-lbl';
    twitchLbl.textContent = 'Привязанные Twitch-логины';

    const addForm = document.createElement('form');
    addForm.className = 'cs-form-row';
    const loginInput = document.createElement('input');
    loginInput.type = 'text';
    loginInput.className = 'cs-input';
    loginInput.placeholder = '@twitch_login';
    loginInput.maxLength = 32;
    const addBtn = uiButton('+', () => undefined, 'primary', true);
    addBtn.type = 'submit';
    addForm.append(loginInput, addBtn);
    addForm.onsubmit = (e) => {
      e.preventDefault();
      const norm = normalizeTwitchLogin(loginInput.value);
      if (!norm) {
        this.cb.onNotify('Введите корректный Twitch-логин (латиница, цифры, _)');
        return;
      }
      const curLogins = this.doc?.access.twitchLogins ?? [];
      if (!curLogins.includes(norm)) {
        this.cb.onUpdateSettings({ twitchLogins: [...curLogins, norm] }, true);
      }
      loginInput.value = '';
    };

    const chips = document.createElement('div');
    chips.className = 'cs-skin-chips';
    if (doc.access.twitchLogins.length === 0) {
      const none = document.createElement('span');
      none.className = 'cs-hint';
      none.textContent = 'Не привязан к конкретным аккаунтам';
      chips.appendChild(none);
    } else {
      for (const login of doc.access.twitchLogins) {
        const chip = document.createElement('span');
        chip.className = 'cs-skin-chip';
        const txt = document.createElement('span');
        txt.textContent = `@${login}`;
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.textContent = '×';
        rm.setAttribute('aria-label', `Отвязать @${login}`);
        rm.onclick = () => {
          const curLogins = this.doc?.access.twitchLogins ?? [];
          this.cb.onUpdateSettings(
            { twitchLogins: curLogins.filter((l) => l !== login) },
            true,
          );
        };
        chip.append(txt, rm);
        chips.appendChild(chip);
      }
    }
    twitchField.append(twitchLbl, addForm, chips);

    setSec.append(nameField, descField, metricsGrid, rigSliderRow, scalePresets, visField, defRow, twitchField);

    updaters.push((d) => {
      this.setInputIfIdle(nameInput, d.meta.name);
      this.setInputIfIdle(descInput, d.meta.description);
      this.setInputIfIdle(rigScaleField.input, String(d.rigScale));
      this.setInputIfIdle(rigSlider, String(d.rigScale));
      rigReadout.textContent = `${Math.round(d.rigScale * 100)}%`;
      this.setInputIfIdle(heightField.input, String(d.height));
      for (const p of rigPresetBtns) {
        p.btn.classList.toggle('is-active', Math.abs(d.rigScale - p.v) < 0.01);
      }
      if (document.activeElement !== visSel) visSel.value = d.access.visibility;
      defCb.checked = d.access.inDefaults;
    });

    if (doc.meta.isBuiltin && doc.meta.hasOverride) {
      const resetWrap = document.createElement('div');
      resetWrap.style.marginTop = '6px';
      const resetBtn = uiButton('Сбросить базовый скин к исходному', this.cb.onResetBuiltin, 'danger', true);
      resetBtn.style.width = '100%';
      resetWrap.appendChild(resetBtn);
      setSec.appendChild(resetWrap);
    }

    this.body.append(partSec, divider, setSec);
    this.live = {
      sync: (d, p) => {
        for (const fn of updaters) fn(d, p);
      },
    };
    this.live.sync(doc, part);
  }
}
