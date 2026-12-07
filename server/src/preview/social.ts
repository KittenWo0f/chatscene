import type { IncomingMessage, ServerResponse } from 'node:http';

export const TWEET_USER_RE = /^[A-Za-z0-9_]{1,32}$/;
export const TWEET_ID_RE = /^\d{1,25}$/;
export const TG_CHANNEL_RE = /^[A-Za-z][A-Za-z0-9_]{3,63}$/;
export const TG_POST_ID_RE = /^\d{1,12}$/;

export interface TweetMeta {
  id: string;
  authorName: string;
  authorHandle: string;
  authorAvatar?: string;
  text: string;
  createdAt?: string;
  images: string[];
  hasVideo?: boolean;
  replies?: number;
  retweets?: number;
  likes?: number;
  quote?: {
    authorName: string;
    authorHandle: string;
    text: string;
  };
}

export interface TelegramMeta {
  channel: string;
  postId: string;
  authorName: string;
  authorAvatar?: string;
  text: string;
  createdAt?: string;
  views?: string;
  images: string[];
  hasVideo?: boolean;
}

export interface SocialMetaOptions {
  fetchFn?: typeof fetch;
  ttlMs?: number;
  maxEntries?: number;
}

const DEFAULT_TTL_MS = 1_800_000;
const DEFAULT_MAX_ENTRIES = 300;
const MAX_HTML_BYTES = 512 * 1024;
const REQUEST_TIMEOUT_MS = 4_500;

function sendCors(res: ServerResponse): void {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-methods', 'GET, HEAD, OPTIONS');
}

function sendJson(res: ServerResponse, status: number, payload: unknown, cacheControl?: string): void {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const headers: Record<string, string | number> = {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'x-content-type-options': 'nosniff',
  };
  if (cacheControl) headers['cache-control'] = cacheControl;
  res.writeHead(status, headers);
  res.end(body);
}

function safeHttpsUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:') return undefined;
    return u.toString();
  } catch {
    return undefined;
  }
}

export function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (full, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower === 'amp') return '&';
    if (lower === 'lt') return '<';
    if (lower === 'gt') return '>';
    if (lower === 'quot') return '"';
    if (lower === 'apos') return "'";
    if (lower === 'nbsp') return ' ';
    if (lower.startsWith('#x')) {
      const cp = Number.parseInt(lower.slice(2), 16);
      return Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    if (lower.startsWith('#')) {
      const cp = Number.parseInt(lower.slice(1), 10);
      return Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    return full;
  });
}

