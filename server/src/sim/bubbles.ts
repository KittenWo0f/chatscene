import { isAllowedEmoteUrl, type BubbleEmote } from '@chatscene/shared';

export interface BubbleDurationConfig {
  base_sec: number;
  per_char_ms: number;
  max_sec: number;
}

/** Убирает управляющие символы, схлопывает пробелы; при положительном maxChars обрезает по лимиту (по кодпоинтам). */
export function sanitizeBubbleText(text: string, maxChars?: number): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  if (maxChars === undefined || maxChars <= 0) return cleaned;
  const chars = Array.from(cleaned);
  if (chars.length <= maxChars) return cleaned;
  return chars.slice(0, Math.max(1, maxChars - 1)).join('').trimEnd() + '…';
}

/** Длительность показа облачка (мс) в зависимости от длины текста. */
export function bubbleDurationMs(text: string, cfg: BubbleDurationConfig): number {
  const len = Array.from(text).length;
  const ms = cfg.base_sec * 1000 + len * cfg.per_char_ms;
  return Math.min(ms, cfg.max_sec * 1000);
}

/** Диапазон эмоута в исходном тексте: кодпоинты, end включительно. */
export interface EmoteRange {
  start: number;
  end: number;
  url: string;
}

export interface BuiltBubble {
  text: string;
  emotes: BubbleEmote[];
}

export interface BuiltBubbleDetails extends BuiltBubble {
  emoteTokens: string[];
}

const CONTROL_OR_SPACE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\s]/;

/**
 * Строит текст облачка, позиции эмоутов и список распознанных токенов эмоутов (для анимаций).
 */
export function buildBubbleDetails(
  text: string,
  ranges: readonly EmoteRange[],
  maxChars?: number,
  words?: ReadonlyMap<string, string>,
): BuiltBubbleDetails {
  const cps = Array.from(text);
  const n = cps.length;
  const clean: EmoteRange[] = [];
  let last = -1;
  const valid = ranges
    .filter((r) => Number.isInteger(r.start) && Number.isInteger(r.end) && r.start >= 0 && r.end >= r.start && r.end < n && isAllowedEmoteUrl(r.url))
    .sort((a, b) => a.start - b.start);
  for (const r of valid) {
    if (r.start > last) {
      clean.push(r);
      last = r.end;
    }
  }

  if (words && words.size > 0) {
    let i = 0;
    while (i < n) {
      if (CONTROL_OR_SPACE.test(cps[i]!)) {
        i++;
        continue;
      }
      let j = i;
      while (j < n && !CONTROL_OR_SPACE.test(cps[j]!)) j++;
      const url = words.get(cps.slice(i, j).join(''));
      if (url && isAllowedEmoteUrl(url) && !clean.some((r) => r.start < j && r.end >= i)) clean.push({ start: i, end: j - 1, url });
      i = j;
    }
    clean.sort((a, b) => a.start - b.start);
  }

  const emoteTokens = clean.map((r) => cps.slice(r.start, r.end + 1).join('').trim()).filter(Boolean);

  const out: string[] = [];
  const emotes: BubbleEmote[] = [];
  let ri = 0;
  let i = 0;
  while (i < n) {
    const r = clean[ri];
    if (r && r.start === i) {
      emotes.push({ s: out.length, l: r.end - r.start + 1, u: r.url });
      for (let k = i; k <= r.end; k++) out.push(CONTROL_OR_SPACE.test(cps[k]!) ? ' ' : cps[k]!);
      i = r.end + 1;
      ri++;
      continue;
    }
    const ch = cps[i]!;
    if (CONTROL_OR_SPACE.test(ch)) {
      if (out.length > 0 && out[out.length - 1] !== ' ') out.push(' ');
    } else {
      out.push(ch);
    }
    i++;
  }
  while (out.length > 0 && out[out.length - 1] === ' ') out.pop();

  if (maxChars === undefined || maxChars <= 0 || out.length <= maxChars) return { text: out.join(''), emotes, emoteTokens };
  let cut = Math.max(1, maxChars - 1);
  for (const e of emotes) if (e.s < cut && e.s + e.l > cut) cut = e.s;
  const kept = emotes.filter((e) => e.s + e.l <= cut);
  return { text: out.slice(0, cut).join('').trimEnd() + '…', emotes: kept, emoteTokens };
}

/**
 * Строит текст облачка и позиции эмоутов: чистит текст (как sanitizeBubbleText), пересчитывая позиции,
 * находит сторонние эмоуты по словам (`words`: имя → URL) и при положительном maxChars обрезает по лимиту, не разрезая эмоут.
 * Некорректные и пересекающиеся диапазоны, а также URL вне списка разрешённых хостов отбрасываются.
 */
export function buildBubble(
  text: string,
  ranges: readonly EmoteRange[],
  maxChars?: number,
  words?: ReadonlyMap<string, string>,
): BuiltBubble {
  const { text: builtText, emotes } = buildBubbleDetails(text, ranges, maxChars, words);
  return { text: builtText, emotes };
}
