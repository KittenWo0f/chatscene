import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { promises as fsp } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { isAllowedEmoteUrl } from '@chatscene/shared';
import { clientIp } from '../net/wsServer.js';
import { createBucket, tryConsume, type Bucket } from '../sim/ratelimit.js';

interface EmoteMeta {
  url: string;
  key: string;
  contentType: string;
  size: number;
  etag: string;
  upstreamEtag?: string;
  upstreamLastModified?: string;
  freshUntil: number;
  staleUntil: number;
  lastAccess: number;
}

interface MemoryEntry {
  body: Buffer;
  meta: EmoteMeta;
}

interface NegativeEntry {
  status: number;
  expiresAt: number;
}

type FetchOutcome =
  | { kind: 'ok'; body: Buffer; meta: EmoteMeta }
  | { kind: 'not_modified'; meta: EmoteMeta }
  | { kind: 'error'; status: number };

export interface EmoteProxyOptions {
  fetchFn?: typeof fetch;
  /** Директория дискового кэша. Если не задана — кэш живёт только в ОЗУ. */
  cacheDir?: string;
  /** Макс. размер одного эмоута в байтах (по умолчанию 2 МБ). */
  maxBytes?: number;
  /** Время свежести кэша до проверки обновлений на CDN (по умолчанию 1 час). */
  ttlMs?: number;
  /** Сколько хранить устаревшую копию для stale-while-revalidate (по умолчанию 7 дней). */
  staleMs?: number;
  /** Кэширование ошибок CDN (по умолчанию 5 минут). */
  negativeTtlMs?: number;
  /** Макс. суммарный размер кэша на диске (по умолчанию 128 МБ). */
  maxDiskBytes?: number;
  /** Макс. суммарный размер горячего кэша в ОЗУ (по умолчанию 32 МБ). */
  maxMemoryBytes?: number;
  /** Макс. количество записей в индексе (защита от миллиона крошечных файлов). */
  maxEntries?: number;
  /** Макс. число одновременных запросов к CDN. */
  maxConcurrentUpstream?: number;
  /** Доверять ли X-Forwarded-For при ограничении частоты промахов. */
  trustProxy?: boolean;
  /** Макс. число промахов кэша с одного IP за всплеск. */
  missRateBurst?: number;
  /** Скорость восстановления токенов промахов кэша с одного IP (в секунду). */
  missRatePerSec?: number;
  /** Часы (для тестов). */
  now?: () => number;
}

export interface EmoteProxyHandler {
  (req: IncomingMessage, res: ServerResponse): boolean;
  /** Дождаться завершения отложенных записей индекса на диск (удобно в тестах и при остановке). */
  flush(): Promise<void>;
}

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_TTL_MS = 3_600_000; // 1 час
const DEFAULT_STALE_MS = 7 * 86_400_000; // 7 дней
const DEFAULT_NEGATIVE_TTL_MS = 5 * 60_000; // 5 минут
const DEFAULT_MAX_DISK_BYTES = 128 * 1024 * 1024; // 128 МБ
const DEFAULT_MAX_MEMORY_BYTES = 32 * 1024 * 1024; // 32 МБ
const DEFAULT_MAX_ENTRIES = 4000;
const DEFAULT_MAX_CONCURRENT_UPSTREAM = 8;
const DEFAULT_MISS_BURST = 40;
const DEFAULT_MISS_PER_SEC = 4;
const MAX_NEGATIVE_ENTRIES = 2000;
const MAX_IP_BUCKETS = 5000;
const INDEX_FILE = 'index.json';

function hashUrl(url: string): string {
  return createHash('sha256').update(url).digest('hex');
}

function hashEtag(buf: Buffer): string {
  return `"${createHash('sha256').update(buf).digest('base64url')}"`;
}

function normalizeEtagToken(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith('W/') ? trimmed.slice(2) : trimmed;
}

function ifNoneMatchHits(header: string | string[] | undefined, etag: string): boolean {
  if (!header) return false;
  const raw = Array.isArray(header) ? header.join(',') : header;
  if (raw.trim() === '*') return true;
  const target = normalizeEtagToken(etag);
  for (const part of raw.split(',')) {
    if (normalizeEtagToken(part) === target) return true;
  }
  return false;
}

