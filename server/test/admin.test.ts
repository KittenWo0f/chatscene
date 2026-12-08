import { describe, expect, it } from 'vitest';
import { parseClientMessage, type ServerMessage } from '@chatscene/shared';
import { createSessionToken } from '../src/auth/token.js';
import { ClientHandler, type Conn } from '../src/net/clientHandler.js';
import type { SkinCatalog } from '../src/skins.js';
import { Store } from '../src/store/store.js';
import { makeWorld, run, say } from './helpers.js';

const cat: SkinCatalog = { defaults: ['p1', 'p2'], selectable: ['p1', 'p2'], private: ['gold'], bot: 'robot' };
const secret = 'y'.repeat(32);

function setup() {
  const store = new Store(':memory:');
  const world = makeWorld({ skinLookup: (id) => store.getSkin(id) });
  const h = new ClientHandler({
    store,
    catalog: cat,
    adminIds: new Set(['1']),
    sessionSecret: secret,
    applySkin: (id, s) => world.setSkin(id, s),
    scene: {
      find: (t) => world.find(t),
      setHidden: (id, v) => world.setHidden(id, v),
      kick: (id) => world.kick(id),
      setBot: (id, b) => world.setBotOverride(id, b),
    },
    resolveLogin: async (login) => (login === 'remote' ? { id: '500', login: 'remote', displayName: 'Remote' } : null),
    now: () => 1000,
  });
  const mk = (uid: string) => {
    const out: ServerMessage[] = [];
    const conn: Conn = { send: (m) => out.push(m), session: null };
    h.handle(conn, { type: 'auth', token: createSessionToken({ uid, login: 'user' + uid, name: 'U' + uid }, secret, 1000, 60_000) });
    return { conn, out };
  };
  return { store, world, h, mk };
}
const result = (out: ServerMessage[]) => out.filter((m) => m.type === 'adminResult').at(-1) as { ok: boolean; message: string };

