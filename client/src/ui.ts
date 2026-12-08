import {
  badgeKey,
  evaluateSkeletonMatrices,
  isAllowedEmoteUrl,
  isHexColor,
  type AdminAction,
  type AdminStateMessage,
  type AdminTarget,
  type BadgeCatalogEntry,
  type ChatBadge,
  type ChatHistoryItem,
  type ChatReplyTarget,
  type ChatRole,
  type EmoteCatalogItem,
  type ManualAnimName,
  type MeMessage,
  type SkinManifest,
} from '@chatscene/shared';
import type { BlacklistEntry } from './blacklist.js';
import { createBadgeElement, resolveBadgeMeta, resolveDisplayBadges } from './chatBadges.js';
import {
  collectMessagePreviews,
  extractLinksFromText,
  type TelegramPostInfo,
  type TweetLinkInfo,
  type YouTubeLinkInfo,
} from './linkPreview.js';
import { isUserMentionedInMessage, splitMentionsInText } from './mentions.js';
import { drawRoleOnPreview } from './roleBadges.js';
import { loadSkeleton } from './skins.js';

export interface SceneUserInfo {
  id: string;
  name: string;
  skin?: string;
  color?: string;
  role?: ChatRole;
  badges?: ChatBadge[];
}

export interface UiHandlers {
  onLogin: (withChat: boolean) => void;
  onLogout: () => void;
  onPickSkin: (skin: string) => void;
  onAdmin: (target: AdminTarget, action: AdminAction) => void;
  onSendChat: (text: string, reply?: ChatReplyTarget) => void;
  onToggleSnowballMode: (enabled: boolean) => void;
  onPlayAnim: (anim: ManualAnimName | 'idle') => void;
  onAddBlacklist: (target: { id?: string; name: string }) => void;
  onRemoveBlacklist: (key: string) => void;
  onClearBlacklist: () => void;
}

export interface UiOptions {
  httpBase?: string;
}

type ModalKind = 'login' | 'skins' | 'blacklist' | 'admin' | 'character' | 'image' | null;

interface SkinThumb {
  name: string;
  frameWidth: number;
  frameHeight: number;
  anchorX: number;
  anchorY: number;
  width: number;
  height: number;
  src: HTMLCanvasElement;
}

const skinThumbCache = new Map<string, Promise<SkinThumb | null>>();

const ANIM_MENU_ITEMS: ReadonlyArray<{ anim: ManualAnimName; emoji: string; label: string }> = [
  { anim: 'wave', emoji: '👋', label: 'Помахать' },
  { anim: 'dance', emoji: '💃', label: 'Танец' },
  { anim: 'sad', emoji: '😢', label: 'Грусть' },
  { anim: 'laugh', emoji: '😂', label: 'Смех' },
  { anim: 'cheer', emoji: '🎉', label: 'Радость' },
  { anim: 'angry', emoji: '😡', label: 'Злость' },
  { anim: 'sleep', emoji: '😴', label: 'Сон' },
  { anim: 'love', emoji: '❤️', label: 'Любовь' },
  { anim: 'panic', emoji: '😱', label: 'Паника' },
];

function skinUrl(id: string, file: string): string {
  return `${import.meta.env.BASE_URL}skins/${encodeURIComponent(id)}/${file}`;
}

/** Собирает позу покоя (idle t=0) из 2x пиксель-арт атласа и skeleton.json с кешированием. */
function loadSkinThumb(id: string): Promise<SkinThumb | null> {
  let p = skinThumbCache.get(id);
  if (!p) {
    p = (async () => {
      try {
        const [res, skel] = await Promise.all([fetch(skinUrl(id, 'manifest.json')), loadSkeleton()]);
        if (!res.ok || !skel) return null;
        const m = (await res.json()) as SkinManifest;
        const img = new Image();
        img.src = skinUrl(id, m.atlas);
        await img.decode();

        const hdScale = 2;
        const frameWidth = 24;
        const frameHeight = 34;
        const anchorX = 12;
        const anchorY = 31;

        const c = document.createElement('canvas');
        c.width = frameWidth * hdScale;
        c.height = frameHeight * hdScale;
        const ctx = c.getContext('2d');
        if (!ctx) return null;
        ctx.imageSmoothingEnabled = false;

        const mats = evaluateSkeletonMatrices(skel, 'idle', 0);
        const rigToCanvas = m.rigScale * hdScale;
        for (const slot of skel.slots) {
          const region = m.parts[slot.part];
          if (!region || region.w <= 0 || region.h <= 0) continue;
          const mat = mats[slot.bone];
          ctx.save();
          ctx.translate(anchorX * hdScale, anchorY * hdScale);
          ctx.scale(rigToCanvas, rigToCanvas);
          ctx.transform(mat.a, mat.b, mat.c, mat.d, mat.tx, mat.ty);
          ctx.drawImage(img, region.x, region.y, region.w, region.h, -region.ax, -region.ay, region.w, region.h);
          ctx.restore();
        }

        return {
          name: m.name || id,
          frameWidth,
          frameHeight,
          anchorX,
          anchorY,
          width: frameWidth * 2,
          height: frameHeight * 2,
          src: c,
        };
      } catch {
        return null;
      }
    })();
    skinThumbCache.set(id, p);
  }
  return p;
}

function makePreviewCanvas(thumb: SkinThumb): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = thumb.src.width;
  c.height = thumb.src.height;
  c.style.cssText = `width:${thumb.width}px;height:${thumb.height}px;image-rendering:pixelated`;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(thumb.src, 0, 0);
  }
  return c;
}

