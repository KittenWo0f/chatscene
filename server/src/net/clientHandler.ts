import { BLACKLIST_LIMIT, SNOWBALL_COOLDOWN_MS, SWORD_COOLDOWN_MS, blacklistKey, matchesBlacklist, normalizeHandle, personalSkinFor, type BlacklistAction, type BlacklistTarget, type AdminAction, type AdminStateMessage, type AdminTarget, type SledAction, type BeerAction, type ChatReplyTarget, type ClientMessage, type ManualAnimName, type MeMessage, type ServerMessage } from '@chatscene/shared';
import type { ResolvedUser } from '../auth/helix.js';
import { verifySessionToken } from '../auth/token.js';
import { createBucket, tryConsume, type Bucket } from '../sim/ratelimit.js';
import { allSkins, canUseSkin, effectiveCatalog, selectableFor, type SkinCatalog } from '../skins.js';
import type { Store } from '../store/store.js';

/** Соединение с точки зрения обработчика: отправка и привязанная сессия. */
export interface Conn {
  send(msg: ServerMessage): void;
  session: { userId: string; login: string; name: string } | null;
}

export interface ClientHandlerDeps {
  store: Store;
  catalog: SkinCatalog | (() => SkinCatalog);
  /** Именной скин по логину Twitch (динамический каталог); если не задан — PERSONAL_SKINS. */
  personalSkinLookup?: (login?: string | null) => string | null;
  adminIds: ReadonlySet<string>;
  /** Секрет подписи сессий; без него вход отключён. */
  sessionSecret: string | undefined;
  /** Применить выбор скина к персонажу на сцене. */
  applySkin: (userId: string, skin: string | null) => void;
  /** Вызывается после успешной авторизации WebSocket-сессии. */
  onAuthenticated?: (userId: string) => void;
  /** Перемещение своего персонажа кликом по сцене. */
  move?: (user: { userId: string; login: string; name: string }, x: number, y: number) => void;
  moveDirection?: (user: { userId: string; login: string; name: string }, x: number, y: number) => void;
  /** Бросок снежка на зимней локации. */
  throwSnowball?: (user: { userId: string; login: string; name: string }, x: number, y: number) => void;
  /** Удар мечом модератора. */
  swingSword?: (user: { userId: string; login: string; name: string }, x: number, y: number) => void;
  /** Проверка права использования меча (помимо store.getRole). */
  canUseSword?: (userId: string) => boolean;
  /** Ручной запуск или остановка анимации персонажа. */
  useSled?: (user: { userId: string; login: string; name: string }, action: SledAction) => void;
  useBeer?: (user: { userId: string; login: string; name: string }, action: BeerAction) => void;
  playAnim?: (user: { userId: string; login: string; name: string }, anim: ManualAnimName | 'idle') => void;
  /** Отправка сообщения в чат Twitch от имени пользователя. */
  sendChat?: (
    user: { userId: string; login: string; name: string },
    text: string,
    reply?: ChatReplyTarget,
  ) => Promise<{ ok: true } | { ok: false; error: string; revoked?: boolean }>;
  /** Лимит сообщений чата с сайта (сообщений за 10 с). */
  chatMsgsPer10s?: number;
  /** Операции над сценой для админ-действий. */
  scene?: {
    find: (t: AdminTarget) => { id: string; login: string; name: string } | null;
    setHidden: (id: string, hidden: boolean) => void;
    kick: (id: string) => void;
    setBot: (id: string, bot: boolean | null) => void;
  };
  /** Логин → пользователь через Helix (если настроен). */
  resolveLogin?: (login: string) => Promise<ResolvedUser | null>;
  /** Локации: список доступных, текущая и переключение (применяет и рассылает hello). */
  locations?: {
    ids: readonly string[] | (() => readonly string[]);
    current: () => string;
    switchTo: (id: string) => void;
    canSnowball?: () => boolean;
  };
  now?: () => number;
}

