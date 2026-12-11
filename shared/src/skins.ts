import type { AnimName, ExpressionAnimName } from './protocol.js';

/** Манифест скелетного скина и общий формат 2D-скелета. Каталог: client/public/skins/ */

export type RigBoneName =
  | 'root'
  | 'hip'
  | 'legL'
  | 'legR'
  | 'backAcc'
  | 'torso'
  | 'armL'
  | 'armR'
  | 'head'
  | 'faceAcc'
  | 'hat';

export type RigSlotName =
  | 'shadow'
  | 'backAcc'
  | 'legL'
  | 'legR'
  | 'torso'
  | 'armL'
  | 'armR'
  | 'head'
  | 'faceAcc'
  | 'hat';

export type ExpressionPartName = `head_${ExpressionAnimName}`;
export type RigPartName = RigSlotName | 'headBlink' | ExpressionPartName;

export interface AtlasRegion {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Точка опоры (пивот) внутри фрагмента атласа, в пикселях. */
  ax: number;
  ay: number;
  /** Неразрушающий масштаб элемента по оси X (по умолчанию 1). */
  sx?: number;
  /** Неразрушающий масштаб элемента по оси Y (по умолчанию 1). */
  sy?: number;
}

export interface BoneDef {
  name: RigBoneName;
  parent: RigBoneName | null;
  x: number;
  y: number;
  rot?: number;
  sx?: number;
  sy?: number;
}

export interface SlotDef {
  name: RigSlotName;
  bone: RigBoneName;
  part: RigSlotName;
}

export interface BoneKeyframe {
  t: number;
  x?: number;
  y?: number;
  rot?: number;
  sx?: number;
  sy?: number;
}

export interface AnimationClipDef {
  duration: number;
  loop: boolean;
  tracks: Partial<Record<RigBoneName, BoneKeyframe[]>>;
}

export interface SkeletonData {
  version: 1;
  /** Базовый масштаб перевода координат скелета в мировые единицы. */
  rigScale: number;
  bones: BoneDef[];
  slots: SlotDef[];
  animations: Record<Exclude<AnimName, 'sit'>, AnimationClipDef> & Partial<Record<'sit', AnimationClipDef>>;
}

export interface SkinManifest {
  id: string;
  name: string;
  /** Файл текстурного атласа с частями персонажа рядом с манифестом. */
  atlas: string;
  /** Масштаб координат частей относительно мировых единиц (например, 0.25 для 4x HD-ассетов). */
  rigScale: number;
  /** Высота персонажа в мировых единицах (для облачка чата и значка VIP). */
  height: number;
  /** Описание фрагментов в атласе. */
  parts: Partial<Record<RigPartName, AtlasRegion>>;
  /** Пользовательский порядок отрисовки слоёв от заднего плана к переднему. */
  slotOrder?: RigSlotName[];
  /** Скин-робот для ботов. */
  bot?: boolean;
  /** Закрытый скин. */
  private?: boolean;
}

/** Стандартный порядок отрисовки слоёв скина от заднего плана к переднему. */
export const DEFAULT_SKIN_SLOT_ORDER: readonly RigSlotName[] = [
  'shadow',
  'backAcc',
  'legL',
  'legR',
  'torso',
  'armL',
  'armR',
  'head',
  'faceAcc',
  'hat',
];

const RIG_SLOT_SET = new Set<RigSlotName>(DEFAULT_SKIN_SLOT_ORDER);

/** Возвращает слот рига, к которому относится указанная часть скина. */
export function slotForSkinPart(part: RigPartName): RigSlotName {
  if (part === 'headBlink' || part.startsWith('head_')) return 'head';
  return part as RigSlotName;
}

/** Нормализует порядок слоёв скина: удаляет дубликаты и добавляет недостающие слоты по умолчанию. */
export function normalizeSkinSlotOrder(order?: readonly unknown[] | null): RigSlotName[] {
  const seen = new Set<RigSlotName>();
  const out: RigSlotName[] = [];
  if (Array.isArray(order)) {
    for (const item of order) {
      if (typeof item === 'string' && RIG_SLOT_SET.has(item as RigSlotName) && !seen.has(item as RigSlotName)) {
        const slot = item as RigSlotName;
        seen.add(slot);
        out.push(slot);
      }
    }
  }
  for (const def of DEFAULT_SKIN_SLOT_ORDER) {
    if (!seen.has(def)) {
      seen.add(def);
      out.push(def);
    }
  }
  return out;
}

