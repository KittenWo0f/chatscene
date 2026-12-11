import {
  isWalkable,
  pointInRect,
  validateLocation,
  type BenchSpec,
  type Location,
  type Rect,
  type SnowmanSpec,
  type Vec2,
} from './location.js';
import { defaultInteractiveForAsset, type InteractiveBehavior } from './sceneAssets.js';

export const SCENE_SCHEMA_VERSION = 1;
export const SCENE_BASE_WIDTH = 640;
export const SCENE_BASE_HEIGHT = 360;

export type SceneAnchor =
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'center-left'
  | 'center'
  | 'center-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right';

export type SceneAssetUnit = 'px' | '%';

export interface SceneMetadata {
  id: string;
  name: string;
  description: string;
  schemaVersion: number;
  isBuiltin: boolean;
  basedOn?: string;
  createdAt: number;
  updatedAt: number;
  publishedAt: number | null;
}

export interface GradientStop {
  offset: number;
  color: string;
}

export type SceneBackground =
  | {
      kind: 'solid';
      color: string;
      blur?: number;
      dim?: number;
    }
  | {
      kind: 'gradient';
      angle: number;
      stops: GradientStop[];
      blur?: number;
      dim?: number;
    }
  | {
      kind: 'image';
      src: string;
      fit?: 'cover' | 'contain' | 'stretch';
      blur?: number;
      dim?: number;
    };

export type SceneAssetInteractiveKind = 'none' | InteractiveBehavior;

export interface SceneAssetInstance {
  id: string;
  name: string;
  kind: 'preset' | 'upload' | 'legacy';
  assetKey: string;
  groupId?: string | null;
  unit: SceneAssetUnit;
  anchor: SceneAnchor;
  x: number;
  y: number;
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
  opacity: number;
  flipX: boolean;
  flipY: boolean;
  tint?: string;
  variant?: string;
  partColors?: Record<string, string>;
  interactive?: SceneAssetInteractiveKind;
  interactiveObstacle?: boolean;
  hidden: boolean;
  locked: boolean;
  zOrder: number;
}

export interface SceneGroup {
  id: string;
  name: string;
  collapsed?: boolean;
  locked?: boolean;
  hidden?: boolean;
}

export type SceneEffectType =
  | 'snowfall'
  | 'twinkle'
  | 'glow'
  | 'fog'
  | 'bokeh'
  | 'parallax'
  | 'colorGrading'
  | 'smoke';

export interface SceneEffect {
  id: string;
  name: string;
  type: SceneEffectType;
  target: 'scene' | 'asset';
  assetId?: string | null;
  enabled: boolean;
  params: Record<string, unknown>;
}

export interface SceneSettings {
  width: number;
  height: number;
  enableSnowballs: boolean;
  mouseParallax: number;
  respectReducedMotion: boolean;
}

export interface SceneNavigation {
  walkable: Rect[];
  obstacles: Rect[];
  bench?: { hitArea: Rect; seats: Vec2[] };
  snowman?: Vec2;
  christmasTree?: Vec2;
  entrance: Vec2;
  exit: Vec2;
  idleSpots: Vec2[];
  gatherSpots: Vec2[];
}

export interface SceneDocument {
  schemaVersion: number;
  meta: SceneMetadata;
  settings: SceneSettings;
  background: SceneBackground;
  assets: SceneAssetInstance[];
  groups: SceneGroup[];
  effects: SceneEffect[];
  navigation: SceneNavigation;
}

export interface SceneSummary {
  id: string;
  name: string;
  description: string;
  isBuiltin: boolean;
  basedOn?: string;
  hasDraft: boolean;
  isPublished: boolean;
  createdAt: number;
  updatedAt: number;
  publishedAt: number | null;
  previewDoc: SceneDocument;
}

export interface SceneRouteAssignment {
  route: string;
  label: string;
  sceneId: string;
}

export interface SceneRouteConfig {
  defaultSceneId: string;
  routes: SceneRouteAssignment[];
}

export interface CustomAssetEntry {
  id: string;
  name: string;
  mime: 'image/png' | 'image/svg+xml' | 'image/jpeg' | 'image/webp';
  usage?: 'asset' | 'background';
  url: string;
  width: number;
  height: number;
  createdAt: number;
}

const SCENE_ID_RE = /^[a-z0-9_-]{1,64}$/i;
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export function isValidSceneId(id: unknown): id is string {
  return typeof id === 'string' && SCENE_ID_RE.test(id);
}

export function anchorOffsets(anchor: SceneAnchor): [number, number] {
  switch (anchor) {
    case 'top-left':
      return [0, 0];
    case 'top-center':
      return [0.5, 0];
    case 'top-right':
      return [1, 0];
    case 'center-left':
      return [0, 0.5];
    case 'center':
      return [0.5, 0.5];
    case 'center-right':
      return [1, 0.5];
    case 'bottom-left':
      return [0, 1];
    case 'bottom-center':
      return [0.5, 1];
    case 'bottom-right':
      return [1, 1];
  }
}

export interface ResolvedAssetRect {
  /** Позиция якоря в пикселях сцены. */
  x: number;
  y: number;
  /** Размер без scaleX/scaleY в пикселях сцены. */
  width: number;
  height: number;
  /** Масштабированный размер в пикселях сцены. */
  scaledWidth: number;
  scaledHeight: number;
  /** Координаты левого верхнего угла (без поворота) в пикселях сцены. */
  left: number;
  top: number;
  ax: number;
  ay: number;
}

export function resolveAssetRect(
  asset: Pick<SceneAssetInstance, 'unit' | 'anchor' | 'x' | 'y' | 'width' | 'height' | 'scaleX' | 'scaleY'>,
  sceneW = SCENE_BASE_WIDTH,
  sceneH = SCENE_BASE_HEIGHT,
): ResolvedAssetRect {
  const [ax, ay] = anchorOffsets(asset.anchor);
  const pxX = asset.unit === '%' ? (asset.x / 100) * sceneW : asset.x;
  const pxY = asset.unit === '%' ? (asset.y / 100) * sceneH : asset.y;
  const width = Math.max(1, asset.unit === '%' ? (asset.width / 100) * sceneW : asset.width);
  const height = Math.max(1, asset.unit === '%' ? (asset.height / 100) * sceneH : asset.height);
  const sx = Math.abs(asset.scaleX || 1);
  const sy = Math.abs(asset.scaleY || 1);
  const scaledWidth = width * sx;
  const scaledHeight = height * sy;
  return {
    x: pxX,
    y: pxY,
    width,
    height,
    scaledWidth,
    scaledHeight,
    left: pxX - ax * scaledWidth,
    top: pxY - ay * scaledHeight,
    ax,
    ay,
  };
}

