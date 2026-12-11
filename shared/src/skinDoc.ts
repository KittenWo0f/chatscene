import {
  isDefaultSkinSlotOrder,
  normalizeSkinSlotOrder,
  type AtlasRegion,
  type RigPartName,
  type RigSlotName,
  type SkinManifest,
} from './skins.js';

export const SKIN_SCHEMA_VERSION = 1;

export type SkinVisibility = 'public' | 'private' | 'hidden' | 'bot';

export const ALL_SKIN_PART_NAMES: readonly RigPartName[] = [
  'head',
  'headBlink',
  'head_wave',
  'head_dance',
  'head_sad',
  'head_laugh',
  'head_cheer',
  'head_angry',
  'head_sleep',
  'head_love',
  'head_panic',
  'torso',
  'armL',
  'armR',
  'legL',
  'legR',
  'hat',
  'faceAcc',
  'backAcc',
  'shadow',
];

export const REQUIRED_SKIN_PARTS: readonly RigPartName[] = ['head', 'torso', 'legL', 'legR'];

export interface SkinPartMeta {
  label: string;
  group: 'head' | 'body' | 'acc';
  required?: boolean;
  defaultSize: [number, number];
  defaultPivot: [number, number];
}

export const SKIN_PART_META: Readonly<Record<RigPartName, SkinPartMeta>> = {
  head: { label: 'Голова (обычная)', group: 'head', required: true, defaultSize: [32, 34], defaultPivot: [16, 29] },
  headBlink: { label: 'Голова (моргание)', group: 'head', defaultSize: [32, 34], defaultPivot: [16, 29] },
  head_wave: { label: 'Лицо: приветствие', group: 'head', defaultSize: [32, 34], defaultPivot: [16, 29] },
  head_dance: { label: 'Лицо: танец', group: 'head', defaultSize: [32, 34], defaultPivot: [16, 29] },
  head_sad: { label: 'Лицо: грусть', group: 'head', defaultSize: [32, 34], defaultPivot: [16, 29] },
  head_laugh: { label: 'Лицо: смех', group: 'head', defaultSize: [32, 34], defaultPivot: [16, 29] },
  head_cheer: { label: 'Лицо: радость', group: 'head', defaultSize: [32, 34], defaultPivot: [16, 29] },
  head_angry: { label: 'Лицо: злость', group: 'head', defaultSize: [32, 34], defaultPivot: [16, 29] },
  head_sleep: { label: 'Лицо: сон', group: 'head', defaultSize: [32, 34], defaultPivot: [16, 29] },
  head_love: { label: 'Лицо: любовь', group: 'head', defaultSize: [32, 34], defaultPivot: [16, 29] },
  head_panic: { label: 'Лицо: паника', group: 'head', defaultSize: [32, 34], defaultPivot: [16, 29] },
  torso: { label: 'Торс', group: 'body', required: true, defaultSize: [32, 26], defaultPivot: [16, 21] },
  armL: { label: 'Левая рука', group: 'body', defaultSize: [14, 24], defaultPivot: [7, 5] },
  armR: { label: 'Правая рука', group: 'body', defaultSize: [14, 24], defaultPivot: [7, 5] },
  legL: { label: 'Левая нога', group: 'body', required: true, defaultSize: [14, 22], defaultPivot: [7, 4] },
  legR: { label: 'Правая нога', group: 'body', required: true, defaultSize: [14, 22], defaultPivot: [7, 4] },
  shadow: { label: 'Тень', group: 'body', defaultSize: [32, 12], defaultPivot: [16, 6] },
  hat: { label: 'Шляпа / головной убор', group: 'acc', defaultSize: [36, 26], defaultPivot: [18, 20] },
  faceAcc: { label: 'Аксессуар лица (очки/маска)', group: 'acc', defaultSize: [32, 24], defaultPivot: [16, 16] },
  backAcc: { label: 'Аксессуар за спиной', group: 'acc', defaultSize: [32, 32], defaultPivot: [16, 16] },
};

export interface SkinMetadata {
  id: string;
  name: string;
  description: string;
  schemaVersion: number;
  isBuiltin: boolean;
  hasOverride?: boolean;
  basedOn?: string;
  createdAt: number;
  updatedAt: number;
  publishedAt: number | null;
}

export interface SkinAccessSettings {
  visibility: SkinVisibility;
  inDefaults: boolean;
  twitchLogins: string[];
}

