import {
  SNOWBALL_MAX_RANGE,
  defaultSkinFor,
  detectEmoteAnimation,
  isHexColor,
  isWalkable,
  pointInRect,
  personalSkinFor,
  type AnimName,
  type BubbleEmote,
  type CharacterView,
  type ChatBadge,
  type ChatHistoryItem,
  type ChatRole,
  type Facing,
  type Location,
  type ManualAnimName,
  type ReplyParent,
  type SnowSplashView,
  type SnowballView,
  type Vec2,
} from '@chatscene/shared';
import { bubbleDurationMs, buildBubbleDetails, type BubbleDurationConfig, type EmoteRange } from './bubbles.js';
import {
  addLink,
  assignGroupIds,
  circleSlots,
  computeGroups,
  pruneLinks,
  removeLinksOf,
  sameGroupSets,
  type LinkMap,
} from './groups.js';
import { clampToWalkable, stepInDirection, stepToward } from './movement.js';
import { resolveTagTargets } from './tags.js';

const DIRECTION_TTL_MS = 2500;

export type Rng = () => number;

export interface WorldOptions {
  location: Location;
  humanSkins: readonly string[];
  botSkin: string;
  botLogins: ReadonlySet<string>;
  presenceTtlMs: number;
  maxCharacters: number;
  maxGroupSize: number;
  tagLinkTtlMs: number;
  groupRebalanceMs: number;
  walkSpeed: number;
  bubbleMaxChars: number;
  bubble: BubbleDurationConfig;
  rng: Rng;
  /** Через сколько мс бездействия после клика персонаж возвращается к автоперемещению. */
  manualMoveTtlMs?: number;
  /** Выбранный пользователем скин (из БД); null — скин по умолчанию. */
  skinLookup?: (userId: string) => string | null;
  /** Кэшированный цвет ника Twitch (#rrggbb); null — белый по умолчанию. */
  colorLookup?: (userId: string) => string | null;
  /** Сторонние эмоуты (7TV/BTTV): имя → URL; вызывается при каждом сообщении. */
  wordEmotes?: () => ReadonlyMap<string, string>;
  /** Кэшированная роль пользователя в чате Twitch (broadcaster / mod / vip). */
  roleLookup?: (userId: string) => ChatRole | null;
  /** Кэшированные беджи пользователя в чате Twitch. */
  badgesLookup?: (userId: string) => readonly ChatBadge[] | null;
  /** Логин стримера (канала), чтобы распознавать его даже при входе с сайта. */
  broadcasterLogin?: string;
  /** Событие нормализованного сообщения чата для истории и трансляции клиентам. */
  onChatMessage?: (entry: ChatHistoryItem) => void;
}

export interface ChatInput {
  messageId?: string;
  userId: string;
  login: string;
  displayName: string;
  text: string;
  replyToId?: string | null;
  replyToUserId?: string | null;
  replyToLogin?: string | null;
  replyToName?: string | null;
  replyToText?: string | null;
  /** Эмоуты Twitch из IRC-тегов (позиции в кодпоинтах, end включительно). */
  emotes?: readonly EmoteRange[];
  /** Цвет ника с Twitch (#rrggbb), если задан. */
  color?: string | null;
  /** Роль пользователя на канале (стример, модератор, VIP). */
  role?: ChatRole | null;
  /** Беджи пользователя из IRC Twitch. */
  badges?: readonly ChatBadge[] | null;
  now: number;
}

type MoveInput = Pick<ChatInput, 'userId' | 'login' | 'displayName' | 'now'> & Vec2;
type ControlInput = Pick<ChatInput, 'userId' | 'login' | 'displayName' | 'now'>;
type AnimInput = ControlInput & { anim: ManualAnimName | 'idle' };

interface Bubble {
  text: string;
  emotes: BubbleEmote[];
  durationMs: number;
  emoteAnim: AnimName | null;
}

interface Character {
  id: string;
  login: string;
  name: string;
  isBot: boolean;
  skin: string;
  color: string | null;
  role: ChatRole | null;
  badges: ChatBadge[];
  pos: Vec2;
  facing: Facing;
  moving: boolean;
  lastSeen: number;
  leaving: boolean;
  idleSpot: Vec2;
  manualTarget: Vec2 | null;
  manualUntil: number;
  direction: Vec2 | null;
  groupId: string | null;
  bubble: { text: string; emotes: BubbleEmote[]; endsAt: number } | null;
  queue: Bubble[];
  emoteAnim: { anim: AnimName; remainingMs: number; maxAt: number } | null;
}