export function convertAssetUnit(
  asset: SceneAssetInstance,
  nextUnit: SceneAssetUnit,
  sceneW = SCENE_BASE_WIDTH,
  sceneH = SCENE_BASE_HEIGHT,
): SceneAssetInstance {
  if (asset.unit === nextUnit) return asset;
  const r = resolveAssetRect(asset, sceneW, sceneH);
  const round2 = (n: number): number => Math.round(n * 100) / 100;
  if (nextUnit === '%') {
    return {
      ...asset,
      unit: '%',
      x: round2((r.x / sceneW) * 100),
      y: round2((r.y / sceneH) * 100),
      width: round2((r.width / sceneW) * 100),
      height: round2((r.height / sceneH) * 100),
    };
  }
  return {
    ...asset,
    unit: 'px',
    x: round2(r.x),
    y: round2(r.y),
    width: round2(r.width),
    height: round2(r.height),
  };
}

export function isAllowedSceneMediaUrl(src: string): boolean {
  if (typeof src !== 'string') return false;
  const s = src.trim();
  if (!s || s.length > 300) return false;
  if (s.includes('..') || s.includes('\\')) return false;
  if (/^locations\/[a-z0-9_-]+\/[a-z0-9_.-]+\.(png|svg|webp|jpg|jpeg)$/i.test(s)) return true;
  if (/^\/api\/scene-assets\/uploads\/[a-z0-9_-]+\.(png|svg|webp|jpg|jpeg)$/i.test(s)) return true;
  return false;
}

export function effectiveAssetInteractive(
  asset: Pick<SceneAssetInstance, 'kind' | 'assetKey' | 'interactive'>,
): InteractiveBehavior | null {
  if (asset.interactive === 'none') return null;
  if (asset.interactive === 'bench' || asset.interactive === 'snowman' || asset.interactive === 'christmasTree') {
    return asset.interactive;
  }
  return defaultInteractiveForAsset(asset.kind, asset.assetKey);
}

export type DerivedAssetInteraction =
  | { kind: 'bench'; assetId: string; obstacle: Rect | null; bench: BenchSpec }
  | { kind: 'snowman'; assetId: string; obstacle: Rect | null; snowman: SnowmanSpec }
  | { kind: 'christmasTree'; assetId: string; obstacle: Rect | null; pos: Vec2 };

const round1 = (n: number): number => Math.round(n * 10) / 10;

export function deriveAssetInteraction(
  asset: SceneAssetInstance,
  sceneW = SCENE_BASE_WIDTH,
  sceneH = SCENE_BASE_HEIGHT,
): DerivedAssetInteraction | null {
  if (asset.hidden) return null;
  const kind = effectiveAssetInteractive(asset);
  if (!kind) return null;

  const r = resolveAssetRect(asset, sceneW, sceneH);
  const left = r.left;
  const top = r.top;
  const w = r.scaledWidth;
  const h = r.scaledHeight;
  const cx = left + w / 2;
  const bottom = top + h;
  const withObstacle = asset.interactiveObstacle !== false;

  if (kind === 'bench') {
    const obsH = Math.max(6, Math.min(20, round1(h * 0.38)));
    const obsW = Math.max(12, round1(w * 0.84));
    const obsX = round1(left + (w - obsW) / 2);
    const maxObsY = Math.max(0, sceneH - 4 - obsH);
    const obsY = Math.min(maxObsY, round1(bottom - obsH - Math.min(4, h * 0.06)));
    const obstacle: Rect | null = withObstacle ? { x: obsX, y: obsY, w: obsW, h: obsH } : null;

    const seatY = Math.min(sceneH - 2, round1(obsY + obsH + 2));
    const seatCount = w >= 74 ? 3 : w >= 36 ? 2 : 1;
    const seats: Vec2[] = [];
    for (let i = 0; i < seatCount; i++) {
      const t = seatCount === 1 ? 0.5 : 0.28 + (i / (seatCount - 1)) * 0.44;
      seats.push({ x: round1(left + w * t), y: seatY });
    }
    const hitArea: Rect = {
      x: round1(Math.max(0, left - 2)),
      y: round1(Math.max(0, top - 2)),
      w: round1(w + 4),
      h: round1(Math.max(h + 6, seatY - top + 6)),
    };
    return { kind: 'bench', assetId: asset.id, obstacle, bench: { hitArea, seats } };
  }

  if (kind === 'snowman') {
    if (asset.kind === 'legacy' && asset.assetKey === 'locations/winter/snowman.png') {
      const posY = round1(bottom - h * (5 / 31));
      const scale = Math.round((h / 31) * 100) / 100;
      const obstacle: Rect | null = withObstacle
        ? {
            x: round1(cx - w * 0.5),
            y: round1(posY - h * (24 / 31)),
            w: round1(w),
            h: round1(h * (24 / 31)),
          }
        : null;
      return {
        kind: 'snowman',
        assetId: asset.id,
        obstacle,
        snowman: { id: asset.id, x: round1(cx), y: posY, scale },
      };
    }
    const posY = round1(bottom - h * 0.08);
    const scale = Math.max(0.5, Math.min(3, Math.round((h / 34) * 100) / 100));
    const obstacle: Rect | null = withObstacle
      ? {
          x: round1(cx - w * 0.36),
          y: round1(bottom - h * 0.68),
          w: round1(Math.max(10, w * 0.72)),
          h: round1(Math.max(8, h * 0.58)),
        }
      : null;
    return {
      kind: 'snowman',
      assetId: asset.id,
      obstacle,
      snowman: { id: asset.id, x: round1(cx), y: posY, scale },
    };
  }

  // christmasTree
  if (asset.kind === 'legacy' && asset.assetKey === 'locations/winter/tree.png') {
    const pos: Vec2 = { x: round1(left + w * 0.5), y: round1(top + h * (256 / 360)) };
    const obstacle: Rect | null = withObstacle
      ? {
          x: round1(pos.x - w * (36 / 640)),
          y: round1(pos.y - h * (12 / 360)),
          w: round1(w * (72 / 640)),
          h: round1(h * (18 / 360)),
        }
      : null;
    return { kind: 'christmasTree', assetId: asset.id, obstacle, pos };
  }

  const pos: Vec2 = { x: round1(cx), y: round1(bottom - h * 0.06) };
  const obstacle: Rect | null = withObstacle
    ? {
        x: round1(cx - w * 0.34),
        y: round1(bottom - h * 0.22),
        w: round1(Math.max(12, w * 0.68)),
        h: round1(Math.max(8, h * 0.18)),
      }
    : null;
  return { kind: 'christmasTree', assetId: asset.id, obstacle, pos };
}