function readablePreviewColor(raw?: string): string {
  if (!isHexColor(raw)) return '#f3f4f6';
  const r = parseInt(raw.slice(1, 3), 16);
  const g = parseInt(raw.slice(3, 5), 16);
  const b = parseInt(raw.slice(5, 7), 16);
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  if (lum >= 0.34) return raw;
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h /= 6;
  }
  const hslToRgb = (hh: number, ss: number, ll: number): [number, number, number] => {
    if (ss === 0) {
      const v = Math.round(ll * 255);
      return [v, v, v];
    }
    const hue2rgb = (p: number, q: number, t: number): number => {
      let tt = t;
      if (tt < 0) tt += 1;
      if (tt > 1) tt -= 1;
      if (tt < 1 / 6) return p + (q - p) * 6 * tt;
      if (tt < 1 / 2) return q;
      if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
      return p;
    };
    const q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss;
    const p = 2 * ll - q;
    return [
      Math.round(hue2rgb(p, q, hh + 1 / 3) * 255),
      Math.round(hue2rgb(p, q, hh) * 255),
      Math.round(hue2rgb(p, q, hh - 1 / 3) * 255),
    ];
  };
  let lo = l;
  let hi = 0.96;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    const [mr, mg, mb] = hslToRgb(h, s, mid);
    if (0.2126 * lin(mr) + 0.7152 * lin(mg) + 0.0722 * lin(mb) >= 0.34) hi = mid;
    else lo = mid;
  }
  const [fr, fg, fb] = hslToRgb(h, s, hi);
  return `#${[fr, fg, fb].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function makeCharacterStageCanvas(thumb: SkinThumb, role?: ChatRole): HTMLCanvasElement {
  const scale = 2;
  const logicalW = 38;
  const logicalH = 48;
  const anchorX = 17;
  const anchorY = 44;

  const c = document.createElement('canvas');
  c.width = logicalW * scale;
  c.height = logicalH * scale;
  c.style.cssText = `width:${logicalW * scale}px;height:${logicalH * scale}px;image-rendering:pixelated`;
  const ctx = c.getContext('2d');
  if (!ctx) return c;

  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.34)';
  ctx.beginPath();
  ctx.ellipse(anchorX * scale, anchorY * scale + 1, 9 * scale, 2.5 * scale, 0, 0, Math.PI * 2);
  ctx.fill();

  const sx = Math.round((anchorX - thumb.anchorX) * scale);
  const sy = Math.round((anchorY - thumb.anchorY) * scale);
  ctx.drawImage(thumb.src, sx, sy, thumb.frameWidth * scale, thumb.frameHeight * scale);

  if (role) {
    drawRoleOnPreview(ctx, role, scale, anchorX, anchorY);
  }
  return c;
}

const ROLE_LABELS: Record<ChatRole, string> = {
  broadcaster: 'Стример',
  mod: 'Модератор',
  vip: 'VIP',
};

const CHAT_OPEN_STORAGE_KEY = 'chatscene:chatOpen';
const CHAT_WIDTH_STORAGE_KEY = 'chatscene:chatWidth';
const CHAT_HEIGHT_STORAGE_KEY = 'chatscene:chatHeight';
const PREVIEW_MAX_STORAGE_KEY = 'chatscene:previewMaxPx';
const DEFAULT_PREVIEW_MAX_PX = 300;
const MIN_PREVIEW_MAX_PX = 140;
const MAX_PREVIEW_MAX_PX = 640;
const PREVIEW_PRESETS = [200, 300, 420, 560] as const;
const MAX_CLIENT_CHAT = 150;

function readInitialChatOpen(): boolean {
  try {
    const raw = window.localStorage.getItem(CHAT_OPEN_STORAGE_KEY);
    if (raw === '0') return false;
    if (raw === '1') return true;
  } catch {
    /* ignore storage restrictions */
  }
  return true;
}

function saveChatOpen(open: boolean): void {
  try {
    window.localStorage.setItem(CHAT_OPEN_STORAGE_KEY, open ? '1' : '0');
  } catch {
    /* ignore storage restrictions */
  }
}

function readStoredNumber(key: string): number | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

function writeStoredNumber(key: string, value: number | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, String(Math.round(value)));
  } catch {
    /* ignore storage restrictions */
  }
}

function isPortraitChatLayout(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(orientation: portrait), (max-width: 640px)').matches;
}

function clampChatWidth(w: number): number {
  const maxW = Math.max(240, Math.min(640, window.innerWidth - 280));
  return Math.round(Math.max(240, Math.min(maxW, w)));
}

function clampChatHeight(h: number): number {
  const maxH = Math.max(180, window.innerHeight - 150);
  return Math.round(Math.max(180, Math.min(maxH, h)));
}

function clampPreviewMaxPx(px: number): number {
  return Math.round(Math.max(MIN_PREVIEW_MAX_PX, Math.min(MAX_PREVIEW_MAX_PX, px)));
}

function formatChatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

interface TweetPreviewMeta {
  id: string;
  authorName: string;
  authorHandle: string;
  authorAvatar?: string;
  text: string;
  createdAt?: string;
  images: string[];
  hasVideo?: boolean;
  replies?: number;
  retweets?: number;
  likes?: number;
  quote?: {
    authorName: string;
    authorHandle: string;
    text: string;
  };
}

interface TelegramPreviewMeta {
  channel: string;
  postId: string;
  authorName: string;
  authorAvatar?: string;
  text: string;
  createdAt?: string;
  views?: string;
  images: string[];
  hasVideo?: boolean;
}

function formatCompactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(n);
}

function formatPostDate(raw?: string): string {
  if (!raw) return '';
  const ts = Date.parse(raw);
  if (!Number.isFinite(ts)) return raw;
  try {
    const d = new Date(ts);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return d.toLocaleDateString('ru-RU', {
      day: 'numeric',
      month: 'short',
      ...(sameYear ? {} : { year: 'numeric' }),
    });
  } catch {
    return '';
  }
}

interface EmojiChoice {
  char: string;
  label: string;
  keywords: string;
}

const BUILTIN_EMOJIS: readonly EmojiChoice[] = [
  { char: '😀', label: 'smile', keywords: 'улыбка радость smile grin' },
  { char: '😂', label: 'joy', keywords: 'смех слезы lol kekw laugh joy' },
  { char: '🤣', label: 'rofl', keywords: 'ржу смех rofl lmao' },
  { char: '😊', label: 'blush', keywords: 'мило смущение blush cute' },
  { char: '😍', label: 'heart_eyes', keywords: 'любовь восторг love heart' },
  { char: '🥰', label: 'hearts', keywords: 'сердечки любовь love' },
  { char: '🥳', label: 'party', keywords: 'праздник вечеринка party' },
  { char: '😎', label: 'cool', keywords: 'круто очки cool ez' },
  { char: '🤔', label: 'think', keywords: 'думаю hmm think' },
  { char: '😮', label: 'wow', keywords: 'ого шок удивление wow pog' },
  { char: '😢', label: 'cry', keywords: 'грусть плачу sad cry' },
  { char: '😭', label: 'sob', keywords: 'рыдаю слезы sob biblethump' },
  { char: '😡', label: 'angry', keywords: 'злость гнев angry mad rage' },
  { char: '👍', label: 'like', keywords: 'лайк класс ок thumbsup' },
  { char: '👎', label: 'dislike', keywords: 'дизлайк плохо thumbsdown' },
  { char: '👏', label: 'clap', keywords: 'хлопки аплодисменты clap gg' },
  { char: '🙏', label: 'pray', keywords: 'пожалуйста спасибо молюсь pray' },
  { char: '🔥', label: 'fire', keywords: 'огонь топ жара fire lit' },
  { char: '❤️', label: 'heart', keywords: 'сердце любовь heart' },
  { char: '✨', label: 'sparkles', keywords: 'искры блеск магия sparkles' },
  { char: '❄️', label: 'snowflake', keywords: 'снег снежинка зима snow winter' },
  { char: '⛄', label: 'snowman', keywords: 'снеговик зима snowman' },
  { char: '🎉', label: 'tada', keywords: 'салют поздравляю ура tada gz' },
  { char: '👀', label: 'eyes', keywords: 'глаза смотрю палю eyes' },
  { char: '💀', label: 'skull', keywords: 'череп умер смешно skull rip' },
  { char: '🤡', label: 'clown', keywords: 'клоун clown' },
  { char: '🫡', label: 'salute', keywords: 'честь салют уважение salute o7' },
  { char: '🤝', label: 'handshake', keywords: 'рукопожатие договорились deal gg' },
  { char: '✌️', label: 'peace', keywords: 'привет мир победа peace' },
  { char: '💯', label: '100', keywords: 'сотка точно база 100' },
  { char: '⭐', label: 'star', keywords: 'звезда star' },
  { char: '⚡', label: 'zap', keywords: 'молния энергия zap' },
  { char: '🍕', label: 'pizza', keywords: 'пицца еда pizza' },
  { char: '☕', label: 'coffee', keywords: 'кофе чай coffee tea' },
  { char: '🎮', label: 'game', keywords: 'игра геймпад game' },
  { char: '👑', label: 'crown', keywords: 'корона стример король crown' },
  { char: '💎', label: 'gem', keywords: 'алмаз вип gem vip diamond' },
];

type SuggestEntry =
  | { kind: 'mention'; userId: string; name: string; color?: string; role?: ChatRole; badges?: ChatBadge[]; online: boolean }
  | { kind: 'emote'; name: string; url: string; source?: string }
  | { kind: 'emoji'; char: string; label: string };

interface ActiveSuggestQuery {
  mode: 'mention' | 'emote';
  query: string;
  start: number;
  end: number;
}

/** Единый HUD и модальные окна управления. Весь пользовательский текст выводится через textContent. */
export class Panel {
  private readonly snowWrap = document.createElement('div');
  private readonly hud = document.createElement('div');
  private readonly toast = document.createElement('div');
  private readonly drawerHost = document.createElement('div');
  private readonly modalHost = document.createElement('div');
  private readonly chatPanel = document.createElement('aside');
  private readonly chatCountEl = document.createElement('span');
  private readonly chatMessagesEl = document.createElement('div');
  private readonly chatJumpBtn = document.createElement('button');
  private readonly emotePickerEl = document.createElement('div');
  private readonly emoteSearchInput = document.createElement('input');
  private readonly emotePickerBody = document.createElement('div');
  private readonly suggestEl = document.createElement('div');
  private readonly chatFooter = document.createElement('div');
  private readonly chatReplyBanner = document.createElement('div');
  private readonly chatReplyLabel = document.createElement('div');
  private readonly chatReplyPreview = document.createElement('div');
  private readonly chatRoot = document.createElement('form');
  private readonly chatInput = document.createElement('input');
  private readonly emoteToggleBtn = document.createElement('button');
  private readonly chatSettingsBtn = document.createElement('button');
  private readonly chatSettingsEl = document.createElement('div');
  private readonly chatSettingsValEl = document.createElement('span');
  private readonly chatSettingsRange = document.createElement('input');
  private readonly previewPresetBtns = new Map<number, HTMLButtonElement>();
  private readonly chatSplitter = document.createElement('div');
  private readonly chatToggleBtn = document.createElement('button');
  private readonly chatUnreadEl = document.createElement('span');

  private readonly httpBase: string;
  private readonly ytMetaCache = new Map<string, Promise<{ title: string; author: string } | null>>();
  private readonly tweetMetaCache = new Map<string, Promise<TweetPreviewMeta | null>>();
  private readonly tgMetaCache = new Map<string, Promise<TelegramPreviewMeta | null>>();
  private readonly imgProbeCache = new Map<string, Promise<{ isImage: boolean; url?: string }>>();

  private drawerOpen = false;
  private chatOpen = readInitialChatOpen();
  private chatSettingsOpen = false;
  private previewMaxPx = clampPreviewMaxPx(readStoredNumber(PREVIEW_MAX_STORAGE_KEY) ?? DEFAULT_PREVIEW_MAX_PX);
  private emotePickerOpen = false;
  private emoteSearchQuery = '';
  private activeModal: ModalKind = null;
  private lightboxUrl: string | null = null;
  private wantChat = false;
  private me: MeMessage | null = null;
  private note = '';
  private locationId = '';
  private snowballMode = false;
  private actionsMenuOpen = false;
  private selfAnim: ManualAnimName | null = null;
  private actionsToggleBtn: HTMLButtonElement | null = null;
  private animStopBtn: HTMLButtonElement | null = null;
  private animMenuBtns = new Map<ManualAnimName, HTMLButtonElement>();
  private snowballChargeUntil = 0;
  private snowballChargeTotalMs = 0;
  private snowballChargeRaf: number | null = null;
  private snowChargeWrapEl: HTMLDivElement | null = null;
  private snowChargeStateEl: HTMLSpanElement | null = null;
  private snowChargeFillEl: HTMLDivElement | null = null;
  private adminState: AdminStateMessage | null = null;
  private targetText = '';
  private targetId: string | null = null;
  private adminSkin = '';
  private pickedChar: SceneUserInfo | null = null;
  private blacklist: readonly BlacklistEntry[] = [];
  private sceneUsers: readonly SceneUserInfo[] = [];
  private blacklistInputValue = '';
  private chatMessages: ChatHistoryItem[] = [];
  private replyingTo: ChatReplyTarget | null = null;
  private serverEmotes: EmoteCatalogItem[] = [];
  private seenEmotes = new Map<string, EmoteCatalogItem>();
  private badgeCatalog = new Map<string, BadgeCatalogEntry>();
  private activeSuggest: ActiveSuggestQuery | null = null;
  private suggestItems: SuggestEntry[] = [];
  private suggestIndex = 0;
  private stickToBottom = true;
  private unreadCount = 0;
  private unreadMention = false;

  constructor(private readonly h: UiHandlers, opts: UiOptions = {}) {
    this.httpBase = (opts.httpBase ?? '').replace(/\/$/, '');
    this.snowWrap.className = 'cs-snow-wrap';
    this.stopSceneEvents(this.snowWrap);
    document.body.appendChild(this.snowWrap);

    this.hud.className = 'cs-hud';
    this.stopSceneEvents(this.hud);
    document.body.appendChild(this.hud);

    this.toast.className = 'cs-toast';
    this.toast.style.display = 'none';
    document.body.appendChild(this.toast);

    this.drawerHost.style.display = 'none';
    this.stopSceneEvents(this.drawerHost);
    document.body.appendChild(this.drawerHost);

    this.modalHost.style.display = 'none';
    this.stopSceneEvents(this.modalHost);
    document.body.appendChild(this.modalHost);

    // Боковая (или нижняя на портретных экранах) панель истории и ввода чата
    this.chatPanel.className = 'cs-chat-panel';
    this.chatPanel.setAttribute('aria-label', 'Чат');
    this.stopSceneEvents(this.chatPanel);

    const chatHeader = document.createElement('div');
    chatHeader.className = 'cs-chat-header';
    const chatTitleWrap = document.createElement('div');
    chatTitleWrap.className = 'cs-chat-title-wrap';
    const chatTitle = document.createElement('h2');
    chatTitle.className = 'cs-chat-title';
    chatTitle.textContent = 'Чат';
    this.chatCountEl.className = 'cs-chat-count';
    chatTitleWrap.append(chatTitle, this.chatCountEl);

    const headerActions = document.createElement('div');
    headerActions.className = 'cs-chat-header-actions';

    this.chatSettingsBtn.type = 'button';
    this.chatSettingsBtn.className = 'cs-icon-btn cs-chat-settings-btn';
    this.chatSettingsBtn.title = 'Размер превью в чате';
    this.chatSettingsBtn.setAttribute('aria-label', 'Настройки превью в чате');
    this.chatSettingsBtn.setAttribute('aria-expanded', 'false');
    this.chatSettingsBtn.appendChild(this.slidersIcon());
    this.chatSettingsBtn.onclick = () => this.setChatSettingsOpen(!this.chatSettingsOpen);

    const hideChatBtn = this.button('Скрыть', () => this.setChatOpen(false), 'ghost', true);
    hideChatBtn.setAttribute('aria-label', 'Скрыть чат');
    headerActions.append(this.chatSettingsBtn, hideChatBtn);
    chatHeader.append(chatTitleWrap, headerActions);

    const chatBody = document.createElement('div');
    chatBody.className = 'cs-chat-body';

    this.chatMessagesEl.className = 'cs-chat-messages is-empty';
    this.chatMessagesEl.setAttribute('role', 'log');
    this.chatMessagesEl.setAttribute('aria-live', 'polite');
    this.chatMessagesEl.addEventListener('pointerdown', () => {
      if (this.chatSettingsOpen) this.setChatSettingsOpen(false);
    });
    this.chatMessagesEl.addEventListener('scroll', () => {
      const dist = this.chatMessagesEl.scrollHeight - this.chatMessagesEl.scrollTop - this.chatMessagesEl.clientHeight;
      this.stickToBottom = dist <= 40;
      if (this.stickToBottom) this.chatJumpBtn.style.display = 'none';
    });

    this.chatJumpBtn.type = 'button';
    this.chatJumpBtn.className = 'cs-chat-jump';
    this.chatJumpBtn.textContent = 'Новые сообщения ↓';
    this.chatJumpBtn.style.display = 'none';
    this.chatJumpBtn.onclick = () => {
      this.stickToBottom = true;
      this.chatJumpBtn.style.display = 'none';
      this.scrollChatToBottom();
    };

    // Настройка максимального размера превью картинок и YouTube в чате
    this.chatSettingsEl.className = 'cs-chat-settings';
    this.chatSettingsEl.style.display = 'none';
    const settingsHead = document.createElement('div');
    settingsHead.className = 'cs-chat-settings-head';
    const settingsTitle = document.createElement('span');
    settingsTitle.className = 'cs-chat-settings-title';
    settingsTitle.textContent = 'Макс. ширина превью';
    this.chatSettingsValEl.className = 'cs-chat-settings-val';
    settingsHead.append(settingsTitle, this.chatSettingsValEl);

    this.chatSettingsRange.type = 'range';
    this.chatSettingsRange.className = 'cs-range';
    this.chatSettingsRange.min = String(MIN_PREVIEW_MAX_PX);
    this.chatSettingsRange.max = String(MAX_PREVIEW_MAX_PX);
    this.chatSettingsRange.step = '10';
    this.chatSettingsRange.setAttribute('aria-label', 'Максимальная ширина превью в пикселях');
    this.chatSettingsRange.oninput = () => {
      this.setPreviewMaxPx(Number(this.chatSettingsRange.value));
    };

    const presetsRow = document.createElement('div');
    presetsRow.className = 'cs-preview-presets';
    for (const px of PREVIEW_PRESETS) {
      const pBtn = document.createElement('button');
      pBtn.type = 'button';
      pBtn.className = 'cs-preview-preset';
      pBtn.textContent = `${px} px`;
      pBtn.onclick = () => this.setPreviewMaxPx(px);
      this.previewPresetBtns.set(px, pBtn);
      presetsRow.appendChild(pBtn);
    }

    const settingsNote = document.createElement('p');
    settingsNote.className = 'cs-chat-settings-note';
    settingsNote.textContent = 'Ограничивает ширину и высоту картинок и карточек YouTube в чате.';

    this.chatSettingsEl.append(settingsHead, this.chatSettingsRange, presetsRow, settingsNote);

    // Всплывающая панель выбора смайликов и эмоутов
    this.emotePickerEl.className = 'cs-emote-picker';
    this.emotePickerEl.style.display = 'none';
    const pickerHead = document.createElement('div');
    pickerHead.className = 'cs-emote-picker-head';
    this.emoteSearchInput.type = 'text';
    this.emoteSearchInput.className = 'cs-input';
    this.emoteSearchInput.placeholder = 'Поиск смайлика…';
    this.emoteSearchInput.autocomplete = 'off';
    this.emoteSearchInput.oninput = () => {
      this.emoteSearchQuery = this.emoteSearchInput.value.trim().toLowerCase();
      this.renderEmotePickerBody();
    };
    const closePickerBtn = document.createElement('button');
    closePickerBtn.type = 'button';
    closePickerBtn.className = 'cs-icon-btn';
    closePickerBtn.textContent = '×';
    closePickerBtn.setAttribute('aria-label', 'Закрыть выбор смайликов');
    closePickerBtn.onclick = () => this.setEmotePickerOpen(false);
    pickerHead.append(this.emoteSearchInput, closePickerBtn);
    this.emotePickerBody.className = 'cs-emote-picker-body';
    this.emotePickerEl.append(pickerHead, this.emotePickerBody);

    // Выпадающий список подсказок при вводе @ или :
    this.suggestEl.className = 'cs-chat-suggest';
    this.suggestEl.style.display = 'none';
    this.suggestEl.setAttribute('role', 'listbox');

    chatBody.append(this.chatMessagesEl, this.chatJumpBtn, this.chatSettingsEl, this.emotePickerEl, this.suggestEl);

    this.chatFooter.className = 'cs-chat-footer';

    this.chatReplyBanner.className = 'cs-chat-replying';
    this.chatReplyBanner.style.display = 'none';
    const replyInfo = document.createElement('div');
    replyInfo.className = 'cs-chat-replying-info';
    this.chatReplyLabel.className = 'cs-chat-replying-label';
    this.chatReplyPreview.className = 'cs-chat-replying-text';
    replyInfo.append(this.chatReplyLabel, this.chatReplyPreview);
    const cancelReplyBtn = document.createElement('button');
    cancelReplyBtn.type = 'button';
    cancelReplyBtn.className = 'cs-icon-btn cs-chat-replying-close';
    cancelReplyBtn.textContent = '×';
    cancelReplyBtn.setAttribute('aria-label', 'Отменить ответ');
    cancelReplyBtn.onclick = () => this.clearReply();
    this.chatReplyBanner.append(replyInfo, cancelReplyBtn);

    this.chatRoot.className = 'cs-chat-form';
    this.chatInput.type = 'text';
    this.chatInput.maxLength = 500;
    this.chatInput.placeholder = 'Сообщение (@ ник, : смайл)…';
    this.chatInput.autocomplete = 'off';
    this.chatInput.className = 'cs-input';
    this.chatInput.addEventListener('input', () => this.syncAutocomplete());
    this.chatInput.addEventListener('click', () => this.syncAutocomplete());
    this.chatInput.addEventListener('keydown', (e) => this.handleChatInputKeyDown(e));
    this.chatInput.addEventListener('keyup', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Enter' && e.key !== 'Tab' && e.key !== 'Escape') {
        this.syncAutocomplete();
      }
    });
    this.chatInput.addEventListener('blur', () => {
      window.setTimeout(() => {
        if (document.activeElement !== this.chatInput) this.closeAutocomplete();
      }, 120);
    });

    this.emoteToggleBtn.type = 'button';
    this.emoteToggleBtn.className = 'cs-icon-btn cs-chat-emote-btn';
    this.emoteToggleBtn.title = 'Выбрать смайлик';
    this.emoteToggleBtn.setAttribute('aria-label', 'Выбрать смайлик');
    this.emoteToggleBtn.setAttribute('aria-expanded', 'false');
    this.emoteToggleBtn.appendChild(this.smileyIcon());
    this.emoteToggleBtn.onclick = () => this.setEmotePickerOpen(!this.emotePickerOpen);

    const sendBtn = this.button('Отправить', () => undefined, 'primary');
    sendBtn.type = 'submit';
    this.chatRoot.append(this.chatInput, this.emoteToggleBtn, sendBtn);
    this.chatRoot.onsubmit = (e) => {
      e.preventDefault();
      const text = this.chatInput.value.trim();
      if (!text) return;
      this.closeAutocomplete();
      this.setEmotePickerOpen(false);
      const reply = this.replyingTo ?? undefined;
      this.h.onSendChat(text, reply);
      this.chatInput.value = '';
      this.clearReply();
    };

    this.chatSplitter.className = 'cs-chat-splitter';
    this.chatSplitter.setAttribute('role', 'separator');
    this.chatSplitter.setAttribute('aria-label', 'Изменить размер чата');
    this.chatSplitter.title = 'Потяните для изменения размера · Двойной клик — сброс';
    this.setupChatSplitter();

    this.chatPanel.append(chatHeader, chatBody, this.chatFooter, this.chatSplitter);
    document.body.appendChild(this.chatPanel);
    this.applySavedChatSize();
    this.applyPreviewMaxPx();

    // Кнопка открытия скрытого чата
    this.chatToggleBtn.type = 'button';
    this.chatToggleBtn.className = 'cs-chat-toggle';
    this.chatToggleBtn.setAttribute('aria-label', 'Показать чат');
    this.stopSceneEvents(this.chatToggleBtn);
    const chatToggleLabel = document.createElement('span');
    chatToggleLabel.textContent = 'Чат';
    this.chatUnreadEl.className = 'cs-chat-unread';
    this.chatUnreadEl.style.display = 'none';
    this.chatToggleBtn.append(this.chatIcon(), chatToggleLabel, this.chatUnreadEl);
    this.chatToggleBtn.onclick = () => this.setChatOpen(true);
    document.body.appendChild(this.chatToggleBtn);

    // Сдвиг нижней панели чата над экранной клавиатурой на вертикальных/мобильных экранах.
    const vv = window.visualViewport;
    if (vv) {
      const syncKeyboardOffset = (): void => {
        const portraitOrMobile = isPortraitChatLayout();
        const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
        if (portraitOrMobile && kb > 24 && this.chatOpen) {
          this.chatPanel.style.bottom = `${Math.round(kb)}px`;
          this.chatPanel.style.maxHeight = `${Math.max(160, Math.round(vv.height - 64))}px`;
          if (this.stickToBottom) this.scrollChatToBottom();
        } else {
          this.chatPanel.style.bottom = '';
          this.chatPanel.style.maxHeight = '';
        }
      };
      vv.addEventListener('resize', syncKeyboardOffset);
      vv.addEventListener('scroll', syncKeyboardOffset);
    }

    window.addEventListener('resize', () => this.applySavedChatSize());

    document.addEventListener(
      'pointerdown',
      (e) => {
        if (!this.actionsMenuOpen) return;
        const target = e.target;
        if (target instanceof Node && this.snowWrap.contains(target)) return;
        this.actionsMenuOpen = false;
        this.renderSnowToggle();
      },
      true,
    );

    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (this.activeSuggest) {
        e.preventDefault();
        this.closeAutocomplete();
      } else if (this.chatSettingsOpen) {
        e.preventDefault();
        this.setChatSettingsOpen(false);
      } else if (this.emotePickerOpen) {
        e.preventDefault();
        this.setEmotePickerOpen(false);
      } else if (this.actionsMenuOpen) {
        e.preventDefault();
        this.actionsMenuOpen = false;
        this.renderSnowToggle();
      } else if (this.activeModal !== null) {
        e.preventDefault();
        this.closeModal();
      } else if (this.drawerOpen) {
        e.preventDefault();
        this.closeDrawer();
      } else if (this.replyingTo) {
        e.preventDefault();
        this.clearReply();
      }
    });

    this.syncChatVisibility();
    this.renderChatMessages();
    this.render();
  }

  private setPreviewMaxPx(px: number): void {
    this.previewMaxPx = clampPreviewMaxPx(px);
    writeStoredNumber(PREVIEW_MAX_STORAGE_KEY, this.previewMaxPx);
    this.applyPreviewMaxPx();
    if (this.stickToBottom) this.scrollChatToBottom();
  }

  private applyPreviewMaxPx(): void {
    document.documentElement.style.setProperty('--cs-preview-max', `${this.previewMaxPx}px`);
    this.chatSettingsValEl.textContent = `${this.previewMaxPx} px`;
    this.chatSettingsRange.value = String(this.previewMaxPx);
    for (const [px, btn] of this.previewPresetBtns) {
      btn.classList.toggle('is-active', px === this.previewMaxPx);
    }
  }

  private setChatSettingsOpen(open: boolean): void {
    this.chatSettingsOpen = open && this.chatOpen;
    this.chatSettingsBtn.classList.toggle('is-active', this.chatSettingsOpen);
    this.chatSettingsBtn.setAttribute('aria-expanded', String(this.chatSettingsOpen));
    this.chatSettingsEl.style.display = this.chatSettingsOpen ? 'flex' : 'none';
    if (this.chatSettingsOpen) {
      this.closeAutocomplete();
      this.setEmotePickerOpen(false);
    }
  }

  private applySavedChatSize(): void {
    const portrait = isPortraitChatLayout();
    this.chatSplitter.setAttribute('aria-orientation', portrait ? 'horizontal' : 'vertical');

    const savedW = readStoredNumber(CHAT_WIDTH_STORAGE_KEY);
    if (savedW !== null) {
      document.documentElement.style.setProperty('--cs-chat-w', `${clampChatWidth(savedW)}px`);
    } else {
      document.documentElement.style.removeProperty('--cs-chat-w');
    }

    const savedH = readStoredNumber(CHAT_HEIGHT_STORAGE_KEY);
    if (savedH !== null) {
      document.documentElement.style.setProperty('--cs-chat-h', `${clampChatHeight(savedH)}px`);
    } else {
      document.documentElement.style.removeProperty('--cs-chat-h');
    }
  }

  private setupChatSplitter(): void {
    let dragging = false;
    let portrait = false;
    let latestValue = 0;

    const finishDrag = (): void => {
      if (!dragging) return;
      dragging = false;
      this.chatSplitter.classList.remove('is-dragging');
      document.body.classList.remove('cs-chat-resizing');
      document.body.style.cursor = '';
      if (latestValue > 0) {
        writeStoredNumber(portrait ? CHAT_HEIGHT_STORAGE_KEY : CHAT_WIDTH_STORAGE_KEY, latestValue);
      }
      if (this.stickToBottom) this.scrollChatToBottom();
    };

    this.chatSplitter.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      portrait = isPortraitChatLayout();
      latestValue = 0;
      this.chatSplitter.classList.add('is-dragging');
      document.body.classList.add('cs-chat-resizing');
      document.body.style.cursor = portrait ? 'row-resize' : 'col-resize';
      try {
        this.chatSplitter.setPointerCapture(e.pointerId);
      } catch {
        /* ignore pointer capture errors */
      }
    });

    this.chatSplitter.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      e.preventDefault();
      if (portrait) {
        latestValue = clampChatHeight(window.innerHeight - e.clientY);
        document.documentElement.style.setProperty('--cs-chat-h', `${latestValue}px`);
      } else {
        latestValue = clampChatWidth(e.clientX);
        document.documentElement.style.setProperty('--cs-chat-w', `${latestValue}px`);
      }
      if (this.stickToBottom) this.scrollChatToBottom();
    });

    this.chatSplitter.addEventListener('pointerup', finishDrag);
    this.chatSplitter.addEventListener('pointercancel', finishDrag);

    this.chatSplitter.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const isPort = isPortraitChatLayout();
      writeStoredNumber(isPort ? CHAT_HEIGHT_STORAGE_KEY : CHAT_WIDTH_STORAGE_KEY, null);
      document.documentElement.style.removeProperty(isPort ? '--cs-chat-h' : '--cs-chat-w');
      if (this.stickToBottom) this.scrollChatToBottom();
    });
  }

  private stopSceneEvents(el: HTMLElement): void {
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    el.addEventListener('pointerup', (e) => e.stopPropagation());
    el.addEventListener('click', (e) => e.stopPropagation());
    el.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    el.addEventListener('touchstart', (e) => e.stopPropagation(), { passive: true });
    el.addEventListener('touchmove', (e) => e.stopPropagation(), { passive: true });
  }

  setLocation(locId: string): void {
    this.locationId = locId;
    if (locId !== 'winter' && this.snowballMode) {
      this.snowballMode = false;
      this.h.onToggleSnowballMode(false);
    }
    this.renderSnowToggle();
  }

  setMe(me: MeMessage | null): void {
    const prevKey = this.me ? `${this.me.userId}:${this.me.login}:${this.me.name}:${this.me.canChat}` : '';
    const nextKey = me ? `${me.userId}:${me.login}:${me.name}:${me.canChat}` : '';
    this.me = me;
    if (!me?.canChat) {
      this.clearReply();
    }
    if (!me) {
      this.chatInput.value = '';
      this.unreadMention = false;
      this.syncUnreadBadge();
      this.actionsMenuOpen = false;
      this.selfAnim = null;
      if (this.snowballMode) {
        this.snowballMode = false;
        this.h.onToggleSnowballMode(false);
      }
      if (this.activeModal === 'skins' || this.activeModal === 'admin') {
        this.activeModal = null;
      }
    } else if (this.activeModal === 'login') {
      this.activeModal = null;
    }
    if (prevKey !== nextKey) {
      this.renderChatMessages();
    }
    this.render();
  }

  setAdminState(st: AdminStateMessage | null): void {
    this.adminState = st;
    if (!st && this.activeModal === 'admin') this.activeModal = null;
    this.render();
  }

  setBlacklist(entries: readonly BlacklistEntry[]): void {
    this.blacklist = entries;
    this.renderChatMessages();
    this.render();
  }

  setEmoteCatalog(items: readonly EmoteCatalogItem[]): void {
    this.serverEmotes = [...items];
    if (this.emotePickerOpen) this.renderEmotePickerBody();
    if (this.activeSuggest?.mode === 'emote') this.syncAutocomplete();
  }

  setBadgeCatalog(items: readonly BadgeCatalogEntry[]): void {
    this.badgeCatalog.clear();
    for (const item of items) {
      this.badgeCatalog.set(badgeKey(item.id, item.version), item);
    }
    this.renderChatMessages();
    if (this.activeModal === 'character') this.renderModal();
    if (this.activeSuggest?.mode === 'mention') this.renderAutocomplete();
  }

  private buildChatBadgesEl(badges?: readonly ChatBadge[], role?: ChatRole, className = 'cs-chat-badges'): HTMLElement | null {
    const list = resolveDisplayBadges(badges, role);
    if (list.length === 0) return null;
    const wrap = document.createElement('span');
    wrap.className = className;
    for (const b of list) {
      wrap.appendChild(createBadgeElement(b, this.badgeCatalog));
    }
    return wrap;
  }

  private learnEmotesFromMessage(item: ChatHistoryItem): void {
    if (!item.emotes || item.emotes.length === 0) return;
    const cps = Array.from(item.text);
    for (const e of item.emotes) {
      if (e.s < 0 || e.l <= 0 || e.s + e.l > cps.length || !isAllowedEmoteUrl(e.u)) continue;
      const code = cps.slice(e.s, e.s + e.l).join('');
      if (!code || /\s/.test(code)) continue;
      if (!this.seenEmotes.has(code)) {
        this.seenEmotes.set(code, { name: code, url: e.u });
      }
    }
  }

  private allAvailableEmotes(): EmoteCatalogItem[] {
    const map = new Map<string, EmoteCatalogItem>();
    for (const e of this.serverEmotes) map.set(e.name, e);
    for (const [name, e] of this.seenEmotes) {
      if (!map.has(name)) map.set(name, e);
    }
    return [...map.values()];
  }

  setChatHistory(items: readonly ChatHistoryItem[]): void {
    this.chatMessages = items.slice(-MAX_CLIENT_CHAT);
    for (const item of this.chatMessages) this.learnEmotesFromMessage(item);
    this.unreadCount = 0;
    this.unreadMention = false;
    this.stickToBottom = true;
    this.chatJumpBtn.style.display = 'none';
    this.syncUnreadBadge();
    this.renderChatMessages();
    if (this.emotePickerOpen) this.renderEmotePickerBody();
  }

  addChatMessage(item: ChatHistoryItem): void {
    if (this.chatMessages.some((m) => m.id === item.id || (item.twitchId && m.twitchId === item.twitchId))) return;
    this.learnEmotesFromMessage(item);
    this.chatMessages.push(item);
    while (this.chatMessages.length > MAX_CLIENT_CHAT) this.chatMessages.shift();
    if (!this.isChatItemVisible(item)) return;

    if (!this.chatOpen) {
      this.unreadCount = Math.min(99, this.unreadCount + 1);
      if (isUserMentionedInMessage(item, this.me)) this.unreadMention = true;
      this.syncUnreadBadge();
    }

    const empty = this.chatMessagesEl.querySelector('.cs-chat-empty');
    if (empty) empty.remove();
    this.chatMessagesEl.classList.remove('is-empty');

    this.chatMessagesEl.appendChild(this.buildChatRow(item));
    while (this.chatMessagesEl.childElementCount > MAX_CLIENT_CHAT) {
      this.chatMessagesEl.firstElementChild?.remove();
    }
    this.syncChatCount();

    if (this.stickToBottom) {
      this.scrollChatToBottom();
    } else if (this.chatOpen) {
      this.chatJumpBtn.style.display = 'block';
    }
    if (this.emotePickerOpen) this.renderEmotePickerBody();
  }

  setSceneUsers(users: readonly SceneUserInfo[]): void {
    this.sceneUsers = users;
    if (this.pickedChar) {
      const fresh = users.find((u) => u.id === this.pickedChar!.id);
      if (fresh) {
        this.pickedChar = {
          ...fresh,
          role: fresh.role ?? this.pickedChar.role,
          badges: fresh.badges && fresh.badges.length > 0 ? fresh.badges : this.pickedChar.badges,
        };
      }
    }
    if (this.activeSuggest?.mode === 'mention') this.syncAutocomplete();
    // Перерисовываем только список подсказок ЧС, чтобы не сбивать фокус ввода.
    if (this.activeModal === 'blacklist') {
      this.syncSceneUsersDatalist();
    }
  }

  /** Открывает окно действий и превью при клике по персонажу на сцене. */
  pickCharacter(char: SceneUserInfo): void {
    this.pickedChar = char;
    this.drawerOpen = false;
    this.activeModal = 'character';
    this.render();
  }

  /** Открывает админ-окно с заранее выбранной целью. */
  pickTarget(id: string, name: string): void {
    this.targetId = id;
    this.targetText = name;
    this.drawerOpen = false;
    this.activeModal = 'admin';
    this.render();
  }

  private noteTimer: number | null = null;

  setNote(text: string): void {
    if (this.noteTimer !== null) {
      window.clearTimeout(this.noteTimer);
      this.noteTimer = null;
    }
    this.note = text;
    if (text) {
      this.toast.textContent = text;
      this.toast.style.display = 'block';
      this.noteTimer = window.setTimeout(() => {
        this.toast.style.display = 'none';
        this.note = '';
        this.noteTimer = null;
      }, 4500);
    } else {
      this.toast.style.display = 'none';
    }
  }

  private closeDrawer(): void {
    this.drawerOpen = false;
    this.renderDrawer();
  }

  private toggleDrawer(): void {
    this.drawerOpen = !this.drawerOpen;
    if (this.drawerOpen) this.activeModal = null;
    this.renderDrawer();
    this.renderModal();
  }

  private closeModal(): void {
    this.activeModal = null;
    this.lightboxUrl = null;
    this.renderModal();
  }

  private openImageModal(url: string): void {
    this.drawerOpen = false;
    this.lightboxUrl = url;
    this.activeModal = 'image';
    this.renderDrawer();
    this.renderModal();
  }

  private openModal(kind: Exclude<ModalKind, null | 'image'>): void {
    this.drawerOpen = false;
    this.lightboxUrl = null;
    this.activeModal = this.activeModal === kind ? null : kind;
    this.renderDrawer();
    this.renderModal();
  }

  private button(
    label: string,
    onClick: () => void,
    variant: 'default' | 'primary' | 'danger' | 'success' | 'ghost' = 'default',
    small = false,
  ): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    const classes = ['cs-btn'];
    if (variant !== 'default') classes.push(`cs-btn-${variant}`);
    if (small) classes.push('cs-btn-sm');
    b.className = classes.join(' ');
    b.onclick = onClick;
    return b;
  }

  private menuIcon(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '15');
    svg.setAttribute('height', '15');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    for (const y of [3.5, 8, 12.5]) {
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', '2');
      line.setAttribute('y1', String(y));
      line.setAttribute('x2', '14');
      line.setAttribute('y2', String(y));
      line.setAttribute('stroke', 'currentColor');
      line.setAttribute('stroke-width', '1.7');
      line.setAttribute('stroke-linecap', 'round');
      svg.appendChild(line);
    }
    return svg;
  }

  private chatIcon(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '15');
    svg.setAttribute('height', '15');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M2.5 3.5h11a1 1 0 0 1 1 1v6.2a1 1 0 0 1-1 1H6.3l-2.9 2.2v-2.2H2.5a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.45');
    path.setAttribute('stroke-linejoin', 'round');
    svg.appendChild(path);
    return svg;
  }

  private smileyIcon(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('cx', '8');
    circle.setAttribute('cy', '8');
    circle.setAttribute('r', '6.2');
    circle.setAttribute('stroke', 'currentColor');
    circle.setAttribute('stroke-width', '1.4');
    const eye1 = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    eye1.setAttribute('cx', '5.8');
    eye1.setAttribute('cy', '6.6');
    eye1.setAttribute('r', '0.9');
    eye1.setAttribute('fill', 'currentColor');
    const eye2 = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    eye2.setAttribute('cx', '10.2');
    eye2.setAttribute('cy', '6.6');
    eye2.setAttribute('r', '0.9');
    eye2.setAttribute('fill', 'currentColor');
    const smile = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    smile.setAttribute('d', 'M5.4 9.7c.6 1.1 1.6 1.6 2.6 1.6s2-.5 2.6-1.6');
    smile.setAttribute('stroke', 'currentColor');
    smile.setAttribute('stroke-width', '1.4');
    smile.setAttribute('stroke-linecap', 'round');
    svg.append(circle, eye1, eye2, smile);
    return svg;
  }

  private slidersIcon(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '15');
    svg.setAttribute('height', '15');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    for (const [y, cx] of [
      [4.2, 5.2],
      [8, 10.8],
      [11.8, 6.4],
    ] as const) {
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', '2');
      line.setAttribute('y1', String(y));
      line.setAttribute('x2', '14');
      line.setAttribute('y2', String(y));
      line.setAttribute('stroke', 'currentColor');
      line.setAttribute('stroke-width', '1.4');
      line.setAttribute('stroke-linecap', 'round');
      const knob = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      knob.setAttribute('cx', String(cx));
      knob.setAttribute('cy', String(y));
      knob.setAttribute('r', '1.7');
      knob.setAttribute('fill', 'var(--cs-surface)');
      knob.setAttribute('stroke', 'currentColor');
      knob.setAttribute('stroke-width', '1.35');
      svg.append(line, knob);
    }
    return svg;
  }

  private setChatOpen(open: boolean): void {
    this.chatOpen = open;
    saveChatOpen(open);
    if (open) {
      this.unreadCount = 0;
      this.unreadMention = false;
      this.stickToBottom = true;
      this.chatJumpBtn.style.display = 'none';
      this.syncUnreadBadge();
    } else {
      this.closeAutocomplete();
      this.setEmotePickerOpen(false);
      this.setChatSettingsOpen(false);
      this.chatPanel.style.bottom = '';
      this.chatPanel.style.maxHeight = '';
    }
    this.syncChatVisibility();
    if (open) this.scrollChatToBottom();
  }

  private syncChatVisibility(): void {
    document.body.classList.toggle('cs-chat-open', this.chatOpen);
    this.chatPanel.classList.toggle('is-collapsed', !this.chatOpen);
    this.chatPanel.setAttribute('aria-hidden', String(!this.chatOpen));
    this.chatToggleBtn.classList.toggle('is-hidden', this.chatOpen);
    this.chatToggleBtn.setAttribute('aria-expanded', String(this.chatOpen));
  }

  private syncUnreadBadge(): void {
    if (this.unreadCount > 0 && !this.chatOpen) {
      this.chatUnreadEl.textContent = this.unreadCount >= 99 ? '99+' : String(this.unreadCount);
      this.chatUnreadEl.classList.toggle('is-mentioned', this.unreadMention);
      this.chatUnreadEl.style.display = 'inline-block';
    } else {
      this.chatUnreadEl.classList.remove('is-mentioned');
      this.chatUnreadEl.style.display = 'none';
    }
  }

  private isChatItemVisible(item: ChatHistoryItem): boolean {
    const norm = item.name.trim().toLowerCase();
    return !this.blacklist.some((b) => (b.id && b.id === item.userId) || b.name.trim().toLowerCase() === norm);
  }

  private syncChatCount(): void {
    const visible = this.chatMessages.reduce((acc, m) => (this.isChatItemVisible(m) ? acc + 1 : acc), 0);
    this.chatCountEl.textContent = visible > 0 ? String(visible) : '';
  }

  private scrollChatToBottom(): void {
    window.requestAnimationFrame(() => {
      this.chatMessagesEl.scrollTop = this.chatMessagesEl.scrollHeight;
    });
  }

  private appendTextWithLinks(target: HTMLElement, text: string): void {
    for (const seg of extractLinksFromText(text)) {
      if (seg.kind === 'text') {
        for (const m of splitMentionsInText(seg.text, this.me)) {
          if (m.kind === 'mention' && m.isSelf) {
            const span = document.createElement('span');
            span.className = 'cs-chat-mention-self';
            span.textContent = m.text;
            target.appendChild(span);
          } else {
            target.appendChild(document.createTextNode(m.text));
          }
        }
      } else {
        const a = document.createElement('a');
        a.className = 'cs-chat-link';
        a.href = seg.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = seg.display;
        target.appendChild(a);
      }
    }
  }

  private fetchYouTubeMeta(id: string): Promise<{ title: string; author: string } | null> {
    let p = this.ytMetaCache.get(id);
    if (!p) {
      p = (async () => {
        try {
          const res = await fetch(`${this.httpBase}/yt-meta?v=${encodeURIComponent(id)}`);
          if (!res.ok) return null;
          const data = (await res.json()) as { title?: unknown; author?: unknown };
          const title = typeof data.title === 'string' ? data.title.trim() : '';
          const author = typeof data.author === 'string' ? data.author.trim() : '';
          return title ? { title, author } : null;
        } catch {
          return null;
        }
      })();
      this.ytMetaCache.set(id, p);
    }
    return p;
  }

  private probeImageUrl(url: string): Promise<{ isImage: boolean; url?: string }> {
    let p = this.imgProbeCache.get(url);
    if (!p) {
      p = (async () => {
        try {
          const res = await fetch(`${this.httpBase}/img-check?u=${encodeURIComponent(url)}`);
          if (!res.ok) return { isImage: false };
          const data = (await res.json()) as { isImage?: unknown; url?: unknown };
          if (data.isImage !== true) return { isImage: false };
          const finalUrl = typeof data.url === 'string' && /^https?:\/\//i.test(data.url) ? data.url : url;
          return { isImage: true, url: finalUrl };
        } catch {
          return { isImage: false };
        }
      })();
      this.imgProbeCache.set(url, p);
    }
    return p;
  }

  private fetchTweetMeta(tweet: TweetLinkInfo): Promise<TweetPreviewMeta | null> {
    let p = this.tweetMetaCache.get(tweet.id);
    if (!p) {
      p = (async () => {
        try {
          const res = await fetch(
            `${this.httpBase}/tweet-meta?u=${encodeURIComponent(tweet.user)}&id=${encodeURIComponent(tweet.id)}`,
          );
          if (!res.ok) return null;
          const data = (await res.json()) as Partial<TweetPreviewMeta>;
          const text = typeof data.text === 'string' ? data.text.trim() : '';
          const images = Array.isArray(data.images)
            ? data.images.filter((u): u is string => typeof u === 'string' && /^https:\/\//i.test(u)).slice(0, 4)
            : [];
          if (!text && images.length === 0) return null;
          return {
            id: tweet.id,
            authorName: typeof data.authorName === 'string' && data.authorName.trim() ? data.authorName.trim() : `@${tweet.user}`,
            authorHandle: typeof data.authorHandle === 'string' ? data.authorHandle.trim() : tweet.user !== 'i' ? tweet.user : '',
            ...(typeof data.authorAvatar === 'string' && /^https:\/\//i.test(data.authorAvatar)
              ? { authorAvatar: data.authorAvatar }
              : {}),
            text,
            ...(typeof data.createdAt === 'string' ? { createdAt: data.createdAt } : {}),
            images,
            ...(data.hasVideo ? { hasVideo: true } : {}),
            ...(typeof data.replies === 'number' ? { replies: data.replies } : {}),
            ...(typeof data.retweets === 'number' ? { retweets: data.retweets } : {}),
            ...(typeof data.likes === 'number' ? { likes: data.likes } : {}),
            ...(data.quote && typeof data.quote.text === 'string' && data.quote.text.trim()
              ? {
                  quote: {
                    authorName: typeof data.quote.authorName === 'string' ? data.quote.authorName : '',
                    authorHandle: typeof data.quote.authorHandle === 'string' ? data.quote.authorHandle : '',
                    text: data.quote.text.trim(),
                  },
                }
              : {}),
          };
        } catch {
          return null;
        }
      })();
      this.tweetMetaCache.set(tweet.id, p);
    }
    return p;
  }

  private fetchTelegramMeta(post: TelegramPostInfo): Promise<TelegramPreviewMeta | null> {
    const key = `${post.channel.toLowerCase()}/${post.postId}`;
    let p = this.tgMetaCache.get(key);
    if (!p) {
      p = (async () => {
        try {
          const res = await fetch(
            `${this.httpBase}/tg-meta?c=${encodeURIComponent(post.channel)}&p=${encodeURIComponent(post.postId)}`,
          );
          if (!res.ok) return null;
          const data = (await res.json()) as Partial<TelegramPreviewMeta>;
          const text = typeof data.text === 'string' ? data.text.trim() : '';
          const images = Array.isArray(data.images)
            ? data.images.filter((u): u is string => typeof u === 'string' && /^https:\/\//i.test(u)).slice(0, 4)
            : [];
          if (!text && images.length === 0 && !data.hasVideo) return null;
          return {
            channel: post.channel,
            postId: post.postId,
            authorName: typeof data.authorName === 'string' && data.authorName.trim() ? data.authorName.trim() : post.channel,
            ...(typeof data.authorAvatar === 'string' && /^https:\/\//i.test(data.authorAvatar)
              ? { authorAvatar: data.authorAvatar }
              : {}),
            text,
            ...(typeof data.createdAt === 'string' ? { createdAt: data.createdAt } : {}),
            ...(typeof data.views === 'string' && data.views.trim() ? { views: data.views.trim() } : {}),
            images,
            ...(data.hasVideo ? { hasVideo: true } : {}),
          };
        } catch {
          return null;
        }
      })();
      this.tgMetaCache.set(key, p);
    }
    return p;
  }

  private startReply(item: ChatHistoryItem): void {
    if (!this.me?.canChat) return;
    this.replyingTo = {
      id: item.id,
      ...(item.twitchId ? { twitchId: item.twitchId } : {}),
      name: item.name,
      text: item.text.slice(0, 180),
    };
    this.syncReplyBanner();
    this.setChatOpen(true);
    this.chatInput.focus();
  }

  private clearReply(): void {
    if (!this.replyingTo) return;
    this.replyingTo = null;
    this.syncReplyBanner();
  }

  private syncReplyBanner(): void {
    if (!this.replyingTo || !this.me?.canChat) {
      this.chatReplyBanner.style.display = 'none';
      return;
    }
    this.chatReplyLabel.textContent = `Ответ @${this.replyingTo.name}`;
    this.chatReplyPreview.textContent = this.replyingTo.text ?? '';
    this.chatReplyPreview.style.display = this.replyingTo.text ? 'block' : 'none';
    this.chatReplyBanner.style.display = 'flex';
  }

  private jumpToMessage(replyId?: string): void {
    if (!replyId) return;
    let target: HTMLElement | null = null;
    for (const child of Array.from(this.chatMessagesEl.children)) {
      if (!(child instanceof HTMLElement)) continue;
      if (child.dataset.twitchId === replyId || child.dataset.msgId === replyId) {
        target = child;
        break;
      }
    }
    if (!target) return;
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    target.classList.remove('is-reply-target');
    void target.offsetWidth;
    target.classList.add('is-reply-target');
    window.setTimeout(() => target?.classList.remove('is-reply-target'), 1500);
  }

  private playSvgIcon(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('viewBox', '0 0 18 18');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const tri = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    tri.setAttribute('d', 'M5 3.6l9.5 5.4L5 14.4V3.6z');
    tri.setAttribute('fill', 'currentColor');
    svg.appendChild(tri);
    return svg;
  }

  private buildImagePreview(url: string, container: HTMLElement): HTMLElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cs-img-preview';
    btn.title = 'Увеличить изображение';
    btn.setAttribute('aria-label', 'Открыть изображение');

    const img = document.createElement('img');
    img.src = url;
    img.alt = 'Изображение из чата';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      if (this.stickToBottom) this.scrollChatToBottom();
    };
    img.onerror = () => {
      btn.remove();
      if (container.childElementCount === 0) container.remove();
    };

    btn.appendChild(img);
    btn.onclick = () => this.openImageModal(url);
    return btn;
  }

  private buildYouTubePreview(video: YouTubeLinkInfo): HTMLElement {
    const card = document.createElement('div');
    card.className = 'cs-yt-card';

    const mediaSlot = document.createElement('div');

    const meta = document.createElement('div');
    meta.className = 'cs-yt-meta';

    const titleEl = document.createElement('div');
    titleEl.className = 'cs-yt-title';
    titleEl.textContent = 'YouTube видео';

    const authorEl = document.createElement('div');
    authorEl.className = 'cs-yt-author';
    authorEl.style.display = 'none';

    const actions = document.createElement('div');
    actions.className = 'cs-yt-actions';

    const extLink = document.createElement('a');
    extLink.className = 'cs-yt-ext';
    extLink.href = video.watchUrl;
    extLink.target = '_blank';
    extLink.rel = 'noopener noreferrer';
    extLink.textContent = 'Открыть на YouTube';

    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'cs-yt-collapse';
    collapseBtn.textContent = 'Свернуть';
    collapseBtn.style.display = 'none';

    actions.append(extLink, collapseBtn);
    meta.append(titleEl, authorEl, actions);

    const showThumbnail = (): void => {
      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'cs-yt-thumb-wrap';
      thumbWrap.onclick = () => showPlayer();

      const thumb = document.createElement('img');
      thumb.className = 'cs-yt-thumb';
      thumb.src = `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`;
      thumb.alt = titleEl.textContent || 'YouTube превью';
      thumb.loading = 'lazy';
      thumb.decoding = 'async';
      thumb.referrerPolicy = 'no-referrer';
      thumb.onload = () => {
        if (this.stickToBottom) this.scrollChatToBottom();
      };

      const badge = document.createElement('span');
      badge.className = 'cs-yt-badge';
      badge.textContent = 'YouTube';

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'cs-yt-play';
      playBtn.setAttribute('aria-label', 'Воспроизвести видео');
      playBtn.appendChild(this.playSvgIcon());

      thumbWrap.append(thumb, badge, playBtn);
      collapseBtn.style.display = 'none';
      mediaSlot.replaceChildren(thumbWrap);
    };

    const showPlayer = (): void => {
      const wrap = document.createElement('div');
      wrap.className = 'cs-yt-player';
      const frame = document.createElement('iframe');
      frame.className = 'cs-yt-frame';
      const startParam = video.startSec ? `&start=${video.startSec}` : '';
      frame.src = `https://www.youtube-nocookie.com/embed/${video.id}?autoplay=1&rel=0${startParam}`;
      frame.allow = 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture';
      frame.allowFullscreen = true;
      frame.referrerPolicy = 'strict-origin-when-cross-origin';
      frame.title = titleEl.textContent || 'YouTube видео';
      wrap.appendChild(frame);
      collapseBtn.style.display = 'inline-block';
      mediaSlot.replaceChildren(wrap);
      if (this.stickToBottom) this.scrollChatToBottom();
    };

    collapseBtn.onclick = () => showThumbnail();
    showThumbnail();

    void this.fetchYouTubeMeta(video.id).then((info) => {
      if (!info || !card.isConnected) return;
      titleEl.textContent = info.title;
      const thumbImg = card.querySelector('.cs-yt-thumb') as HTMLImageElement | null;
      if (thumbImg) thumbImg.alt = info.title;
      if (info.author) {
        authorEl.textContent = info.author;
        authorEl.style.display = 'block';
      }
    });

    card.append(mediaSlot, meta);
    return card;
  }

  private xSvgIcon(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute(
      'd',
      'M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z',
    );
    svg.appendChild(path);
    return svg;
  }

  private telegramSvgIcon(): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '15');
    svg.setAttribute('height', '15');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute(
      'd',
      'M21.9 4.6c.3-1.2-.8-2.2-2-1.7L2.8 9.6c-1.2.5-1.1 2.2.1 2.6l4.4 1.4 1.7 5.4c.3 1 1.6 1.2 2.3.4l2.5-2.6 4.7 3.5c.9.7 2.2.2 2.4-.9L21.9 4.6zm-5.2 3.1-7.4 6.6-.3 3.2-1.1-3.6 8.8-6.2z',
    );
    svg.appendChild(path);
    return svg;
  }

  private buildSocialCard(opts: {
    platform: 'x' | 'tg';
    url: string;
    initialTitle: string;
    initialSub: string;
    linkLabel: string;
  }): {
    card: HTMLElement;
    apply: (data: {
      authorName: string;
      authorSub: string;
      authorAvatar?: string;
      text: string;
      images: string[];
      hasVideo?: boolean;
      dateText?: string;
      statsText?: string;
      quote?: { authorName: string; authorHandle: string; text: string };
    }) => void;
    markUnavailable: () => void;
  } {
    const card = document.createElement('div');
    card.className = `cs-social-card ${opts.platform === 'x' ? 'is-x' : 'is-tg'}`;

    const head = document.createElement('div');
    head.className = 'cs-social-head';

    const avatarSlot = document.createElement('div');
    avatarSlot.className = 'cs-social-avatar-fallback';
    avatarSlot.appendChild(opts.platform === 'x' ? this.xSvgIcon() : this.telegramSvgIcon());

    const authorCol = document.createElement('div');
    authorCol.className = 'cs-social-author-col';

    const authorNameEl = document.createElement('div');
    authorNameEl.className = 'cs-social-author-name';
    authorNameEl.textContent = opts.initialTitle;

    const authorSubEl = document.createElement('div');
    authorSubEl.className = 'cs-social-author-sub';
    authorSubEl.textContent = opts.initialSub;
    authorSubEl.style.display = opts.initialSub ? 'block' : 'none';

    authorCol.append(authorNameEl, authorSubEl);

    const badgeEl = document.createElement('span');
    badgeEl.className = 'cs-social-platform';
    badgeEl.appendChild(opts.platform === 'x' ? this.xSvgIcon() : this.telegramSvgIcon());

    head.append(avatarSlot, authorCol, badgeEl);

    const textEl = document.createElement('div');
    textEl.className = 'cs-social-text is-loading';
    textEl.textContent = 'Загрузка предпросмотра...';

    const extraSlot = document.createElement('div');
    extraSlot.className = 'cs-social-extra';
    extraSlot.style.display = 'none';

    const foot = document.createElement('div');
    foot.className = 'cs-social-foot';

    const metaEl = document.createElement('span');
    metaEl.className = 'cs-social-meta';
    metaEl.style.display = 'none';

    const extLink = document.createElement('a');
    extLink.className = 'cs-social-ext';
    extLink.href = opts.url;
    extLink.target = '_blank';
    extLink.rel = 'noopener noreferrer';
    extLink.textContent = opts.linkLabel;

    foot.append(metaEl, extLink);
    card.append(head, textEl, extraSlot, foot);

    const apply: ReturnType<Panel['buildSocialCard']>['apply'] = (data) => {
      if (!card.isConnected) return;

      authorNameEl.textContent = data.authorName || opts.initialTitle;
      if (data.authorSub) {
        authorSubEl.textContent = data.authorSub;
        authorSubEl.style.display = 'block';
      } else {
        authorSubEl.style.display = 'none';
      }

      if (data.authorAvatar) {
        const av = document.createElement('img');
        av.className = 'cs-social-avatar';
        av.src = data.authorAvatar;
        av.alt = data.authorName || opts.initialTitle;
        av.loading = 'lazy';
        av.decoding = 'async';
        av.referrerPolicy = 'no-referrer';
        av.onerror = () => {
          const fallback = document.createElement('div');
          fallback.className = 'cs-social-avatar-fallback';
          fallback.appendChild(opts.platform === 'x' ? this.xSvgIcon() : this.telegramSvgIcon());
          av.replaceWith(fallback);
        };
        avatarSlot.replaceWith(av);
      }

      textEl.classList.remove('is-loading', 'is-muted');
      const extraNodes: HTMLElement[] = [];

      if (data.text) {
        textEl.textContent = data.text;
        textEl.style.display = 'block';
        if (data.text.length > 260 || data.text.split('\n').length > 6) {
          textEl.classList.add('is-clamped');
          const expandBtn = document.createElement('button');
          expandBtn.type = 'button';
          expandBtn.className = 'cs-social-more';
          expandBtn.textContent = 'Показать полностью';
          expandBtn.onclick = () => {
            const clamped = textEl.classList.toggle('is-clamped');
            expandBtn.textContent = clamped ? 'Показать полностью' : 'Свернуть';
            if (this.stickToBottom) this.scrollChatToBottom();
          };
          extraNodes.push(expandBtn);
        }
      } else {
        textEl.style.display = 'none';
      }

      if (data.quote) {
        const qBox = document.createElement('div');
        qBox.className = 'cs-social-quote';
        const qHead = document.createElement('div');
        qHead.className = 'cs-social-quote-author';
        const qAuthor = data.quote.authorHandle
          ? `${data.quote.authorName || ''} @${data.quote.authorHandle}`.trim()
          : data.quote.authorName;
        qHead.textContent = qAuthor || 'Цитата';
        const qText = document.createElement('div');
        qText.className = 'cs-social-quote-text';
        qText.textContent = data.quote.text;
        qBox.append(qHead, qText);
        extraNodes.push(qBox);
      }

      if (data.images.length > 0) {
        const grid = document.createElement('div');
        grid.className = 'cs-social-media';
        grid.dataset.count = String(Math.min(data.images.length, 4));
        for (let i = 0; i < data.images.length; i++) {
          const imgUrl = data.images[i]!;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'cs-social-media-btn';
          btn.title = 'Увеличить изображение';
          btn.setAttribute('aria-label', 'Открыть изображение');
          btn.onclick = () => this.openImageModal(imgUrl);

          const img = document.createElement('img');
          img.src = imgUrl;
          img.alt = 'Медиа из поста';
          img.loading = 'lazy';
          img.decoding = 'async';
          img.referrerPolicy = 'no-referrer';
          img.onload = () => {
            if (this.stickToBottom) this.scrollChatToBottom();
          };
          img.onerror = () => {
            btn.remove();
            if (grid.childElementCount === 0) grid.remove();
            else grid.dataset.count = String(grid.childElementCount);
          };

          btn.appendChild(img);
          if (data.hasVideo && i === 0) {
            const vBadge = document.createElement('span');
            vBadge.className = 'cs-social-video-pill';
            vBadge.textContent = '▶ Видео';
            btn.appendChild(vBadge);
          }
          grid.appendChild(btn);
        }
        extraNodes.push(grid);
      } else if (data.hasVideo) {
        const vNote = document.createElement('div');
        vNote.className = 'cs-social-video-note';
        vNote.textContent = '▶ Видео в посте';
        extraNodes.push(vNote);
      }

      if (extraNodes.length > 0) {
        extraSlot.replaceChildren(...extraNodes);
        extraSlot.style.display = 'flex';
      } else {
        extraSlot.style.display = 'none';
      }

      const metaParts = [data.dateText, data.statsText].filter((s): s is string => Boolean(s));
      if (metaParts.length > 0) {
        metaEl.textContent = metaParts.join(' · ');
        metaEl.style.display = 'inline';
      } else {
        metaEl.style.display = 'none';
      }

      if (this.stickToBottom) this.scrollChatToBottom();
    };

    const markUnavailable = (): void => {
      if (!card.isConnected) return;
      textEl.classList.remove('is-loading');
      textEl.classList.add('is-muted');
      textEl.textContent = 'Не удалось загрузить содержимое поста';
      extraSlot.style.display = 'none';
    };

    return { card, apply, markUnavailable };
  }

  private buildTweetPreview(tweet: TweetLinkInfo): HTMLElement {
    const handle = tweet.user !== 'i' ? `@${tweet.user}` : '';
    const view = this.buildSocialCard({
      platform: 'x',
      url: tweet.url,
      initialTitle: handle || 'Пост на X',
      initialSub: handle ? 'X / Twitter' : '',
      linkLabel: 'Открыть на X',
    });

    void this.fetchTweetMeta(tweet).then((meta) => {
      if (!meta) {
        view.markUnavailable();
        return;
      }
      const statParts: string[] = [];
      if (typeof meta.likes === 'number' && meta.likes > 0) statParts.push(`♥ ${formatCompactCount(meta.likes)}`);
      if (typeof meta.retweets === 'number' && meta.retweets > 0) statParts.push(`↻ ${formatCompactCount(meta.retweets)}`);
      view.apply({
        authorName: meta.authorName,
        authorSub: meta.authorHandle ? `@${meta.authorHandle}` : '',
        authorAvatar: meta.authorAvatar,
        text: meta.text,
        images: meta.images,
        hasVideo: meta.hasVideo,
        dateText: formatPostDate(meta.createdAt),
        statsText: statParts.join('  '),
        quote: meta.quote,
      });
    });

    return view.card;
  }

  private buildTelegramPreview(post: TelegramPostInfo): HTMLElement {
    const view = this.buildSocialCard({
      platform: 'tg',
      url: post.url,
      initialTitle: post.channel,
      initialSub: `t.me/${post.channel}/${post.postId}`,
      linkLabel: 'Открыть в Telegram',
    });

    void this.fetchTelegramMeta(post).then((meta) => {
      if (!meta) {
        view.markUnavailable();
        return;
      }
      view.apply({
        authorName: meta.authorName,
        authorSub: `@${meta.channel}`,
        authorAvatar: meta.authorAvatar,
        text: meta.text,
        images: meta.images,
        hasVideo: meta.hasVideo,
        dateText: formatPostDate(meta.createdAt),
        statsText: meta.views ? `👁 ${meta.views}` : '',
      });
    });

    return view.card;
  }

  private buildChatRow(item: ChatHistoryItem): HTMLElement {
    const row = document.createElement('div');
    const mentioned = isUserMentionedInMessage(item, this.me);
    row.className = mentioned ? 'cs-chat-msg is-mentioned' : 'cs-chat-msg';
    row.dataset.msgId = item.id;
    if (item.twitchId) row.dataset.twitchId = item.twitchId;

    if (item.reply) {
      const qBtn = document.createElement('button');
      qBtn.type = 'button';
      qBtn.className = 'cs-chat-reply';
      qBtn.title = 'Перейти к исходному сообщению';
      const qArrow = document.createElement('span');
      qArrow.textContent = '↩';
      const qAuthor = document.createElement('span');
      qAuthor.className = 'cs-chat-reply-author';
      qAuthor.textContent = `@${item.reply.name}`;
      qBtn.append(qArrow, qAuthor);
      if (item.reply.text) {
        const qText = document.createElement('span');
        qText.className = 'cs-chat-reply-text';
        qText.textContent = item.reply.text;
        qBtn.appendChild(qText);
      }
      qBtn.onclick = () => this.jumpToMessage(item.reply?.id);
      row.appendChild(qBtn);
    }

    const time = formatChatTime(item.ts);
    if (time) {
      const timeEl = document.createElement('span');
      timeEl.className = 'cs-chat-time';
      timeEl.textContent = time;
      row.appendChild(timeEl);
    }

    const badgesEl = this.buildChatBadgesEl(item.badges, item.role);
    if (badgesEl) row.appendChild(badgesEl);

    const authorBtn = document.createElement('button');
    authorBtn.type = 'button';
    authorBtn.className = 'cs-chat-author';
    authorBtn.textContent = item.name;
    authorBtn.style.color = readablePreviewColor(item.color);
    authorBtn.onclick = () => {
      const live = this.sceneUsers.find((u) => u.id === item.userId);
      const info: SceneUserInfo = live
        ? {
            ...live,
            role: live.role ?? item.role,
            badges: live.badges && live.badges.length > 0 ? live.badges : item.badges,
          }
        : { id: item.userId, name: item.name, color: item.color, role: item.role, badges: item.badges };
      this.pickCharacter(info);
    };
    row.appendChild(authorBtn);

    const colon = document.createElement('span');
    colon.className = 'cs-chat-colon';
    colon.textContent = ':';
    row.appendChild(colon);

    const textWrap = document.createElement('span');
    textWrap.className = 'cs-chat-text';

    const cps = Array.from(item.text);
    const emotes = (item.emotes ?? [])
      .filter((e) => e.s >= 0 && e.l > 0 && e.s + e.l <= cps.length && isAllowedEmoteUrl(e.u))
      .sort((a, b) => a.s - b.s);

    let cursor = 0;
    for (const e of emotes) {
      if (e.s < cursor) continue;
      if (e.s > cursor) {
        this.appendTextWithLinks(textWrap, cps.slice(cursor, e.s).join(''));
      }
      const code = cps.slice(e.s, e.s + e.l).join('');
      const img = document.createElement('img');
      img.className = 'cs-chat-emote';
      img.src = e.u;
      img.alt = code;
      img.title = code;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      textWrap.appendChild(img);
      cursor = e.s + e.l;
    }
    if (cursor < cps.length) {
      this.appendTextWithLinks(textWrap, cps.slice(cursor).join(''));
    }

    row.appendChild(textWrap);

    if (this.me?.canChat) {
      const replyBtn = document.createElement('button');
      replyBtn.type = 'button';
      replyBtn.className = 'cs-chat-reply-btn';
      replyBtn.title = `Ответить ${item.name}`;
      replyBtn.setAttribute('aria-label', `Ответить на сообщение ${item.name}`);
      replyBtn.textContent = '↩';
      replyBtn.onclick = () => this.startReply(item);
      row.appendChild(replyBtn);
    }

    const previews = collectMessagePreviews(item.text, item.emotes, 2);
    if (previews.length > 0) {
      const previewsEl = document.createElement('div');
      previewsEl.className = 'cs-chat-previews';
      let pendingProbes = 0;
      const cleanupIfEmpty = (): void => {
        if (pendingProbes === 0 && previewsEl.childElementCount === 0) {
          previewsEl.remove();
        }
      };
      for (const p of previews) {
        if (p.kind === 'image') {
          previewsEl.appendChild(this.buildImagePreview(p.url, previewsEl));
        } else if (p.kind === 'youtube') {
          previewsEl.appendChild(this.buildYouTubePreview(p.video));
        } else if (p.kind === 'tweet') {
          previewsEl.appendChild(this.buildTweetPreview(p.tweet));
        } else if (p.kind === 'telegram') {
          previewsEl.appendChild(this.buildTelegramPreview(p.post));
        } else {
          pendingProbes++;
          const slot = document.createElement('span');
          slot.style.display = 'none';
          previewsEl.appendChild(slot);
          void this.probeImageUrl(p.url).then((res) => {
            pendingProbes--;
            if (!previewsEl.isConnected) return;
            if (res.isImage && res.url) {
              slot.replaceWith(this.buildImagePreview(res.url, previewsEl));
              if (this.stickToBottom) this.scrollChatToBottom();
            } else {
              slot.remove();
              cleanupIfEmpty();
            }
          });
        }
      }
      if (previewsEl.childElementCount > 0) {
        row.appendChild(previewsEl);
      }
    }

    return row;
  }

  private renderChatMessages(): void {
    const visible = this.chatMessages.filter((m) => this.isChatItemVisible(m));
    this.chatMessagesEl.replaceChildren();
    this.chatMessagesEl.classList.toggle('is-empty', visible.length === 0);
    if (visible.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cs-chat-empty';
      empty.textContent = 'Сообщений пока нет — новые сообщения чата появятся здесь.';
      this.chatMessagesEl.appendChild(empty);
    } else {
      const frag = document.createDocumentFragment();
      for (const item of visible) frag.appendChild(this.buildChatRow(item));
      this.chatMessagesEl.appendChild(frag);
    }
    this.syncChatCount();
    if (this.stickToBottom) this.scrollChatToBottom();
  }

  private setEmotePickerOpen(open: boolean): void {
    this.emotePickerOpen = open && Boolean(this.me?.canChat);
    this.emoteToggleBtn.classList.toggle('is-active', this.emotePickerOpen);
    this.emoteToggleBtn.setAttribute('aria-expanded', String(this.emotePickerOpen));
    this.emotePickerEl.style.display = this.emotePickerOpen ? 'flex' : 'none';
    if (this.emotePickerOpen) {
      this.closeAutocomplete();
      this.setChatSettingsOpen(false);
      this.renderEmotePickerBody();
    } else {
      this.emoteSearchQuery = '';
      this.emoteSearchInput.value = '';
    }
  }

  private renderEmotePickerBody(): void {
    this.emotePickerBody.replaceChildren();
    const q = this.emoteSearchQuery;
    const emotes = this.allAvailableEmotes()
      .filter((e) => !q || e.name.toLowerCase().includes(q))
      .slice(0, 120);
    const emojis = BUILTIN_EMOJIS.filter(
      (e) => !q || e.label.includes(q) || e.keywords.toLowerCase().includes(q) || e.char.includes(q),
    );

    if (emotes.length > 0) {
      const sec = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'cs-emote-sec-title';
      title.textContent = `Эмоуты (${emotes.length})`;
      const grid = document.createElement('div');
      grid.className = 'cs-emote-grid';
      for (const e of emotes) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cs-emote-tile';
        btn.title = e.name;
        btn.setAttribute('aria-label', e.name);
        const img = document.createElement('img');
        img.src = e.url;
        img.alt = e.name;
        img.loading = 'lazy';
        img.decoding = 'async';
        img.referrerPolicy = 'no-referrer';
        btn.appendChild(img);
        btn.onmousedown = (ev) => ev.preventDefault();
        btn.onclick = () => this.insertTokenAtCaret(e.name);
        grid.appendChild(btn);
      }
      sec.append(title, grid);
      this.emotePickerBody.appendChild(sec);
    }

    if (emojis.length > 0) {
      const sec = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'cs-emote-sec-title';
      title.textContent = 'Смайлы';
      const grid = document.createElement('div');
      grid.className = 'cs-emote-grid';
      for (const e of emojis) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cs-emote-tile';
        btn.textContent = e.char;
        btn.title = e.label;
        btn.setAttribute('aria-label', e.label);
        btn.onmousedown = (ev) => ev.preventDefault();
        btn.onclick = () => this.insertTokenAtCaret(e.char);
        grid.appendChild(btn);
      }
      sec.append(title, grid);
      this.emotePickerBody.appendChild(sec);
    }

    if (emotes.length === 0 && emojis.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cs-chat-empty';
      empty.textContent = 'Ничего не найдено';
      this.emotePickerBody.appendChild(empty);
    }
  }

  private insertTokenAtCaret(token: string): void {
    const val = this.chatInput.value;
    const start = this.chatInput.selectionStart ?? val.length;
    const end = this.chatInput.selectionEnd ?? start;
    const before = val.slice(0, start);
    const after = val.slice(end);
    const needLead = before.length > 0 && !/\s$/.test(before);
    const needTrail = after.length === 0 || !/^\s/.test(after);
    const insert = `${needLead ? ' ' : ''}${token}${needTrail ? ' ' : ''}`;
    const next = `${before}${insert}${after}`.slice(0, 500);
    const caret = Math.min(next.length, before.length + insert.length);
    this.chatInput.value = next;
    if (document.activeElement === this.chatInput || window.matchMedia('(pointer: fine)').matches) {
      this.chatInput.focus();
    }
    this.chatInput.setSelectionRange(caret, caret);
  }

  private detectSuggestQuery(): ActiveSuggestQuery | null {
    if (!this.me?.canChat) return null;
    const val = this.chatInput.value;
    const caret = this.chatInput.selectionStart ?? val.length;
    if ((this.chatInput.selectionEnd ?? caret) !== caret) return null;
    const before = val.slice(0, caret);

    const mention = /(?:^|\s)@([^\s@:]{0,25})$/.exec(before);
    if (mention) {
      const q = mention[1] ?? '';
      return { mode: 'mention', query: q.toLowerCase(), start: caret - q.length - 1, end: caret };
    }

    const emote = /(?:^|\s):([^\s@:]{0,30})$/.exec(before);
    if (emote) {
      const q = emote[1] ?? '';
      if (q.length > 0 && /^[-()DPO3/|\\*]+$/.test(q)) return null;
      return { mode: 'emote', query: q.toLowerCase(), start: caret - q.length - 1, end: caret };
    }
    return null;
  }

  private gatherMentionCandidates(query: string): SuggestEntry[] {
    const blockedIds = new Set(this.blacklist.map((b) => b.id).filter((id): id is string => Boolean(id)));
    const blockedNames = new Set(this.blacklist.map((b) => b.name.trim().toLowerCase()));
    const byId = new Map<string, Extract<SuggestEntry, { kind: 'mention' }>>();

    for (const u of this.sceneUsers) {
      if (this.me && u.id === this.me.userId) continue;
      if (blockedIds.has(u.id) || blockedNames.has(u.name.trim().toLowerCase())) continue;
      byId.set(u.id, { kind: 'mention', userId: u.id, name: u.name, color: u.color, role: u.role, badges: u.badges, online: true });
    }
    for (let i = this.chatMessages.length - 1; i >= 0; i--) {
      const m = this.chatMessages[i]!;
      if (this.me && m.userId === this.me.userId) continue;
      if (blockedIds.has(m.userId) || blockedNames.has(m.name.trim().toLowerCase())) continue;
      const existing = byId.get(m.userId);
      if (!existing) {
        byId.set(m.userId, { kind: 'mention', userId: m.userId, name: m.name, color: m.color, role: m.role, badges: m.badges, online: false });
      } else {
        if ((!existing.badges || existing.badges.length === 0) && m.badges && m.badges.length > 0) {
          existing.badges = m.badges;
        }
        if (!existing.role && m.role) existing.role = m.role;
      }
    }

    const list = [...byId.values()].filter((u) => !query || u.name.toLowerCase().includes(query));
    list.sort((a, b) => {
      if (query) {
        const ap = a.name.toLowerCase().startsWith(query) ? 0 : 1;
        const bp = b.name.toLowerCase().startsWith(query) ? 0 : 1;
        if (ap !== bp) return ap - bp;
      }
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.name.localeCompare(b.name, 'ru', { sensitivity: 'base' });
    });
    return list.slice(0, 20);
  }

  private gatherEmoteCandidates(query: string): SuggestEntry[] {
    const emotes = this.allAvailableEmotes()
      .filter((e) => !query || e.name.toLowerCase().includes(query))
      .sort((a, b) => {
        if (query) {
          const ap = a.name.toLowerCase().startsWith(query) ? 0 : 1;
          const bp = b.name.toLowerCase().startsWith(query) ? 0 : 1;
          if (ap !== bp) return ap - bp;
        }
        return a.name.localeCompare(b.name);
      })
      .slice(0, 18)
      .map((e): SuggestEntry => ({ kind: 'emote', name: e.name, url: e.url, source: e.source }));

    const emojis = BUILTIN_EMOJIS.filter(
      (e) => !query || e.label.includes(query) || e.keywords.toLowerCase().includes(query) || e.char.includes(query),
    )
      .slice(0, query ? 10 : 12)
      .map((e): SuggestEntry => ({ kind: 'emoji', char: e.char, label: e.label }));

    return [...emotes, ...emojis].slice(0, 24);
  }

  private syncAutocomplete(): void {
    const q = this.detectSuggestQuery();
    if (!q) {
      this.closeAutocomplete();
      return;
    }
    const items = q.mode === 'mention' ? this.gatherMentionCandidates(q.query) : this.gatherEmoteCandidates(q.query);
    if (items.length === 0) {
      this.closeAutocomplete();
      return;
    }
    if (this.emotePickerOpen) this.setEmotePickerOpen(false);
    this.activeSuggest = q;
    this.suggestItems = items;
    if (this.suggestIndex >= items.length) this.suggestIndex = 0;
    this.renderAutocomplete();
  }

  private closeAutocomplete(): void {
    this.activeSuggest = null;
    this.suggestItems = [];
    this.suggestIndex = 0;
    this.suggestEl.style.display = 'none';
    this.suggestEl.replaceChildren();
  }

  private renderAutocomplete(): void {
    if (!this.activeSuggest || this.suggestItems.length === 0) {
      this.suggestEl.style.display = 'none';
      return;
    }
    this.suggestEl.replaceChildren();
    this.suggestItems.forEach((item, idx) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = idx === this.suggestIndex ? 'cs-suggest-item is-active' : 'cs-suggest-item';
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(idx === this.suggestIndex));

      const main = document.createElement('span');
      main.className = 'cs-suggest-main';

      const meta = document.createElement('span');
      meta.className = 'cs-suggest-meta';

      if (item.kind === 'mention') {
        const badgesEl = this.buildChatBadgesEl(item.badges, item.role, 'cs-suggest-badges');
        if (badgesEl) main.appendChild(badgesEl);
        const lbl = document.createElement('span');
        lbl.className = 'cs-suggest-label';
        lbl.textContent = `@${item.name}`;
        lbl.style.color = readablePreviewColor(item.color);
        main.appendChild(lbl);
        meta.textContent = item.online ? 'на сцене' : 'в чате';
      } else if (item.kind === 'emote') {
        const img = document.createElement('img');
        img.className = 'cs-suggest-img';
        img.src = item.url;
        img.alt = item.name;
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        const lbl = document.createElement('span');
        lbl.className = 'cs-suggest-label';
        lbl.textContent = item.name;
        main.append(img, lbl);
        meta.textContent = item.source ? item.source.toUpperCase() : 'Эмоут';
      } else {
        const em = document.createElement('span');
        em.className = 'cs-suggest-emoji';
        em.textContent = item.char;
        const lbl = document.createElement('span');
        lbl.className = 'cs-suggest-label';
        lbl.textContent = `:${item.label}`;
        main.append(em, lbl);
        meta.textContent = 'Смайл';
      }

      row.append(main, meta);
      row.onmousedown = (e) => e.preventDefault();
      row.onclick = () => this.applyAutocomplete(item);
      this.suggestEl.appendChild(row);
    });
    this.suggestEl.style.display = 'flex';
    const activeEl = this.suggestEl.children[this.suggestIndex] as HTMLElement | undefined;
    activeEl?.scrollIntoView({ block: 'nearest' });
  }

  private applyAutocomplete(item: SuggestEntry): void {
    const q = this.activeSuggest;
    if (!q) return;
    const token = item.kind === 'mention' ? `@${item.name}` : item.kind === 'emote' ? item.name : item.char;
    const val = this.chatInput.value;
    const before = val.slice(0, q.start);
    const after = val.slice(q.end);
    const needTrail = after.length === 0 || !/^\s/.test(after);
    const inserted = `${token}${needTrail ? ' ' : ''}`;
    const next = `${before}${inserted}${after}`.slice(0, 500);
    const caret = Math.min(next.length, before.length + inserted.length);
    this.chatInput.value = next;
    this.closeAutocomplete();
    this.chatInput.focus();
    this.chatInput.setSelectionRange(caret, caret);
  }

  private handleChatInputKeyDown(e: KeyboardEvent): void {
    if (!this.activeSuggest || this.suggestItems.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      this.suggestIndex = (this.suggestIndex + 1) % this.suggestItems.length;
      this.renderAutocomplete();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      this.suggestIndex = (this.suggestIndex - 1 + this.suggestItems.length) % this.suggestItems.length;
      this.renderAutocomplete();
    } else if (e.key === 'Tab' || e.key === 'Enter') {
      e.preventDefault();
      const picked = this.suggestItems[this.suggestIndex];
      if (picked) this.applyAutocomplete(picked);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.closeAutocomplete();
    }
  }

  private renderChatBar(): void {
    this.chatFooter.replaceChildren();
    if (this.me?.canChat) {
      this.syncReplyBanner();
      this.chatFooter.append(this.chatReplyBanner, this.chatRoot);
      return;
    }

    this.closeAutocomplete();
    this.setEmotePickerOpen(false);
    this.clearReply();
    const prompt = document.createElement('div');
    prompt.className = 'cs-chat-auth-prompt';

    const note = document.createElement('span');
    note.className = 'cs-chat-auth-note';
    if (this.me) {
      note.textContent = 'Отправка в чат отключена';
      const enableBtn = this.button('Включить', () => this.h.onLogin(true), 'primary', true);
      prompt.append(note, enableBtn);
    } else {
      note.textContent = 'Войдите, чтобы писать в чат';
      const loginBtn = this.button('Войти', () => this.openModal('login'), 'primary', true);
      prompt.append(note, loginBtn);
    }
    this.chatFooter.appendChild(prompt);
  }

  /** Запускает отображение перезарядки / лепки снежка на панели управления. */
  triggerSnowballCooldown(durationMs: number): void {
    this.snowballChargeTotalMs = Math.max(1, durationMs);
    this.snowballChargeUntil = performance.now() + this.snowballChargeTotalMs;
    this.syncSnowChargeUi();
    if (this.snowballChargeRaf === null) {
      const step = (): void => {
        this.snowballChargeRaf = null;
        this.syncSnowChargeUi();
        if (performance.now() < this.snowballChargeUntil) {
          this.snowballChargeRaf = window.requestAnimationFrame(step);
        }
      };
      this.snowballChargeRaf = window.requestAnimationFrame(step);
    }
  }

  private syncSnowChargeUi(): void {
    if (!this.snowChargeWrapEl || !this.snowChargeStateEl || !this.snowChargeFillEl) return;
    const remMs = Math.max(0, this.snowballChargeUntil - performance.now());
    const ready = remMs <= 0 || this.snowballChargeTotalMs <= 0;
    const progress = ready ? 1 : Math.max(0, Math.min(1, 1 - remMs / this.snowballChargeTotalMs));
    this.snowChargeWrapEl.classList.toggle('is-ready', ready);
    this.snowChargeStateEl.textContent = ready ? 'Готов' : `${(remMs / 1000).toFixed(1)} с`;
    this.snowChargeFillEl.style.transform = `scaleX(${progress.toFixed(4)})`;
  }

  setSelfAnim(anim: ManualAnimName | null): void {
    if (this.selfAnim === anim) return;
    this.selfAnim = anim;
    this.syncAnimMenuUi();
  }

  private syncAnimMenuUi(): void {
    if (this.actionsToggleBtn) {
      const hasAnimOrOpen = this.actionsMenuOpen || this.selfAnim !== null;
      this.actionsToggleBtn.classList.toggle('is-snow', this.snowballMode);
      this.actionsToggleBtn.classList.toggle('is-active', !this.snowballMode && hasAnimOrOpen);
      this.actionsToggleBtn.setAttribute('aria-expanded', String(this.actionsMenuOpen));
    }
    if (this.animStopBtn) {
      this.animStopBtn.style.display = this.selfAnim ? '' : 'none';
    }
    for (const [anim, btn] of this.animMenuBtns) {
      const isActive = this.selfAnim === anim;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    }
  }

  private renderSnowToggle(): void {
    this.snowWrap.replaceChildren();
    this.snowChargeWrapEl = null;
    this.snowChargeStateEl = null;
    this.snowChargeFillEl = null;
    this.actionsToggleBtn = null;
    this.animStopBtn = null;
    this.animMenuBtns.clear();

    const box = document.createElement('div');
    box.className = 'cs-snow-box';

    const actionsBtn = document.createElement('button');
    actionsBtn.type = 'button';
    actionsBtn.className = 'cs-btn cs-actions-btn';
    actionsBtn.textContent = 'Действия';
    actionsBtn.onclick = () => {
      if (!this.me) {
        this.setNote('Войдите через Twitch, чтобы использовать действия');
        this.openModal('login');
        return;
      }
      this.actionsMenuOpen = !this.actionsMenuOpen;
      this.renderSnowToggle();
    };
    this.actionsToggleBtn = actionsBtn;
    box.appendChild(actionsBtn);
    this.snowWrap.appendChild(box);

    if (this.actionsMenuOpen && this.me) {
      const menu = document.createElement('div');
      menu.className = 'cs-actions-menu';
      menu.setAttribute('role', 'region');
      menu.setAttribute('aria-label', 'Действия персонажа');

      if (this.locationId === 'winter') {
        const snowBtn = document.createElement('button');
        snowBtn.type = 'button';
        snowBtn.className = this.snowballMode
          ? 'cs-btn cs-actions-snow-btn is-active'
          : 'cs-btn cs-actions-snow-btn';
        snowBtn.setAttribute('aria-pressed', String(this.snowballMode));
        snowBtn.textContent = this.snowballMode ? '❄️ Выйти из снежков' : '❄️ Бросить снежок';
        snowBtn.onclick = () => {
          this.snowballMode = !this.snowballMode;
          this.actionsMenuOpen = false;
          this.h.onToggleSnowballMode(this.snowballMode);
          this.renderSnowToggle();
        };
        menu.appendChild(snowBtn);

        const divider = document.createElement('div');
        divider.className = 'cs-actions-divider';
        menu.appendChild(divider);
      }

      const head = document.createElement('div');
      head.className = 'cs-anim-menu-head';
      const title = document.createElement('span');
      title.className = 'cs-anim-menu-title';
      title.textContent = 'Анимации';

      const stopBtn = this.button('Сбросить', () => {
        this.actionsMenuOpen = false;
        this.setSelfAnim(null);
        this.h.onPlayAnim('idle');
        this.renderSnowToggle();
      }, 'ghost', true);
      this.animStopBtn = stopBtn;
      head.append(title, stopBtn);

      const grid = document.createElement('div');
      grid.className = 'cs-anim-grid';
      for (const item of ANIM_MENU_ITEMS) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'cs-anim-item';
        const em = document.createElement('span');
        em.className = 'cs-anim-item-emoji';
        em.setAttribute('aria-hidden', 'true');
        em.textContent = item.emoji;
        const lbl = document.createElement('span');
        lbl.className = 'cs-anim-item-label';
        lbl.textContent = item.label;
        b.append(em, lbl);
        b.onclick = () => {
          const next = this.selfAnim === item.anim ? 'idle' : item.anim;
          this.actionsMenuOpen = false;
          this.setSelfAnim(next === 'idle' ? null : next);
          this.h.onPlayAnim(next);
          this.renderSnowToggle();
        };
        this.animMenuBtns.set(item.anim, b);
        grid.appendChild(b);
      }

      menu.append(head, grid);
      this.snowWrap.appendChild(menu);
    }

    this.syncAnimMenuUi();

    if (this.locationId === 'winter' && this.snowballMode && this.me && !this.actionsMenuOpen) {
      const charge = document.createElement('div');
      charge.className = 'cs-snow-charge';
      const head = document.createElement('div');
      head.className = 'cs-snow-charge-head';
      const lbl = document.createElement('span');
      lbl.textContent = 'Снежок';
      const state = document.createElement('span');
      head.append(lbl, state);
      const track = document.createElement('div');
      track.className = 'cs-snow-charge-track';
      const fill = document.createElement('div');
      fill.className = 'cs-snow-charge-fill';
      track.appendChild(fill);
      charge.append(head, track);
      this.snowWrap.appendChild(charge);
      this.snowChargeWrapEl = charge;
      this.snowChargeStateEl = state;
      this.snowChargeFillEl = fill;
      this.syncSnowChargeUi();

      const isCoarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
      const hint = document.createElement('div');
      hint.className = 'cs-snow-hint';
      hint.textContent = isCoarse ? 'Тап — снежок · Удержание — идти' : 'ЛКМ — снежок · ПКМ или WASD — идти';
      this.snowWrap.appendChild(hint);
    }

    this.snowWrap.style.display = 'flex';
  }

  private render(): void {
    this.renderSnowToggle();
    this.renderHud();
    this.renderDrawer();
    this.renderModal();
    this.renderChatBar();
  }

  private renderHud(): void {
    this.hud.replaceChildren();

    const userEl = document.createElement('span');
    if (this.me) {
      userEl.className = 'cs-hud-user';
      userEl.textContent = this.me.name;
      userEl.title = `Вы вошли как ${this.me.name}`;
    } else {
      userEl.className = 'cs-hud-user is-guest';
      userEl.textContent = 'Гость';
      userEl.title = 'Вход не выполнен';
    }

    const div = document.createElement('span');
    div.className = 'cs-hud-divider';
    div.setAttribute('aria-hidden', 'true');

    const menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.className = 'cs-btn';
    menuBtn.setAttribute('aria-expanded', String(this.drawerOpen));
    menuBtn.setAttribute('aria-label', 'Открыть меню');
    const lbl = document.createElement('span');
    lbl.textContent = 'Меню';
    menuBtn.append(this.menuIcon(), lbl);
    menuBtn.onclick = () => this.toggleDrawer();

    this.hud.append(userEl, div, menuBtn);
  }

  private menuItem(
    label: string,
    onClick: () => void,
    options?: { meta?: string; variant?: 'default' | 'primary' | 'danger' | 'ghost' },
  ): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    const classes = ['cs-btn', 'cs-menu-item'];
    if (options?.variant && options.variant !== 'default') classes.push(`cs-btn-${options.variant}`);
    b.className = classes.join(' ');
    const text = document.createElement('span');
    text.textContent = label;
    b.appendChild(text);
    if (options?.meta) {
      const m = document.createElement('span');
      m.className = 'cs-menu-item-meta';
      m.textContent = options.meta;
      b.appendChild(m);
    }
    b.onclick = onClick;
    return b;
  }

  private renderDrawer(): void {
    this.drawerHost.replaceChildren();
    if (!this.drawerOpen) {
      this.drawerHost.style.display = 'none';
      return;
    }

    const backdrop = document.createElement('div');
    backdrop.className = 'cs-drawer-backdrop';
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.closeDrawer();
    });

    const drawer = document.createElement('aside');
    drawer.className = 'cs-drawer';
    drawer.setAttribute('aria-label', 'Меню');

    const header = document.createElement('div');
    header.className = 'cs-modal-header';
    const title = document.createElement('h2');
    title.className = 'cs-modal-title';
    title.textContent = 'Меню';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cs-icon-btn';
    closeBtn.setAttribute('aria-label', 'Закрыть меню');
    closeBtn.textContent = '×';
    closeBtn.onclick = () => this.closeDrawer();
    header.append(title, closeBtn);

    const body = document.createElement('div');
    body.className = 'cs-drawer-body';

    const accountSec = document.createElement('div');
    accountSec.className = 'cs-section';
    const accLabel = document.createElement('div');
    accLabel.className = 'cs-label';
    accLabel.textContent = this.me ? 'Вы вошли как' : 'Аккаунт';
    accountSec.appendChild(accLabel);

    if (this.me) {
      const nameEl = document.createElement('div');
      nameEl.className = 'cs-account-name';
      nameEl.textContent = this.me.name;
      accountSec.appendChild(nameEl);
      if (this.me.login.toLowerCase() !== this.me.name.toLowerCase()) {
        const loginEl = document.createElement('div');
        loginEl.className = 'cs-account-login';
        loginEl.textContent = `@${this.me.login}`;
        accountSec.appendChild(loginEl);
      }
    } else {
      const guestEl = document.createElement('div');
      guestEl.className = 'cs-hint';
      guestEl.textContent = 'Гость — вход через Twitch не выполнен';
      accountSec.append(
        guestEl,
        this.menuItem('Войти через Twitch', () => this.openModal('login'), { variant: 'primary' }),
      );
    }
    body.appendChild(accountSec);

    const navSec = document.createElement('div');
    navSec.className = 'cs-section';
    const navLabel = document.createElement('div');
    navLabel.className = 'cs-label';
    navLabel.textContent = 'Управление';
    const list = document.createElement('div');
    list.className = 'cs-menu-list';

    if (this.me) {
      list.appendChild(this.menuItem('Выбор скина', () => this.openModal('skins')));
    }
    list.appendChild(
      this.menuItem('Чёрный список', () => this.openModal('blacklist'), {
        meta: this.blacklist.length > 0 ? String(this.blacklist.length) : undefined,
      }),
    );
    if (this.me && !this.me.canChat) {
      list.appendChild(
        this.menuItem('Включить чат Twitch', () => {
          this.closeDrawer();
          this.h.onLogin(true);
        }),
      );
    }
    if (this.me?.admin && this.adminState) {
      list.appendChild(this.menuItem('Администрирование', () => this.openModal('admin')));
    }

    navSec.append(navLabel, list);
    body.appendChild(navSec);

    drawer.append(header, body);

    if (this.me) {
      const footer = document.createElement('div');
      footer.className = 'cs-drawer-footer';
      const logoutBtn = this.button(
        'Выйти из аккаунта',
        () => {
          this.closeDrawer();
          this.h.onLogout();
        },
        'danger',
      );
      logoutBtn.style.width = '100%';
      footer.appendChild(logoutBtn);
      drawer.appendChild(footer);
    }

    backdrop.appendChild(drawer);
    this.drawerHost.appendChild(backdrop);
    this.drawerHost.style.display = 'block';
  }

  private renderModal(): void {
    this.modalHost.replaceChildren();
    if (!this.activeModal) {
      this.modalHost.style.display = 'none';
      return;
    }

    const backdrop = document.createElement('div');
    backdrop.className = 'cs-modal-backdrop';
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.closeModal();
    });

    const modal = document.createElement('div');
    modal.className =
      this.activeModal === 'admin' || this.activeModal === 'skins' || this.activeModal === 'image'
        ? 'cs-modal cs-modal-wide'
        : 'cs-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');

    if (this.activeModal === 'login') this.buildLoginModal(modal);
    else if (this.activeModal === 'skins') this.buildSkinsModal(modal);
    else if (this.activeModal === 'blacklist') this.buildBlacklistModal(modal);
    else if (this.activeModal === 'character') this.buildCharacterModal(modal);
    else if (this.activeModal === 'admin') this.buildAdminModal(modal);
    else if (this.activeModal === 'image') this.buildImageModal(modal);

    backdrop.appendChild(modal);
    this.modalHost.appendChild(backdrop);
    this.modalHost.style.display = 'block';
  }

  private buildImageModal(modal: HTMLElement): void {
    const url = this.lightboxUrl;
    if (!url) {
      this.closeModal();
      return;
    }
    modal.appendChild(this.buildHeader('Изображение'));

    const body = document.createElement('div');
    body.className = 'cs-modal-body';
    const wrap = document.createElement('div');
    wrap.className = 'cs-lightbox-wrap';
    const img = document.createElement('img');
    img.className = 'cs-lightbox-img';
    img.src = url;
    img.alt = 'Просмотр изображения';
    img.referrerPolicy = 'no-referrer';
    wrap.appendChild(img);
    body.appendChild(wrap);

    const footer = document.createElement('div');
    footer.className = 'cs-modal-footer';
    const openLink = document.createElement('a');
    openLink.className = 'cs-btn cs-btn-ghost';
    openLink.href = url;
    openLink.target = '_blank';
    openLink.rel = 'noopener noreferrer';
    openLink.textContent = 'Открыть оригинал';
    footer.append(openLink, this.button('Закрыть', () => this.closeModal(), 'primary'));
    modal.append(body, footer);
  }

  private buildHeader(title: string, meta?: string): HTMLElement {
    const header = document.createElement('div');
    header.className = 'cs-modal-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'cs-modal-title-wrap';
    const h = document.createElement('h2');
    h.className = 'cs-modal-title';
    h.textContent = title;
    titleWrap.appendChild(h);

    if (meta) {
      const m = document.createElement('span');
      m.className = 'cs-modal-meta';
      m.textContent = meta;
      titleWrap.appendChild(m);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'cs-icon-btn';
    closeBtn.setAttribute('aria-label', 'Закрыть окно');
    closeBtn.textContent = '×';
    closeBtn.onclick = () => this.closeModal();

    header.append(titleWrap, closeBtn);
    return header;
  }

  private buildLoginModal(modal: HTMLElement): void {
    modal.appendChild(this.buildHeader('Вход через Twitch'));

    const body = document.createElement('div');
    body.className = 'cs-modal-body';

    const desc = document.createElement('p');
    desc.className = 'cs-hint';
    desc.textContent = 'Авторизуйтесь, чтобы выбирать скин, передвигать персонажа кликом и писать в чат прямо со сцены.';

    const lbl = document.createElement('label');
    lbl.className = 'cs-checkbox-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = this.wantChat;
    cb.onchange = () => {
      this.wantChat = cb.checked;
    };
    const txt = document.createElement('span');
    txt.textContent = 'Разрешить отправку сообщений в чат Twitch с сайта';
    lbl.append(cb, txt);

    body.append(desc, lbl);

    const footer = document.createElement('div');
    footer.className = 'cs-modal-footer';
    footer.append(
      this.button('Отмена', () => this.closeModal(), 'ghost'),
      this.button('Войти через Twitch', () => this.h.onLogin(this.wantChat), 'primary'),
    );

    modal.append(body, footer);
  }

  private buildSkinsModal(modal: HTMLElement): void {
    const me = this.me;
    if (!me) {
      this.closeModal();
      return;
    }

    modal.appendChild(this.buildHeader('Выбор скина', `${me.skins.length} доступно`));

    const body = document.createElement('div');
    body.className = 'cs-modal-body';

    const grid = document.createElement('div');
    grid.className = 'cs-skin-grid';
    for (const id of me.skins) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = me.skin === id ? 'cs-skin-card is-active' : 'cs-skin-card';
      card.title = id;

      const label = document.createElement('span');
      label.className = 'cs-skin-name';
      label.textContent = id;

      card.onclick = () => this.h.onPickSkin(id);
      void loadSkinThumb(id).then((thumb) => {
        if (thumb && card.isConnected) {
          card.title = thumb.name;
          card.prepend(makePreviewCanvas(thumb));
        }
      });
      card.appendChild(label);
      grid.appendChild(card);
    }

    body.appendChild(grid);

    const footer = document.createElement('div');
    footer.className = 'cs-modal-footer';
    footer.append(this.button('Готово', () => this.closeModal(), 'primary'));
    modal.append(body, footer);
  }

  private isEntryOnScene(entry: BlacklistEntry): boolean {
    const norm = entry.name.trim().toLowerCase();
    return this.sceneUsers.some((u) => (entry.id && u.id === entry.id) || u.name.trim().toLowerCase() === norm);
  }

  private syncSceneUsersDatalist(): void {
    const dl = document.getElementById('cs-scene-users');
    if (!dl) return;
    dl.replaceChildren();
    const blockedNames = new Set(this.blacklist.map((b) => b.name.trim().toLowerCase()));
    const blockedIds = new Set(this.blacklist.map((b) => b.id).filter((id): id is string => Boolean(id)));
    for (const u of this.sceneUsers) {
      if (this.me && u.id === this.me.userId) continue;
      if (blockedIds.has(u.id) || blockedNames.has(u.name.trim().toLowerCase())) continue;
      const opt = document.createElement('option');
      opt.value = u.name;
      dl.appendChild(opt);
    }
  }

  private buildBlacklistModal(modal: HTMLElement): void {
    const countText = this.blacklist.length > 0 ? `${this.blacklist.length}` : 'пусто';
    modal.appendChild(this.buildHeader('Чёрный список', countText));

    const body = document.createElement('div');
    body.className = 'cs-modal-body';

    const addSection = document.createElement('div');
    addSection.className = 'cs-section';

    const form = document.createElement('form');
    form.className = 'cs-form-row';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'cs-input';
    input.placeholder = 'Ник пользователя Twitch…';
    input.maxLength = 40;
    input.value = this.blacklistInputValue;
    input.setAttribute('list', 'cs-scene-users');
    input.oninput = () => {
      this.blacklistInputValue = input.value;
    };

    const datalist = document.createElement('datalist');
    datalist.id = 'cs-scene-users';

    const addBtn = this.button('Добавить', () => undefined, 'primary');
    addBtn.type = 'submit';

    form.onsubmit = (e) => {
      e.preventDefault();
      const raw = input.value.trim().replace(/^@+/, '');
      if (!raw) return;
      this.blacklistInputValue = '';
      input.value = '';
      this.h.onAddBlacklist({ name: raw });
    };

    form.append(input, datalist, addBtn);

    const hint = document.createElement('p');
    hint.className = 'cs-hint';
    hint.textContent = 'Персонажи и сообщения этих пользователей скрыты только для вас. Также можно нажать на любого персонажа прямо на сцене.';

    addSection.append(form, hint);
    body.appendChild(addSection);

    const listSection = document.createElement('div');
    listSection.className = 'cs-section';

    if (this.blacklist.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'cs-empty';
      empty.textContent = 'В чёрном списке пока никого нет.';
      listSection.appendChild(empty);
    } else {
      const list = document.createElement('div');
      list.className = 'cs-list';
      for (const entry of this.blacklist) {
        const row = document.createElement('div');
        row.className = 'cs-list-item';

        const left = document.createElement('div');
        left.style.cssText = 'min-width:0;display:flex;align-items:baseline;gap:8px';

        const nameEl = document.createElement('span');
        nameEl.className = 'cs-list-name';
        nameEl.textContent = entry.name;
        left.appendChild(nameEl);

        if (this.isEntryOnScene(entry)) {
          const meta = document.createElement('span');
          meta.className = 'cs-list-meta';
          meta.textContent = '· сейчас в чате';
          left.appendChild(meta);
        }

        const removeBtn = this.button('Убрать', () => this.h.onRemoveBlacklist(entry.key), 'ghost', true);
        row.append(left, removeBtn);
        list.appendChild(row);
      }
      listSection.appendChild(list);
    }

    body.appendChild(listSection);

    const footer = document.createElement('div');
    footer.className = 'cs-modal-footer';
    if (this.blacklist.length > 0) {
      footer.append(this.button('Очистить список', () => this.h.onClearBlacklist(), 'danger'));
    }
    footer.append(this.button('Закрыть', () => this.closeModal(), 'primary'));

    modal.append(body, footer);
    this.syncSceneUsersDatalist();
  }

  private buildCharacterModal(modal: HTMLElement): void {
    const char = this.pickedChar;
    if (!char) {
      this.closeModal();
      return;
    }

    const blockedEntry = this.blacklist.find(
      (e) => e.id === char.id || e.name.trim().toLowerCase() === char.name.trim().toLowerCase(),
    );

    modal.appendChild(this.buildHeader('О пользователе', blockedEntry ? 'в чёрном списке' : 'на сцене'));

    const body = document.createElement('div');
    body.className = 'cs-modal-body';

    // Превью персонажа точно как на сцене: скин, цвет ника и атрибуты роли
    const preview = document.createElement('div');
    preview.className = 'cs-char-preview';

    const stage = document.createElement('div');
    stage.className = 'cs-char-stage';

    const info = document.createElement('div');
    info.className = 'cs-char-info';

    const nameEl = document.createElement('div');
    nameEl.className = 'cs-char-name';
    nameEl.textContent = char.name;
    nameEl.style.color = readablePreviewColor(char.color);
    info.appendChild(nameEl);

    const badgesList = resolveDisplayBadges(char.badges, char.role);
    if (badgesList.length > 0) {
      const badgesWrap = document.createElement('div');
      badgesWrap.className = 'cs-char-badges';
      for (const b of badgesList) {
        const meta = resolveBadgeMeta(b, this.badgeCatalog);
        const chip = document.createElement('span');
        chip.className = 'cs-char-badge-chip';
        chip.title = meta.title;
        const icon = createBadgeElement(b, this.badgeCatalog, 'cs-char-badge-icon');
        const label = document.createElement('span');
        label.className = 'cs-char-badge-title';
        label.textContent = meta.title;
        chip.append(icon, label);
        badgesWrap.appendChild(chip);
      }
      info.appendChild(badgesWrap);
    } else {
      const roleEl = document.createElement('span');
      roleEl.className = char.role ? `cs-role-tag is-${char.role}` : 'cs-role-tag';
      roleEl.textContent = char.role ? ROLE_LABELS[char.role] : 'Чатер';
      info.appendChild(roleEl);
    }

    const skinMeta = document.createElement('div');
    skinMeta.className = 'cs-char-meta';
    const skinId = char.skin || 'knight';
    skinMeta.textContent = `Скин: ${skinId}`;

    info.appendChild(skinMeta);
    preview.append(stage, info);
    body.appendChild(preview);

    void loadSkinThumb(skinId).then((thumb) => {
      if (!thumb || !stage.isConnected) return;
      stage.replaceChildren(makeCharacterStageCanvas(thumb, char.role));
      skinMeta.textContent = `Скин: ${thumb.name}`;
    });

    const blSection = document.createElement('div');
    blSection.className = 'cs-section';

    const desc = document.createElement('p');
    desc.className = 'cs-hint';
    desc.textContent = blockedEntry
      ? 'Этот пользователь скрыт у вас на сцене.'
      : 'Добавьте пользователя в чёрный список, чтобы скрыть его персонажа и сообщения у себя на сцене.';

    const row = document.createElement('div');
    row.className = 'cs-row';
    if (blockedEntry) {
      row.append(
        this.button(
          'Убрать из ЧС',
          () => {
            this.h.onRemoveBlacklist(blockedEntry.key);
            this.closeModal();
          },
          'primary',
        ),
      );
    } else {
      row.append(
        this.button(
          'Добавить в ЧС',
          () => {
            this.h.onAddBlacklist({ id: char.id, name: char.name });
            this.closeModal();
          },
          'danger',
        ),
      );
    }
    blSection.append(desc, row);
    body.appendChild(blSection);

    if (this.me?.admin && this.adminState) {
      const adminSection = document.createElement('div');
      adminSection.className = 'cs-section';

      const lbl = document.createElement('div');
      lbl.className = 'cs-label';
      lbl.textContent = 'Администрирование';

      const adminRow = document.createElement('div');
      adminRow.className = 'cs-row';
      adminRow.append(
        this.button('Открыть в админ-панели', () => {
          this.pickTarget(char.id, char.name);
        }),
      );
      adminSection.append(lbl, adminRow);
      body.appendChild(adminSection);
    }

    const footer = document.createElement('div');
    footer.className = 'cs-modal-footer';
    footer.append(this.button('Закрыть', () => this.closeModal(), 'ghost'));

    modal.append(body, footer);
  }

  private currentTarget(): AdminTarget | null {
    const text = this.targetText.trim().replace(/^@/, '').toLowerCase();
    if (this.targetId !== null) return { userId: this.targetId };
    return /^\w{1,25}$/.test(text) ? { login: text } : null;
  }

  private buildAdminModal(modal: HTMLElement): void {
    const st = this.adminState;
    if (!this.me?.admin || !st) {
      this.closeModal();
      return;
    }

    modal.appendChild(this.buildHeader('Администрирование'));

    const body = document.createElement('div');
    body.className = 'cs-modal-body';

    // Секция: выбор пользователя
    const targetSec = document.createElement('div');
    targetSec.className = 'cs-section';
    const targetLbl = document.createElement('div');
    targetLbl.className = 'cs-label';
    targetLbl.textContent = 'Пользователь';

    const input = document.createElement('input');
    input.className = 'cs-input';
    input.placeholder = 'Логин Twitch или кликните по персонажу на сцене';
    input.value = this.targetText;
    input.oninput = () => {
      this.targetText = input.value;
      this.targetId = null;
    };
    targetSec.append(targetLbl, input);

    if (this.targetId !== null) {
      const tag = document.createElement('div');
      tag.className = 'cs-target-tag';
      const info = document.createElement('span');
      info.textContent = `Выбран персонаж (ID ${this.targetId})`;
      const clearBtn = this.button(
        'Сбросить',
        () => {
          this.targetId = null;
          this.targetText = '';
          this.renderModal();
        },
        'ghost',
        true,
      );
      tag.append(info, clearBtn);
      targetSec.appendChild(tag);
    }
    body.appendChild(targetSec);

    // Секция: локация
    if (st.locations.length > 1) {
      const locSec = document.createElement('div');
      locSec.className = 'cs-section';
      const locLbl = document.createElement('div');
      locLbl.className = 'cs-label';
      locLbl.textContent = 'Локация';
      const locRow = document.createElement('div');
      locRow.className = 'cs-row';
      for (const id of st.locations) {
        locRow.appendChild(
          this.button(
            id,
            () => this.h.onAdmin({ login: 'x' }, { kind: 'setLocation', location: id }),
            id === st.location ? 'success' : 'default',
            true,
          ),
        );
      }
      locSec.append(locLbl, locRow);
      body.appendChild(locSec);
    }

    // Секция: визуальный выбор скина и управление общим доступом
    const skinSec = document.createElement('div');
    skinSec.className = 'cs-section';

    if (!this.adminSkin || !st.skins.includes(this.adminSkin)) {
      this.adminSkin = st.skins[0] ?? '';
    }

    const skinLbl = document.createElement('div');
    skinLbl.className = 'cs-label';
    skinLbl.textContent = `Скины и доступ (${st.skins.length})`;

    const hiddenSet = new Set(st.hiddenSkins);
    const privateSet = new Set(st.privateSkins);
    const cards = new Map<string, HTMLButtonElement>();

    const scroll = document.createElement('div');
    scroll.className = 'cs-skin-grid-scroll';
    const grid = document.createElement('div');
    grid.className = 'cs-skin-grid';

    const toggleHideBtn = this.button(
      '',
      () => {
        if (!this.adminSkin) return;
        const nextHidden = !hiddenSet.has(this.adminSkin);
        this.h.onAdmin({ login: 'x' }, { kind: 'hideSkin', skin: this.adminSkin, hidden: nextHidden });
      },
      'default',
      true,
    );

    const grantBtn = this.button('Выдать доступ', () => runAction(() => ({ kind: 'grant', skin: this.adminSkin, grant: true })), 'default', true);
    const revokeBtn = this.button('Отозвать доступ', () => runAction(() => ({ kind: 'grant', skin: this.adminSkin, grant: false })), 'ghost', true);

    const syncSelectedSkinUi = (): void => {
      for (const [id, card] of cards) {
        card.classList.toggle('is-active', id === this.adminSkin);
      }
      const isHidden = hiddenSet.has(this.adminSkin);
      const isPrivate = privateSet.has(this.adminSkin);
      const isBot = this.adminSkin === 'bot';
      toggleHideBtn.textContent = isHidden ? 'Открыть для всех' : 'Скрыть от всех';
      toggleHideBtn.className = isHidden ? 'cs-btn cs-btn-success cs-btn-sm' : 'cs-btn cs-btn-danger cs-btn-sm';
      toggleHideBtn.disabled = !this.adminSkin || isBot;
      grantBtn.disabled = !isPrivate;
      revokeBtn.disabled = !isPrivate;
    };

    for (const id of st.skins) {
      const card = document.createElement('button');
      card.type = 'button';
      const isHidden = hiddenSet.has(id);
      const isPrivate = privateSet.has(id);
      card.className = [
        'cs-skin-card',
        id === this.adminSkin ? 'is-active' : '',
        isHidden ? 'is-hidden-public' : '',
      ]
        .filter(Boolean)
        .join(' ');
      card.title = id;

      const label = document.createElement('span');
      label.className = 'cs-skin-name';
      label.textContent = id;
      card.appendChild(label);

      if (isHidden) {
        const b = document.createElement('span');
        b.className = 'cs-skin-badge is-hidden';
        b.textContent = 'скрыт';
        card.appendChild(b);
      } else if (isPrivate) {
        const b = document.createElement('span');
        b.className = 'cs-skin-badge is-private';
        b.textContent = 'закрытый';
        card.appendChild(b);
      }

      card.onclick = () => {
        this.adminSkin = id;
        syncSelectedSkinUi();
      };

      void loadSkinThumb(id).then((thumb) => {
        if (thumb && card.isConnected) {
          card.title = `${thumb.name} (${id})`;
          card.prepend(makePreviewCanvas(thumb));
        }
      });

      cards.set(id, card);
      grid.appendChild(card);
    }
    scroll.appendChild(grid);

    const runAction = (make: () => AdminAction): void => {
      const t = this.currentTarget();
      if (!t) {
        this.setNote('Укажите логин или выберите персонажа на сцене');
        return;
      }
      this.h.onAdmin(t, make());
    };

    syncSelectedSkinUi();

    const skinRow = document.createElement('div');
    skinRow.className = 'cs-row';
    skinRow.append(
      this.button('Назначить скин', () => runAction(() => ({ kind: 'setSkin', skin: this.adminSkin })), 'primary', true),
      this.button('Сбросить скин', () => runAction(() => ({ kind: 'resetSkin' })), 'default', true),
      grantBtn,
      revokeBtn,
      toggleHideBtn,
    );
    skinSec.append(skinLbl, scroll, skinRow);
    body.appendChild(skinSec);

    // Секция: статус и видимость
    const modSec = document.createElement('div');
    modSec.className = 'cs-section';
    const modLbl = document.createElement('div');
    modLbl.className = 'cs-label';
    modLbl.textContent = 'Статус и видимость на сцене';

    const botRow = document.createElement('div');
    botRow.className = 'cs-row';
    botRow.append(
      this.button('Бот', () => runAction(() => ({ kind: 'setBot', bot: true })), 'default', true),
      this.button('Не бот', () => runAction(() => ({ kind: 'setBot', bot: false })), 'default', true),
      this.button('Снять пометку', () => runAction(() => ({ kind: 'setBot', bot: null })), 'ghost', true),
    );

    const visRow = document.createElement('div');
    visRow.className = 'cs-row';
    visRow.append(
      this.button('Скрыть', () => runAction(() => ({ kind: 'hide', hidden: true })), 'danger', true),
      this.button('Показать', () => runAction(() => ({ kind: 'hide', hidden: false })), 'default', true),
      this.button('Убрать со сцены', () => runAction(() => ({ kind: 'kick' })), 'danger', true),
    );

    modSec.append(modLbl, botRow, visRow);
    body.appendChild(modSec);

    // Секция: активные пометки
    if (st.hidden.length > 0 || st.bots.length > 0) {
      const listsSec = document.createElement('div');
      listsSec.className = 'cs-section';
      const addList = (title: string, items: { id: string; label: string; name: string }[]): void => {
        if (items.length === 0) return;
        const lbl = document.createElement('div');
        lbl.className = 'cs-label';
        lbl.textContent = title;
        const row = document.createElement('div');
        row.className = 'cs-inline-links';
        for (const item of items) {
          row.appendChild(
            this.button(
              item.label,
              () => {
                this.targetId = item.id;
                this.targetText = item.name;
                this.renderModal();
              },
              'ghost',
              true,
            ),
          );
        }
        listsSec.append(lbl, row);
      };
      addList(
        'Скрытые пользователи',
        st.hidden.map((u) => ({ id: u.id, label: u.login || u.id, name: u.login || u.id })),
      );
      addList(
        'Ручные пометки ботов',
        st.bots.map((b) => ({
          id: b.id,
          label: `${b.login || b.id}${b.bot ? '' : ' (не бот)'}`,
          name: b.login || b.id,
        })),
      );
      body.appendChild(listsSec);
    }

    const footer = document.createElement('div');
    footer.className = 'cs-modal-footer';
    footer.append(this.button('Закрыть', () => this.closeModal(), 'primary'));

    modal.append(body, footer);
  }
}