interface Group {
  members: string[];
  center: Vec2;
  slots: Map<string, Vec2>;
}

interface Snowball {
  id: string;
  fromId: string;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  startAt: number;
  durationMs: number;
  lastCheckU: number;
}

interface SnowSplash {
  id: string;
  x: number;
  y: number;
  hitId?: string;
  endsAt: number;
}

const MAX_QUEUE = 3;
const MAX_SNOWBALLS = 40;
const EMOTE_ANIM_MIN_MS = 3500;
const EMOTE_ANIM_MAX_WAIT_MS = 12_000;
const MANUAL_ANIM_MS = 8000;

/**
 * Состояние сцены. Не знает про сеть и реальное время: время передаётся аргументами,
 * случайность — через `rng`, поэтому логику можно тестировать детерминированно.
 */
export class World {
  private readonly chars = new Map<string, Character>();
  private readonly loginIndex = new Map<string, string>();
  private readonly links: LinkMap = new Map();
  private groups = new Map<string, Group>();
  private lastGroupApply = Number.NEGATIVE_INFINITY;
  private groupCounter = 0;
  private chatMsgCounter = 0;
  private snowballCounter = 0;
  private snowballs: Snowball[] = [];
  private splashes: SnowSplash[] = [];
  private lastTick: number | null = null;
  private readonly hidden = new Set<string>();
  private readonly botOverrides = new Map<string, boolean>();
  private readonly seenMessageIds = new Map<string, number>();

  private readonly opt: WorldOptions;

  constructor(opt: WorldOptions) {
    this.opt = { ...opt };
  }

  get locationId(): string {
    return this.opt.location.id;
  }

  /**
   * Смена локации «на лету»: все присутствующие появляются у входа новой локации и выбирают точки заново;
   * группы пересобираются по живым связям (с учётом гистерезиса не раньше следующего тика).
   */
  setLocation(loc: Location): void {
    this.opt.location = loc;
    this.groups = new Map();
    this.snowballs = [];
    this.splashes = [];
    this.lastGroupApply = Number.NEGATIVE_INFINITY;
    for (const c of this.chars.values()) {
      c.groupId = null;
      c.manualTarget = null;
      c.manualUntil = 0;
      c.direction = null;
      c.pos = { ...loc.entrance };
      c.idleSpot = { x: 0, y: 0 };
    }
    this.assignGuardPosts();
    for (const c of this.chars.values()) if (!c.leaving && !c.isBot) c.idleSpot = this.pickIdleSpot();
  }

  /** Число персонажей, которые не уходят. */
  get activeCount(): number {
    let n = 0;
    for (const c of this.chars.values()) if (!c.leaving) n++;
    return n;
  }

  /** Есть ли персонаж (в том числе уходящий). */
  has(userId: string): boolean {
    return this.chars.has(userId);
  }

  /** Меняет скин персонажа на сцене (null — вернуть скин по умолчанию). Боты без именного скина остаются роботами. */
  setSkin(userId: string, skin: string | null): void {
    const ch = this.chars.get(userId);
    if (!ch || ch.isBot) return;
    ch.skin = skin ?? defaultSkinFor(userId, this.opt.humanSkins, ch.login);
  }

  /** Обновляет цвет ника персонажа (#rrggbb или null). */
  setColor(userId: string, color: string | null): void {
    const ch = this.chars.get(userId);
    if (!ch) return;
    ch.color = isHexColor(color) ? color : null;
  }

  /** Персонаж на сцене по id или логину (для админ-действий). */
  find(target: { userId: string } | { login: string }): { id: string; login: string; name: string } | null {
    const id = 'userId' in target ? target.userId : this.loginIndex.get(target.login.toLowerCase());
    const c = id === undefined ? undefined : this.chars.get(id);
    return c ? { id: c.id, login: c.login, name: c.name } : null;
  }

  /** Скрытый пользователь не появляется на сцене; если был на ней — исчезает сразу. */
  setHidden(userId: string, hidden: boolean): void {
    if (!hidden) {
      this.hidden.delete(userId);
      return;
    }
    this.hidden.add(userId);
    this.dropCharacter(userId);
  }

  /** Принудительный уход: персонаж идёт к выходу (может вернуться новым сообщением). */
  kick(userId: string): void {
    const c = this.chars.get(userId);
    if (c && !c.leaving) this.startLeaving(c);
  }

