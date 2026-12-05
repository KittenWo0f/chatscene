import { Application, Assets, CanvasTextMetrics, Container, Graphics, ImageSource, Sprite, Text, TextStyle, Texture, type TextStyleOptions } from 'pixi.js';
import { isAllowedEmoteUrl, isHexColor, type BubbleEmote, type CharacterView, type ChatRole, type Location } from '@chatscene/shared';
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

function buildPixelTexture(rows: readonly string[], palette: Readonly<Record<string, string>>): Texture {
  const h = rows.length;
  const w = rows[0]?.length ?? 1;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (ctx) {
    for (let y = 0; y < h; y++) {
      const row = rows[y]!;
      for (let x = 0; x < w; x++) {
        const ch = row[x]!;
        const col = palette[ch];
        if (col) {
          ctx.fillStyle = col;
          ctx.fillRect(x, y, 1, 1);
        }
      }
    }
  }
  return new Texture({
    source: new ImageSource({ resource: c, scaleMode: 'nearest', alphaMode: 'premultiply-alpha-on-upload' }),
  });
}

let roleTextures: Record<ChatRole, Texture> | null = null;

function getRoleTextures(): Record<ChatRole, Texture> {
  if (roleTextures) return roleTextures;
  roleTextures = {
    mod: buildPixelTexture(
      [
        '.........OOO',
        '........OBLO',
        '.......OBLSO',
        '......OBLSO.',
        '.....OBLSO..',
        '.OO.OBLSO...',
        'OGGOBLSO....',
        '.OGGSSO.....',
        '.OHDGO......',
        'OHHOO.......',
        'OGO.........',
        'OO..........',
      ],
      {
        O: '#241614',
        B: '#cbd5e1',
        L: '#ffffff',
        S: '#64748b',
        G: '#f4c95d',
        D: '#b8860b',
        H: '#6b3e26',
      },
    ),
    broadcaster: buildPixelTexture(
      [
        '..OOOOOO.....',
        '.OMMMMMMO....',
        '.OO....OO....',
        'OOOOOOOOOO...',
        'OMMMMMMMCCOO.',
        'OCRRCCCCGELO.',
        'OCCCCCCCGEGO.',
        'ODDDDDDDGGOO.',
        '.OOOOOOOOOO..',
      ],
      {
        O: '#241614',
        C: '#2d3340',
        M: '#4b5568',
        D: '#1b1f28',
        G: '#94a3b8',
        E: '#38bdf8',
        L: '#ffffff',
        R: '#ff3b3b',
      },
    ),
    vip: buildPixelTexture(
      [
        '..OOOOOOO..',
        '.OLLAACCCO.',
        'OLLAAACCCDO',
        'OCLCCCCDDDO',
        '.OCCCDDDDO.',
        '..OCCDDDO..',
        '...OCDDO...',
        '....OCO....',
        '.....O.....',
      ],
      {
        O: '#152b3c',
        L: '#ffffff',
        A: '#a5f3fc',
        C: '#38bdf8',
        D: '#0284c7',
      },
    ),
  };
  return roleTextures;
}

class CharacterNode {
  readonly body = new Container();
  readonly sprite = new Sprite();
  readonly badge = new Sprite(Texture.EMPTY);
  readonly nameBox = new Container();
  private readonly nameBg = new Graphics();
  readonly name: Text;
  readonly bubble = new BubbleView();
  skin: LoadedSkin | null = null;
  skinId = '';
  role: ChatRole | null = null;
  nameColor = '#ffffff';
  x = 0;
  y = 0;
  tx = 0;
  ty = 0;
  facing: 'l' | 'r' = 'r';
  anim: 'idle' | 'walk' = 'idle';
  clock = Math.random() * 10;
  initialized = false;

