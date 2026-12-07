import { isAllowedEmoteUrl, type BubbleEmote } from '@chatscene/shared';

export type TextSegment =
  | { kind: 'text'; text: string }
  | { kind: 'link'; url: string; display: string };

export interface YouTubeLinkInfo {
  id: string;
  startSec?: number;
  watchUrl: string;
}

export interface TweetLinkInfo {
  id: string;
  user: string;
  url: string;
}

export interface TelegramPostInfo {
  channel: string;
  postId: string;
  url: string;
}

export type ChatPreview =
  | { kind: 'youtube'; video: YouTubeLinkInfo }
  | { kind: 'tweet'; tweet: TweetLinkInfo }
  | { kind: 'telegram'; post: TelegramPostInfo }
  | { kind: 'image'; url: string }
  | { kind: 'probe'; url: string };

const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;
const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const TWEET_USER_RE = /^[A-Za-z0-9_]{1,32}$/;
const TWEET_ID_RE = /^\d{1,25}$/;
const TG_CHANNEL_RE = /^[A-Za-z][A-Za-z0-9_]{3,63}$/;
const TG_POST_ID_RE = /^\d{1,12}$/;
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|avif|bmp)$/i;

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

const TWEET_HOSTS = new Set([
  'x.com',
  'www.x.com',
  'mobile.x.com',
  'twitter.com',
  'www.twitter.com',
  'mobile.twitter.com',
  'fxtwitter.com',
  'www.fxtwitter.com',
  'vxtwitter.com',
  'www.vxtwitter.com',
  'fixupx.com',
  'www.fixupx.com',
  'fixvx.com',
  'www.fixvx.com',
  'twittpr.com',
]);

const TELEGRAM_HOSTS = new Set([
  't.me',
  'www.t.me',
  'telegram.me',
  'www.telegram.me',
  'telegram.dog',
  'www.telegram.dog',
]);

const DIRECT_IMAGE_HOSTS = new Set([
  'i.imgur.com',
  'i.redd.it',
  'preview.redd.it',
  'media.tenor.com',
  'c.tenor.com',
  'pbs.twimg.com',
  'images.unsplash.com',
]);

function countChars(s: string, ch: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === ch) n++;
  }
  return n;
}

function splitTrailingPunctuation(raw: string): { candidate: string; trailing: string } {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1]!;
    if (ch === '.' || ch === ',' || ch === '!' || ch === '?' || ch === ';' || ch === ':') {
      end--;
      continue;
    }
    if (ch === ')' && countChars(raw.slice(0, end), ')') > countChars(raw.slice(0, end), '(')) {
      end--;
      continue;
    }
    if (ch === ']' && countChars(raw.slice(0, end), ']') > countChars(raw.slice(0, end), '[')) {
      end--;
      continue;
    }
    if (ch === '}' && countChars(raw.slice(0, end), '}') > countChars(raw.slice(0, end), '{')) {
      end--;
      continue;
    }
    break;
  }
  return { candidate: raw.slice(0, end), trailing: raw.slice(end) };
}

function normalizeHttpUrl(raw: string): URL | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname || !u.hostname.includes('.')) return null;
    return u;
  } catch {
    return null;
  }
}

/** Разбивает обычный фрагмент текста (вне эмоутов) на текст и безопасные http/https ссылки. */
export function extractLinksFromText(text: string): TextSegment[] {
  if (!text) return [];
  const out: TextSegment[] = [];
  let cursor = 0;
  URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_RE.exec(text)) !== null) {
    const start = match.index;
    const raw = match[0]!;
    const { candidate } = splitTrailingPunctuation(raw);
    const parsed = candidate ? normalizeHttpUrl(candidate) : null;
    if (!parsed) continue;

    if (start > cursor) {
      out.push({ kind: 'text', text: text.slice(cursor, start) });
    }
    out.push({ kind: 'link', url: parsed.toString(), display: candidate });
    cursor = start + candidate.length;
  }
  if (cursor < text.length) {
    out.push({ kind: 'text', text: text.slice(cursor) });
  }
  return out;
}

function parseStartSeconds(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const s = raw.trim().toLowerCase();
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return n > 0 && n <= 86_400 ? n : undefined;
  }
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(s);
  if (!match || (!match[1] && !match[2] && !match[3])) return undefined;
  const total = Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
  return total > 0 && total <= 86_400 ? total : undefined;
}

