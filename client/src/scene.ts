import {
  Application,
  Assets,
  CanvasTextMetrics,
  Container,
  Graphics,
  ImageSource,
  Rectangle,
  Sprite,
  Text,
  TextStyle,
  Texture,
  type TextStyleOptions,
} from 'pixi.js';
import {
  SNOWBALL_COOLDOWN_MS,
  SNOWBALL_MAX_RANGE,
  isAllowedEmoteUrl,
  isHexColor,
  type AnimName,
  type BubbleEmote,
  type CharacterView,
  type ChatRole,
  type Location,
  type SkeletonData,
  type SnowSplashView,
  type SnowballView,
} from '@chatscene/shared';
import { SkeletalActor } from './rig.js';
import { getRoleTextures } from './roleBadges.js';
import { loadSkeleton, loadSkin, type LoadedSkin } from './skins.js';

const SMOOTHING = 8; // скорость догоняния серверной позиции, 1/с
const SNAP_DISTANCE = 200;
const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD']);
const DIRECTION_REFRESH_MS = 1000;

function isEditingText(target: EventTarget | null): boolean {
  return target instanceof HTMLElement &&
    (target.isContentEditable || target.closest('input, textarea, select') !== null);
}

const BUBBLE_STYLE: TextStyleOptions = {
  fontFamily: 'system-ui, "Segoe UI", sans-serif',
  fontSize: 13,
  fill: 0x15171c,
  align: 'center',
};

const NAME_STYLE: TextStyleOptions = {
  fontFamily: 'system-ui, "Segoe UI", sans-serif',
  fontSize: 11,
  fontWeight: '600',
  fill: 0xffffff,
};

function relLuminance(r: number, g: number, b: number): number {
  const lin = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number): number => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

