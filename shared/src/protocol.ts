import { parseBlacklistAction, type BlacklistAction, type BlacklistEntry } from './blacklist.js';
/**
 * Протокол обмена сервер → клиент по WebSocket.
 * Все сообщения — JSON; клиент ничего не отправляет на этапе 1
 * (на этапе 3 добавится `auth`).
 */

import { isAllowedBadgeUrl, isValidBadgeId, isValidBadgeVersion, type BadgeCatalogEntry, type ChatBadge } from './badges.js';
import { isAllowedEmoteUrl, type BubbleEmote } from './emotes.js';
import type { SceneDocument, SceneRouteConfig } from './sceneDoc.js';

/** Версия протокола: клиент сравнивает с `hello.protocol`. */
export const PROTOCOL_VERSION = 1;

/** Направление взгляда (спрайты зеркалятся по горизонтали). */
export type Facing = 'l' | 'r';

/** Состояние скелетной анимации персонажа. */
export type AnimName =
  | 'idle'
  | 'walk'
  | 'sit'
  | 'throw'
  | 'hit'
  | 'wave'
  | 'dance'
  | DanceStyle
  | 'sad'
  | 'laugh'
  | 'cheer'
  | 'angry'
  | 'sleep'
  | 'sleepLie'
  | 'love'
  | 'panic';

const DANCE_STYLES = ['danceShuffle', 'danceDisco', 'danceRobot', 'danceGabber', 'danceDnb', 'danceTecktonik', 'danceMilkman'] as const;
type DanceStyle = (typeof DANCE_STYLES)[number];

/** Анимации, доступные для запуска вручную из меню анимаций. */
export const MANUAL_ANIMS = ['wave', 'dance', ...DANCE_STYLES, 'sad', 'laugh', 'cheer', 'angry', 'sleep', 'sleepLie', 'love', 'panic'] as const;
export type ManualAnimName = (typeof MANUAL_ANIMS)[number];

export function isManualAnim(v: unknown): v is ManualAnimName {
  return typeof v === 'string' && (MANUAL_ANIMS as readonly string[]).includes(v);
}

export type ExpressionAnimName = Exclude<ManualAnimName, DanceStyle | 'sleepLie'>;

export function expressionForAnim(anim: AnimName): ExpressionAnimName | null {
  switch (anim) {
    case 'danceShuffle':
    case 'danceDisco':
    case 'danceRobot':
    case 'danceGabber':
    case 'danceDnb':
    case 'danceTecktonik':
    case 'danceMilkman':
      return 'dance';
    case 'sleepLie':
      return 'sleep';
    default:
      return isManualAnim(anim) ? anim : null;
  }
}

/** Максимальная дальность броска снежка в координатах локации. */
export const SNOWBALL_MAX_RANGE = 180;

/** Минимальный интервал между бросками снежка, мс (согласован с лимитом WS-сервера). */
export const SNOWBALL_COOLDOWN_MS = 1200;

/** Максимальное здоровье персонажа (полный запас). */
export const CHARACTER_MAX_HP = 100;
/** Урон от одного попадания снежком (10 попаданий снимают всё здоровье). */
export const SNOWBALL_DAMAGE = 10;
/** Задержка до начала регенерации здоровья после последнего урона, мс. */
export const HP_REGEN_DELAY_MS = 5000;
/** Скорость регенерации здоровья, ед./с. */
export const HP_REGEN_PER_SEC = 10;
/** Длительность нокаута при падении здоровья до нуля, мс. */
export const KNOCKOUT_DURATION_MS = 10_000;
/** Здоровье персонажа при подъёме после нокаута (половина). */
export const KNOCKOUT_REVIVE_HP = 50;

/** Максимальная дистанция удара мечом модератора в координатах локации. */
export const SWORD_MAX_RANGE = 44;
/** Минимальный интервал между ударами мечом, мс (согласован с лимитом WS-сервера). */
export const SWORD_COOLDOWN_MS = 1400;
/** Урон мечом модератора (снимает всё здоровье за одно попадание). */
export const SWORD_DAMAGE = CHARACTER_MAX_HP;