/**
 * Вычисляет Z-глубину ассета в живой сцене в той же системе координат, что и персонажи (`body.zIndex = y`).
 * Для скамеек глубина ставится чуть выше линии сидений (`minSeatY - 1`), чтобы сидящий персонаж всегда был перед скамейкой,
 * а проходящий за спинкой — за ней.
 */
export function resolveAssetWorldZIndex(
  asset: SceneAssetInstance,
  sceneW = SCENE_BASE_WIDTH,
  sceneH = SCENE_BASE_HEIGHT,
): number {
  const rect = resolveAssetRect(asset, sceneW, sceneH);
  const bottom = rect.top + rect.scaledHeight;
  const tie = Math.max(-0.4, Math.min(0.4, asset.zOrder * 0.0001));

  const d = deriveAssetInteraction(asset.hidden ? { ...asset, hidden: false } : asset, sceneW, sceneH);
  if (d?.kind === 'bench') {
    const minSeatY = d.bench.seats.reduce((m, s) => Math.min(m, s.y), bottom);
    return minSeatY - 1 + tie;
  }
  if (d?.kind === 'christmasTree') {
    return d.pos.y + tie;
  }
  if (d?.kind === 'snowman') {
    return d.snowman.y + tie;
  }
  if (asset.zOrder < 0) return asset.zOrder;
  if (asset.kind === 'preset' && asset.assetKey === 'pond') {
    return Math.max(0, rect.top - 1) + tie;
  }
  return bottom + tie;
}

export function sceneToLocation(doc: SceneDocument): Location {
  const bgSrc = doc.background.kind === 'image' ? doc.background.src : 'locations/town/bg.png';
  const nav = doc.navigation;
  const groupHidden = new Set(doc.groups.filter((g) => g.hidden).map((g) => g.id));

  const obstacles: Rect[] = nav.obstacles.map((r) => ({ ...r }));
  const snowmen: SnowmanSpec[] = [];
  const christmasTrees: Vec2[] = [];
  const rawBenches: BenchSpec[] = [];

  if (nav.bench) {
    rawBenches.push({
      hitArea: { ...nav.bench.hitArea },
      seats: nav.bench.seats.map((s) => ({ ...s })),
    });
  }

  const derivedBenches: BenchSpec[] = [];
  for (const a of doc.assets) {
    if (a.hidden || (a.groupId && groupHidden.has(a.groupId))) continue;
    const d = deriveAssetInteraction(a, doc.settings.width, doc.settings.height);
    if (!d) continue;
    if (d.obstacle) obstacles.push(d.obstacle);
    if (d.kind === 'bench') derivedBenches.push(d.bench);
    else if (d.kind === 'snowman') snowmen.push(d.snowman);
    else if (d.kind === 'christmasTree') christmasTrees.push(d.pos);
  }

  for (const b of derivedBenches) {
    const validSeats = b.seats.filter(
      (s) => nav.walkable.some((r) => pointInRect(s, r)) && !obstacles.some((o) => pointInRect(s, o)),
    );
    if (validSeats.length > 0) {
      rawBenches.push({ hitArea: b.hitArea, seats: validSeats });
    }
  }

  if (snowmen.length === 0 && nav.snowman) {
    snowmen.push({ id: 'legacy-snowman', x: nav.snowman.x, y: nav.snowman.y, scale: 1 });
  }
  if (nav.christmasTree && !christmasTrees.some((t) => Math.hypot(t.x - nav.christmasTree!.x, t.y - nav.christmasTree!.y) < 4)) {
    christmasTrees.push({ ...nav.christmasTree });
  }

  const primarySnowman: Vec2 | undefined = snowmen[0]
    ? { x: snowmen[0].x, y: snowmen[0].y }
    : nav.snowman
      ? { ...nav.snowman }
      : undefined;
  const primaryTree: Vec2 | undefined = christmasTrees[0]
    ? { ...christmasTrees[0] }
    : nav.christmasTree
      ? { ...nav.christmasTree }
      : undefined;
  const primaryBench = rawBenches[0];

  return {
    id: doc.meta.id,
    name: doc.meta.name,
    width: doc.settings.width,
    height: doc.settings.height,
    background: bgSrc,
    enableSnowballs: doc.settings.enableSnowballs || snowmen.length > 0,
    ...(primaryTree ? { christmasTree: primaryTree } : {}),
    ...(christmasTrees.length > 0 ? { christmasTrees } : {}),
    ...(primarySnowman ? { snowman: primarySnowman } : {}),
    ...(snowmen.length > 0 ? { snowmen } : {}),
    walkable: nav.walkable.map((r) => ({ ...r })),
    obstacles,
    ...(primaryBench ? { bench: primaryBench } : {}),
    ...(rawBenches.length > 0 ? { benches: rawBenches } : {}),
    entrance: { ...nav.entrance },
    exit: { ...nav.exit },
    idleSpots: nav.idleSpots.map((p) => ({ ...p })),
    gatherSpots: nav.gatherSpots.map((p) => ({ ...p })),
  };
}

