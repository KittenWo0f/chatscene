import {
  CHARACTER_MAX_HP,
  KNOCKOUT_DURATION_MS,
  KNOCKOUT_REVIVE_HP,
  SWORD_COOLDOWN_MS,
  SWORD_DAMAGE,
  SWORD_MAX_RANGE,
  parseClientMessage,
  type ServerMessage,
} from '@chatscene/shared';
import { describe, expect, it } from 'vitest';
import { createSessionToken } from '../src/auth/token.js';
import { ClientHandler, type Conn } from '../src/net/clientHandler.js';
import { Store } from '../src/store/store.js';
import { makeWorld, run, town, winter } from './helpers.js';

const who = (userId: string, now: number) => ({
  userId,
  login: `user${userId}`,
  displayName: `User${userId}`,
  now,
});

describe('протокол и мир: меч модератора', () => {
  it('parseClientMessage принимает валидную команду sword и отклоняет некорректные координаты', () => {
    expect(parseClientMessage(JSON.stringify({ type: 'sword', x: 120, y: 240 }))).toEqual({
      type: 'sword',
      x: 120,
      y: 240,
    });
    expect(parseClientMessage(JSON.stringify({ type: 'sword', x: null, y: 240 }))).toBeNull();
    expect(parseClientMessage(JSON.stringify({ type: 'sword', x: 120, y: 'bad' }))).toBeNull();
  });

  it('не пускает обычных зрителей, VIP и стримера бить мечом', () => {
    const w = makeWorld({ location: town, manualMoveTtlMs: 120_000 });
    w.onChat({ ...who('1', 0), role: null, text: 'hi' });
    w.onChat({ ...who('2', 0), role: 'vip', text: 'hi' });
    w.onChat({ ...who('3', 0), role: 'broadcaster', text: 'hi' });
    w.onChat({ ...who('4', 0), role: null, text: 'target' });
    w.moveCharacter({ ...who('1', 0), x: 160, y: 260 });
    w.moveCharacter({ ...who('2', 0), x: 165, y: 260 });
    w.moveCharacter({ ...who('3', 0), x: 170, y: 260 });
    w.moveCharacter({ ...who('4', 0), x: 182, y: 260 });
    const t = run(w, 0, 5000);

    w.swingSword({ ...who('1', t), x: 182, y: 260 });
    w.swingSword({ ...who('2', t), x: 182, y: 260 });
    w.swingSword({ ...who('3', t), x: 182, y: 260 });

    const frame = w.snapshotFrame(t);
    expect(frame.swordSlashes).toBeUndefined();
    const target = w.snapshot().find((c) => c.id === '4')!;
    expect(target.hp).toBe(CHARACTER_MAX_HP);
    expect(target.ko).toBeUndefined();
  });

  it('модератор сносит всё здоровье с одного попадания и отправляет цель в нокаут', () => {
    expect(SWORD_DAMAGE).toBe(CHARACTER_MAX_HP);

    const w = makeWorld({ location: town, manualMoveTtlMs: 120_000 });
    w.onChat({ ...who('1', 0), role: 'mod', text: 'mod here' });
    w.moveCharacter({ ...who('1', 0), x: 160, y: 260 });
    w.moveCharacter({ ...who('2', 0), x: 160 + SWORD_MAX_RANGE - 6, y: 260 });
    let t = run(w, 0, 5000);

    w.useBeer(who('1', t), { kind: 'hold', hold: true });
    w.useBeer(who('2', t), { kind: 'hold', hold: true });
    w.tick(t);

    const targetBefore = w.snapshot().find((c) => c.id === '2')!;
    w.swingSword({ ...who('1', t), x: targetBefore.x, y: targetBefore.y });

    const frame = w.snapshotFrame(t);
    expect(frame.swordSlashes).toHaveLength(1);
    expect(frame.swordSlashes?.[0]).toMatchObject({
      fromId: '1',
      hitId: '2',
      hx: targetBefore.x,
      hy: targetBefore.y,
    });

    const koStart = t;
    const mod = w.snapshot().find((c) => c.id === '1')!;
    const victim = w.snapshot().find((c) => c.id === '2')!;
    expect(mod.beer).toBeUndefined();
    expect(victim.hp).toBe(0);
    expect(victim.ko).toBe(true);
    expect(victim.beer).toBeUndefined();

    // Во время нокаута жертва не может двигаться, ровно через 10 секунд встаёт с половиной HP
    w.moveCharacter({ ...who('2', t), x: 240, y: 260 });
    t = run(w, t, KNOCKOUT_DURATION_MS);
    expect(t).toBe(koStart + KNOCKOUT_DURATION_MS);
    const revived = w.snapshot().find((c) => c.id === '2')!;
    expect(revived.ko).toBeUndefined();
    expect(revived.hp).toBe(KNOCKOUT_REVIVE_HP);
  });

  it('учитывает дальность меча, препятствия, чёрный список и перезарядку', () => {
    const store = new Store(':memory:');
    store.setRole('1', 'mod');
    store.saveBlacklist('1', [{ key: 'id:3', name: 'user3', addedAt: 0 }], true);

    const w = makeWorld({
      location: winter,
      manualMoveTtlMs: 120_000,
      roleLookup: (id) => store.getRole(id),
      isBlacklisted: (uid, target) => store.isBlacklisted(uid, target),
    });

    w.moveCharacter({ ...who('1', 0), x: 160, y: 280 });
    w.moveCharacter({ ...who('2', 0), x: 160 + SWORD_MAX_RANGE + 20, y: 280 });
    w.moveCharacter({ ...who('3', 0), x: 185, y: 280 });
    let t = run(w, 0, 5000);

    // Цель 2 слишком далеко, цель 3 в чёрном списке — оба не получают урон
    const far = w.snapshot().find((c) => c.id === '2')!;
    w.swingSword({ ...who('1', t), x: far.x, y: far.y });
    const blocked = w.snapshot().find((c) => c.id === '3')!;
    t += SWORD_COOLDOWN_MS;
    w.swingSword({ ...who('1', t), x: blocked.x, y: blocked.y });

    expect(w.snapshot().find((c) => c.id === '2')?.hp).toBe(CHARACTER_MAX_HP);
    expect(w.snapshot().find((c) => c.id === '3')?.hp).toBe(CHARACTER_MAX_HP);

    // Ставим 2 вплотную и проверяем кулдаун: второй удар до истечения SWORD_COOLDOWN_MS игнорируется
    w.moveCharacter({ ...who('2', t), x: 185, y: 280 });
    t = run(w, t, 2000);
    store.saveBlacklist('1', [], true);

    const near2 = w.snapshot().find((c) => c.id === '2')!;
    w.swingSword({ ...who('1', t), x: near2.x, y: near2.y });
    expect(w.snapshot().find((c) => c.id === '2')?.ko).toBe(true);

    const near3 = w.snapshot().find((c) => c.id === '3')!;
    w.swingSword({ ...who('1', t + 300), x: near3.x, y: near3.y });
    expect(w.snapshot().find((c) => c.id === '3')?.hp).toBe(CHARACTER_MAX_HP);

    w.swingSword({ ...who('1', t + SWORD_COOLDOWN_MS + 50), x: near3.x, y: near3.y });
    expect(w.snapshot().find((c) => c.id === '3')?.ko).toBe(true);
  });
});