  /** Ручная пометка бота (true/false) или снятие пометки (null → по списку из конфига). */
  setBotOverride(userId: string, bot: boolean | null): void {
    if (bot === null) this.botOverrides.delete(userId);
    else this.botOverrides.set(userId, bot);
    const c = this.chars.get(userId);
    if (!c) return;
    c.isBot = this.botOverrides.get(userId) ?? this.opt.botLogins.has(c.login);
    const chosen = this.opt.skinLookup?.(userId);
    const personal = personalSkinFor(c.login);
    c.skin = chosen ?? (bot === true ? this.opt.botSkin : c.isBot ? (personal ?? this.opt.botSkin) : defaultSkinFor(userId, this.opt.humanSkins, c.login));
    if (c.isBot) {
      c.groupId = null;
      removeLinksOf(this.links, userId);
      this.assignGuardPosts();
    } else {
      c.idleSpot = this.pickIdleSpot();
      this.assignGuardPosts();
    }
  }

  groupOf(userId: string): string | null {
    return this.chars.get(userId)?.groupId ?? null;
  }

  groupMembers(): string[][] {
    return [...this.groups.values()].map((g) => [...g.members]);
  }

  /** Обработка сообщения чата: присутствие, облачко, теги. */
  onChat(msg: ChatInput): void {
    if (this.hidden.has(msg.userId)) return;
    if (msg.messageId) {
      const prevTs = this.seenMessageIds.get(msg.messageId);
      if (prevTs !== undefined && msg.now - prevTs < 300_000) return;
      this.seenMessageIds.set(msg.messageId, msg.now);
      if (this.seenMessageIds.size > 500) {
        for (const [id, ts] of this.seenMessageIds) {
          if (msg.now - ts >= 300_000) this.seenMessageIds.delete(id);
          if (this.seenMessageIds.size <= 400) break;
        }
      }
    }
    const login = msg.login.toLowerCase();
    let ch = this.chars.get(msg.userId);
    if (!ch || ch.leaving) {
      if (ch) this.dropCharacter(ch.id);
      ch = this.spawn(msg, login);
    }
    ch.lastSeen = msg.now;
    ch.name = msg.displayName;
    if (isHexColor(msg.color)) ch.color = msg.color;
    if (msg.role !== undefined) ch.role = this.resolveRole(msg.userId, login, msg.role);
    else if (this.isBroadcasterLogin(login)) ch.role = 'broadcaster';
    if (msg.badges !== undefined) ch.badges = msg.badges ? msg.badges.map((b) => ({ id: b.id, version: b.version })) : [];

    const built = buildBubbleDetails(msg.text, msg.emotes ?? [], this.opt.bubbleMaxChars, this.opt.wordEmotes?.());
    const text = built.text;
    const emoteAnim = detectEmoteAnimation(msg.text, built.emoteTokens);
    if (text.length > 0) {
      const durationMs = bubbleDurationMs(text, this.opt.bubble);
      ch.queue.push({ text, emotes: built.emotes, durationMs, emoteAnim });
      while (ch.queue.length > MAX_QUEUE) ch.queue.shift();
      if (!ch.bubble && ch.queue.length === 1 && emoteAnim) {
        this.startEmoteAnim(ch, emoteAnim, durationMs, msg.now);
      }
      const replyName = (msg.replyToName ?? msg.replyToLogin)?.trim();
      const replyParent: ReplyParent | undefined = replyName
        ? {
            ...(msg.replyToId ? { id: msg.replyToId } : {}),
            ...(msg.replyToUserId ? { userId: msg.replyToUserId } : {}),
            name: replyName,
            ...(msg.replyToText ? { text: msg.replyToText.trim().slice(0, 240) } : {}),
          }
        : undefined;
      this.opt.onChatMessage?.({
        id: `cm${++this.chatMsgCounter}`,
        ...(msg.messageId ? { twitchId: msg.messageId } : {}),
        userId: ch.id,
        name: ch.name,
        text,
        ...(built.emotes.length > 0 ? { emotes: built.emotes } : {}),
        ...(ch.color ? { color: ch.color } : {}),
        ...(ch.role ? { role: ch.role } : {}),
        ...(ch.badges.length > 0 ? { badges: ch.badges.map((b) => ({ id: b.id, version: b.version })) } : {}),
        ...(msg.replyToLogin ? { replyTo: msg.replyToLogin.toLowerCase() } : {}),
        ...(replyParent ? { reply: replyParent } : {}),
        ts: msg.now,
      });
    }

    if (!ch.isBot) {
      const targets = resolveTagTargets(
        { authorId: msg.userId, text: msg.text, replyToLogin: msg.replyToLogin ?? null },
        this.loginIndexActive(),
      );
      for (const t of targets) {
        if (!this.chars.get(t)?.isBot) addLink(this.links, msg.userId, t, msg.now, this.opt.tagLinkTtlMs);
      }
    }
  }

