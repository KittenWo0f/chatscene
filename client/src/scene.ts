import { Application, Assets, CanvasTextMetrics, Container, Graphics, Sprite, Text, TextStyle, Texture, type TextStyleOptions } from 'pixi.js';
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
const emoteTextures = new Map<string, Promise<Texture | null>>();

/** Загрузка картинки эмоута; адрес повторно проверяется по списку разрешённых CDN. */
function loadEmote(url: string): Promise<Texture | null> {
  if (!isAllowedEmoteUrl(url)) return Promise.resolve(null);
  let p = emoteTextures.get(url);
  if (!p) {
    p = Assets.load<Texture>({ src: url, data: { scaleMode: 'linear' } }).then(
      (t) => t,
      () => null,
    );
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

  setContent(text: string | null, emotes: readonly BubbleEmote[]): void {
    const key = text === null ? '' : `${text}\u0000${emotes.map((e) => `${e.s}:${e.l}:${e.u}`).join('|')}`;
    if (key === this.key) return;
    this.key = key;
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
          sprite.anchor.set(0, 0.5);
          sprite.position.set(x, cy);
          this.container.addChild(sprite);
          void loadEmote(p.url).then((tex) => {
            if (!tex || sprite.destroyed) return;
            sprite.texture = tex;
            const k = Math.min(EMOTE_SIZE / tex.height, (EMOTE_SIZE * 2) / tex.width);
            sprite.scale.set(k);
          });
        }
        x += p.w;
      }
    });
    this.container.visible = true;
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

export class Scene {
  private readonly world = new Container();
  private readonly overlay = new Container();
  private readonly nodes = new Map<string, CharacterNode>();
  private location: Location | null = null;
  private bg: Sprite | null = null;
  private scale = 1;
  private offX = 0;
  private offY = 0;
  private pick: ((id: string, name: string) => void) | null = null;

  private constructor(private readonly app: Application) {
    this.world.sortableChildren = true;
    this.overlay.sortableChildren = true;
    app.stage.addChild(this.world, this.overlay);
    app.ticker.add((t) => this.update(t.deltaMS / 1000));
    window.addEventListener('resize', () => this.layout());
  }

  static async create(host: HTMLElement): Promise<Scene> {
    const app = new Application();
    await app.init({ resizeTo: window, background: 0x14161a, antialias: false, autoDensity: true, resolution: window.devicePixelRatio });
    host.appendChild(app.canvas);
    return new Scene(app);
  }

  /** Включает выбор персонажа кликом (для админ-панели); null — выключает. */
  setPickHandler(cb: ((id: string, name: string) => void) | null): void {
    this.pick = cb;
  }

  async setLocation(loc: Location): Promise<void> {
    this.location = loc;
    for (const n of this.nodes.values()) n.destroy();
    this.nodes.clear();
    this.bg?.destroy();
    const tex = await Assets.load<Texture>({ src: `${import.meta.env.BASE_URL}${loc.background}`, data: { scaleMode: 'nearest' } });
    this.bg = new Sprite(tex);
    this.bg.zIndex = -1e6;
    this.world.addChild(this.bg);
    this.layout();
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
        n.sprite.eventMode = 'static';
        const id = c.id;
        n.sprite.on('pointertap', () => this.pick?.(id, this.nodes.get(id)?.name.text ?? id));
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
    }
  }
}
