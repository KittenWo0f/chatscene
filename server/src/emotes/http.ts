import type { IncomingMessage, ServerResponse } from 'node:http';
import { isAllowedEmoteUrl } from '@chatscene/shared';

interface CachedEmote {
  body: Buffer;
  contentType: string;
  expiresAt: number;
}

export interface EmoteProxyOptions {
  fetchFn?: typeof fetch;
  maxBytes?: number;
  ttlMs?: number;
  maxEntries?: number;
}

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_TTL_MS = 3_600_000;
const DEFAULT_MAX_ENTRIES = 400;

/**
 * Прокси для картинок эмоутов с разрешённых CDN (Twitch, 7TV, BTTV).
 * Нужен прежде всего для BTTV (cdn.betterttv.net не отдаёт CORS-заголовки для WebGL)
 * и работы со сторонним фронтендом (например, GitHub Pages).
 */
export function createEmoteProxyHandler(
  opts: EmoteProxyOptions = {},
): (req: IncomingMessage, res: ServerResponse) => boolean {
  const fetchFn = opts.fetchFn ?? fetch;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  const maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const cache = new Map<string, CachedEmote>();

  const sendCors = (res: ServerResponse): void => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-methods', 'GET, HEAD, OPTIONS');
  };

  return (req, res) => {
    const parsed = new URL(req.url ?? '/', 'http://localhost');
    if (parsed.pathname !== '/emote') return false;

    sendCors(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return true;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return true;
    }

    const target = parsed.searchParams.get('u');
    if (!target || !isAllowedEmoteUrl(target)) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end('bad emote url');
      return true;
    }

    const now = Date.now();
    const hit = cache.get(target);
    if (hit && hit.expiresAt > now) {
      res.writeHead(200, {
        'content-type': hit.contentType,
        'content-length': hit.body.length,
        'cache-control': 'public, max-age=86400',
        'x-content-type-options': 'nosniff',
      });
      if (req.method === 'HEAD') res.end();
      else res.end(hit.body);
      return true;
    }

    void (async () => {
      try {
        const upstream = await fetchFn(target, { signal: AbortSignal.timeout(8_000) });
        if (!upstream.ok) {
          res.writeHead(502).end();
          return;
        }
        const ct = upstream.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
        if (!ct.startsWith('image/')) {
          res.writeHead(502).end();
          return;
        }
        const buf = Buffer.from(await upstream.arrayBuffer());
        if (buf.length === 0 || buf.length > maxBytes) {
          res.writeHead(502).end();
          return;
        }
        if (cache.size >= maxEntries) {
          const oldestKey = cache.keys().next().value;
          if (oldestKey !== undefined) cache.delete(oldestKey);
        }
        cache.set(target, { body: buf, contentType: ct, expiresAt: Date.now() + ttlMs });

        res.writeHead(200, {
          'content-type': ct,
          'content-length': buf.length,
          'cache-control': 'public, max-age=86400',
          'x-content-type-options': 'nosniff',
        });
        if (req.method === 'HEAD') res.end();
        else res.end(buf);
      } catch {
        if (!res.headersSent) res.writeHead(502).end();
        else res.end();
      }
    })();

    return true;
  };
}