  /** Перемещение персонажа кликом по сцене (появляется у входа, если его ещё не было на сцене). */
  moveCharacter(input: MoveInput): void {
    const ch = this.characterForControl(input);
    if (!ch) return;
    ch.direction = null;
    ch.emoteAnim = null;
    ch.lastSeen = input.now;
    ch.name = input.displayName;
    const point = { x: input.x, y: input.y };
    const { bench } = this.opt.location;
    if (bench && pointInRect(point, bench.hitArea)) {
      if (!ch.manualTarget || !bench.seats.includes(ch.manualTarget)) {
        const reserved = new Set([...this.chars.values()].map((c) => c.manualTarget));
        const free = bench.seats.filter((seat) => !reserved.has(seat));
        free.sort((a, b) => Math.abs(a.x - point.x) - Math.abs(b.x - point.x));
        if (!free[0]) return;
        ch.manualTarget = free[0];
      }
    } else {
      ch.manualTarget = clampToWalkable(this.opt.location, point, ch.pos);
    }
    ch.manualUntil = input.now + (this.opt.manualMoveTtlMs ?? 25_000);
  }

  /** Бросок снежка (работает только на зимней локации, дальность ограничена SNOWBALL_MAX_RANGE). */
  throwSnowball(input: { userId: string; login: string; displayName: string; x: number; y: number; now: number }): void {
    if (this.opt.location.id !== 'winter' || this.hidden.has(input.userId)) return;
    const login = input.login.toLowerCase();
    let ch = this.chars.get(input.userId);
    if (!ch || ch.leaving) {
      if (ch) this.dropCharacter(ch.id);
      ch = this.spawn({ userId: input.userId, login, displayName: input.displayName, text: '', now: input.now }, login);
    }
    ch.lastSeen = input.now;
    ch.name = input.displayName;

    let dx = input.x - ch.pos.x;
    let dy = input.y - ch.pos.y;
    const rawDist = Math.hypot(dx, dy);
    if (rawDist < 4) {
      dx = ch.facing === 'l' ? -18 : 18;
      dy = 0;
    } else if (rawDist > SNOWBALL_MAX_RANGE) {
      const k = SNOWBALL_MAX_RANGE / rawDist;
      dx *= k;
      dy *= k;
    }
    if (Math.abs(dx) > 1) ch.facing = dx < 0 ? 'l' : 'r';

    const tx = Math.max(4, Math.min(this.opt.location.width - 4, ch.pos.x + dx));
    const ty = Math.max(4, Math.min(this.opt.location.height - 4, ch.pos.y + dy));
    const dist = Math.hypot(tx - ch.pos.x, ty - ch.pos.y);
    const durationMs = Math.max(240, Math.min(760, Math.round((dist / 240) * 1000)));
    if (this.snowballs.length >= MAX_SNOWBALLS) this.snowballs.shift();
    this.snowballs.push({
      id: `sb${++this.snowballCounter}`,
      fromId: ch.id,
      sx: ch.pos.x,
      sy: ch.pos.y,
      tx,
      ty,
      startAt: input.now,
      durationMs,
      lastCheckU: 0,
    });
  }

  moveCharacterInDirection(input: MoveInput): void {
    const length = Math.hypot(input.x, input.y);
    if (length === 0) {
      const ch = this.chars.get(input.userId);
      if (ch?.direction) this.stopDirection(ch, input.now);
      return;
    }
    const ch = this.characterForControl(input);
    if (!ch) return;
    ch.emoteAnim = null;
    ch.lastSeen = input.now;
    ch.name = input.displayName;
    ch.manualTarget = null;
    ch.direction = { x: input.x / length, y: input.y / length };
    ch.manualUntil = input.now + DIRECTION_TTL_MS;
  }

  playAnimation(input: AnimInput): void {
    const ch = this.characterForControl(input);
    if (!ch) return;
    ch.lastSeen = input.now;
    ch.name = input.displayName;
    if (input.anim === 'idle') {
      ch.emoteAnim = null;
      return;
    }
    this.startEmoteAnim(ch, input.anim, MANUAL_ANIM_MS, input.now);
  }

  private characterForControl(input: ControlInput): Character | null {
    if (this.hidden.has(input.userId)) return null;
    const login = input.login.toLowerCase();
    let ch = this.chars.get(input.userId);
    if (!ch || ch.leaving) {
      if (ch) this.dropCharacter(ch.id);
      ch = this.spawn({ userId: input.userId, login, displayName: input.displayName, text: '', now: input.now }, login);
    }
    return ch;
  }

