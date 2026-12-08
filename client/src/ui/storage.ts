import type { ChatRole } from '@chatscene/shared';

export const ROLE_LABELS: Record<ChatRole, string> = {
  broadcaster: 'Стример',
  mod: 'Модератор',
  vip: 'VIP',
};

export const CHAT_OPEN_STORAGE_KEY = 'chatscene:chatOpen';
export const CHAT_WIDTH_STORAGE_KEY = 'chatscene:chatWidth';
export const CHAT_HEIGHT_STORAGE_KEY = 'chatscene:chatHeight';
export const PREVIEW_MAX_STORAGE_KEY = 'chatscene:previewMaxPx';
export const DEFAULT_PREVIEW_MAX_PX = 300;
export const MIN_PREVIEW_MAX_PX = 140;
export const MAX_PREVIEW_MAX_PX = 640;
export const PREVIEW_PRESETS = [200, 300, 420, 560] as const;
export const MAX_CLIENT_CHAT = 150;

export function readInitialChatOpen(): boolean {
  try {
    const raw = window.localStorage.getItem(CHAT_OPEN_STORAGE_KEY);
    if (raw === '0') return false;
    if (raw === '1') return true;
  } catch {
    /* ignore storage restrictions */
  }
  return true;
}

export function saveChatOpen(open: boolean): void {
  try {
    window.localStorage.setItem(CHAT_OPEN_STORAGE_KEY, open ? '1' : '0');
  } catch {
    /* ignore storage restrictions */
  }
}

export function readStoredNumber(key: string): number | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export function writeStoredNumber(key: string, value: number | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, String(Math.round(value)));
  } catch {
    /* ignore storage restrictions */
  }
}

export function isPortraitChatLayout(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(orientation: portrait), (max-width: 640px)').matches;
}

export function clampChatWidth(w: number): number {
  const maxW = Math.max(240, Math.min(640, window.innerWidth - 280));
  return Math.round(Math.max(240, Math.min(maxW, w)));
}

export function clampChatHeight(h: number): number {
  const maxH = Math.max(180, window.innerHeight - 150);
  return Math.round(Math.max(180, Math.min(maxH, h)));
}

export function clampPreviewMaxPx(px: number): number {
  return Math.round(Math.max(MIN_PREVIEW_MAX_PX, Math.min(MAX_PREVIEW_MAX_PX, px)));
}

export interface EmojiChoice {
  char: string;
  label: string;
  keywords: string;
}

export const BUILTIN_EMOJIS: readonly EmojiChoice[] = [
  { char: '😀', label: 'smile', keywords: 'улыбка радость smile grin' },
  { char: '😂', label: 'joy', keywords: 'смех слезы lol kekw laugh joy' },
  { char: '🤣', label: 'rofl', keywords: 'ржу смех rofl lmao' },
  { char: '😊', label: 'blush', keywords: 'мило смущение blush cute' },
  { char: '😍', label: 'heart_eyes', keywords: 'любовь восторг love heart' },
  { char: '🥰', label: 'hearts', keywords: 'сердечки любовь love' },
  { char: '🥳', label: 'party', keywords: 'праздник вечеринка party' },
  { char: '😎', label: 'cool', keywords: 'круто очки cool ez' },
  { char: '🤔', label: 'think', keywords: 'думаю hmm think' },
  { char: '😮', label: 'wow', keywords: 'ого шок удивление wow pog' },
  { char: '😢', label: 'cry', keywords: 'грусть плачу sad cry' },
  { char: '😭', label: 'sob', keywords: 'рыдаю слезы sob biblethump' },
  { char: '😡', label: 'angry', keywords: 'злость гнев angry mad rage' },
  { char: '👍', label: 'like', keywords: 'лайк класс ок thumbsup' },
  { char: '👎', label: 'dislike', keywords: 'дизлайк плохо thumbsdown' },
  { char: '👏', label: 'clap', keywords: 'хлопки аплодисменты clap gg' },
  { char: '🙏', label: 'pray', keywords: 'пожалуйста спасибо молюсь pray' },
  { char: '🔥', label: 'fire', keywords: 'огонь топ жара fire lit' },
  { char: '❤️', label: 'heart', keywords: 'сердце любовь heart' },
  { char: '✨', label: 'sparkles', keywords: 'искры блеск магия sparkles' },
  { char: '❄️', label: 'snowflake', keywords: 'снег снежинка зима snow winter' },
  { char: '⛄', label: 'snowman', keywords: 'снеговик зима snowman' },
  { char: '🎉', label: 'tada', keywords: 'салют поздравляю ура tada gz' },
  { char: '👀', label: 'eyes', keywords: 'глаза смотрю палю eyes' },
  { char: '💀', label: 'skull', keywords: 'череп умер смешно skull rip' },
  { char: '🤡', label: 'clown', keywords: 'клоун clown' },
  { char: '🫡', label: 'salute', keywords: 'честь салют уважение salute o7' },
  { char: '🤝', label: 'handshake', keywords: 'рукопожатие договорились deal gg' },
  { char: '✌️', label: 'peace', keywords: 'привет мир победа peace' },
  { char: '💯', label: '100', keywords: 'сотка точно база 100' },
  { char: '⭐', label: 'star', keywords: 'звезда star' },
  { char: '⚡', label: 'zap', keywords: 'молния энергия zap' },
  { char: '🍕', label: 'pizza', keywords: 'пицца еда pizza' },
  { char: '☕', label: 'coffee', keywords: 'кофе чай coffee tea' },
  { char: '🎮', label: 'game', keywords: 'игра геймпад game' },
  { char: '👑', label: 'crown', keywords: 'корона стример король crown' },
  { char: '💎', label: 'gem', keywords: 'алмаз вип gem vip diamond' },
];
