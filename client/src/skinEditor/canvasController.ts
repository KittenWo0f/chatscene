import { DANCE_MENU_ITEMS } from '../danceStyles.js';
import {
  ALL_SKIN_PART_NAMES,
  SKIN_PART_META,
  evaluateSkeletonMatrices,
  normalizeSkinSlotOrder,
  resolveSkinSlotsOrdered,
  skinDocToManifest,
  slotForSkinPart,
  type AnimName,
  type AtlasRegion,
  type RigBoneName,
  type RigPartName,
  type SkeletonData,
  type SkinDocument,
  type WorldBoneMatrix,
} from '@chatscene/shared';
import { Application, Container, Graphics, Sprite, Texture } from 'pixi.js';
import { getRoleTextures } from '../roleBadges.js';
import { SkeletalActor } from '../rig.js';
import { BubbleView } from '../scene/bubble.js';
import { buildLoadedSkinFromCanvas, loadSkeleton, type LoadedSkin } from '../skins.js';
import type { PartGraphicMap } from './atlasPacker.js';

export type SkinViewportMode = 'rig' | 'pivot' | 'atlas';

const ALL_ANIM_OPTIONS: ReadonlyArray<{ id: AnimName; label: string }> = [
  { id: 'idle', label: 'Покой (idle)' },
  { id: 'walk', label: 'Ходьба (walk)' },
  { id: 'sit', label: 'Сидеть (sit)' },
  { id: 'throw', label: 'Бросок снежка (throw)' },
  { id: 'hit', label: 'Попадание (hit)' },
  { id: 'wave', label: 'Помахать (wave)' },
  { id: 'dance', label: 'Танец (dance)' },
  ...DANCE_MENU_ITEMS.map(({ anim, label }) => ({ id: anim, label })),
  { id: 'sad', label: 'Грусть (sad)' },
  { id: 'laugh', label: 'Смех (laugh)' },
  { id: 'cheer', label: 'Радость (cheer)' },
  { id: 'angry', label: 'Злость (angry)' },
  { id: 'sleep', label: 'Сон (sleep)' },
  { id: 'sleepLie', label: 'Сон лёжа (sleepLie)' },
  { id: 'love', label: 'Любовь (love)' },
  { id: 'panic', label: 'Паника (panic)' },
];

type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

interface ScreenPt {
  x: number;
  y: number;
}

interface ScreenBox {
  part: RigPartName;
  bone: RigBoneName;
  tl: ScreenPt;
  tr: ScreenPt;
  br: ScreenPt;
  bl: ScreenPt;
  pv: ScreenPt;
  handles: Array<{ id: HandleId; pt: ScreenPt; lx: number; ly: number; cursor: string }>;
}

interface DragTransformState {
  part: RigPartName;
  bone: RigBoneName;
  handle: HandleId;
  startSx: number;
  startSy: number;
  refDu: number;
  refDv: number;
  lastSx: number;
  lastSy: number;
}

function clampScale(v: number): number {
  return Math.max(0.1, Math.min(5, Math.round(v * 100) / 100));
}