/** Роль пользователя в чате Twitch для визуального значка на сцене. */
export type ChatRole = 'broadcaster' | 'mod' | 'vip';

export const BEER_TOAST_RANGE = 34;
export const BEER_CLINK_MS = 580;
export const BEER_THROW_MS = 2050;
export const BEER_SHATTER_MS = 2490;
export const BEER_TOAST_MS = 2990;

export type SledAction = { kind: 'toggle' } | { kind: 'ride'; ownerId: string };
export const SLED_RIDE_RANGE = 80;
export type BeerAction = { kind: 'hold'; hold: boolean } | { kind: 'toast'; targetId: string };
export type BeerView = 'held' | { startedAt: number; elapsedMs: number; spark: boolean };

/** Персонаж на сцене, как его видит клиент. */
export interface CharacterView {
  /** Twitch user id (строка). */
  id: string;
  /** Отображаемое имя. */
  name: string;
  /** Идентификатор скина из каталога. */
  skin: string;
  /** Координаты в пикселях локации. */
  x: number;
  y: number;
  f: Facing;
  a: AnimName;
  /** Эмоут-анимация для верхней части тела (например, когда персонаж сидит на скамейке). */
  ea?: AnimName;
  sled?: { x: number; y: number; riderId: string | null };
  beer?: BeerView;
  /** Идентификатор группы или null. */
  g: string | null;
  /** Текст активного облачка или null. */
  b: string | null;
  /** Эмоуты внутри текста облачка (позиции в кодпоинтах `b`). Отсутствует, если эмоутов нет. */
  be?: BubbleEmote[];
  /** Цвет ника с Twitch (#rrggbb), если задан. */
  c?: string;
  /** Роль пользователя на канале (стример, модератор, VIP). */
  role?: ChatRole;
  /** Беджи пользователя с Twitch (broadcaster, moderator, vip, subscriber и др.). */
  badges?: ChatBadge[];
  /** Текущее здоровье персонажа (0..CHARACTER_MAX_HP). */
  hp?: number;
  /** Персонаж сбит с ног и временно спит без возможности действовать. */
  ko?: boolean;
}

export interface HelloMessage {
  type: 'hello';
  protocol: number;
  /** Идентификатор локации (имя JSON в /shared/locations или id сцены). */
  location: string;
  /** Опубликованный документ сцены для data-driven рендера. */
  scene?: SceneDocument;
  /** Версии обновлённых/пользовательских скинов (для сброса кэша клиента). */
  skinVersions?: Record<string, number>;
  /** Период тика сервера, мс. */
  tickMs: number;
}

export interface SceneUpdatedMessage {
  type: 'sceneUpdated';
  sceneId: string;
  scene?: SceneDocument;
  routes?: SceneRouteConfig;
}

export interface SkinUpdatedMessage {
  type: 'skinUpdated';
  skinId: string;
  version: number;
  action: 'published' | 'reset' | 'deleted';
}

export interface SnowballView {
  id: string;
  /** ID персонажа, бросившего снежок (для проигрывания анимации броска на клиентах). */
  fromId?: string;
  x: number;
  y: number;
  /** Высота полёта снежка над точкой (x, y) для параболической дуги. */
  h: number;
  /** Траектория и прогресс полёта для плавной 60fps-анимации на клиенте. */
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  durationMs: number;
  elapsedMs: number;
}

export interface SnowSplashView {
  id: string;
  x: number;
  y: number;
  hitId?: string;
}

export interface SnowmanView {
  id?: string;
  x?: number;
  y?: number;
  hits: number;
  phase?: 'chase' | 'return';
  facing?: Facing;
  swingElapsedMs?: number;
  /** Время с последнего попадания, начавшего разрушение, мс. */
  breakElapsedMs?: number;
}

export interface SwordSlashView {
  id: string;
  fromId: string;
  x: number;
  y: number;
  f: Facing;
  hitId?: string;
  hx?: number;
  hy?: number;
}

