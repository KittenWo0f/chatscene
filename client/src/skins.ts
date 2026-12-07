import { Assets, Rectangle, Texture } from 'pixi.js';
import type { RigPartName, SkeletonData, SkinManifest } from '@chatscene/shared';

export interface LoadedSkin {
  manifest: SkinManifest;
  atlas: Texture;
  parts: Partial<Record<RigPartName, Texture>>;
}

const skinCache = new Map<string, Promise<LoadedSkin | null>>();
let skeletonPromise: Promise<SkeletonData | null> | null = null;

export function skinAssetUrl(id: string, file: string): string {
  return `${import.meta.env.BASE_URL}skins/${encodeURIComponent(id)}/${file}`;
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
        const res = await fetch(skinAssetUrl(id, 'manifest.json'));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const manifest = (await res.json()) as SkinManifest;
        const atlas = await Assets.load<Texture>({
          src: skinAssetUrl(id, manifest.atlas),
          data: { scaleMode: 'nearest' },
        });
        const parts: Partial<Record<RigPartName, Texture>> = {};
        for (const [partName, region] of Object.entries(manifest.parts) as [RigPartName, NonNullable<SkinManifest['parts'][RigPartName]>][]) {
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
