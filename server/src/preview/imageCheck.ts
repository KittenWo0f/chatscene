import { lookup } from 'node:dns/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIP } from 'node:net';

interface CachedProbe {
  isImage: boolean;
  url?: string;
  contentType?: string;
  expiresAt: number;
}

export interface ImageCheckOptions {
  fetchFn?: typeof fetch;
  lookupFn?: (hostname: string) => Promise<readonly string[]>;
  ttlMs?: number;
  maxEntries?: number;
}

const DEFAULT_TTL_MS = 15 * 60_000;
const DEFAULT_MAX_ENTRIES = 500;
const MAX_REDIRECTS = 3;

const ALLOWED_IMAGE_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/apng',
]);

/** Проверяет, является ли IPv4-адрес публичным (запрещает loopback, private, CGNAT, link-local, multicast). */
function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true; // multicast / reserved
  return false;
}

/** Проверяет, является ли IP-адрес (v4/v6) приватным или зарезервированным для защиты от SSRF. */
export function isBlockedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  const kind = isIP(ip);
  if (kind === 4) return isPrivateIpv4(ip);
  if (kind === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('::ffff:')) {
      const v4 = ip.slice(7);
      if (isIP(v4) === 4) return isPrivateIpv4(v4);
      return true;
    }
    if (ip.startsWith('fe80:') || ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('ff')) return true;
    return false;
  }
  return true;
}

function isBlockedHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!h || !h.includes('.')) {
    // Разрешаем публичный IP только если прошёл проверку isBlockedIp; одиночные имена (localhost) блокируем.
    return isIP(h) === 0 || isBlockedIp(h);
  }
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (isIP(h) !== 0 && isBlockedIp(h)) return true;
  return false;
}

async function defaultLookup(hostname: string): Promise<readonly string[]> {
  if (isIP(hostname) !== 0) return [hostname];
  const rows = await lookup(hostname, { all: true });
  return rows.map((r) => r.address);
}

async function assertPublicHttpUrl(
  rawUrl: string,
  lookupFn: (hostname: string) => Promise<readonly string[]>,
): Promise<URL | null> {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  const host = u.hostname.replace(/^\[(.*)\]$/, '$1');
  if (isBlockedHostname(host)) return null;
  try {
    const ips = await lookupFn(host);
    if (ips.length === 0 || ips.some((ip) => isBlockedIp(ip))) return null;
  } catch {
    return null;
  }
  return u;
}

function sniffImageMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

async function readHeadChunk(res: Response, limit = 64): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const out: number[] = [];
  try {
    while (out.length < limit) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      for (let i = 0; i < value.length && out.length < limit; i++) out.push(value[i]!);
      if (out.length >= limit) break;
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  return Uint8Array.from(out);
}

/**
 * Безопасно проверяет, ведёт ли произвольная http/https-ссылка (например, kappalol.fun без расширения)
 * напрямую на изображение, с защитой от SSRF, редиректами и кешем.
 */