export interface SnapshotMessage {
  type: 'snapshot';
  /** Серверное время, мс. */
  t: number;
  characters: CharacterView[];
  /** Активные летящие снежки (на зимней локации). */
  snowballs?: SnowballView[];
  /** Недавние всплески снега от попаданий/приземления. */
  splashes?: SnowSplashView[];
  /** Недавние удары мечом модераторов. */
  swordSlashes?: SwordSlashView[];
  snowman?: SnowmanView;
  snowmen?: SnowmanView[];
}

export interface ErrorMessage {
  type: 'error';
  code: 'origin' | 'rate_limit' | 'protocol' | 'auth' | 'forbidden';
  message: string;
}

/** Данные текущего пользователя после успешной авторизации. */
export interface MeMessage {
  type: 'me';
  userId: string;
  login: string;
  name: string;
  /** Текущий выбранный скин (или null — используется скин по умолчанию). */
  skin: string | null;
  /** Скины, доступные этому пользователю для выбора (закрытые — только выданные). */
  skins: string[];
  admin: boolean;
  /** Роль пользователя в чате канала (если определена). */
  role?: ChatRole;
  /** Разрешена ли отправка сообщений в чат Twitch с сайта. */
  canChat: boolean;
  blacklist?: BlacklistEntry[];
  blacklistImported?: boolean;
}

/** Результат административного действия. */
export interface AdminResultMessage {
  type: 'adminResult';
  ok: boolean;
  message: string;
}

/** Сообщение обратной связи от пользователя. */
export interface FeedbackItem {
  id: string;
  userId: string;
  login: string;
  name: string;
  text: string;
  ts: number;
}

/** Результат отправки обратной связи. */
export interface FeedbackResultMessage {
  type: 'feedbackResult';
  ok: boolean;
  message: string;
}

/** Состояние для админ-панели (только админам). */
export interface AdminStateMessage {
  type: 'adminState';
  /** Все скины каталога (включая закрытые и скин ботов). */
  skins: string[];
  privateSkins: string[];
  /** Скины, динамически скрытые из общего доступа через админку. */
  hiddenSkins: string[];
  hidden: { id: string; login: string }[];
  /** Доступные локации и текущая. */
  locations: string[];
  location: string;
  /** Ручные пометки бота: bot=true — «бот», bot=false — «не бот» (поверх списка из конфига). */
  bots: { id: string; login: string; bot: boolean }[];
  /** Сообщения обратной связи от пользователей. */
  feedback: FeedbackItem[];
}

/** Краткие сведения о сообщении, на которое отвечают (reply). */
export interface ReplyParent {
  id?: string;
  userId?: string;
  name: string;
  text?: string;
}

/** Данные для отправки ответа (reply) с клиента на сервер. */
export interface ChatReplyTarget {
  id?: string;
  twitchId?: string;
  name: string;
  text?: string;
}

/** Запись сообщения в истории чата на клиенте. */
export interface ChatHistoryItem {
  id: string;
  twitchId?: string;
  userId: string;
  name: string;
  text: string;
  emotes?: BubbleEmote[];
  color?: string;
  role?: ChatRole;
  badges?: ChatBadge[];
  replyTo?: string;
  reply?: ReplyParent;
  ts: number;
}

export interface ChatHistoryMessage {
  type: 'chatHistory';
  messages: ChatHistoryItem[];
}

export interface ChatEntryMessage {
  type: 'chatMessage';
  message: ChatHistoryItem;
}

export interface EmoteCatalogItem {
  name: string;
  url: string;
  source?: 'twitch' | '7tv' | 'bttv';
}

export interface EmoteCatalogMessage {
  type: 'emoteCatalog';
  emotes: EmoteCatalogItem[];
}

export interface BadgeCatalogMessage {
  type: 'badgeCatalog';
  badges: BadgeCatalogEntry[];
}

export type ServerMessage =
  | HelloMessage
  | SceneUpdatedMessage
  | SkinUpdatedMessage
  | SnapshotMessage
  | ErrorMessage
  | MeMessage
  | { type: 'blacklistState'; entries: BlacklistEntry[]; imported: boolean; notice?: string }
  | AdminResultMessage
  | FeedbackResultMessage
  | AdminStateMessage
  | ChatHistoryMessage
  | ChatEntryMessage
  | EmoteCatalogMessage
  | BadgeCatalogMessage;

