import { CanvasTextMetrics, Container, Graphics, Sprite, Text, TextStyle, Texture, type TextStyleOptions } from 'pixi.js';
import type { BubbleEmote } from '@chatscene/shared';
import { EMOTE_SIZE, MAX_EMOTE_W, loadEmote, resolvedEmoteWidths, type LoadedEmote } from './emotes.js';

const LINE_H = 22;
const MAX_VISIBLE_LINES = 3;

const BUBBLE_STYLE: TextStyleOptions = {
  fontFamily: 'system-ui, "Segoe UI", sans-serif',
  fontSize: 13,
  fill: 0x15171c,
  align: 'center',
};

type Piece =
  | { kind: 'word'; text: string; w: number }
  | { kind: 'emote'; url: string; w: number }
  | { kind: 'space'; w: number };

/** Разбивает текст облачка на слова, пробелы и эмоуты (позиции эмоутов — в кодпоинтах). */
function toPieces(text: string, emotes: readonly BubbleEmote[]): Piece[] {
  const cps = Array.from(text);
  const pieces: Piece[] = [];
  const byStart = new Map(emotes.map((e) => [e.s, e]));
  const style = new TextStyle(BUBBLE_STYLE);
  const spaceW = CanvasTextMetrics.measureText(' ', style).width;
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
      pieces.push({ kind: 'word', text: word, w: CanvasTextMetrics.measureText(word, style).width });
      i = j;
    }
  }
  return pieces;
}

/**
 * Облачко речи: пользовательский текст рисуется как Text на canvas, эмоуты — спрайты.
 * Широкие эмоуты сохраняют пропорции; длинные сообщения компактно прокручиваются внутри облачка.
 */
export class BubbleView {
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

    const style = new TextStyle(BUBBLE_STYLE);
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
      if (line.w + p.w > MAX_EMOTE_W && line.pieces.length > 0) {
        while (line.pieces.at(-1)?.kind === 'space') line.w -= line.pieces.pop()!.w;
        line = { pieces: [], w: 0 };
        lines.push(line);
      }
      if (p.kind === 'word' && p.w > MAX_EMOTE_W) {
        let chunk = '';
        for (const ch of Array.from(p.text)) {
          const w = CanvasTextMetrics.measureText(chunk + ch, style).width;
          if (w > MAX_EMOTE_W && chunk) {
            line.pieces.push({ kind: 'word', text: chunk, w: CanvasTextMetrics.measureText(chunk, style).width });
            line.w = MAX_EMOTE_W;
            line = { pieces: [], w: 0 };
            lines.push(line);
            chunk = ch;
          } else chunk += ch;
        }
        const w = CanvasTextMetrics.measureText(chunk, style).width;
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
            const k = Math.min(EMOTE_SIZE / first.height, MAX_EMOTE_W / first.width);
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
