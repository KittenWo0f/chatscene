import { isAllowedEmoteUrl, type ChatHistoryItem, type MeMessage } from '@chatscene/shared';
import { extractLinksFromText } from './linkPreview.js';

export type MentionSegment =
  | { kind: 'text'; text: string }
  | { kind: 'mention'; text: string; isSelf: boolean };

const MENTION_TOKEN_RE = /(^|[^\p{L}\p{N}_@])@([^\s@.,!?;:()[\]{}<>"']+)/gu;

function normalizeHandles(me: Pick<MeMessage, 'login' | 'name'> | null): Set<string> {
  const handles = new Set<string>();
  if (!me) return handles;
  const login = me.login.trim().toLowerCase();
  const name = me.name.trim().toLowerCase();
  if (login) handles.add(login);
  if (name) handles.add(name);
  return handles;
}

/**
 * Разбивает обычный текстовый фрагмент (уже без эмоутов и URL) на текст и @упоминания,
 * отмечая попадания в логин или отображаемое имя вошедшего пользователя.
 */
export function splitMentionsInText(
  text: string,
  me: Pick<MeMessage, 'login' | 'name'> | null,
): MentionSegment[] {
  if (!text) return [];
  const handles = normalizeHandles(me);
  if (handles.size === 0) return [{ kind: 'text', text }];

  const out: MentionSegment[] = [];
  let cursor = 0;
  MENTION_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MENTION_TOKEN_RE.exec(text)) !== null) {
    const prefix = m[1] ?? '';
    const token = m[2] ?? '';
    const atIndex = m.index + prefix.length;
    const endIndex = atIndex + 1 + token.length;
    const isSelf = handles.has(token.toLowerCase());
    if (!isSelf) continue;

    if (atIndex > cursor) {
      out.push({ kind: 'text', text: text.slice(cursor, atIndex) });
    }
    out.push({ kind: 'mention', text: text.slice(atIndex, endIndex), isSelf: true });
    cursor = endIndex;
  }
  if (cursor < text.length) {
    out.push({ kind: 'text', text: text.slice(cursor) });
  }
  return out;
}

/**
 * Проверяет, упомянут ли (через @ник или Twitch reply) вошедший пользователь в сообщении чата.
 * Эмоуты и URL-адреса исключаются из поиска @упоминаний.
 */
export function isUserMentionedInMessage(
  item: Pick<ChatHistoryItem, 'userId' | 'text' | 'emotes' | 'replyTo' | 'reply'>,
  me: Pick<MeMessage, 'userId' | 'login' | 'name'> | null,
): boolean {
  if (!me) return false;
  const handles = normalizeHandles(me);
  if (handles.size === 0) return false;

  if (item.userId !== me.userId) {
    if (item.replyTo && handles.has(item.replyTo.trim().toLowerCase())) {
      return true;
    }
    if (item.reply) {
      if (item.reply.userId && item.reply.userId === me.userId) return true;
      if (handles.has(item.reply.name.trim().toLowerCase())) return true;
    }
  }

  const cps = Array.from(item.text);
  const emotes = (item.emotes ?? [])
    .filter((e) => e.s >= 0 && e.l > 0 && e.s + e.l <= cps.length && isAllowedEmoteUrl(e.u))
    .sort((a, b) => a.s - b.s);

  const plainChunks: string[] = [];
  let cursor = 0;
  for (const e of emotes) {
    if (e.s < cursor) continue;
    if (e.s > cursor) plainChunks.push(cps.slice(cursor, e.s).join(''));
    cursor = e.s + e.l;
  }
  if (cursor < cps.length) plainChunks.push(cps.slice(cursor).join(''));

  for (const chunk of plainChunks) {
    for (const linkSeg of extractLinksFromText(chunk)) {
      if (linkSeg.kind !== 'text') continue;
      for (const seg of splitMentionsInText(linkSeg.text, me)) {
        if (seg.kind === 'mention' && seg.isSelf) return true;
      }
    }
  }
  return false;
}