describe('админ-действия', () => {
  it('обычному пользователю админ-сообщения запрещены; админ получает adminState', async () => {
    const { h, mk } = setup();
    const user = mk('2');
    await h.handle(user.conn, { type: 'admin', target: { login: 'x' }, action: { kind: 'kick' } });
    expect(user.out.at(-1)).toMatchObject({ type: 'error', code: 'forbidden' });
    const admin = mk('1');
    expect(admin.out.map((m) => m.type)).toEqual(['me', 'adminState']);
    expect(admin.out[1]).toMatchObject({ skins: ['p1', 'p2', 'gold', 'robot'], privateSkins: ['gold'] });
  });

  it('назначить закрытый скин по логину тому, кто на сцене; сброс', async () => {
    const { h, mk, world, store } = setup();
    const a = mk('1');
    say(world, '7', 'hi', 0);
    await h.handle(a.conn, { type: 'admin', target: { login: 'user7' }, action: { kind: 'setSkin', skin: 'gold' } });
    expect(result(a.out).ok).toBe(true);
    expect(world.snapshot()[0]!.skin).toBe('gold');
    expect(store.getSkin('7')).toBe('gold');
    await h.handle(a.conn, { type: 'admin', target: { userId: '7' }, action: { kind: 'resetSkin' } });
    expect(store.getSkin('7')).toBeNull();
    expect(['person1', 'person2']).toContain(world.snapshot()[0]!.skin);
  });

  it('логин вне сцены резолвится через Helix; неизвестный скин и неизвестный логин — ошибка', async () => {
    const { h, mk, store } = setup();
    const a = mk('1');
    await h.handle(a.conn, { type: 'admin', target: { login: 'remote' }, action: { kind: 'setSkin', skin: 'gold' } });
    expect(result(a.out).ok).toBe(true);
    expect(store.getSkin('500')).toBe('gold'); // запись создана для ещё не входившего
    await h.handle(a.conn, { type: 'admin', target: { login: 'remote' }, action: { kind: 'setSkin', skin: 'nope' } });
    expect(result(a.out)).toMatchObject({ ok: false, message: 'Неизвестный скин' });
    await h.handle(a.conn, { type: 'admin', target: { login: 'ghost' }, action: { kind: 'kick' } });
    expect(result(a.out)).toMatchObject({ ok: false });
  });

  it('пометка бота: робот и обратно; пометка переживает в store', async () => {
    const { h, mk, world, store } = setup();
    const a = mk('1');
    say(world, '7', 'hi', 0);
    await h.handle(a.conn, { type: 'admin', target: { userId: '7' }, action: { kind: 'setBot', bot: true } });
    expect(world.snapshot()[0]!.skin).toBe('robot');
    expect(store.botOverrides()).toEqual([{ id: '7', login: 'user7', bot: true }]);
    await h.handle(a.conn, { type: 'admin', target: { userId: '7' }, action: { kind: 'setBot', bot: null } });
    expect(world.snapshot()[0]!.skin).not.toBe('robot');
    expect(store.botOverrides()).toEqual([]);
  });

  it('скрыть: исчезает сразу и не появляется снова; показать — возвращается', async () => {
    const { h, mk, world, store } = setup();
    const a = mk('1');
    say(world, '7', 'hi', 0);
    await h.handle(a.conn, { type: 'admin', target: { userId: '7' }, action: { kind: 'hide', hidden: true } });
    expect(world.has('7')).toBe(false);
    say(world, '7', 'ещё', 10);
    expect(world.has('7')).toBe(false);
    expect(store.hiddenUsers()).toEqual([{ id: '7', login: 'user7' }]);
    await h.handle(a.conn, { type: 'admin', target: { userId: '7' }, action: { kind: 'hide', hidden: false } });
    say(world, '7', 'я снова', 20);
    expect(world.has('7')).toBe(true);
  });

  it('kick: уходит к выходу, но не мгновенно', async () => {
    const { h, mk, world } = setup();
    const a = mk('1');
    say(world, '7', 'hi', 0);
    run(world, 0, 5000);
    await h.handle(a.conn, { type: 'admin', target: { userId: '7' }, action: { kind: 'kick' } });
    expect(world.activeCount).toBe(0);
    expect(world.has('7')).toBe(true);
    run(world, 5000, 40_000);
    expect(world.has('7')).toBe(false);
  });

  it('выдача и отзыв доступа к закрытому скину; обычный скин выдать нельзя', async () => {
    const { h, mk, store } = setup();
    const a = mk('1');
    await h.handle(a.conn, { type: 'admin', target: { userId: '9' }, action: { kind: 'grant', skin: 'gold', grant: true } });
    expect(store.grantedSkins('9')).toEqual(['gold']);
    const u = mk('9');
    expect(u.out[0]).toMatchObject({ skins: ['p1', 'p2', 'gold'] });
    await h.handle(a.conn, { type: 'admin', target: { userId: '9' }, action: { kind: 'grant', skin: 'gold', grant: false } });
    expect(store.grantedSkins('9')).toEqual([]);
    await h.handle(a.conn, { type: 'admin', target: { userId: '9' }, action: { kind: 'grant', skin: 'p1', grant: true } });
    expect(result(a.out).ok).toBe(false);
  });

  it('hideSkin: скрывает скин из общего доступа и открывает обратно; бот-скин скрыть нельзя', async () => {
    const { h, mk, store } = setup();
    const a = mk('1');

    // Обычный пользователь до скрытия может выбрать p2
    const uBefore = mk('2');
    expect((uBefore.out[0] as { skins: string[] }).skins).toContain('p2');

    await h.handle(a.conn, { type: 'admin', target: { login: 'x' }, action: { kind: 'hideSkin', skin: 'p2', hidden: true } });
    expect(result(a.out).ok).toBe(true);
    expect(store.hiddenSkins()).toEqual(['p2']);

    // Обычному пользователю p2 больше недоступен
    const uHidden = mk('2');
    expect((uHidden.out[0] as { skins: string[] }).skins).not.toContain('p2');
    await h.handle(uHidden.conn, { type: 'setSkin', skin: 'p2' });
    expect(uHidden.out.at(-1)).toMatchObject({ type: 'error', code: 'forbidden' });

    // Через выдачу доступа (grant) пользователь снова получает этот скин
    await h.handle(a.conn, { type: 'admin', target: { userId: '2' }, action: { kind: 'grant', skin: 'p2', grant: true } });
    expect(result(a.out).ok).toBe(true);
    const uGranted = mk('2');
    expect((uGranted.out[0] as { skins: string[] }).skins).toContain('p2');

    // Открытие обратно для всех
    await h.handle(a.conn, { type: 'admin', target: { login: 'x' }, action: { kind: 'hideSkin', skin: 'p2', hidden: false } });
    expect(store.hiddenSkins()).toEqual([]);
    const uRestored = mk('2');
    expect((uRestored.out[0] as { skins: string[] }).skins).toContain('p2');

    // Скин бота скрыть нельзя
    await h.handle(a.conn, { type: 'admin', target: { login: 'x' }, action: { kind: 'hideSkin', skin: 'robot', hidden: true } });
    expect(result(a.out).ok).toBe(false);
  });
});