/** Обработка сообщений клиента: проверка токена и выбор скина. Админ определяется только здесь, по admin_ids. */
export class ClientHandler {
  private readonly moveBuckets = new Map<string, Bucket>();
  private readonly snowballBuckets = new Map<string, Bucket>();
  private readonly swordBuckets = new Map<string, Bucket>();
  private readonly animBuckets = new Map<string, Bucket>();
  private readonly chatBuckets = new Map<string, Bucket>();
  private readonly userFeedbackBuckets = new Map<string, Bucket>();
  private readonly guestFeedbackBuckets = new WeakMap<Conn, Bucket>();
  private readonly blacklistBuckets = new WeakMap<Conn, Bucket>();
  private readonly adminConns = new Set<Conn>();
  private readonly authedConns = new Set<Conn>();

  constructor(private readonly d: ClientHandlerDeps) {}

  onDisconnect(c: Conn): void {
    this.adminConns.delete(c);
    this.authedConns.delete(c);
  }

  private baseCatalog(): SkinCatalog {
    return typeof this.d.catalog === 'function' ? this.d.catalog() : this.d.catalog;
  }

  private catalog(): SkinCatalog {
    return effectiveCatalog(this.baseCatalog(), this.d.store.hiddenSkins());
  }

  private lookupPersonalSkin(login: string): string | null {
    return this.d.personalSkinLookup ? this.d.personalSkinLookup(login) : personalSkinFor(login);
  }

  private me(c: Conn): MeMessage {
    const s = c.session!;
    const admin = this.d.adminIds.has(s.userId);
    const role = this.d.store.getRole(s.userId);
    const blacklist = this.d.store.getBlacklist(s.userId);
    return {
      type: 'me',
      userId: s.userId,
      login: s.login,
      name: s.name,
      skin: this.d.store.getSkin(s.userId) ?? this.lookupPersonalSkin(s.login),
      skins: selectableFor(this.catalog(), this.d.store.grantedSkins(s.userId), admin),
      admin,
      ...(role ? { role } : {}),
      blacklist: blacklist.entries,
      blacklistImported: blacklist.imported,
      canChat: Boolean(this.d.sendChat && this.d.store.getChatToken(s.userId)),
    };
  }

  private updateBlacklist(c: Conn, action: BlacklistAction, now: number): void {
    const owner = c.session!;
    let bucket = this.blacklistBuckets.get(c);
    if (!bucket) {
      bucket = createBucket(24, 4, now);
      this.blacklistBuckets.set(c, bucket);
    }
    if (!tryConsume(bucket, now)) {
      c.send({ type: 'error', code: 'forbidden', message: 'Слишком много изменений чёрного списка' });
      return;
    }

    const current = this.d.store.getBlacklist(owner.userId);
    let entries = [...current.entries];
    let imported = current.imported;
    let notice: string | undefined;
    const add = (input: BlacklistTarget) => {
      const login = normalizeHandle(input.name);
      const known = input.id
        ? this.d.scene?.find({ userId: input.id }) ?? this.d.store.findUserById(input.id)
        : this.d.scene?.find({ login }) ?? this.d.store.findUserByLogin(login);
      const target = known ? { id: known.id, name: known.name || input.name } : input;
      if (target.id === owner.userId || (!target.id && (login === normalizeHandle(owner.login) || login === normalizeHandle(owner.name)))) {
        return 'Нельзя добавить себя в чёрный список';
      }
      const index = entries.findIndex(entry => matchesBlacklist(entry, target));
      if (index >= 0) {
        const existing = entries[index]!;
        if (target.id && !existing.id) entries[index] = { ...existing, ...target, key: blacklistKey(target) };
        return `${target.name} уже в ЧС`;
      }
      if (entries.length >= BLACKLIST_LIMIT) return 'Чёрный список заполнен';
      entries.unshift({ ...target, key: blacklistKey(target), addedAt: now });
      return `${target.name} добавлен(а) в ЧС`;
    };

    if (action.kind === 'add') notice = add(action.target);
    else if (action.kind === 'remove') {
      const removed = entries.find(entry => entry.key === action.key);
      entries = entries.filter(entry => entry.key !== action.key);
      if (removed) notice = `${removed.name} убран(а) из ЧС`;
    } else if (action.kind === 'clear') {
      entries = [];
      // Clearing on any device also closes the legacy import.
      imported = true;
      notice = 'Чёрный список очищен';
    } else if (!imported) {
      for (const target of action.targets) add(target);
      imported = action.final;
    }

    this.d.store.saveBlacklist(owner.userId, entries, imported);
    for (const conn of this.authedConns) {
      if (conn.session?.userId === owner.userId) {
        conn.send({ type: 'blacklistState', entries, imported, ...(c === conn && notice ? { notice } : {}) });
      }
    }
  }

