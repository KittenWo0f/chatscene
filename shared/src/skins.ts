/** Манифест скина (спрайт-лист + анимации). Каталог: client/public/skins/<id>/manifest.json */

export interface AnimDef {
  /** Строка в спрайт-листе (0-based). */
  row: number;
  frames: number;
  fps: number;
}

export interface SkinManifest {
  id: string;
  name: string;
  /** Файл спрайт-листа рядом с манифестом. */
  sheet: string;
  frameWidth: number;
  frameHeight: number;
  /** Точка «ног» внутри кадра (якорь), в пикселях. */
  anchor: { x: number; y: number };
  anims: { idle: AnimDef; walk: AnimDef };
  /** Скин-робот для ботов. */
  bot?: boolean;
  /** Закрытый скин (этап 3). */
  private?: boolean;
}

/** Индекс каталога: client/public/skins/index.json */
export interface SkinIndex {
  skins: string[];
}

/** Именные скины чатеров (Twitch login в нижнем регистре → id скина). */
export const PERSONAL_SKINS: Readonly<Record<string, string>> = {
  hrrh2008: 'hrrh2008',
  breidenbacher: 'breidenbacher',
  kittenwo0f: 'kittenwo0f',
  flaming_255: 'flaming_255',
  garones: 'garones',
  alina_kolokol4ik: 'alina_kolokol4ik',
  lyaden_: 'lyaden_',
  yuriygr: 'yuriygr',
  devka_is_gone: 'devka_is_gone',
  gateau_paresseux: 'gateau_paresseux',
  demyanim: 'demyanim',
  al6otros: 'al6otros',
  evglenagreene: 'evglenagreene',
  moobotsosi: 'moobotsosi',
  gufather: 'gufather',
  gufovicky: 'gufovicky',
};

/** Возвращает именной скин чатера по логину Twitch или null, если его нет. */
export function personalSkinFor(login?: string | null): string | null {
  if (!login) return null;
  return PERSONAL_SKINS[login.trim().toLowerCase()] ?? null;
}

/** Детерминированный FNV-1a хэш строки (для скина по умолчанию). */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Скин по умолчанию — именной по логину либо детерминированно по user id среди переданных. */
export function defaultSkinFor(userId: string, skinIds: readonly string[], login?: string | null): string {
  const personal = personalSkinFor(login);
  if (personal) return personal;
  if (skinIds.length === 0) throw new Error('Пустой список скинов');
  return skinIds[hashString(userId) % skinIds.length]!;
}
