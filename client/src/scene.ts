import { Application, Assets, Container, Graphics, Rectangle, RenderLayer, Sprite, Text, Texture, type TextStyleOptions } from 'pixi.js';
import {
  BUILTIN_SCENES,
  CHARACTER_MAX_HP,
  SLED_RIDE_RANGE,
  SNOWBALL_COOLDOWN_MS,
  deriveAssetInteraction,
  ensureReadableColor,
  migrateSceneDocument,
  resolveAssetRect,
  sceneToLocation,
  type AnimName,
  type CharacterView,
  type ChatRole,
  type Location,
  type SceneAssetInstance,
  type SceneDocument,
  type SkeletonData,
  type SnowSplashView,
  type SnowmanSpec,
  type SnowmanView,
  type SnowballView,
  type SwordSlashView,
  SWORD_COOLDOWN_MS,
} from '@chatscene/shared';
import { SkeletalActor } from './rig.js';
import { getRoleTextures } from './roleBadges.js';
import { preloadBuiltinAssetArt } from './scene/assetTextures.js';
import { BubbleView } from './scene/bubble.js';
import { setEmoteProxyBase } from './scene/emotes.js';
import { SceneRenderer } from './scene/renderer.js';
import { SnowballController } from './scene/snowballs.js';
import { SnowmanActor } from './scene/snowman.js';
import { SwordController } from './scene/sword.js';
import { getSkinVersion, loadSkeleton, loadSkin, setSkinApiBase, type LoadedSkin } from './skins.js';

const SMOOTHING = 8; // скорость догоняния серверной позиции, 1/с
const SNAP_DISTANCE = 200;
const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD']);
const DIRECTION_REFRESH_MS = 1000;

function isEditingText(target: EventTarget | null): boolean {
  return target instanceof HTMLElement &&
    (target.isContentEditable || target.closest('input, textarea, select') !== null);
}

const NAME_STYLE: TextStyleOptions = {
  fontFamily: 'system-ui, "Segoe UI", sans-serif',
  fontSize: 11,
  fontWeight: '600',
  fill: 0xffffff,
};

function drawSled(): Graphics {
  const sled = new Graphics();
  sled.moveTo(-17, 1).lineTo(14, 1).quadraticCurveTo(20, 1, 20, -6)
    .stroke({ color: 0x513143, width: 3 });
  sled.moveTo(-12, -6).lineTo(-12, 0).moveTo(11, -6).lineTo(11, 0)
    .stroke({ color: 0x513143, width: 3 });
  sled.roundRect(-17, -10, 34, 6, 2).fill(0xb72c36);
  sled.roundRect(-16, -10, 32, 2, 1).fill(0xffbf69);
  sled.hitArea = new Rectangle(-20, -16, 42, 22);
  return sled;
}

class CharacterNode {
  sled: Graphics | null = null;
  sledX = 0;
  sledY = 0;
  towline: Graphics | null = null;
  riding = false;
  sledView: CharacterView['sled'];
  readonly body = new Container();
  readonly actor = new SkeletalActor();
  readonly hitBox = new Container();
  readonly badge = new Sprite(Texture.EMPTY);
  readonly nameBox = new Container();
  private readonly nameBg = new Graphics();
  readonly hpBar = new Graphics();
  readonly name: Text;
  readonly bubble = new BubbleView();
  skin: LoadedSkin | null = null;
  skinId = '';
  skinVersion = -1;
  skinLoadSeq = 0;
  role: ChatRole | null = null;
  nameColor = '#ffffff';
  x = 0;
  y = 0;
  tx = 0;
  ty = 0;
  facing: 'l' | 'r' = 'r';
  anim: AnimName = 'idle';
  emoteAnim: AnimName | null = null;
  hp = CHARACTER_MAX_HP;
  displayHp = CHARACTER_MAX_HP;
  ko = false;
  clock = Math.random() * 10;
  hitFlash = 0;
  initialized = false;
  private drawnHpTen = -1;
  private drawnKo = false;
  private drawnVisible = false;
  private hitBoxKo = false;

  constructor(readonly id: string, displayName: string) {
    this.name = new Text({ text: displayName, style: { ...NAME_STYLE } });
    this.name.anchor.set(0.5, 0);
    this.nameBox.addChild(this.nameBg, this.name);
    this.hpBar.visible = false;
    this.hpBar.eventMode = 'none';
    this.redrawNameBg();
    this.hitBox.hitArea = new Rectangle(-15, -34, 30, 38);
    this.badge.visible = false;
    this.badge.eventMode = 'none';
    this.body.addChild(this.actor.root, this.badge, this.hitBox);
  }

  setName(text: string, color: string): void {
    let resized = false;
    if (this.name.text !== text) {
      this.name.text = text;
      resized = true;
    }
    if (this.nameColor !== color) {
      this.nameColor = color;
      this.name.style.fill = color;
    }
    if (resized) this.redrawNameBg();
  }

  setRole(role: ChatRole | null): void {
    if (this.role === role) return;
    this.role = role;
    if (!role) {
      this.badge.visible = false;
      this.badge.texture = Texture.EMPTY;
      return;
    }
    const tex = getRoleTextures()[role];
    this.badge.texture = tex;
    this.badge.visible = true;
    if (role === 'mod') {
      this.badge.anchor.set(2 / 12, 9 / 12);
    } else if (role === 'broadcaster') {
      this.badge.anchor.set(4 / 13, 6 / 9);
    } else {
      this.badge.anchor.set(0.5, 1);
    }
  }