  private adminState(): AdminStateMessage {
    const base = this.baseCatalog();
    const eff = this.catalog();
    const rawIds = this.d.locations?.ids;
    const locationIds = typeof rawIds === 'function' ? rawIds() : (rawIds ?? []);
    return {
      type: 'adminState',
      skins: allSkins(base),
      privateSkins: [...eff.private],
      hiddenSkins: this.d.store.hiddenSkins(),
      locations: [...locationIds],
      location: this.d.locations?.current() ?? '',
      hidden: this.d.store.hiddenUsers(),
      bots: this.d.store.botOverrides(),
      feedback: this.d.store.listFeedback(),
    };
  }

  notifyCatalogUpdated(): void {
    for (const ac of this.authedConns) {
      if (ac.session) ac.send(this.me(ac));
      else this.authedConns.delete(ac);
    }
    this.broadcastAdminState();
  }

  private broadcastAdminState(): void {
    if (this.adminConns.size === 0) return;
    const st = this.adminState();
    for (const ac of this.adminConns) {
      if (ac.session && this.d.adminIds.has(ac.session.userId)) {
        ac.send(st);
      } else {
        this.adminConns.delete(ac);
      }
    }
  }

  private async resolveTarget(t: AdminTarget): Promise<{ id: string; login: string; name: string } | null> {
    const onScene = this.d.scene?.find(t);
    if (onScene) return onScene;
    if ('userId' in t) return this.d.store.findUserById(t.userId) ?? { id: t.userId, login: '', name: '' };
    const known = this.d.store.findUserByLogin(t.login);
    if (known) return known;
    const r = await this.d.resolveLogin?.(t.login);
    return r ? { id: r.id, login: r.login, name: r.displayName } : null;
  }

  private async admin(c: Conn, target: AdminTarget, action: AdminAction): Promise<void> {
    const reply = (ok: boolean, message: string): void => {
      c.send({ type: 'adminResult', ok, message });
      c.send(this.adminState());
    };
    if (action.kind === 'setLocation') {
      const L = this.d.locations;
      const ids = L ? (typeof L.ids === 'function' ? L.ids() : L.ids) : [];
      if (!L || !ids.includes(action.location)) return reply(false, 'Неизвестная локация');
      L.switchTo(action.location);
      return reply(true, `Локация: ${action.location}`);
    }
    if (action.kind === 'hideSkin') {
      const base = this.baseCatalog();
      if (!allSkins(base).includes(action.skin) || action.skin === base.bot) {
        return reply(false, 'Этот скин нельзя скрыть');
      }
      this.d.store.setSkinHidden(action.skin, action.hidden);
      return reply(true, action.hidden ? `Скин ${action.skin} скрыт из общего доступа` : `Скин ${action.skin} снова доступен всем`);
    }
    if (action.kind === 'deleteFeedback') {
      const deleted = this.d.store.deleteFeedback(action.id);
      c.send({ type: 'adminResult', ok: deleted, message: deleted ? 'Обращение удалено' : 'Обращение не найдено' });
      this.broadcastAdminState();
      if (!this.adminConns.has(c)) c.send(this.adminState());
      return;
    }
    if (action.kind === 'clearFeedback') {
      this.d.store.clearFeedback();
      c.send({ type: 'adminResult', ok: true, message: 'Обратная связь очищена' });
      this.broadcastAdminState();
      if (!this.adminConns.has(c)) c.send(this.adminState());
      return;
    }
    let u: { id: string; login: string; name: string } | null;
    try {
      u = await this.resolveTarget(target);
    } catch (err) {
      console.warn('[admin] ошибка определения пользователя:', err instanceof Error ? err.message : err);
      return reply(false, 'Не удалось определить пользователя (Twitch API)');
    }
    if (!u) return reply(false, 'Пользователь не найден');
    const label = u.login || u.id;
    const st = this.d.store;
    switch (action.kind) {
      case 'setSkin':
        if (!allSkins(this.baseCatalog()).includes(action.skin)) return reply(false, 'Неизвестный скин');
        st.ensureUser(u.id, u.login, u.name || u.login);
        st.setSkin(u.id, action.skin);
        this.d.applySkin(u.id, action.skin);
        return reply(true, `Скин ${action.skin} назначен: ${label}`);
      case 'resetSkin':
        st.setSkin(u.id, null);
        this.d.applySkin(u.id, null);
        return reply(true, `Скин сброшен: ${label}`);
      case 'setBot':
        st.setBotOverride(u.id, u.login, action.bot);
        this.d.scene?.setBot(u.id, action.bot);
        return reply(true, action.bot === null ? `Пометка бота снята: ${label}` : `${label}: ${action.bot ? 'бот' : 'не бот'}`);
      case 'hide':
        st.setHidden(u.id, u.login, action.hidden);
        this.d.scene?.setHidden(u.id, action.hidden);
        return reply(true, `${label}: ${action.hidden ? 'скрыт' : 'снова виден'}`);
      case 'kick':
        this.d.scene?.kick(u.id);
        return reply(true, `${label} уходит со сцены`);
      case 'grant':
        if (!this.catalog().private.includes(action.skin)) return reply(false, 'Это не закрытый скин');
        if (action.grant) st.grantSkin(u.id, action.skin);
        else st.revokeSkin(u.id, action.skin);
        return reply(true, `${label}: доступ к ${action.skin} ${action.grant ? 'выдан' : 'отозван'}`);
    }
  }

