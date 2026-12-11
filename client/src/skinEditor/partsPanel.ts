import {
  ALL_SKIN_PART_NAMES,
  DEFAULT_SKIN_SLOT_ORDER,
  SKIN_PART_META,
  isDefaultSkinSlotOrder,
  normalizeSkinSlotOrder,
  slotForSkinPart,
  type RigPartName,
  type RigSlotName,
  type SkinDocument,
} from '@chatscene/shared';
import { showPromptDialog } from '../editor/dialogs.js';
import { matchPartNameFromFilename, type PartGraphicMap } from './atlasPacker.js';

export interface SkinPartsPanelCallbacks {
  onSelectPart: (part: RigPartName) => void;
  onUploadSinglePart: (part: RigPartName, file: File) => Promise<void>;
  onUploadBatchFiles: (files: Array<{ part: RigPartName; file: File }>) => Promise<void>;
  onUploadFullAtlas: (file: File) => Promise<void>;
  onCopyPartFrom: (targetPart: RigPartName, sourcePart: RigPartName) => void;
  onClearPart: (part: RigPartName) => void;
  onChangeSlotOrder: (slotOrder: RigSlotName[], commit: boolean) => void;
  onNotify: (msg: string) => void;
}

const GROUPS: Array<{ id: 'head' | 'body' | 'acc'; title: string }> = [
  { id: 'head', title: 'Голова и эмоции' },
  { id: 'body', title: 'Тело и конечности' },
  { id: 'acc', title: 'Аксессуары' },
];

type LeftPanelTab = 'parts' | 'layers';

export class SkinPartsPanel {
  private readonly root = document.createElement('div');
  private readonly tabsBar = document.createElement('div');
  private readonly headActionsHost = document.createElement('div');
  private readonly listHost = document.createElement('div');
  private readonly singleInput = document.createElement('input');
  private readonly batchInput = document.createElement('input');
  private readonly atlasInput = document.createElement('input');
  private readonly tabBtns = new Map<LeftPanelTab, HTMLButtonElement>();

  private activeTab: LeftPanelTab = 'parts';
  private doc: SkinDocument | null = null;
  private partGraphics: PartGraphicMap = {};
  private selectedPart: RigPartName = 'head';
  private pendingSingleTarget: RigPartName = 'head';
  private dragSlot: RigSlotName | null = null;

  constructor(private readonly cb: SkinPartsPanelCallbacks) {
    this.root.className = 'cs-studio-left';

    this.singleInput.type = 'file';
    this.singleInput.accept = '.png,.svg,image/png,image/svg+xml';
    this.singleInput.style.display = 'none';
    this.singleInput.onchange = () => {
      const f = this.singleInput.files?.[0];
      this.singleInput.value = '';
      if (f) void this.cb.onUploadSinglePart(this.pendingSingleTarget, f);
    };

    this.batchInput.type = 'file';
    this.batchInput.multiple = true;
    this.batchInput.accept = '.png,.svg,image/png,image/svg+xml';
    this.batchInput.style.display = 'none';
    this.batchInput.onchange = () => {
      const files = Array.from(this.batchInput.files ?? []);
      this.batchInput.value = '';
      this.handleBatchList(files);
    };

    this.atlasInput.type = 'file';
    this.atlasInput.accept = '.png,image/png';
    this.atlasInput.style.display = 'none';
    this.atlasInput.onchange = () => {
      const f = this.atlasInput.files?.[0];
      this.atlasInput.value = '';
      if (f) void this.cb.onUploadFullAtlas(f);
    };

    this.root.append(this.singleInput, this.batchInput, this.atlasInput);

    this.tabsBar.className = 'cs-studio-left-tabs';
    for (const [id, label] of [
      ['parts', 'Части (PNG/SVG)'],
      ['layers', 'Порядок глубины'],
    ] as const) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = id === this.activeTab ? 'cs-studio-tab is-active' : 'cs-studio-tab';
      btn.textContent = label;
      btn.onclick = () => this.setTab(id);
      this.tabBtns.set(id, btn);
      this.tabsBar.appendChild(btn);
    }

    const head = document.createElement('div');
    head.className = 'cs-skin-left-head';
    this.headActionsHost.className = 'cs-skin-left-head-inner';
    head.appendChild(this.headActionsHost);