export interface SkinDocument {
  schemaVersion: number;
  meta: SkinMetadata;
  rigScale: number;
  height: number;
  atlasUrl: string;
  parts: Partial<Record<RigPartName, AtlasRegion>>;
  /** Порядок отрисовки слоёв от заднего плана к переднему. */
  slotOrder?: RigSlotName[];
  access: SkinAccessSettings;
}

export interface SkinSummary {
  id: string;
  name: string;
  description: string;
  isBuiltin: boolean;
  hasOverride: boolean;
  basedOn?: string;
  hasDraft: boolean;
  isPublished: boolean;
  visibility: SkinVisibility;
  inDefaults: boolean;
  twitchLogins: string[];
  createdAt: number;
  updatedAt: number;
  publishedAt: number | null;
  rigScale: number;
  height: number;
  partsCount: number;
  atlasUrl: string;
  previewManifest: SkinManifest;
}

export interface SkinExportBundle {
  format: 'chatscene-skin-bundle';
  schemaVersion: number;
  skin: SkinDocument;
  atlasPngBase64?: string;
}

const SKIN_ID_RE = /^[a-z0-9_-]{1,48}$/i;
const TWITCH_LOGIN_RE = /^[a-z0-9_]{1,25}$/;
const PART_SET = new Set<RigPartName>(ALL_SKIN_PART_NAMES);
const VISIBILITY_SET = new Set<SkinVisibility>(['public', 'private', 'hidden', 'bot']);

export function isValidCustomSkinId(id: unknown): id is string {
  return typeof id === 'string' && SKIN_ID_RE.test(id);
}

export function normalizeTwitchLogin(raw: string): string | null {
  const clean = raw.trim().replace(/^@+/, '').toLowerCase();
  return TWITCH_LOGIN_RE.test(clean) ? clean : null;
}

export function parseTwitchLoginList(raw: unknown): string[] {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[\s,;]+/)
      : [];
  const out = new Set<string>();
  for (const item of arr) {
    if (typeof item !== 'string') continue;
    const norm = normalizeTwitchLogin(item);
    if (norm) out.add(norm);
    if (out.size >= 32) break;
  }
  return [...out];
}

export function isAllowedSkinAtlasUrl(src: string): boolean {
  if (typeof src !== 'string') return false;
  const s = src.trim();
  if (!s || s.length > 300) return false;
  if (s.includes('..') || s.includes('\\')) return false;
  if (/^atlas\.png(?:\?v=\d+)?$/i.test(s)) return true;
  if (/^skins\/[a-z0-9_-]+\/atlas\.png(?:\?v=\d+)?$/i.test(s)) return true;
  if (/^\/api\/skins\/[a-z0-9_-]+\/atlas\.png(?:\?v=\d+)?$/i.test(s)) return true;
  if (/^\/api\/admin\/skins\/[a-z0-9_-]+\/draft-atlas\.png(?:\?v=\d+)?$/i.test(s)) return true;
  return false;
}

