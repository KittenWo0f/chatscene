import { Application, Container, Graphics } from 'pixi.js';
import {
  deriveAssetInteraction,
  resolveAssetRect,
  type Rect,
  type SceneAssetInstance,
  type SceneDocument,
  type Vec2,
} from '@chatscene/shared';
import { SceneRenderer } from '../scene/renderer.js';

export type EditorMode = 'decor' | 'zones';

export type ZoneSelection =
  | { kind: 'walkable'; index: number }
  | { kind: 'obstacle'; index: number }
  | { kind: 'benchHit' }
  | { kind: 'benchSeat'; index: number }
  | { kind: 'snowman' }
  | { kind: 'christmasTree' }
  | { kind: 'assetInteractive'; assetId: string }
  | { kind: 'entrance' }
  | { kind: 'exit' }
  | { kind: 'idleSpot'; index: number }
  | { kind: 'gatherSpot'; index: number }
  | null;

export interface DropAssetPayload {
  kind: 'preset' | 'upload';
  assetKey: string;
  name: string;
  width: number;
  height: number;
  variant?: string;
}

export interface CanvasControllerOptions {
  host: HTMLElement;
  httpBase: string;
  onSelectAssets: (ids: string[]) => void;
  onSelectZone: (zone: ZoneSelection) => void;
  onLiveDocChange: (doc: SceneDocument) => void;
  onCommitDoc: (doc: SceneDocument) => void;
  onDropLibraryAsset: (payload: DropAssetPayload, worldX: number, worldY: number) => void;
  onContextMenu: (clientX: number, clientY: number, worldX: number, worldY: number, hitAssetId: string | null) => void;
  onZoomChange: (zoom: number) => void;
}

type HandleKind = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rot';

type DragState =
  | { kind: 'pan'; startClientX: number; startClientY: number; startPanX: number; startPanY: number }
  | { kind: 'marquee'; startWorldX: number; startWorldY: number; curWorldX: number; curWorldY: number; additive: boolean }
  | {
      kind: 'moveAssets';
      startWorldX: number;
      startWorldY: number;
      initial: Map<string, { x: number; y: number; unit: 'px' | '%'; left: number; top: number; w: number; h: number }>;
      moved: boolean;
    }
  | {
      kind: 'resizeAsset';
      assetId: string;
      handle: Exclude<HandleKind, 'rot'>;
      startCenterX: number;
      startCenterY: number;
      startW: number;
      startH: number;
      rotationDeg: number;
      changed: boolean;
    }
  | {
      kind: 'rotateAsset';
      assetId: string;
      centerX: number;
      centerY: number;
      changed: boolean;
    }
  | {
      kind: 'moveZone';
      target: NonNullable<ZoneSelection>;
      startWorldX: number;
      startWorldY: number;
      origX: number;
      origY: number;
      origW?: number;
      origH?: number;
      resizeCorner?: boolean;
      changed: boolean;
    };

