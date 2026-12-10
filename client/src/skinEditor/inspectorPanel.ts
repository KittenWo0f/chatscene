import {
  SKIN_PART_META,
  normalizeTwitchLogin,
  type AtlasRegion,
  type RigPartName,
  type SkinDocument,
  type SkinVisibility,
} from '@chatscene/shared';
import { uiButton } from '../ui/icons.js';

export interface SkinInspectorCallbacks {
  onUpdateRegion: (part: RigPartName, patch: Partial<AtlasRegion>, commitHistory?: boolean) => void;
  onFlipPartX: (part: RigPartName) => void;
  onResizePart: (part: RigPartName, factor: number) => void;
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

export class SkinInspectorPanel {
  private readonly root = document.createElement('div');
  private readonly body = document.createElement('div');
  private doc: SkinDocument | null = null;
  private selectedPart: RigPartName = 'head';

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
    this.render();
  }

  private numField(
    label: string,
    val: number,
    opts: { min?: number; max?: number; step?: number; onInput: (v: number) => void; onCommit?: (v: number) => void },
  ): HTMLElement {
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
    return cell;
  }

  private render(): void {
    this.body.replaceChildren();
    const doc = this.doc;
    if (!doc) return;

    const part = this.selectedPart;
    const meta = SKIN_PART_META[part];
    const region = doc.parts[part];

    // 1. Выбранная деталь: пивот, рамка в атласе, преобразования
    const partSec = document.createElement('div');
    partSec.className = 'cs-section';

    const pTitle = document.createElement('div');
    pTitle.className = 'cs-label';
    pTitle.textContent = `Деталь: ${meta.label}`;
    partSec.appendChild(pTitle);

    if (region && region.w > 0 && region.h > 0) {
      const pivotGrid = document.createElement('div');
      pivotGrid.className = 'cs-studio-num-grid';
      pivotGrid.append(
        this.numField('Пивот X (ax)', region.ax, {
          min: -256,
          max: 2048,
          step: 0.5,
          onInput: (v) => this.cb.onUpdateRegion(part, { ax: Math.round(v * 10) / 10 }, false),
          onCommit: (v) => this.cb.onUpdateRegion(part, { ax: Math.round(v * 10) / 10 }, true),
        }),
        this.numField('Пивот Y (ay)', region.ay, {
          min: -256,
          max: 2048,
          step: 0.5,
          onInput: (v) => this.cb.onUpdateRegion(part, { ay: Math.round(v * 10) / 10 }, false),
          onCommit: (v) => this.cb.onUpdateRegion(part, { ay: Math.round(v * 10) / 10 }, true),
        }),
      );

      const quickPivots = document.createElement('div');
      quickPivots.className = 'cs-studio-cat-row';
      const presets: Array<{ label: string; ax: number; ay: number }> = [
        { label: 'Центр', ax: Math.round(region.w / 2), ay: Math.round(region.h / 2) },
        { label: 'Низ-центр', ax: Math.round(region.w / 2), ay: Math.max(1, region.h - 2) },
        { label: 'Верх-центр', ax: Math.round(region.w / 2), ay: 2 },
      ];
      for (const pr of presets) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'cs-studio-cat-btn';
        b.textContent = pr.label;
        b.onclick = () => this.cb.onUpdateRegion(part, { ax: pr.ax, ay: pr.ay }, true);
        quickPivots.appendChild(b);
      }

      const rectGrid = document.createElement('div');
      rectGrid.className = 'cs-studio-num-grid';
      rectGrid.append(
        this.numField('Атлас X', region.x, {
          min: 0,
          max: 4096,
          step: 1,
          onInput: (v) => this.cb.onUpdateRegion(part, { x: Math.max(0, Math.round(v)) }, false),
          onCommit: (v) => this.cb.onUpdateRegion(part, { x: Math.max(0, Math.round(v)) }, true),
        }),
        this.numField('Атлас Y', region.y, {
          min: 0,
          max: 4096,
          step: 1,
          onInput: (v) => this.cb.onUpdateRegion(part, { y: Math.max(0, Math.round(v)) }, false),
          onCommit: (v) => this.cb.onUpdateRegion(part, { y: Math.max(0, Math.round(v)) }, true),
        }),
        this.numField('Ширина W', region.w, {
          min: 1,
          max: 2048,
          step: 1,
          onInput: (v) => this.cb.onUpdateRegion(part, { w: Math.max(1, Math.round(v)) }, false),
          onCommit: (v) => this.cb.onUpdateRegion(part, { w: Math.max(1, Math.round(v)) }, true),
        }),
        this.numField('Высота H', region.h, {
          min: 1,
          max: 2048,
          step: 1,
          onInput: (v) => this.cb.onUpdateRegion(part, { h: Math.max(1, Math.round(v)) }, false),
          onCommit: (v) => this.cb.onUpdateRegion(part, { h: Math.max(1, Math.round(v)) }, true),
        }),
      );

      const xformRow = document.createElement('div');
      xformRow.className = 'cs-studio-cat-row';
      const flipBtn = uiButton('Отразить ↔', () => this.cb.onFlipPartX(part), 'default', true);
      const halfBtn = uiButton('0.5×', () => this.cb.onResizePart(part, 0.5), 'ghost', true);
      const doubleBtn = uiButton('2×', () => this.cb.onResizePart(part, 2), 'ghost', true);
      xformRow.append(flipBtn, halfBtn, doubleBtn);

      partSec.append(pivotGrid, quickPivots, rectGrid, xformRow);
    } else {
      const empty = document.createElement('p');
      empty.className = 'cs-hint';
      empty.textContent = 'Для этой детали ещё не загружена графика. Загрузите PNG/SVG или скопируйте из другой детали.';
      partSec.appendChild(empty);
    }