/** Цель админ-действия: Twitch user id или логин. */
export type AdminTarget = { userId: string } | { login: string };

export type AdminAction =
  | { kind: 'setSkin'; skin: string }
  | { kind: 'resetSkin' }
  | { kind: 'setBot'; bot: boolean | null }
  | { kind: 'hide'; hidden: boolean }
  | { kind: 'kick' }
  | { kind: 'grant'; skin: string; grant: boolean }
  | { kind: 'hideSkin'; skin: string; hidden: boolean }
  | { kind: 'setLocation'; location: string }
  | { kind: 'deleteFeedback'; id: string }
  | { kind: 'clearFeedback' };

/** Сообщения клиент → сервер. */
export type ClientMessage =
  | { type: 'auth'; token: string }
  | { type: 'setSkin'; skin: string }
  | { type: 'chat'; text: string; reply?: ChatReplyTarget }
  | { type: 'feedback'; text: string; name?: string }
  | { type: 'move'; x: number; y: number }
  | { type: 'moveDirection'; x: number; y: number }
  | { type: 'snowball'; x: number; y: number }
  | { type: 'sword'; x: number; y: number }
  | { type: 'playAnim'; anim: ManualAnimName | 'idle' }
  | { type: 'sled'; action: SledAction }
  | { type: 'beer'; action: BeerAction }
  | { type: 'logout' }
  | { type: 'blacklist'; action: BlacklistAction }
  | { type: 'admin'; target: AdminTarget; action: AdminAction };

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/** Идентификатор скина: безопасные символы, до 64 знаков. */
export function isSkinId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v);
}

/** Цвет в формате #rrggbb. */
export function isHexColor(v: unknown): v is string {
  return typeof v === 'string' && HEX_COLOR_RE.test(v);
}

/** Строгий разбор входящего сообщения клиента на сервере. */
export function parseClientMessage(raw: string): ClientMessage | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) return null;
  const m = data as { type?: unknown; token?: unknown; skin?: unknown; text?: unknown; x?: unknown; y?: unknown };
  if (m.type === 'auth' && typeof m.token === 'string' && m.token.length > 0 && m.token.length <= 1024) {
    return { type: 'auth', token: m.token };
  }
  if (m.type === 'setSkin' && isSkinId(m.skin)) return { type: 'setSkin', skin: m.skin };
  if (m.type === 'chat' && typeof m.text === 'string' && m.text.length <= 500 && m.text.trim().length > 0) {
    const rawReply = (data as { reply?: unknown }).reply;
    const reply = rawReply !== undefined ? parseChatReplyTarget(rawReply) : undefined;
    if (rawReply !== undefined && !reply) return null;
    return reply ? { type: 'chat', text: m.text, reply } : { type: 'chat', text: m.text };
  }
  if (m.type === 'feedback' && typeof m.text === 'string' && m.text.length <= 1200) {
    const text = m.text.trim();
    if (text.length === 0 || text.length > 1000) return null;
    const rawName = (data as { name?: unknown }).name;
    if (rawName !== undefined) {
      if (typeof rawName !== 'string' || rawName.length > 60) return null;
      const trimmedName = rawName.trim().slice(0, 40);
      return trimmedName ? { type: 'feedback', text, name: trimmedName } : { type: 'feedback', text };
    }
    return { type: 'feedback', text };
  }
  if (
    (m.type === 'move' || m.type === 'snowball' || m.type === 'sword') &&
    typeof m.x === 'number' &&
    typeof m.y === 'number' &&
    Number.isFinite(m.x) &&
    Number.isFinite(m.y) &&
    m.x >= -1000 &&
    m.x <= 10_000 &&
    m.y >= -1000 &&
    m.y <= 10_000
  ) {
    return { type: m.type, x: m.x, y: m.y };
  }
  if (
    m.type === 'moveDirection' &&
    (m.x === -1 || m.x === 0 || m.x === 1) &&
    (m.y === -1 || m.y === 0 || m.y === 1)
  ) {
    return { type: 'moveDirection', x: m.x, y: m.y };
  }
  if (m.type === 'playAnim') {
    const anim = (data as { anim?: unknown }).anim;
    if (anim === 'idle' || isManualAnim(anim)) return { type: 'playAnim', anim };
  }
  if (m.type === 'sled') {
    const action = (data as { action?: Partial<SledAction> }).action;
    if (action?.kind === 'toggle') return { type: 'sled', action: { kind: 'toggle' } };
    if (action?.kind === 'ride' && isSkinId(action.ownerId)) {
      return { type: 'sled', action: { kind: 'ride', ownerId: action.ownerId } };
    }
    return null;
  }
  if (m.type === 'beer') {
    const action = (data as { action?: unknown }).action;
    if (typeof action !== 'object' || action === null) return null;
    const a = action as { kind?: unknown; hold?: unknown; targetId?: unknown };
    if (a.kind === 'hold' && typeof a.hold === 'boolean') return { type: 'beer', action: { kind: 'hold', hold: a.hold } };
    if (a.kind === 'toast' && isSkinId(a.targetId)) return { type: 'beer', action: { kind: 'toast', targetId: a.targetId } };
  }
  if (m.type === 'blacklist') {
    const action = parseBlacklistAction((data as { action?: unknown }).action);
    return action ? { type: 'blacklist', action } : null;
  }
  if (m.type === 'logout') return { type: 'logout' };
  if (m.type === 'admin') {
    const target = parseTarget((data as { target?: unknown }).target);
    const action = parseAction((data as { action?: unknown }).action);
    if (target && action) return { type: 'admin', target, action };
  }
  return null;
}