  private stopDirection(ch: Character, now: number): void {
    ch.direction = null;
    ch.manualTarget = ch.pos;
    ch.manualUntil = now + (this.opt.manualMoveTtlMs ?? 25_000);
  }

  /** Один шаг симуляции. */
  tick(now: number): void {
    const dt = this.lastTick === null ? 0 : Math.min((now - this.lastTick) / 1000, 1);
    this.lastTick = now;

    for (const ch of this.chars.values()) {
      if (!ch.isBot && !ch.leaving && now - ch.lastSeen > this.opt.presenceTtlMs) this.startLeaving(ch);
      if (ch.manualTarget !== null && now >= ch.manualUntil && !this.isSeated(ch)) ch.manualTarget = null;
    }

    pruneLinks(this.links, now);
    this.updateGroups(now);

    for (const ch of [...this.chars.values()]) {
      if (ch.direction && now >= ch.manualUntil) this.stopDirection(ch, now);
      this.move(ch, dt);
      this.updateBubble(ch, now);
      this.updateEmoteAnim(ch, dt, now);
      if (ch.leaving && Math.hypot(ch.pos.x - this.opt.location.exit.x, ch.pos.y - this.opt.location.exit.y) < 2) {
        this.dropCharacter(ch.id);
      }
    }
    this.updateSnowballs(now);
  }

  private updateSnowballs(now: number): void {
    this.splashes = this.splashes.filter((s) => s.endsAt > now);
    if (this.snowballs.length === 0) return;
    const remaining: Snowball[] = [];
    for (const b of this.snowballs) {
      const u = Math.max(0, Math.min(1, (now - b.startAt) / b.durationMs));
      const uStart = Math.max(0.12, b.lastCheckU);
      let hit: { c: Character; x: number; y: number } | null = null;
      if (u >= 0.12 && u >= uStart) {
        const steps = 4;
        for (let s = 1; s <= steps && !hit; s++) {
          const su = uStart + ((u - uStart) * s) / steps;
          const bx = b.sx + (b.tx - b.sx) * su;
          const by = b.sy + (b.ty - b.sy) * su;
          for (const c of this.chars.values()) {
            if (c.id === b.fromId || c.leaving) continue;
            if (Math.hypot(bx - c.pos.x, by - c.pos.y) <= 13) {
              hit = { c, x: bx, y: by };
              break;
            }
          }
        }
      }
      b.lastCheckU = u;
      if (hit) {
        this.splashes.push({ id: `sp${++this.snowballCounter}`, x: hit.x, y: hit.y, hitId: hit.c.id, endsAt: now + 380 });
      } else if (u >= 1) {
        this.splashes.push({ id: `sp${++this.snowballCounter}`, x: b.tx, y: b.ty, endsAt: now + 320 });
      } else {
        remaining.push(b);
      }
    }
    this.snowballs = remaining;
  }

  snapshot(): CharacterView[] {
    return this.snapshotCharacters();
  }

  private snapshotCharacters(): CharacterView[] {
    return [...this.chars.values()]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((c) => {
        const seated = this.isSeated(c);
        const emote = !c.leaving && !c.moving ? (c.emoteAnim?.anim ?? null) : null;
        const a: AnimName = seated ? 'sit' : c.moving ? 'walk' : (emote ?? 'idle');
        const ea = seated && emote ? emote : undefined;
        return {
          id: c.id,
          name: c.name,
          skin: c.skin,
          x: Math.round(c.pos.x * 10) / 10,
          y: Math.round(c.pos.y * 10) / 10,
          f: c.facing,
          a,
          ...(ea ? { ea } : {}),
          g: c.groupId,
          b: c.bubble?.text ?? null,
          ...(c.bubble && c.bubble.emotes.length > 0 ? { be: c.bubble.emotes } : {}),
          ...(c.color ? { c: c.color } : {}),
          ...(c.role ? { role: c.role } : {}),
          ...(c.badges.length > 0 ? { badges: c.badges } : {}),
        };
      });
  }