/** Извлекает идентификатор YouTube-видео и время старта из ссылки, если она валидна. */
export function parseYouTubeLink(rawUrl: string): YouTubeLinkInfo | null {
  const u = normalizeHttpUrl(rawUrl);
  if (!u) return null;
  const host = u.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) return null;

  const parts = u.pathname.split('/').filter(Boolean);
  let id: string | null = null;
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    id = parts[0] ?? null;
  } else if (u.pathname === '/watch') {
    id = u.searchParams.get('v');
  } else if (parts[0] === 'shorts' || parts[0] === 'live' || parts[0] === 'embed' || parts[0] === 'v') {
    id = parts[1] ?? null;
  }

  if (!id || !YOUTUBE_ID_RE.test(id)) return null;
  const startSec = parseStartSeconds(u.searchParams.get('t') ?? u.searchParams.get('start'));
  const watchUrl = startSec
    ? `https://www.youtube.com/watch?v=${id}&t=${startSec}s`
    : `https://www.youtube.com/watch?v=${id}`;
  return startSec ? { id, startSec, watchUrl } : { id, watchUrl };
}

/** Извлекает данные твита X/Twitter из ссылки вида x.com/<user>/status/<id>. */
export function parseTweetLink(rawUrl: string): TweetLinkInfo | null {
  const u = normalizeHttpUrl(rawUrl);
  if (!u) return null;
  const host = u.hostname.toLowerCase();
  if (!TWEET_HOSTS.has(host)) return null;

  const parts = u.pathname.split('/').filter(Boolean);
  let user: string | null = null;
  let id: string | null = null;

  if (
    parts.length >= 4 &&
    parts[0]!.toLowerCase() === 'i' &&
    parts[1]!.toLowerCase() === 'web' &&
    (parts[2]!.toLowerCase() === 'status' || parts[2]!.toLowerCase() === 'statuses')
  ) {
    user = 'i';
    id = parts[3] ?? null;
  } else if (parts.length >= 3 && (parts[1]!.toLowerCase() === 'status' || parts[1]!.toLowerCase() === 'statuses')) {
    user = parts[0] ?? null;
    id = parts[2] ?? null;
  }

  if (!user || !id || !TWEET_USER_RE.test(user) || !TWEET_ID_RE.test(id)) return null;
  const url = user === 'i' ? `https://x.com/i/web/status/${id}` : `https://x.com/${user}/status/${id}`;
  return { id, user, url };
}

const TELEGRAM_RESERVED_PATHS = new Set([
  'c',
  's',
  'share',
  'iv',
  'addstickers',
  'addemoji',
  'addtheme',
  'joinchat',
  'proxy',
  'socks',
  'setlanguage',
  'bg',
]);

/** Извлекает данные публичного поста Telegram из ссылки вида t.me/<channel>/<postId> или t.me/s/<channel>/<postId>. */
export function parseTelegramPostLink(rawUrl: string): TelegramPostInfo | null {
  const u = normalizeHttpUrl(rawUrl);
  if (!u) return null;
  const host = u.hostname.toLowerCase();
  if (!TELEGRAM_HOSTS.has(host)) return null;

  const parts = u.pathname.split('/').filter(Boolean);
  let channel: string | null = null;
  let postId: string | null = null;

  if (parts.length >= 3 && parts[0]!.toLowerCase() === 's') {
    channel = parts[1] ?? null;
    postId = parts[2] ?? null;
  } else if (parts.length >= 2) {
    const first = parts[0]!.toLowerCase();
    if (!TELEGRAM_RESERVED_PATHS.has(first)) {
      channel = parts[0] ?? null;
      postId = parts[1] ?? null;
    }
  }

  if (!channel || !postId || !TG_CHANNEL_RE.test(channel) || !TG_POST_ID_RE.test(postId)) return null;
  return { channel, postId, url: `https://t.me/${channel}/${postId}` };
}