function finiteNum(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseRect(v: unknown): Rect | null {
  if (!isRecord(v)) return null;
  if (typeof v.x !== 'number' || typeof v.y !== 'number' || typeof v.w !== 'number' || typeof v.h !== 'number') return null;
  if (![v.x, v.y, v.w, v.h].every(Number.isFinite) || v.w <= 0 || v.h <= 0) return null;
  return { x: Math.round(v.x * 10) / 10, y: Math.round(v.y * 10) / 10, w: Math.round(v.w * 10) / 10, h: Math.round(v.h * 10) / 10 };
}

function parseVec2(v: unknown): Vec2 | null {
  if (!isRecord(v)) return null;
  if (typeof v.x !== 'number' || typeof v.y !== 'number' || !Number.isFinite(v.x) || !Number.isFinite(v.y)) return null;
  return { x: Math.round(v.x * 10) / 10, y: Math.round(v.y * 10) / 10 };
}

const VALID_ANCHORS = new Set<SceneAnchor>([
  'top-left',
  'top-center',
  'top-right',
  'center-left',
  'center',
  'center-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
]);

const VALID_EFFECTS = new Set<SceneEffectType>([
  'snowfall',
  'twinkle',
  'glow',
  'fog',
  'bokeh',
  'parallax',
  'colorGrading',
  'smoke',
]);

/**
 * Мигрирует устаревший (v0 Location или старые версии) / сырой JSON в SceneDocument v1
 * с подробными сообщениями об ошибках на русском языке.
 */
export function migrateSceneDocument(raw: unknown): { ok: true; doc: SceneDocument } | { ok: false; errors: string[] } {
  if (!isRecord(raw)) {
    return { ok: false, errors: ['Файл сцены должен быть JSON-объектом'] };
  }

  // v0: формат старого Location (без meta/background как объекта)
  if (raw.schemaVersion === undefined && typeof raw.id === 'string' && typeof raw.background === 'string' && Array.isArray(raw.walkable)) {
    const now = Date.now();
    const migrated: Record<string, unknown> = {
      schemaVersion: SCENE_SCHEMA_VERSION,
      meta: {
        id: raw.id,
        name: typeof raw.name === 'string' ? raw.name : raw.id,
        description: '',
        schemaVersion: SCENE_SCHEMA_VERSION,
        isBuiltin: false,
        createdAt: now,
        updatedAt: now,
        publishedAt: null,
      },
      settings: {
        width: finiteNum(raw.width, SCENE_BASE_WIDTH),
        height: finiteNum(raw.height, SCENE_BASE_HEIGHT),
        enableSnowballs: Boolean(raw.enableSnowballs ?? raw.id === 'winter'),
        mouseParallax: 0,
        respectReducedMotion: true,
      },
      background: {
        kind: 'image',
        src: raw.background,
        fit: 'stretch',
        blur: 0,
        dim: 0,
      },
      assets: [],
      groups: [],
      effects: [],
      navigation: {
        walkable: raw.walkable,
        obstacles: Array.isArray(raw.obstacles) ? raw.obstacles : [],
        ...(raw.bench ? { bench: raw.bench } : {}),
        ...(raw.snowman ? { snowman: raw.snowman } : {}),
        ...(raw.christmasTree ? { christmasTree: raw.christmasTree } : {}),
        entrance: raw.entrance,
        exit: raw.exit,
        idleSpots: Array.isArray(raw.idleSpots) ? raw.idleSpots : [],
        gatherSpots: Array.isArray(raw.gatherSpots) ? raw.gatherSpots : [],
      },
    };
    return migrateSceneDocument(migrated);
  }

  const errors: string[] = [];
  const schemaVer = typeof raw.schemaVersion === 'number' ? raw.schemaVersion : SCENE_SCHEMA_VERSION;
  if (!Number.isInteger(schemaVer) || schemaVer < 1 || schemaVer > SCENE_SCHEMA_VERSION) {
    errors.push(`Неподдерживаемая версия схемы: ${String(raw.schemaVersion)}`);
  }

  // meta
  const rawMeta = isRecord(raw.meta) ? raw.meta : null;
  if (!rawMeta) {
    errors.push('Отсутствует раздел meta (метаданные сцены)');
  }
  const id = rawMeta && isValidSceneId(rawMeta.id) ? rawMeta.id : '';
  if (!id) errors.push('meta.id должен содержать 1–64 символа (латиница, цифры, _ или -)');
  const name = rawMeta && typeof rawMeta.name === 'string' ? rawMeta.name.trim().slice(0, 80) : '';
  if (!name) errors.push('Укажите название сцены (meta.name)');

  const now = Date.now();
  const meta: SceneMetadata = {
    id: id || 'custom_scene',
    name: name || 'Новая сцена',
    description: rawMeta && typeof rawMeta.description === 'string' ? rawMeta.description.trim().slice(0, 400) : '',
    schemaVersion: SCENE_SCHEMA_VERSION,
    isBuiltin: Boolean(rawMeta?.isBuiltin),
    ...(rawMeta && typeof rawMeta.basedOn === 'string' && isValidSceneId(rawMeta.basedOn) ? { basedOn: rawMeta.basedOn } : {}),
    createdAt: finiteNum(rawMeta?.createdAt, now),
    updatedAt: finiteNum(rawMeta?.updatedAt, now),
    publishedAt: typeof rawMeta?.publishedAt === 'number' && Number.isFinite(rawMeta.publishedAt) ? rawMeta.publishedAt : null,
  };

  // settings
  const rawSet = isRecord(raw.settings) ? raw.settings : {};
  const settings: SceneSettings = {
    width: clamp(Math.round(finiteNum(rawSet.width, SCENE_BASE_WIDTH)), 320, 1920),
    height: clamp(Math.round(finiteNum(rawSet.height, SCENE_BASE_HEIGHT)), 200, 1080),
    enableSnowballs: Boolean(rawSet.enableSnowballs),
    mouseParallax: clamp(finiteNum(rawSet.mouseParallax, 0), 0, 24),
    respectReducedMotion: rawSet.respectReducedMotion !== false,
  };

  // background
  const rawBg = isRecord(raw.background) ? raw.background : null;
  let background: SceneBackground = { kind: 'solid', color: '#14161a', blur: 0, dim: 0 };
  if (!rawBg || typeof rawBg.kind !== 'string') {
    errors.push('Отсутствует или некорректен раздел background');
  } else if (rawBg.kind === 'solid') {
    const col = typeof rawBg.color === 'string' && HEX_RE.test(rawBg.color) ? rawBg.color : '';
    if (!col) errors.push('background.color должен быть в формате #rrggbb');
    background = {
      kind: 'solid',
      color: col || '#14161a',
      blur: clamp(finiteNum(rawBg.blur, 0), 0, 24),
      dim: clamp(finiteNum(rawBg.dim, 0), 0, 0.85),
    };
  } else if (rawBg.kind === 'gradient') {
    const stopsRaw = Array.isArray(rawBg.stops) ? rawBg.stops : [];
    const stops: GradientStop[] = [];
    for (const s of stopsRaw) {
      if (isRecord(s) && typeof s.offset === 'number' && Number.isFinite(s.offset) && typeof s.color === 'string' && HEX_RE.test(s.color)) {
        stops.push({ offset: clamp(s.offset, 0, 1), color: s.color });
      }
    }
    if (stops.length < 2) errors.push('Градиент фона должен содержать минимум 2 цвета (background.stops)');
    background = {
      kind: 'gradient',
      angle: clamp(finiteNum(rawBg.angle, 180), 0, 360),
      stops: stops.length >= 2 ? stops.sort((a, b) => a.offset - b.offset) : [{ offset: 0, color: '#0f172a' }, { offset: 1, color: '#1e293b' }],
      blur: clamp(finiteNum(rawBg.blur, 0), 0, 24),
      dim: clamp(finiteNum(rawBg.dim, 0), 0, 0.85),
    };
  } else if (rawBg.kind === 'image') {
    const src = typeof rawBg.src === 'string' ? rawBg.src.trim() : '';
    if (!isAllowedSceneMediaUrl(src)) {
      errors.push('background.src должен указывать на локальный фон или загруженное изображение');
    }
    const fit = rawBg.fit === 'cover' || rawBg.fit === 'contain' || rawBg.fit === 'stretch' ? rawBg.fit : 'stretch';
    background = {
      kind: 'image',
      src: isAllowedSceneMediaUrl(src) ? src : 'locations/town/bg.png',
      fit,
      blur: clamp(finiteNum(rawBg.blur, 0), 0, 24),
      dim: clamp(finiteNum(rawBg.dim, 0), 0, 0.85),
    };
  } else {
    errors.push(`Неизвестный тип фона: ${rawBg.kind}`);
  }

  // groups
  const groups: SceneGroup[] = [];
  if (Array.isArray(raw.groups)) {
    for (const g of raw.groups.slice(0, 64)) {
      if (!isRecord(g) || typeof g.id !== 'string' || !g.id.trim()) continue;
      groups.push({
        id: g.id.slice(0, 64),
        name: typeof g.name === 'string' && g.name.trim() ? g.name.trim().slice(0, 64) : 'Группа',
        collapsed: Boolean(g.collapsed),
        locked: Boolean(g.locked),
        hidden: Boolean(g.hidden),
      });
    }
  }

  // assets
  const assets: SceneAssetInstance[] = [];
  if (raw.assets !== undefined && !Array.isArray(raw.assets)) {
    errors.push('assets должен быть массивом');
  } else if (Array.isArray(raw.assets)) {
    if (raw.assets.length > 250) errors.push('Слишком много ассетов на сцене (максимум 250)');
    for (const item of raw.assets.slice(0, 250)) {
      if (!isRecord(item)) {
        errors.push('Элемент assets должен быть объектом');
        continue;
      }
      const aid = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 64) : '';
      const kind = item.kind === 'preset' || item.kind === 'upload' || item.kind === 'legacy' ? item.kind : 'preset';
      const assetKey = typeof item.assetKey === 'string' ? item.assetKey.trim() : '';
      if (!aid || !assetKey) {
        errors.push('Каждый ассет должен иметь id и assetKey');
        continue;
      }
      if ((kind === 'upload' || kind === 'legacy') && !isAllowedSceneMediaUrl(assetKey)) {
        errors.push(`Недопустимый путь ассета "${assetKey}"`);
        continue;
      }
      const unit: SceneAssetUnit = item.unit === '%' ? '%' : 'px';
      const anchor: SceneAnchor = typeof item.anchor === 'string' && VALID_ANCHORS.has(item.anchor as SceneAnchor)
        ? (item.anchor as SceneAnchor)
        : 'center';
      const partColors: Record<string, string> = {};
      if (isRecord(item.partColors)) {
        for (const [pk, pv] of Object.entries(item.partColors)) {
          if (typeof pv === 'string' && HEX_RE.test(pv)) partColors[pk.slice(0, 32)] = pv;
        }
      }
      const interactive =
        item.interactive === 'none' ||
        item.interactive === 'bench' ||
        item.interactive === 'snowman' ||
        item.interactive === 'christmasTree'
          ? item.interactive
          : undefined;
      assets.push({
        id: aid,
        name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 64) : assetKey,
        kind,
        assetKey,
        ...(typeof item.groupId === 'string' && item.groupId ? { groupId: item.groupId.slice(0, 64) } : {}),
        unit,
        anchor,
        x: finiteNum(item.x, 0),
        y: finiteNum(item.y, 0),
        width: clamp(finiteNum(item.width, 48), 1, 2400),
        height: clamp(finiteNum(item.height, 48), 1, 2400),
        scaleX: clamp(finiteNum(item.scaleX, 1), 0.05, 10),
        scaleY: clamp(finiteNum(item.scaleY, 1), 0.05, 10),
        rotation: clamp(finiteNum(item.rotation, 0), -3600, 3600),
        opacity: clamp(finiteNum(item.opacity, 1), 0, 1),
        flipX: Boolean(item.flipX),
        flipY: Boolean(item.flipY),
        ...(typeof item.tint === 'string' && HEX_RE.test(item.tint) ? { tint: item.tint } : {}),
        ...(typeof item.variant === 'string' && item.variant ? { variant: item.variant.slice(0, 32) } : {}),
        ...(Object.keys(partColors).length > 0 ? { partColors } : {}),
        ...(interactive ? { interactive } : {}),
        ...(typeof item.interactiveObstacle === 'boolean' ? { interactiveObstacle: item.interactiveObstacle } : {}),
        hidden: Boolean(item.hidden),
        locked: Boolean(item.locked),
        zOrder: Math.round(finiteNum(item.zOrder, assets.length * 10)),
      });
    }
  }

  // effects
  const effects: SceneEffect[] = [];
  if (raw.effects !== undefined && !Array.isArray(raw.effects)) {
    errors.push('effects должен быть массивом');
  } else if (Array.isArray(raw.effects)) {
    if (raw.effects.length > 64) errors.push('Слишком много эффектов на сцене (максимум 64)');
    for (const ef of raw.effects.slice(0, 64)) {
      if (!isRecord(ef) || typeof ef.id !== 'string' || typeof ef.type !== 'string' || !VALID_EFFECTS.has(ef.type as SceneEffectType)) {
        errors.push('Некорректный эффект в массиве effects');
        continue;
      }
      effects.push({
        id: ef.id.slice(0, 64),
        name: typeof ef.name === 'string' && ef.name.trim() ? ef.name.trim().slice(0, 64) : ef.type,
        type: ef.type as SceneEffectType,
        target: ef.target === 'asset' ? 'asset' : 'scene',
        ...(typeof ef.assetId === 'string' && ef.assetId ? { assetId: ef.assetId.slice(0, 64) } : {}),
        enabled: ef.enabled !== false,
        params: isRecord(ef.params) ? { ...ef.params } : {},
      });
    }
  }

  // navigation
  const rawNav = isRecord(raw.navigation) ? raw.navigation : null;
  if (!rawNav) errors.push('Отсутствует раздел navigation (игровые зоны)');
  const walkable: Rect[] = [];
  if (rawNav && Array.isArray(rawNav.walkable)) {
    for (const r of rawNav.walkable) {
      const parsed = parseRect(r);
      if (parsed) walkable.push(parsed);
    }
  }
  const obstacles: Rect[] = [];
  if (rawNav && Array.isArray(rawNav.obstacles)) {
    for (const r of rawNav.obstacles) {
      const parsed = parseRect(r);
      if (parsed) obstacles.push(parsed);
    }
  }
  const entrance = (rawNav && parseVec2(rawNav.entrance)) ?? { x: 16, y: Math.round(settings.height * 0.8) };
  const exit = (rawNav && parseVec2(rawNav.exit)) ?? { x: settings.width - 16, y: Math.round(settings.height * 0.8) };
  const idleSpots: Vec2[] = [];
  if (rawNav && Array.isArray(rawNav.idleSpots)) {
    for (const p of rawNav.idleSpots) {
      const parsed = parseVec2(p);
      if (parsed) idleSpots.push(parsed);
    }
  }
  const gatherSpots: Vec2[] = [];
  if (rawNav && Array.isArray(rawNav.gatherSpots)) {
    for (const p of rawNav.gatherSpots) {
      const parsed = parseVec2(p);
      if (parsed) gatherSpots.push(parsed);
    }
  }

  let bench: SceneNavigation['bench'] | undefined;
  if (rawNav && isRecord(rawNav.bench)) {
    const hitArea = parseRect(rawNav.bench.hitArea);
    const seats = Array.isArray(rawNav.bench.seats) ? rawNav.bench.seats.map(parseVec2).filter((s): s is Vec2 => Boolean(s)) : [];
    if (hitArea && seats.length > 0) bench = { hitArea, seats };
  }
  const snowman = rawNav ? (parseVec2(rawNav.snowman) ?? undefined) : undefined;
  const christmasTree = rawNav ? (parseVec2(rawNav.christmasTree) ?? undefined) : undefined;

  const doc: SceneDocument = {
    schemaVersion: SCENE_SCHEMA_VERSION,
    meta,
    settings,
    background,
    assets,
    groups,
    effects,
    navigation: {
      walkable,
      obstacles,
      ...(bench ? { bench } : {}),
      ...(snowman ? { snowman } : {}),
      ...(christmasTree ? { christmasTree } : {}),
      entrance,
      exit,
      idleSpots,
      gatherSpots,
    },
  };

  errors.push(...validateLocation(sceneToLocation(doc)));

  if (errors.length > 0) return { ok: false, errors: [...new Set(errors)] };
  return { ok: true, doc };
}

