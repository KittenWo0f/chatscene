import type { IncomingMessage, ServerResponse } from 'node:http';

export const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;

interface CachedMeta {
  title: string;
  author: string;
  expiresAt: number;
}

export interface YouTubeMetaOptions {
  fetchFn?: typeof fetch;
  ttlMs?: number;
  maxEntries?: number;
}

const DEFAULT_TTL_MS = 3_600_000;
const DEFAULT_MAX_ENTRIES = 300;

/**
 * Прокси-эндпоинт для получения названия и автора видео YouTube через oEmbed.
 * Используется предпросмотром ссылок в чате, чтобы не светить IP/запросы напрямую
 * и кешировать ответы для одинаковых роликов.
 */
export function createYouTubeMetaHandler(
  opts: YouTubeMetaOptions = {},
): (req: IncomingMessage, res: ServerResponse) => boolean {
  const fetchFn = opts.fetchFn ?? fetch;
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  const maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const cache = new Map<string, CachedMeta>();

  const sendCors = (res: ServerResponse): void => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-methods', 'GET, HEAD, OPTIONS');
  };

  const sendJson = (res: ServerResponse, status: number, payload: unknown, cacheControl?: string): void => {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const headers: Record<string, string | number> = {
      'content-type': 'application/json; charset=utf-8',
      'content-length': body.length,
      'x-content-type-options': 'nosniff',
    };
    if (cacheControl) headers['cache-control'] = cacheControl;
    res.writeHead(status, headers);
    res.end(body);
  };

  return (req, res) => {
    const parsed = new URL(req.url ?? '/', 'http://localhost');
    if (parsed.pathname !== '/yt-meta') return false;

    sendCors(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return true;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return true;
    }

    const id = parsed.searchParams.get('v')?.trim() ?? '';
    if (!YOUTUBE_ID_RE.test(id)) {
      sendJson(res, 400, { error: 'bad video id' });
      return true;
    }

    const now = Date.now();
    const hit = cache.get(id);
    if (hit && hit.expiresAt > now) {
      if (req.method === 'HEAD') {
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'public, max-age=3600',
          'x-content-type-options': 'nosniff',
        }).end();
      } else {
        sendJson(res, 200, { title: hit.title, author: hit.author }, 'public, max-age=3600');
      }
      return true;
    }

    void (async () => {
      try {
        const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}&format=json`;
        const upstream = await fetchFn(oembedUrl, { signal: AbortSignal.timeout(4_000) });
        if (!upstream.ok) {
          const code = upstream.status === 404 || upstream.status === 401 || upstream.status === 400 ? 404 : 502;
          sendJson(res, code, { error: 'unavailable' });
          return;
        }
        const raw = (await upstream.json()) as { title?: unknown; author_name?: unknown };
        const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 180) : '';
        const author = typeof raw.author_name === 'string' ? raw.author_name.trim().slice(0, 100) : '';
        if (!title) {
          sendJson(res, 502, { error: 'invalid oembed' });
          return;
        }

        if (cache.size >= maxEntries) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(id, { title, author, expiresAt: Date.now() + ttlMs });

        if (req.method === 'HEAD') {
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'public, max-age=3600',
            'x-content-type-options': 'nosniff',
          }).end();
        } else {
          sendJson(res, 200, { title, author }, 'public, max-age=3600');
        }
      } catch {
        if (!res.headersSent) sendJson(res, 502, { error: 'upstream failed' });
        else res.end();
      }
    })();

    return true;
  };
}
