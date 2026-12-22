import { ImageSource, Texture } from 'pixi.js';
import { isAllowedEmoteUrl } from '@chatscene/shared';

export const EMOTE_SIZE = 20;
export const MAX_EMOTE_W = 195;

export interface LoadedEmote {
  frames: Texture[];
  durationsMs: number[];
  totalMs: number;
  widthPx: number;
}

interface CachedEmoteEntry {
  promise: Promise<LoadedEmote | null>;
  loadedAt: number;
}

const EMOTE_REFRESH_MS = 3_600_000; // 1 час
const HOST_BLOCK_STORAGE_KEY = 'chatscene.emoteFailedHosts';
const HOST_BLOCK_TTL_MS = 30 * 60_000; // 30 минут
const HOST_FAIL_THRESHOLD = 3;

const emoteTextures = new Map<string, CachedEmoteEntry>();
export const resolvedEmoteWidths = new Map<string, number>();

const hostFailCounts = new Map<string, number>();
let blockedHosts = new Map<string, number>();
let blockedHostsLoaded = false;
let emoteProxyBase = '';

function loadBlockedHosts(): void {
  if (blockedHostsLoaded) return;
  blockedHostsLoaded = true;
  try {
    const raw = localStorage.getItem(HOST_BLOCK_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return;
    const now = Date.now();
    for (const [host, until] of Object.entries(parsed)) {
      if (typeof host === 'string' && typeof until === 'number' && until > now) {
        blockedHosts.set(host, until);
      }
    }
  } catch {
    /* localStorage может быть недоступен */
  }
}

function saveBlockedHosts(): void {
  try {
    const now = Date.now();
    const out: Record<string, number> = {};
    for (const [host, until] of blockedHosts) {
      if (until > now) out[host] = until;
    }
    if (Object.keys(out).length === 0) localStorage.removeItem(HOST_BLOCK_STORAGE_KEY);
    else localStorage.setItem(HOST_BLOCK_STORAGE_KEY, JSON.stringify(out));
  } catch {
    /* ignore */
  }
}

function safeHostname(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isHostBlocked(host: string): boolean {
  if (!host) return false;
  loadBlockedHosts();
  const until = blockedHosts.get(host);
  if (until === undefined) return false;
  if (until <= Date.now()) {
    blockedHosts.delete(host);
    hostFailCounts.delete(host);
    saveBlockedHosts();
    return false;
  }
  return true;
}

function recordDirectSuccess(host: string): void {
  if (!host) return;
  hostFailCounts.delete(host);
  loadBlockedHosts();
  if (blockedHosts.delete(host)) saveBlockedHosts();
}

function recordDirectFailure(host: string): void {
  if (!host) return;
  loadBlockedHosts();
  const count = (hostFailCounts.get(host) ?? 0) + 1;
  hostFailCounts.set(host, count);
  if (count >= HOST_FAIL_THRESHOLD) {
    blockedHosts.set(host, Date.now() + HOST_BLOCK_TTL_MS);
    saveBlockedHosts();
  }
}

export function setEmoteProxyBase(base: string): void {
  emoteProxyBase = base.replace(/\/$/, '');
}

export function buildEmoteProxyUrl(url: string): string | null {
  if (!emoteProxyBase || !isAllowedEmoteUrl(url)) return null;
  return `${emoteProxyBase}/emote?u=${encodeURIComponent(url)}`;
}

/**
 * Подключает URL эмоута к <img> в чате, пикере и подсказках.
 * Сначала пытается загрузить напрямую с CDN (чтобы не нагружать бэкэнд),
 * при ошибке переключается на серверный прокси /emote и временно запоминает
 * недоступный хост в localStorage, чтобы не ждать таймаутов на каждом смайле.
 */
export function attachEmoteImg(img: HTMLImageElement, url: string): void {
  if (!isAllowedEmoteUrl(url)) return;
  const proxyUrl = buildEmoteProxyUrl(url);
  const host = safeHostname(url);

  if (proxyUrl && isHostBlocked(host)) {
    img.dataset.emoteFallback = '1';
    img.src = proxyUrl;
    return;
  }

  let triedProxy = false;
  img.addEventListener('load', () => {
    if (!triedProxy) recordDirectSuccess(host);
  }, { once: true });

  img.addEventListener('error', () => {
    if (triedProxy) return;
    recordDirectFailure(host);
    if (!proxyUrl) return;
    triedProxy = true;
    img.dataset.emoteFallback = '1';
    img.src = proxyUrl;
  });

  img.src = url;
}

function computeEmoteWidth(tex: Texture): number {
  if (tex.height <= 0 || tex.width <= 0) return EMOTE_SIZE;
  const scaled = Math.round((tex.width / tex.height) * EMOTE_SIZE);
  return Math.max(12, Math.min(MAX_EMOTE_W, scaled));
}

function makeEmoteTexture(resource: ImageBitmap | HTMLImageElement): Texture {
  return new Texture({
    source: new ImageSource({ resource, scaleMode: 'linear', alphaMode: 'premultiply-alpha-on-upload' }),
  });
}

async function decodeAnimatedEmote(buf: ArrayBuffer, mime: string): Promise<LoadedEmote | null> {
  if (typeof ImageDecoder !== 'function' || !mime) return null;
  try {
    if (!(await ImageDecoder.isTypeSupported(mime))) return null;
  } catch {
    return null;
  }
  const decoder = new ImageDecoder({ data: buf, type: mime });
  try {
    await decoder.tracks.ready;
    const track = decoder.tracks.selectedTrack;
    const count = track ? Math.min(track.frameCount, 180) : 1;
    if (count <= 1) return null;
    const frames: Texture[] = [];
    const durationsMs: number[] = [];
    for (let i = 0; i < count; i++) {
      const { image } = await decoder.decode({ frameIndex: i });
      try {
        const bmp = await createImageBitmap(image);
        frames.push(makeEmoteTexture(bmp));
        const rawMs = (image.duration ?? 0) / 1000;
        durationsMs.push(rawMs > 0 ? Math.max(rawMs, 16) : 100);
      } finally {
        image.close();
      }
    }
    if (frames.length <= 1) return null;
    return {
      frames,
      durationsMs,
      totalMs: durationsMs.reduce((a, b) => a + b, 0),
      widthPx: computeEmoteWidth(frames[0]!),
    };
  } catch {
    return null;
  } finally {
    decoder.close();
  }
}

async function fetchEmoteTexture(targetUrl: string): Promise<LoadedEmote | null> {
  const res = await fetch(targetUrl, { mode: 'cors' });
  if (!res.ok) return null;
  const blob = await res.blob();
  const mime = (blob.type || res.headers.get('content-type') || '').split(';')[0]!.trim().toLowerCase();
  if (typeof ImageDecoder === 'function' && (mime === 'image/gif' || mime === 'image/webp' || mime === 'image/png' || mime === 'image/avif')) {
    const animated = await decodeAnimatedEmote(await blob.arrayBuffer(), mime);
    if (animated) return animated;
  }
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(blob);
      const tex = makeEmoteTexture(bmp);
      return { frames: [tex], durationsMs: [0], totalMs: 0, widthPx: computeEmoteWidth(tex) };
    } catch {
      /* fallback к HTMLImageElement */
    }
  }
  const objUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = objUrl;
    });
    const tex = makeEmoteTexture(img);
    return { frames: [tex], durationsMs: [0], totalMs: 0, widthPx: computeEmoteWidth(tex) };
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