function parseChatReplyTarget(v: unknown): ChatReplyTarget | null {
  if (typeof v !== 'object' || v === null) return null;
  const r = v as { id?: unknown; twitchId?: unknown; name?: unknown; text?: unknown };
  if (typeof r.name !== 'string') return null;
  const name = r.name.trim();
  if (name.length === 0 || name.length > 100) return null;
  const out: ChatReplyTarget = { name };
  if (r.id !== undefined) {
    if (typeof r.id !== 'string' || r.id.length === 0 || r.id.length > 64) return null;
    out.id = r.id;
  }
  if (r.twitchId !== undefined) {
    if (typeof r.twitchId !== 'string' || !/^[A-Za-z0-9-]{4,64}$/.test(r.twitchId)) return null;
    out.twitchId = r.twitchId;
  }
  if (r.text !== undefined) {
    if (typeof r.text !== 'string' || r.text.length > 200) return null;
    const trimmed = r.text.trim();
    if (trimmed) out.text = trimmed;
  }
  return out;
}

function parseTarget(v: unknown): AdminTarget | null {
  if (typeof v !== 'object' || v === null) return null;
  const t = v as { userId?: unknown; login?: unknown };
  if (typeof t.userId === 'string' && /^\d{1,20}$/.test(t.userId)) return { userId: t.userId };
  if (typeof t.login === 'string' && /^\w{1,25}$/.test(t.login)) return { login: t.login.toLowerCase() };
  return null;
}

function parseAction(v: unknown): AdminAction | null {
  if (typeof v !== 'object' || v === null) return null;
  const a = v as { id?: unknown; kind?: unknown; skin?: unknown; bot?: unknown; hidden?: unknown; grant?: unknown; location?: unknown };
  switch (a.kind) {
    case 'setSkin':
      return isSkinId(a.skin) ? { kind: 'setSkin', skin: a.skin } : null;
    case 'resetSkin':
    case 'kick':
    case 'clearFeedback':
      return { kind: a.kind };
    case 'setBot':
      return typeof a.bot === 'boolean' || a.bot === null ? { kind: 'setBot', bot: a.bot } : null;
    case 'hide':
      return typeof a.hidden === 'boolean' ? { kind: 'hide', hidden: a.hidden } : null;
    case 'grant':
      return isSkinId(a.skin) && typeof a.grant === 'boolean' ? { kind: 'grant', skin: a.skin, grant: a.grant } : null;
    case 'hideSkin':
      return isSkinId(a.skin) && typeof a.hidden === 'boolean' ? { kind: 'hideSkin', skin: a.skin, hidden: a.hidden } : null;
    case 'setLocation':
      return isSkinId(a.location) ? { kind: 'setLocation', location: a.location } : null;
    case 'deleteFeedback':
      return isSkinId(a.id) ? { kind: 'deleteFeedback', id: a.id } : null;
    default:
      return null;
  }
}