export function validateSceneDocument(doc: SceneDocument): string[] {
  const res = migrateSceneDocument(doc);
  return res.ok ? [] : res.errors;
}

export function parseSceneDocumentJson(jsonText: string): { ok: true; doc: SceneDocument } | { ok: false; errors: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch (err) {
    return { ok: false, errors: [`Некорректный JSON: ${err instanceof Error ? err.message : 'синтаксическая ошибка'}`] };
  }
  return migrateSceneDocument(raw);
}

export function cloneSceneDocument(
  source: SceneDocument,
  overrides: { id: string; name: string; isBuiltin?: boolean; basedOn?: string; now?: number },
): SceneDocument {
  const now = overrides.now ?? Date.now();
  const copy = JSON.parse(JSON.stringify(source)) as SceneDocument;
  copy.schemaVersion = SCENE_SCHEMA_VERSION;
  copy.meta = {
    ...copy.meta,
    id: overrides.id,
    name: overrides.name,
    isBuiltin: Boolean(overrides.isBuiltin),
    ...(overrides.basedOn ? { basedOn: overrides.basedOn } : {}),
    createdAt: now,
    updatedAt: now,
    publishedAt: null,
  };
  return copy;
}

export function createBlankSceneDocument(id: string, name: string, now = Date.now()): SceneDocument {
  return {
    schemaVersion: SCENE_SCHEMA_VERSION,
    meta: {
      id,
      name,
      description: 'Пользовательская сцена',
      schemaVersion: SCENE_SCHEMA_VERSION,
      isBuiltin: false,
      createdAt: now,
      updatedAt: now,
      publishedAt: null,
    },
    settings: {
      width: SCENE_BASE_WIDTH,
      height: SCENE_BASE_HEIGHT,
      enableSnowballs: false,
      mouseParallax: 0,
      respectReducedMotion: true,
    },
    background: {
      kind: 'gradient',
      angle: 180,
      stops: [
        { offset: 0, color: '#0b1528' },
        { offset: 0.52, color: '#1b2e4b' },
        { offset: 1, color: '#334155' },
      ],
      blur: 0,
      dim: 0,
    },
    assets: [],
    groups: [],
    effects: [],
    navigation: {
      walkable: [{ x: 0, y: 160, w: 640, h: 200 }],
      obstacles: [],
      entrance: { x: 16, y: 300 },
      exit: { x: 624, y: 300 },
      idleSpots: [
        { x: 160, y: 240 },
        { x: 320, y: 260 },
        { x: 480, y: 240 },
      ],
      gatherSpots: [{ x: 320, y: 280 }],
    },
  };
}

