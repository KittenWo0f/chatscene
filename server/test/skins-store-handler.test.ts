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

describe('World + выбранный скин', () => {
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
});
