import { Assets, Rectangle, Texture } from 'pixi.js';
import type { AnimName, SkinManifest } from '@chatscene/shared';

export interface LoadedSkin {
  manifest: SkinManifest;
  /** frames[anim][i] */
  frames: Record<AnimName, Texture[]>;
}

const cache = new Map<string, Promise<LoadedSkin | null>>();

function skinUrl(id: string, file: string): string {
  return `${import.meta.env.BASE_URL}skins/${encodeURIComponent(id)}/${file}`;
}

/** Загружает скин (манифест + спрайт-лист) и нарезает кадры. Результат кэшируется. */
export function loadSkin(id: string): Promise<LoadedSkin | null> {
  let p = cache.get(id);
  if (!p) {
    p = (async () => {
      try {
        const res = await fetch(skinUrl(id, 'manifest.json'));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const manifest = (await res.json()) as SkinManifest;
        const sheet = await Assets.load<Texture>({ src: skinUrl(id, manifest.sheet), data: { scaleMode: 'nearest' } });
        const slice = (row: number, frames: number): Texture[] =>
          Array.from(
            { length: frames },
            (_, i) =>
              new Texture({
                source: sheet.source,
                frame: new Rectangle(i * manifest.frameWidth, row * manifest.frameHeight, manifest.frameWidth, manifest.frameHeight),
              }),
          );
        return {
          manifest,
          frames: {
            idle: slice(manifest.anims.idle.row, manifest.anims.idle.frames),
            walk: slice(manifest.anims.walk.row, manifest.anims.walk.frames),
          },
        };
      } catch (err) {
        console.warn(`Не удалось загрузить скин ${id}:`, err);
        return null;
      }
    })();
    cache.set(id, p);
  }
  return p;
}