  handle(c: Conn, msg: ClientMessage): void | Promise<void> {
    const now = (this.d.now ?? Date.now)();
    if (msg.type === 'auth') {
      const p = this.d.sessionSecret ? verifySessionToken(msg.token, this.d.sessionSecret, now) : null;
      if (!p) return c.send({ type: 'error', code: 'auth', message: 'Недействительный токен' });
      c.session = { userId: p.uid, login: p.login, name: p.name };
      this.authedConns.add(c);
      this.d.store.upsertUser(p.uid, p.login, p.name, now);
      this.d.onAuthenticated?.(p.uid);
      c.send(this.me(c));
      if (this.d.adminIds.has(p.uid)) {
        this.adminConns.add(c);
        c.send(this.adminState());
      } else {
        this.adminConns.delete(c);
      }
      return;
    }
    if (msg.type === 'feedback') {
      let b: Bucket | undefined;
      if (c.session) {
        b = this.userFeedbackBuckets.get(c.session.userId);
        if (!b) {
          b = createBucket(2, 1 / 20, now);
          this.userFeedbackBuckets.set(c.session.userId, b);
        }
      } else {
        b = this.guestFeedbackBuckets.get(c);
        if (!b) {
          b = createBucket(2, 1 / 20, now);
          this.guestFeedbackBuckets.set(c, b);
        }
      }
      if (!tryConsume(b, now)) {
        c.send({ type: 'feedbackResult', ok: false, message: 'Слишком часто — подождите немного перед повторной отправкой' });
        return;
      }
      const text = msg.text.trim().slice(0, 1000);
      if (!text) {
        c.send({ type: 'feedbackResult', ok: false, message: 'Введите текст обращения' });
        return;
      }
      const entry = c.session
        ? { userId: c.session.userId, login: c.session.login, name: c.session.name, text, ts: now }
        : { userId: 'guest', login: '', name: msg.name?.trim().slice(0, 40) || 'Гость', text, ts: now };
      this.d.store.addFeedback(entry);
      c.send({ type: 'feedbackResult', ok: true, message: 'Спасибо! Обращение отправлено' });
      this.broadcastAdminState();
      return;
    }
    if (!c.session) return c.send({ type: 'error', code: 'auth', message: 'Требуется вход' });
    if (msg.type === 'blacklist') return this.updateBlacklist(c, msg.action, now);
    if (msg.type === 'logout') {
      this.adminConns.delete(c);
      this.authedConns.delete(c);
      this.d.store.deleteChatToken(c.session.userId);
      c.session = null;
      return;
    }
    if (msg.type === 'admin') {
      if (!this.d.adminIds.has(c.session.userId)) return c.send({ type: 'error', code: 'forbidden', message: 'Только для администратора' });
      return this.admin(c, msg.target, msg.action);
    }
    if (msg.type === 'setSkin') {
      const uid = c.session.userId;
      const ok = canUseSkin(this.catalog(), msg.skin, this.d.store.grantedSkins(uid), this.d.adminIds.has(uid));
      if (!ok) return c.send({ type: 'error', code: 'forbidden', message: 'Скин недоступен' });
      this.d.store.setSkin(uid, msg.skin);
      this.d.applySkin(uid, msg.skin);
      c.send(this.me(c));
      return;
    }
    if (msg.type === 'move') {
      const uid = c.session.userId;
      let b = this.moveBuckets.get(uid);
      if (!b) {
        b = createBucket(6, 3, now);
        this.moveBuckets.set(uid, b);
      }
      if (!tryConsume(b, now)) return;
      this.d.move?.(c.session, msg.x, msg.y);
      return;
    }
    if (msg.type === 'moveDirection') {
      this.d.moveDirection?.(c.session, msg.x, msg.y);
      return;
    }
    if (msg.type === 'snowball') {
      const canSnow = this.d.locations?.canSnowball
        ? this.d.locations.canSnowball()
        : this.d.locations?.current() === 'winter';
      if (this.d.locations && !canSnow) return;
      const uid = c.session.userId;
      let b = this.snowballBuckets.get(uid);
      if (!b) {
        b = createBucket(2, 1000 / SNOWBALL_COOLDOWN_MS, now);
        this.snowballBuckets.set(uid, b);
      }
      if (!tryConsume(b, now)) return;
      this.d.throwSnowball?.(c.session, msg.x, msg.y);
      return;
    }
    if (msg.type === 'sword') {
      const uid = c.session.userId;
      const isMod = this.d.store.getRole(uid) === 'mod' || Boolean(this.d.canUseSword?.(uid));
      if (!isMod) {
        c.send({ type: 'error', code: 'forbidden', message: 'Меч доступен только модераторам' });
        return;
      }
      let b = this.swordBuckets.get(uid);
      if (!b) {
        b = createBucket(2, 1000 / SWORD_COOLDOWN_MS, now);
        this.swordBuckets.set(uid, b);
      }
      if (!tryConsume(b, now)) return;
      this.d.swingSword?.(c.session, msg.x, msg.y);
      return;
    }
    if (msg.type === 'playAnim' || msg.type === 'beer' || msg.type === 'sled') {
      const uid = c.session.userId;
      let b = this.animBuckets.get(uid);
      if (!b) {
        b = createBucket(6, 3, now);
        this.animBuckets.set(uid, b);
      }
      if (!tryConsume(b, now)) return;
      if (msg.type === 'sled') this.d.useSled?.(c.session, msg.action);
      else if (msg.type === 'beer') this.d.useBeer?.(c.session, msg.action);
      else this.d.playAnim?.(c.session, msg.anim);
      return;
    }
    if (msg.type === 'chat') {
      const uid = c.session.userId;
      if (!this.d.sendChat || !this.d.store.getChatToken(uid)) {
        c.send({ type: 'error', code: 'forbidden', message: 'Отправка в чат не подключена' });
        return;
      }
      const limit = this.d.chatMsgsPer10s ?? 6;
      let b = this.chatBuckets.get(uid);
      if (!b) {
        b = createBucket(limit, limit / 10, now);
        this.chatBuckets.set(uid, b);
      }
      if (!tryConsume(b, now)) {
        c.send({ type: 'error', code: 'rate_limit', message: 'Слишком много сообщений, подождите немного' });
        return;
      }
      const sess = c.session;
      return this.d.sendChat(sess, msg.text, msg.reply).then((res) => {
        if (!res.ok) {
          if (res.revoked) {
            this.d.store.deleteChatToken(sess.userId);
            if (c.session?.userId === sess.userId) c.send(this.me(c));
          }
          c.send({ type: 'error', code: 'forbidden', message: res.error });
        }
      });
    }
  }
}