export function skinDocToManifest(doc: SkinDocument, atlasOverride?: string): SkinManifest {
  const parts: Partial<Record<RigPartName, AtlasRegion>> = {};
  for (const key of ALL_SKIN_PART_NAMES) {
    const r = doc.parts[key];
    if (r) parts[key] = { ...r };
  }
  return {
    id: doc.meta.id,
    name: doc.meta.name,
    atlas: atlasOverride ?? doc.atlasUrl,
    rigScale: doc.rigScale,
    height: doc.height,
    parts,
    ...(doc.slotOrder && !isDefaultSkinSlotOrder(doc.slotOrder)
      ? { slotOrder: normalizeSkinSlotOrder(doc.slotOrder) }
      : {}),
    ...(doc.access.visibility === 'bot' ? { bot: true } : {}),
    ...(doc.access.visibility === 'private' ? { private: true } : {}),
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function finiteNum(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function parsePartRegion(v: unknown): AtlasRegion | null {
  if (!isRecord(v)) return null;
  if (typeof v.x !== 'number' || typeof v.y !== 'number' || typeof v.w !== 'number' || typeof v.h !== 'number') return null;
  if (![v.x, v.y, v.w, v.h].every(Number.isFinite) || v.w <= 0 || v.h <= 0) return null;
  const w = clamp(Math.round(v.w), 1, 2048);
  const h = clamp(Math.round(v.h), 1, 2048);
  const x = clamp(Math.round(v.x), 0, 4096);
  const y = clamp(Math.round(v.y), 0, 4096);
  const ax = typeof v.ax === 'number' && Number.isFinite(v.ax) ? clamp(Math.round(v.ax * 10) / 10, -256, 2048) : Math.round(w / 2);
  const ay = typeof v.ay === 'number' && Number.isFinite(v.ay) ? clamp(Math.round(v.ay * 10) / 10, -256, 2048) : Math.round(h / 2);
  const sx = typeof v.sx === 'number' && Number.isFinite(v.sx)
    ? clamp(Math.round(v.sx * 1000) / 1000, 0.05, 8)
    : undefined;
  const sy = typeof v.sy === 'number' && Number.isFinite(v.sy)
    ? clamp(Math.round(v.sy * 1000) / 1000, 0.05, 8)
    : undefined;
  return {
    x,
    y,
    w,
    h,
    ax,
    ay,
    ...(sx !== undefined && Math.abs(sx - 1) >= 0.001 ? { sx } : {}),
    ...(sy !== undefined && Math.abs(sy - 1) >= 0.001 ? { sy } : {}),
  };
}

export function migrateSkinDocument(raw: unknown): { ok: true; doc: SkinDocument } | { ok: false; errors: string[] } {
  if (!isRecord(raw)) {
    return { ok: false, errors: ['Файл скина должен быть JSON-объектом'] };
  }

  // Поддержка экспортированного пакета { format: 'chatscene-skin-bundle', skin: ... }
  if (raw.format === 'chatscene-skin-bundle' && isRecord(raw.skin)) {
    return migrateSkinDocument(raw.skin);
  }

  // v0: классический SkinManifest { id, name, atlas, rigScale, height, parts }
  if (raw.meta === undefined && typeof raw.id === 'string' && isRecord(raw.parts)) {
    const now = Date.now();
    const visibility: SkinVisibility = raw.bot ? 'bot' : raw.private ? 'private' : 'public';
    const migrated: Record<string, unknown> = {
      schemaVersion: SKIN_SCHEMA_VERSION,
      meta: {
        id: raw.id,
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : raw.id,
        description: '',
        schemaVersion: SKIN_SCHEMA_VERSION,
        isBuiltin: false,
        createdAt: now,
        updatedAt: now,
        publishedAt: null,
      },
      rigScale: finiteNum(raw.rigScale, 0.5),
      height: finiteNum(raw.height, 30),
      atlasUrl: typeof raw.atlas === 'string' ? raw.atlas : 'atlas.png',
      parts: raw.parts,
      ...(Array.isArray(raw.slotOrder) ? { slotOrder: raw.slotOrder } : {}),
      access: {
        visibility,
        inDefaults: visibility === 'public',
        twitchLogins: [],
      },
    };
    return migrateSkinDocument(migrated);
  }

  const errors: string[] = [];
  const schemaVer = typeof raw.schemaVersion === 'number' ? raw.schemaVersion : SKIN_SCHEMA_VERSION;
  if (!Number.isInteger(schemaVer) || schemaVer < 1 || schemaVer > SKIN_SCHEMA_VERSION) {
    errors.push(`Неподдерживаемая версия схемы скина: ${String(raw.schemaVersion)}`);
  }

  const rawMeta = isRecord(raw.meta) ? raw.meta : null;
  if (!rawMeta) {
    errors.push('Отсутствует раздел meta (метаданные скина)');
  }
  const id = rawMeta && isValidCustomSkinId(rawMeta.id) ? rawMeta.id : '';
  if (!id) errors.push('meta.id должен содержать 1–48 символов (латиница, цифры, _ или -)');
  const name = rawMeta && typeof rawMeta.name === 'string' ? rawMeta.name.trim().slice(0, 64) : '';
  if (!name) errors.push('Укажите название скина (meta.name)');

  const now = Date.now();
  const meta: SkinMetadata = {
    id: id || 'custom_skin',
    name: name || 'Новый скин',
    description: rawMeta && typeof rawMeta.description === 'string' ? rawMeta.description.trim().slice(0, 300) : '',
    schemaVersion: SKIN_SCHEMA_VERSION,
    isBuiltin: Boolean(rawMeta?.isBuiltin),
    ...(rawMeta?.hasOverride !== undefined ? { hasOverride: Boolean(rawMeta.hasOverride) } : {}),
    ...(rawMeta && typeof rawMeta.basedOn === 'string' && isValidCustomSkinId(rawMeta.basedOn)
      ? { basedOn: rawMeta.basedOn }
      : {}),
    createdAt: finiteNum(rawMeta?.createdAt, now),
    updatedAt: finiteNum(rawMeta?.updatedAt, now),
    publishedAt: typeof rawMeta?.publishedAt === 'number' && Number.isFinite(rawMeta.publishedAt) ? rawMeta.publishedAt : null,
  };

  const rigScale = clamp(Math.round(finiteNum(raw.rigScale, 0.5) * 1000) / 1000, 0.1, 2.5);
  const height = clamp(Math.round(finiteNum(raw.height, 30)), 14, 96);

  const rawAtlas = typeof raw.atlasUrl === 'string' ? raw.atlasUrl.trim() : typeof raw.atlas === 'string' ? raw.atlas.trim() : 'atlas.png';
  const atlasUrl = rawAtlas || 'atlas.png';
  if (!isAllowedSkinAtlasUrl(atlasUrl)) {
    errors.push('Некорректный путь к атласу скина (atlasUrl)');
  }

  const parts: Partial<Record<RigPartName, AtlasRegion>> = {};
  if (!isRecord(raw.parts)) {
    errors.push('Отсутствует раздел parts (части скина)');
  } else {
    for (const [k, v] of Object.entries(raw.parts)) {
      if (!PART_SET.has(k as RigPartName)) continue;
      if (v === undefined || v === null) continue;
      const parsed = parsePartRegion(v);
      if (!parsed) {
        errors.push(`Некорректная область атласа для части "${k}"`);
        continue;
      }
      parts[k as RigPartName] = parsed;
    }
  }

  const rawAcc = isRecord(raw.access) ? raw.access : {};
  const vis: SkinVisibility = typeof rawAcc.visibility === 'string' && VISIBILITY_SET.has(rawAcc.visibility as SkinVisibility)
    ? (rawAcc.visibility as SkinVisibility)
    : 'public';
  const access: SkinAccessSettings = {
    visibility: vis,
    inDefaults: typeof rawAcc.inDefaults === 'boolean' ? rawAcc.inDefaults : vis === 'public',
    twitchLogins: parseTwitchLoginList(rawAcc.twitchLogins),
  };

  const slotOrder = Array.isArray(raw.slotOrder) ? normalizeSkinSlotOrder(raw.slotOrder) : undefined;

  if (errors.length > 0) return { ok: false, errors: [...new Set(errors)] };
  return {
    ok: true,
    doc: {
      schemaVersion: SKIN_SCHEMA_VERSION,
      meta,
      rigScale,
      height,
      atlasUrl,
      parts,
      ...(slotOrder && !isDefaultSkinSlotOrder(slotOrder) ? { slotOrder } : {}),
      access,
    },
  };
}

export function parseSkinBundleJson(jsonText: string): { ok: true; doc: SkinDocument; atlasPngBase64?: string } | { ok: false; errors: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch (err) {
    return { ok: false, errors: [`Некорректный JSON: ${err instanceof Error ? err.message : 'синтаксическая ошибка'}`] };
  }
  const res = migrateSkinDocument(raw);
  if (!res.ok) return res;
  const atlasPngBase64 = isRecord(raw) && typeof raw.atlasPngBase64 === 'string' ? raw.atlasPngBase64 : undefined;
  return { ok: true, doc: res.doc, ...(atlasPngBase64 ? { atlasPngBase64 } : {}) };
}

export function missingRequiredSkinParts(doc: Pick<SkinDocument, 'parts'>): RigPartName[] {
  return REQUIRED_SKIN_PARTS.filter((k) => {
    const r = doc.parts[k];
    return !r || r.w <= 0 || r.h <= 0;
  });
}

export function createBlankSkinDocument(id: string, name: string, now = Date.now()): SkinDocument {
  return {
    schemaVersion: SKIN_SCHEMA_VERSION,
    meta: {
      id,
      name,
      description: 'Пользовательский скин',
      schemaVersion: SKIN_SCHEMA_VERSION,
      isBuiltin: false,
      hasOverride: false,
      createdAt: now,
      updatedAt: now,
      publishedAt: null,
    },
    rigScale: 0.5,
    height: 30,
    atlasUrl: `/api/skins/${encodeURIComponent(id)}/atlas.png`,
    parts: {},
    access: {
      visibility: 'public',
      inDefaults: false,
      twitchLogins: [],
    },
  };
}