/**
 * Загрузка картинки (и кадров анимации) эмоута с обходом ограничений Pixi Assets
 * и отсутствия CORS у cdn.betterttv.net через серверный прокси /emote.
 * Повторная проверка обновлений выполняется раз в час (через HTTP кэш браузера и ETag/304).
 */
export function loadEmote(url: string): Promise<LoadedEmote | null> {
  if (!isAllowedEmoteUrl(url)) return Promise.resolve(null);
  const now = Date.now();
  const cached = emoteTextures.get(url);
  if (cached && now - cached.loadedAt < EMOTE_REFRESH_MS) {
    return cached.promise;
  }

  const entry: CachedEmoteEntry = {
    loadedAt: now,
    promise: (async () => {
      const proxyUrl = buildEmoteProxyUrl(url);
      const host = safeHostname(url);
      const preferProxy = Boolean(proxyUrl) && (host === 'cdn.betterttv.net' || isHostBlocked(host));

      if (preferProxy && proxyUrl) {
        try {
          const tex = await fetchEmoteTexture(proxyUrl);
          if (tex) return tex;
        } catch {
          /* fallback к прямому запросу ниже */
        }
        try {
          const tex = await fetchEmoteTexture(url);
          if (tex) {
            recordDirectSuccess(host);
            return tex;
          }
        } catch {
          return null;
        }
        return null;
      }

      try {
        const tex = await fetchEmoteTexture(url);
        if (tex) {
          recordDirectSuccess(host);
          return tex;
        }
        recordDirectFailure(host);
      } catch {
        recordDirectFailure(host);
      }
      if (proxyUrl) {
        try {
          return await fetchEmoteTexture(proxyUrl);
        } catch {
          return null;
        }
      }
      return null;
    })().then((tex) => {
      if (!tex) {
        if (emoteTextures.get(url) === entry) emoteTextures.delete(url);
      } else {
        resolvedEmoteWidths.set(url, tex.widthPx);
      }
      return tex;
    }),
  };

  emoteTextures.set(url, entry);
  return entry.promise;
}