function isChatRole(v: unknown): v is ChatRole {
  return v === 'broadcaster' || v === 'mod' || v === 'vip';
}

function parseBubbleEmote(v: unknown): BubbleEmote | null {
  if (typeof v !== 'object' || v === null) return null;
  const e = v as { s?: unknown; l?: unknown; u?: unknown };
  if (
    typeof e.s !== 'number' ||
    !Number.isInteger(e.s) ||
    e.s < 0 ||
    typeof e.l !== 'number' ||
    !Number.isInteger(e.l) ||
    e.l <= 0 ||
    typeof e.u !== 'string' ||
    !isAllowedEmoteUrl(e.u)
  ) {
    return null;
  }
  return { s: e.s, l: e.l, u: e.u };
}

function parseChatHistoryItem(v: unknown): ChatHistoryItem | null {
  if (typeof v !== 'object' || v === null) return null;
  const m = v as Record<string, unknown>;
  if (
    typeof m.id !== 'string' ||
    m.id.length === 0 ||
    m.id.length > 64 ||
    typeof m.userId !== 'string' ||
    m.userId.length === 0 ||
    m.userId.length > 64 ||
    typeof m.name !== 'string' ||
    m.name.length === 0 ||
    m.name.length > 100 ||
    typeof m.text !== 'string' ||
    m.text.length === 0 ||
    m.text.length > 2000 ||
    typeof m.ts !== 'number' ||
    !Number.isFinite(m.ts) ||
    m.ts < 0
  ) {
    return null;
  }
  const out: ChatHistoryItem = {
    id: m.id,
    userId: m.userId,
    name: m.name,
    text: m.text,
    ts: m.ts,
  };
  if (m.twitchId !== undefined) {
    if (typeof m.twitchId !== 'string' || m.twitchId.length === 0 || m.twitchId.length > 64) return null;
    out.twitchId = m.twitchId;
  }
  if (m.color !== undefined) {
    if (!isHexColor(m.color)) return null;
    out.color = m.color;
  }
  if (m.role !== undefined) {
    if (!isChatRole(m.role)) return null;
    out.role = m.role;
  }
  if (m.badges !== undefined) {
    if (!Array.isArray(m.badges) || m.badges.length > 16) return null;
    const badges: ChatBadge[] = [];
    for (const rawBadge of m.badges) {
      const parsed = parseChatBadge(rawBadge);
      if (!parsed) return null;
      badges.push(parsed);
    }
    if (badges.length > 0) out.badges = badges;
  }
  if (m.replyTo !== undefined) {
    if (typeof m.replyTo !== 'string' || m.replyTo.length === 0 || m.replyTo.length > 64) return null;
    out.replyTo = m.replyTo.toLowerCase();
  }
  if (m.reply !== undefined) {
    const parsedReply = parseReplyParent(m.reply);
    if (!parsedReply) return null;
    out.reply = parsedReply;
  }
  if (m.emotes !== undefined) {
    if (!Array.isArray(m.emotes) || m.emotes.length > 200) return null;
    const emotes: BubbleEmote[] = [];
    for (const rawEmote of m.emotes) {
      const parsed = parseBubbleEmote(rawEmote);
      if (!parsed) return null;
      emotes.push(parsed);
    }
    if (emotes.length > 0) out.emotes = emotes;
  }
  return out;
}

function parseChatBadge(v: unknown): ChatBadge | null {
  if (typeof v !== 'object' || v === null) return null;
  const b = v as { id?: unknown; version?: unknown };
  if (!isValidBadgeId(b.id) || !isValidBadgeVersion(b.version)) return null;
  return { id: b.id, version: b.version };
}