  snapshotFrame(now = this.lastTick ?? 0): { characters: CharacterView[]; snowballs?: SnowballView[]; splashes?: SnowSplashView[] } {
    const characters = this.snapshotCharacters();
    const snowballs: SnowballView[] = this.snowballs.map((b) => {
      const elapsedMs = Math.max(0, Math.min(b.durationMs, now - b.startAt));
      const u = elapsedMs / b.durationMs;
      const dist = Math.hypot(b.tx - b.sx, b.ty - b.sy);
      const h = 10 + Math.sin(u * Math.PI) * Math.min(28, 8 + dist * 0.11);
      return {
        id: b.id,
        fromId: b.fromId,
        x: Math.round((b.sx + (b.tx - b.sx) * u) * 10) / 10,
        y: Math.round((b.sy + (b.ty - b.sy) * u) * 10) / 10,
        h: Math.round(h * 10) / 10,
        sx: Math.round(b.sx * 10) / 10,
        sy: Math.round(b.sy * 10) / 10,
        tx: Math.round(b.tx * 10) / 10,
        ty: Math.round(b.ty * 10) / 10,
        durationMs: b.durationMs,
        elapsedMs: Math.round(elapsedMs),
      };
    });
    const splashes: SnowSplashView[] = this.splashes
      .filter((s) => s.endsAt > now)
      .map((s) => ({
        id: s.id,
        x: Math.round(s.x * 10) / 10,
        y: Math.round(s.y * 10) / 10,
        ...(s.hitId ? { hitId: s.hitId } : {}),
      }));
    return {
      characters,
      ...(snowballs.length > 0 ? { snowballs } : {}),
      ...(splashes.length > 0 ? { splashes } : {}),
    };
  }

  // ---------------------------------------------------------------- внутреннее

  private loginIndexActive(): Map<string, string> {
    const idx = new Map<string, string>();
    for (const [login, id] of this.loginIndex) {
      const c = this.chars.get(id);
      if (c && !c.leaving) idx.set(login, id);
    }
    return idx;
  }

  private spawn(msg: ChatInput, login: string): Character {
    // Лимит: вытесняем давно молчавшего (уходит к выходу).
    while (this.activeCount >= this.opt.maxCharacters) {
      let oldest: Character | null = null;
      for (const c of this.chars.values()) {
        if (!c.leaving && (oldest === null || c.lastSeen < oldest.lastSeen)) oldest = c;
      }
      if (!oldest) break;
      this.startLeaving(oldest);
    }
    const isBot = this.botOverrides.get(msg.userId) ?? this.opt.botLogins.has(login);
    const chosen = this.opt.skinLookup?.(msg.userId);
    const personal = personalSkinFor(login);
    const ch: Character = {
      id: msg.userId,
      login,
      name: msg.displayName,
      isBot,
      skin: chosen ?? personal ?? (isBot ? this.opt.botSkin : defaultSkinFor(msg.userId, this.opt.humanSkins)),
      color: isHexColor(msg.color) ? msg.color : (this.opt.colorLookup?.(msg.userId) ?? null),
      role: this.resolveRole(msg.userId, login, msg.role),
      badges: (msg.badges ?? this.opt.badgesLookup?.(msg.userId) ?? []).map((b) => ({ id: b.id, version: b.version })),
      pos: { ...this.opt.location.entrance },
      facing: 'r',
      moving: false,
      lastSeen: msg.now,
      leaving: false,
      idleSpot: { x: 0, y: 0 },
      manualTarget: null,
      manualUntil: 0,
      direction: null,
      groupId: null,
      bubble: null,
      queue: [],
      emoteAnim: null,
    };
    this.chars.set(ch.id, ch);
    this.loginIndex.set(login, ch.id);
    if (ch.isBot) {
      this.assignGuardPosts();
    } else {
      ch.idleSpot = this.pickIdleSpot();
    }
    return ch;
  }

  private guardPosts(): Vec2[] {
    const loc = this.opt.location;
    const ent = loc.entrance;
    const ext = loc.exit;
    const candidates: { p: Vec2; anchor: Vec2 }[] = [
      { p: { x: ent.x + 26, y: ent.y - 16 }, anchor: ent },
      { p: { x: ext.x - 26, y: ext.y - 16 }, anchor: ext },
      { p: { x: ent.x + 26, y: ent.y + 18 }, anchor: ent },
      { p: { x: ext.x - 26, y: ext.y + 18 }, anchor: ext },
    ];
    return candidates.map((c) => clampToWalkable(loc, c.p, c.anchor));
  }

  private assignGuardPosts(): void {
    const posts = this.guardPosts();
    const bots = [...this.chars.values()]
      .filter((c) => c.isBot && !c.leaving)
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    bots.forEach((b, i) => {
      b.idleSpot = { ...posts[i % posts.length]! };
    });
  }

  private isBroadcasterLogin(login: string): boolean {
    return Boolean(this.opt.broadcasterLogin && login === this.opt.broadcasterLogin.toLowerCase());
  }