  syncHealthBar(dt: number): void {
    const target = this.ko ? 0 : Math.max(0, Math.min(CHARACTER_MAX_HP, this.hp));
    const diff = target - this.displayHp;
    if (Math.abs(diff) < 0.05) {
      this.displayHp = target;
    } else {
      this.displayHp += diff * Math.min(1, dt * 14);
    }
    this.redrawHpBar();
  }

  syncHitArea(lying = this.ko): void {
    if (this.hitBoxKo === lying) return;
    this.hitBoxKo = lying;
    this.hitBox.hitArea = lying ? new Rectangle(-24, -20, 44, 24) : new Rectangle(-15, -34, 30, 38);
  }

  private shouldShowHp(): boolean {
    return this.ko || this.hp < CHARACTER_MAX_HP || this.displayHp < CHARACTER_MAX_HP - 0.05;
  }

  redrawHpBar(force = false): void {
    const visible = this.shouldShowHp();
    if (!visible) {
      if (this.hpBar.visible || force) {
        this.hpBar.visible = false;
        this.hpBar.clear();
      }
      this.drawnVisible = false;
      this.drawnHpTen = -1;
      this.drawnKo = this.ko;
      return;
    }

    const hpTen = Math.round(this.displayHp * 10);
    if (!force && this.drawnVisible && hpTen === this.drawnHpTen && this.ko === this.drawnKo) return;
    this.drawnVisible = true;
    this.drawnHpTen = hpTen;
    this.drawnKo = this.ko;
    this.hpBar.visible = true;

    const barW = 32;
    const barH = 4;
    const barY = -barH - 2;
    const ratio = Math.max(0, Math.min(1, this.displayHp / CHARACTER_MAX_HP));
    const fillW = Math.round((barW - 2) * ratio * 10) / 10;
    const fillColor = ratio > 0.5 ? 0x22c55e : ratio > 0.25 ? 0xf59e0b : 0xef4444;

    this.hpBar
      .clear()
      .roundRect(-barW / 2, barY, barW, barH, 2)
      .fill({ color: 0x0b0e14, alpha: 0.78 })
      .roundRect(-barW / 2 + 1, barY + 1, barW - 2, barH - 2, 1)
      .fill({ color: 0x1e293b, alpha: 0.85 });
    if (fillW > 0) {
      this.hpBar
        .roundRect(-barW / 2 + 1, barY + 1, fillW, barH - 2, 1)
        .fill({ color: fillColor, alpha: 0.96 });
    }
  }

  private redrawNameBg(): void {
    const padX = 5;
    const padY = 1.5;
    const w = Math.ceil(this.name.width + padX * 2);
    const h = Math.ceil(this.name.height + padY * 2);
    this.name.position.set(0, padY);
    this.nameBg.clear().roundRect(-w / 2, 0, w, h, 4).fill({ color: 0x0b0e14, alpha: 0.66 });
  }

  destroy(): void {
    this.body.destroy({ children: true });
    this.nameBox.destroy({ children: true });
    this.hpBar.destroy();
    this.bubble.container.destroy({ children: true });
  }
}

export class Scene {
  private readonly world = new Container();
  private readonly nameLayer = new RenderLayer({ sortableChildren: true });
  private readonly overlay = new Container();
  private readonly nodes = new Map<string, CharacterNode>();
  private readonly snowballs: SnowballController;
  private readonly swordFx: SwordController;
  private snowmen: Array<{ id: string; x: number; y: number; actor: SnowmanActor }> = [];
  private snowmanView: SnowmanView | undefined;
  private snowmenViews: SnowmanView[] | undefined;
  private readonly sceneRenderer: SceneRenderer;

  private location: Location | null = null;
  private sceneDoc: SceneDocument | null = null;
  private bgHit: Graphics | null = null;
  private loadSeq = 0;
  private pointerNorm: { x: number; y: number } | null = null;
  private emoteClockMs = 0;

  private fitScale = 1;
  private camZoom = 1;
  private camPanX = 0;
  private camPanY = 0;
  private scale = 1;
  private offX = 0;
  private offY = 0;

  private pick: ((id: string, name: string) => void) | null = null;
  private sledPick: ((id: string) => void) | null = null;
  private beerPick: ((id: string) => boolean) | null = null;
  private move: ((x: number, y: number) => void) | null = null;
  private moveDirection: ((x: number, y: number) => void) | null = null;
  private readonly moveKeys = new Set<string>();
  private sentDirection = { x: 0, y: 0 };
  private refreshDirectionAt = 0;
  private throwSnowball: ((x: number, y: number) => void) | null = null;
  private onSnowballCooldown: ((durationMs: number) => void) | null = null;
  private snowballMode = false;
  private swingSword: ((x: number, y: number) => void) | null = null;
  private onSwordCooldown: ((durationMs: number) => void) | null = null;
  private swordMode = false;
  private moveCooldownUntil = 0;
  private selfId: string | null = null;
  private selfKo = false;
  private filter: ((c: CharacterView) => boolean) | null = null;
  private lastSnapshot: CharacterView[] = [];
  private suppressTapUntil = 0;
  private suppressContextMenuUntil = 0;
  private skeleton: SkeletonData | null = null;