/** Автоматически подгоняет или добавляет точки простоя, если зона ходьбы изменилась. */
export function ensureNavigationDefaults(nav: SceneNavigation, width: number, height: number): SceneNavigation {
  const next = { ...nav };
  const locStub: Location = {
    id: 'tmp',
    name: 'tmp',
    width,
    height,
    background: '',
    walkable: next.walkable,
    obstacles: next.obstacles,
    entrance: next.entrance,
    exit: next.exit,
    idleSpots: next.idleSpots,
    gatherSpots: next.gatherSpots,
  };
  const findFirstWalkable = (): Vec2 | null => {
    for (const r of next.walkable) {
      const p = { x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h / 2) };
      if (isWalkable(locStub, p)) return p;
      for (let dy = 12; dy < r.h; dy += 24) {
        for (let dx = 12; dx < r.w; dx += 24) {
          const cand = { x: Math.round(r.x + dx), y: Math.round(r.y + dy) };
          if (pointInRect(cand, r) && isWalkable(locStub, cand)) return cand;
        }
      }
    }
    return null;
  };
  const fallback = findFirstWalkable();
  if (fallback) {
    if (!isWalkable(locStub, next.entrance)) next.entrance = { ...fallback };
    if (!isWalkable(locStub, next.exit)) next.exit = { ...fallback };
    next.idleSpots = next.idleSpots.filter((p) => isWalkable(locStub, p));
    if (next.idleSpots.length === 0) next.idleSpots = [{ ...fallback }];
    next.gatherSpots = next.gatherSpots.filter((p) => isWalkable(locStub, p));
    if (next.gatherSpots.length === 0) next.gatherSpots = [{ ...fallback }];
  }
  return next;
}