  private resolveRole(userId: string, login: string, explicit?: ChatRole | null): ChatRole | null {
    if (this.isBroadcasterLogin(login)) return 'broadcaster';
    if (explicit !== undefined) return explicit;
    return this.opt.roleLookup?.(userId) ?? null;
  }

  private startLeaving(ch: Character): void {
    ch.leaving = true;
    ch.manualTarget = null;
    ch.manualUntil = 0;
    ch.direction = null;
    ch.groupId = null;
    ch.queue = [];
    ch.emoteAnim = null;
    removeLinksOf(this.links, ch.id);
    for (const g of this.groups.values()) {
      g.members = g.members.filter((m) => m !== ch.id);
      g.slots.delete(ch.id);
    }
    if (ch.isBot) this.assignGuardPosts();
  }

  private dropCharacter(id: string): void {
    const ch = this.chars.get(id);
    if (!ch) return;
    this.chars.delete(id);
    if (this.loginIndex.get(ch.login) === id) this.loginIndex.delete(ch.login);
    removeLinksOf(this.links, id);
    if (ch.isBot) this.assignGuardPosts();
  }

  /** Свободная точка простоя; если все заняты — случайная проходимая точка рядом с одной из них. */
  private pickIdleSpot(): Vec2 {
    const { idleSpots } = this.opt.location;
    const taken = [...this.chars.values()].filter((c) => !c.leaving).map((c) => c.idleSpot);
    const free = idleSpots.filter((s) => !taken.some((t) => t.x === s.x && t.y === s.y));
    if (free.length > 0) return { ...free[Math.floor(this.opt.rng() * free.length)]! };
    for (let i = 0; i < 20; i++) {
      const base = idleSpots[Math.floor(this.opt.rng() * idleSpots.length)]!;
      const p = { x: base.x + (this.opt.rng() - 0.5) * 40, y: base.y + (this.opt.rng() - 0.5) * 24 };
      if (isWalkable(this.opt.location, p)) return p;
    }
    return { ...idleSpots[0]! };
  }

  /** Пересчёт групп с гистерезисом: изменения применяются не чаще groupRebalanceMs. */
  private updateGroups(now: number): void {
    const next = computeGroups(this.links, now, this.opt.maxGroupSize).filter((g) =>
      g.every((id) => {
        const c = this.chars.get(id);
        return c !== undefined && !c.leaving;
      }),
    );
    const current = [...this.groups.values()].map((g) => g.members);
    if (sameGroupSets(current, next)) return;
    if (now - this.lastGroupApply < this.opt.groupRebalanceMs) return;
    this.lastGroupApply = now;

    const prev = new Map([...this.groups].map(([id, g]) => [id, g.members] as const));
    const withIds = assignGroupIds(prev, next, () => `g${++this.groupCounter}`);

    const usedSpots = new Set<string>();
    const newGroups = new Map<string, Group>();
    for (const [id, members] of withIds) {
      const center = this.chooseCenter(id, members, usedSpots);
      const slots = this.assignSlots(members, center);
      newGroups.set(id, { members, center, slots });
    }
    this.groups = newGroups;
    for (const ch of this.chars.values()) ch.groupId = null;
    for (const [id, g] of this.groups) for (const m of g.members) this.chars.get(m)!.groupId = id;
  }

  private chooseCenter(id: string, members: string[], used: Set<string>): Vec2 {
    const { gatherSpots } = this.opt.location;
    const key = (s: Vec2): string => `${s.x},${s.y}`;
    const prevCenter = this.groups.get(id)?.center;
    if (prevCenter && gatherSpots.some((s) => key(s) === key(prevCenter)) && !used.has(key(prevCenter))) {
      used.add(key(prevCenter));
      return prevCenter;
    }
    const pts = members.map((m) => this.chars.get(m)!.pos);
    const centroid = {
      x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
      y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
    };
    const free = gatherSpots
      .filter((s) => !used.has(key(s)))
      .sort((a, b) => Math.hypot(a.x - centroid.x, a.y - centroid.y) - Math.hypot(b.x - centroid.x, b.y - centroid.y));
    if (free[0]) {
      used.add(key(free[0]));
      return { ...free[0] };
    }
    return clampToWalkable(this.opt.location, centroid, this.opt.location.idleSpots[0]!);
  }