    this.listHost.className = 'cs-studio-left-body';
    this.listHost.addEventListener('dragover', (e) => {
      if (this.activeTab === 'parts') e.preventDefault();
    });
    this.listHost.addEventListener('drop', (e) => {
      if (this.activeTab !== 'parts') return;
      if ((e.target as HTMLElement | null)?.closest('.cs-skin-part-row')) return;
      e.preventDefault();
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length > 0) this.handleBatchList(files);
    });

    this.root.append(this.tabsBar, head, this.listHost);
    this.renderHeaderActions();
  }

  get element(): HTMLElement {
    return this.root;
  }

  setTab(tab: LeftPanelTab): void {
    if (this.activeTab === tab) return;
    this.activeTab = tab;
    for (const [id, btn] of this.tabBtns) {
      btn.classList.toggle('is-active', id === tab);
    }
    this.renderHeaderActions();
    this.render();
  }

  setState(doc: SkinDocument, partGraphics: PartGraphicMap, selectedPart: RigPartName): void {
    this.doc = doc;
    this.partGraphics = partGraphics;
    this.selectedPart = selectedPart;
    this.renderHeaderActions();
    this.render();
  }

  private renderHeaderActions(): void {
    this.headActionsHost.replaceChildren();
    if (this.activeTab === 'parts') {
      const btnRow = document.createElement('div');
      btnRow.className = 'cs-skin-left-btns';

      const batchBtn = document.createElement('button');
      batchBtn.type = 'button';
      batchBtn.className = 'cs-btn cs-btn-sm cs-btn-primary';
      batchBtn.textContent = 'Загрузить файлы';
      batchBtn.title = 'Выберите один или несколько PNG/SVG (head.png, torso.png, armL.png и т.д.)';
      batchBtn.onclick = () => this.batchInput.click();

      const atlasBtn = document.createElement('button');
      atlasBtn.type = 'button';
      atlasBtn.className = 'cs-btn cs-btn-sm';
      atlasBtn.textContent = 'Atlas.png';
      atlasBtn.title = 'Заменить весь текстурный атлас целиком';
      atlasBtn.onclick = () => this.atlasInput.click();

      btnRow.append(batchBtn, atlasBtn);

      const hint = document.createElement('p');
      hint.className = 'cs-hint';
      hint.textContent = 'Перетащите PNG/SVG на нужную деталь или на список.';
      this.headActionsHost.append(btnRow, hint);
      return;
    }

    const row = document.createElement('div');
    row.className = 'cs-skin-left-btns';
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'cs-btn cs-btn-sm';
    resetBtn.textContent = 'Сбросить порядок';
    resetBtn.disabled = !this.doc || isDefaultSkinSlotOrder(this.doc.slotOrder);
    resetBtn.onclick = () => this.cb.onChangeSlotOrder([...DEFAULT_SKIN_SLOT_ORDER], true);
    row.appendChild(resetBtn);

    const hint = document.createElement('p');
    hint.className = 'cs-hint';
    hint.textContent = 'Верхние слои рисуются поверх нижних. Перетащите строки или нажимайте ↑ / ↓.';
    this.headActionsHost.append(row, hint);
  }

  private handleBatchList(files: File[]): void {
    const matched: Array<{ part: RigPartName; file: File }> = [];
    const unmatched: string[] = [];
    for (const file of files) {
      const part = matchPartNameFromFilename(file.name);
      if (part) matched.push({ part, file });
      else unmatched.push(file.name);
    }
    if (matched.length === 0) {
      if (files.length === 1) {
        void this.cb.onUploadSinglePart(this.selectedPart, files[0]!);
      } else {
        this.cb.onNotify('Имена файлов не распознаны. Пример: head.png, torso.png, armL.png, legR.png');
      }
      return;
    }
    if (unmatched.length > 0) {
      this.cb.onNotify(`Пропущены нераспознанные файлы: ${unmatched.slice(0, 3).join(', ')}`);
    }
    void this.cb.onUploadBatchFiles(matched);
  }

  private makeThumb(canvas: HTMLCanvasElement | undefined, required: boolean): HTMLDivElement {
    const thumb = document.createElement('div');
    thumb.className = 'cs-skin-part-thumb';
    if (canvas) {
      const preview = document.createElement('canvas');
      preview.width = canvas.width;
      preview.height = canvas.height;
      const pctx = preview.getContext('2d');
      if (pctx) {
        pctx.imageSmoothingEnabled = false;
        pctx.drawImage(canvas, 0, 0);
      }
      thumb.appendChild(preview);
    } else {
      thumb.textContent = required ? '!' : '—';
    }
    return thumb;
  }

  private renderLayersList(): void {
    if (!this.doc) return;
    const order = normalizeSkinSlotOrder(this.doc.slotOrder); // back -> front
    const selectedSlot = slotForSkinPart(this.selectedPart);

    // Показываем сверху вниз: передний план сверху, задний план снизу.
    for (let displayIdx = order.length - 1; displayIdx >= 0; displayIdx--) {
      const slotName = order[displayIdx]!;
      const meta = SKIN_PART_META[slotName];
      const canvas = this.partGraphics[slotName];
      const region = this.doc.parts[slotName];
      const hasGraphic = Boolean(region && region.w > 0 && region.h > 0 && canvas);

      const row = document.createElement('div');
      row.className = 'cs-skin-part-row cs-skin-layer-row';
      row.draggable = true;
      if (selectedSlot === slotName) row.classList.add('is-selected');

      row.addEventListener('dragstart', (e) => {
        this.dragSlot = slotName;
        e.dataTransfer?.setData('text/plain', slotName);
      });
      row.addEventListener('dragend', () => {
        this.dragSlot = null;
        row.classList.remove('is-drop-target');
      });
      row.addEventListener('dragover', (e) => {
        if (!this.dragSlot || this.dragSlot === slotName) return;
        e.preventDefault();
        row.classList.add('is-drop-target');
      });
      row.addEventListener('dragleave', () => row.classList.remove('is-drop-target'));
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        row.classList.remove('is-drop-target');
        if (!this.dragSlot || this.dragSlot === slotName) return;
        const fromIdx = order.indexOf(this.dragSlot);
        const toIdx = order.indexOf(slotName);
        if (fromIdx < 0 || toIdx < 0) return;
        const next = [...order];
        const [moved] = next.splice(fromIdx, 1);
        next.splice(toIdx, 0, moved!);
        this.dragSlot = null;
        this.cb.onChangeSlotOrder(next, true);
      });

      const thumb = this.makeThumb(canvas, Boolean(meta.required));

      const info = document.createElement('button');
      info.type = 'button';
      info.className = 'cs-skin-part-info';
      info.onclick = () => {
        if (slotName === 'head' && this.selectedPart.startsWith('head')) return;
        this.cb.onSelectPart(slotName);
      };

      const nameLine = document.createElement('span');
      nameLine.className = 'cs-skin-part-label';
      nameLine.textContent = meta.label;

      const depthLabel = displayIdx === order.length - 1
        ? 'передний план'
        : displayIdx === 0
          ? 'задний план'
          : `слой ${displayIdx + 1}/${order.length}`;
      const subLine = document.createElement('span');
      subLine.className = 'cs-skin-part-sub';
      subLine.textContent = hasGraphic
        ? `${slotName} · ${depthLabel}`
        : `${slotName} · ${depthLabel} · пусто`;

      info.append(nameLine, subLine);

      const btns = document.createElement('div');
      btns.className = 'cs-skin-part-actions';

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'cs-studio-mini-btn';
      upBtn.textContent = '↑';
      upBtn.title = 'Ближе к зрителю (поверх других)';
      upBtn.disabled = displayIdx >= order.length - 1;
      upBtn.onclick = (e) => {
        e.stopPropagation();
        if (displayIdx >= order.length - 1) return;
        const next = [...order];
        [next[displayIdx], next[displayIdx + 1]] = [next[displayIdx + 1]!, next[displayIdx]!];
        this.cb.onChangeSlotOrder(next, true);
      };

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'cs-studio-mini-btn';
      downBtn.textContent = '↓';
      downBtn.title = 'Дальше вглубь (под другие слои)';
      downBtn.disabled = displayIdx <= 0;
      downBtn.onclick = (e) => {
        e.stopPropagation();
        if (displayIdx <= 0) return;
        const next = [...order];
        [next[displayIdx], next[displayIdx - 1]] = [next[displayIdx - 1]!, next[displayIdx]!];
        this.cb.onChangeSlotOrder(next, true);
      };

      btns.append(upBtn, downBtn);
      row.append(thumb, info, btns);
      row.onclick = () => {
        if (slotName === 'head' && this.selectedPart.startsWith('head')) return;
        this.cb.onSelectPart(slotName);
      };
      this.listHost.appendChild(row);
    }
  }

  private render(): void {
    this.listHost.replaceChildren();
    if (!this.doc) return;

    if (this.activeTab === 'layers') {
      this.renderLayersList();
      return;
    }

    for (const grp of GROUPS) {
      const grpTitle = document.createElement('div');
      grpTitle.className = 'cs-label';
      grpTitle.style.marginTop = grp.id === 'head' ? '0' : '6px';
      grpTitle.textContent = grp.title;
      this.listHost.appendChild(grpTitle);

      for (const partName of ALL_SKIN_PART_NAMES) {
        const meta = SKIN_PART_META[partName];
        if (meta.group !== grp.id) continue;

        const region = this.doc.parts[partName];
        const canvas = this.partGraphics[partName];
        const hasGraphic = Boolean(region && region.w > 0 && region.h > 0 && canvas);
        const missingReq = Boolean(meta.required && !hasGraphic);

        const row = document.createElement('div');
        row.className = 'cs-skin-part-row';
        if (this.selectedPart === partName) row.classList.add('is-selected');
        if (missingReq) row.classList.add('is-missing-req');

        row.addEventListener('dragover', (e) => {
          e.preventDefault();
          row.classList.add('is-drop-target');
        });
        row.addEventListener('dragleave', () => row.classList.remove('is-drop-target'));
        row.addEventListener('drop', (e) => {
          e.preventDefault();
          e.stopPropagation();
          row.classList.remove('is-drop-target');
          const file = e.dataTransfer?.files?.[0];
          if (file) void this.cb.onUploadSinglePart(partName, file);
        });

        const thumb = this.makeThumb(canvas, Boolean(meta.required));

        const info = document.createElement('button');
        info.type = 'button';
        info.className = 'cs-skin-part-info';
        info.onclick = () => this.cb.onSelectPart(partName);

        const nameLine = document.createElement('span');
        nameLine.className = 'cs-skin-part-label';
        nameLine.textContent = meta.required ? `${meta.label} *` : meta.label;

        const sx = region?.sx ?? 1;
        const sy = region?.sy ?? 1;
        const scaleLabel = Math.abs(sx - 1) >= 0.005 || Math.abs(sy - 1) >= 0.005
          ? (Math.abs(sx - sy) < 0.005 ? ` · ${Math.round(sx * 100)}%` : ` · ${Math.round(sx * 100)}×${Math.round(sy * 100)}%`)
          : '';

        const subLine = document.createElement('span');
        subLine.className = 'cs-skin-part-sub';
        subLine.textContent = hasGraphic && region
          ? `${partName} · ${region.w}×${region.h}${scaleLabel}`
          : `${partName} · нет графики`;

        info.append(nameLine, subLine);

        const btns = document.createElement('div');
        btns.className = 'cs-skin-part-actions';

        const upBtn = document.createElement('button');
        upBtn.type = 'button';
        upBtn.className = 'cs-studio-mini-btn';
        upBtn.textContent = '↑';
        upBtn.title = `Загрузить PNG/SVG для «${meta.label}»`;
        upBtn.onclick = (e) => {
          e.stopPropagation();
          this.pendingSingleTarget = partName;
          this.singleInput.click();
        };
        btns.appendChild(upBtn);

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'cs-studio-mini-btn';
        copyBtn.textContent = '⧉';
        copyBtn.title = 'Скопировать графику из другой детали';
        copyBtn.onclick = async (e) => {
          e.stopPropagation();
          const available = ALL_SKIN_PART_NAMES.filter((k) => k !== partName && Boolean(this.partGraphics[k]));
          if (available.length === 0) {
            this.cb.onNotify('Сначала загрузите хотя бы одну деталь');
            return;
          }
          const defaultSrc = available.includes('head') && partName.startsWith('head') ? 'head' : available[0]!;
          const picked = await showPromptDialog(
            `Копировать в «${meta.label}»`,
            `Введите ключ детали-источника (${available.slice(0, 8).join(', ')})`,
            defaultSrc,
            'Копировать',
          );
          if (!picked) return;
          const clean = picked.trim() as RigPartName;
          if (!this.partGraphics[clean]) {
            this.cb.onNotify(`Деталь «${picked}» не найдена или пуста`);
            return;
          }
          this.cb.onCopyPartFrom(partName, clean);
        };
        btns.appendChild(copyBtn);

        if (!meta.required && hasGraphic) {
          const clrBtn = document.createElement('button');
          clrBtn.type = 'button';
          clrBtn.className = 'cs-studio-mini-btn is-warn';
          clrBtn.textContent = '×';
          clrBtn.title = 'Очистить слот';
          clrBtn.onclick = (e) => {
            e.stopPropagation();
            this.cb.onClearPart(partName);
          };
          btns.appendChild(clrBtn);
        }

        row.append(thumb, info, btns);
        row.onclick = () => this.cb.onSelectPart(partName);
        this.listHost.appendChild(row);
      }
    }
  }
}
