import { Application, Assets, CanvasTextMetrics, Container, Graphics, ImageSource, Sprite, Text, TextStyle, Texture, type TextStyleOptions } from 'pixi.js';
import { isAllowedEmoteUrl, type BubbleEmote, type CharacterView, type Location } from '@chatscene/shared';
import { loadSkin, type LoadedSkin } from './skins.js';

const SMOOTHING = 8; // скорость догоняния серверной позиции, 1/с
const SNAP_DISTANCE = 200;

const BUBBLE_STYLE: TextStyleOptions = {
  fontFamily: 'system-ui, "Segoe UI", sans-serif',
  fontSize: 13,
  fill: 0x15171c,
  align: 'center',
};

const NAME_STYLE: TextStyleOptions = {
  fontFamily: 'system-ui, "Segoe UI", sans-serif',
  fontSize: 11,
  fill: 0xffffff,
  stroke: { color: 0x000000, width: 3 },
};

const EMOTE_SIZE = 20;
const LINE_H = 22;
const MAX_W = 170;

interface LoadedEmote {
  frames: Texture[];
  durationsMs: number[];
  totalMs: number;
}

const emoteTextures = new Map<string, Promise<LoadedEmote | null>>();
let emoteProxyBase = '';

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
      return { frames: [makeEmoteTexture(bmp)], durationsMs: [0], totalMs: 0 };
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
    return { frames: [makeEmoteTexture(img)], durationsMs: [0], totalMs: 0 };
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
      if (!tex) emoteTextures.delete(url);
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
      pieces.push({ kind: 'emote', url: e.u, w: EMOTE_SIZE });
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
 * Раскладка: простой перенос по словам в пределах MAX_W, строки центрируются.
 */
class BubbleView {
  readonly container = new Container();
  private key = '';
  private animatedEmotes: { sprite: Sprite; emote: LoadedEmote }[] = [];