  /** Раздаёт слоты по кругу: каждому участнику — ближайший свободный слот. */
  private assignSlots(members: string[], center: Vec2): Map<string, Vec2> {
    const slots = circleSlots(center, members.length).map((s) => clampToWalkable(this.opt.location, s, center));
    const result = new Map<string, Vec2>();
    const free = [...slots];
    for (const m of members) {
      const pos = this.chars.get(m)!.pos;
      let best = 0;
      for (let i = 1; i < free.length; i++) {
        const a = free[i]!;
        const b = free[best]!;
        if (Math.hypot(a.x - pos.x, a.y - pos.y) < Math.hypot(b.x - pos.x, b.y - pos.y)) best = i;
      }
      result.set(m, free.splice(best, 1)[0]!);
    }
    return result;
  }

  private isSeated(ch: Character): boolean {
    const target = ch.manualTarget;
    return target !== null && this.opt.location.bench?.seats.includes(target) === true &&
      Math.hypot(ch.pos.x - target.x, ch.pos.y - target.y) < 0.001;
  }

  private targetOf(ch: Character): Vec2 {
    if (ch.leaving) return this.opt.location.exit;
    if (ch.manualTarget !== null) return ch.manualTarget;
    if (ch.groupId) {
      const slot = this.groups.get(ch.groupId)?.slots.get(ch.id);
      if (slot) return slot;
    }
    return ch.idleSpot;
  }

  private move(ch: Character, dt: number): void {
    const distance = this.opt.walkSpeed * dt;
    const res = ch.direction
      ? stepInDirection(this.opt.location, ch.pos, ch.direction, distance)
      : stepToward(this.opt.location, ch.pos, this.targetOf(ch), distance);
    const dx = res.pos.x - ch.pos.x;
    ch.pos = res.pos;
    ch.moving = res.moved && dt > 0;
    if (ch.moving && Math.abs(dx) > 1e-3) {
      ch.facing = dx < 0 ? 'l' : 'r';
    } else if (ch.direction) {
      if (ch.direction.x !== 0) ch.facing = ch.direction.x < 0 ? 'l' : 'r';
    } else if (!ch.moving && ch.isBot) {
      // Бот-стражник на входе/выходе поворачивается к проходящим мимо чатерам или смотрит наружу.
      let nearest: Character | null = null;
      let bestD = 64;
      for (const other of this.chars.values()) {
        if (other.id === ch.id || other.isBot) continue;
        const d = Math.hypot(other.pos.x - ch.pos.x, other.pos.y - ch.pos.y);
        if (d < bestD) {
          bestD = d;
          nearest = other;
        }
      }
      if (nearest && Math.abs(nearest.pos.x - ch.pos.x) > 1) {
        ch.facing = nearest.pos.x < ch.pos.x ? 'l' : 'r';
      } else {
        const dEnt = Math.hypot(ch.pos.x - this.opt.location.entrance.x, ch.pos.y - this.opt.location.entrance.y);
        const dExt = Math.hypot(ch.pos.x - this.opt.location.exit.x, ch.pos.y - this.opt.location.exit.y);
        ch.facing = dEnt <= dExt ? 'l' : 'r';
      }
    } else if (!ch.moving && ch.groupId && ch.manualTarget === null) {
      // Стоим в круге — смотрим в центр.
      const c = this.groups.get(ch.groupId)?.center;
      if (c && Math.abs(c.x - ch.pos.x) > 1) ch.facing = c.x < ch.pos.x ? 'l' : 'r';
    }
  }

  private startEmoteAnim(ch: Character, anim: AnimName, durationMs: number, now: number): void {
    const playMs = Math.max(EMOTE_ANIM_MIN_MS, durationMs);
    ch.emoteAnim = {
      anim,
      remainingMs: playMs,
      maxAt: now + Math.max(EMOTE_ANIM_MAX_WAIT_MS, playMs * 2),
    };
  }

  private updateEmoteAnim(ch: Character, dt: number, now: number): void {
    if (!ch.emoteAnim) return;
    if (ch.leaving || now >= ch.emoteAnim.maxAt) {
      ch.emoteAnim = null;
      return;
    }
    if (!ch.moving) {
      ch.emoteAnim.remainingMs -= dt * 1000;
      if (ch.emoteAnim.remainingMs <= 0) ch.emoteAnim = null;
    }
  }

  private updateBubble(ch: Character, now: number): void {
    if (ch.bubble && now >= ch.bubble.endsAt) ch.bubble = null;
    if (!ch.bubble && ch.queue.length > 0) {
      const b = ch.queue.shift()!;
      ch.bubble = { text: b.text, emotes: b.emotes, endsAt: now + b.durationMs };
      if (b.emoteAnim) this.startEmoteAnim(ch, b.emoteAnim, b.durationMs, now);
    }
  }
}