/**
 * Прокси для картинок эмоутов с разрешённых CDN (Twitch, 7TV, BTTV).
 * Поддерживает:
 * - горячий LRU-кэш в ОЗУ + персистентный дисковый кэш (до 128 МБ, LRU);
 * - условную валидацию ETag / 304 Not Modified (и для клиента, и при обращении к CDN);
 * - stale-while-revalidate (окно свежести 1 час, фоновая проверка изменений);
 * - singleflight (дедупликация одновременных запросов к CDN);
 * - negative caching, лимит параллельности к CDN и rate limit на промахи по IP.
 */
export function createEmoteProxyHandler(opts: EmoteProxyOptions = {}): EmoteProxyHandler {
  const fetchFn = opts.fetchFn ?? fetch;
  const cacheDir = opts.cacheDir;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
  const staleMs = Math.max(opts.staleMs ?? DEFAULT_STALE_MS, ttlMs);
  const negativeTtlMs = opts.negativeTtlMs ?? DEFAULT_NEGATIVE_TTL_MS;
  const maxDiskBytes = opts.maxDiskBytes ?? DEFAULT_MAX_DISK_BYTES;
  const maxMemoryBytes = opts.maxMemoryBytes ?? DEFAULT_MAX_MEMORY_BYTES;
  const maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxConcurrentUpstream = opts.maxConcurrentUpstream ?? DEFAULT_MAX_CONCURRENT_UPSTREAM;
  const trustProxy = opts.trustProxy ?? false;
  const missRateBurst = opts.missRateBurst ?? DEFAULT_MISS_BURST;
  const missRatePerSec = opts.missRatePerSec ?? DEFAULT_MISS_PER_SEC;
  const nowFn = opts.now ?? (() => Date.now());

  const index = new Map<string, EmoteMeta>();
  const memory = new Map<string, MemoryEntry>();
  const negative = new Map<string, NegativeEntry>();
  const inFlight = new Map<string, Promise<FetchOutcome>>();
  const ipBuckets = new Map<string, Bucket>();

  let diskBytes = 0;
  let memoryBytes = 0;
  let activeUpstream = 0;
  let indexDirty = false;
  let indexTimer: NodeJS.Timeout | null = null;
  let writeChain: Promise<void> = Promise.resolve();

  const binPathFor = (key: string): string => path.join(cacheDir!, `${key}.bin`);
  const indexPath = cacheDir ? path.join(cacheDir, INDEX_FILE) : '';

  const removeBinFile = (key: string): void => {
    if (!cacheDir) return;
    try {
      unlinkSync(binPathFor(key));
    } catch {
      /* уже удалён */
    }
  };

  const memoryTouch = (url: string, entry: MemoryEntry): void => {
    memory.delete(url);
    memory.set(url, entry);
  };

  const memoryEvictIfNeeded = (incomingBytes: number): void => {
    while (memory.size > 0 && memoryBytes + incomingBytes > maxMemoryBytes) {
      const oldest = memory.entries().next().value as [string, MemoryEntry] | undefined;
      if (!oldest) break;
      memory.delete(oldest[0]);
      memoryBytes -= oldest[1].body.length;
    }
  };

  const memoryPut = (meta: EmoteMeta, body: Buffer): void => {
    if (body.length > maxMemoryBytes) return;
    const prev = memory.get(meta.url);
    if (prev) {
      memory.delete(meta.url);
      memoryBytes -= prev.body.length;
    }
    memoryEvictIfNeeded(body.length);
    memory.set(meta.url, { meta, body });
    memoryBytes += body.length;
  };

  const memoryDelete = (url: string): void => {
    const prev = memory.get(url);
    if (!prev) return;
    memory.delete(url);
    memoryBytes -= prev.body.length;
  };

  const deleteEntry = (url: string): void => {
    const existing = index.get(url);
    if (!existing) return;
    index.delete(url);
    diskBytes = Math.max(0, diskBytes - existing.size);
    memoryDelete(url);
    removeBinFile(existing.key);
    indexDirty = true;
  };

  const enforceDiskBudget = (incomingBytes: number): void => {
    const shouldEvict = (): boolean =>
      index.size > 0 && (diskBytes + incomingBytes > maxDiskBytes || index.size + (incomingBytes > 0 ? 1 : 0) > maxEntries);
    if (!shouldEvict()) return;
    const sorted = [...index.values()].sort((a, b) => a.lastAccess - b.lastAccess);
    for (const entry of sorted) {
      if (!shouldEvict()) break;
      deleteEntry(entry.url);
    }
  };

  const persistIndexNow = async (): Promise<void> => {
    if (!cacheDir || !indexDirty) return;
    indexDirty = false;
    const payload = JSON.stringify([...index.values()]);
    const tmpPath = `${indexPath}.tmp`;
    try {
      await fsp.mkdir(cacheDir, { recursive: true });
      await fsp.writeFile(tmpPath, payload, 'utf8');
      await fsp.rename(tmpPath, indexPath);
    } catch {
      indexDirty = true;
      try {
        await fsp.unlink(tmpPath);
      } catch {
        /* ignore */
      }
    }
  };

  const scheduleIndexPersist = (immediate = false): void => {
    if (!cacheDir) return;
    indexDirty = true;
    if (immediate) {
      if (indexTimer) {
        clearTimeout(indexTimer);
        indexTimer = null;
      }
      writeChain = writeChain.then(persistIndexNow);
      return;
    }
    if (indexTimer) return;
    indexTimer = setTimeout(() => {
      indexTimer = null;
      writeChain = writeChain.then(persistIndexNow);
    }, 500);
    indexTimer.unref?.();
  };

  const writeBinFile = (key: string, body: Buffer): void => {
    if (!cacheDir) return;
    const target = binPathFor(key);
    const tmp = `${target}.tmp`;
    try {
      mkdirSync(cacheDir, { recursive: true });
      writeFileSync(tmp, body);
      renameSync(tmp, target);
    } catch {
      try {
        unlinkSync(tmp);
      } catch {
        /* ignore */
      }
    }
  };

  const loadFromDisk = (): void => {
    if (!cacheDir) return;
    try {
      mkdirSync(cacheDir, { recursive: true });
    } catch {
      return;
    }
    const now = nowFn();
    const validKeys = new Set<string>();
    if (existsSync(indexPath)) {
      try {
        const raw = JSON.parse(readFileSync(indexPath, 'utf8')) as unknown;
        if (Array.isArray(raw)) {
          for (const item of raw) {
            if (!item || typeof item !== 'object') continue;
            const m = item as Partial<EmoteMeta>;
            if (
              typeof m.url !== 'string' ||
              !isAllowedEmoteUrl(m.url) ||
              typeof m.key !== 'string' ||
              !/^[0-9a-f]{64}$/.test(m.key) ||
              typeof m.contentType !== 'string' ||
              !m.contentType.startsWith('image/') ||
              typeof m.size !== 'number' ||
              m.size <= 0 ||
              m.size > maxBytes ||
              typeof m.etag !== 'string' ||
              typeof m.freshUntil !== 'number' ||
              typeof m.staleUntil !== 'number' ||
              typeof m.lastAccess !== 'number'
            ) {
              continue;
            }
            if (m.staleUntil <= now) continue;
            const file = binPathFor(m.key);
            if (!existsSync(file)) continue;
            index.set(m.url, {
              url: m.url,
              key: m.key,
              contentType: m.contentType,
              size: m.size,
              etag: m.etag,
              ...(typeof m.upstreamEtag === 'string' ? { upstreamEtag: m.upstreamEtag } : {}),
              ...(typeof m.upstreamLastModified === 'string' ? { upstreamLastModified: m.upstreamLastModified } : {}),
              freshUntil: m.freshUntil,
              staleUntil: m.staleUntil,
              lastAccess: m.lastAccess,
            });
            diskBytes += m.size;
            validKeys.add(m.key);
          }
        }
      } catch {
        /* повреждённый индекс — начинаем с чистого */
      }
    }

    // Удаляем осиротевшие .bin и .tmp файлы, которых нет в валидном индексе
    try {
      for (const name of readdirSync(cacheDir)) {
        if (name === INDEX_FILE) continue;
        if (name.endsWith('.tmp')) {
          try {
            unlinkSync(path.join(cacheDir, name));
          } catch {
            /* ignore */
          }
          continue;
        }
        if (name.endsWith('.bin')) {
          const key = name.slice(0, -4);
          if (!validKeys.has(key)) {
            try {
              unlinkSync(path.join(cacheDir, name));
            } catch {
              /* ignore */
            }
          }
        }
      }
    } catch {
      /* ignore */
    }

    const beforeSize = index.size;
    enforceDiskBudget(0);
    if (index.size !== beforeSize) {
      scheduleIndexPersist(true);
    }
  };

  loadFromDisk();

  const readBody = (meta: EmoteMeta): Buffer | null => {
    const mem = memory.get(meta.url);
    if (mem) {
      memoryTouch(meta.url, mem);
      return mem.body;
    }
    if (!cacheDir) return null;
    try {
      const buf = readFileSync(binPathFor(meta.key));
      if (buf.length === 0 || buf.length > maxBytes) {
        deleteEntry(meta.url);
        scheduleIndexPersist(true);
        return null;
      }
      memoryPut(meta, buf);
      return buf;
    } catch {
      deleteEntry(meta.url);
      scheduleIndexPersist(true);
      return null;
    }
  };

  const setNegative = (url: string, status: number): void => {
    if (negative.size >= MAX_NEGATIVE_ENTRIES) {
      const oldest = negative.keys().next().value;
      if (oldest !== undefined) negative.delete(oldest);
    }
    negative.set(url, { status, expiresAt: nowFn() + negativeTtlMs });
  };

  const consumeIpMiss = (req: IncomingMessage, now: number): boolean => {
    const ip = req.socket ? clientIp(req, trustProxy) : 'unknown';
    let bucket = ipBuckets.get(ip);
    if (!bucket) {
      if (ipBuckets.size >= MAX_IP_BUCKETS) {
        const oldest = ipBuckets.keys().next().value;
        if (oldest !== undefined) ipBuckets.delete(oldest);
      }
      bucket = createBucket(missRateBurst, missRatePerSec, now);
      ipBuckets.set(ip, bucket);
    }
    return tryConsume(bucket, now);
  };

  const sendCors = (res: ServerResponse): void => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-methods', 'GET, HEAD, OPTIONS');
    res.setHeader('access-control-expose-headers', 'ETag');
  };

  const sendCached = (req: IncomingMessage, res: ServerResponse, meta: EmoteMeta, body: Buffer): void => {
    const maxAgeSec = Math.max(60, Math.floor(ttlMs / 1000));
    const swrSec = Math.max(maxAgeSec, Math.floor(staleMs / 1000));
    const headers: Record<string, string | number> = {
      'etag': meta.etag,
      'cache-control': `public, max-age=${maxAgeSec}, s-maxage=${maxAgeSec}, stale-while-revalidate=${swrSec}`,
      'x-content-type-options': 'nosniff',
    };
    if (ifNoneMatchHits(req.headers?.['if-none-match'], meta.etag)) {
      res.writeHead(304, headers).end();
      return;
    }
    res.writeHead(200, {
      ...headers,
      'content-type': meta.contentType,
      'content-length': body.length,
    });
    if (req.method === 'HEAD') res.end();
    else res.end(body);
  };

  const fetchUpstream = (target: string, prev?: EmoteMeta): Promise<FetchOutcome> => {
    const existing = inFlight.get(target);
    if (existing) return existing;

    const p = (async (): Promise<FetchOutcome> => {
      activeUpstream++;
      try {
        const reqHeaders: Record<string, string> = {};
        if (prev?.upstreamEtag) reqHeaders['if-none-match'] = prev.upstreamEtag;
        if (prev?.upstreamLastModified) reqHeaders['if-modified-since'] = prev.upstreamLastModified;

        const upstream = await fetchFn(target, {
          headers: reqHeaders,
          signal: AbortSignal.timeout(8_000),
        });
        const now = nowFn();

        if (upstream.status === 304 && prev) {
          const updated: EmoteMeta = {
            ...prev,
            freshUntil: now + ttlMs,
            staleUntil: now + staleMs,
            upstreamEtag: upstream.headers.get('etag') ?? prev.upstreamEtag,
            upstreamLastModified: upstream.headers.get('last-modified') ?? prev.upstreamLastModified,
            lastAccess: now,
          };
          index.set(target, updated);
          const mem = memory.get(target);
          if (mem) memory.set(target, { ...mem, meta: updated });
          scheduleIndexPersist(false);
          return { kind: 'not_modified', meta: updated };
        }

        if (!upstream.ok) {
          const status = upstream.status === 404 || upstream.status === 410 ? 404 : 502;
          if (prev) {
            // Не долбим CDN на каждом запросе, если он временно недоступен
            const backedOff: EmoteMeta = { ...prev, freshUntil: now + Math.min(negativeTtlMs, ttlMs) };
            index.set(target, backedOff);
            const mem = memory.get(target);
            if (mem) memory.set(target, { ...mem, meta: backedOff });
            scheduleIndexPersist(false);
          } else {
            setNegative(target, status);
          }
          return { kind: 'error', status };
        }

        const ct = upstream.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
        if (!ct.startsWith('image/')) {
          if (!prev) setNegative(target, 502);
          return { kind: 'error', status: 502 };
        }

        const buf = Buffer.from(await upstream.arrayBuffer());
        if (buf.length === 0 || buf.length > maxBytes || buf.length > maxDiskBytes) {
          if (!prev) setNegative(target, 502);
          return { kind: 'error', status: 502 };
        }

        negative.delete(target);
        const etag = hashEtag(buf);
        const upstreamEtag = upstream.headers.get('etag') ?? undefined;
        const upstreamLastModified = upstream.headers.get('last-modified') ?? undefined;

        if (prev && prev.etag === etag && prev.contentType === ct) {
          const refreshed: EmoteMeta = {
            ...prev,
            freshUntil: now + ttlMs,
            staleUntil: now + staleMs,
            ...(upstreamEtag ? { upstreamEtag } : {}),
            ...(upstreamLastModified ? { upstreamLastModified } : {}),
            lastAccess: now,
          };
          index.set(target, refreshed);
          memoryPut(refreshed, buf);
          scheduleIndexPersist(false);
          return { kind: 'ok', body: buf, meta: refreshed };
        }

        if (prev) {
          diskBytes = Math.max(0, diskBytes - prev.size);
          index.delete(target);
        }
        enforceDiskBudget(buf.length);

        const key = prev?.key ?? hashUrl(target);
        const meta: EmoteMeta = {
          url: target,
          key,
          contentType: ct,
          size: buf.length,
          etag,
          ...(upstreamEtag ? { upstreamEtag } : {}),
          ...(upstreamLastModified ? { upstreamLastModified } : {}),
          freshUntil: now + ttlMs,
          staleUntil: now + staleMs,
          lastAccess: now,
        };
        writeBinFile(key, buf);
        index.set(target, meta);
        diskBytes += buf.length;
        memoryPut(meta, buf);
        scheduleIndexPersist(true);
        return { kind: 'ok', body: buf, meta };
      } catch {
        const now = nowFn();
        if (prev) {
          const backedOff: EmoteMeta = { ...prev, freshUntil: now + Math.min(negativeTtlMs, ttlMs) };
          index.set(target, backedOff);
          const mem = memory.get(target);
          if (mem) memory.set(target, { ...mem, meta: backedOff });
          scheduleIndexPersist(false);
        } else {
          setNegative(target, 502);
        }
        return { kind: 'error', status: 502 };
      } finally {
        activeUpstream--;
        inFlight.delete(target);
      }
    })();

    inFlight.set(target, p);
    return p;
  };

  const handler = ((req: IncomingMessage, res: ServerResponse): boolean => {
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

    const now = nowFn();
    const meta = index.get(target);
    if (meta && meta.staleUntil > now) {
      const body = readBody(meta);
      if (body) {
        meta.lastAccess = now;
        sendCached(req, res, meta, body);
        // Окно свежести истекло — проверяем изменения в фоне без задержки для пользователя
        if (meta.freshUntil <= now && !inFlight.has(target) && activeUpstream < maxConcurrentUpstream) {
          void fetchUpstream(target, meta);
        }
        return true;
      }
    }

    if (meta && meta.staleUntil <= now) {
      deleteEntry(target);
      scheduleIndexPersist(false);
    }

    const neg = negative.get(target);
    if (neg) {
      if (neg.expiresAt > now) {
        res.writeHead(neg.status, { 'cache-control': 'public, max-age=60' }).end();
        return true;
      }
      negative.delete(target);
    }

    // Если запрос к этому URL уже летит — делимся его результатом без траты лимита IP
    if (!inFlight.has(target)) {
      if (!consumeIpMiss(req, now)) {
        res.writeHead(429, { 'retry-after': '1' }).end();
        return true;
      }
      if (activeUpstream >= maxConcurrentUpstream) {
        res.writeHead(503, { 'retry-after': '1' }).end();
        return true;
      }
    }

    void fetchUpstream(target).then((outcome) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (outcome.kind === 'ok') {
        sendCached(req, res, outcome.meta, outcome.body);
      } else if (outcome.kind === 'not_modified') {
        const body = readBody(outcome.meta);
        if (body) sendCached(req, res, outcome.meta, body);
        else res.writeHead(502).end();
      } else {
        res.writeHead(outcome.status, { 'cache-control': 'public, max-age=60' }).end();
      }
    });

    return true;
  }) as EmoteProxyHandler;

  handler.flush = async (): Promise<void> => {
    if (indexTimer) {
      clearTimeout(indexTimer);
      indexTimer = null;
    }
    await writeChain;
    await persistIndexNow();
  };

  return handler;
}