function pointInQuad(px: number, py: number, q: [ScreenPt, ScreenPt, ScreenPt, ScreenPt]): boolean {
  let inside = false;
  for (let i = 0, j = 3; i < 4; j = i++) {
    const xi = q[i]!.x;
    const yi = q[i]!.y;
    const xj = q[j]!.x;
    const yj = q[j]!.y;
    const intersect = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi || 1e-6) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export interface SkinCanvasCallbacks {
  onSelectPart: (part: RigPartName) => void;
  onChangePivot: (part: RigPartName, ax: number, ay: number, commit: boolean) => void;
  onChangeRegionRect: (part: RigPartName, rect: Partial<AtlasRegion>, commit: boolean) => void;
  onRepackAtlas: () => void;
}

export class SkinCanvasController {
  private readonly root = document.createElement('div');
  private readonly bar = document.createElement('div');
  private readonly stageWrap = document.createElement('div');
  private readonly pixiHost = document.createElement('div');
  private readonly canvas2d = document.createElement('canvas');
  private readonly stageHud = document.createElement('div');
  private readonly modeBtns = new Map<SkinViewportMode, HTMLButtonElement>();
  private readonly controlsHost = document.createElement('div');
  private readonly timeReadout = document.createElement('span');
  private readonly scrubber = document.createElement('input');
  private readonly playBtn = document.createElement('button');

  private mode: SkinViewportMode = 'rig';
  private doc: SkinDocument | null = null;
  private partGraphics: PartGraphicMap = {};
  private atlasCanvas: HTMLCanvasElement | null = null;
  private selectedPart: RigPartName = 'head';
  private skeleton: SkeletonData | null = null;

  // PixiJS живой рендерер персонажа
  private app: Application | null = null;
  private appInitPromise: Promise<void> | null = null;
  private world = new Container();
  private actor = new SkeletalActor();
  private gridGfx = new Graphics();
  private bonesGfx = new Graphics();
  private transformGfx = new Graphics();
  private previewBubble = new BubbleView();
  private roleBadgeSprite = new Sprite(Texture.EMPTY);
  private loadedSkin: LoadedSkin | null = null;
  private destroyed = false;

  // Состояние воспроизведения и камеры
  private anim: AnimName = 'idle';
  private playing = true;
  private speed = 1;
  private currentTime = 0;
  private facingLeft = false;
  private rigZoom = 6;
  private showGrid = true;
  private showBones = true;
  private showHandles = true;
  private showDecor = false;
  private forceBlinkUntil = 0;

  // Интерактивная трансформация на риге
  private lastMats: Record<RigBoneName, WorldBoneMatrix> | null = null;
  private lastOriginX = 0;
  private lastOriginY = 0;
  private dragTransform: DragTransformState | null = null;

  // Камера / взаимодействие 2D-режимов (Пивот и Атлас)
  private pivotZoom = 10;
  private atlasZoom = 2;
  private draggingPivot = false;
  private miniAnimTimer = 0;

  constructor(private readonly cb: SkinCanvasCallbacks) {
    this.root.className = 'cs-skin-viewport';

    this.bar.className = 'cs-skin-vp-bar';
    const modeGroup = document.createElement('div');
    modeGroup.className = 'cs-studio-segmented';
    for (const [m, label] of [
      ['rig', 'Анимация и риг'],
      ['pivot', 'Пивот детали'],
      ['atlas', 'Атлас'],
    ] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = m === this.mode ? 'cs-studio-seg-btn is-active' : 'cs-studio-seg-btn';
      b.textContent = label;
      b.onclick = () => this.setMode(m);
      this.modeBtns.set(m, b);
      modeGroup.appendChild(b);
    }

    this.controlsHost.className = 'cs-skin-vp-controls';
    this.bar.append(modeGroup, this.controlsHost);

    this.stageWrap.className = 'cs-skin-stage';
    this.pixiHost.className = 'cs-skin-pixi-host';
    this.canvas2d.className = 'cs-skin-2d-canvas';
    this.stageHud.className = 'cs-skin-hud';

    this.stageWrap.append(this.pixiHost, this.canvas2d, this.stageHud);
    this.root.append(this.bar, this.stageWrap);

    this.install2dInteractions();
    this.installRigInteractions();
    this.renderModeControls();
    this.syncStageVisibility();
    void this.initPixi();
  }

  get element(): HTMLElement {
    return this.root;
  }

  setMode(mode: SkinViewportMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    for (const [m, b] of this.modeBtns) {
      b.classList.toggle('is-active', m === mode);
    }
    this.renderModeControls();
    this.syncStageVisibility();
    this.redraw2d();
    this.updateStageHud();
  }

  setState(doc: SkinDocument, partGraphics: PartGraphicMap, atlasCanvas: HTMLCanvasElement | null, selectedPart: RigPartName): void {
    this.doc = doc;
    this.partGraphics = partGraphics;
    this.atlasCanvas = atlasCanvas;
    this.selectedPart = selectedPart;
    this.rebuildPixiSkin();
    this.redraw2d();
    this.updateStageHud();
  }

  nudgeSelectedPivot(dx: number, dy: number): boolean {
    if (this.mode !== 'pivot' || !this.doc) return false;
    const region = this.doc.parts[this.selectedPart];
    if (!region) return false;
    this.cb.onChangePivot(
      this.selectedPart,
      Math.round((region.ax + dx) * 10) / 10,
      Math.round((region.ay + dy) * 10) / 10,
      true,
    );
    return true;
  }

  destroy(): void {
    this.destroyed = true;
    if (this.app) {
      this.app.destroy(true, { children: true });
      this.app = null;
    }
  }

  private async initPixi(): Promise<void> {
    if (this.appInitPromise) return this.appInitPromise;
    this.appInitPromise = (async () => {
      const skel = await loadSkeleton();
      if (this.destroyed) return;
      if (skel) {
        this.skeleton = skel;
        this.actor.setSkeleton(skel);
      }
      const app = new Application();
      await app.init({
        resizeTo: this.pixiHost,
        background: 0x0b0e14,
        antialias: false,
        autoDensity: true,
        resolution: window.devicePixelRatio || 1,
      });
      if (this.destroyed) {
        app.destroy(true);
        return;
      }
      this.app = app;
      app.canvas.style.display = 'block';
      app.canvas.style.width = '100%';
      app.canvas.style.height = '100%';
      this.pixiHost.appendChild(app.canvas);

      this.roleBadgeSprite.texture = getRoleTextures().vip;
      this.roleBadgeSprite.anchor.set(0.5, 1);
      this.roleBadgeSprite.visible = false;
      this.world.addChild(this.gridGfx, this.actor.root, this.roleBadgeSprite, this.bonesGfx);
      this.previewBubble.setContent('Привет! Тест облачка', []);
      this.previewBubble.container.visible = false;
      this.transformGfx.eventMode = 'none';
      app.stage.addChild(this.world, this.transformGfx, this.previewBubble.container);

      this.rebuildPixiSkin();
      app.ticker.add((t) => this.tickPixi(t.deltaMS / 1000));
    })();
    return this.appInitPromise;
  }

  private rebuildPixiSkin(): void {
    if (!this.doc || !this.atlasCanvas) {
      this.loadedSkin = null;
      this.actor.setSkin(null);
      return;
    }
    const manifest = skinDocToManifest(this.doc);
    this.loadedSkin = buildLoadedSkinFromCanvas(manifest, this.atlasCanvas);
    this.actor.setSkin(this.loadedSkin);
  }

  private getAnimDuration(): number {
    const clip = this.skeleton?.animations[this.anim] ?? this.skeleton?.animations.idle;
    return Math.max(0.1, clip?.duration ?? 1.0);
  }

  private updateStageHud(): void {
    if (this.mode !== 'rig' || !this.doc) {
      this.stageHud.style.display = 'none';
      return;
    }
    const meta = SKIN_PART_META[this.selectedPart];
    const region = this.doc.parts[this.selectedPart];
    const order = normalizeSkinSlotOrder(this.doc.slotOrder);
    const slot = slotForSkinPart(this.selectedPart);
    const layerNum = order.indexOf(slot) + 1;
    this.stageHud.style.display = 'block';
    if (region && region.w > 0 && region.h > 0) {
      const sx = region.sx ?? 1;
      const sy = region.sy ?? 1;
      const pctX = Math.round(sx * 100);
      const pctY = Math.round(sy * 100);
      const effW = Math.round(region.w * sx);
      const effH = Math.round(region.h * sy);
      this.stageHud.textContent =
        `${meta.label} · ${pctX}%×${pctY}% (${effW}×${effH} px) · Слой ${layerNum}/${order.length} · Тяните ручки рамки для масштаба (Shift — свободно)`;
    } else {
      this.stageHud.textContent = `${meta.label} · нет графики · Слой ${layerNum}/${order.length}`;
    }
  }

  private tickPixi(rawDt: number): void {
    if (!this.app) return;
    if (this.mode === 'pivot') {
      this.miniAnimTimer += rawDt;
      this.redraw2d();
      return;
    }
    if (this.mode !== 'rig') return;

    const sw = this.app.screen.width;
    const sh = this.app.screen.height;
    const scale = this.rigZoom;
    const originX = Math.round(sw / 2);
    const originY = Math.round(sh * 0.68);
    this.lastOriginX = originX;
    this.lastOriginY = originY;
    this.world.position.set(originX, originY);
    this.world.scale.set(scale);

    const dur = this.getAnimDuration();
    if (this.playing && !this.dragTransform) {
      this.currentTime = (this.currentTime + rawDt * this.speed) % dur;
    }
    this.scrubber.max = dur.toFixed(2);
    this.scrubber.value = this.currentTime.toFixed(2);
    this.timeReadout.textContent = `${this.currentTime.toFixed(2)} / ${dur.toFixed(2)} с`;

    const forceBlink = performance.now() < this.forceBlinkUntil ? true : undefined;
    this.actor.root.scale.x = (this.facingLeft ? -1 : 1) * (this.doc?.rigScale ?? 0.5);
    this.actor.root.scale.y = this.doc?.rigScale ?? 0.5;
    this.actor.setPoseAt(this.anim, this.currentTime, {
      forceBlink,
      facingLeft: this.facingLeft,
      actionDt: this.playing && !this.dragTransform ? rawDt * this.speed : 0,
    });

    this.lastMats = this.skeleton ? evaluateSkeletonMatrices(this.skeleton, this.anim, this.currentTime) : null;

    this.drawRigGrid(scale);
    this.drawRigBones();
    this.drawTransformOverlay();

    // Облачко чата и VIP-бейдж для визуальной настройки высоты скина (height)
    if (this.showDecor) {
      const charH = this.doc?.height ?? 30;
      const bobY = this.actor.getHeadBobY();
      this.roleBadgeSprite.visible = true;
      this.roleBadgeSprite.position.set(0, -(charH + 2.5) + bobY);
      this.previewBubble.container.visible = true;
      this.previewBubble.container.position.set(originX, originY - (charH + 10) * scale + bobY * scale);
      this.previewBubble.tick(performance.now());
    } else {
      this.roleBadgeSprite.visible = false;
      this.previewBubble.container.visible = false;
    }
  }

  private getPartScreenBox(
    part: RigPartName,
    mats: Record<RigBoneName, WorldBoneMatrix>,
    originX: number,
    originY: number,
  ): ScreenBox | null {
    if (!this.doc || !this.skeleton) return null;
    const slotName = slotForSkinPart(part);
    const slot = this.skeleton.slots.find((s) => s.name === slotName);
    if (!slot) return null;
    const region = this.doc.parts[part] ?? this.doc.parts[slotName];
    if (!region || region.w <= 0 || region.h <= 0) return null;
    const m = mats[slot.bone];
    if (!m) return null;

    const rigScaleY = this.doc.rigScale ?? this.skeleton.rigScale ?? 0.5;
    const rigScaleX = rigScaleY * (this.facingLeft ? -1 : 1);
    const sx = region.sx ?? 1;
    const sy = region.sy ?? 1;

    const toScreen = (lx: number, ly: number): ScreenPt => {
      const px = (lx - region.ax) * sx;
      const py = (ly - region.ay) * sy;
      const axRoot = m.a * px + m.c * py + m.tx;
      const ayRoot = m.b * px + m.d * py + m.ty;
      return {
        x: originX + axRoot * rigScaleX * this.rigZoom,
        y: originY + ayRoot * rigScaleY * this.rigZoom,
      };
    };

    const w = region.w;
    const h = region.h;
    return {
      part,
      bone: slot.bone,
      tl: toScreen(0, 0),
      tr: toScreen(w, 0),
      br: toScreen(w, h),
      bl: toScreen(0, h),
      pv: toScreen(region.ax, region.ay),
      handles: [
        { id: 'nw', pt: toScreen(0, 0), lx: 0, ly: 0, cursor: 'nwse-resize' },
        { id: 'n', pt: toScreen(w / 2, 0), lx: w / 2, ly: 0, cursor: 'ns-resize' },
        { id: 'ne', pt: toScreen(w, 0), lx: w, ly: 0, cursor: 'nesw-resize' },
        { id: 'e', pt: toScreen(w, h / 2), lx: w, ly: h / 2, cursor: 'ew-resize' },
        { id: 'se', pt: toScreen(w, h), lx: w, ly: h, cursor: 'nwse-resize' },
        { id: 's', pt: toScreen(w / 2, h), lx: w / 2, ly: h, cursor: 'ns-resize' },
        { id: 'sw', pt: toScreen(0, h), lx: 0, ly: h, cursor: 'nesw-resize' },
        { id: 'w', pt: toScreen(0, h / 2), lx: 0, ly: h / 2, cursor: 'ew-resize' },
      ],
    };
  }

  private screenDeltaToBoneLocal(
    mx: number,
    my: number,
    bone: RigBoneName,
    mats: Record<RigBoneName, WorldBoneMatrix>,
  ): { du: number; dv: number } | null {
    if (!this.doc || !this.skeleton) return null;
    const m = mats[bone];
    if (!m) return null;
    const rigScaleY = this.doc.rigScale ?? this.skeleton.rigScale ?? 0.5;
    const rigScaleX = rigScaleY * (this.facingLeft ? -1 : 1);
    const pivX = this.lastOriginX + m.tx * rigScaleX * this.rigZoom;
    const pivY = this.lastOriginY + m.ty * rigScaleY * this.rigZoom;
    const wx = (mx - pivX) / (this.rigZoom * rigScaleX);
    const wy = (my - pivY) / (this.rigZoom * rigScaleY);
    const det = m.a * m.d - m.c * m.b;
    if (Math.abs(det) < 1e-6) return null;
    return {
      du: (m.d * wx - m.c * wy) / det,
      dv: (-m.b * wx + m.a * wy) / det,
    };
  }

  private drawTransformOverlay(): void {
    this.transformGfx.clear();
    if (!this.showHandles || !this.lastMats) return;
    const box = this.getPartScreenBox(this.selectedPart, this.lastMats, this.lastOriginX, this.lastOriginY);
    if (!box) return;

    this.transformGfx
      .moveTo(box.tl.x, box.tl.y)
      .lineTo(box.tr.x, box.tr.y)
      .lineTo(box.br.x, box.br.y)
      .lineTo(box.bl.x, box.bl.y)
      .closePath()
      .stroke({ width: 1.5, color: 0xfbbf24, alpha: 0.9 });

    for (const h of box.handles) {
      this.transformGfx
        .rect(h.pt.x - 4, h.pt.y - 4, 8, 8)
        .fill({ color: 0x0b0e14 })
        .stroke({ width: 1.5, color: 0xfbbf24 });
    }

    this.transformGfx
      .circle(box.pv.x, box.pv.y, 3)
      .fill({ color: 0x38bdf8 })
      .stroke({ width: 1, color: 0x0b0e14 });
  }

  private drawRigGrid(scale: number): void {
    this.gridGfx.clear();
    if (!this.showGrid) return;
    const step = 16;
    for (let x = -64; x <= 64; x += step) {
      this.gridGfx.moveTo(x, -80).lineTo(x, 24);
    }
    for (let y = -80; y <= 24; y += step) {
      this.gridGfx.moveTo(-64, y).lineTo(64, y);
    }
    this.gridGfx.stroke({ width: 1 / scale, color: 0xffffff, alpha: 0.08 });
    // Осевая линия пола и центра
    this.gridGfx.moveTo(-48, 0).lineTo(48, 0);
    this.gridGfx.moveTo(0, -64).lineTo(0, 12);
    this.gridGfx.stroke({ width: 1.5 / scale, color: 0x38bdf8, alpha: 0.35 });
  }

  private drawRigBones(): void {
    this.bonesGfx.clear();
    if (!this.showBones || !this.skeleton) return;
    const mats = this.lastMats ?? evaluateSkeletonMatrices(this.skeleton, this.anim, this.currentTime);
    const rigScale = (this.doc?.rigScale ?? this.skeleton.rigScale ?? 0.5) * (this.facingLeft ? -1 : 1);
    const rigScaleY = this.doc?.rigScale ?? this.skeleton.rigScale ?? 0.5;

    for (const b of this.skeleton.bones) {
      const m = mats[b.name];
      if (!m) continue;
      const x = m.tx * rigScale;
      const y = m.ty * rigScaleY;
      if (b.parent && mats[b.parent]) {
        const pm = mats[b.parent]!;
        this.bonesGfx.moveTo(pm.tx * rigScale, pm.ty * rigScaleY).lineTo(x, y);
        this.bonesGfx.stroke({ width: 1.5 / this.rigZoom, color: 0xc084fc, alpha: 0.6 });
      }
      const isSelected = b.name === this.selectedPart || (this.selectedPart.startsWith('head') && b.name === 'head');
      this.bonesGfx.circle(x, y, (isSelected ? 4 : 2.5) / this.rigZoom);
      this.bonesGfx.fill({ color: isSelected ? 0xfbbf24 : 0xa855f7, alpha: 0.95 });
    }
  }

  private syncStageVisibility(): void {
    const isRig = this.mode === 'rig';
    this.pixiHost.style.display = isRig ? 'block' : 'none';
    this.canvas2d.style.display = isRig ? 'none' : 'block';
  }

  private renderModeControls(): void {
    this.controlsHost.replaceChildren();

    if (this.mode === 'rig') {
      const animSel = document.createElement('select');
      animSel.className = 'cs-select cs-skin-anim-select';
      for (const a of ALL_ANIM_OPTIONS) {
        const opt = document.createElement('option');
        opt.value = a.id;
        opt.textContent = a.label;
        opt.selected = a.id === this.anim;
        animSel.appendChild(opt);
      }
      animSel.onchange = () => {
        this.anim = animSel.value as AnimName;
        this.currentTime = 0;
      };

      this.playBtn.type = 'button';
      this.playBtn.className = 'cs-btn cs-btn-sm';
      this.playBtn.textContent = this.playing ? 'Пауза' : 'Играть';
      this.playBtn.onclick = () => {
        this.playing = !this.playing;
        this.playBtn.textContent = this.playing ? 'Пауза' : 'Играть';
      };

      this.scrubber.type = 'range';
      this.scrubber.className = 'cs-skin-scrubber';
      this.scrubber.min = '0';
      this.scrubber.max = String(this.getAnimDuration());
      this.scrubber.step = '0.01';
      this.scrubber.value = String(this.currentTime);
      this.scrubber.oninput = () => {
        this.playing = false;
        this.playBtn.textContent = 'Играть';
        this.currentTime = Number(this.scrubber.value) || 0;
      };

      this.timeReadout.className = 'cs-skin-time';

      const speedSel = document.createElement('select');
      speedSel.className = 'cs-select cs-skin-compact-sel';
      for (const s of [0.25, 0.5, 1, 1.5, 2]) {
        const o = document.createElement('option');
        o.value = String(s);
        o.textContent = `${s}×`;
        o.selected = this.speed === s;
        speedSel.appendChild(o);
      }
      speedSel.onchange = () => {
        this.speed = Number(speedSel.value) || 1;
      };

      const flipBtn = document.createElement('button');
      flipBtn.type = 'button';
      flipBtn.className = this.facingLeft ? 'cs-btn cs-btn-sm cs-btn-primary' : 'cs-btn cs-btn-sm';
      flipBtn.textContent = this.facingLeft ? '← Влево' : '→ Вправо';
      flipBtn.onclick = () => {
        this.facingLeft = !this.facingLeft;
        flipBtn.className = this.facingLeft ? 'cs-btn cs-btn-sm cs-btn-primary' : 'cs-btn cs-btn-sm';
        flipBtn.textContent = this.facingLeft ? '← Влево' : '→ Вправо';
      };

      const blinkBtn = document.createElement('button');
      blinkBtn.type = 'button';
      blinkBtn.className = 'cs-btn cs-btn-sm';
      blinkBtn.textContent = 'Моргнуть';
      blinkBtn.onclick = () => {
        this.forceBlinkUntil = performance.now() + 260;
      };

      const handlesBtn = document.createElement('button');
      handlesBtn.type = 'button';
      handlesBtn.className = this.showHandles ? 'cs-btn cs-btn-sm cs-btn-primary' : 'cs-btn cs-btn-sm';
      handlesBtn.textContent = 'Рамка';
      handlesBtn.title = 'Показывать рамку и ручки масштабирования выбранной детали';
      handlesBtn.onclick = () => {
        this.showHandles = !this.showHandles;
        handlesBtn.className = this.showHandles ? 'cs-btn cs-btn-sm cs-btn-primary' : 'cs-btn cs-btn-sm';
      };

      const bonesBtn = document.createElement('button');
      bonesBtn.type = 'button';
      bonesBtn.className = this.showBones ? 'cs-btn cs-btn-sm cs-btn-primary' : 'cs-btn cs-btn-sm';
      bonesBtn.textContent = 'Кости';
      bonesBtn.onclick = () => {
        this.showBones = !this.showBones;
        bonesBtn.className = this.showBones ? 'cs-btn cs-btn-sm cs-btn-primary' : 'cs-btn cs-btn-sm';
      };

      const gridBtn = document.createElement('button');
      gridBtn.type = 'button';
      gridBtn.className = this.showGrid ? 'cs-btn cs-btn-sm cs-btn-primary' : 'cs-btn cs-btn-sm';
      gridBtn.textContent = 'Сетка';
      gridBtn.onclick = () => {
        this.showGrid = !this.showGrid;
        gridBtn.className = this.showGrid ? 'cs-btn cs-btn-sm cs-btn-primary' : 'cs-btn cs-btn-sm';
      };

      const bubbleBtn = document.createElement('button');
      bubbleBtn.type = 'button';
      bubbleBtn.className = this.showDecor ? 'cs-btn cs-btn-sm cs-btn-primary' : 'cs-btn cs-btn-sm';
      bubbleBtn.textContent = 'Облачко';
      bubbleBtn.onclick = () => {
        this.showDecor = !this.showDecor;
        bubbleBtn.className = this.showDecor ? 'cs-btn cs-btn-sm cs-btn-primary' : 'cs-btn cs-btn-sm';
      };

      this.controlsHost.append(
        animSel,
        this.playBtn,
        this.scrubber,
        this.timeReadout,
        speedSel,
        flipBtn,
        blinkBtn,
        handlesBtn,
        bonesBtn,
        gridBtn,
        bubbleBtn,
      );
      return;
    }

    if (this.mode === 'pivot') {
      const hint = document.createElement('span');
      hint.className = 'cs-hint';
      hint.textContent = 'Клик/перетаскивание или стрелки (Shift = 5 px) задают пивот детали.';

      const zoomOut = document.createElement('button');
      zoomOut.type = 'button';
      zoomOut.className = 'cs-btn cs-btn-sm';
      zoomOut.textContent = '−';
      zoomOut.onclick = () => {
        this.pivotZoom = Math.max(4, this.pivotZoom - 2);
        this.redraw2d();
      };
      const zoomIn = document.createElement('button');
      zoomIn.type = 'button';
      zoomIn.className = 'cs-btn cs-btn-sm';
      zoomIn.textContent = '+';
      zoomIn.onclick = () => {
        this.pivotZoom = Math.min(20, this.pivotZoom + 2);
        this.redraw2d();
      };

      this.controlsHost.append(hint, zoomOut, zoomIn);
      return;
    }

    // Режим Атлас
    const info = document.createElement('span');
    info.className = 'cs-hint';
    info.textContent = 'Кликните по области детали на атласе, чтобы выбрать её.';
    const repackBtn = document.createElement('button');
    repackBtn.type = 'button';
    repackBtn.className = 'cs-btn cs-btn-sm cs-btn-primary';
    repackBtn.textContent = 'Пересобрать атлас (Pack)';
    repackBtn.onclick = () => this.cb.onRepackAtlas();
    const zoomOut = document.createElement('button');
    zoomOut.type = 'button';
    zoomOut.className = 'cs-btn cs-btn-sm';
    zoomOut.textContent = '−';
    zoomOut.onclick = () => {
      this.atlasZoom = Math.max(1, this.atlasZoom - 0.5);
      this.redraw2d();
    };
    const zoomIn = document.createElement('button');
    zoomIn.type = 'button';
    zoomIn.className = 'cs-btn cs-btn-sm';
    zoomIn.textContent = '+';
    zoomIn.onclick = () => {
      this.atlasZoom = Math.min(6, this.atlasZoom + 0.5);
      this.redraw2d();
    };
    this.controlsHost.append(info, zoomOut, zoomIn, repackBtn);
  }

  private installRigInteractions(): void {
    this.pixiHost.addEventListener('wheel', (e) => {
      e.preventDefault();
      const delta = e.deltaY > 0 ? -0.6 : 0.6;
      this.rigZoom = Math.max(2, Math.min(14, Math.round((this.rigZoom + delta) * 10) / 10));
    }, { passive: false });

    const localPos = (e: PointerEvent): ScreenPt => {
      const r = this.pixiHost.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };

    this.pixiHost.addEventListener('pointerdown', (e) => {
      if (this.mode !== 'rig' || !this.doc || !this.skeleton || !this.lastMats) return;
      const pt = localPos(e);

      // 1. Проверяем захват одной из 8 ручек масштабирования у выбранной детали
      if (this.showHandles) {
        const box = this.getPartScreenBox(this.selectedPart, this.lastMats, this.lastOriginX, this.lastOriginY);
        const region = this.doc.parts[this.selectedPart];
        if (box && region) {
          for (const h of box.handles) {
            if (Math.hypot(pt.x - h.pt.x, pt.y - h.pt.y) <= 9) {
              const startSx = region.sx ?? 1;
              const startSy = region.sy ?? 1;
              this.dragTransform = {
                part: this.selectedPart,
                bone: box.bone,
                handle: h.id,
                startSx,
                startSy,
                refDu: h.lx - region.ax,
                refDv: h.ly - region.ay,
                lastSx: startSx,
                lastSy: startSy,
              };
              this.pixiHost.setPointerCapture(e.pointerId);
              this.pixiHost.style.cursor = h.cursor;
              return;
            }
          }
        }
      }

      // 2. Иначе — выбор части по клику прямо на персонаже (от переднего слоя к заднему)
      const ordered = resolveSkinSlotsOrdered(this.skeleton.slots, this.doc.slotOrder);
      for (let i = ordered.length - 1; i >= 0; i--) {
        const slot = ordered[i]!;
        if (slot.name === 'shadow') continue;
        const targetPart: RigPartName = slot.name === 'head' && this.selectedPart.startsWith('head')
          ? this.selectedPart
          : slot.part;
        const box = this.getPartScreenBox(targetPart, this.lastMats, this.lastOriginX, this.lastOriginY);
        if (!box) continue;
        if (pointInQuad(pt.x, pt.y, [box.tl, box.tr, box.br, box.bl])) {
          this.cb.onSelectPart(targetPart);
          return;
        }
      }
    });

    this.pixiHost.addEventListener('pointermove', (e) => {
      if (this.mode !== 'rig' || !this.doc || !this.lastMats) return;
      const pt = localPos(e);

      if (this.dragTransform) {
        const st = this.dragTransform;
        const off = this.screenDeltaToBoneLocal(pt.x, pt.y, st.bone, this.lastMats);
        if (!off) return;

        let nextSx = st.startSx;
        let nextSy = st.startSy;
        const isCorner = st.handle === 'nw' || st.handle === 'ne' || st.handle === 'se' || st.handle === 'sw';
        if (isCorner && !e.shiftKey) {
          const ux = st.refDu * st.startSx;
          const uy = st.refDv * st.startSy;
          const len2 = ux * ux + uy * uy;
          if (len2 >= 4) {
            const k = (off.du * ux + off.dv * uy) / len2;
            nextSx = clampScale(st.startSx * k);
            nextSy = clampScale(st.startSy * k);
          }
        } else {
          if (st.handle.includes('e') || st.handle.includes('w')) {
            if (Math.abs(st.refDu) >= 2) nextSx = clampScale(off.du / st.refDu);
          }
          if (st.handle.includes('n') || st.handle.includes('s')) {
            if (Math.abs(st.refDv) >= 2) nextSy = clampScale(off.dv / st.refDv);
          }
        }

        if (nextSx !== st.lastSx || nextSy !== st.lastSy) {
          st.lastSx = nextSx;
          st.lastSy = nextSy;
          this.cb.onChangeRegionRect(
            st.part,
            {
              sx: Math.abs(nextSx - 1) < 0.005 ? undefined : nextSx,
              sy: Math.abs(nextSy - 1) < 0.005 ? undefined : nextSy,
            },
            false,
          );
        }
        return;
      }

      if (this.showHandles) {
        const box = this.getPartScreenBox(this.selectedPart, this.lastMats, this.lastOriginX, this.lastOriginY);
        if (box) {
          for (const h of box.handles) {
            if (Math.hypot(pt.x - h.pt.x, pt.y - h.pt.y) <= 9) {
              this.pixiHost.style.cursor = h.cursor;
              return;
            }
          }
        }
      }
      this.pixiHost.style.cursor = 'default';
    });

    const endRigDrag = (): void => {
      if (!this.dragTransform) return;
      const st = this.dragTransform;
      this.dragTransform = null;
      this.pixiHost.style.cursor = 'default';
      if (st.lastSx !== st.startSx || st.lastSy !== st.startSy) {
        this.cb.onChangeRegionRect(
          st.part,
          {
            sx: Math.abs(st.lastSx - 1) < 0.005 ? undefined : st.lastSx,
            sy: Math.abs(st.lastSy - 1) < 0.005 ? undefined : st.lastSy,
          },
          true,
        );
      }
    };
    this.pixiHost.addEventListener('pointerup', endRigDrag);
    this.pixiHost.addEventListener('pointercancel', endRigDrag);
  }

  private getPivotLayout(): { originX: number; originY: number; zoom: number; w: number; h: number } | null {
    if (!this.doc) return null;
    const region = this.doc.parts[this.selectedPart];
    const partCanvas = this.partGraphics[this.selectedPart];
    if (!region || !partCanvas) return null;
    const cw = this.canvas2d.width;
    const ch = this.canvas2d.height;
    const z = this.pivotZoom;
    return {
      originX: Math.round(cw / 2 - (partCanvas.width * z) / 2),
      originY: Math.round(ch / 2 - (partCanvas.height * z) / 2),
      zoom: z,
      w: partCanvas.width,
      h: partCanvas.height,
    };
  }

  private getAtlasLayout(): { originX: number; originY: number; zoom: number } | null {
    if (!this.atlasCanvas) return null;
    const cw = this.canvas2d.width;
    const ch = this.canvas2d.height;
    const z = this.atlasZoom;
    return {
      originX: Math.max(16, Math.round((cw - this.atlasCanvas.width * z) / 2)),
      originY: Math.max(16, Math.round((ch - this.atlasCanvas.height * z) / 2)),
      zoom: z,
    };
  }

  private install2dInteractions(): void {
    const pickPivotFromEvent = (e: PointerEvent, commit: boolean): void => {
      const layout = this.getPivotLayout();
      if (!layout) return;
      const rect = this.canvas2d.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const ax = Math.round(((px - layout.originX) / layout.zoom) * 2) / 2;
      const ay = Math.round(((py - layout.originY) / layout.zoom) * 2) / 2;
      this.cb.onChangePivot(
        this.selectedPart,
        Math.max(-64, Math.min(layout.w + 64, ax)),
        Math.max(-64, Math.min(layout.h + 64, ay)),
        commit,
      );
    };

    this.canvas2d.addEventListener('pointerdown', (e) => {
      if (this.mode === 'pivot') {
        this.draggingPivot = true;
        this.canvas2d.setPointerCapture(e.pointerId);
        pickPivotFromEvent(e, false);
      } else if (this.mode === 'atlas' && this.doc) {
        const layout = this.getAtlasLayout();
        if (!layout) return;
        const rect = this.canvas2d.getBoundingClientRect();
        const ax = (e.clientX - rect.left - layout.originX) / layout.zoom;
        const ay = (e.clientY - rect.top - layout.originY) / layout.zoom;
        for (const k of ALL_SKIN_PART_NAMES) {
          const r = this.doc.parts[k];
          if (!r) continue;
          if (ax >= r.x && ax <= r.x + r.w && ay >= r.y && ay <= r.y + r.h) {
            this.cb.onSelectPart(k);
            break;
          }
        }
      }
    });

    this.canvas2d.addEventListener('pointermove', (e) => {
      if (this.mode === 'pivot' && this.draggingPivot) {
        pickPivotFromEvent(e, false);
      }
    });

    const endDrag = (e: PointerEvent): void => {
      if (this.mode === 'pivot' && this.draggingPivot) {
        this.draggingPivot = false;
        pickPivotFromEvent(e, true);
      }
    };
    this.canvas2d.addEventListener('pointerup', endDrag);
    this.canvas2d.addEventListener('pointercancel', endDrag);

    this.canvas2d.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (this.mode === 'pivot') {
        this.pivotZoom = Math.max(4, Math.min(24, this.pivotZoom + (e.deltaY > 0 ? -1 : 1)));
      } else if (this.mode === 'atlas') {
        this.atlasZoom = Math.max(1, Math.min(6, Math.round((this.atlasZoom + (e.deltaY > 0 ? -0.5 : 0.5)) * 10) / 10));
      }
      this.redraw2d();
    }, { passive: false });
  }

  private drawCheckerboard(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, cell = 8): void {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.fillStyle = '#181c26';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#222836';
    for (let cy = y; cy < y + h; cy += cell) {
      for (let cx = x + (((Math.floor((cy - y) / cell)) % 2) * cell); cx < x + w; cx += cell * 2) {
        ctx.fillRect(cx, cy, cell, cell);
      }
    }
    ctx.restore();
  }

  redraw2d(): void {
    if (this.mode === 'rig') return;
    const rect = this.stageWrap.getBoundingClientRect();
    const cw = Math.max(320, Math.round(rect.width));
    const ch = Math.max(240, Math.round(rect.height));
    if (this.canvas2d.width !== cw || this.canvas2d.height !== ch) {
      this.canvas2d.width = cw;
      this.canvas2d.height = ch;
    }
    const ctx = this.canvas2d.getContext('2d');
    if (!ctx || !this.doc) return;

    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = '#0b0e14';
    ctx.fillRect(0, 0, cw, ch);

    if (this.mode === 'pivot') {
      const region = this.doc.parts[this.selectedPart];
      const partCanvas = this.partGraphics[this.selectedPart];
      if (!region || !partCanvas) {
        ctx.fillStyle = '#94a3b8';
        ctx.font = '500 14px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`Деталь «${SKIN_PART_META[this.selectedPart].label}» не загружена`, cw / 2, ch / 2);
        return;
      }
      const layout = this.getPivotLayout()!;
      const drawW = layout.w * layout.zoom;
      const drawH = layout.h * layout.zoom;
      this.drawCheckerboard(ctx, layout.originX, layout.originY, drawW, drawH, Math.max(6, layout.zoom));

      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(partCanvas, layout.originX, layout.originY, drawW, drawH);
      ctx.restore();

      if (layout.zoom >= 6) {
        ctx.strokeStyle = 'rgba(255,255,255,0.08)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let px = 0; px <= layout.w; px++) {
          const x = layout.originX + px * layout.zoom;
          ctx.moveTo(x, layout.originY);
          ctx.lineTo(x, layout.originY + drawH);
        }
        for (let py = 0; py <= layout.h; py++) {
          const y = layout.originY + py * layout.zoom;
          ctx.moveTo(layout.originX, y);
          ctx.lineTo(layout.originX + drawW, y);
        }
        ctx.stroke();
      }

      ctx.strokeStyle = 'rgba(145, 70, 255, 0.75)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(layout.originX, layout.originY, drawW, drawH);

      // Перекрестие пивота (ax, ay)
      const crossX = layout.originX + region.ax * layout.zoom;
      const crossY = layout.originY + region.ay * layout.zoom;
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(crossX - 18, crossY);
      ctx.lineTo(crossX + 18, crossY);
      ctx.moveTo(crossX, crossY - 18);
      ctx.lineTo(crossX, crossY + 18);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(crossX, crossY, 6, 0, Math.PI * 2);
      ctx.strokeStyle = '#0b0e14';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2;
      ctx.stroke();

      // Мини-превью живого персонажа в правом верхнем углу режима "Пивот"
      if (this.skeleton && this.atlasCanvas) {
        const boxW = 124;
        const boxH = 156;
        const bx = cw - boxW - 14;
        const by = 14;
        ctx.fillStyle = 'rgba(18, 23, 34, 0.92)';
        ctx.fillRect(bx, by, boxW, boxH);
        ctx.strokeStyle = 'rgba(255,255,255,0.14)';
        ctx.lineWidth = 1;
        ctx.strokeRect(bx, by, boxW, boxH);

        const mats = evaluateSkeletonMatrices(this.skeleton, 'idle', this.miniAnimTimer);
        const manifest = skinDocToManifest(this.doc);
        const rigToPreview = (manifest.rigScale || 0.5) * 3.5;
        const anchorX = bx + boxW / 2;
        const anchorY = by + boxH - 22;
        const orderedSlots = resolveSkinSlotsOrdered(this.skeleton.slots, manifest.slotOrder);
        for (const slot of orderedSlots) {
          const r = manifest.parts[slot.part];
          if (!r || r.w <= 0 || r.h <= 0) continue;
          const m = mats[slot.bone];
          ctx.save();
          ctx.imageSmoothingEnabled = false;
          ctx.translate(anchorX, anchorY);
          ctx.scale(rigToPreview, rigToPreview);
          ctx.transform(m.a, m.b, m.c, m.d, m.tx, m.ty);
          if ((r.sx ?? 1) !== 1 || (r.sy ?? 1) !== 1) {
            ctx.scale(r.sx ?? 1, r.sy ?? 1);
          }
          ctx.drawImage(this.atlasCanvas, r.x, r.y, r.w, r.h, -r.ax, -r.ay, r.w, r.h);
          ctx.restore();
        }
        ctx.fillStyle = '#94a3b8';
        ctx.font = '500 11px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Живое превью', bx + boxW / 2, by + boxH - 6);
      }
      return;
    }

    // Режим Атласа
    if (!this.atlasCanvas) return;
    const layout = this.getAtlasLayout()!;
    const drawW = this.atlasCanvas.width * layout.zoom;
    const drawH = this.atlasCanvas.height * layout.zoom;
    this.drawCheckerboard(ctx, layout.originX, layout.originY, drawW, drawH, 10);

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.atlasCanvas, layout.originX, layout.originY, drawW, drawH);
    ctx.restore();

    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.lineWidth = 1;
    ctx.strokeRect(layout.originX, layout.originY, drawW, drawH);

    for (const k of ALL_SKIN_PART_NAMES) {
      const r = this.doc.parts[k];
      if (!r || r.w <= 0 || r.h <= 0) continue;
      const rx = layout.originX + r.x * layout.zoom;
      const ry = layout.originY + r.y * layout.zoom;
      const rw = r.w * layout.zoom;
      const rh = r.h * layout.zoom;
      const isSel = k === this.selectedPart;
      ctx.strokeStyle = isSel ? '#fbbf24' : 'rgba(145, 70, 255, 0.72)';
      ctx.lineWidth = isSel ? 2 : 1;
      ctx.strokeRect(rx, ry, rw, rh);
      if (isSel) {
        const px = rx + r.ax * layout.zoom;
        const py = ry + r.ay * layout.zoom;
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath();
        ctx.arc(px, py, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}
