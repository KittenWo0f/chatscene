import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSessionToken } from '../src/auth/token.js';
import { ClientHandler, type Conn } from '../src/net/clientHandler.js';
import { canUseSkin, selectableFor, type SkinCatalog } from '../src/skins.js';
import { Store } from '../src/store/store.js';
import { makeWorld, say } from './helpers.js';
import type { ServerMessage } from '@chatscene/shared';

const cat: SkinCatalog = { defaults: ['p1', 'p2'], selectable: ['p1', 'p2', 'p3'], private: ['gold'], bot: 'robot' };

describe('права на скины', () => {
  it('закрытый скин — только админу или с выдачей', () => {
    expect(selectableFor(cat, [], false)).toEqual(['p1', 'p2', 'p3']);
    expect(selectableFor(cat, ['gold'], false)).toContain('gold');
    expect(selectableFor(cat, [], true)).toContain('gold');
    expect(canUseSkin(cat, 'gold', [], false)).toBe(false);
    expect(canUseSkin(cat, 'robot', [], true)).toBe(false); // робот — только для ботов
    expect(canUseSkin(cat, 'выдуманный', [], true)).toBe(false);
  });
});

describe('Store (SQLite)', () => {
  it('хранит скин по user id и права', () => {
    const s = new Store(':memory:');
    s.upsertUser('1', 'a', 'A', 1);
    expect(s.getSkin('1')).toBeNull();
    s.setSkin('1', 'p2');
    s.upsertUser('1', 'a2', 'A2', 2); // повторный вход не сбрасывает скин
    expect(s.getSkin('1')).toBe('p2');
    s.grantSkin('1', 'gold');
    s.grantSkin('1', 'gold');
    expect(s.grantedSkins('1')).toEqual(['gold']);
    s.revokeSkin('1', 'gold');
    expect(s.grantedSkins('1')).toEqual([]);
    s.setSkin('1', null);
    expect(s.getSkin('1')).toBeNull();
  });
});

describe('ClientHandler', () => {
  const secret = 'x'.repeat(32);
  function setup(admin = false) {
    const store = new Store(':memory:');
    const applied: [string, string | null][] = [];
    const h = new ClientHandler({
      store,
      catalog: cat,
      adminIds: new Set(admin ? ['7'] : []),
      sessionSecret: secret,
      applySkin: (id, skin) => applied.push([id, skin]),
      now: () => 1000,
    });
    const out: ServerMessage[] = [];
    const conn: Conn = { send: (m) => out.push(m), session: null };
    const login = (uid: string) => h.handle(conn, { type: 'auth', token: createSessionToken({ uid, login: 'u' + uid, name: 'U' }, secret, 1000, 60_000) });
    return { store, h, conn, out, applied, login };
  }

  it('без входа и с плохим токеном — ошибка auth', () => {
    const { h, conn, out } = setup();
    h.handle(conn, { type: 'setSkin', skin: 'p1' });
    h.handle(conn, { type: 'auth', token: 'bad' });
    expect(out.map((m) => m.type === 'error' && m.code)).toEqual(['auth', 'auth']);
  });

  it('вход → me со списком; выбор разрешённого скина сохраняется и применяется', () => {
    const { h, conn, out, applied, login, store } = setup();
    login('5');
    expect(out[0]).toMatchObject({ type: 'me', userId: '5', skin: null, skins: ['p1', 'p2', 'p3'], admin: false });
    h.handle(conn, { type: 'setSkin', skin: 'p3' });
    expect(store.getSkin('5')).toBe('p3');
    expect(applied).toEqual([['5', 'p3']]);
    expect(out.at(-1)).toMatchObject({ type: 'me', skin: 'p3' });
  });

  it('закрытый скин недоступен обычному, доступен после выдачи и админу', () => {
    const a = setup();
    a.login('5');
    a.h.handle(a.conn, { type: 'setSkin', skin: 'gold' });
    expect(a.out.at(-1)).toMatchObject({ type: 'error', code: 'forbidden' });
    expect(a.store.getSkin('5')).toBeNull();
    a.store.grantSkin('5', 'gold');
    a.h.handle(a.conn, { type: 'setSkin', skin: 'gold' });
    expect(a.store.getSkin('5')).toBe('gold');

    const b = setup(true);
    b.login('7');
    expect(b.out[0]).toMatchObject({ admin: true });
    b.h.handle(b.conn, { type: 'setSkin', skin: 'gold' });
    expect(b.store.getSkin('7')).toBe('gold');
  });
});