const BUILTIN_TS = 1735689600000;

export const BUILTIN_TOWN_SCENE: SceneDocument = {
  schemaVersion: SCENE_SCHEMA_VERSION,
  meta: {
    id: 'town',
    name: 'Городская площадь',
    description: 'Базовая сцена городской площади с фонтаном и фонарями',
    schemaVersion: SCENE_SCHEMA_VERSION,
    isBuiltin: true,
    createdAt: BUILTIN_TS,
    updatedAt: BUILTIN_TS,
    publishedAt: BUILTIN_TS,
  },
  settings: {
    width: 640,
    height: 360,
    enableSnowballs: false,
    mouseParallax: 0,
    respectReducedMotion: true,
  },
  background: {
    kind: 'image',
    src: 'locations/town/bg.png',
    fit: 'stretch',
    blur: 0,
    dim: 0,
  },
  assets: [],
  groups: [],
  effects: [],
  navigation: {
    walkable: [{ x: 0, y: 160, w: 640, h: 200 }],
    obstacles: [
      { x: 290, y: 212, w: 60, h: 40 },
      { x: 96, y: 168, w: 28, h: 24 },
      { x: 516, y: 168, w: 28, h: 24 },
      { x: 220, y: 336, w: 40, h: 16 },
    ],
    entrance: { x: 6, y: 300 },
    exit: { x: 634, y: 300 },
    idleSpots: [
      { x: 40, y: 200 }, { x: 150, y: 190 }, { x: 230, y: 180 }, { x: 400, y: 180 },
      { x: 470, y: 195 }, { x: 590, y: 200 }, { x: 60, y: 260 }, { x: 180, y: 240 },
      { x: 260, y: 280 }, { x: 380, y: 270 }, { x: 450, y: 250 }, { x: 560, y: 260 },
      { x: 90, y: 330 }, { x: 300, y: 335 }, { x: 420, y: 330 }, { x: 600, y: 325 },
      { x: 340, y: 185 }, { x: 20, y: 320 }, { x: 520, y: 310 }, { x: 130, y: 300 },
    ],
    gatherSpots: [
      { x: 140, y: 285 },
      { x: 330, y: 300 },
      { x: 520, y: 270 },
      { x: 440, y: 215 },
    ],
  },
};

export const BUILTIN_PARK_SCENE: SceneDocument = {
  schemaVersion: SCENE_SCHEMA_VERSION,
  meta: {
    id: 'park',
    name: 'Парк',
    description: 'Базовая парковая сцена с прудом, деревьями и аллеей',
    schemaVersion: SCENE_SCHEMA_VERSION,
    isBuiltin: true,
    createdAt: BUILTIN_TS,
    updatedAt: BUILTIN_TS,
    publishedAt: BUILTIN_TS,
  },
  settings: {
    width: 640,
    height: 360,
    enableSnowballs: false,
    mouseParallax: 0,
    respectReducedMotion: true,
  },
  background: {
    kind: 'image',
    src: 'locations/park/bg.png',
    fit: 'stretch',
    blur: 0,
    dim: 0,
  },
  assets: [],
  groups: [],
  effects: [],
  navigation: {
    walkable: [{ x: 0, y: 140, w: 640, h: 220 }],
    obstacles: [
      { x: 380, y: 230, w: 160, h: 70 },
      { x: 60, y: 150, w: 28, h: 24 },
      { x: 250, y: 150, w: 28, h: 24 },
      { x: 560, y: 150, w: 28, h: 24 },
      { x: 150, y: 320, w: 44, h: 16 },
    ],
    entrance: { x: 6, y: 320 },
    exit: { x: 634, y: 320 },
    idleSpots: [
      { x: 40, y: 200 }, { x: 120, y: 185 }, { x: 190, y: 200 }, { x: 320, y: 190 },
      { x: 420, y: 175 }, { x: 500, y: 190 }, { x: 610, y: 200 }, { x: 30, y: 260 },
      { x: 110, y: 250 }, { x: 200, y: 270 }, { x: 300, y: 260 }, { x: 340, y: 310 },
      { x: 450, y: 330 }, { x: 560, y: 300 }, { x: 600, y: 340 }, { x: 240, y: 330 },
    ],
    gatherSpots: [
      { x: 120, y: 300 },
      { x: 300, y: 280 },
      { x: 480, y: 335 },
      { x: 590, y: 250 },
    ],
  },
};

