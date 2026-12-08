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

const emoteTextures = new Map<string, Promise<LoadedEmote | null>>();
export const resolvedEmoteWidths = new Map<string, number>();
let emoteProxyBase = '';

export function setEmoteProxyBase(base: string): void {
  emoteProxyBase = base.replace(/\/$/, '');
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
 */
export function loadEmote(url: string): Promise<LoadedEmote | null> {
  if (!isAllowedEmoteUrl(url)) return Promise.resolve(null);
  let p = emoteTextures.get(url);
  if (!p) {
    p = (async () => {
      const proxyUrl = emoteProxyBase ? `${emoteProxyBase}/emote?u=${encodeURIComponent(url)}` : null;
      const host = new URL(url).hostname;
      if (host === 'cdn.betterttv.net' && proxyUrl) {
        try {
          const tex = await fetchEmoteTexture(proxyUrl);
          if (tex) return tex;
        } catch {
          /* fallback ниже */
        }
      }
      try {
        const tex = await fetchEmoteTexture(url);
        if (tex) return tex;
      } catch {
        /* пробуем через прокси, если прямой запрос не удался */
      }
      if (proxyUrl && host !== 'cdn.betterttv.net') {
        try {
          return await fetchEmoteTexture(proxyUrl);
        } catch {
          return null;
        }
      }
      return null;
    })().then((tex) => {
      if (!tex) {
        emoteTextures.delete(url);
      } else {
        resolvedEmoteWidths.set(url, tex.widthPx);
      }
      return tex;
    });
    emoteTextures.set(url, p);
  }
  return p;
}