  constructor(readonly id: string, displayName: string) {
    this.name = new Text({ text: displayName, style: { ...NAME_STYLE } });
    this.name.anchor.set(0.5, 0);
    this.nameBox.addChild(this.nameBg, this.name);
    this.redrawNameBg();
    this.sprite.texture = Texture.EMPTY;
    this.badge.visible = false;
    this.badge.eventMode = 'none';
    this.body.addChild(this.sprite, this.badge);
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
  private ambientLayer: Container | null = null;
  private treeLightsLayer: Container | null = null;
  private smokePuffs: SmokePuff[] = [];
  private garlandLights: GarlandLight[] = [];
  private starGlow: Sprite | null = null;
  private ambientClock = 0;
  private emoteClockMs = 0;
  private scale = 1;
  private offX = 0;
  private offY = 0;
  private pick: ((id: string, name: string) => void) | null = null;
  private move: ((x: number, y: number) => void) | null = null;
  private selfId: string | null = null;
  private filter: ((c: CharacterView) => boolean) | null = null;
  private lastSnapshot: CharacterView[] = [];

  private constructor(private readonly app: Application, host: HTMLElement) {
    this.world.sortableChildren = true;
    this.overlay.sortableChildren = true;
    this.overlay.eventMode = 'none';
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
  }

  static async create(host: HTMLElement, proxyBase = ''): Promise<Scene> {
    emoteProxyBase = proxyBase.replace(/\/$/, '');
    const app = new Application();
    await app.init({ resizeTo: host, background: 0x14161a, antialias: false, autoDensity: true, resolution: window.devicePixelRatio || 1 });
    app.canvas.style.display = 'block';
    app.canvas.style.width = '100%';
    app.canvas.style.height = '100%';
    host.appendChild(app.canvas);
    return new Scene(app, host);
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
    for (const n of this.nodes.values()) {
      n.sprite.eventMode = this.pick && n.id !== this.selfId ? 'static' : 'none';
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
    this.clearWinterAmbience();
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
      this.initWinterAmbience();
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

  private initWinterAmbience(): void {
    const ambient = new Container();
    ambient.zIndex = 60;
    ambient.eventMode = 'none';
    const treeLayer = new Container();
    treeLayer.zIndex = 205;
    treeLayer.eventMode = 'none';
    this.world.addChild(ambient, treeLayer);
    this.ambientLayer = ambient;
    this.treeLightsLayer = treeLayer;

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
    const tcx = 320;
    const treeBaseY = 256;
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
    this.scale = Math.min(sw / width, sh / height);
    this.offX = (sw - width * this.scale) / 2;
    this.offY = (sh - height * this.scale) / 2;
    this.world.scale.set(this.scale);
    this.world.position.set(this.offX, this.offY);
  }

  /** Применяет снимок сервера: создаёт, обновляет и удаляет узлы. */
  applySnapshot(chars: CharacterView[]): void {
    this.lastSnapshot = chars;
    const visible = this.filter ? chars.filter(this.filter) : chars;
    const alive = new Set<string>();
    for (const c of visible) {
      alive.add(c.id);
      let n = this.nodes.get(c.id);
      if (!n) {
        n = new CharacterNode(c.id, c.name);
        this.nodes.set(c.id, n);
        n.sprite.eventMode = this.pick && c.id !== this.selfId ? 'static' : 'none';
        const id = c.id;
        n.sprite.on('pointertap', (e) => {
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
      }
      n.body.scale.x = n.facing === 'l' ? -1 : 1;
      n.sprite.cursor = this.pick && n.id !== this.selfId ? 'pointer' : 'default';
      n.body.position.set(n.x, n.y);
      n.body.zIndex = n.y;

      if (n.role === 'mod' || n.role === 'broadcaster') {
        const stepBob =
          n.anim === 'walk'
            ? (Math.floor(n.clock * 8) % 4 === 1 ? 1 : Math.floor(n.clock * 8) % 4 === 3 ? -1 : 0)
            : Math.floor(n.clock * 1.5) % 2 === 1
              ? 1
              : 0;
        if (n.role === 'mod') n.badge.position.set(5.5, -9.5 + stepBob);
        else n.badge.position.set(6.5, -11.5 + stepBob);
      } else if (n.role === 'vip') {
        n.badge.position.set(0, -32.5 + Math.sin(n.clock * 3.2) * 1.1);
      }

      // Надписи рисуются в экранных координатах, чтобы текст оставался чётким при масштабировании.
      const sx = this.offX + n.x * this.scale;
      const sy = this.offY + n.y * this.scale;
      const vipPad = n.role === 'vip' ? 10 : 0;
      const headH = ((skin?.manifest.anchor.y ?? 30) + vipPad) * this.scale;
      n.nameBox.position.set(sx, sy + 2);
      n.nameBox.zIndex = n.y;
      n.bubble.container.position.set(sx, sy - headH);
      n.bubble.container.zIndex = n.y + 1000;
      n.bubble.tick(this.emoteClockMs);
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