export const BUILTIN_WINTER_SCENE: SceneDocument = {
  schemaVersion: SCENE_SCHEMA_VERSION,
  meta: {
    id: 'winter',
    name: 'Новогодняя площадь',
    description: 'Базовая зимняя сцена с ёлкой, гирляндами, дымом из труб, снеговиком и снежками',
    schemaVersion: SCENE_SCHEMA_VERSION,
    isBuiltin: true,
    createdAt: BUILTIN_TS,
    updatedAt: BUILTIN_TS,
    publishedAt: BUILTIN_TS,
  },
  settings: {
    width: 640,
    height: 360,
    enableSnowballs: true,
    mouseParallax: 0,
    respectReducedMotion: true,
  },
  background: {
    kind: 'image',
    src: 'locations/winter/bg.png',
    fit: 'stretch',
    blur: 0,
    dim: 0,
  },
  assets: [
    {
      id: 'winter-tree-sprite',
      name: 'Новогодняя ёлка',
      kind: 'legacy',
      assetKey: 'locations/winter/tree.png',
      unit: 'px',
      anchor: 'top-left',
      x: 0,
      y: 0,
      width: 640,
      height: 360,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      flipX: false,
      flipY: false,
      interactive: 'christmasTree',
      interactiveObstacle: true,
      hidden: false,
      locked: true,
      zOrder: 256,
    },
    {
      id: 'winter-snowman',
      name: 'Снеговик',
      kind: 'legacy',
      assetKey: 'locations/winter/snowman.png',
      unit: 'px',
      anchor: 'bottom-center',
      x: 432,
      y: 353,
      width: 24,
      height: 31,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      flipX: false,
      flipY: false,
      interactive: 'snowman',
      interactiveObstacle: true,
      hidden: false,
      locked: false,
      zOrder: 348,
    },
  ],
  groups: [],
  effects: [
    {
      id: 'winter-smoke',
      name: 'Дым из труб',
      type: 'smoke',
      target: 'scene',
      enabled: true,
      params: {
        color: '#eef5ff',
        rate: 6,
        speed: 1,
        wind: 4,
        points: [
          { x: 104, y: 38 },
          { x: 208, y: 44 },
          { x: 362, y: 30 },
          { x: 484, y: 40 },
          { x: 618, y: 38 },
        ],
      },
    },
    {
      id: 'winter-house-garlands',
      name: 'Гирлянды на домах',
      type: 'twinkle',
      target: 'scene',
      enabled: true,
      params: {
        shape: 'house_eaves',
        speed: 2.8,
        intensity: 1,
        mode: 'wave',
        palette: ['#ff5964', '#ffe066', '#4dd2ff', '#6ef7a7'],
        eaves: [
          { x: 8, y: 46, w: 108 },
          { x: 122, y: 52, w: 98 },
          { x: 228, y: 38, w: 146 },
          { x: 382, y: 48, w: 114 },
          { x: 504, y: 46, w: 126 },
        ],
        strings: [
          { x1: 74, y1: 135, x2: 224, y2: 135, droop: 10 },
          { x1: 416, y1: 135, x2: 566, y2: 135, droop: 10 },
        ],
      },
    },
    {
      id: 'winter-tree-garland',
      name: 'Огни ёлки и звезда',
      type: 'twinkle',
      target: 'asset',
      assetId: 'winter-tree-sprite',
      enabled: true,
      params: {
        shape: 'tree_garland',
        speed: 3.6,
        intensity: 1,
        mode: 'wave',
        palette: ['#ff5964', '#ffe066', '#4dd2ff', '#ff85d8', '#6ef7a7'],
        treeBase: { x: 320, y: 256 },
        star: true,
      },
    },
    {
      id: 'winter-snowfall',
      name: 'Снегопад',
      type: 'snowfall',
      target: 'scene',
      enabled: true,
      params: {
        density: 115,
        speed: 1,
        wind: -5,
        size: 1.4,
        color: '#ffffff',
      },
    },
  ],
  navigation: {
    walkable: [{ x: 0, y: 160, w: 640, h: 200 }],
    obstacles: [
      { x: 96, y: 168, w: 28, h: 24 },
      { x: 516, y: 168, w: 28, h: 24 },
      { x: 200, y: 336, w: 40, h: 16 },
    ],
    bench: {
      hitArea: { x: 199, y: 326, w: 42, h: 26 },
      seats: [
        { x: 210, y: 354 },
        { x: 230, y: 354 },
      ],
    },
    entrance: { x: 6, y: 300 },
    exit: { x: 634, y: 300 },
    idleSpots: [
      { x: 40, y: 200 }, { x: 150, y: 190 }, { x: 230, y: 180 }, { x: 400, y: 180 },
      { x: 470, y: 195 }, { x: 590, y: 200 }, { x: 60, y: 260 }, { x: 180, y: 240 },
      { x: 250, y: 280 }, { x: 385, y: 270 }, { x: 460, y: 250 }, { x: 560, y: 260 },
      { x: 90, y: 330 }, { x: 300, y: 335 }, { x: 360, y: 330 }, { x: 600, y: 325 },
      { x: 340, y: 185 }, { x: 20, y: 320 }, { x: 520, y: 310 }, { x: 130, y: 300 },
    ],
    gatherSpots: [
      { x: 140, y: 285 },
      { x: 320, y: 300 },
      { x: 520, y: 270 },
      { x: 440, y: 215 },
    ],
  },
};

export const BUILTIN_SCENES: Readonly<Record<string, SceneDocument>> = {
  town: BUILTIN_TOWN_SCENE,
  park: BUILTIN_PARK_SCENE,
  winter: BUILTIN_WINTER_SCENE,
};

export const BUILTIN_SCENE_LIST: readonly SceneDocument[] = [
  BUILTIN_TOWN_SCENE,
  BUILTIN_PARK_SCENE,
  BUILTIN_WINTER_SCENE,
];