function cloneDoc(doc: SceneDocument): SceneDocument {
  return JSON.parse(JSON.stringify(doc)) as SceneDocument;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function pointInRotatedBox(wx: number, wy: number, a: SceneAssetInstance, sceneW: number, sceneH: number): boolean {
  const r = resolveAssetRect(a, sceneW, sceneH);
  const cx = r.left + r.scaledWidth / 2;
  const cy = r.top + r.scaledHeight / 2;
  const rad = (-a.rotation * Math.PI) / 180;
  const dx = wx - cx;
  const dy = wy - cy;
  const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
  const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
  return Math.abs(lx) <= r.scaledWidth / 2 + 3 && Math.abs(ly) <= r.scaledHeight / 2 + 3;
}

export class EditorCanvasController {
  private readonly app = new Application();
  private readonly world = new Container();
  private readonly frameGfx = new Graphics();
  private readonly gridGfx = new Graphics();
  private readonly zoneLayer = new Container();
  private readonly guidesGfx = new Graphics();
  private readonly selectionGfx = new Graphics();
  private readonly marqueeGfx = new Graphics();
  private renderer: SceneRenderer | null = null;

  private doc: SceneDocument | null = null;
  private mode: EditorMode = 'decor';
  private selectedAssetIds: string[] = [];
  private selectedZone: ZoneSelection = null;
  private gridEnabled = true;
  private snapEnabled = true;
  private gridSize = 16;

  private zoom = 1;
  private fitScale = 1;
  private panX = 0;
  private panY = 0;
  private spaceDown = false;
  private drag: DragState | null = null;
  private destroyed = false;
  private ro: ResizeObserver | null = null;

  private constructor(private readonly opt: CanvasControllerOptions) {}

  static async create(opt: CanvasControllerOptions): Promise<EditorCanvasController> {
    const ctrl = new EditorCanvasController(opt);
    await ctrl.init();
    return ctrl;
  }

  private async init(): Promise<void> {
    await this.app.init({
      resizeTo: this.opt.host,
      background: 0x0f1218,
      antialias: true,
      autoDensity: true,
      resolution: window.devicePixelRatio || 1,
    });
    if (this.destroyed) {
      this.app.destroy(true, { children: true });
      return;
    }

    this.app.canvas.style.display = 'block';
    this.app.canvas.style.width = '100%';
    this.app.canvas.style.height = '100%';
    this.opt.host.appendChild(this.app.canvas);

    this.world.sortableChildren = true;
    this.frameGfx.zIndex = -1_100_000;
    this.gridGfx.zIndex = 20_000;
    this.zoneLayer.zIndex = 25_000;
    this.guidesGfx.zIndex = 30_000;
    this.selectionGfx.zIndex = 35_000;
    this.marqueeGfx.zIndex = 40_000;

    this.world.addChild(
      this.frameGfx,
      this.gridGfx,
      this.zoneLayer,
      this.guidesGfx,
      this.selectionGfx,
      this.marqueeGfx,
    );
    this.app.stage.addChild(this.world);

    this.renderer = new SceneRenderer(this.world, this.opt.httpBase);

    this.app.ticker.add((t) => {
      this.renderer?.update(t.deltaMS / 1000, null);
    });

    this.ro = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          this.app.resize();
          this.updateTransform();
        })
      : null;
    this.ro?.observe(this.opt.host);

    this.installEvents();
  }

  destroy(): void {
    this.destroyed = true;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    this.ro?.disconnect();
    this.renderer?.destroy();
    this.app.destroy(true, { children: true });
  }

  async setDocument(doc: SceneDocument, keepViewport = true): Promise<void> {
    const prevSize = this.doc ? `${this.doc.settings.width}x${this.doc.settings.height}` : '';
    const nextSize = `${doc.settings.width}x${doc.settings.height}`;
    this.doc = cloneDoc(doc);
    await this.renderer?.applyScene(this.doc);
    this.drawFrameAndGrid();
    this.drawZones();
    this.drawSelection();
    if (!keepViewport || prevSize !== nextSize) {
      this.fitToScreen();
    } else {
      this.updateTransform();
    }
  }

  setMode(mode: EditorMode): void {
    this.mode = mode;
    this.zoneLayer.visible = mode === 'zones';
    this.drawZones();
    this.drawSelection();
  }

  setSelection(assetIds: string[], zone: ZoneSelection = this.selectedZone): void {
    this.selectedAssetIds = [...assetIds];
    this.selectedZone = zone;
    this.drawZones();
    this.drawSelection();
  }

  setGrid(enabled: boolean): void {
    this.gridEnabled = enabled;
    this.drawFrameAndGrid();
  }

  setSnap(enabled: boolean): void {
    this.snapEnabled = enabled;
  }

  getZoom(): number {
    return this.zoom;
  }

  fitToScreen(): void {
    if (!this.doc) return;
    const sw = Math.max(100, this.app.screen.width - 48);
    const sh = Math.max(100, this.app.screen.height - 48);
    this.fitScale = Math.min(sw / this.doc.settings.width, sh / this.doc.settings.height);
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.updateTransform();
    this.opt.onZoomChange(this.zoom);
  }

  setZoom(nextZoom: number, clientPivotX?: number, clientPivotY?: number): void {
    if (!this.doc) return;
    const clamped = Math.max(0.25, Math.min(4, nextZoom));
    const rect = this.app.canvas.getBoundingClientRect();
    const px = clientPivotX !== undefined ? clientPivotX - rect.left : this.app.screen.width / 2;
    const py = clientPivotY !== undefined ? clientPivotY - rect.top : this.app.screen.height / 2;
    const oldScale = this.fitScale * this.zoom;
    const baseOffOldX = (this.app.screen.width - this.doc.settings.width * oldScale) / 2;
    const baseOffOldY = (this.app.screen.height - this.doc.settings.height * oldScale) / 2;
    const worldX = (px - (baseOffOldX + this.panX)) / oldScale;
    const worldY = (py - (baseOffOldY + this.panY)) / oldScale;

    this.zoom = clamped;
    const newScale = this.fitScale * this.zoom;
    const baseOffNewX = (this.app.screen.width - this.doc.settings.width * newScale) / 2;
    const baseOffNewY = (this.app.screen.height - this.doc.settings.height * newScale) / 2;
    this.panX = px - worldX * newScale - baseOffNewX;
    this.panY = py - worldY * newScale - baseOffNewY;
    this.updateTransform();
    this.opt.onZoomChange(this.zoom);
  }

  private updateTransform(): void {
    if (!this.doc) return;
    const sw = Math.max(100, this.app.screen.width - 48);
    const sh = Math.max(100, this.app.screen.height - 48);
    this.fitScale = Math.min(sw / this.doc.settings.width, sh / this.doc.settings.height);
    const scale = this.fitScale * this.zoom;
    const baseX = (this.app.screen.width - this.doc.settings.width * scale) / 2;
    const baseY = (this.app.screen.height - this.doc.settings.height * scale) / 2;
    this.world.scale.set(scale);
    this.world.position.set(baseX + this.panX, baseY + this.panY);
    this.drawSelection();
    this.drawZones();
  }

  private screenToWorld(clientX: number, clientY: number): { x: number; y: number } {
    const r = this.app.canvas.getBoundingClientRect();
    const scale = Math.max(0.01, this.world.scale.x);
    return {
      x: (clientX - r.left - this.world.position.x) / scale,
      y: (clientY - r.top - this.world.position.y) / scale,
    };
  }

  private drawFrameAndGrid(): void {
    this.frameGfx.clear();
    this.gridGfx.clear();
    if (!this.doc) return;
    const { width, height } = this.doc.settings;
    this.frameGfx
      .rect(-1, -1, width + 2, height + 2)
      .stroke({ color: 0x334155, width: 1.5 });

    if (!this.gridEnabled) return;
    const step = this.gridSize;
    for (let x = step; x < width; x += step) {
      this.gridGfx.moveTo(x, 0).lineTo(x, height);
    }
    for (let y = step; y < height; y += step) {
      this.gridGfx.moveTo(0, y).lineTo(width, y);
    }
    this.gridGfx.stroke({ color: 0xffffff, width: 0.75, alpha: 0.08 });
  }

  private getAssetBoundsWorld(a: SceneAssetInstance): {
    cx: number;
    cy: number;
    w: number;
    h: number;
    corners: Vec2[];
    rotHandle: Vec2;
  } {
    const doc = this.doc!;
    const r = resolveAssetRect(a, doc.settings.width, doc.settings.height);
    const cx = r.left + r.scaledWidth / 2;
    const cy = r.top + r.scaledHeight / 2;
    const hw = r.scaledWidth / 2;
    const hh = r.scaledHeight / 2;
    const rad = (a.rotation * Math.PI) / 180;
    const rot = (lx: number, ly: number): Vec2 => ({
      x: cx + lx * Math.cos(rad) - ly * Math.sin(rad),
      y: cy + lx * Math.sin(rad) + ly * Math.cos(rad),
    });
    const handleDist = 18 / Math.max(0.25, this.world.scale.x);
    return {
      cx,
      cy,
      w: r.scaledWidth,
      h: r.scaledHeight,
      corners: [rot(-hw, -hh), rot(hw, -hh), rot(hw, hh), rot(-hw, hh)],
      rotHandle: rot(0, -hh - handleDist),
    };
  }

  private getHandlesForSingle(a: SceneAssetInstance): Array<{ kind: HandleKind; x: number; y: number }> {
    const doc = this.doc!;
    const r = resolveAssetRect(a, doc.settings.width, doc.settings.height);
    const cx = r.left + r.scaledWidth / 2;
    const cy = r.top + r.scaledHeight / 2;
    const hw = r.scaledWidth / 2;
    const hh = r.scaledHeight / 2;
    const rad = (a.rotation * Math.PI) / 180;
    const rot = (lx: number, ly: number): Vec2 => ({
      x: cx + lx * Math.cos(rad) - ly * Math.sin(rad),
      y: cy + lx * Math.sin(rad) + ly * Math.cos(rad),
    });
    const rotDist = 18 / Math.max(0.25, this.world.scale.x);
    return [
      { kind: 'nw', ...rot(-hw, -hh) },
      { kind: 'n', ...rot(0, -hh) },
      { kind: 'ne', ...rot(hw, -hh) },
      { kind: 'e', ...rot(hw, 0) },
      { kind: 'se', ...rot(hw, hh) },
      { kind: 's', ...rot(0, hh) },
      { kind: 'sw', ...rot(-hw, hh) },
      { kind: 'w', ...rot(-hw, 0) },
      { kind: 'rot', ...rot(0, -hh - rotDist) },
    ];
  }

  private drawSelection(): void {
    this.selectionGfx.clear();
    if (!this.doc || this.mode !== 'decor' || this.selectedAssetIds.length === 0) return;

    const inv = 1 / Math.max(0.25, this.world.scale.x);
    const doc = this.doc;
    const selected = this.selectedAssetIds
      .map((id) => doc.assets.find((a) => a.id === id))
      .filter((a): a is SceneAssetInstance => Boolean(a));

    for (const a of selected) {
      const b = this.getAssetBoundsWorld(a);
      this.selectionGfx
        .moveTo(b.corners[0]!.x, b.corners[0]!.y)
        .lineTo(b.corners[1]!.x, b.corners[1]!.y)
        .lineTo(b.corners[2]!.x, b.corners[2]!.y)
        .lineTo(b.corners[3]!.x, b.corners[3]!.y)
        .closePath()
        .stroke({ color: a.locked ? 0xf59e0b : 0xa855f7, width: 1.5 * inv });
    }

    if (selected.length === 1 && !selected[0]!.locked) {
      const a = selected[0]!;
      const handles = this.getHandlesForSingle(a);
      const topMid = handles.find((h) => h.kind === 'n')!;
      const rotH = handles.find((h) => h.kind === 'rot')!;
      this.selectionGfx.moveTo(topMid.x, topMid.y).lineTo(rotH.x, rotH.y).stroke({ color: 0xa855f7, width: 1.2 * inv });

      const size = 6.5 * inv;
      for (const h of handles) {
        if (h.kind === 'rot') {
          this.selectionGfx.circle(h.x, h.y, size * 0.68).fill(0xffffff).stroke({ color: 0x9146ff, width: 1.5 * inv });
        } else {
          this.selectionGfx
            .rect(h.x - size / 2, h.y - size / 2, size, size)
            .fill(0xffffff)
            .stroke({ color: 0x9146ff, width: 1.4 * inv });
        }
      }
    }
  }

  private drawZones(): void {
    for (const ch of this.zoneLayer.removeChildren()) ch.destroy({ children: true });
    if (!this.doc || this.mode !== 'zones') return;

    const inv = 1 / Math.max(0.25, this.world.scale.x);
    const nav = this.doc.navigation;
    const g = new Graphics();

    const isSelected = (kind: NonNullable<ZoneSelection>['kind'], index?: number): boolean => {
      if (!this.selectedZone || this.selectedZone.kind !== kind) return false;
      if ('index' in this.selectedZone) return this.selectedZone.index === index;
      return true;
    };

    const drawRectZone = (r: Rect, fill: number, stroke: number, active: boolean): void => {
      g.rect(r.x, r.y, r.w, r.h)
        .fill({ color: fill, alpha: active ? 0.34 : 0.18 })
        .stroke({ color: stroke, width: (active ? 2.4 : 1.4) * inv });
      if (active) {
        const hs = 7 * inv;
        g.rect(r.x + r.w - hs / 2, r.y + r.h - hs / 2, hs, hs)
          .fill(0xffffff)
          .stroke({ color: stroke, width: 1.5 * inv });
      }
    };

    nav.walkable.forEach((r, i) => drawRectZone(r, 0x22c55e, 0x4ade80, isSelected('walkable', i)));
    nav.obstacles.forEach((r, i) => drawRectZone(r, 0xef4444, 0xf87171, isSelected('obstacle', i)));
    if (nav.bench) {
      drawRectZone(nav.bench.hitArea, 0xf59e0b, 0xfbbf24, isSelected('benchHit'));
      nav.bench.seats.forEach((s, i) => {
        const active = isSelected('benchSeat', i);
        g.circle(s.x, s.y, (active ? 6.5 : 5) * inv).fill(0x38bdf8).stroke({ color: 0xffffff, width: (active ? 2 : 1) * inv });
      });
    }

    const drawPoint = (p: Vec2, color: number, active: boolean, radius = 5.5): void => {
      g.circle(p.x, p.y, (active ? radius + 2 : radius) * inv)
        .fill(color)
        .stroke({ color: active ? 0xffffff : 0x0b0e14, width: (active ? 2 : 1.2) * inv });
    };

    nav.idleSpots.forEach((p, i) => drawPoint(p, 0xa855f7, isSelected('idleSpot', i), 4.5));
    nav.gatherSpots.forEach((p, i) => drawPoint(p, 0xec4899, isSelected('gatherSpot', i), 5));
    if (nav.snowman) drawPoint(nav.snowman, 0x22d3ee, isSelected('snowman'), 6.5);
    if (nav.christmasTree) drawPoint(nav.christmasTree, 0xfacc15, isSelected('christmasTree'), 6.5);
    drawPoint(nav.entrance, 0x16a34a, isSelected('entrance'), 7);
    drawPoint(nav.exit, 0xf97316, isSelected('exit'), 7);

    // Интерактивные зоны, автоматически вычисляемые из размещённых объектов (ёлки, скамейки, снеговики)
    const groupHidden = new Set(this.doc.groups.filter((gr) => gr.hidden).map((gr) => gr.id));
    for (const a of this.doc.assets) {
      if (a.hidden || (a.groupId && groupHidden.has(a.groupId))) continue;
      const derived = deriveAssetInteraction(a, this.doc.settings.width, this.doc.settings.height);
      if (!derived) continue;
      const active = this.selectedZone?.kind === 'assetInteractive' && this.selectedZone.assetId === derived.assetId;
      if (derived.obstacle) {
        const r = derived.obstacle;
        g.rect(r.x, r.y, r.w, r.h)
          .fill({ color: 0xf97316, alpha: active ? 0.34 : 0.16 })
          .stroke({ color: 0xfb923c, width: (active ? 2.2 : 1.2) * inv });
      }
      if (derived.kind === 'bench') {
        const hb = derived.bench.hitArea;
        g.rect(hb.x, hb.y, hb.w, hb.h)
          .fill({ color: 0xf59e0b, alpha: active ? 0.24 : 0.1 })
          .stroke({ color: 0xfbbf24, width: (active ? 2.2 : 1.2) * inv });
        for (const s of derived.bench.seats) {
          g.circle(s.x, s.y, (active ? 5.5 : 4.2) * inv)
            .fill(0x38bdf8)
            .stroke({ color: 0xffffff, width: (active ? 1.8 : 1) * inv });
        }
      } else if (derived.kind === 'snowman') {
        drawPoint({ x: derived.snowman.x, y: derived.snowman.y }, 0x22d3ee, active, 6.5);
      } else if (derived.kind === 'christmasTree') {
        drawPoint(derived.pos, 0xfacc15, active, 6.5);
      }
    }

    this.zoneLayer.addChild(g);
  }

  private hitTestAsset(wx: number, wy: number): SceneAssetInstance | null {
    if (!this.doc) return null;
    const { width, height } = this.doc.settings;
    const hiddenGroups = new Set(this.doc.groups.filter((g) => g.hidden).map((g) => g.id));
    const lockedGroups = new Set(this.doc.groups.filter((g) => g.locked).map((g) => g.id));
    const candidates = [...this.doc.assets]
      .filter((a) => !a.hidden && !(a.groupId && hiddenGroups.has(a.groupId)))
      .sort((a, b) => b.zOrder - a.zOrder);
    for (const a of candidates) {
      if (a.locked || (a.groupId && lockedGroups.has(a.groupId))) continue;
      if (pointInRotatedBox(wx, wy, a, width, height)) return a;
    }
    return null;
  }

  private hitTestZone(wx: number, wy: number): { target: NonNullable<ZoneSelection>; resizeCorner: boolean } | null {
    if (!this.doc) return null;
    const nav = this.doc.navigation;
    const hitTol = 8 / Math.max(0.25, this.world.scale.x);
    const nearPt = (p: Vec2): boolean => Math.hypot(wx - p.x, wy - p.y) <= hitTol;

    if (nav.bench) {
      for (let i = nav.bench.seats.length - 1; i >= 0; i--) {
        if (nearPt(nav.bench.seats[i]!)) return { target: { kind: 'benchSeat', index: i }, resizeCorner: false };
      }
    }
    if (nearPt(nav.entrance)) return { target: { kind: 'entrance' }, resizeCorner: false };
    if (nearPt(nav.exit)) return { target: { kind: 'exit' }, resizeCorner: false };
    if (nav.snowman && nearPt(nav.snowman)) return { target: { kind: 'snowman' }, resizeCorner: false };
    if (nav.christmasTree && nearPt(nav.christmasTree)) return { target: { kind: 'christmasTree' }, resizeCorner: false };
    for (let i = nav.gatherSpots.length - 1; i >= 0; i--) {
      if (nearPt(nav.gatherSpots[i]!)) return { target: { kind: 'gatherSpot', index: i }, resizeCorner: false };
    }
    for (let i = nav.idleSpots.length - 1; i >= 0; i--) {
      if (nearPt(nav.idleSpots[i]!)) return { target: { kind: 'idleSpot', index: i }, resizeCorner: false };
    }

    const hitRect = (r: Rect, active: boolean): { hit: boolean; corner: boolean } => {
      if (active && Math.hypot(wx - (r.x + r.w), wy - (r.y + r.h)) <= hitTol * 1.2) {
        return { hit: true, corner: true };
      }
      if (wx >= r.x && wx <= r.x + r.w && wy >= r.y && wy <= r.y + r.h) {
        return { hit: true, corner: false };
      }
      return { hit: false, corner: false };
    };

    if (nav.bench) {
      const h = hitRect(nav.bench.hitArea, this.selectedZone?.kind === 'benchHit');
      if (h.hit) return { target: { kind: 'benchHit' }, resizeCorner: h.corner };
    }
    for (let i = nav.obstacles.length - 1; i >= 0; i--) {
      const active = this.selectedZone?.kind === 'obstacle' && this.selectedZone.index === i;
      const h = hitRect(nav.obstacles[i]!, active);
      if (h.hit) return { target: { kind: 'obstacle', index: i }, resizeCorner: h.corner };
    }
    for (let i = nav.walkable.length - 1; i >= 0; i--) {
      const active = this.selectedZone?.kind === 'walkable' && this.selectedZone.index === i;
      const h = hitRect(nav.walkable[i]!, active);
      if (h.hit) return { target: { kind: 'walkable', index: i }, resizeCorner: h.corner };
    }
    return null;
  }

  private syncLiveAssetHandle(a: SceneAssetInstance): void {
    if (!this.doc || !this.renderer) return;
    const handle = this.renderer.getAssetHandle(a.id);
    if (!handle) return;
    const rect = resolveAssetRect(a, this.doc.settings.width, this.doc.settings.height);
    handle.container.position.set(rect.x, rect.y);
    handle.container.rotation = (a.rotation * Math.PI) / 180;
    handle.sprite.anchor.set(rect.ax, rect.ay);
    handle.sprite.width = rect.scaledWidth * (a.flipX ? -1 : 1);
    handle.sprite.height = rect.scaledHeight * (a.flipY ? -1 : 1);
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.code === 'Space') {
      const target = e.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) return;
      this.spaceDown = true;
      this.app.canvas.style.cursor = 'grab';
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'Space') {
      this.spaceDown = false;
      this.app.canvas.style.cursor = '';
    }
  };

  private installEvents(): void {
    const canvas = this.app.canvas;
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);

    canvas.addEventListener('wheel', (e) => {
      if (!this.doc) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      this.setZoom(this.zoom * factor, e.clientX, e.clientY);
    }, { passive: false });

    canvas.addEventListener('contextmenu', (e) => {
      if (!this.doc) return;
      e.preventDefault();
      const w = this.screenToWorld(e.clientX, e.clientY);
      const hit = this.mode === 'decor' ? this.hitTestAsset(w.x, w.y) : null;
      if (hit && !this.selectedAssetIds.includes(hit.id)) {
        this.selectedAssetIds = [hit.id];
        this.drawSelection();
        this.opt.onSelectAssets([...this.selectedAssetIds]);
      }
      this.opt.onContextMenu(e.clientX, e.clientY, w.x, w.y, hit?.id ?? null);
    });

    canvas.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types.includes('application/x-chatscene-asset')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }
    });

    canvas.addEventListener('drop', (e) => {
      const raw = e.dataTransfer?.getData('application/x-chatscene-asset');
      if (!raw || !this.doc) return;
      e.preventDefault();
      try {
        const payload = JSON.parse(raw) as DropAssetPayload;
        const w = this.screenToWorld(e.clientX, e.clientY);
        this.opt.onDropLibraryAsset(payload, Math.round(w.x), Math.round(w.y));
      } catch {
        /* ignore invalid drop */
      }
    });

    canvas.addEventListener('pointerdown', (e) => {
      if (!this.doc) return;
      canvas.focus?.();
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }

      // Средняя кнопка или Space+drag — панорамирование
      if (e.button === 1 || (e.button === 0 && this.spaceDown)) {
        this.drag = {
          kind: 'pan',
          startClientX: e.clientX,
          startClientY: e.clientY,
          startPanX: this.panX,
          startPanY: this.panY,
        };
        canvas.style.cursor = 'grabbing';
        return;
      }

      if (e.button !== 0) return;
      const w = this.screenToWorld(e.clientX, e.clientY);

      if (this.mode === 'zones') {
        const hit = this.hitTestZone(w.x, w.y);
        if (!hit) {
          this.selectedZone = null;
          this.drawZones();
          this.opt.onSelectZone(null);
          return;
        }
        this.selectedZone = hit.target;
        this.drawZones();
        this.opt.onSelectZone(hit.target);

        const nav = this.doc.navigation;
        let origX = 0;
        let origY = 0;
        let origW: number | undefined;
        let origH: number | undefined;
        const t = hit.target;
        if (t.kind === 'walkable') {
          const r = nav.walkable[t.index]!;
          origX = r.x; origY = r.y; origW = r.w; origH = r.h;
        } else if (t.kind === 'obstacle') {
          const r = nav.obstacles[t.index]!;
          origX = r.x; origY = r.y; origW = r.w; origH = r.h;
        } else if (t.kind === 'benchHit' && nav.bench) {
          origX = nav.bench.hitArea.x; origY = nav.bench.hitArea.y;
          origW = nav.bench.hitArea.w; origH = nav.bench.hitArea.h;
        } else if (t.kind === 'benchSeat' && nav.bench) {
          const p = nav.bench.seats[t.index]!;
          origX = p.x; origY = p.y;
        } else if (t.kind === 'snowman' && nav.snowman) {
          origX = nav.snowman.x; origY = nav.snowman.y;
        } else if (t.kind === 'christmasTree' && nav.christmasTree) {
          origX = nav.christmasTree.x; origY = nav.christmasTree.y;
        } else if (t.kind === 'entrance') {
          origX = nav.entrance.x; origY = nav.entrance.y;
        } else if (t.kind === 'exit') {
          origX = nav.exit.x; origY = nav.exit.y;
        } else if (t.kind === 'idleSpot') {
          const p = nav.idleSpots[t.index]!;
          origX = p.x; origY = p.y;
        } else if (t.kind === 'gatherSpot') {
          const p = nav.gatherSpots[t.index]!;
          origX = p.x; origY = p.y;
        }

        this.drag = {
          kind: 'moveZone',
          target: t,
          startWorldX: w.x,
          startWorldY: w.y,
          origX,
          origY,
          origW,
          origH,
          resizeCorner: hit.resizeCorner,
          changed: false,
        };
        return;
      }

      // Режим декора
      // 1. Проверка ручек масштаба и поворота при одиночном выделении
      if (this.selectedAssetIds.length === 1) {
        const single = this.doc.assets.find((a) => a.id === this.selectedAssetIds[0]);
        if (single && !single.locked) {
          const handles = this.getHandlesForSingle(single);
          const tol = 8 / Math.max(0.25, this.world.scale.x);
          const hitH = handles.find((h) => Math.hypot(w.x - h.x, w.y - h.y) <= tol);
          if (hitH) {
            const b = this.getAssetBoundsWorld(single);
            if (hitH.kind === 'rot') {
              this.drag = { kind: 'rotateAsset', assetId: single.id, centerX: b.cx, centerY: b.cy, changed: false };
            } else {
              this.drag = {
                kind: 'resizeAsset',
                assetId: single.id,
                handle: hitH.kind,
                startCenterX: b.cx,
                startCenterY: b.cy,
                startW: b.w,
                startH: b.h,
                rotationDeg: single.rotation,
                changed: false,
              };
            }
            return;
          }
        }
      }

      // 2. Попадание в ассет
      const hitAsset = this.hitTestAsset(w.x, w.y);
      if (hitAsset) {
        if (e.shiftKey) {
          if (this.selectedAssetIds.includes(hitAsset.id)) {
            this.selectedAssetIds = this.selectedAssetIds.filter((id) => id !== hitAsset.id);
          } else {
            this.selectedAssetIds = [...this.selectedAssetIds, hitAsset.id];
          }
          this.drawSelection();
          this.opt.onSelectAssets([...this.selectedAssetIds]);
          return;
        }
        if (!this.selectedAssetIds.includes(hitAsset.id)) {
          this.selectedAssetIds = [hitAsset.id];
          this.drawSelection();
          this.opt.onSelectAssets([...this.selectedAssetIds]);
        }

        const initial = new Map<string, { x: number; y: number; unit: 'px' | '%'; left: number; top: number; w: number; h: number }>();
        for (const id of this.selectedAssetIds) {
          const a = this.doc.assets.find((item) => item.id === id);
          if (!a || a.locked) continue;
          const r = resolveAssetRect(a, this.doc.settings.width, this.doc.settings.height);
          initial.set(id, { x: a.x, y: a.y, unit: a.unit, left: r.left, top: r.top, w: r.scaledWidth, h: r.scaledHeight });
        }
        if (initial.size > 0) {
          this.drag = {
            kind: 'moveAssets',
            startWorldX: w.x,
            startWorldY: w.y,
            initial,
            moved: false,
          };
        }
        return;
      }

      // 3. Рамка мультивыделения
      if (!e.shiftKey && this.selectedAssetIds.length > 0) {
        this.selectedAssetIds = [];
        this.drawSelection();
        this.opt.onSelectAssets([]);
      }
      this.drag = {
        kind: 'marquee',
        startWorldX: w.x,
        startWorldY: w.y,
        curWorldX: w.x,
        curWorldY: w.y,
        additive: e.shiftKey,
      };
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!this.drag || !this.doc) return;
      if (this.drag.kind === 'pan') {
        this.panX = this.drag.startPanX + (e.clientX - this.drag.startClientX);
        this.panY = this.drag.startPanY + (e.clientY - this.drag.startClientY);
        this.updateTransform();
        return;
      }

      const w = this.screenToWorld(e.clientX, e.clientY);
      const doc = this.doc;
      const { width: sceneW, height: sceneH } = doc.settings;

      if (this.drag.kind === 'marquee') {
        this.drag.curWorldX = w.x;
        this.drag.curWorldY = w.y;
        const rx = Math.min(this.drag.startWorldX, w.x);
        const ry = Math.min(this.drag.startWorldY, w.y);
        const rw = Math.abs(w.x - this.drag.startWorldX);
        const rh = Math.abs(w.y - this.drag.startWorldY);
        this.marqueeGfx
          .clear()
          .rect(rx, ry, rw, rh)
          .fill({ color: 0x9146ff, alpha: 0.14 })
          .stroke({ color: 0xa855f7, width: 1.2 / Math.max(0.25, this.world.scale.x) });
        return;
      }

      if (this.drag.kind === 'moveAssets') {
        let dx = w.x - this.drag.startWorldX;
        let dy = w.y - this.drag.startWorldY;
        if (Math.hypot(dx, dy) > 0.5) this.drag.moved = true;
        this.guidesGfx.clear();

        // Умные направляющие по первому перетаскиваемому объекту
        const firstEntry = this.drag.initial.entries().next().value as [string, { x: number; y: number; unit: 'px' | '%'; left: number; top: number; w: number; h: number }] | undefined;
        if (firstEntry) {
          const [firstId, orig] = firstEntry;
          let targetLeft = orig.left + dx;
          let targetTop = orig.top + dy;
          if (this.snapEnabled && this.gridEnabled) {
            targetLeft = Math.round(targetLeft / this.gridSize) * this.gridSize;
            targetTop = Math.round(targetTop / this.gridSize) * this.gridSize;
            dx = targetLeft - orig.left;
            dy = targetTop - orig.top;
          } else if (this.snapEnabled) {
            const snapTargetsX = [0, sceneW / 2, sceneW];
            const snapTargetsY = [0, sceneH / 2, sceneH];
            for (const other of doc.assets) {
              if (other.id === firstId || this.drag.initial.has(other.id) || other.hidden) continue;
              const or = resolveAssetRect(other, sceneW, sceneH);
              snapTargetsX.push(or.left, or.left + or.scaledWidth / 2, or.left + or.scaledWidth);
              snapTargetsY.push(or.top, or.top + or.scaledHeight / 2, or.top + or.scaledHeight);
            }
            const curCx = targetLeft + orig.w / 2;
            const curRight = targetLeft + orig.w;
            const curCy = targetTop + orig.h / 2;
            const curBottom = targetTop + orig.h;
            const thresh = 4;

            for (const tx of snapTargetsX) {
              if (Math.abs(targetLeft - tx) < thresh) { dx += tx - targetLeft; this.drawGuideLine(tx, 0, tx, sceneH); break; }
              if (Math.abs(curCx - tx) < thresh) { dx += tx - curCx; this.drawGuideLine(tx, 0, tx, sceneH); break; }
              if (Math.abs(curRight - tx) < thresh) { dx += tx - curRight; this.drawGuideLine(tx, 0, tx, sceneH); break; }
            }
            for (const ty of snapTargetsY) {
              if (Math.abs(targetTop - ty) < thresh) { dy += ty - targetTop; this.drawGuideLine(0, ty, sceneW, ty); break; }
              if (Math.abs(curCy - ty) < thresh) { dy += ty - curCy; this.drawGuideLine(0, ty, sceneW, ty); break; }
              if (Math.abs(curBottom - ty) < thresh) { dy += ty - curBottom; this.drawGuideLine(0, ty, sceneW, ty); break; }
            }
          }
        }

        for (const [id, orig] of this.drag.initial) {
          const asset = doc.assets.find((a) => a.id === id);
          if (!asset) continue;
          if (orig.unit === '%') {
            asset.x = round2(orig.x + (dx / sceneW) * 100);
            asset.y = round2(orig.y + (dy / sceneH) * 100);
          } else {
            asset.x = round2(orig.x + dx);
            asset.y = round2(orig.y + dy);
          }
          this.syncLiveAssetHandle(asset);
        }
        this.drawSelection();
        this.opt.onLiveDocChange(doc);
        return;
      }

      if (this.drag.kind === 'resizeAsset') {
        const drag = this.drag;
        const asset = doc.assets.find((a) => a.id === drag.assetId);
        if (!asset) return;
        this.drag.changed = true;
        const rad = (-this.drag.rotationDeg * Math.PI) / 180;
        const dx = w.x - this.drag.startCenterX;
        const dy = w.y - this.drag.startCenterY;
        const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
        const ly = dx * Math.sin(rad) + dy * Math.cos(rad);

        let left = -this.drag.startW / 2;
        let right = this.drag.startW / 2;
        let top = -this.drag.startH / 2;
        let bottom = this.drag.startH / 2;
        const minSize = 8;

        if (this.drag.handle.includes('w')) left = Math.min(right - minSize, lx);
        if (this.drag.handle.includes('e')) right = Math.max(left + minSize, lx);
        if (this.drag.handle.includes('n')) top = Math.min(bottom - minSize, ly);
        if (this.drag.handle.includes('s')) bottom = Math.max(top + minSize, ly);

        const newW = right - left;
        const newH = bottom - top;
        const localCenterDeltaX = (left + right) / 2;
        const localCenterDeltaY = (top + bottom) / 2;
        const fwdRad = (this.drag.rotationDeg * Math.PI) / 180;
        const newCenterX = this.drag.startCenterX + localCenterDeltaX * Math.cos(fwdRad) - localCenterDeltaY * Math.sin(fwdRad);
        const newCenterY = this.drag.startCenterY + localCenterDeltaX * Math.sin(fwdRad) + localCenterDeltaY * Math.cos(fwdRad);

        const r0 = resolveAssetRect(asset, sceneW, sceneH);
        const sx = Math.abs(asset.scaleX || 1);
        const sy = Math.abs(asset.scaleY || 1);
        const newLeft = newCenterX - newW / 2;
        const newTop = newCenterY - newH / 2;
        const anchorX = newLeft + r0.ax * newW;
        const anchorY = newTop + r0.ay * newH;

        if (asset.unit === '%') {
          asset.x = round2((anchorX / sceneW) * 100);
          asset.y = round2((anchorY / sceneH) * 100);
          asset.width = round2(((newW / sx) / sceneW) * 100);
          asset.height = round2(((newH / sy) / sceneH) * 100);
        } else {
          asset.x = round2(anchorX);
          asset.y = round2(anchorY);
          asset.width = round2(newW / sx);
          asset.height = round2(newH / sy);
        }
        this.syncLiveAssetHandle(asset);
        this.drawSelection();
        this.opt.onLiveDocChange(doc);
        return;
      }

      if (this.drag.kind === 'rotateAsset') {
        const drag = this.drag;
        const asset = doc.assets.find((a) => a.id === drag.assetId);
        if (!asset) return;
        this.drag.changed = true;
        let deg = (Math.atan2(w.y - this.drag.centerY, w.x - this.drag.centerX) * 180) / Math.PI + 90;
        if (e.shiftKey) deg = Math.round(deg / 15) * 15;
        asset.rotation = Math.round(deg);
        this.syncLiveAssetHandle(asset);
        this.drawSelection();
        this.opt.onLiveDocChange(doc);
        return;
      }

      if (this.drag.kind === 'moveZone') {
        const dx = Math.round(w.x - this.drag.startWorldX);
        const dy = Math.round(w.y - this.drag.startWorldY);
        if (dx !== 0 || dy !== 0) this.drag.changed = true;
        const snap = (v: number): number => (this.snapEnabled && this.gridEnabled ? Math.round(v / 8) * 8 : Math.round(v));
        const nav = doc.navigation;
        const t = this.drag.target;

        const applyRect = (r: Rect): void => {
          if (this.drag?.kind !== 'moveZone') return;
          if (this.drag.resizeCorner && this.drag.origW !== undefined && this.drag.origH !== undefined) {
            r.w = Math.max(10, snap(this.drag.origW + dx));
            r.h = Math.max(10, snap(this.drag.origH + dy));
          } else {
            r.x = Math.max(0, Math.min(sceneW - r.w, snap(this.drag.origX + dx)));
            r.y = Math.max(0, Math.min(sceneH - r.h, snap(this.drag.origY + dy)));
          }
        };
        const applyPt = (p: Vec2): void => {
          if (this.drag?.kind !== 'moveZone') return;
          p.x = Math.max(2, Math.min(sceneW - 2, snap(this.drag.origX + dx)));
          p.y = Math.max(2, Math.min(sceneH - 2, snap(this.drag.origY + dy)));
        };

        if (t.kind === 'walkable') applyRect(nav.walkable[t.index]!);
        else if (t.kind === 'obstacle') applyRect(nav.obstacles[t.index]!);
        else if (t.kind === 'benchHit' && nav.bench) applyRect(nav.bench.hitArea);
        else if (t.kind === 'benchSeat' && nav.bench) applyPt(nav.bench.seats[t.index]!);
        else if (t.kind === 'snowman' && nav.snowman) applyPt(nav.snowman);
        else if (t.kind === 'christmasTree' && nav.christmasTree) applyPt(nav.christmasTree);
        else if (t.kind === 'entrance') applyPt(nav.entrance);
        else if (t.kind === 'exit') applyPt(nav.exit);
        else if (t.kind === 'idleSpot') applyPt(nav.idleSpots[t.index]!);
        else if (t.kind === 'gatherSpot') applyPt(nav.gatherSpots[t.index]!);

        this.drawZones();
        this.opt.onLiveDocChange(doc);
      }
    });

    const endDrag = (): void => {
      if (!this.drag || !this.doc) return;
      const cur = this.drag;
      this.drag = null;
      canvas.style.cursor = this.spaceDown ? 'grab' : '';
      this.guidesGfx.clear();
      this.marqueeGfx.clear();

      if (cur.kind === 'marquee') {
        const minX = Math.min(cur.startWorldX, cur.curWorldX);
        const maxX = Math.max(cur.startWorldX, cur.curWorldX);
        const minY = Math.min(cur.startWorldY, cur.curWorldY);
        const maxY = Math.max(cur.startWorldY, cur.curWorldY);
        if (maxX - minX > 4 && maxY - minY > 4) {
          const hits: string[] = [];
          const hiddenGroups = new Set(this.doc.groups.filter((g) => g.hidden).map((g) => g.id));
          const lockedGroups = new Set(this.doc.groups.filter((g) => g.locked).map((g) => g.id));
          for (const a of this.doc.assets) {
            if (a.hidden || a.locked || (a.groupId && (hiddenGroups.has(a.groupId) || lockedGroups.has(a.groupId)))) continue;
            const r = resolveAssetRect(a, this.doc.settings.width, this.doc.settings.height);
            const overlap = r.left <= maxX && r.left + r.scaledWidth >= minX && r.top <= maxY && r.top + r.scaledHeight >= minY;
            if (overlap) hits.push(a.id);
          }
          this.selectedAssetIds = cur.additive
            ? [...new Set([...this.selectedAssetIds, ...hits])]
            : hits;
          this.drawSelection();
          this.opt.onSelectAssets([...this.selectedAssetIds]);
        }
        return;
      }

      if (
        (cur.kind === 'moveAssets' && cur.moved) ||
        (cur.kind === 'resizeAsset' && cur.changed) ||
        (cur.kind === 'rotateAsset' && cur.changed) ||
        (cur.kind === 'moveZone' && cur.changed)
      ) {
        this.opt.onCommitDoc(cloneDoc(this.doc));
      }
    };

    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
  }

  private drawGuideLine(x1: number, y1: number, x2: number, y2: number): void {
    const inv = 1 / Math.max(0.25, this.world.scale.x);
    this.guidesGfx.moveTo(x1, y1).lineTo(x2, y2).stroke({ color: 0xf43f5e, width: 1.1 * inv, alpha: 0.9 });
  }
}
