import {
  defaultSkinFor,
  isHexColor,
  isWalkable,
  personalSkinFor,
  type BubbleEmote,
  type CharacterView,
  type ChatRole,
  type Facing,
  type Location,
  type Vec2,
} from '@chatscene/shared';
import { bubbleDurationMs, buildBubble, type BubbleDurationConfig, type EmoteRange } from './bubbles.js';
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
import { clampToWalkable, stepToward } from './movement.js';
import { resolveTagTargets } from './tags.js';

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
  /** Логин стримера (канала), чтобы распознавать его даже при входе с сайта. */
  broadcasterLogin?: string;
}

export interface ChatInput {
  userId: string;
  login: string;
  displayName: string;
  text: string;
  replyToLogin?: string | null;
  /** Эмоуты Twitch из IRC-тегов (позиции в кодпоинтах, end включительно). */
  emotes?: readonly EmoteRange[];
  /** Цвет ника с Twitch (#rrggbb), если задан. */
  color?: string | null;
  /** Роль пользователя на канале (стример, модератор, VIP). */
  role?: ChatRole | null;
  now: number;
}

interface Bubble {
  text: string;
  emotes: BubbleEmote[];
  durationMs: number;
}

interface Character {
  id: string;
  login: string;
  name: string;
  isBot: boolean;
  skin: string;
  color: string | null;
  role: ChatRole | null;
  pos: Vec2;
  facing: Facing;
  moving: boolean;
  lastSeen: number;
  leaving: boolean;
  idleSpot: Vec2;
  manualTarget: Vec2 | null;
  manualUntil: number;
  groupId: string | null;
  bubble: { text: string; emotes: BubbleEmote[]; endsAt: number } | null;
  queue: Bubble[];
}

interface Group {
  members: string[];
  center: Vec2;
  slots: Map<string, Vec2>;
}

const MAX_QUEUE = 3;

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
  private lastTick: number | null = null;
  private readonly hidden = new Set<string>();
  private readonly botOverrides = new Map<string, boolean>();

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
    this.lastGroupApply = Number.NEGATIVE_INFINITY;
    for (const c of this.chars.values()) {
      c.groupId = null;
      c.manualTarget = null;
      c.manualUntil = 0;
      c.pos = { ...loc.entrance };
      c.idleSpot = { x: 0, y: 0 };
    }
    for (const c of this.chars.values()) if (!c.leaving) c.idleSpot = this.pickIdleSpot();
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

    const built = buildBubble(msg.text, msg.emotes ?? [], this.opt.bubbleMaxChars, this.opt.wordEmotes?.());
    const text = built.text;
    if (text.length > 0) {
      ch.queue.push({ text, emotes: built.emotes, durationMs: bubbleDurationMs(text, this.opt.bubble) });
      while (ch.queue.length > MAX_QUEUE) ch.queue.shift();
    }

    const targets = resolveTagTargets(
      { authorId: msg.userId, text: msg.text, replyToLogin: msg.replyToLogin ?? null },
      this.loginIndexActive(),
    );
    for (const t of targets) addLink(this.links, msg.userId, t, msg.now, this.opt.tagLinkTtlMs);
  }

  /** Перемещение персонажа кликом по сцене (появляется у входа, если его ещё не было на сцене). */
  moveCharacter(input: { userId: string; login: string; displayName: string; x: number; y: number; now: number }): void {
    if (this.hidden.has(input.userId)) return;
    const login = input.login.toLowerCase();
    let ch = this.chars.get(input.userId);
    if (!ch || ch.leaving) {
      if (ch) this.dropCharacter(ch.id);
      ch = this.spawn({ userId: input.userId, login, displayName: input.displayName, text: '', now: input.now }, login);
    }
    ch.lastSeen = input.now;
    ch.name = input.displayName;
    ch.manualTarget = clampToWalkable(this.opt.location, { x: input.x, y: input.y }, ch.pos);
    ch.manualUntil = input.now + (this.opt.manualMoveTtlMs ?? 25_000);
  }

  /** Один шаг симуляции. */
  tick(now: number): void {
    const dt = this.lastTick === null ? 0 : Math.min((now - this.lastTick) / 1000, 1);
    this.lastTick = now;

    for (const ch of this.chars.values()) {
      if (!ch.leaving && now - ch.lastSeen > this.opt.presenceTtlMs) this.startLeaving(ch);
      if (ch.manualTarget !== null && now >= ch.manualUntil) ch.manualTarget = null;
    }

    pruneLinks(this.links, now);
    this.updateGroups(now);

    for (const ch of [...this.chars.values()]) {
      this.move(ch, dt);
      this.updateBubble(ch, now);
      if (ch.leaving && Math.hypot(ch.pos.x - this.opt.location.exit.x, ch.pos.y - this.opt.location.exit.y) < 2) {
        this.dropCharacter(ch.id);
      }
    }
  }

  snapshot(): CharacterView[] {
    return [...this.chars.values()]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((c) => ({
        id: c.id,
        name: c.name,
        skin: c.skin,
        x: Math.round(c.pos.x * 10) / 10,
        y: Math.round(c.pos.y * 10) / 10,
        f: c.facing,
        a: c.moving ? 'walk' : 'idle',
        g: c.groupId,
        b: c.bubble?.text ?? null,
        ...(c.bubble && c.bubble.emotes.length > 0 ? { be: c.bubble.emotes } : {}),
        ...(c.color ? { c: c.color } : {}),
        ...(c.role ? { role: c.role } : {}),
      }));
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
      pos: { ...this.opt.location.entrance },
      facing: 'r',
      moving: false,
      lastSeen: msg.now,
      leaving: false,
      idleSpot: { x: 0, y: 0 },
      manualTarget: null,
      manualUntil: 0,
      groupId: null,
      bubble: null,
      queue: [],
    };
    ch.idleSpot = this.pickIdleSpot();
    this.chars.set(ch.id, ch);
    this.loginIndex.set(login, ch.id);
    return ch;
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
    ch.groupId = null;
    ch.queue = [];
    removeLinksOf(this.links, ch.id);
    for (const g of this.groups.values()) {
      g.members = g.members.filter((m) => m !== ch.id);
      g.slots.delete(ch.id);
    }
  }

  private dropCharacter(id: string): void {
    const ch = this.chars.get(id);
    if (!ch) return;
    this.chars.delete(id);
    if (this.loginIndex.get(ch.login) === id) this.loginIndex.delete(ch.login);
    removeLinksOf(this.links, id);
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
    const target = this.targetOf(ch);
    const res = stepToward(this.opt.location, ch.pos, target, this.opt.walkSpeed * dt);
    const dx = res.pos.x - ch.pos.x;
    ch.pos = res.pos;
    ch.moving = res.moved && dt > 0;
    if (ch.moving && Math.abs(dx) > 1e-3) {
      ch.facing = dx < 0 ? 'l' : 'r';
    } else if (!ch.moving && ch.groupId && ch.manualTarget === null) {
      // Стоим в круге — смотрим в центр.
      const c = this.groups.get(ch.groupId)?.center;
      if (c && Math.abs(c.x - ch.pos.x) > 1) ch.facing = c.x < ch.pos.x ? 'l' : 'r';
    }
  }

  private updateBubble(ch: Character, now: number): void {
    if (ch.bubble && now >= ch.bubble.endsAt) ch.bubble = null;
    if (!ch.bubble && ch.queue.length > 0) {
      const b = ch.queue.shift()!;
      ch.bubble = { text: b.text, emotes: b.emotes, endsAt: now + b.durationMs };
    }
  }
}