describe('World + выбранный и именной скин', () => {
  it('использует skinLookup при появлении и setSkin на лету; боты остаются роботами', () => {
    const w = makeWorld({ skinLookup: (id) => (id === '1' ? 'p3' : null) });
    say(w, '1', 'hi', 0);
    say(w, '2', 'hi', 0);
    w.onChat({ userId: '9', login: 'moobot', displayName: 'm', text: 'x', now: 0 });
    const skin = (id: string) => w.snapshot().find((c) => c.id === id)!.skin;
    expect(skin('1')).toBe('p3');
    expect(['person1', 'person2']).toContain(skin('2'));
    w.setSkin('2', 'p3');
    w.setSkin('9', 'p3');
    expect(skin('2')).toBe('p3');
    expect(skin('9')).toBe('robot');
    w.setSkin('2', null);
    expect(['person1', 'person2']).toContain(skin('2'));
  });

  it('автоматически выбирает именной скин чатера, если пользователь не выбрал скин сам', () => {
    const chosen = new Map<string, string>();
    const w = makeWorld({
      botLogins: new Set(['moobot', 'moobotsosi', 'gufather']),
      skinLookup: (id) => chosen.get(id) ?? null,
    });
    const chatters: [string, string][] = [
      ['hrrh2008', 'hrrh2008'],
      ['breidenbacher', 'breidenbacher'],
      ['KittenWo0f', 'kittenwo0f'],
      ['flaming_255', 'flaming_255'],
      ['garones', 'garones'],
      ['alina_kolokol4ik', 'alina_kolokol4ik'],
      ['Lyaden_', 'lyaden_'],
      ['yuriygr', 'yuriygr'],
      ['devka_is_gone', 'devka_is_gone'],
      ['Gateau_Paresseux', 'gateau_paresseux'],
      ['DemyanIM', 'demyanim'],
      ['Al6otros', 'al6otros'],
      ['evglenagreene', 'evglenagreene'],
      ['MoobotSosi', 'moobotsosi'],
      ['gufather', 'gufather'],
      ['gufovicky', 'gufovicky'],
    ];
    for (const [idx, [login, expectedSkin]] of chatters.entries()) {
      const id = `ch_${idx}`;
      w.onChat({ userId: id, login, displayName: login, text: 'hi', now: idx * 10 });
      expect(w.snapshot().find((c) => c.id === id)?.skin).toBe(expectedSkin);
    }

    // Явно выбранный скин имеет приоритет над именным, а сброс возвращает именной
    w.setSkin('ch_2', 'p3');
    expect(w.snapshot().find((c) => c.id === 'ch_2')?.skin).toBe('p3');
    w.setSkin('ch_2', null);
    expect(w.snapshot().find((c) => c.id === 'ch_2')?.skin).toBe('kittenwo0f');
  });

  it('ClientHandler возвращает именной скин в me.skin, если явный скин не задан', () => {
    const store = new Store(':memory:');
    const h = new ClientHandler({
      store,
      catalog: cat,
      adminIds: new Set(),
      sessionSecret: 's'.repeat(32),
      applySkin: () => undefined,
      now: () => 1000,
    });
    const out: ServerMessage[] = [];
    const conn: Conn = { send: (m) => out.push(m), session: null };
    const tok = createSessionToken({ uid: '42', login: 'KittenWo0f', name: 'KittenWo0f' }, 's'.repeat(32), 1000, 60_000);
    h.handle(conn, { type: 'auth', token: tok });
    expect(out[0]).toMatchObject({ type: 'me', skin: 'kittenwo0f' });
    store.setSkin('42', 'p2');
    h.handle(conn, { type: 'auth', token: tok });
    expect(out.at(-1)).toMatchObject({ type: 'me', skin: 'p2' });
  });
});