    const divider = document.createElement('hr');
    divider.className = 'cs-skin-divider';

    // 2. Свойства скина, масштаб, доступ и привязка Twitch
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
    metricsGrid.append(
      this.numField('Масштаб рига', doc.rigScale, {
        min: 0.1,
        max: 2.5,
        step: 0.05,
        onInput: (v) => this.cb.onUpdateSettings({ rigScale: v }, false),
        onCommit: (v) => this.cb.onUpdateSettings({ rigScale: v }, true),
      }),
      this.numField('Высота (мир)', doc.height, {
        min: 14,
        max: 96,
        step: 1,
        onInput: (v) => this.cb.onUpdateSettings({ height: Math.round(v) }, false),
        onCommit: (v) => this.cb.onUpdateSettings({ height: Math.round(v) }, true),
      }),
    );

    const scalePresets = document.createElement('div');
    scalePresets.className = 'cs-studio-cat-row';
    for (const preset of [
      { label: '0.25 (4× HD)', v: 0.25 },
      { label: '0.5 (2×)', v: 0.5 },
      { label: '1.0 (1×)', v: 1 },
    ]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = Math.abs(doc.rigScale - preset.v) < 0.01 ? 'cs-studio-cat-btn is-active' : 'cs-studio-cat-btn';
      b.textContent = preset.label;
      b.onclick = () => this.cb.onUpdateSettings({ rigScale: preset.v }, true);
      scalePresets.appendChild(b);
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
      if (!doc.access.twitchLogins.includes(norm)) {
        this.cb.onUpdateSettings({ twitchLogins: [...doc.access.twitchLogins, norm] }, true);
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
          this.cb.onUpdateSettings(
            { twitchLogins: doc.access.twitchLogins.filter((l) => l !== login) },
            true,
          );
        };
        chip.append(txt, rm);
        chips.appendChild(chip);
      }
    }
    twitchField.append(twitchLbl, addForm, chips);

    setSec.append(nameField, descField, metricsGrid, scalePresets, visField, defRow, twitchField);

    if (doc.meta.isBuiltin && doc.meta.hasOverride) {
      const resetWrap = document.createElement('div');
      resetWrap.style.marginTop = '6px';
      const resetBtn = uiButton('Сбросить базовый скин к исходному', this.cb.onResetBuiltin, 'danger', true);
      resetBtn.style.width = '100%';
      resetWrap.appendChild(resetBtn);
      setSec.appendChild(resetWrap);
    }

    this.body.append(partSec, divider, setSec);
  }
}