  private constructor(private readonly app: Application, private readonly host: HTMLElement, proxyBase: string) {
    this.world.sortableChildren = true;
    this.overlay.sortableChildren = true;
    this.overlay.eventMode = 'none';
    this.sceneRenderer = new SceneRenderer(this.world, proxyBase, { ySortAssets: true });
    // Подписи остаются в экранных координатах, но рисуются сразу после фона.
    this.nameLayer.zIndex = this.sceneRenderer.getBackgroundContainer().zIndex + 1;
    this.world.addChild(this.nameLayer);
    this.snowballs = new SnowballController(this.world);
    this.swordFx = new SwordController(this.world);

    app.stage.addChild(this.world, this.overlay);
    app.ticker.add((t) => this.update(t.deltaMS / 1000));
    app.renderer.on('resize', () => this.layout());
    const syncSize = (): void => {
      app.resize();
      this.layout();
    };
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(syncSize).observe(host);
    }
    window.addEventListener('resize', syncSize);
    this.installGestures();
    this.installKeyboardMovement();

    void loadSkeleton().then((sk) => {
      if (!sk) return;
      this.skeleton = sk;
      for (const n of this.nodes.values()) {
        n.actor.setSkeleton(sk);
      }
    });
  }

  static async create(host: HTMLElement, proxyBase = ''): Promise<Scene> {
    setEmoteProxyBase(proxyBase);
    setSkinApiBase(proxyBase);
    const app = new Application();
    await Promise.all([
      app.init({ resizeTo: host, background: 0x14161a, antialias: false, autoDensity: true, resolution: window.devicePixelRatio || 1 }),
      preloadBuiltinAssetArt(),
    ]);
    app.canvas.style.display = 'block';
    app.canvas.style.width = '100%';
    app.canvas.style.height = '100%';
    app.canvas.style.touchAction = 'none';
    host.appendChild(app.canvas);
    return new Scene(app, host, proxyBase);
  }

  private isSnowballLocation(): boolean {
    return Boolean(this.location && (this.location.enableSnowballs ?? this.location.id === 'winter'));
  }

  private installKeyboardMovement(): void {
    window.addEventListener('keydown', (event) => {
      if (!this.moveDirection || !this.location || !MOVE_KEYS.has(event.code) ||
        event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || isEditingText(event.target)) return;
      event.preventDefault();
      if (event.repeat) return;
      this.moveKeys.add(event.code);
      this.sendKeyboardDirection();
    });
    window.addEventListener('keyup', (event) => {
      if (this.moveKeys.delete(event.code)) this.sendKeyboardDirection();
    });
    window.addEventListener('blur', () => this.resetKeyboardMovement());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.resetKeyboardMovement();
    });
    document.addEventListener('focusin', (event) => {
      if (isEditingText(event.target)) this.resetKeyboardMovement();
    });
  }

  private resetKeyboardMovement(): void {
    this.moveKeys.clear();
    this.sendKeyboardDirection();
  }

  private sendKeyboardDirection(): void {
    if (this.selfKo) return;
    const x = Number(this.moveKeys.has('KeyD')) - Number(this.moveKeys.has('KeyA'));
    const y = Number(this.moveKeys.has('KeyS')) - Number(this.moveKeys.has('KeyW'));
    const now = performance.now();
    const moving = x !== 0 || y !== 0;
    if (x === this.sentDirection.x && y === this.sentDirection.y &&
      (!moving || now < this.refreshDirectionAt)) return;
    this.sentDirection = { x, y };
    this.refreshDirectionAt = now + DIRECTION_REFRESH_MS;
    this.moveDirection?.(x, y);
  }

  /** Жесты для телефонов и ПК: пинч-зум, колесо мыши, перетаскивание камеры, долгий тап в режиме снежков. */
  private installGestures(): void {
    const canvas = this.app.canvas;
    const active = new Map<number, { x: number; y: number }>();
    let panMoved = false;
    let lastSingle: { x: number; y: number } | null = null;
    let lastPinchDist = 0;
    let lastPinchMid: { x: number; y: number } | null = null;
    let longPressTimer: number | null = null;

    const clearLongPress = (): void => {
      if (longPressTimer !== null) {
        window.clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    };

    const clientToWorld = (cx: number, cy: number): { x: number; y: number } => {
      const rect = canvas.getBoundingClientRect();
      return {
        x: (cx - rect.left - this.offX) / this.scale,
        y: (cy - rect.top - this.offY) / this.scale,
      };
    };

    const preventSceneMenu = (e: Event): void => e.preventDefault();
    this.host.addEventListener('contextmenu', preventSceneMenu);
    canvas.addEventListener('contextmenu', preventSceneMenu);
    window.addEventListener(
      'contextmenu',
      (e) => {
        const onScene = e.target instanceof Node && this.host.contains(e.target);
        if (onScene || performance.now() < this.suppressContextMenuUntil) {
          this.suppressContextMenuUntil = 0;
          e.preventDefault();
        }
      },
      { capture: true },
    );

    canvas.addEventListener('pointermove', (e) => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        this.pointerNorm = {
          x: Math.max(-1, Math.min(1, ((e.clientX - rect.left) / rect.width) * 2 - 1)),
          y: Math.max(-1, Math.min(1, ((e.clientY - rect.top) / rect.height) * 2 - 1)),
        };
      }
      if (e.pointerType === 'mouse' && this.snowballMode && this.isSnowballLocation()) {
        this.snowballs.aimWorld = clientToWorld(e.clientX, e.clientY);
      }
      if (e.pointerType === 'mouse' && this.swordMode) {
        this.swordFx.aimWorld = clientToWorld(e.clientX, e.clientY);
      }
      if (!active.has(e.pointerId)) return;
      const prev = active.get(e.pointerId)!;
      active.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (active.size === 2) {
        clearLongPress();
        panMoved = true;
        this.suppressTapUntil = performance.now() + 260;
        const pts = [...active.values()];
        const a = pts[0]!;
        const b = pts[1]!;
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        if (lastPinchDist > 0 && lastPinchMid) {
          const factor = dist / lastPinchDist;
          const rect = canvas.getBoundingClientRect();
          this.zoomAt(this.camZoom * factor, mid.x - rect.left, mid.y - rect.top);
          this.camPanX += mid.x - lastPinchMid.x;
          this.camPanY += mid.y - lastPinchMid.y;
          this.layout();
        }
        lastPinchDist = dist;
        lastPinchMid = mid;
        return;
      }

      if (active.size === 1 && lastSingle) {
        const dx = e.clientX - prev.x;
        const dy = e.clientY - prev.y;
        const total = Math.hypot(e.clientX - lastSingle.x, e.clientY - lastSingle.y);
        if (total > 10) {
          clearLongPress();
          if (this.camZoom > 1.01) {
            panMoved = true;
            this.camPanX += dx;
            this.camPanY += dy;
            this.layout();
          }
        }
      }
    });

    canvas.addEventListener('pointerdown', (e) => {
      if (e.button === 2 || (e.button === 0 && e.ctrlKey)) {
        this.suppressContextMenuUntil = performance.now() + 800;
      }
      active.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (active.size === 1) {
        panMoved = false;
        lastSingle = { x: e.clientX, y: e.clientY };
        lastPinchDist = 0;
        lastPinchMid = null;
        if (e.pointerType !== 'mouse' && ((this.snowballMode && this.isSnowballLocation()) || this.swordMode) && this.move) {
          clearLongPress();
          const startX = e.clientX;
          const startY = e.clientY;
          longPressTimer = window.setTimeout(() => {
            longPressTimer = null;
            if (panMoved || active.size !== 1) return;
            const w = clientToWorld(startX, startY);
            this.suppressTapUntil = performance.now() + 350;
            this.sendMoveThrottled(w.x, w.y);
          }, 420);
        }
      } else {
        clearLongPress();
        const pts = [...active.values()];
        lastPinchDist = Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
        lastPinchMid = { x: (pts[0]!.x + pts[1]!.x) / 2, y: (pts[0]!.y + pts[1]!.y) / 2 };
      }
    });

    const endPtr = (e: PointerEvent): void => {
      const hadPointer = active.delete(e.pointerId);
      if (hadPointer && (e.button === 2 || (e.button === 0 && e.ctrlKey))) {
        this.suppressContextMenuUntil = performance.now() + 800;
      }
      clearLongPress();
      if (panMoved) this.suppressTapUntil = performance.now() + 180;
      if (active.size < 2) {
        lastPinchDist = 0;
        lastPinchMid = null;
      }
      if (active.size === 0) {
        lastSingle = null;
        panMoved = false;
      }
    };
    canvas.addEventListener('pointerup', endPtr);
    canvas.addEventListener('pointercancel', endPtr);
    canvas.addEventListener('pointerleave', () => {
      this.snowballs.aimWorld = null;
      this.swordFx.aimWorld = null;
      this.pointerNorm = null;
    });

    canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.location) return;
        e.preventDefault();
        const rect = canvas.getBoundingClientRect();
        const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
        this.zoomAt(this.camZoom * factor, e.clientX - rect.left, e.clientY - rect.top);
      },
      { passive: false },
    );
  }

  private zoomAt(nextZoom: number, pivotX: number, pivotY: number): void {
    if (!this.location) return;
    const clamped = Math.max(1, Math.min(3.2, nextZoom));
    const oldScale = this.scale;
    const worldX = (pivotX - this.offX) / oldScale;
    const worldY = (pivotY - this.offY) / oldScale;
    this.camZoom = clamped;
    const newScale = this.fitScale * this.camZoom;
    const sw = this.app.screen.width;
    const sh = this.app.screen.height;
    const baseOffX = (sw - this.location.width * newScale) / 2;
    const baseOffY = (sh - this.location.height * newScale) / 2;
    this.camPanX = pivotX - worldX * newScale - baseOffX;
    this.camPanY = pivotY - worldY * newScale - baseOffY;
    this.layout();
  }

  /** Включает выбор персонажа правым кликом; null — выключает. */
  setPickHandler(cb: ((id: string, name: string) => void) | null): void {
    this.pick = cb;
    this.syncNodeInteraction();
  }

  /** Включает взаимодействие ЛКМ по персонажу с кружкой (чокнуться). */
  setSledPickHandler(cb: (id: string) => void): void {
    this.sledPick = cb;
  }

  setBeerPickHandler(cb: ((id: string) => boolean) | null): void {
    this.beerPick = cb;
    this.syncNodeInteraction();
  }

  /** Запоминает id текущего пользователя, чтобы клик по своему спрайту не мешал ходьбе. */
  setSelfId(id: string | null): void {
    this.selfId = id;
    if (!id) this.selfKo = false;
    this.syncNodeInteraction();
  }

  /** Фильтр видимых персонажей (используется для ЧС). Сразу перерисовывает последний снимок. */
  setFilter(fn: ((c: CharacterView) => boolean) | null): void {
    this.filter = fn;
    if (this.lastSnapshot.length > 0) this.applySnapshot(this.lastSnapshot);
  }

  private syncNodeInteraction(): void {
    const canInteract =
      Boolean(this.pick || this.beerPick) && !(this.snowballMode && this.isSnowballLocation()) && !this.swordMode;
    for (const n of this.nodes.values()) {
      n.hitBox.eventMode = canInteract && n.id !== this.selfId ? 'static' : 'none';
    }
  }

  /** Включает управление своим персонажем. */
  setMoveHandler(
    move: ((x: number, y: number) => void) | null,
    moveDirection: ((x: number, y: number) => void) | null = null,
  ): void {
    if (!moveDirection) this.resetKeyboardMovement();
    this.move = move;
    this.moveDirection = moveDirection;
    this.syncBgInteraction();
  }

  /** Обработчик броска снежка на зимней локации. */
  setSnowballHandler(cb: ((x: number, y: number) => void) | null): void {
    this.throwSnowball = cb;
    this.syncBgInteraction();
  }

  /** Вызывается при начале перезарядки броска снежка (для индикатора в HUD). */
  setSnowballCooldownHandler(cb: ((durationMs: number) => void) | null): void {
    this.onSnowballCooldown = cb;
  }

  /** Включает или выключает режим бросания снежков (ЛКМ — бросок, ПКМ — движение). */
  setSnowballMode(enabled: boolean): void {
    this.snowballMode = enabled;
    if (!enabled) this.snowballs.aimWorld = null;
    this.syncNodeInteraction();
    this.syncBgInteraction();
  }

  /** Обработчик удара мечом модератора. */
  setSwordHandler(cb: ((x: number, y: number) => void) | null): void {
    this.swingSword = cb;
    this.syncBgInteraction();
  }

  /** Вызывается при начале перезарядки меча (для индикатора в HUD). */
  setSwordCooldownHandler(cb: ((durationMs: number) => void) | null): void {
    this.onSwordCooldown = cb;
  }

  /** Включает или выключает режим удара мечом модератора (ЛКМ — удар, ПКМ — движение). */
  setSwordMode(enabled: boolean): void {
    this.swordMode = enabled;
    if (!enabled) this.swordFx.aimWorld = null;
    this.syncNodeInteraction();
    this.syncBgInteraction();
  }

  setEffectsPaused(paused: boolean): void {
    this.sceneRenderer.setPaused(paused);
  }

  getSceneDocument(): SceneDocument | null {
    return this.sceneDoc;
  }

  private syncBgInteraction(): void {
    if (!this.bgHit) return;
    const snowActive = this.snowballMode && this.isSnowballLocation() && Boolean(this.throwSnowball);
    const swordActive = this.swordMode && Boolean(this.swingSword);
    this.bgHit.eventMode = this.move || snowActive || swordActive ? 'static' : 'none';
    this.bgHit.cursor = snowActive || swordActive ? 'crosshair' : this.move ? 'pointer' : 'default';
  }

  async setLocation(loc: Location): Promise<void> {
    const builtin = BUILTIN_SCENES[loc.id];
    if (builtin) {
      await this.setSceneDocument(builtin);
      return;
    }
    const migrated = migrateSceneDocument(loc);
    if (migrated.ok) {
      await this.setSceneDocument(migrated.doc);
    }
  }

  async setSceneDocument(doc: SceneDocument): Promise<void> {
    const seq = ++this.loadSeq;
    const loc = sceneToLocation(doc);
    this.resetKeyboardMovement();
    this.location = loc;
    this.sceneDoc = doc;
    this.camZoom = 1;
    this.camPanX = 0;
    this.camPanY = 0;
    for (const n of this.nodes.values()) n.destroy();
    this.nodes.clear();
    this.snowballs.clear();
    this.swordFx.clear();
    for (const sm of this.snowmen) sm.actor.destroy();
    this.snowmen = [];
    this.snowmanView = undefined;
    this.snowmenViews = undefined;
    this.sceneRenderer.clear();
    this.bgHit?.destroy();
    this.bgHit = null;

    const groupHidden = new Set(doc.groups.filter((g) => g.hidden).map((g) => g.id));
    const derivedSnowmen: Array<{ asset: SceneAssetInstance; spec: SnowmanSpec }> = [];
    for (const a of doc.assets) {
      if (a.hidden || (a.groupId && groupHidden.has(a.groupId))) continue;
      const d = deriveAssetInteraction(a, doc.settings.width, doc.settings.height);
      if (d?.kind === 'snowman') {
        derivedSnowmen.push({ asset: a, spec: d.snowman });
      }
    }

    const legacySnowmen = derivedSnowmen.length === 0
      ? (loc.snowmen ?? (loc.snowman ? [{ id: 'legacy-snowman', x: loc.snowman.x, y: loc.snowman.y, scale: 1 }] : []))
      : [];

    const snowmanPromise =
      legacySnowmen.length > 0
        ? Assets.load<Texture>({ src: `${import.meta.env.BASE_URL}locations/winter/snowman.png`, data: { scaleMode: 'nearest' } }).catch(() => null)
        : Promise.resolve(null);

    const [, fallbackSnowmanTexture] = await Promise.all([this.sceneRenderer.applyScene(doc), snowmanPromise]);
    if (this.loadSeq !== seq) return;

    this.bgHit = new Graphics()
      .rect(0, 0, loc.width, loc.height)
      .fill({ color: 0x000000, alpha: 0.001 });
    this.bgHit.zIndex = -900_000;
    this.bgHit.on('pointertap', (e) => {
      if (performance.now() < this.suppressTapUntil || !this.location || this.selfKo) return;
      const p = this.world.toLocal(e.global);
      const swordActive = this.swordMode && Boolean(this.swingSword);
      if (swordActive) {
        if (e.button === 2) {
          this.sendMoveThrottled(p.x, p.y);
        } else {
          const now = performance.now();
          if (this.swordFx.isCoolingDown(now)) return;
          this.swordFx.triggerCooldown(now);
          this.swordFx.markLocalSwing(now);
          this.onSwordCooldown?.(SWORD_COOLDOWN_MS);
          if (this.selfId) this.nodes.get(this.selfId)?.actor.playSwordSlash();
          this.swingSword?.(p.x, p.y);
        }
        return;
      }
      const snowActive = this.snowballMode && this.isSnowballLocation() && Boolean(this.throwSnowball);
      if (snowActive) {
        if (e.button === 2) {
          this.sendMoveThrottled(p.x, p.y);
        } else {
          const now = performance.now();
          if (this.snowballs.isCoolingDown(now)) return;
          this.snowballs.triggerCooldown(now);
          this.onSnowballCooldown?.(SNOWBALL_COOLDOWN_MS);
          if (this.selfId) this.nodes.get(this.selfId)?.actor.playOneShot('throw');
          this.throwSnowball?.(p.x, p.y);
        }
        return;
      }
      if (e.button !== 2) this.sendMoveThrottled(p.x, p.y);
    });
    this.syncBgInteraction();
    this.syncNodeInteraction();
    this.world.addChild(this.bgHit);

    if (derivedSnowmen.length > 0) {
      for (const { asset, spec } of derivedSnowmen) {
        const handle = this.sceneRenderer.getAssetHandle(asset.id);
        const tex = handle?.sprite.texture;
        if (!handle || !tex || tex === Texture.EMPTY) continue;
        const rect = resolveAssetRect(asset, doc.settings.width, doc.settings.height);
        const tintNum = asset.tint && /^#([0-9a-fA-F]{6})$/.test(asset.tint) ? parseInt(asset.tint.slice(1), 16) : 0xffffff;
        const anchorY = Math.max(0.1, Math.min(1, (spec.y - rect.top) / Math.max(1, rect.scaledHeight)));
        const actor = new SnowmanActor(this.world, { x: spec.x, y: spec.y }, tex, {
          anchorX: 0.5,
          anchorY,
          displayWidth: rect.scaledWidth,
          displayHeight: rect.scaledHeight,
          flipX: asset.flipX,
          flipY: asset.flipY,
          rotationDeg: asset.rotation,
          opacity: asset.opacity,
          tint: tintNum,
        });
        handle.container.visible = false;
        this.snowmen.push({ id: spec.id, x: spec.x, y: spec.y, actor });
      }
    } else if (fallbackSnowmanTexture) {
      for (const spec of legacySnowmen) {
        const actor = new SnowmanActor(this.world, { x: spec.x, y: spec.y }, fallbackSnowmanTexture);
        this.snowmen.push({ id: spec.id, x: spec.x, y: spec.y, actor });
      }
    }
    this.syncSnowmenViews();
    this.layout();
  }

  private syncSnowmenViews(): void {
    if (this.snowmen.length === 0) return;
    if (this.snowmenViews && this.snowmenViews.length > 0) {
      for (const entry of this.snowmen) {
        const match =
          this.snowmenViews.find((v) => v.id && v.id === entry.id) ??
          this.snowmenViews.find((v) => v.x !== undefined && v.y !== undefined && Math.hypot(v.x - entry.x, v.y - entry.y) < 3);
        if (match) entry.actor.sync(match);
      }
      return;
    }
    if (this.snowmanView) {
      this.snowmen[0]?.actor.sync(this.snowmanView);
    }
  }

  private sendMoveThrottled(x: number, y: number): void {
    if (this.selfKo) return;
    const now = performance.now();
    if (now < this.moveCooldownUntil) return;
    this.moveCooldownUntil = now + 250;
    this.resetKeyboardMovement();
    this.move?.(x, y);
  }

  private layout(): void {
    if (!this.location) return;
    const { width, height } = this.location;
    const sw = this.app.screen.width;
    const sh = this.app.screen.height;
    this.fitScale = Math.min(sw / width, sh / height);
    this.scale = this.fitScale * this.camZoom;
    const worldW = width * this.scale;
    const worldH = height * this.scale;
    const baseOffX = (sw - worldW) / 2;
    const baseOffY = (sh - worldH) / 2;
    if (this.camZoom <= 1.001) {
      this.camPanX = 0;
      this.camPanY = 0;
    } else {
      const maxPanX = Math.max(0, (worldW - sw) / 2 + 24);
      const maxPanY = Math.max(0, (worldH - sh) / 2 + 24);
      this.camPanX = Math.max(-maxPanX, Math.min(maxPanX, this.camPanX));
      this.camPanY = Math.max(-maxPanY, Math.min(maxPanY, this.camPanY));
    }
    this.offX = baseOffX + this.camPanX;
    this.offY = baseOffY + this.camPanY;
    this.world.scale.set(this.scale);
    this.world.position.set(this.offX, this.offY);
  }

  /** Перезагружает обновлённый или сброшенный скин у всех персонажей, использующих его прямо сейчас. */
  reloadSkin(skinId: string): void {
    const wantVersion = getSkinVersion(skinId);
    for (const n of this.nodes.values()) {
      if (n.skinId !== skinId) continue;
      n.skinVersion = wantVersion;
      const seq = ++n.skinLoadSeq;
      void loadSkin(skinId).then((s) => {
        if (n.skinId === skinId && n.skinLoadSeq === seq) {
          n.skin = s;
          n.actor.setSkin(s);
        }
      });
    }
  }

  /** Применяет снимок сервера: создаёт, обновляет и удаляет узлы персонажей, снежков и всплесков. */
  applySnapshot(
    chars: CharacterView[],
    snowballs: SnowballView[] = [],
    splashes: SnowSplashView[] = [],
    snowman = this.snowmanView,
    snowmen = this.snowmenViews,
    swordSlashes: SwordSlashView[] = [],
  ): void {
    this.snowmanView = snowman;
    this.snowmenViews = snowmen;
    this.syncSnowmenViews();
    this.lastSnapshot = chars;
    const visible = this.filter ? chars.filter(this.filter) : chars;
    const riders = new Set(visible.map((c) => c.sled?.riderId));
    const alive = new Set<string>();
    const canInteract =
      Boolean(this.pick || this.beerPick) && !(this.snowballMode && this.isSnowballLocation()) && !this.swordMode;
    const nextSelfKo = Boolean(this.selfId && chars.find((c) => c.id === this.selfId)?.ko);
    if (nextSelfKo && !this.selfKo) this.resetKeyboardMovement();
    this.selfKo = nextSelfKo;

    for (const c of visible) {
      alive.add(c.id);
      let n = this.nodes.get(c.id);
      if (!n) {
        n = new CharacterNode(c.id, c.name);
        if (this.skeleton) n.actor.setSkeleton(this.skeleton);
        this.nodes.set(c.id, n);
        n.hitBox.eventMode = canInteract && c.id !== this.selfId ? 'static' : 'none';
        const id = c.id;
        n.hitBox.on('pointertap', (e) => {
          if (performance.now() < this.suppressTapUntil) return;
          if ((this.snowballMode && this.isSnowballLocation()) || this.swordMode) return;
          if (e.button === 2) {
            if (!this.pick || id === this.selfId) return;
            this.suppressContextMenuUntil = performance.now() + 600;
            e.stopPropagation();
            this.pick(id, this.nodes.get(id)?.name.text ?? id);
            return;
          }
          if (this.selfKo) return;
          if (id !== this.selfId && this.beerPick?.(id)) {
            e.stopPropagation();
            return;
          }
          if (this.move && this.location) {
            const p = this.world.toLocal(e.global);
            this.sendMoveThrottled(p.x, p.y);
          }
        });
        this.world.addChild(n.body);
        this.overlay.addChild(n.nameBox, n.hpBar, n.bubble.container);
        this.nameLayer.attach(n.nameBox);
      }
      n.setName(c.name, ensureReadableColor(c.c, '#ffffff'));
      n.setRole(c.role ?? null);
      n.tx = c.x;
      n.ty = c.y;
      n.facing = c.f;
      n.anim = c.a;
      n.hp = c.hp ?? CHARACTER_MAX_HP;
      n.ko = Boolean(c.ko);
      n.riding = riders.has(c.id);
      n.sledView = c.sled;
      if (c.sled && !n.sled) {
        const sled = drawSled();
        n.sled = sled;
        n.towline = new Graphics();
        n.body.addChildAt(sled, 0);
        n.body.addChildAt(n.towline, 0);
        n.sledX = c.sled.x;
        n.sledY = c.sled.y;
        sled.on('pointertap', (e) => {
          if (e.button !== 0 || performance.now() < this.suppressTapUntil || this.selfKo ||
            this.swordMode || (this.snowballMode && this.isSnowballLocation())) return;
          e.stopPropagation();
          this.sledPick?.(c.id);
        });
      } else if (!c.sled && n.sled) {
        n.towline?.destroy();
        n.towline = null;
        n.sled.destroy();
        n.sled = null;
      }
      n.actor.setBeer(c.beer);
      n.emoteAnim = c.ea ?? null;
      n.bubble.setContent(c.b, c.be ?? []);
      if (!n.initialized) {
        n.x = c.x;
        n.y = c.y;
        n.displayHp = n.ko ? 0 : n.hp;
        n.redrawHpBar(true);
        n.initialized = true;
      }
      const wantVersion = getSkinVersion(c.skin);
      if (n.skinId !== c.skin || n.skinVersion !== wantVersion) {
        n.skinId = c.skin;
        n.skinVersion = wantVersion;
        const seq = ++n.skinLoadSeq;
        void loadSkin(c.skin).then((s) => {
          if (n.skinId === c.skin && n.skinLoadSeq === seq) {
            n.skin = s;
            n.actor.setSkin(s);
          }
        });
      }
    }
    for (const [id, n] of this.nodes) {
      if (!alive.has(id)) {
        n.destroy();
        this.nodes.delete(id);
      }
    }

    this.snowballs.syncSnapshot(
      snowballs,
      splashes,
      this.selfId,
      (fromId) => this.nodes.get(fromId)?.actor.playOneShot('throw'),
      (hitId) => {
        const hitNode = this.nodes.get(hitId);
        if (!hitNode) return;
        hitNode.hitFlash = 0.28;
        if (!hitNode.ko) hitNode.actor.playOneShot('hit');
      },
    );

    this.swordFx.syncSnapshot(
      swordSlashes,
      this.selfId,
      (fromId) => this.nodes.get(fromId)?.actor.playSwordSlash(),
      (hitId) => {
        const hitNode = this.nodes.get(hitId);
        if (!hitNode) return;
        hitNode.hitFlash = 0.32;
        if (!hitNode.ko) hitNode.actor.playOneShot('hit');
      },
    );
  }

  private update(dt: number): void {
    if ((this.sentDirection.x || this.sentDirection.y) && performance.now() >= this.refreshDirectionAt) {
      this.sendKeyboardDirection();
    }
    this.emoteClockMs += Math.min(dt, 0.1) * 1000;
    const k = 1 - Math.exp(-SMOOTHING * dt);
    const canPick = Boolean(this.pick) && !(this.snowballMode && this.isSnowballLocation()) && !this.swordMode;

    for (const n of this.nodes.values()) {
      if (Math.hypot(n.tx - n.x, n.ty - n.y) > SNAP_DISTANCE) {
        n.x = n.tx;
        n.y = n.ty;
      } else {
        n.x += (n.tx - n.x) * k;
        n.y += (n.ty - n.y) * k;
      }
    }

    for (const n of this.nodes.values()) {
      n.clock += dt;
      if (n.hitFlash > 0) {
        n.hitFlash = Math.max(0, n.hitFlash - dt);
        n.actor.setTint(n.hitFlash > 0.14 ? 0xbbe8ff : 0xffffff);
      } else {
        n.actor.setTint(0xffffff);
      }

      const skin = n.skin;
      n.syncHealthBar(dt);
      n.syncHitArea(n.ko || n.anim === 'sleepLie' || n.emoteAnim === 'sleepLie');
      n.actor.update(n.anim, dt, n.emoteAnim, n.facing === 'l', n.ko);
      n.body.scale.x = n.facing === 'l' ? -1 : 1;
      n.hitBox.cursor = canPick && n.id !== this.selfId ? 'pointer' : (this.move && !this.selfKo ? 'pointer' : 'default');
      n.body.position.set(n.x, n.y);
      n.body.zIndex = n.y;
      if (n.sled && n.sledView) {
        const view = n.sledView;
        const rider = view.riderId ? this.nodes.get(view.riderId) : undefined;
        const sled = n.sled;
        n.sledX = rider ? rider.x : n.sledX + (view.x - n.sledX) * k;
        n.sledY = rider ? rider.y : n.sledY + (view.y - n.sledY) * k;
        sled.x = (n.sledX - n.x) * n.body.scale.x;
        sled.y = n.sledY - n.y;
        const distance = Math.hypot(sled.x, sled.y);
        const endX = sled.x - Math.sign(sled.x) * 16;
        const sag = Math.max(0, 42 - distance) * 0.6;
        n.towline?.clear().moveTo(0, -12).quadraticCurveTo(endX / 2, (sled.y - 19) / 2 + sag, endX, sled.y - 7)
          .stroke({ color: 0x79462d, width: 1.5 });
        const self = this.selfId ? this.nodes.get(this.selfId) : undefined;
        const available = self && self !== n && !self.sled && !self.riding && !view.riderId && !this.selfKo &&
          !this.swordMode && !(this.snowballMode && this.isSnowballLocation()) &&
          Math.hypot(self.tx - view.x, self.ty - view.y) <= SLED_RIDE_RANGE;
        n.sled.eventMode = available ? 'static' : 'none';
        n.sled.cursor = 'pointer';
      }

      const bobY = n.actor.getHeadBobY();
      const koRatio = n.actor.getKoBlend();
      n.badge.visible = Boolean(n.role) && !(n.role === 'mod' && n.actor.isSwingingSword());
      if (n.role === 'mod') {
        n.badge.position.set(5.5 * (1 - koRatio) - 6 * koRatio, -9.5 + bobY);
      } else if (n.role === 'broadcaster') {
        n.badge.position.set(6.5 * (1 - koRatio) - 6 * koRatio, -11.5 + bobY);
      } else if (n.role === 'vip') {
        const hatH = skin?.manifest.height ?? 30;
        n.badge.position.set(-7 * koRatio, -(hatH * (1 - koRatio * 0.55) + 2.5) + bobY + Math.sin(n.clock * 2.8) * 0.8);
      }

      // Надписи рисуются в экранных координатах, чтобы текст оставался чётким при масштабировании.
      const sx = this.offX + n.x * this.scale;
      const sy = this.offY + n.y * this.scale;
      const vipPad = n.role === 'vip' ? 10 : 0;
      const standingH = (skin?.manifest.height ?? 30) + vipPad;
      const koH = 15 + vipPad * 0.45;
      const headH = (standingH + (koH - standingH) * koRatio) * this.scale;
      n.nameBox.position.set(sx, sy + 2);
      n.nameBox.zIndex = n.y;
      const seatedHeadOffset = n.anim === 'sit' && !n.ko ? bobY * this.scale * (1 - koRatio) : 0;
      const headTopY = sy - headH + seatedHeadOffset;
      n.hpBar.position.set(sx, headTopY);
      n.hpBar.zIndex = n.y + 500;
      const hpBarBubbleOffset = n.hpBar.visible ? 7 : 0;
      n.bubble.container.position.set(sx, headTopY - hpBarBubbleOffset);
      n.bubble.container.zIndex = n.y + 1000;
      n.bubble.tick(this.emoteClockMs);
    }

    const selfNode = this.selfId ? this.nodes.get(this.selfId) : null;
    const showSnowAim = this.snowballMode && this.isSnowballLocation() && selfNode !== null && !this.selfKo;
    const showSwordAim = this.swordMode && selfNode !== null && !this.selfKo && Boolean(this.swingSword);
    for (const sm of this.snowmen) sm.actor.update(dt);
    this.snowballs.update(dt, showSnowAim, selfNode ? { x: selfNode.x, y: selfNode.y, facing: selfNode.facing } : null);
    this.swordFx.update(dt, showSwordAim, selfNode ? { x: selfNode.x, y: selfNode.y, facing: selfNode.facing } : null);
    this.sceneRenderer.update(dt, this.pointerNorm);
  }
}