describe('чат с сайта и перемещение в ClientHandler и Store', () => {
  const secret = 'y'.repeat(32);

  it('Store хранит и удаляет chatToken, не раскрывая его в профиле', () => {
    const s = new Store(':memory:');
    s.upsertUser('10', 'viewer', 'Viewer', 1);
    expect(s.getChatToken('10')).toBeNull();
    s.setChatToken('10', { accessToken: 'at', refreshToken: 'rt', expiresAt: 5000 });
    expect(s.getChatToken('10')).toEqual({ accessToken: 'at', refreshToken: 'rt', expiresAt: 5000 });
    s.deleteChatToken('10');
    expect(s.getChatToken('10')).toBeNull();
  });

  it('canChat зависит от наличия chatToken, logout удаляет токен и сбрасывает сессию', async () => {
    const store = new Store(':memory:');
    let now = 1000;
    const moved: [string, number, number][] = [];
    const sent: [string, string][] = [];
    const h = new ClientHandler({
      store,
      catalog: cat,
      adminIds: new Set(),
      sessionSecret: secret,
      applySkin: () => undefined,
      move: (u, x, y) => moved.push([u.userId, x, y]),
      sendChat: async (u, text) => {
        sent.push([u.userId, text]);
        return text === 'revoked' ? { ok: false, error: 'отозвано', revoked: true } : { ok: true };
      },
      now: () => now,
    });

    const out: ServerMessage[] = [];
    const conn: Conn = { send: (m) => out.push(m), session: null };
    const tok = createSessionToken({ uid: '10', login: 'viewer', name: 'Viewer' }, secret, 1000, 60_000);

    // Без входа move и chat отклоняются
    await h.handle(conn, { type: 'move', x: 100, y: 120 });
    await h.handle(conn, { type: 'chat', text: 'hi' });
    expect(out.map((m) => m.type === 'error' && m.code)).toEqual(['auth', 'auth']);

    // Вход без chatToken → canChat: false, отправка в чат запрещена, но move работает
    await h.handle(conn, { type: 'auth', token: tok });
    expect(out.at(-1)).toMatchObject({ type: 'me', canChat: false });
    await h.handle(conn, { type: 'move', x: 120, y: 140 });
    expect(moved).toEqual([['10', 120, 140]]);
    await h.handle(conn, { type: 'chat', text: 'hi' });
    expect(out.at(-1)).toMatchObject({ type: 'error', code: 'forbidden' });

    // Вход с chatToken → canChat: true, отправка работает, при revoked сбрасывает canChat
    store.setChatToken('10', { accessToken: 'at', refreshToken: 'rt', expiresAt: 99_999 });
    await h.handle(conn, { type: 'auth', token: tok });
    expect(out.at(-1)).toMatchObject({ type: 'me', canChat: true });
    await h.handle(conn, { type: 'chat', text: 'привет' });
    expect(sent).toEqual([['10', 'привет']]);

    await h.handle(conn, { type: 'chat', text: 'revoked' });
    expect(store.getChatToken('10')).toBeNull();
    expect(out.slice(-2)).toMatchObject([
      { type: 'me', canChat: false },
      { type: 'error', code: 'forbidden' },
    ]);

    // logout чистит chatToken и сессию
    store.setChatToken('10', { accessToken: 'at2', refreshToken: 'rt2', expiresAt: 99_999 });
    await h.handle(conn, { type: 'logout' });
    expect(store.getChatToken('10')).toBeNull();
    expect(conn.session).toBeNull();
  });
});