describe('разбор админ-сообщений и снежков', () => {
  const ok = (o: unknown) => parseClientMessage(JSON.stringify(o));
  it('принимает корректные и отклоняет мусор', () => {
    expect(ok({ type: 'admin', target: { login: 'Bob_1' }, action: { kind: 'kick' } })).toEqual({
      type: 'admin',
      target: { login: 'bob_1' },
      action: { kind: 'kick' },
    });
    expect(ok({ type: 'admin', target: { userId: '123' }, action: { kind: 'setBot', bot: null } })).not.toBeNull();
    expect(ok({ type: 'admin', target: { login: 'x' }, action: { kind: 'hideSkin', skin: 'knight', hidden: true } })).toEqual({
      type: 'admin',
      target: { login: 'x' },
      action: { kind: 'hideSkin', skin: 'knight', hidden: true },
    });
    expect(ok({ type: 'snowball', x: 150, y: 220 })).toEqual({ type: 'snowball', x: 150, y: 220 });
    expect(ok({ type: 'snowball', x: Number.NaN, y: 10 })).toBeNull();
    expect(ok({ type: 'admin', target: { login: 'a b' }, action: { kind: 'kick' } })).toBeNull();
    expect(ok({ type: 'admin', target: { userId: 'abc' }, action: { kind: 'kick' } })).toBeNull();
    expect(ok({ type: 'admin', target: { login: 'a' }, action: { kind: 'format' } })).toBeNull();
    expect(ok({ type: 'admin', target: { login: 'a' }, action: { kind: 'setSkin', skin: '../x' } })).toBeNull();
    expect(ok({ type: 'admin', target: { login: 'x' }, action: { kind: 'hideSkin', skin: '../x', hidden: true } })).toBeNull();
    expect(ok({ type: 'feedback', text: ' Отличный сайт! ', name: ' Алекс ' })).toEqual({
      type: 'feedback',
      text: 'Отличный сайт!',
      name: 'Алекс',
    });
    expect(ok({ type: 'feedback', text: '   ' })).toBeNull();
    expect(ok({ type: 'feedback', text: 'x'.repeat(1001) })).toBeNull();
    expect(ok({ type: 'admin', target: { login: 'x' }, action: { kind: 'deleteFeedback', id: 'fb1' } })).toEqual({
      type: 'admin',
      target: { login: 'x' },
      action: { kind: 'deleteFeedback', id: 'fb1' },
    });
    expect(ok({ type: 'admin', target: { login: 'x' }, action: { kind: 'deleteFeedback', id: '../fb1' } })).toBeNull();
    expect(ok({ type: 'admin', target: { login: 'x' }, action: { kind: 'clearFeedback' } })).toEqual({
      type: 'admin',
      target: { login: 'x' },
      action: { kind: 'clearFeedback' },
    });
  });
});

describe('обратная связь и просмотр в админке', () => {
  it('гость и авторизованный пользователь могут отправить отзыв, админ видит и удаляет/очищает', async () => {
    const { h, mk, store } = setup();
    const admin = mk('1');

    // Гость (без auth)
    const guestOut: ServerMessage[] = [];
    const guestConn: Conn = { send: (m) => guestOut.push(m), session: null };
    await h.handle(guestConn, { type: 'feedback', text: 'Поправьте мобильную сцену', name: 'Зритель' });
    expect(guestOut.at(-1)).toMatchObject({ type: 'feedbackResult', ok: true });

    // Авторизованный пользователь
    const user = mk('2');
    await h.handle(user.conn, { type: 'feedback', text: 'Добавьте новые шляпы' });
    expect(user.out.at(-1)).toMatchObject({ type: 'feedbackResult', ok: true });

    // Админ получил актуальный список в adminState
    const lastAdminState = admin.out.filter((m) => m.type === 'adminState').at(-1) as {
      feedback: { id: string; userId: string; name: string; text: string }[];
    };
    expect(lastAdminState.feedback).toHaveLength(2);
    expect(lastAdminState.feedback[0]).toMatchObject({ userId: '2', name: 'U2', text: 'Добавьте новые шляпы' });
    expect(lastAdminState.feedback[1]).toMatchObject({ userId: 'guest', name: 'Зритель', text: 'Поправьте мобильную сцену' });

    // Обычному пользователю удаление/очистка запрещены
    await h.handle(user.conn, { type: 'admin', target: { login: 'x' }, action: { kind: 'clearFeedback' } });
    expect(user.out.at(-1)).toMatchObject({ type: 'error', code: 'forbidden' });
    expect(store.listFeedback()).toHaveLength(2);

    // Админ удаляет одну запись
    const targetId = lastAdminState.feedback[0]!.id;
    await h.handle(admin.conn, { type: 'admin', target: { login: 'x' }, action: { kind: 'deleteFeedback', id: targetId } });
    expect(result(admin.out).ok).toBe(true);
    expect(store.listFeedback()).toHaveLength(1);

    // Админ очищает весь список
    await h.handle(admin.conn, { type: 'admin', target: { login: 'x' }, action: { kind: 'clearFeedback' } });
    expect(result(admin.out).ok).toBe(true);
    expect(store.listFeedback()).toHaveLength(0);
  });

  it('ограничивает частоту отправки обратной связи', async () => {
    const { h } = setup();
    const guestOut: ServerMessage[] = [];
    const guestConn: Conn = { send: (m) => guestOut.push(m), session: null };

    await h.handle(guestConn, { type: 'feedback', text: 'Первое' });
    await h.handle(guestConn, { type: 'feedback', text: 'Второе' });
    await h.handle(guestConn, { type: 'feedback', text: 'Третье (лимит)' });

    expect(guestOut.map((m) => (m as { ok?: boolean }).ok)).toEqual([true, true, false]);
  });
});

