import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHARACTER_MAX_HP, SNOWBALL_DAMAGE, parseClientMessage, type ServerMessage } from '@chatscene/shared';
import { describe, expect, it } from 'vitest';
import { createSessionToken } from '../src/auth/token.js';
import { ClientHandler, type Conn } from '../src/net/clientHandler.js';
import { Store } from '../src/store/store.js';
import { makeWorld, run, winter } from './helpers.js';

const secret = 'blacklist-test-secret';
const who = (userId: string, now: number) => ({ userId, login: 'user' + userId, displayName: 'U' + userId, now });

function sessions(store: Store) {
  const handler = new ClientHandler({
    store, adminIds: new Set(), sessionSecret: secret, now: () => 1000,
    catalog: { defaults: ['person1'], selectable: ['person1'], private: [], bot: 'robot' }, applySkin: () => undefined,
  });
  const signIn = (uid: string) => {
    const out: ServerMessage[] = [];
    const conn: Conn = { send: m => out.push(m), session: null };
    const token = createSessionToken({ uid, login: 'user' + uid, name: 'U' + uid }, secret, 1000, 60_000);
    handler.handle(conn, { type: 'auth', token });
    return { out, conn };
  };
  return { handler, signIn };
}

describe('персональный чёрный список', () => {
  it('импортирует записи браузера, синхронизирует только вкладки владельца и переживает новый вход и перезапуск', () => {
    const dir = mkdtempSync(join(tmpdir(), 'chatscene-blacklist-test-'));
    const path = join(dir, 'state.json');
    try {
      const first = sessions(new Store(path));
      const owner = first.signIn('1');
      const otherTab = first.signIn('1');
      const blocked = first.signIn('2');
      const command = parseClientMessage(JSON.stringify({
        type: 'blacklist', action: { kind: 'import', targets: [{ name: '@user2' }], final: true },
      }));
      expect(command).not.toBeNull();
      first.handler.handle(owner.conn, command!);
      expect(otherTab.out.at(-1)).toMatchObject({ type: 'blacklistState', entries: [{ id: '2' }], imported: true });
      expect(blocked.out).toHaveLength(1);
      first.handler.handle(owner.conn, { type: 'logout' });

      const second = sessions(new Store(path));
      const reconnected = second.signIn('1');
      expect(reconnected.out[0]).toMatchObject({ type: 'me', blacklist: [{ key: 'id:2' }], blacklistImported: true });
      expect(second.signIn('2').out[0]).toMatchObject({ type: 'me', blacklist: [] });
      second.handler.handle(reconnected.conn, { type: 'blacklist', action: { kind: 'remove', key: 'id:2' } });
      second.handler.handle(reconnected.conn, command!);
      expect(second.signIn('1').out[0]).toMatchObject({ type: 'me', blacklist: [] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('пропускает снежки в обе стороны, блокирует тост и прямые ссылки, восстанавливает взаимодействие после снятия блока', () => {
    const store = new Store(':memory:');
    // Блокировка введена по логину, которого ещё не было на сцене.
    store.saveBlacklist('1', [{ key: 'name:user2', name: 'user2', addedAt: 0 }], true);
    const world = makeWorld({
      location: winter,
      manualMoveTtlMs: 120_000,
      isBlacklisted: (uid, target) => store.isBlacklisted(uid, target),
    });
    world.moveCharacter({ ...who('1', 0), x: 150, y: 280 });
    world.moveCharacter({ ...who('2', 0), x: 176, y: 280 });
    let t = run(world, 0, 5000);
    world.useBeer(who('1', t), { kind: 'hold', hold: true });
    world.useBeer(who('2', t), { kind: 'hold', hold: true });
    world.useBeer(who('2', t), { kind: 'toast', targetId: '1' });
    expect(world.snapshot().map(c => c.beer)).toEqual(['held', 'held']);

    world.onChat({ ...who('2', t), text: '@user1 привет' });
    world.throwSnowball({ ...who('2', t), x: 150, y: 280 });
    world.throwSnowball({ ...who('1', t), x: 176, y: 280 });
    t = run(world, t, 600);
    expect(world.groupMembers()).toEqual([]);
    expect(world.snapshot().map(c => c.hp)).toEqual([CHARACTER_MAX_HP, CHARACTER_MAX_HP]);
    expect(world.snapshotFrame(t).splashes?.some(s => s.hitId)).toBeFalsy();

    store.saveBlacklist('1', [], true);
    world.throwSnowball({ ...who('2', t), x: 150, y: 280 });
    t = run(world, t, 400);
    expect(world.snapshot().find(c => c.id === '1')?.hp).toBe(CHARACTER_MAX_HP - SNOWBALL_DAMAGE);
    world.useBeer(who('2', t), { kind: 'toast', targetId: '1' });
    expect(world.snapshot()[0]?.beer).toMatchObject({ startedAt: t });
  });
});
