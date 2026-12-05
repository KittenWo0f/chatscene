/** Эмоуты в облачках: разрешённые CDN и построение URL. Клиент повторно проверяет адреса. */

/** Хосты, с которых клиент согласен загружать картинки эмоутов. */
export const EMOTE_HOSTS: readonly string[] = ['static-cdn.jtvnw.net', 'cdn.7tv.app', 'cdn.betterttv.net'];

/** Эмоут внутри текста облачка: позиция в кодпоинтах, длина и URL картинки. */
export interface BubbleEmote {
  s: number;
  l: number;
  u: string;
}

export function isAllowedEmoteUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && EMOTE_HOSTS.includes(u.hostname);
  } catch {
    return false;
  }
}

export function twitchEmoteUrl(id: string): string | null {
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/1.0` : null;
}

export function sevenTvEmoteUrl(id: string): string | null {
  return /^[A-Za-z0-9]{1,40}$/.test(id) ? `https://cdn.7tv.app/emote/${id}/1x.webp` : null;
}

export function bttvEmoteUrl(id: string): string | null {
  return /^[A-Za-z0-9]{1,40}$/.test(id) ? `https://cdn.betterttv.net/emote/${id}/1x.webp` : null;
}