  setContent(text: string | null, emotes: readonly BubbleEmote[]): void {
    const key = text === null ? '' : `${text}\u0000${emotes.map((e) => `${e.s}:${e.l}:${e.u}`).join('|')}`;
    if (key === this.key) return;
    this.key = key;
    this.animatedEmotes = [];
    this.container.removeChildren().forEach((c) => c.destroy());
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

    const padX = 8;
    const padY = 5;
    const innerW = Math.max(...lines.map((l) => l.w), 10);
    const w = innerW + padX * 2;
    const h = lines.length * LINE_H + padY * 2;
    const bottom = -10;
    const top = bottom - h;
    const bg = new Graphics()
      .roundRect(-w / 2, top, w, h, 8)
      .fill({ color: 0xffffff, alpha: 0.96 })
      .stroke({ color: 0x15171c, width: 1.5 })
      .poly([-5, bottom - 1, 5, bottom - 1, 0, bottom + 6])
      .fill({ color: 0xffffff, alpha: 0.96 });
    this.container.addChild(bg);

    lines.forEach((line, row) => {
      let x = -line.w / 2;
      const cy = top + padY + row * LINE_H + LINE_H / 2;
      for (const p of line.pieces) {
        if (p.kind === 'word') {
          const t = new Text({ text: p.text, style: BUBBLE_STYLE });
          t.anchor.set(0, 0.5);
          t.position.set(x, cy);
          this.container.addChild(t);
        } else if (p.kind === 'emote') {
          const sprite = new Sprite(Texture.EMPTY);
          sprite.anchor.set(0.5, 0.5);
          sprite.position.set(x + EMOTE_SIZE / 2, cy);
          this.container.addChild(sprite);
          void loadEmote(p.url).then((loaded) => {
            if (!loaded || sprite.destroyed) return;
            const first = loaded.frames[0];
            if (!first) return;
            sprite.texture = first;
            const k = Math.min(EMOTE_SIZE / first.height, EMOTE_SIZE / first.width);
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
  }
}

class CharacterNode {
  readonly sprite = new Sprite();
  readonly name: Text;
  readonly bubble = new BubbleView();
  skin: LoadedSkin | null = null;
  skinId = '';
  x = 0;
  y = 0;
  tx = 0;
  ty = 0;
  facing: 'l' | 'r' = 'r';
  anim: 'idle' | 'walk' = 'idle';
  clock = Math.random() * 10;
  initialized = false;

  constructor(displayName: string) {
    this.name = new Text({ text: displayName, style: NAME_STYLE });
    this.name.anchor.set(0.5, 0);
    this.sprite.texture = Texture.EMPTY;
  }

  destroy(): void {
    this.sprite.destroy();
    this.name.destroy();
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

export class Scene {
  private readonly world = new Container();
  private readonly overlay = new Container();
  private readonly nodes = new Map<string, CharacterNode>();
  private location: Location | null = null;
  private bg: Sprite | null = null;
  private snowLayer: Container | null = null;
  private snowMask: Graphics | null = null;
  private snowflakes: Snowflake[] = [];
  private snowClock = 0;
  private emoteClockMs = 0;
  private scale = 1;
  private offX = 0;
  private offY = 0;
  private pick: ((id: string, name: string) => void) | null = null;
  private move: ((x: number, y: number) => void) | null = null;

  private constructor(private readonly app: Application) {
    this.world.sortableChildren = true;
    this.overlay.sortableChildren = true;
    this.overlay.eventMode = 'none';
    app.stage.addChild(this.world, this.overlay);
    app.ticker.add((t) => this.update(t.deltaMS / 1000));
    window.addEventListener('resize', () => this.layout());
  }

  static async create(host: HTMLElement, proxyBase = ''): Promise<Scene> {
    emoteProxyBase = proxyBase.replace(/\/$/, '');
    const app = new Application();
    await app.init({ resizeTo: window, background: 0x14161a, antialias: false, autoDensity: true, resolution: window.devicePixelRatio });
    host.appendChild(app.canvas);
    return new Scene(app);
  }

  /** Включает выбор персонажа кликом (для админ-панели); null — выключает. */
  setPickHandler(cb: ((id: string, name: string) => void) | null): void {
    this.pick = cb;
    for (const n of this.nodes.values()) {
      n.sprite.eventMode = cb ? 'static' : 'none';
    }
  }

  /** Включает перемещение своего персонажа кликом по сцене; null — выключает. */
  setMoveHandler(cb: ((x: number, y: number) => void) | null): void {
    this.move = cb;
    this.syncBgInteraction();
  }

  private syncBgInteraction(): void {
    if (!this.bg) return;
    this.bg.eventMode = this.move ? 'static' : 'none';
    this.bg.cursor = this.move ? 'pointer' : 'default';
  }

  async setLocation(loc: Location): Promise<void> {
    this.location = loc;
    for (const n of this.nodes.values()) n.destroy();
    this.nodes.clear();
    this.clearSnow();
    this.bg?.destroy();
    const tex = await Assets.load<Texture>({ src: `${import.meta.env.BASE_URL}${loc.background}`, data: { scaleMode: 'nearest' } });
    this.bg = new Sprite(tex);
    this.bg.zIndex = -1e6;
    this.bg.on('pointertap', (e) => {
      if (!this.move || !this.location) return;
      const p = this.world.toLocal(e.global);
      this.move(p.x, p.y);
    });
    this.syncBgInteraction();
    this.world.addChild(this.bg);
    if (loc.id === 'winter') {
      this.initSnow(loc.width, loc.height);
    }
    this.layout();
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
    this.scale = Math.min(sw / width, sh / height);
    this.offX = (sw - width * this.scale) / 2;
    this.offY = (sh - height * this.scale) / 2;
    this.world.scale.set(this.scale);
    this.world.position.set(this.offX, this.offY);
  }

  /** Применяет снимок сервера: создаёт, обновляет и удаляет узлы. */
  applySnapshot(chars: CharacterView[]): void {
    const alive = new Set<string>();
    for (const c of chars) {
      alive.add(c.id);
      let n = this.nodes.get(c.id);
      if (!n) {
        n = new CharacterNode(c.name);
        this.nodes.set(c.id, n);
        n.sprite.eventMode = this.pick ? 'static' : 'none';
        const id = c.id;
        n.sprite.on('pointertap', (e) => {
          if (!this.pick) return;
          e.stopPropagation();
          this.pick(id, this.nodes.get(id)?.name.text ?? id);
        });
        this.world.addChild(n.sprite);
        this.overlay.addChild(n.name, n.bubble.container);
      }
      if (n.name.text !== c.name) n.name.text = c.name;
      n.tx = c.x;
      n.ty = c.y;
      n.facing = c.f;
      n.anim = c.a;
      n.bubble.setContent(c.b, c.be ?? []);
      if (!n.initialized) {
        n.x = c.x;
        n.y = c.y;
        n.initialized = true;
      }
      if (n.skinId !== c.skin) {
        n.skinId = c.skin;
        void loadSkin(c.skin).then((s) => {
          if (n.skinId === c.skin) n.skin = s;
        });
      }
    }
    for (const [id, n] of this.nodes) {
      if (!alive.has(id)) {
        n.destroy();
        this.nodes.delete(id);
      }
    }
  }

  private update(dt: number): void {
    this.emoteClockMs += Math.min(dt, 0.1) * 1000;
    const k = 1 - Math.exp(-SMOOTHING * dt);
    for (const n of this.nodes.values()) {
      if (Math.hypot(n.tx - n.x, n.ty - n.y) > SNAP_DISTANCE) {
        n.x = n.tx;
        n.y = n.ty;
      } else {
        n.x += (n.tx - n.x) * k;
        n.y += (n.ty - n.y) * k;
      }
      n.clock += dt;
      const skin = n.skin;
      if (skin) {
        const def = skin.manifest.anims[n.anim];
        const frames = skin.frames[n.anim];
        n.sprite.texture = frames[Math.floor(n.clock * def.fps) % frames.length] ?? Texture.EMPTY;
        n.sprite.anchor.set(skin.manifest.anchor.x / skin.manifest.frameWidth, skin.manifest.anchor.y / skin.manifest.frameHeight);
        n.sprite.scale.x = n.facing === 'l' ? -1 : 1;
      }
      n.sprite.cursor = this.pick ? 'pointer' : 'default';
      n.sprite.position.set(n.x, n.y);
      n.sprite.zIndex = n.y;

      // Надписи рисуются в экранных координатах, чтобы текст оставался чётким при масштабировании.
      const sx = this.offX + n.x * this.scale;
      const sy = this.offY + n.y * this.scale;
      const headH = (skin?.manifest.anchor.y ?? 30) * this.scale;
      n.name.position.set(sx, sy + 2);
      n.name.zIndex = n.y;
      n.bubble.container.position.set(sx, sy - headH);
      n.bubble.container.zIndex = n.y + 1000;
      n.bubble.tick(this.emoteClockMs);
    }

    if (this.location && this.snowflakes.length > 0) {
      const stepDt = Math.min(dt, 0.1);
      this.snowClock += stepDt;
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
    }
  }
}