export function isDefaultSkinSlotOrder(order?: readonly RigSlotName[] | null): boolean {
  if (!order || order.length === 0) return true;
  const norm = normalizeSkinSlotOrder(order);
  return DEFAULT_SKIN_SLOT_ORDER.every((s, i) => norm[i] === s);
}

/** Возвращает слоты скелета, отсортированные в заданном порядке глубины (от заднего к переднему). */
export function resolveSkinSlotsOrdered(
  slots: readonly SlotDef[],
  customOrder?: readonly RigSlotName[] | null,
): SlotDef[] {
  if (!customOrder || customOrder.length === 0) return [...slots];
  const order = normalizeSkinSlotOrder(customOrder);
  const rank = new Map<RigSlotName, number>();
  order.forEach((name, idx) => rank.set(name, idx));
  return [...slots].sort((a, b) => (rank.get(a.name) ?? 999) - (rank.get(b.name) ?? 999));
}

/** Индекс каталога: client/public/skins/index.json */
export interface SkinIndex {
  skins: string[];
}

export interface BoneTransform {
  x: number;
  y: number;
  rot: number;
  sx: number;
  sy: number;
}

export interface WorldBoneMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeSmooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Вычисляет локальную позу кости в момент `timeSec` для заданного клипа. */
export function sampleBoneTrack(
  base: BoneDef,
  keyframes: readonly BoneKeyframe[] | undefined,
  clip: AnimationClipDef,
  timeSec: number,
): BoneTransform {
  const bx = base.x;
  const by = base.y;
  const brot = base.rot ?? 0;
  const bsx = base.sx ?? 1;
  const bsy = base.sy ?? 1;

  if (!keyframes || keyframes.length === 0) {
    return { x: bx, y: by, rot: brot, sx: bsx, sy: bsy };
  }

  const dur = Math.max(0.001, clip.duration);
  const t = clip.loop ? ((timeSec % dur) + dur) % dur : Math.max(0, Math.min(dur, timeSec));

  let prev = keyframes[0]!;
  let next = keyframes[keyframes.length - 1]!;
  if (t <= prev.t) {
    next = prev;
  } else if (t >= next.t) {
    prev = next;
  } else {
    for (let i = 0; i < keyframes.length - 1; i++) {
      const k0 = keyframes[i]!;
      const k1 = keyframes[i + 1]!;
      if (t >= k0.t && t <= k1.t) {
        prev = k0;
        next = k1;
        break;
      }
    }
  }

  const span = next.t - prev.t;
  const u = span > 1e-6 ? easeSmooth(Math.max(0, Math.min(1, (t - prev.t) / span))) : 0;

  return {
    x: bx + lerp(prev.x ?? 0, next.x ?? 0, u),
    y: by + lerp(prev.y ?? 0, next.y ?? 0, u),
    rot: brot + lerp(prev.rot ?? 0, next.rot ?? 0, u),
    sx: bsx * lerp(prev.sx ?? 1, next.sx ?? 1, u),
    sy: bsy * lerp(prev.sy ?? 1, next.sy ?? 1, u),
  };
}

/** Вычисляет мировые аффинные матрицы всех костей скелета в заданной анимации и времени. */
export function evaluateSkeletonMatrices(
  skeleton: SkeletonData,
  animName: AnimName,
  timeSec: number,
): Record<RigBoneName, WorldBoneMatrix> {
  const clip = skeleton.animations[animName] ?? skeleton.animations.idle;
  const out = {} as Record<RigBoneName, WorldBoneMatrix>;

  for (const bone of skeleton.bones) {
    const local = sampleBoneTrack(bone, clip.tracks[bone.name], clip, timeSec);
    const rad = (local.rot * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const la = cos * local.sx;
    const lb = sin * local.sx;
    const lc = -sin * local.sy;
    const ld = cos * local.sy;
    const ltx = local.x;
    const lty = local.y;

    const p = bone.parent ? out[bone.parent] : undefined;
    if (!p) {
      out[bone.name] = { a: la, b: lb, c: lc, d: ld, tx: ltx, ty: lty };
    } else {
      out[bone.name] = {
        a: p.a * la + p.c * lb,
        b: p.b * la + p.d * lb,
        c: p.a * lc + p.c * ld,
        d: p.b * lc + p.d * ld,
        tx: p.a * ltx + p.c * lty + p.tx,
        ty: p.b * ltx + p.d * lty + p.ty,
      };
    }
  }
  return out;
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