export function createImageCheckHandler(
  opts: ImageCheckOptions = {},
): (req: IncomingMessage, res: ServerResponse) => boolean {
  const fetchFn = opts.fetchFn ?? fetch;
  const lookupFn = opts.lookupFn ?? defaultLookup;
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  const maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const cache = new Map<string, CachedProbe>();
  const inflight = new Map<string, Promise<Omit<CachedProbe, 'expiresAt'>>>();

  const sendCors = (res: ServerResponse): void => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-methods', 'GET, HEAD, OPTIONS');
  };

  const sendJson = (res: ServerResponse, status: number, payload: unknown, cacheControl?: string, headOnly = false): void => {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const headers: Record<string, string | number> = {
      'content-type': 'application/json; charset=utf-8',
      'content-length': body.length,
      'x-content-type-options': 'nosniff',
    };
    if (cacheControl) headers['cache-control'] = cacheControl;
    res.writeHead(status, headers);
    if (headOnly) res.end();
    else res.end(body);
  };

  const probeOnce = async (initialUrl: string): Promise<Omit<CachedProbe, 'expiresAt'>> => {
    const attempt = async (method: 'HEAD' | 'GET'): Promise<{ ok: boolean; status: number; isImage: boolean; url?: string; contentType?: string }> => {
      let current = initialUrl;
      for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
        const checked = await assertPublicHttpUrl(current, lookupFn);
        if (!checked) return { ok: false, status: 400, isImage: false };

        const res = await fetchFn(checked.toString(), {
          method,
          redirect: 'manual',
          headers: { accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' },
          signal: AbortSignal.timeout(4_000),
        });

        if (res.status >= 300 && res.status < 400) {
          void res.body?.cancel().catch(() => undefined);
          const loc = res.headers.get('location');
          if (!loc) return { ok: false, status: res.status, isImage: false };
          current = new URL(loc, checked).toString();
          continue;
        }

        const ct = res.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
        if (res.ok && ALLOWED_IMAGE_MIME.has(ct)) {
          void res.body?.cancel().catch(() => undefined);
          return { ok: true, status: res.status, isImage: true, url: checked.toString(), contentType: ct };
        }
        if (method === 'GET' && res.ok && (ct === '' || ct === 'application/octet-stream' || ct === 'binary/octet-stream')) {
          const headBytes = await readHeadChunk(res, 32);
          const sniffed = sniffImageMime(headBytes);
          if (sniffed) {
            return { ok: true, status: res.status, isImage: true, url: checked.toString(), contentType: sniffed };
          }
          return { ok: true, status: res.status, isImage: false };
        }
        void res.body?.cancel().catch(() => undefined);
        return { ok: res.ok, status: res.status, isImage: false };
      }
      return { ok: false, status: 310, isImage: false };
    };

    try {
      const headRes = await attempt('HEAD');
      if (headRes.isImage) {
        return { isImage: true, url: headRes.url, contentType: headRes.contentType };
      }
      // Многие хостинги (в т.ч. короткие CDN/генераторы) не поддерживают HEAD или отдают image/* только на GET.
      if (!headRes.ok || headRes.status === 405 || headRes.status === 403 || headRes.status === 501 || headRes.status === 400) {
        const getRes = await attempt('GET');
        if (getRes.isImage) {
          return { isImage: true, url: getRes.url, contentType: getRes.contentType };
        }
      }
    } catch {
      /* ignore upstream failure */
    }
    return { isImage: false };
  };

  return (req, res) => {
    const parsed = new URL(req.url ?? '/', 'http://localhost');
    if (parsed.pathname !== '/img-check') return false;

    sendCors(res);
    const headOnly = req.method === 'HEAD';
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return true;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return true;
    }

    const target = parsed.searchParams.get('u')?.trim() ?? '';
    if (!target || target.length > 2048) {
      sendJson(res, 400, { error: 'bad url' }, undefined, headOnly);
      return true;
    }
    let parsedTarget: URL;
    try {
      parsedTarget = new URL(target);
    } catch {
      sendJson(res, 400, { error: 'bad url' }, undefined, headOnly);
      return true;
    }
    if ((parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') || parsedTarget.username || parsedTarget.password) {
      sendJson(res, 400, { error: 'bad url' }, undefined, headOnly);
      return true;
    }

    const normalized = parsedTarget.toString();
    const now = Date.now();
    const hit = cache.get(normalized);
    if (hit && hit.expiresAt > now) {
      sendJson(res, 200, { isImage: hit.isImage, ...(hit.url ? { url: hit.url } : {}) }, 'public, max-age=900', headOnly);
      return true;
    }

    void (async () => {
      try {
        const checkedInit = await assertPublicHttpUrl(normalized, lookupFn);
        if (!checkedInit) {
          sendJson(res, 400, { error: 'blocked url' }, undefined, headOnly);
          return;
        }
        let p = inflight.get(normalized);
        if (!p) {
          p = probeOnce(normalized).finally(() => inflight.delete(normalized));
          inflight.set(normalized, p);
        }
        const out = await p;
        if (cache.size >= maxEntries) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(normalized, { ...out, expiresAt: Date.now() + ttlMs });
        sendJson(res, 200, out, 'public, max-age=900', headOnly);
      } catch {
        if (!res.headersSent) sendJson(res, 200, { isImage: false }, undefined, headOnly);
        else res.end();
      }
    })();

    return true;
  };
}