function readableNameColor(raw?: string): string {
  if (!isHexColor(raw)) return '#ffffff';
  const r = parseInt(raw.slice(1, 3), 16);
  const g = parseInt(raw.slice(3, 5), 16);
  const b = parseInt(raw.slice(5, 7), 16);
  const targetLum = 0.34;
  if (relLuminance(r, g, b) >= targetLum) return raw;
  const [h, s, l0] = rgbToHsl(r, g, b);
  let lo = l0;
  let hi = 0.96;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    const [mr, mg, mb] = hslToRgb(h, s, mid);
    if (relLuminance(mr, mg, mb) >= targetLum) hi = mid;
    else lo = mid;
  }
  const [fr, fg, fb] = hslToRgb(h, s, hi);
  return `#${[fr, fg, fb].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

const EMOTE_SIZE = 20;
const LINE_H = 22;
const MAX_W = 195;
const MAX_VISIBLE_LINES = 3;

interface LoadedEmote {
  frames: Texture[];
  durationsMs: number[];
  totalMs: number;
  widthPx: number;
}

const emoteTextures = new Map<string, Promise<LoadedEmote | null>>();
const resolvedEmoteWidths = new Map<string, number>();
let emoteProxyBase = '';

function computeEmoteWidth(tex: Texture): number {
  if (tex.height <= 0 || tex.width <= 0) return EMOTE_SIZE;
  const scaled = Math.round((tex.width / tex.height) * EMOTE_SIZE);
  return Math.max(12, Math.min(MAX_W, scaled));
}

function makeEmoteTexture(resource: ImageBitmap | HTMLImageElement): Texture {
  return new Texture({
    source: new ImageSource({ resource, scaleMode: 'linear', alphaMode: 'premultiply-alpha-on-upload' }),
  });
}

async function decodeAnimatedEmote(buf: ArrayBuffer, mime: string): Promise<LoadedEmote | null> {
  if (typeof ImageDecoder !== 'function' || !mime) return null;
  try {
    if (!(await ImageDecoder.isTypeSupported(mime))) return null;
  } catch {
    return null;
  }
  const decoder = new ImageDecoder({ data: buf, type: mime });
  try {
    await decoder.tracks.ready;
    const track = decoder.tracks.selectedTrack;
    const count = track ? Math.min(track.frameCount, 180) : 1;
    if (count <= 1) return null;
    const frames: Texture[] = [];
    const durationsMs: number[] = [];
    for (let i = 0; i < count; i++) {
      const { image } = await decoder.decode({ frameIndex: i });
      try {
        const bmp = await createImageBitmap(image);
        frames.push(makeEmoteTexture(bmp));
        const rawMs = (image.duration ?? 0) / 1000;
        durationsMs.push(rawMs > 0 ? Math.max(rawMs, 16) : 100);
      } finally {
        image.close();
      }
    }
    if (frames.length <= 1) return null;
    return {
      frames,
      durationsMs,
      totalMs: durationsMs.reduce((a, b) => a + b, 0),
      widthPx: computeEmoteWidth(frames[0]!),
    };
  } catch {
    return null;
  } finally {
    decoder.close();
  }
}

async function fetchEmoteTexture(targetUrl: string): Promise<LoadedEmote | null> {
  const res = await fetch(targetUrl, { mode: 'cors' });
  if (!res.ok) return null;
  const blob = await res.blob();
  const mime = (blob.type || res.headers.get('content-type') || '').split(';')[0]!.trim().toLowerCase();
  if (typeof ImageDecoder === 'function' && (mime === 'image/gif' || mime === 'image/webp' || mime === 'image/png' || mime === 'image/avif')) {
    const animated = await decodeAnimatedEmote(await blob.arrayBuffer(), mime);
    if (animated) return animated;
  }
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(blob);
      const tex = makeEmoteTexture(bmp);
      return { frames: [tex], durationsMs: [0], totalMs: 0, widthPx: computeEmoteWidth(tex) };
    } catch {
      /* fallback к HTMLImageElement */
    }
  }
  const objUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = objUrl;
    });
    const tex = makeEmoteTexture(img);
    return { frames: [tex], durationsMs: [0], totalMs: 0, widthPx: computeEmoteWidth(tex) };
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

/**
 * Загрузка картинки (и кадров анимации) эмоута с обходом ограничений Pixi Assets
 * и отсутствия CORS у cdn.betterttv.net через серверный прокси /emote.
 */
function loadEmote(url: string): Promise<LoadedEmote | null> {
  if (!isAllowedEmoteUrl(url)) return Promise.resolve(null);
  let p = emoteTextures.get(url);
  if (!p) {
    p = (async () => {
      const proxyUrl = emoteProxyBase ? `${emoteProxyBase}/emote?u=${encodeURIComponent(url)}` : null;
      const host = new URL(url).hostname;
      if (host === 'cdn.betterttv.net' && proxyUrl) {
        try {
          const tex = await fetchEmoteTexture(proxyUrl);
          if (tex) return tex;
        } catch {
          /* fallback ниже */
        }
      }
      try {
        const tex = await fetchEmoteTexture(url);
        if (tex) return tex;
      } catch {
        /* пробуем через прокси, если прямой запрос не удался */
      }
      if (proxyUrl && host !== 'cdn.betterttv.net') {
        try {
          return await fetchEmoteTexture(proxyUrl);
        } catch {
          return null;
        }
      }
      return null;
    })().then((tex) => {
      if (!tex) {
        emoteTextures.delete(url);
      } else {
        resolvedEmoteWidths.set(url, tex.widthPx);
      }
      return tex;
    });
    emoteTextures.set(url, p);
  }
  return p;
}

type Piece = { kind: 'word'; text: string; w: number } | { kind: 'emote'; url: string; w: number } | { kind: 'space'; w: number };

/** Разбивает текст облачка на слова, пробелы и эмоуты (позиции эмоутов — в кодпоинтах). */
function toPieces(text: string, emotes: readonly BubbleEmote[]): Piece[] {
  const cps = Array.from(text);
  const pieces: Piece[] = [];
  const byStart = new Map(emotes.map((e) => [e.s, e]));
  const spaceW = CanvasTextMetrics.measureText(' ', new TextStyle(BUBBLE_STYLE)).width;
  let i = 0;
  while (i < cps.length) {
    const e = byStart.get(i);
    if (e) {
      pieces.push({ kind: 'emote', url: e.u, w: resolvedEmoteWidths.get(e.u) ?? EMOTE_SIZE });
      i += e.l;
    } else if (cps[i] === ' ') {
      pieces.push({ kind: 'space', w: spaceW });
      i++;
    } else {
      let j = i;
      while (j < cps.length && cps[j] !== ' ' && !byStart.has(j)) j++;
      const word = cps.slice(i, j).join('');
      pieces.push({ kind: 'word', text: word, w: CanvasTextMetrics.measureText(word, new TextStyle(BUBBLE_STYLE)).width });
      i = j;
    }
  }
  return pieces;
}

/**
 * Облачко: весь пользовательский текст рисуется как Text на canvas (никакого HTML), эмоуты — спрайты.
 * Широкие эмоуты сохраняют пропорции по ширине; длинные сообщения компактно прокручиваются внутри облачка.
 */
class BubbleView {
  readonly container = new Container();
  private key = '';
  private currentText: string | null = null;
  private currentEmotes: readonly BubbleEmote[] = [];
  private animatedEmotes: { sprite: Sprite; emote: LoadedEmote }[] = [];
  private scrollContent: Container | null = null;
  private maxScroll = 0;
  private scrollStartMs = 0;
  private lastClockMs = 0;

  setContent(text: string | null, emotes: readonly BubbleEmote[]): void {
    const key = text === null ? '' : `${text}\u0000${emotes.map((e) => `${e.s}:${e.l}:${e.u}`).join('|')}`;
    if (key === this.key) return;
    this.key = key;
    this.currentText = text;
    this.currentEmotes = emotes;
    this.scrollStartMs = this.lastClockMs;
    this.rebuild(key);
  }

  private rebuild(expectedKey: string): void {
    this.animatedEmotes = [];
    this.scrollContent = null;
    this.maxScroll = 0;
    this.container.removeChildren().forEach((c) => {
      if ('mask' in c && c.mask) c.mask = null;
      c.destroy({ children: true });
    });

    const text = this.currentText;
    const emotes = this.currentEmotes;
    if (!text) {
      this.container.visible = false;
      return;
    }

    // Раскладка по строкам.
    const lines: { pieces: Piece[]; w: number }[] = [{ pieces: [], w: 0 }];
    for (const p of toPieces(text, emotes)) {
      let line = lines[lines.length - 1]!;
      if (p.kind === 'space') {
        if (line.pieces.length > 0) {
          line.pieces.push(p);
          line.w += p.w;
        }
        continue;
      }
      if (line.w + p.w > MAX_W && line.pieces.length > 0) {
        while (line.pieces.at(-1)?.kind === 'space') line.w -= line.pieces.pop()!.w;
        line = { pieces: [], w: 0 };
        lines.push(line);
      }
      // Слишком длинное слово режем по символам.
      if (p.kind === 'word' && p.w > MAX_W) {
        let chunk = '';
        for (const ch of Array.from(p.text)) {
          const w = CanvasTextMetrics.measureText(chunk + ch, new TextStyle(BUBBLE_STYLE)).width;
          if (w > MAX_W && chunk) {
            line.pieces.push({ kind: 'word', text: chunk, w: CanvasTextMetrics.measureText(chunk, new TextStyle(BUBBLE_STYLE)).width });
            line.w = MAX_W;
            line = { pieces: [], w: 0 };
            lines.push(line);
            chunk = ch;
          } else chunk += ch;
        }
        const w = CanvasTextMetrics.measureText(chunk, new TextStyle(BUBBLE_STYLE)).width;
        line.pieces.push({ kind: 'word', text: chunk, w });
        line.w += w;
        continue;
      }
      line.pieces.push(p);
      line.w += p.w;
    }
    while (lines.length > 1 && lines[lines.length - 1]!.pieces.length === 0) lines.pop();

    const visibleLines = Math.min(lines.length, MAX_VISIBLE_LINES);
    const padX = 8;
    const padY = 5;
    const innerW = Math.max(...lines.map((l) => l.w), 10);
    const visH = visibleLines * LINE_H;
    const totalH = lines.length * LINE_H;
    const w = innerW + padX * 2;
    const h = visH + padY * 2;
    const bottom = -10;
    const top = bottom - h;
    const bg = new Graphics()
      .roundRect(-w / 2, top, w, h, 8)
      .fill({ color: 0xffffff, alpha: 0.96 })
      .stroke({ color: 0x15171c, width: 1.5 })
      .poly([-5, bottom - 1, 5, bottom - 1, 0, bottom + 6])
      .fill({ color: 0xffffff, alpha: 0.96 });
    this.container.addChild(bg);

    const content = new Container();
    this.container.addChild(content);

    if (lines.length > MAX_VISIBLE_LINES) {
      const mask = new Graphics().rect(-innerW / 2 - 2, top + padY, innerW + 4, visH).fill(0xffffff);
      this.container.addChild(mask);
      content.mask = mask;
      this.scrollContent = content;
      this.maxScroll = totalH - visH;
    }

    lines.forEach((line, row) => {
      let x = -line.w / 2;
      const cy = top + padY + row * LINE_H + LINE_H / 2;
      for (const p of line.pieces) {
        if (p.kind === 'word') {
          const t = new Text({ text: p.text, style: BUBBLE_STYLE });
          t.anchor.set(0, 0.5);
          t.position.set(x, cy);
          content.addChild(t);
        } else if (p.kind === 'emote') {
          const sprite = new Sprite(Texture.EMPTY);
          sprite.anchor.set(0.5, 0.5);
          sprite.position.set(x + p.w / 2, cy);
          content.addChild(sprite);
          void loadEmote(p.url).then((loaded) => {
            if (!loaded || sprite.destroyed || this.key !== expectedKey) return;
            if (loaded.widthPx !== p.w) {
              this.rebuild(expectedKey);
              return;
            }
            const first = loaded.frames[0];
            if (!first) return;
            sprite.texture = first;
            // Сохраняем естественные пропорции широких эмоутов по высоте EMOTE_SIZE.
            const k = Math.min(EMOTE_SIZE / first.height, MAX_W / first.width);
            sprite.scale.set(k);
            if (loaded.frames.length > 1 && loaded.totalMs > 0) {
              this.animatedEmotes.push({ sprite, emote: loaded });
            }
          });
        }
        x += p.w;
      }
    });
    this.container.visible = true;
  }

  tick(nowMs: number): void {
    this.lastClockMs = nowMs;
    for (const item of this.animatedEmotes) {
      if (item.sprite.destroyed) continue;
      const { frames, durationsMs, totalMs } = item.emote;
      let t = nowMs % totalMs;
      let idx = 0;
      while (idx < durationsMs.length - 1 && t >= durationsMs[idx]!) {
        t -= durationsMs[idx]!;
        idx++;
      }
      const next = frames[idx]!;
      if (item.sprite.texture !== next) item.sprite.texture = next;
    }
    if (this.scrollContent && this.maxScroll > 0) {
      const pauseTop = 900;
      const scrollMs = Math.max(1800, this.maxScroll * 38);
      const pauseBot = 900;
      const period = pauseTop + scrollMs + pauseBot;
      const elapsed = Math.max(0, nowMs - this.scrollStartMs) % period;
      let offset = 0;
      if (elapsed >= pauseTop) {
        offset = elapsed < pauseTop + scrollMs ? ((elapsed - pauseTop) / scrollMs) * this.maxScroll : this.maxScroll;
      }
      this.scrollContent.y = -offset;
    }
  }
}

class CharacterNode {
  readonly body = new Container();
  readonly actor = new SkeletalActor();
  readonly hitBox = new Container();
  readonly badge = new Sprite(Texture.EMPTY);
  readonly nameBox = new Container();
  private readonly nameBg = new Graphics();
  readonly name: Text;
  readonly bubble = new BubbleView();
  skin: LoadedSkin | null = null;
  skinId = '';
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
  clock = Math.random() * 10;
  hitFlash = 0;
  initialized = false;

  constructor(readonly id: string, displayName: string) {
    this.name = new Text({ text: displayName, style: { ...NAME_STYLE } });
    this.name.anchor.set(0.5, 0);
    this.nameBox.addChild(this.nameBg, this.name);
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
    this.bubble.container.destroy({ children: true });
  }
}

interface Snowflake {
  sprite: Sprite;
  x: number;
  y: number;
  vy: number;
  vx: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
}

interface SmokePuff {
  sprite: Sprite;
  originX: number;
  originY: number;
  age: number;
  life: number;
  vx: number;
  vy: number;
  swayAmp: number;
  phase: number;
}

interface GarlandLight {
  core: Sprite;
  halo: Sprite;
  glint: Sprite;
  phase: number;
  speed: number;
}

interface SnowballNode {
  box: Container;
  shadow: Graphics;
  ball: Graphics;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  durationMs: number;
  elapsedMs: number;
  splashed: boolean;
}

interface SplashParticle {
  sprite: Sprite;
  vx: number;
  vy: number;
  x: number;
  y: number;
}

interface SplashEffect {
  box: Container;
  age: number;
  life: number;
  particles: SplashParticle[];
}

export class Scene {
  private readonly world = new Container();
  private readonly overlay = new Container();
  private readonly nodes = new Map<string, CharacterNode>();
  private readonly snowballNodes = new Map<string, SnowballNode>();
  private readonly seenSplashes = new Map<string, number>();
  private localLandings: { x: number; y: number; at: number }[] = [];
  private readonly splashEffects: SplashEffect[] = [];
  private readonly rangeRing = new Graphics();
  private readonly selfChargeFx = new Graphics();
  private readonly aimReticle = new Graphics();
  private aimWorld: { x: number; y: number } | null = null;

  private location: Location | null = null;
  private bg: Sprite | null = null;
  private snowLayer: Container | null = null;
  private snowMask: Graphics | null = null;
  private snowflakes: Snowflake[] = [];
  private snowClock = 0;
  private ambientLayer: Container | null = null;
  private treeLightsLayer: Container | null = null;
  private smokePuffs: SmokePuff[] = [];
  private garlandLights: GarlandLight[] = [];
  private starGlow: Sprite | null = null;
  private ambientClock = 0;
  private emoteClockMs = 0;

  private fitScale = 1;
  private camZoom = 1;
  private camPanX = 0;
  private camPanY = 0;
  private scale = 1;
  private offX = 0;
  private offY = 0;

  private pick: ((id: string, name: string) => void) | null = null;
  private move: ((x: number, y: number) => void) | null = null;
  private moveDirection: ((x: number, y: number) => void) | null = null;
  private readonly moveKeys = new Set<string>();
  private sentDirection = { x: 0, y: 0 };
  private refreshDirectionAt = 0;
  private throwSnowball: ((x: number, y: number) => void) | null = null;
  private onSnowballCooldown: ((durationMs: number) => void) | null = null;
  private snowballMode = false;
  private snowballCooldownUntil = 0;
  private snowballCooldownMs = SNOWBALL_COOLDOWN_MS;
  private snowballReadyFlashUntil = 0;
  private moveCooldownUntil = 0;
  private selfId: string | null = null;
  private filter: ((c: CharacterView) => boolean) | null = null;
  private lastSnapshot: CharacterView[] = [];
  private suppressTapUntil = 0;
  private skeleton: SkeletonData | null = null;

  private constructor(private readonly app: Application, private readonly host: HTMLElement) {
    this.world.sortableChildren = true;
    this.overlay.sortableChildren = true;
    this.overlay.eventMode = 'none';

    this.rangeRing.zIndex = 50;
    this.rangeRing.eventMode = 'none';
    this.rangeRing.visible = false;
    this.selfChargeFx.zIndex = 51;
    this.selfChargeFx.eventMode = 'none';
    this.selfChargeFx.visible = false;
    this.aimReticle.zIndex = 9500;
    this.aimReticle.eventMode = 'none';
    this.aimReticle.visible = false;
    this.world.addChild(this.rangeRing, this.selfChargeFx, this.aimReticle);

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
    emoteProxyBase = proxyBase.replace(/\/$/, '');
    const app = new Application();
    await app.init({ resizeTo: host, background: 0x14161a, antialias: false, autoDensity: true, resolution: window.devicePixelRatio || 1 });
    app.canvas.style.display = 'block';
    app.canvas.style.width = '100%';
    app.canvas.style.height = '100%';
    app.canvas.style.touchAction = 'none';
    host.appendChild(app.canvas);
    return new Scene(app, host);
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

    canvas.addEventListener('contextmenu', (e) => {
      if (this.move || this.snowballMode) e.preventDefault();
    });

    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse' && this.snowballMode && this.location?.id === 'winter') {
        this.aimWorld = clientToWorld(e.clientX, e.clientY);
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
      active.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (active.size === 1) {
        panMoved = false;
        lastSingle = { x: e.clientX, y: e.clientY };
        lastPinchDist = 0;
        lastPinchMid = null;
        if (e.pointerType !== 'mouse' && this.snowballMode && this.move && this.location?.id === 'winter') {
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
      active.delete(e.pointerId);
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
      this.aimWorld = null;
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

  /** Включает выбор персонажа кликом; null — выключает. */
  setPickHandler(cb: ((id: string, name: string) => void) | null): void {
    this.pick = cb;
    this.syncNodeInteraction();
  }

  /** Запоминает id текущего пользователя, чтобы клик по своему спрайту не мешал ходьбе. */
  setSelfId(id: string | null): void {
    this.selfId = id;
    this.syncNodeInteraction();
  }

  /** Фильтр видимых персонажей (используется для ЧС). Сразу перерисовывает последний снимок. */
  setFilter(fn: ((c: CharacterView) => boolean) | null): void {
    this.filter = fn;
    if (this.lastSnapshot.length > 0) this.applySnapshot(this.lastSnapshot);
  }

  private syncNodeInteraction(): void {
    const canPick = Boolean(this.pick) && !(this.snowballMode && this.location?.id === 'winter');
    for (const n of this.nodes.values()) {
      n.hitBox.eventMode = canPick && n.id !== this.selfId ? 'static' : 'none';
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
    if (!enabled) this.aimWorld = null;
    this.syncNodeInteraction();
    this.syncBgInteraction();
  }

  private syncBgInteraction(): void {
    if (!this.bg) return;
    const snowActive = this.snowballMode && this.location?.id === 'winter' && Boolean(this.throwSnowball);
    this.bg.eventMode = this.move || snowActive ? 'static' : 'none';
    this.bg.cursor = snowActive ? 'crosshair' : this.move ? 'pointer' : 'default';
  }

  async setLocation(loc: Location): Promise<void> {
    this.resetKeyboardMovement();
    this.location = loc;
    this.camZoom = 1;
    this.camPanX = 0;
    this.camPanY = 0;
    for (const n of this.nodes.values()) n.destroy();
    this.nodes.clear();
    for (const sb of this.snowballNodes.values()) sb.box.destroy({ children: true });
    this.snowballNodes.clear();
    for (const sp of this.splashEffects) sp.box.destroy({ children: true });
    this.splashEffects.length = 0;
    this.seenSplashes.clear();
    this.localLandings = [];
    this.clearSnow();
    this.clearWinterAmbience();
    this.bg?.destroy();
    this.bg = null;
    const loadTexture = (path: string): Promise<Texture> =>
      Assets.load<Texture>({ src: `${import.meta.env.BASE_URL}${path}`, data: { scaleMode: 'nearest' } });
    const [tex, treeTexture] = await Promise.all([
      loadTexture(loc.background),
      loc.christmasTree ? loadTexture('locations/winter/tree.png') : null,
    ]);
    if (this.location !== loc) return;
    this.bg = new Sprite(tex);
    this.bg.zIndex = -1e6;
    this.bg.on('pointertap', (e) => {
      if (performance.now() < this.suppressTapUntil || !this.location) return;
      const p = this.world.toLocal(e.global);
      const snowActive = this.snowballMode && this.location.id === 'winter' && Boolean(this.throwSnowball);
      if (snowActive) {
        if (e.button === 2) {
          this.sendMoveThrottled(p.x, p.y);
        } else {
          const now = performance.now();
          if (now < this.snowballCooldownUntil) return;
          this.snowballCooldownMs = SNOWBALL_COOLDOWN_MS;
          this.snowballCooldownUntil = now + SNOWBALL_COOLDOWN_MS;
          this.snowballReadyFlashUntil = 0;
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
    this.world.addChild(this.bg);
    if (loc.id === 'winter') {
      this.initWinterAmbience(loc.christmasTree, treeTexture);
      this.initSnow(loc.width, loc.height);
    }
    this.layout();
  }

  private sendMoveThrottled(x: number, y: number): void {
    const now = performance.now();
    if (now < this.moveCooldownUntil) return;
    this.moveCooldownUntil = now + 250;
    this.resetKeyboardMovement();
    this.move?.(x, y);
  }

  private clearSnow(): void {
    if (this.snowLayer) {
      this.snowLayer.mask = null;
      this.snowLayer.destroy({ children: true });
      this.snowLayer = null;
    }
    if (this.snowMask) {
      this.snowMask.destroy();
      this.snowMask = null;
    }
    this.snowflakes = [];
    this.snowClock = 0;
  }

  private clearWinterAmbience(): void {
    if (this.ambientLayer) {
      this.ambientLayer.destroy({ children: true });
      this.ambientLayer = null;
    }
    if (this.treeLightsLayer) {
      this.treeLightsLayer.destroy({ children: true });
      this.treeLightsLayer = null;
    }
    this.smokePuffs = [];
    this.garlandLights = [];
    this.starGlow = null;
    this.ambientClock = 0;
  }

  private initWinterAmbience(tree: Location['christmasTree'], texture: Texture | null): void {
    const ambient = new Container();
    ambient.zIndex = 60;
    ambient.eventMode = 'none';
    this.world.addChild(ambient);
    this.ambientLayer = ambient;

    // 1. Анимация дыма из труб всех 5 домиков
    const chimneys = [
      { x: 104, y: 38 },
      { x: 208, y: 44 },
      { x: 362, y: 30 },
      { x: 484, y: 40 },
      { x: 618, y: 38 },
    ];
    for (const ch of chimneys) {
      for (let i = 0; i < 6; i++) {
        const sprite = new Sprite(Texture.WHITE);
        sprite.tint = 0xeef5ff;
        ambient.addChild(sprite);
        const life = 2.4 + Math.random() * 0.8;
        this.smokePuffs.push({
          sprite,
          originX: ch.x + (Math.random() - 0.5) * 2,
          originY: ch.y,
          age: (i / 6) * life,
          life,
          vx: 3.5 + Math.random() * 2.5,
          vy: -10 - Math.random() * 4,
          swayAmp: 1.5 + Math.random() * 1.5,
          phase: Math.random() * Math.PI * 2,
        });
      }
    }

    // 2. Анимация гирлянд: карнизы домиков, перетяжки между фонарями и новогодняя ёлка
    const addBulb = (layer: Container, x: number, y: number, color: number, idx: number, speed: number): void => {
      const halo = new Sprite(Texture.WHITE);
      halo.anchor.set(0.5);
      halo.width = 6;
      halo.height = 6;
      halo.position.set(x + 1, y + 1);
      halo.tint = color;

      const core = new Sprite(Texture.WHITE);
      core.width = 2;
      core.height = 2;
      core.position.set(x, y);
      core.tint = color;

      const glint = new Sprite(Texture.WHITE);
      glint.width = 1;
      glint.height = 1;
      glint.position.set(x, y);
      glint.tint = 0xffffff;

      layer.addChild(halo, core, glint);
      this.garlandLights.push({ core, halo, glint, phase: idx * 0.72, speed });
    };

    const houseCols = [0xff5964, 0xffe066, 0x4dd2ff, 0x6ef7a7];
    const houses = [
      { x: 8, y: 46, w: 108 },
      { x: 122, y: 52, w: 98 },
      { x: 228, y: 38, w: 146 },
      { x: 382, y: 48, w: 114 },
      { x: 504, y: 46, w: 126 },
    ];
    let idx = 0;
    for (const h of houses) {
      for (let lx = h.x + 3; lx < h.x + h.w - 4; lx += 8) {
        addBulb(ambient, lx, h.y + 27, houseCols[Math.floor(lx / 8) % houseCols.length]!, idx++, 2.8);
      }
    }

    const strings = [
      { x1: 74, y1: 135, x2: 224, y2: 135, droop: 10 },
      { x1: 416, y1: 135, x2: 566, y2: 135, droop: 10 },
    ];
    for (const s of strings) {
      const steps = Math.max(1, Math.abs(s.x2 - s.x1));
      for (let i = 0; i <= steps; i += 6) {
        const t = i / steps;
        const bx = Math.round(s.x1 + (s.x2 - s.x1) * t);
        const by = Math.round(s.y1 + (s.y2 - s.y1) * t + Math.sin(t * Math.PI) * s.droop) + 1;
        addBulb(ambient, bx, by, houseCols[(i / 6) % houseCols.length]!, idx++, 3.3);
      }
    }

    const treeCols = [0xff5964, 0xffe066, 0x4dd2ff, 0xff85d8, 0x6ef7a7];
    if (!tree || !texture) return;
    const treeLayer = new Container();
    treeLayer.zIndex = tree.y;
    treeLayer.eventMode = 'none';
    treeLayer.addChild(new Sprite(texture));
    this.world.addChild(treeLayer);
    this.treeLightsLayer = treeLayer;
    const { x: tcx, y: treeBaseY } = tree;
    const garlandRows = [
      { y: treeBaseY - 62, hw: 10 },
      { y: treeBaseY - 47, hw: 17 },
      { y: treeBaseY - 31, hw: 24 },
      { y: treeBaseY - 14, hw: 31 },
    ];
    garlandRows.forEach((g, rowIdx) => {
      for (let x = -g.hw + 3; x <= g.hw - 3; x += 4) {
        if (Math.abs(x) % 8 === 3) {
          const droop = Math.round(Math.cos((x / g.hw) * 1.3) * 3);
          addBulb(treeLayer, tcx + x - 1, g.y + droop, treeCols[(Math.abs(x) + rowIdx) % treeCols.length]!, idx++, 3.6);
        }
      }
    });

    const star = new Sprite(Texture.WHITE);
    star.anchor.set(0.5);
    star.position.set(tcx, treeBaseY - 90);
    star.width = 14;
    star.height = 14;
    star.tint = 0xffe67a;
    treeLayer.addChild(star);
    this.starGlow = star;
  }

  private initSnow(width: number, height: number): void {
    const layer = new Container();
    layer.zIndex = 10000;
    layer.eventMode = 'none';
    const mask = new Graphics().rect(0, 0, width, height).fill(0xffffff);
    mask.eventMode = 'none';
    layer.mask = mask;
    this.world.addChild(mask, layer);
    this.snowLayer = layer;
    this.snowMask = mask;

    const count = 115;
    for (let i = 0; i < count; i++) {
      const near = i % 3 === 0;
      const size = near ? 2 : 1;
      const sprite = new Sprite(Texture.WHITE);
      sprite.width = size;
      sprite.height = size;
      sprite.tint = i % 5 === 0 ? 0xd9ecff : 0xffffff;
      sprite.alpha = near ? 0.55 + Math.random() * 0.35 : 0.35 + Math.random() * 0.35;
      const x = Math.random() * width;
      const y = Math.random() * height;
      sprite.position.set(x, y);
      layer.addChild(sprite);
      this.snowflakes.push({
        sprite,
        x,
        y,
        vy: near ? 26 + Math.random() * 18 : 14 + Math.random() * 12,
        vx: near ? -7 - Math.random() * 6 : -4 - Math.random() * 4,
        swayAmp: near ? 6 + Math.random() * 6 : 3 + Math.random() * 4,
        swayFreq: 0.9 + Math.random() * 1.1,
        phase: Math.random() * Math.PI * 2,
      });
    }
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

  /** Применяет снимок сервера: создаёт, обновляет и удаляет узлы персонажей, снежков и всплесков. */
  applySnapshot(chars: CharacterView[], snowballs: SnowballView[] = [], splashes: SnowSplashView[] = []): void {
    this.lastSnapshot = chars;
    const visible = this.filter ? chars.filter(this.filter) : chars;
    const alive = new Set<string>();
    const canPick = Boolean(this.pick) && !(this.snowballMode && this.location?.id === 'winter');
    for (const c of visible) {
      alive.add(c.id);
      let n = this.nodes.get(c.id);
      if (!n) {
        n = new CharacterNode(c.id, c.name);
        if (this.skeleton) n.actor.setSkeleton(this.skeleton);
        this.nodes.set(c.id, n);
        n.hitBox.eventMode = canPick && c.id !== this.selfId ? 'static' : 'none';
        const id = c.id;
        n.hitBox.on('pointertap', (e) => {
          if (performance.now() < this.suppressTapUntil) return;
          if (this.snowballMode && this.location?.id === 'winter') return;
          if (!this.pick || id === this.selfId) return;
          e.stopPropagation();
          this.pick(id, this.nodes.get(id)?.name.text ?? id);
        });
        this.world.addChild(n.body);
        this.overlay.addChild(n.nameBox, n.bubble.container);
      }
      n.setName(c.name, readableNameColor(c.c));
      n.setRole(c.role ?? null);
      n.tx = c.x;
      n.ty = c.y;
      n.facing = c.f;
      n.anim = c.a;
      n.emoteAnim = c.ea ?? null;
      n.bubble.setContent(c.b, c.be ?? []);
      if (!n.initialized) {
        n.x = c.x;
        n.y = c.y;
        n.initialized = true;
      }
      if (n.skinId !== c.skin) {
        n.skinId = c.skin;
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

    // Снежки
    const aliveBalls = new Set<string>();
    for (const b of snowballs) {
      aliveBalls.add(b.id);
      let node = this.snowballNodes.get(b.id);
      if (!node) {
        const box = new Container();
        box.eventMode = 'none';
        const shadow = new Graphics().ellipse(0, 0, 3, 1.2).fill({ color: 0x162233, alpha: 0.35 });
        const ball = new Graphics()
          .circle(0, 0, 3)
          .fill(0xffffff)
          .stroke({ color: 0x3b638f, width: 1 });
        box.addChild(shadow, ball);
        this.world.addChild(box);
        node = {
          box,
          shadow,
          ball,
          sx: b.sx,
          sy: b.sy,
          tx: b.tx,
          ty: b.ty,
          durationMs: Math.max(1, b.durationMs),
          elapsedMs: Math.max(0, b.elapsedMs),
          splashed: false,
        };
        this.snowballNodes.set(b.id, node);
        if (b.fromId && b.fromId !== this.selfId && b.elapsedMs < 220) {
          this.nodes.get(b.fromId)?.actor.playOneShot('throw');
        }
        if (node.elapsedMs >= node.durationMs) {
          node.splashed = true;
          node.box.visible = false;
          this.spawnSplash(node.tx, node.ty, false);
          this.localLandings.push({ x: node.tx, y: node.ty, at: performance.now() });
        } else {
          this.positionSnowball(node);
        }
      } else if (!node.splashed) {
        node.sx = b.sx;
        node.sy = b.sy;
        node.tx = b.tx;
        node.ty = b.ty;
        node.durationMs = Math.max(1, b.durationMs);
        if (Math.abs(b.elapsedMs - node.elapsedMs) > 90) {
          node.elapsedMs = Math.max(0, b.elapsedMs);
          if (node.elapsedMs >= node.durationMs) {
            node.splashed = true;
            node.box.visible = false;
            this.spawnSplash(node.tx, node.ty, false);
            this.localLandings.push({ x: node.tx, y: node.ty, at: performance.now() });
          } else {
            this.positionSnowball(node);
          }
        }
      }
    }
    for (const [id, node] of this.snowballNodes) {
      if (!aliveBalls.has(id)) {
        node.box.destroy({ children: true });
        this.snowballNodes.delete(id);
      }
    }

    // Всплески от попадания/приземления снежков
    const nowPerf = performance.now();
    this.localLandings = this.localLandings.filter((l) => nowPerf - l.at < 800);
    for (const sp of splashes) {
      if (this.seenSplashes.has(sp.id)) continue;
      this.seenSplashes.set(sp.id, nowPerf);
      if (sp.hitId) {
        this.spawnSplash(sp.x, sp.y, true);
        const hitNode = this.nodes.get(sp.hitId);
        if (hitNode) {
          hitNode.hitFlash = 0.28;
          hitNode.actor.playOneShot('hit');
        }
      } else {
        const idx = this.localLandings.findIndex((l) => Math.hypot(l.x - sp.x, l.y - sp.y) <= 8);
        if (idx !== -1) {
          this.localLandings.splice(idx, 1);
        } else {
          this.spawnSplash(sp.x, sp.y, false);
        }
      }
    }
    const cutoff = nowPerf - 5000;
    for (const [id, ts] of this.seenSplashes) {
      if (ts < cutoff) this.seenSplashes.delete(id);
    }
  }

  private spawnSplash(x: number, y: number, hit: boolean): void {
    const box = new Container();
    box.position.set(x, y - (hit ? 12 : 2));
    box.zIndex = y + 8;
    box.eventMode = 'none';
    const particles: SplashParticle[] = [];
    const count = hit ? 10 : 7;
    for (let i = 0; i < count; i++) {
      const a = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      const spd = (hit ? 34 : 24) + Math.random() * 20;
      const sprite = new Sprite(Texture.WHITE);
      const sz = i % 3 === 0 ? 2 : 1.5;
      sprite.width = sz;
      sprite.height = sz;
      sprite.tint = i % 2 === 0 ? 0xffffff : 0xbbe8ff;
      box.addChild(sprite);
      particles.push({ sprite, vx: Math.cos(a) * spd, vy: Math.sin(a) * spd - 14, x: 0, y: 0 });
    }
    this.world.addChild(box);
    this.splashEffects.push({ box, age: 0, life: 0.36, particles });
  }

  private positionSnowball(node: SnowballNode): void {
    const u = Math.max(0, Math.min(1, node.elapsedMs / node.durationMs));
    const bx = node.sx + (node.tx - node.sx) * u;
    const by = node.sy + (node.ty - node.sy) * u;
    const dist = Math.hypot(node.tx - node.sx, node.ty - node.sy);
    const h = 10 + Math.sin(u * Math.PI) * Math.min(28, 8 + dist * 0.11);
    node.box.position.set(bx, by);
    node.box.zIndex = by + 4;
    node.ball.position.set(0, -h);
    const s = Math.max(0.55, 1 - (h - 10) / 52);
    node.shadow.scale.set(s);
    node.shadow.alpha = 0.65 + 0.35 * s;
  }

  private update(dt: number): void {
    if ((this.sentDirection.x || this.sentDirection.y) && performance.now() >= this.refreshDirectionAt) {
      this.sendKeyboardDirection();
    }
    this.emoteClockMs += Math.min(dt, 0.1) * 1000;
    const stepMs = Math.min(dt, 0.1) * 1000;
    for (const sb of this.snowballNodes.values()) {
      if (sb.splashed) continue;
      sb.elapsedMs = Math.min(sb.durationMs, sb.elapsedMs + stepMs);
      this.positionSnowball(sb);
      if (sb.elapsedMs >= sb.durationMs) {
        sb.splashed = true;
        sb.box.visible = false;
        this.spawnSplash(sb.tx, sb.ty, false);
        this.localLandings.push({ x: sb.tx, y: sb.ty, at: performance.now() });
      }
    }
    const k = 1 - Math.exp(-SMOOTHING * dt);
    const canPick = Boolean(this.pick) && !(this.snowballMode && this.location?.id === 'winter');
    for (const n of this.nodes.values()) {
      if (Math.hypot(n.tx - n.x, n.ty - n.y) > SNAP_DISTANCE) {
        n.x = n.tx;
        n.y = n.ty;
      } else {
        n.x += (n.tx - n.x) * k;
        n.y += (n.ty - n.y) * k;
      }
      n.clock += dt;
      if (n.hitFlash > 0) {
        n.hitFlash = Math.max(0, n.hitFlash - dt);
        n.actor.setTint(n.hitFlash > 0.14 ? 0xbbe8ff : 0xffffff);
      } else {
        n.actor.setTint(0xffffff);
      }

      const skin = n.skin;
      n.actor.update(n.anim, dt, n.emoteAnim);
      n.body.scale.x = n.facing === 'l' ? -1 : 1;
      n.hitBox.cursor = canPick && n.id !== this.selfId ? 'pointer' : 'default';
      n.body.position.set(n.x, n.y);
      n.body.zIndex = n.y;

      const bobY = n.actor.getHeadBobY();
      if (n.role === 'mod') {
        n.badge.position.set(5.5, -9.5 + bobY);
      } else if (n.role === 'broadcaster') {
        n.badge.position.set(6.5, -11.5 + bobY);
      } else if (n.role === 'vip') {
        const hatH = skin?.manifest.height ?? 30;
        n.badge.position.set(0, -(hatH + 2.5) + bobY + Math.sin(n.clock * 2.8) * 0.8);
      }

      // Надписи рисуются в экранных координатах, чтобы текст оставался чётким при масштабировании.
      const sx = this.offX + n.x * this.scale;
      const sy = this.offY + n.y * this.scale;
      const vipPad = n.role === 'vip' ? 10 : 0;
      const headH = ((skin?.manifest.height ?? 30) + vipPad) * this.scale;
      n.nameBox.position.set(sx, sy + 2);
      n.nameBox.zIndex = n.y;
      const seatedHeadOffset = n.anim === 'sit' ? bobY * this.scale : 0;
      n.bubble.container.position.set(sx, sy - headH + seatedHeadOffset);
      n.bubble.container.zIndex = n.y + 1000;
      n.bubble.tick(this.emoteClockMs);
    }

    // Радиус броска снежка, анимация зарядки и прицел
    const nowPerf = performance.now();
    let cooling = false;
    let chargeProgress = 1;
    if (this.snowballCooldownUntil > 0) {
      if (nowPerf < this.snowballCooldownUntil) {
        cooling = true;
        const remMs = this.snowballCooldownUntil - nowPerf;
        chargeProgress = Math.max(0, Math.min(1, 1 - remMs / Math.max(1, this.snowballCooldownMs)));
      } else {
        this.snowballCooldownUntil = 0;
        this.snowballReadyFlashUntil = nowPerf + 280;
      }
    }
    const readyFlash = nowPerf < this.snowballReadyFlashUntil ? Math.max(0, (this.snowballReadyFlashUntil - nowPerf) / 280) : 0;

    const selfNode = this.selfId ? this.nodes.get(this.selfId) : null;
    if (this.snowballMode && this.location?.id === 'winter' && selfNode) {
      this.rangeRing.visible = true;
      this.rangeRing
        .clear()
        .circle(selfNode.x, selfNode.y, SNOWBALL_MAX_RANGE)
        .fill({ color: 0x7dd3fc, alpha: 0.04 })
        .stroke({ color: 0x7dd3fc, width: 1.5, alpha: cooling ? 0.28 : 0.48 });

      const handX = selfNode.x + (selfNode.facing === 'l' ? -8.5 : 8.5);
      const handY = selfNode.y - 12;
      this.selfChargeFx.visible = true;
      this.selfChargeFx.zIndex = selfNode.y + 2;
      this.selfChargeFx.clear();
      if (cooling) {
        const arcR = 6;
        const startAngle = -Math.PI / 2;
        const endAngle = startAngle + Math.PI * 2 * chargeProgress;
        this.selfChargeFx
          .circle(handX, handY, arcR)
          .stroke({ color: 0x94a3b8, width: 1.1, alpha: 0.35 })
          .moveTo(handX + Math.cos(startAngle) * arcR, handY + Math.sin(startAngle) * arcR)
          .arc(handX, handY, arcR, startAngle, endAngle)
          .stroke({ color: 0x38bdf8, width: 1.8, alpha: 0.95 })
          .circle(handX, handY, 0.8 + chargeProgress * 2.0)
          .fill({ color: 0xffffff, alpha: 0.5 + chargeProgress * 0.45 });
      } else {
        this.selfChargeFx
          .circle(handX, handY, 2.6)
          .fill({ color: 0xffffff, alpha: 0.95 })
          .stroke({ color: 0x3b638f, width: 0.9, alpha: 0.9 });
        if (readyFlash > 0) {
          this.selfChargeFx
            .circle(handX, handY, 4 + (1 - readyFlash) * 6.5)
            .stroke({ color: 0x86efac, width: 1.5, alpha: readyFlash * 0.85 });
        }
      }

      if (this.aimWorld) {
        let dx = this.aimWorld.x - selfNode.x;
        let dy = this.aimWorld.y - selfNode.y;
        const d = Math.hypot(dx, dy);
        if (d > SNOWBALL_MAX_RANGE) {
          dx *= SNOWBALL_MAX_RANGE / d;
          dy *= SNOWBALL_MAX_RANGE / d;
        }
        const ax = selfNode.x + dx;
        const ay = selfNode.y + dy;
        this.aimReticle.visible = true;
        this.aimReticle.clear();
        if (cooling) {
          const arcR = 6.2;
          const startAngle = -Math.PI / 2;
          const endAngle = startAngle + Math.PI * 2 * chargeProgress;
          this.aimReticle
            .circle(ax, ay, arcR)
            .stroke({ color: 0x94a3b8, width: 1.2, alpha: 0.35 })
            .moveTo(ax + Math.cos(startAngle) * arcR, ay + Math.sin(startAngle) * arcR)
            .arc(ax, ay, arcR, startAngle, endAngle)
            .stroke({ color: 0x38bdf8, width: 2, alpha: 0.95 })
            .circle(ax, ay, 0.9 + chargeProgress * 2.0)
            .fill({ color: 0xffffff, alpha: 0.5 + 0.45 * chargeProgress });
        } else {
          this.aimReticle
            .circle(ax, ay, 5.2)
            .stroke({ color: readyFlash > 0 ? 0x86efac : 0xffffff, width: 1.3, alpha: 0.9 })
            .circle(ax, ay, 1.4)
            .fill({ color: 0x38bdf8, alpha: 0.95 });
          if (readyFlash > 0) {
            this.aimReticle
              .circle(ax, ay, 5.2 + (1 - readyFlash) * 6)
              .stroke({ color: 0x86efac, width: 1.4, alpha: readyFlash * 0.75 });
          }
        }
      } else {
        this.aimReticle.visible = false;
      }
    } else {
      this.rangeRing.visible = false;
      this.selfChargeFx.visible = false;
      this.aimReticle.visible = false;
    }

    // Всплески от снежков
    for (let i = this.splashEffects.length - 1; i >= 0; i--) {
      const sp = this.splashEffects[i]!;
      sp.age += dt;
      if (sp.age >= sp.life) {
        sp.box.destroy({ children: true });
        this.splashEffects.splice(i, 1);
        continue;
      }
      const alpha = Math.max(0, 1 - sp.age / sp.life);
      for (const p of sp.particles) {
        p.vy += 90 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.sprite.position.set(p.x, p.y);
        p.sprite.alpha = alpha;
      }
    }

    if (this.location && (this.snowflakes.length > 0 || this.smokePuffs.length > 0 || this.garlandLights.length > 0)) {
      const stepDt = Math.min(dt, 0.1);
      this.snowClock += stepDt;
      this.ambientClock += stepDt;
      const { width, height } = this.location;
      for (const f of this.snowflakes) {
        f.y += f.vy * stepDt;
        f.x += f.vx * stepDt;
        if (f.y >= height) f.y -= height;
        if (f.x < 0) f.x += width;
        else if (f.x >= width) f.x -= width;
        const sway = Math.sin(this.snowClock * f.swayFreq + f.phase) * f.swayAmp;
        f.sprite.position.set((f.x + sway + width) % width, f.y);
      }

      for (const p of this.smokePuffs) {
        p.age += stepDt;
        if (p.age >= p.life) p.age -= p.life;
        const t = p.age / p.life;
        const px = Math.round(p.originX + p.vx * p.age + Math.sin(p.age * 2.4 + p.phase) * p.swayAmp);
        const py = Math.round(p.originY + p.vy * p.age);
        const w = 2 + Math.round(t * 4);
        const h = 2 + Math.round(t * 2);
        p.sprite.width = w;
        p.sprite.height = h;
        p.sprite.position.set(px - Math.floor(w / 2), py - Math.floor(h / 2));
        p.sprite.tint = t < 0.45 ? 0xf2f7ff : 0xd0dfef;
        const fadeIn = Math.min(1, t / 0.14);
        const fadeOut = Math.max(0, 1 - t);
        p.sprite.alpha = 0.62 * fadeIn * fadeOut * fadeOut;
      }

      for (let i = 0; i < this.garlandLights.length; i++) {
        const g = this.garlandLights[i]!;
        const wave = 0.5 + 0.5 * Math.sin(this.ambientClock * g.speed + g.phase);
        const twinkle = 0.5 + 0.5 * Math.sin(this.ambientClock * 5.7 + i * 2.13);
        const intensity = Math.min(1, wave * 0.72 + twinkle * 0.42);
        g.core.alpha = 0.12 + 0.88 * intensity;
        g.halo.alpha = 0.03 + 0.34 * intensity * intensity;
        g.glint.alpha = intensity > 0.72 ? (intensity - 0.72) / 0.28 : 0;
      }

      if (this.starGlow) {
        const pulse = 0.5 + 0.5 * Math.sin(this.ambientClock * 2.4);
        this.starGlow.alpha = 0.14 + 0.24 * pulse;
        const size = 12 + pulse * 5;
        this.starGlow.width = size;
        this.starGlow.height = size;
      }
    }
  }
}
