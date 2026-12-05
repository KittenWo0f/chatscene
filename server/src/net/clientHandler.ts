import type { AdminAction, AdminStateMessage, AdminTarget, ClientMessage, MeMessage, ServerMessage } from '@chatscene/shared';
import type { ResolvedUser } from '../auth/helix.js';
import { verifySessionToken } from '../auth/token.js';
import { allSkins, canUseSkin, selectableFor, type SkinCatalog } from '../skins.js';
import type { Store } from '../store/store.js';

/** Соединение с точки зрения обработчика: отправка и привязанная сессия. */
export interface Conn {
  send(msg: ServerMessage): void;
  session: { userId: string; login: string; name: string } | null;
}

export interface ClientHandlerDeps {
  store: Store;
  catalog: SkinCatalog;
  adminIds: ReadonlySet<string>;
  /** Секрет подписи сессий; без него вход отключён. */
  sessionSecret: string | undefined;
  /** Применить выбор скина к персонажу на сцене. */
  applySkin: (userId: string, skin: string | null) => void;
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
  locations?: { ids: readonly string[]; current: () => string; switchTo: (id: string) => void };
  now?: () => number;
}

/** Обработка сообщений клиента: проверка токена и выбор скина. Админ определяется только здесь, по admin_ids. */
export class ClientHandler {
  constructor(private readonly d: ClientHandlerDeps) {}

  private me(c: Conn): MeMessage {
    const s = c.session!;
    const admin = this.d.adminIds.has(s.userId);
    return {
      type: 'me',
      userId: s.userId,
      login: s.login,
      name: s.name,
      skin: this.d.store.getSkin(s.userId),
      skins: selectableFor(this.d.catalog, this.d.store.grantedSkins(s.userId), admin),
      admin,
    };
  }

  private adminState(): AdminStateMessage {
    return {
      type: 'adminState',
      skins: allSkins(this.d.catalog),
      privateSkins: [...this.d.catalog.private],
      locations: [...(this.d.locations?.ids ?? [])],
      location: this.d.locations?.current() ?? '',
      hidden: this.d.store.hiddenUsers(),
      bots: this.d.store.botOverrides(),
    };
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
      if (!L || !L.ids.includes(action.location)) return reply(false, 'Неизвестная локация');
      L.switchTo(action.location);
      return reply(true, `Локация: ${action.location}`);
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
        if (!allSkins(this.d.catalog).includes(action.skin)) return reply(false, 'Неизвестный скин');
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
        if (!this.d.catalog.private.includes(action.skin)) return reply(false, 'Это не закрытый скин');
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
      this.d.store.upsertUser(p.uid, p.login, p.name, now);
      c.send(this.me(c));
      if (this.d.adminIds.has(p.uid)) c.send(this.adminState());
      return;
    }
    if (!c.session) return c.send({ type: 'error', code: 'auth', message: 'Требуется вход' });
    if (msg.type === 'admin') {
      if (!this.d.adminIds.has(c.session.userId)) return c.send({ type: 'error', code: 'forbidden', message: 'Только для администратора' });
      return this.admin(c, msg.target, msg.action);
    }
    if (msg.type === 'setSkin') {
      const uid = c.session.userId;
      const ok = canUseSkin(this.d.catalog, msg.skin, this.d.store.grantedSkins(uid), this.d.adminIds.has(uid));
      if (!ok) return c.send({ type: 'error', code: 'forbidden', message: 'Скин недоступен' });
      this.d.store.setSkin(uid, msg.skin);
      this.d.applySkin(uid, msg.skin);
      c.send(this.me(c));
    }
  }
}