function parseReplyParent(v: unknown): ReplyParent | null {
  if (typeof v !== 'object' || v === null) return null;
  const r = v as { id?: unknown; userId?: unknown; name?: unknown; text?: unknown };
  if (typeof r.name !== 'string') return null;
  const name = r.name.trim();
  if (name.length === 0 || name.length > 100) return null;
  const out: ReplyParent = { name };
  if (r.id !== undefined) {
    if (typeof r.id !== 'string' || r.id.length === 0 || r.id.length > 64) return null;
    out.id = r.id;
  }
  if (r.userId !== undefined) {
    if (typeof r.userId !== 'string' || r.userId.length === 0 || r.userId.length > 64) return null;
    out.userId = r.userId;
  }
  if (r.text !== undefined) {
    if (typeof r.text !== 'string' || r.text.length > 300) return null;
    const trimmed = r.text.trim();
    if (trimmed) out.text = trimmed;
  }
  return out;
}

function parseEmoteCatalogItem(v: unknown): EmoteCatalogItem | null {
  if (typeof v !== 'object' || v === null) return null;
  const e = v as { name?: unknown; url?: unknown; source?: unknown };
  if (typeof e.name !== 'string' || e.name.length === 0 || e.name.length > 64 || /\s/.test(e.name)) return null;
  if (typeof e.url !== 'string' || !isAllowedEmoteUrl(e.url)) return null;
  const out: EmoteCatalogItem = { name: e.name, url: e.url };
  if (e.source !== undefined) {
    if (e.source !== 'twitch' && e.source !== '7tv' && e.source !== 'bttv') return null;
    out.source = e.source;
  }
  return out;
}

function parseBadgeCatalogEntry(v: unknown): BadgeCatalogEntry | null {
  if (typeof v !== 'object' || v === null) return null;
  const b = v as { id?: unknown; version?: unknown; url?: unknown; title?: unknown };
  if (!isValidBadgeId(b.id) || !isValidBadgeVersion(b.version)) return null;
  if (typeof b.url !== 'string' || !isAllowedBadgeUrl(b.url)) return null;
  if (typeof b.title !== 'string' || b.title.length > 120) return null;
  return { id: b.id, version: b.version, url: b.url, title: b.title };
}

/** Строгий разбор входящего JSON на клиенте. Возвращает null, если формат неверен. */
export function parseServerMessage(raw: string): ServerMessage | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) return null;
  const m = data as { type?: unknown; messages?: unknown; message?: unknown; emotes?: unknown; badges?: unknown };
  if (m.type === 'hello' || m.type === 'sceneUpdated' || m.type === 'snapshot' || m.type === 'error' || m.type === 'me' || m.type === 'blacklistState' || m.type === 'adminResult' || m.type === 'feedbackResult' || m.type === 'adminState') {
    return data as ServerMessage;
  }
  if (m.type === 'chatMessage') {
    const item = parseChatHistoryItem(m.message);
    return item ? { type: 'chatMessage', message: item } : null;
  }
  if (m.type === 'chatHistory') {
    if (!Array.isArray(m.messages) || m.messages.length > 200) return null;
    const messages: ChatHistoryItem[] = [];
    for (const rawItem of m.messages) {
      const parsed = parseChatHistoryItem(rawItem);
      if (!parsed) return null;
      messages.push(parsed);
    }
    return { type: 'chatHistory', messages };
  }
  if (m.type === 'emoteCatalog') {
    if (!Array.isArray(m.emotes) || m.emotes.length > 2000) return null;
    const emotes: EmoteCatalogItem[] = [];
    for (const rawEmote of m.emotes) {
      const parsed = parseEmoteCatalogItem(rawEmote);
      if (!parsed) return null;
      emotes.push(parsed);
    }
    return { type: 'emoteCatalog', emotes };
  }
  if (m.type === 'badgeCatalog') {
    if (!Array.isArray(m.badges) || m.badges.length > 3000) return null;
    const badges: BadgeCatalogEntry[] = [];
    for (const rawBadge of m.badges) {
      const parsed = parseBadgeCatalogEntry(rawBadge);
      if (!parsed) return null;
      badges.push(parsed);
    }
    return { type: 'badgeCatalog', badges };
  }
  return null;
}
