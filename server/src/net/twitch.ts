import { isHexColor, isValidBadgeId, isValidBadgeVersion, twitchEmoteUrl, type ChatBadge, type ChatRole } from '@chatscene/shared';
import { ChatClient } from '@twurple/chat';
import type { EmoteRange } from '../sim/bubbles.js';

export interface IncomingChat {
  messageId?: string;
  userId: string;
  login: string;
  displayName: string;
  text: string;
  replyToId?: string | null;
  replyToUserId?: string | null;
  replyToLogin: string | null;
  replyToName?: string | null;
  replyToText?: string | null;
  /** Эмоуты Twitch из IRC-тегов (если включены). */
  emotes: EmoteRange[];
  /** Id канала (room-id) — нужен для эмоутов 7TV/BTTV. */
  channelId: string | null;
  /** Цвет ника с Twitch (#rrggbb), если задан. */
  color?: string;
  /** Роль пользователя на канале (стример, модератор, VIP). */
  role: ChatRole | null;
  /** Беджи пользователя из IRC-тегов Twitch. */
  badges: ChatBadge[];
}

/** Разбор тега badges: Map<id, version> → упорядоченный список беджей. */
export function parseUserBadges(badges: ReadonlyMap<string, string>): ChatBadge[] {
  const out: ChatBadge[] = [];
  for (const [id, version] of badges) {
    if (!isValidBadgeId(id) || !isValidBadgeVersion(version)) continue;
    out.push({ id, version });
    if (out.length >= 16) break;
  }
  return out;
}

/** Разбор тега emotes: Map<id, ['0-4', ...]> → диапазоны с URL; некорректные пропускаются. */
export function parseEmoteOffsets(offsets: ReadonlyMap<string, readonly string[]>): EmoteRange[] {
  const out: EmoteRange[] = [];
  for (const [id, list] of offsets) {
    const url = twitchEmoteUrl(id);
    if (!url) continue;
    for (const item of list) {
      const m = /^(\d+)-(\d+)$/.exec(item);
      if (m) out.push({ start: Number(m[1]), end: Number(m[2]), url });
    }
  }
  return out;
}

/**
 * Анонимное чтение чата по IRC (justinfan-логин, токен не нужен).
 * Возвращает функцию остановки.
 */
export async function startChatReader(channel: string, onMessage: (m: IncomingChat) => void, withEmotes = true): Promise<() => void> {
  const client = new ChatClient({ channels: [channel] });
  client.onMessage((_channel, user, text, msg) => {
    const userId = msg.userInfo.userId;
    if (!userId) return;
    const rawColor = msg.userInfo.color;
    const role: ChatRole | null = msg.userInfo.isBroadcaster
      ? 'broadcaster'
      : msg.userInfo.isMod
        ? 'mod'
        : msg.userInfo.isVip
          ? 'vip'
          : null;
    void Promise.resolve(
      onMessage({
        messageId: msg.id,
        userId,
        login: user,
        displayName: msg.userInfo.displayName || user,
        text,
        replyToId: msg.parentMessageId ?? null,
        replyToUserId: msg.parentMessageUserId ?? null,
        replyToLogin: msg.parentMessageUserName ?? null,
        replyToName: msg.parentMessageUserDisplayName ?? msg.parentMessageUserName ?? null,
        replyToText: msg.parentMessageText ?? null,
        emotes: withEmotes ? parseEmoteOffsets(msg.emoteOffsets) : [],
        channelId: msg.channelId ?? null,
        role,
        badges: parseUserBadges(msg.userInfo.badges),
        ...(isHexColor(rawColor) ? { color: rawColor } : {}),
      }),
    ).catch((err: unknown) => console.warn('[twitch] ошибка обработки сообщения:', err instanceof Error ? err.message : err));
  });
  client.onConnect(() => console.log(`[twitch] подключено к #${channel} (анонимно)`));
  client.onDisconnect((manually, reason) => {
    if (!manually) console.warn('[twitch] отключено:', reason?.message ?? 'неизвестно');
  });
  client.connect();
  return () => client.quit();
}
