import {
  BEER_TOAST_MS,
  BEER_TOAST_RANGE,
  CHARACTER_MAX_HP,
  HP_REGEN_DELAY_MS,
  HP_REGEN_PER_SEC,
  KNOCKOUT_DURATION_MS,
  KNOCKOUT_REVIVE_HP,
  SNOWBALL_DAMAGE,
  SWORD_COOLDOWN_MS,
  SWORD_DAMAGE,
  SWORD_MAX_RANGE,
  defaultSkinFor,
  detectEmoteAnimation,
  isHexColor,
  isWalkable,
  pointInRect,
  personalSkinFor,
  type AnimName,
  SLED_RIDE_RANGE,
  type SledAction,
  type BeerAction,
  type BeerView,
  type BubbleEmote,
  type CharacterView,
  type ChatBadge,
  type ChatHistoryItem,
  type ChatRole,
  type Facing,
  type Location,
  type ManualAnimName,
  type ReplyParent,
  type SnapshotMessage,
  type SwordSlashView,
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
import { clampToWalkable, hasLineOfSight, stepInDirection, stepToward } from './movement.js';
import { SnowballSim } from './snowballs.js';
import { resolveTagTargets } from './tags.js';

const SNOWMAN_STRIKE_DAMAGE = 34;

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
  isBlacklisted?: (ownerId: string, target: { id: string; login?: string; name: string }) => boolean;
  /** Именной скин по логину Twitch (динамический каталог); если не задан — PERSONAL_SKINS. */
  personalSkinLookup?: (login?: string | null) => string | null;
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

const ROPE_LENGTH = 42;

interface Sled extends Vec2 {
  riderId: string | null;
  velocity: Vec2;
}

interface BeerToast {
  startedAt: number;
  firstId: string;
  otherId: string;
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
  autoMoveAfter: number;
  direction: Vec2 | null;
  groupId: string | null;
  bubble: { text: string; emotes: BubbleEmote[]; endsAt: number } | null;
  queue: Bubble[];
  sled?: Sled;
  riding: string | null;
  beer: { toast: BeerToast | null } | null;
  emoteAnim: { anim: AnimName; remainingMs: number; maxAt: number } | null;
  hp: number;
  lastDamageAt: number;
  koUntil: number | null;
}

interface Group {
  members: string[];
  center: Vec2;
  slots: Map<string, Vec2>;
}

const MAX_QUEUE = 3;
const EMOTE_ANIM_MIN_MS = 3500;
const EMOTE_ANIM_MAX_WAIT_MS = 12_000;
const MANUAL_ANIM_MS = 8000;
const ACTION_AUTO_MOVE_PAUSE_MS = 30_000;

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
  private swordCounter = 0;
  private readonly snowballSim: SnowballSim;
  private swordSlashes: Array<SwordSlashView & { endsAt: number }> = [];
  private readonly swordCooldowns = new Map<string, number>();
  private lastTick: number | null = null;
  private readonly hidden = new Set<string>();
  private readonly botOverrides = new Map<string, boolean>();
  private readonly seenMessageIds = new Map<string, number>();

  private readonly opt: WorldOptions;

  constructor(opt: WorldOptions) {
    this.opt = { ...opt };
    this.snowballSim = new SnowballSim(opt.location.snowmen ?? opt.location.snowman);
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
    this.snowballSim.clear(loc.snowmen ?? loc.snowman);
    this.swordSlashes = [];
    this.swordCooldowns.clear();
    this.lastGroupApply = Number.NEGATIVE_INFINITY;
    for (const c of this.chars.values()) {
      c.groupId = null;
      c.manualTarget = null;
      c.manualUntil = 0;
      c.autoMoveAfter = 0;
      c.direction = null;
      c.sled = undefined;
      c.riding = null;
      c.beer = null;
      c.emoteAnim = null;
      c.hp = CHARACTER_MAX_HP;
      c.lastDamageAt = Number.NEGATIVE_INFINITY;
      c.koUntil = null;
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

  private lookupPersonalSkin(login: string): string | null {
    return this.opt.personalSkinLookup ? this.opt.personalSkinLookup(login) : personalSkinFor(login);
  }

  /** Обновляет пул скинов и именные привязки без перезапуска; при удалении скина сбрасывает затронутых персонажей. */
  updateSkinConfig(next: {
    humanSkins: readonly string[];
    botSkin: string;
    personalSkinLookup?: (login?: string | null) => string | null;
    deletedSkinId?: string;
  }): void {
    this.opt.humanSkins = next.humanSkins;
    this.opt.botSkin = next.botSkin;
    if (next.personalSkinLookup) this.opt.personalSkinLookup = next.personalSkinLookup;
    for (const ch of this.chars.values()) {
      const chosen = this.opt.skinLookup?.(ch.id);
      if (chosen && chosen !== next.deletedSkinId) continue;
      const personal = this.lookupPersonalSkin(ch.login);
      ch.skin = ch.isBot
        ? (personal ?? this.opt.botSkin)
        : (personal ?? defaultSkinFor(ch.id, this.opt.humanSkins));
    }
  }

  /** Меняет скин персонажа на сцене (null — вернуть скин по умолчанию). Боты без именного скина остаются роботами. */
  setSkin(userId: string, skin: string | null): void {
    const ch = this.chars.get(userId);
    if (!ch || ch.isBot) return;
    ch.skin = skin ?? this.lookupPersonalSkin(ch.login) ?? defaultSkinFor(userId, this.opt.humanSkins);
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
    const personal = this.lookupPersonalSkin(c.login);
    c.skin = chosen ?? (bot === true ? this.opt.botSkin : c.isBot ? (personal ?? this.opt.botSkin) : (personal ?? defaultSkinFor(userId, this.opt.humanSkins)));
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
      if (!ch.bubble && ch.queue.length === 1 && emoteAnim && ch.koUntil === null) {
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
        if (!this.chars.get(t)?.isBot && this.canInteract(msg.userId, t)) addLink(this.links, msg.userId, t, msg.now, this.opt.tagLinkTtlMs);
      }
    }
  }

  /** Перемещение персонажа кликом по сцене (появляется у входа, если его ещё не было на сцене). */
  moveCharacter(input: MoveInput): void {
    const ch = this.characterForControl(input);
    if (!ch || ch.beer?.toast || ch.koUntil !== null) return;
    this.dismount(ch);
    ch.direction = null;
    ch.emoteAnim = null;
    ch.lastSeen = input.now;
    ch.name = input.displayName;
    const point = { x: input.x, y: input.y };
    const benches = this.opt.location.benches ?? (this.opt.location.bench ? [this.opt.location.bench] : []);
    const matchedBench = benches.find((b) => pointInRect(point, b.hitArea));
    if (matchedBench) {
      const samePoint = (a: Vec2, b: Vec2): boolean => Math.hypot(a.x - b.x, a.y - b.y) < 0.001;
      const alreadyOnMatchedBench =
        ch.manualTarget !== null && matchedBench.seats.some((s) => samePoint(s, ch.manualTarget!));
      if (!alreadyOnMatchedBench) {
        const reserved = [...this.chars.values()]
          .map((c) => c.manualTarget)
          .filter((t): t is Vec2 => t !== null);
        const free = matchedBench.seats.filter((seat) => !reserved.some((r) => samePoint(seat, r)));
        free.sort((a, b) => Math.abs(a.x - point.x) - Math.abs(b.x - point.x));
        if (!free[0]) return;
        ch.manualTarget = { ...free[0] };
      }
    } else {
      ch.manualTarget = clampToWalkable(this.opt.location, point, ch.pos);
    }
    ch.manualUntil = input.now + (this.opt.manualMoveTtlMs ?? 25_000);
  }

  /** Бросок снежка (работает, если на сцене включены снежки, дальность ограничена SNOWBALL_MAX_RANGE). */
  throwSnowball(input: { userId: string; login: string; displayName: string; x: number; y: number; now: number }): void {
    const snowEnabled = this.opt.location.enableSnowballs ?? (this.opt.location.id === 'winter');
    if (!snowEnabled) return;
    const ch = this.characterForControl(input);
    if (!ch || ch.beer?.toast || ch.koUntil !== null) return;
    if (ch.emoteAnim?.anim === 'sleepLie') ch.emoteAnim = null;
    ch.lastSeen = input.now;
    ch.name = input.displayName;
    this.pauseAutoMovement(ch, input.now);
    ch.facing = this.snowballSim.throwFrom(
      ch.id,
      ch.pos.x,
      ch.pos.y,
      ch.facing,
      input.x,
      input.y,
      this.opt.location.width,
      this.opt.location.height,
      input.now,
    );
  }

  /** Проверяет, имеет ли пользователь роль модератора для удара мечом. */
  canUseSword(userId: string): boolean {
    const ch = this.chars.get(userId);
    if (ch) return ch.role === 'mod';
    return this.opt.roleLookup?.(userId) === 'mod';
  }

  /** Удар мечом модератора по ближайшему персонажу в зоне поражения (снимает 100% HP). */
  swingSword(input: { userId: string; login: string; displayName: string; x: number; y: number; now: number }): void {
    const ch = this.characterForControl(input);
    if (!ch || ch.leaving || ch.beer?.toast || ch.koUntil !== null) return;
    if (ch.role !== 'mod' && this.opt.roleLookup?.(ch.id) !== 'mod') return;
    if (ch.role !== 'mod') ch.role = 'mod';

    const lastSwing = this.swordCooldowns.get(ch.id);
    if (lastSwing !== undefined && input.now - lastSwing < SWORD_COOLDOWN_MS - 80) return;
    this.swordCooldowns.set(ch.id, input.now);

    if (ch.beer && !ch.beer.toast) ch.beer = null;
    if (ch.emoteAnim?.anim === 'sleepLie') ch.emoteAnim = null;
    ch.lastSeen = input.now;
    ch.name = input.displayName;
    this.pauseAutoMovement(ch, input.now);

    let dx = input.x - ch.pos.x;
    let dy = input.y - ch.pos.y;
    const rawDist = Math.hypot(dx, dy);
    if (rawDist < 1e-3) {
      dx = ch.facing === 'l' ? -1 : 1;
      dy = 0;
    } else {
      dx /= rawDist;
      dy /= rawDist;
    }
    if (Math.abs(input.x - ch.pos.x) > 1) {
      ch.facing = input.x < ch.pos.x ? 'l' : 'r';
    }

    let bestTarget: Character | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const c of this.chars.values()) {
      if (c.id === ch.id || c.leaving || c.koUntil !== null) continue;
      if (!this.canInteract(ch.id, c.id)) continue;
      const distFromMod = Math.hypot(c.pos.x - ch.pos.x, c.pos.y - ch.pos.y);
      if (distFromMod > SWORD_MAX_RANGE) continue;
      if (distFromMod > 16) {
        const dot = ((c.pos.x - ch.pos.x) * dx + (c.pos.y - ch.pos.y) * dy) / distFromMod;
        if (dot < 0.1) continue;
      }
      if (!hasLineOfSight(this.opt.location, ch.pos, c.pos)) continue;
      const clickDist = Math.hypot(c.pos.x - input.x, c.pos.y - input.y);
      if (clickDist < bestScore) {
        bestScore = clickDist;
        bestTarget = c;
      }
    }

    if (bestTarget) {
      this.applyDamage(bestTarget.id, SWORD_DAMAGE, input.now);
    }

    this.swordSlashes.push({
      id: `sw${++this.swordCounter}`,
      fromId: ch.id,
      x: Math.round(ch.pos.x * 10) / 10,
      y: Math.round(ch.pos.y * 10) / 10,
      f: ch.facing,
      ...(bestTarget
        ? {
            hitId: bestTarget.id,
            hx: Math.round(bestTarget.pos.x * 10) / 10,
            hy: Math.round(bestTarget.pos.y * 10) / 10,
          }
        : {}),
      endsAt: input.now + 400,
    });
    if (this.swordSlashes.length > 30) this.swordSlashes.shift();
  }

  moveCharacterInDirection(input: MoveInput): void {
    const length = Math.hypot(input.x, input.y);
    if (length === 0) {
      const ch = this.chars.get(input.userId);
      if (ch?.direction && ch.koUntil === null) this.stopDirection(ch, input.now);
      return;
    }
    const ch = this.characterForControl(input);
    if (!ch || ch.beer?.toast || ch.koUntil !== null) return;
    ch.emoteAnim = null;
    ch.lastSeen = input.now;
    ch.name = input.displayName;
    this.dismount(ch);
    ch.manualTarget = null;
    ch.direction = { x: input.x / length, y: input.y / length };
    ch.manualUntil = input.now + DIRECTION_TTL_MS;
  }

  playAnimation(input: AnimInput): void {
    const ch = this.characterForControl(input);
    if (!ch || ch.beer?.toast || ch.koUntil !== null) return;
    ch.lastSeen = input.now;
    ch.name = input.displayName;
    const animationDuration = input.anim === 'idle' ? 0 : MANUAL_ANIM_MS;
    this.pauseAutoMovement(ch, input.now + animationDuration);
    if (input.anim === 'idle') {
      ch.emoteAnim = null;
      return;
    }
    this.startEmoteAnim(ch, input.anim, MANUAL_ANIM_MS, input.now);
  }

  useSled(input: ControlInput, action: SledAction): void {
    const ch = action.kind === 'toggle' ? this.characterForControl(input) : this.chars.get(input.userId);
    if (!ch || ch.leaving || ch.koUntil !== null || ch.beer?.toast) return;
    if (action.kind === 'toggle') {
      if (ch.sled) {
        this.removeSled(ch);
      } else {
        this.dismount(ch);
        const pos = this.sledPosition(ch, ch.facing === 'l' ? ROPE_LENGTH : -ROPE_LENGTH, 0);
        ch.sled = { ...pos, riderId: null, velocity: { x: 0, y: 0 } };
      }
    } else {
      const owner = this.chars.get(action.ownerId);
      const sled = owner?.sled;
      if (!owner || !sled || sled.riderId || owner === ch || ch.sled || ch.riding ||
        !this.canInteract(ch.id, owner.id) || !hasLineOfSight(this.opt.location, ch.pos, sled) ||
        Math.hypot(ch.pos.x - sled.x, ch.pos.y - sled.y) > SLED_RIDE_RANGE) return;
      sled.riderId = ch.id;
      ch.riding = owner.id;
      ch.direction = null;
      ch.manualTarget = null;
      ch.emoteAnim = null;
      ch.moving = false;
      this.syncRider(owner);
    }
    ch.lastSeen = input.now;
    this.pauseAutoMovement(ch, input.now);
  }

  private dismount(ch: Character): void {
    if (!ch.riding) return;
    const sled = this.chars.get(ch.riding)?.sled;
    if (sled) sled.riderId = null;
    ch.riding = null;
    this.pauseAutoMovement(ch, this.lastTick ?? ch.lastSeen);
  }

  private removeSled(owner: Character): void {
    const rider = this.chars.get(owner.sled?.riderId ?? '');
    if (rider) this.dismount(rider);
    owner.sled = undefined;
  }

  private sledPosition(owner: Character, dx: number, dy: number): Vec2 {
    const loc = this.opt.location;
    const pos = clampToWalkable(loc, { x: owner.pos.x + dx, y: owner.pos.y + dy }, owner.pos);
    return hasLineOfSight(loc, owner.pos, pos) ? pos : owner.pos;
  }

  private pullSled(sled: Sled, from: Vec2, to: Vec2, dt: number): void {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const speed = Math.hypot(dx, dy) / dt;
    const steps = Math.ceil(dt / 0.02);
    const step = dt / steps;
    const loc = this.opt.location;
    for (let i = 1; i <= steps; i++) {
      const anchor = { x: from.x + dx * i / steps, y: from.y + dy * i / steps };
      // При ослаблении верёвки санки ещё немного скользят по инерции.
      const drag = Math.exp(-10 * step);
      const glide = speed > 0 ? 0 : (1 - drag) / 10;
      let x = sled.x + sled.velocity.x * glide - anchor.x;
      let y = sled.y + sled.velocity.y * glide - anchor.y;
      let radius = Math.hypot(x, y);
      if (speed > 0) {
        // На развороте обходим персонажа по дуге, постепенно выбирая слабину.
        const angle = Math.atan2(y, x);
        const target = Math.atan2(-dy, -dx);
        const turn = Math.atan2(Math.sin(target - angle), Math.cos(target - angle));
        const limit = 4 * step;
        const nextAngle = angle + Math.max(-limit, Math.min(limit, turn));
        radius = Math.max(radius, ROPE_LENGTH - 9);
        x = Math.cos(nextAngle) * radius;
        y = Math.sin(nextAngle) * radius;
      }
      const scale = ROPE_LENGTH / Math.max(radius, ROPE_LENGTH);
      const next = clampToWalkable(loc, { x: anchor.x + x * scale, y: anchor.y + y * scale }, anchor);
      const pos = hasLineOfSight(loc, anchor, next) ? next : anchor;
      if (speed > 0) {
        sled.velocity.x = dx / dt;
        sled.velocity.y = dy / dt;
      } else {
        sled.velocity.x *= drag;
        sled.velocity.y *= drag;
      }
      sled.x = pos.x;
      sled.y = pos.y;
    }
  }

  private syncRider(owner: Character): void {
    const sled = owner.sled;
    if (!sled) return;
    if (!sled.riderId) return;
    const rider = this.chars.get(sled.riderId);
    if (!rider || !this.canInteract(owner.id, rider.id)) {
      if (rider) this.dismount(rider);
      sled.riderId = null;
      return;
    }
    rider.pos = { x: sled.x, y: sled.y };
    rider.facing = owner.facing;
  }

  useBeer(input: ControlInput, action: BeerAction): void {
    if (action.kind === 'hold') {
      const ch = action.hold ? this.characterForControl(input) : this.chars.get(input.userId);
      if (!ch || ch.leaving || ch.beer?.toast || ch.koUntil !== null) return;
      ch.beer = action.hold ? { toast: null } : null;
      this.pauseAutoMovement(ch, input.now);
      ch.lastSeen = input.now;
      return;
    }

    const first = this.chars.get(input.userId);
    const other = this.chars.get(action.targetId);
    if (!first?.beer || !other?.beer || first === other || first.leaving || other.leaving ||
      first.koUntil !== null || other.koUntil !== null ||
      first.riding || other.riding || first.beer.toast || other.beer.toast || !this.canInteract(first.id, other.id) ||
      Math.hypot(first.pos.x - other.pos.x, first.pos.y - other.pos.y) > BEER_TOAST_RANGE) return;

    const firstIsLeft = first.pos.x <= other.pos.x;
    const left = firstIsLeft ? first : other;
    const right = firstIsLeft ? other : first;
    const center = { x: (left.pos.x + right.pos.x) / 2, y: (left.pos.y + right.pos.y) / 2 };
    const loc = this.opt.location;
    for (const dy of [0, 6, -6]) {
      const l = { x: center.x - 13, y: center.y + dy };
      const r = { x: center.x + 13, y: center.y + dy };
      if (!hasLineOfSight(loc, left.pos, l) || !hasLineOfSight(loc, right.pos, r) ||
        !hasLineOfSight(loc, l, r)) continue;
      const toast: BeerToast = { startedAt: input.now, firstId: first.id, otherId: other.id };
      this.startToast(left, l, 'r', toast);
      this.startToast(right, r, 'l', toast);
      return;
    }
  }

  private canInteract(first: string, second: string): boolean {
    const blocked = this.opt.isBlacklisted;
    if (!blocked) return true;
    const a = this.chars.get(first);
    const b = this.chars.get(second);
    return !blocked(first, b ?? { id: second, name: '' }) && !blocked(second, a ?? { id: first, name: '' });
  }

  private startToast(ch: Character, pos: Vec2, facing: Facing, toast: BeerToast): void {
    ch.beer = { toast };
    ch.pos = pos;
    ch.manualTarget = pos;
    ch.manualUntil = toast.startedAt + BEER_TOAST_MS + (this.opt.manualMoveTtlMs ?? 25_000);
    ch.direction = null;
    ch.moving = false;
    ch.facing = facing;
    ch.emoteAnim = null;
    ch.lastSeen = toast.startedAt;
    this.pauseAutoMovement(ch, toast.startedAt + BEER_TOAST_MS);
  }

  private clearBeer(ch: Character): void {
    const toast = ch.beer?.toast;
    if (toast) {
      const partner = this.chars.get(ch.id === toast.firstId ? toast.otherId : toast.firstId);
      if (partner?.beer?.toast === toast) partner.beer = { toast: null };
    }
    ch.beer = null;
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
      const toast = ch.beer?.toast;
      if (toast && !this.canInteract(toast.firstId, toast.otherId)) ch.beer = { toast: null };
      else if (toast && now - toast.startedAt >= BEER_TOAST_MS) ch.beer = null;
      if (ch.koUntil !== null) {
        if (now >= ch.koUntil) {
          ch.koUntil = null;
          ch.hp = KNOCKOUT_REVIVE_HP;
        } else {
          ch.hp = 0;
        }
      } else if (!ch.leaving && ch.hp < CHARACTER_MAX_HP && dt > 0) {
        const regenMs = Math.min(dt * 1000, now - (ch.lastDamageAt + HP_REGEN_DELAY_MS));
        if (regenMs > 0) {
          ch.hp = Math.min(CHARACTER_MAX_HP, ch.hp + HP_REGEN_PER_SEC * (regenMs / 1000));
        }
      }
    }

    for (const ch of this.chars.values()) {
      if (!ch.isBot && !ch.leaving && now - ch.lastSeen > this.opt.presenceTtlMs) this.startLeaving(ch);
      if (ch.manualTarget !== null && now >= ch.manualUntil && !this.isSeated(ch)) ch.manualTarget = null;
    }

    pruneLinks(this.links, now, (a, b) => this.canInteract(a, b));
    this.updateGroups(now);

    for (const ch of [...this.chars.values()]) {
      if (ch.direction && now >= ch.manualUntil) this.stopDirection(ch, now);
      if (ch.koUntil !== null) {
        ch.moving = false;
      } else if (!ch.beer?.toast && !ch.riding) {
        this.move(ch, dt, now);
      }
      this.updateBubble(ch, now);
      this.updateEmoteAnim(ch, dt, now);
      if (ch.leaving && Math.hypot(ch.pos.x - this.opt.location.exit.x, ch.pos.y - this.opt.location.exit.y) < 2) {
        this.dropCharacter(ch.id);
      }
    }
    for (const owner of this.chars.values()) this.syncRider(owner);
    const snowballTargets = [...this.chars.values()].map((c) => ({
      id: c.id,
      pos: c.pos,
      leaving: c.leaving,
      ko: c.koUntil !== null,
    }));
    this.swordSlashes = this.swordSlashes.filter((s) => s.endsAt > now);
    this.snowballSim.update(
      now,
      snowballTargets,
      (hitId) => this.applyDamage(hitId, SNOWBALL_DAMAGE, now),
      (fromId, targetId) => this.canInteract(fromId, targetId),
      { location: this.opt.location, dt, walkSpeed: this.opt.walkSpeed,
        onStrike: (targetId) => this.applyDamage(targetId, SNOWMAN_STRIKE_DAMAGE, now) },
    );
  }

  private applyDamage(userId: string, damage: number, now: number): void {
    const ch = this.chars.get(userId);
    if (!ch || ch.leaving || ch.koUntil !== null) return;
    ch.lastDamageAt = now;
    ch.hp = Math.max(0, ch.hp - damage);
    if (ch.hp <= 0) {
      ch.hp = 0;
      ch.koUntil = now + KNOCKOUT_DURATION_MS;
      ch.moving = false;
      ch.direction = null;
      ch.manualTarget = null;
      ch.manualUntil = 0;
      ch.emoteAnim = null;
      this.removeSled(ch);
      this.dismount(ch);
      this.clearBeer(ch);
    }
  }

  snapshot(): CharacterView[] {
    return this.snapshotCharacters();
  }

  private snapshotCharacters(now = this.lastTick ?? 0): CharacterView[] {
    return [...this.chars.values()]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((c) => {
        const ko = c.koUntil !== null;
        const seated = !ko && (c.riding !== null || this.isSeated(c));
        const emote = !ko && !c.leaving && !c.moving && !c.beer?.toast ? (c.emoteAnim?.anim ?? null) : null;
        const toast = ko ? undefined : c.beer?.toast;
        const beer: BeerView | undefined = ko
          ? undefined
          : toast
            ? { startedAt: toast.startedAt, elapsedMs: Math.max(0, now - toast.startedAt), spark: toast.firstId === c.id }
            : c.beer
              ? 'held'
              : undefined;
        const a: AnimName = ko ? 'idle' : seated ? 'sit' : c.moving ? 'walk' : (emote ?? 'idle');
        const ea = seated && emote ? emote : undefined;
        const hp = ko ? 0 : Math.round(c.hp * 10) / 10;
        return {
          id: c.id,
          name: c.name,
          skin: c.skin,
          x: Math.round(c.pos.x * 10) / 10,
          y: Math.round(c.pos.y * 10) / 10,
          f: c.facing,
          a,
          hp,
          ...(ko ? { ko: true } : {}),
          ...(ea ? { ea } : {}),
          ...(c.sled ? { sled: {
            x: Math.round(c.sled.x * 10) / 10,
            y: Math.round(c.sled.y * 10) / 10,
            riderId: c.sled.riderId,
          } } : {}),
          ...(beer ? { beer } : {}),
          g: c.groupId,
          b: c.bubble?.text ?? null,
          ...(c.bubble && c.bubble.emotes.length > 0 ? { be: c.bubble.emotes } : {}),
          ...(c.color ? { c: c.color } : {}),
          ...(c.role ? { role: c.role } : {}),
          ...(c.badges.length > 0 ? { badges: c.badges } : {}),
        };
      });
  }

  snapshotFrame(now = this.lastTick ?? 0): Pick<SnapshotMessage, 'characters' | 'snowballs' | 'splashes' | 'swordSlashes' | 'snowman' | 'snowmen'> {
    const swordSlashes = this.swordSlashes
      .filter((s) => s.endsAt > now)
      .map(({ endsAt: _, ...view }) => view);
    return {
      characters: this.snapshotCharacters(now),
      ...this.snowballSim.snapshot(now),
      ...(swordSlashes.length > 0 ? { swordSlashes } : {}),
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
    const personal = this.lookupPersonalSkin(login);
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
      autoMoveAfter: 0,
      direction: null,
      groupId: null,
      bubble: null,
      queue: [],
      sled: undefined,
      riding: null,
      beer: null,
      emoteAnim: null,
      hp: CHARACTER_MAX_HP,
      lastDamageAt: Number.NEGATIVE_INFINITY,
      koUntil: null,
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
    this.removeSled(ch);
    this.dismount(ch);
    this.clearBeer(ch);
    ch.leaving = true;
    ch.koUntil = null;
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
    this.removeSled(ch);
    this.dismount(ch);
    this.clearBeer(ch);
    this.swordCooldowns.delete(id);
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
    if (target === null) return false;
    const benches = this.opt.location.benches ?? (this.opt.location.bench ? [this.opt.location.bench] : []);
    const isSeat = benches.some((b) => b.seats.some((s) => Math.hypot(s.x - target.x, s.y - target.y) < 0.001));
    return isSeat && Math.hypot(ch.pos.x - target.x, ch.pos.y - target.y) < 0.001;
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

  private pauseAutoMovement(ch: Character, actionEndsAt: number): void {
    ch.autoMoveAfter = Math.max(ch.autoMoveAfter, actionEndsAt + ACTION_AUTO_MOVE_PAUSE_MS);
  }

  private move(ch: Character, dt: number, now: number): void {
    if (!ch.leaving && !ch.direction && ch.manualTarget === null && now < ch.autoMoveAfter) {
      if (ch.sled && dt > 0) this.pullSled(ch.sled, ch.pos, ch.pos, dt);
      ch.moving = false;
      return;
    }
    const distance = this.opt.walkSpeed * dt;
    const res = ch.direction
      ? stepInDirection(this.opt.location, ch.pos, ch.direction, distance)
      : stepToward(this.opt.location, ch.pos, this.targetOf(ch), distance);
    const dx = res.pos.x - ch.pos.x;
    if (ch.sled && dt > 0) this.pullSled(ch.sled, ch.pos, res.pos, dt);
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
      if (b.emoteAnim && ch.koUntil === null) this.startEmoteAnim(ch, b.emoteAnim, b.durationMs, now);
    }
  }
}