function htmlToPlainText(html: string): string {
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|blockquote|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeHtmlEntities(withBreaks)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function readTextBounded(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return await res.text();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      const take = Math.min(value.byteLength, maxBytes - total);
      chunks.push(take === value.byteLength ? value : value.subarray(0, take));
      total += take;
      if (total >= maxBytes) break;
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf8');
}

function extractBalancedDivByClass(html: string, classToken: string): string | null {
  const openRe = new RegExp(`<div\\b[^>]*\\bclass=["'][^"']*\\b${classToken}\\b[^"']*["'][^>]*>`, 'i');
  const m = openRe.exec(html);
  if (!m || m.index === undefined) return null;
  const contentStart = m.index + m[0].length;
  const tagRe = /<\/?div\b[^>]*>/gi;
  tagRe.lastIndex = contentStart;
  let depth = 1;
  let tag: RegExpExecArray | null;
  while ((tag = tagRe.exec(html)) !== null) {
    if (tag[0].startsWith('</')) {
      depth--;
      if (depth === 0) {
        return html.slice(contentStart, tag.index);
      }
    } else if (!tag[0].endsWith('/>')) {
      depth++;
    }
  }
  return null;
}

interface FxTweetPayload {
  code?: unknown;
  tweet?: {
    id?: unknown;
    text?: unknown;
    created_at?: unknown;
    created_timestamp?: unknown;
    replies?: unknown;
    retweets?: unknown;
    likes?: unknown;
    author?: {
      name?: unknown;
      screen_name?: unknown;
      avatar_url?: unknown;
    };
    media?: {
      photos?: Array<{ url?: unknown }>;
      videos?: Array<{ thumbnail_url?: unknown }>;
      all?: Array<{ type?: unknown; url?: unknown; thumbnail_url?: unknown }>;
    };
    quote?: {
      text?: unknown;
      author?: {
        name?: unknown;
        screen_name?: unknown;
      };
    };
  };
}

function parseFxTweet(raw: FxTweetPayload, fallbackUser: string, id: string): TweetMeta | null {
  const t = raw.tweet;
  if (!t || typeof t !== 'object') return null;

  const authorName = typeof t.author?.name === 'string' ? t.author.name.trim().slice(0, 100) : '';
  const authorHandleRaw = typeof t.author?.screen_name === 'string' ? t.author.screen_name.trim().replace(/^@/, '') : '';
  const authorHandle = authorHandleRaw || (fallbackUser !== 'i' ? fallbackUser : '');
  const text = typeof t.text === 'string' ? t.text.trim().slice(0, 2000) : '';

  const images: string[] = [];
  const seenImg = new Set<string>();
  const addImg = (u: unknown): void => {
    const safe = safeHttpsUrl(u);
    if (safe && !seenImg.has(safe) && images.length < 4) {
      seenImg.add(safe);
      images.push(safe);
    }
  };

  if (Array.isArray(t.media?.photos)) {
    for (const p of t.media.photos) addImg(p?.url);
  }
  let hasVideo = false;
  if (Array.isArray(t.media?.videos) && t.media.videos.length > 0) {
    hasVideo = true;
    for (const v of t.media.videos) addImg(v?.thumbnail_url);
  }
  if (Array.isArray(t.media?.all)) {
    for (const item of t.media.all) {
      if (item?.type === 'video' || item?.type === 'gif') {
        hasVideo = true;
        addImg(item.thumbnail_url);
      } else if (item?.type === 'photo') {
        addImg(item.url);
      }
    }
  }

  if (!text && images.length === 0) return null;

  let createdAt: string | undefined;
  if (typeof t.created_timestamp === 'number' && Number.isFinite(t.created_timestamp)) {
    createdAt = new Date(t.created_timestamp * 1000).toISOString();
  } else if (typeof t.created_at === 'string' && t.created_at.trim()) {
    const parsedDate = Date.parse(t.created_at);
    createdAt = Number.isFinite(parsedDate) ? new Date(parsedDate).toISOString() : t.created_at.trim().slice(0, 64);
  }

  let quote: TweetMeta['quote'];
  if (t.quote && typeof t.quote.text === 'string' && t.quote.text.trim()) {
    quote = {
      authorName: typeof t.quote.author?.name === 'string' ? t.quote.author.name.trim().slice(0, 80) : '',
      authorHandle:
        typeof t.quote.author?.screen_name === 'string' ? t.quote.author.screen_name.trim().replace(/^@/, '').slice(0, 40) : '',
      text: t.quote.text.trim().slice(0, 500),
    };
  }

  const authorAvatar = safeHttpsUrl(t.author?.avatar_url);
  return {
    id,
    authorName: authorName || (authorHandle ? `@${authorHandle}` : 'X'),
    authorHandle,
    ...(authorAvatar ? { authorAvatar } : {}),
    text,
    ...(createdAt ? { createdAt } : {}),
    images,
    ...(hasVideo ? { hasVideo: true } : {}),
    ...(typeof t.replies === 'number' ? { replies: t.replies } : {}),
    ...(typeof t.retweets === 'number' ? { retweets: t.retweets } : {}),
    ...(typeof t.likes === 'number' ? { likes: t.likes } : {}),
    ...(quote ? { quote } : {}),
  };
}

function parseTwitterOembed(raw: { author_name?: unknown; author_url?: unknown; html?: unknown }, fallbackUser: string, id: string): TweetMeta | null {
  const html = typeof raw.html === 'string' ? raw.html : '';
  const pMatch = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(html);
  const text = pMatch ? htmlToPlainText(pMatch[1]!).slice(0, 2000) : '';
  if (!text) return null;

  const authorName = typeof raw.author_name === 'string' ? raw.author_name.trim().slice(0, 100) : '';
  let authorHandle = fallbackUser !== 'i' ? fallbackUser : '';
  if (typeof raw.author_url === 'string') {
    const m = /^https?:\/\/(?:www\.)?(?:twitter\.com|x\.com)\/([A-Za-z0-9_]{1,32})\/?$/i.exec(raw.author_url.trim());
    if (m?.[1]) authorHandle = m[1];
  }

  return {
    id,
    authorName: authorName || (authorHandle ? `@${authorHandle}` : 'X'),
    authorHandle,
    text,
    images: [],
  };
}

/** Прокси-эндпоинт `/tweet-meta?u=<user>&id=<id>` для получения текста, автора и медиа публичных твитов. */
export function createTweetMetaHandler(
  opts: SocialMetaOptions = {},
): (req: IncomingMessage, res: ServerResponse) => boolean {
  const fetchFn = opts.fetchFn ?? fetch;
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  const maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const cache = new Map<string, { data: TweetMeta; expiresAt: number }>();
  const inflight = new Map<string, Promise<TweetMeta | null>>();

  const fetchTweet = async (user: string, id: string): Promise<TweetMeta | null> => {
    const pathSegment = user === 'i' ? `i/status/${id}` : `${user}/status/${id}`;
    try {
      const fxUrl = `https://api.fxtwitter.com/${pathSegment}`;
      const res = await fetchFn(fxUrl, {
        headers: { accept: 'application/json', 'user-agent': 'ChatScenePreview/1.0' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (res.ok) {
        const json = (await res.json()) as FxTweetPayload;
        const parsed = parseFxTweet(json, user, id);
        if (parsed) return parsed;
      }
    } catch {
      /* fallback to publish.twitter.com oEmbed */
    }

    try {
      const canonical = user === 'i' ? `https://x.com/i/web/status/${id}` : `https://x.com/${user}/status/${id}`;
      const oembedUrl = `https://publish.twitter.com/oembed?url=${encodeURIComponent(canonical)}&omit_script=1`;
      const res = await fetchFn(oembedUrl, {
        headers: { accept: 'application/json', 'user-agent': 'ChatScenePreview/1.0' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (res.ok) {
        const json = (await res.json()) as { author_name?: unknown; author_url?: unknown; html?: unknown };
        const parsed = parseTwitterOembed(json, user, id);
        if (parsed) return parsed;
      }
    } catch {
      /* unavailable */
    }

    return null;
  };

  return (req, res) => {
    const parsed = new URL(req.url ?? '/', 'http://localhost');
    if (parsed.pathname !== '/tweet-meta') return false;

    sendCors(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return true;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return true;
    }

    const user = parsed.searchParams.get('u')?.trim() ?? '';
    const id = parsed.searchParams.get('id')?.trim() ?? '';
    if (!TWEET_USER_RE.test(user) || !TWEET_ID_RE.test(id)) {
      sendJson(res, 400, { error: 'bad tweet params' });
      return true;
    }

    const now = Date.now();
    const hit = cache.get(id);
    if (hit && hit.expiresAt > now) {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'public, max-age=1800',
          'x-content-type-options': 'nosniff',
        }).end();
      } else {
        sendJson(res, 200, hit.data, 'public, max-age=1800');
      }
      return true;
    }

    let p = inflight.get(id);
    if (!p) {
      p = fetchTweet(user, id).finally(() => {
        inflight.delete(id);
      });
      inflight.set(id, p);
    }

    void p
      .then((meta) => {
        if (!meta) {
          sendJson(res, 404, { error: 'unavailable' });
          return;
        }
        if (cache.size >= maxEntries) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(id, { data: meta, expiresAt: Date.now() + ttlMs });

        if (req.method === 'HEAD') {
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'public, max-age=1800',
            'x-content-type-options': 'nosniff',
          }).end();
        } else {
          sendJson(res, 200, meta, 'public, max-age=1800');
        }
      })
      .catch(() => {
        if (!res.headersSent) sendJson(res, 502, { error: 'upstream failed' });
        else res.end();
      });

    return true;
  };
}

export function parseTelegramEmbedHtml(html: string, channel: string, postId: string): TelegramMeta | null {
  if (/class=["'][^"']*\btgme_widget_message_error\b/i.test(html)) {
    return null;
  }
  if (!/class=["'][^"']*\btgme_widget_message\b/i.test(html)) {
    return null;
  }

  let authorName = '';
  const ownerMatch = /<a\b[^>]*class=["'][^"']*\btgme_widget_message_owner_name\b[^"']*["'][^>]*>([\s\S]*?)<\/a>/i.exec(html);
  if (ownerMatch?.[1]) {
    authorName = htmlToPlainText(ownerMatch[1]).slice(0, 100);
  }
  if (!authorName) {
    const ogTitle = /<meta\b[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i.exec(html);
    if (ogTitle?.[1]) authorName = decodeHtmlEntities(ogTitle[1]).trim().slice(0, 100);
  }

  let authorAvatar: string | undefined;
  const avatarBlock = /class=["'][^"']*\btgme_widget_message_user_photo\b[\s\S]{0,400}?<img\b[^>]*\bsrc=["']([^"']+)["']/i.exec(html);
  if (avatarBlock?.[1]) {
    authorAvatar = safeHttpsUrl(decodeHtmlEntities(avatarBlock[1]));
  }

  const rawTextHtml = extractBalancedDivByClass(html, 'tgme_widget_message_text');
  let text = rawTextHtml ? htmlToPlainText(rawTextHtml).slice(0, 2000) : '';

  const images: string[] = [];
  const seenImg = new Set<string>();
  const addImg = (rawUrl: string): void => {
    const safe = safeHttpsUrl(decodeHtmlEntities(rawUrl));
    if (safe && !seenImg.has(safe) && images.length < 4) {
      seenImg.add(safe);
      images.push(safe);
    }
  };

  const photoRe = /class=["'][^"']*\btgme_widget_message_photo_wrap\b[^"']*["'][^>]*style=["'][^"']*background-image:\s*url\((['"]?)(https:\/\/[^)'"]+)\1\)/gi;
  let pm: RegExpExecArray | null;
  while ((pm = photoRe.exec(html)) !== null) {
    if (pm[2]) addImg(pm[2]);
  }

  const hasVideo =
    /\btgme_widget_message_video_(?:player|wrap)\b/i.test(html) ||
    /\btgme_widget_message_roundvideo_player\b/i.test(html) ||
    /<video\b/i.test(html);

  const videoThumbRe =
    /class=["'][^"']*\btgme_widget_message_(?:video|roundvideo)_thumb\b[^"']*["'][^>]*style=["'][^"']*background-image:\s*url\((['"]?)(https:\/\/[^)'"]+)\1\)/gi;
  while ((pm = videoThumbRe.exec(html)) !== null) {
    if (pm[2]) addImg(pm[2]);
  }

  if (images.length === 0) {
    const posterRe = /<video\b[^>]*\bposter=["'](https:\/\/[^"']+)["']/gi;
    while ((pm = posterRe.exec(html)) !== null) {
      if (pm[1]) addImg(pm[1]);
    }
  }

  if (!text && images.length === 0 && !hasVideo) {
    const docMatch = extractBalancedDivByClass(html, 'tgme_widget_message_document_title');
    const docTitle = docMatch ? htmlToPlainText(docMatch).slice(0, 120) : '';
    if (docTitle) {
      text = `Файл: ${docTitle}`;
    } else {
      return null;
    }
  }

  let createdAt: string | undefined;
  const timeMatch = /<time\b[^>]*\bdatetime=["']([^"']+)["']/i.exec(html);
  if (timeMatch?.[1]) {
    const rawDate = timeMatch[1].trim();
    const parsedDate = Date.parse(rawDate);
    createdAt = Number.isFinite(parsedDate) ? new Date(parsedDate).toISOString() : rawDate.slice(0, 64);
  }

  let views: string | undefined;
  const viewsMatch = /<span\b[^>]*class=["'][^"']*\btgme_widget_message_views\b[^"']*["'][^>]*>([^<]+)<\/span>/i.exec(html);
  if (viewsMatch?.[1]) {
    views = decodeHtmlEntities(viewsMatch[1]).trim().slice(0, 24);
  }

  return {
    channel,
    postId,
    authorName: authorName || channel,
    ...(authorAvatar ? { authorAvatar } : {}),
    text,
    ...(createdAt ? { createdAt } : {}),
    ...(views ? { views } : {}),
    images,
    ...(hasVideo ? { hasVideo: true } : {}),
  };
}

/** Прокси-эндпоинт `/tg-meta?c=<channel>&p=<postId>` для получения содержимого публичного поста Telegram. */
export function createTelegramMetaHandler(
  opts: SocialMetaOptions = {},
): (req: IncomingMessage, res: ServerResponse) => boolean {
  const fetchFn = opts.fetchFn ?? fetch;
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  const maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const cache = new Map<string, { data: TelegramMeta; expiresAt: number }>();
  const inflight = new Map<string, Promise<TelegramMeta | null>>();

  const fetchTelegramPost = async (channel: string, postId: string): Promise<TelegramMeta | null> => {
    try {
      const embedUrl = `https://t.me/${encodeURIComponent(channel)}/${encodeURIComponent(postId)}?embed=1&mode=tme`;
      const res = await fetchFn(embedUrl, {
        headers: {
          accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
          'user-agent': 'Mozilla/5.0 (compatible; ChatScenePreview/1.0)',
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) return null;
      const html = await readTextBounded(res, MAX_HTML_BYTES);
      return parseTelegramEmbedHtml(html, channel, postId);
    } catch {
      return null;
    }
  };

  return (req, res) => {
    const parsed = new URL(req.url ?? '/', 'http://localhost');
    if (parsed.pathname !== '/tg-meta') return false;

    sendCors(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return true;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return true;
    }

    const channel = parsed.searchParams.get('c')?.trim() ?? '';
    const postId = parsed.searchParams.get('p')?.trim() ?? '';
    if (!TG_CHANNEL_RE.test(channel) || !TG_POST_ID_RE.test(postId)) {
      sendJson(res, 400, { error: 'bad telegram params' });
      return true;
    }

    const key = `${channel.toLowerCase()}/${postId}`;
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && hit.expiresAt > now) {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'public, max-age=1800',
          'x-content-type-options': 'nosniff',
        }).end();
      } else {
        sendJson(res, 200, hit.data, 'public, max-age=1800');
      }
      return true;
    }

    let p = inflight.get(key);
    if (!p) {
      p = fetchTelegramPost(channel, postId).finally(() => {
        inflight.delete(key);
      });
      inflight.set(key, p);
    }

    void p
      .then((meta) => {
        if (!meta) {
          sendJson(res, 404, { error: 'unavailable' });
          return;
        }
        if (cache.size >= maxEntries) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(key, { data: meta, expiresAt: Date.now() + ttlMs });

        if (req.method === 'HEAD') {
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'public, max-age=1800',
            'x-content-type-options': 'nosniff',
          }).end();
        } else {
          sendJson(res, 200, meta, 'public, max-age=1800');
        }
      })
      .catch(() => {
        if (!res.headersSent) sendJson(res, 502, { error: 'upstream failed' });
        else res.end();
      });

    return true;
  };
}