describe('ClientHandler: доступ к мечу модератора', () => {
  const secret = 'sword-handler-test-secret';

  it('передаёт role в me, запрещает sword обычным пользователям и пускает модератора', () => {
    const store = new Store(':memory:');
    store.setRole('1', 'mod');
    let now = 10_000;
    const swings: Array<{ userId: string; x: number; y: number; now: number }> = [];

    const handler = new ClientHandler({
      store,
      adminIds: new Set(),
      sessionSecret: secret,
      now: () => now,
      catalog: { defaults: ['person1'], selectable: ['person1'], private: [], bot: 'robot' },
      applySkin: () => undefined,
      canUseSword: (uid) => store.getRole(uid) === 'mod',
      swingSword: (user, x, y) => {
        swings.push({ userId: user.userId, x, y, now });
      },
    });

    const connect = (uid: string) => {
      const out: ServerMessage[] = [];
      const conn: Conn = { send: (m) => out.push(m), session: null };
      const token = createSessionToken({ uid, login: `u${uid}`, name: `U${uid}` }, secret, now, 60_000);
      handler.handle(conn, { type: 'auth', token });
      return { conn, out };
    };

    const mod = connect('1');
    const viewer = connect('2');

    expect(mod.out[0]).toMatchObject({ type: 'me', role: 'mod' });
    expect(viewer.out[0]).toMatchObject({ type: 'me' });
    expect((viewer.out[0] as { role?: unknown }).role).toBeUndefined();

    handler.handle(viewer.conn, { type: 'sword', x: 200, y: 250 });
    expect(viewer.out.at(-1)).toMatchObject({ type: 'error', code: 'forbidden' });
    expect(swings).toHaveLength(0);

    handler.handle(mod.conn, { type: 'sword', x: 200, y: 250 });
    expect(swings).toEqual([{ userId: '1', x: 200, y: 250, now }]);

    // Повышение роли до mod через store сразу даёт доступ даже без повторного входа
    store.setRole('2', 'mod');
    now += SWORD_COOLDOWN_MS + 100;
    handler.handle(viewer.conn, { type: 'sword', x: 210, y: 250 });
    expect(swings).toHaveLength(2);
    expect(swings[1]).toMatchObject({ userId: '2', x: 210, y: 250 });
  });
});
