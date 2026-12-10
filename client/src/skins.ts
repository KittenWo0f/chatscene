import { Assets, ImageSource, Rectangle, Texture } from 'pixi.js';
import type { RigPartName, SkeletonData, SkinManifest } from '@chatscene/shared';

export interface LoadedSkin {
  manifest: SkinManifest;
  atlas: Texture;
  parts: Partial<Record<RigPartName, Texture>>;
}

const skinCache = new Map<string, Promise<LoadedSkin | null>>();
const loadedAtlasUrls = new Map<string, string>();
const skinVersions = new Map<string, number>();
let skeletonPromise: Promise<SkeletonData | null> | null = null;
let apiEnabled = false;
let skinApiBase = '';

export function setSkinApiBase(httpBase = ''): void {
  apiEnabled = true;
  skinApiBase = httpBase.replace(/\/$/, '');
}

export function setSkinVersions(versions: Record<string, number> | undefined): void {
  if (!versions) return;
  for (const [id, v] of Object.entries(versions)) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
      const prev = skinVersions.get(id);
      skinVersions.set(id, v);
      if (prev !== undefined && prev !== v) {
        skinCache.delete(id);
      }
    }
  }
}

export function getSkinVersion(id: string): number {
  return skinVersions.get(id) ?? 0;
}

export function invalidateSkin(id: string, version?: number): void {
  if (typeof version === 'number' && Number.isFinite(version) && version >= 0) {
    if (version === 0) skinVersions.delete(id);
    else skinVersions.set(id, version);
  } else {
    skinVersions.set(id, (skinVersions.get(id) ?? 0) + 1);
  }
  skinCache.delete(id);
  const oldUrl = loadedAtlasUrls.get(id);
  if (oldUrl) {
    loadedAtlasUrls.delete(id);
    void Assets.unload(oldUrl).catch(() => undefined);
  }
}

export function skinAssetUrl(id: string, file: string): string {
  return `${import.meta.env.BASE_URL}skins/${encodeURIComponent(id)}/${file}`;
}

function appendVersionParam(url: string, ver: number): string {
  if (ver <= 0) return url;
  const sep = url.includes('?') ? '&' : '?';
  return url.includes('?v=') || url.includes('&v=') ? url : `${url}${sep}v=${ver}`;
}

export function resolveSkinAtlasUrl(id: string, atlasPath: string, ver = getSkinVersion(id)): string {
  let raw: string;
  if (atlasPath.startsWith('/api/')) {
    raw = `${skinApiBase}${atlasPath}`;
  } else if (atlasPath.startsWith('http://') || atlasPath.startsWith('https://') || atlasPath.startsWith('data:')) {
    return atlasPath;
  } else if (apiEnabled) {
    raw = `${skinApiBase}/api/skins/${encodeURIComponent(id)}/${atlasPath.replace(/^\/+/, '')}`;
  } else {
    raw = skinAssetUrl(id, atlasPath);
  }
  return appendVersionParam(raw, ver);
}

export async function fetchSkinManifest(id: string): Promise<{ manifest: SkinManifest; viaApi: boolean } | null> {
  const ver = getSkinVersion(id);
  if (apiEnabled) {
    try {
      const apiUrl = appendVersionParam(
        `${skinApiBase}/api/skins/${encodeURIComponent(id)}/manifest.json`,
        ver,
      );
      const res = await fetch(apiUrl, { cache: 'no-cache' });
      if (res.ok) {
        return { manifest: (await res.json()) as SkinManifest, viaApi: true };
      }
      if (res.status !== 404) {
        throw new Error(`HTTP ${res.status}`);
      }
    } catch {
      // fallback ниже
    }
  }
  try {
    const res = await fetch(appendVersionParam(skinAssetUrl(id, 'manifest.json'), ver));
    if (!res.ok) return null;
    return { manifest: (await res.json()) as SkinManifest, viaApi: false };
  } catch {
    return null;
  }
}

/** Создаёт LoadedSkin из готового canvas/image (используется в редакторе без кэширования). */
export function buildLoadedSkinFromCanvas(
  manifest: SkinManifest,
  canvasOrImage: HTMLCanvasElement | HTMLImageElement,
): LoadedSkin {
  const source = new ImageSource({
    resource: canvasOrImage,
    scaleMode: 'nearest',
  });
  const atlas = new Texture({ source });
  const parts: Partial<Record<RigPartName, Texture>> = {};
  for (const [partName, region] of Object.entries(manifest.parts) as [
    RigPartName,
    NonNullable<SkinManifest['parts'][RigPartName]>,
  ][]) {
    if (!region || region.w <= 0 || region.h <= 0) continue;
    parts[partName] = new Texture({
      source: atlas.source,
      frame: new Rectangle(region.x, region.y, region.w, region.h),
    });
  }
  return { manifest, atlas, parts };
}

/** Загружает общий скелет и клипы анимаций (результат кэшируется). */
export function loadSkeleton(): Promise<SkeletonData | null> {
  if (!skeletonPromise) {
    skeletonPromise = (async () => {
      try {
        const res = await fetch(`${import.meta.env.BASE_URL}skins/skeleton.json`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as SkeletonData;
      } catch (err) {
        console.warn('Не удалось загрузить skeleton.json:', err);
        skeletonPromise = null;
        return null;
      }
    })();
  }
  return skeletonPromise;
}

/** Загружает 4x HD текстурный атлас скина и нарезает модульные части тела. Результат кэшируется. */
export function loadSkin(id: string): Promise<LoadedSkin | null> {
  let p = skinCache.get(id);
  if (!p) {
    p = (async () => {
      try {
        const loaded = await fetchSkinManifest(id);
        if (!loaded) throw new Error('Манифест не найден');
        const { manifest, viaApi } = loaded;
        const ver = getSkinVersion(id);
        const atlasUrl = viaApi
          ? resolveSkinAtlasUrl(id, manifest.atlas, ver)
          : appendVersionParam(skinAssetUrl(id, manifest.atlas), ver);
        loadedAtlasUrls.set(id, atlasUrl);
        const atlas = await Assets.load<Texture>({
          src: atlasUrl,
          data: { scaleMode: 'nearest' },
        });
        const parts: Partial<Record<RigPartName, Texture>> = {};
        for (const [partName, region] of Object.entries(manifest.parts) as [
          RigPartName,
          NonNullable<SkinManifest['parts'][RigPartName]>,
        ][]) {
          if (!region || region.w <= 0 || region.h <= 0) continue;
          parts[partName] = new Texture({
            source: atlas.source,
            frame: new Rectangle(region.x, region.y, region.w, region.h),
          });
        }
        return { manifest, atlas, parts };
      } catch (err) {
        console.warn(`Не удалось загрузить скин ${id}:`, err);
        skinCache.delete(id);
        return null;
      }
    })();
    skinCache.set(id, p);
  }
  return p;
}