describe('Персистентность Store при перезапуске', () => {
  const secret = 'z'.repeat(32);

  it('сохраняет выбранные скины, права на скины, настройки и обратную связь между перезапусками', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'chatscene-store-'));
    const dbFile = path.join(dir, 'chatscene.db');

    const makeRuntime = () => {
      const store = new Store(dbFile);
      const world = makeWorld({ skinLookup: (id) => store.getSkin(id) });
      const h = new ClientHandler({
        store,
        catalog: cat,
        adminIds: new Set(['1']),
        sessionSecret: secret,
        applySkin: (id, s) => world.setSkin(id, s),
        now: () => 10_000,
      });
      return { store, world, h };
    };

    try {
      // Сессия 1: пользователь выбирает скин, админ выдаёт доступ и назначает скин, гости/пользователи шлют обратную связь
      const r1 = makeRuntime();
      const adminOut1: ServerMessage[] = [];
      const adminConn1: Conn = { send: (m) => adminOut1.push(m), session: null };
      await r1.h.handle(adminConn1, {
        type: 'auth',
        token: createSessionToken({ uid: '1', login: 'admin', name: 'Admin' }, secret, 10_000, 60_000),
      });

      const userOut1: ServerMessage[] = [];
      const userConn1: Conn = { send: (m) => userOut1.push(m), session: null };
      await r1.h.handle(userConn1, {
        type: 'auth',
        token: createSessionToken({ uid: '20', login: 'alice', name: 'Alice' }, secret, 10_000, 60_000),
      });
      await r1.h.handle(userConn1, { type: 'setSkin', skin: 'p3' });

      await r1.h.handle(adminConn1, { type: 'admin', target: { userId: '21' }, action: { kind: 'grant', skin: 'gold', grant: true } });
      await r1.h.handle(adminConn1, { type: 'admin', target: { userId: '21' }, action: { kind: 'setSkin', skin: 'gold' } });
      await r1.h.handle(adminConn1, { type: 'admin', target: { login: 'x' }, action: { kind: 'hideSkin', skin: 'p2', hidden: true } });
      r1.store.setSetting('location', 'winter');

      const guestConn: Conn = { send: () => undefined, session: null };
      await r1.h.handle(guestConn, { type: 'feedback', text: 'Очень крутая сцена!', name: 'Гость1' });
      await r1.h.handle(userConn1, { type: 'feedback', text: 'Добавьте больше шляп' });
      r1.store.close();

      // Сессия 2 (имитация перезапуска сервера с нуля с тем же db_path)
      const r2 = makeRuntime();
      expect(r2.store.getSetting('location')).toBe('winter');
      expect(r2.store.getSkin('20')).toBe('p3');
      expect(r2.store.getSkin('21')).toBe('gold');
      expect(r2.store.grantedSkins('21')).toEqual(['gold']);
      expect(r2.store.hiddenSkins()).toEqual(['p2']);

      // Повторный вход после перезапуска сразу возвращает сохранённый скин в me
      const userOut2: ServerMessage[] = [];
      const userConn2: Conn = { send: (m) => userOut2.push(m), session: null };
      await r2.h.handle(userConn2, {
        type: 'auth',
        token: createSessionToken({ uid: '20', login: 'alice', name: 'Alice' }, secret, 10_000, 60_000),
      });
      expect(userOut2[0]).toMatchObject({ type: 'me', skin: 'p3' });
      expect((userOut2[0] as { skins: string[] }).skins).not.toContain('p2');

      // Персонаж, написавший в чат после перезапуска, появляется в World в выбранном скине
      say(r2.world, '20', 'привет после рестарта', 11_000);
      expect(r2.world.snapshot().find((c) => c.id === '20')?.skin).toBe('p3');

      // Админ при входе видит всю сохранённую обратную связь
      const adminOut2: ServerMessage[] = [];
      const adminConn2: Conn = { send: (m) => adminOut2.push(m), session: null };
      await r2.h.handle(adminConn2, {
        type: 'auth',
        token: createSessionToken({ uid: '1', login: 'admin', name: 'Admin' }, secret, 10_000, 60_000),
      });
      const adminState2 = adminOut2.find((m) => m.type === 'adminState') as {
        feedback: { id: string; text: string; name: string }[];
      };
      expect(adminState2.feedback).toHaveLength(2);
      expect(adminState2.feedback.map((f) => f.text)).toEqual([
        'Добавьте больше шляп',
        'Очень крутая сцена!',
      ]);

      // Новое обращение после перезапуска получает уникальный id (без коллизий с fb1/fb2), а удаление сохраняется
      await r2.h.handle(userConn2, { type: 'feedback', text: 'Третье сообщение' });
      const idsAfter = r2.store.listFeedback().map((f) => f.id);
      expect(new Set(idsAfter).size).toBe(3);
      const removedId = adminState2.feedback[1]!.id;
      await r2.h.handle(adminConn2, {
        type: 'admin',
        target: { login: 'x' },
        action: { kind: 'deleteFeedback', id: removedId },
      });
      r2.store.close();

      // Сессия 3: удалённое обращение не возвращается
      const r3 = makeRuntime();
      expect(r3.store.listFeedback().map((f) => f.text)).toEqual([
        'Третье сообщение',
        'Добавьте больше шляп',
      ]);
      r3.store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