/** Проверяет, ведёт ли HTTPS-ссылка на изображение (не дублируя CDN эмоутов). */
export function parseImageLink(rawUrl: string): string | null {
  const u = normalizeHttpUrl(rawUrl);
  if (!u || u.protocol !== 'https:') return null;
  if (isAllowedEmoteUrl(rawUrl)) return null;

  const host = u.hostname.toLowerCase();
  const path = u.pathname;
  if (IMAGE_EXT_RE.test(path)) {
    return u.toString();
  }
  if (!DIRECT_IMAGE_HOSTS.has(host)) return null;

  if (host === 'pbs.twimg.com' && path.startsWith('/media/')) {
    const fmt = (u.searchParams.get('format') ?? '').toLowerCase();
    if (fmt === 'png' || fmt === 'jpg' || fmt === 'jpeg' || fmt === 'webp' || fmt === 'gif' || fmt === '') {
      return u.toString();
    }
  }
  if ((host === 'media.tenor.com' || host === 'c.tenor.com') && /\.(gif|png|webp|jpe?g)$/i.test(path)) {
    return u.toString();
  }
  if (host === 'preview.redd.it' || host === 'images.unsplash.com') {
    return u.toString();
  }
  return null;
}

/** Собирает уникальные превью картинок, YouTube-роликов, твитов и постов Telegram из сообщения. */
export function collectMessagePreviews(
  text: string,
  emotes?: readonly BubbleEmote[],
  maxPreviews = 2,
): ChatPreview[] {
  const cps = Array.from(text);
  const sortedEmotes = (emotes ?? [])
    .filter((e) => e.s >= 0 && e.l > 0 && e.s + e.l <= cps.length)
    .sort((a, b) => a.s - b.s);

  const plainChunks: string[] = [];
  let cursor = 0;
  for (const e of sortedEmotes) {
    if (e.s < cursor) continue;
    if (e.s > cursor) plainChunks.push(cps.slice(cursor, e.s).join(''));
    cursor = e.s + e.l;
  }
  if (cursor < cps.length) plainChunks.push(cps.slice(cursor).join(''));

  const out: ChatPreview[] = [];
  const seenYt = new Set<string>();
  const seenTweet = new Set<string>();
  const seenTg = new Set<string>();
  const seenImg = new Set<string>();

  for (const chunk of plainChunks) {
    for (const seg of extractLinksFromText(chunk)) {
      if (seg.kind !== 'link') continue;
      const yt = parseYouTubeLink(seg.url);
      if (yt) {
        if (!seenYt.has(yt.id)) {
          seenYt.add(yt.id);
          out.push({ kind: 'youtube', video: yt });
          if (out.length >= maxPreviews) return out;
        }
        continue;
      }
      const tweet = parseTweetLink(seg.url);
      if (tweet) {
        if (!seenTweet.has(tweet.id)) {
          seenTweet.add(tweet.id);
          out.push({ kind: 'tweet', tweet });
          if (out.length >= maxPreviews) return out;
        }
        continue;
      }
      const tg = parseTelegramPostLink(seg.url);
      if (tg) {
        const key = `${tg.channel.toLowerCase()}/${tg.postId}`;
        if (!seenTg.has(key)) {
          seenTg.add(key);
          out.push({ kind: 'telegram', post: tg });
          if (out.length >= maxPreviews) return out;
        }
        continue;
      }
      const imgUrl = parseImageLink(seg.url);
      if (imgUrl) {
        if (!seenImg.has(imgUrl)) {
          seenImg.add(imgUrl);
          out.push({ kind: 'image', url: imgUrl });
          if (out.length >= maxPreviews) return out;
        }
        continue;
      }
      let hostname = '';
      try {
        hostname = new URL(seg.url).hostname.toLowerCase();
      } catch {
        continue;
      }
      if (
        isAllowedEmoteUrl(seg.url) ||
        hostname === 'static-cdn.jtvnw.net' ||
        hostname === 'cdn.7tv.app' ||
        hostname === 'cdn.betterttv.net' ||
        YOUTUBE_HOSTS.has(hostname) ||
        TWEET_HOSTS.has(hostname) ||
        TELEGRAM_HOSTS.has(hostname)
      ) {
        continue;
      }
      if (!seenImg.has(seg.url)) {
        seenImg.add(seg.url);
        out.push({ kind: 'probe', url: seg.url });
        if (out.length >= maxPreviews) return out;
      }
    }
  }
  return out;
}
