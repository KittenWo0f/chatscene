import {
  CHARACTER_MAX_HP,
  HP_REGEN_DELAY_MS,
  KNOCKOUT_DURATION_MS,
  KNOCKOUT_REVIVE_HP,
  SNOWBALL_DAMAGE,
  type ChatHistoryItem,
} from '@chatscene/shared';
import { describe, expect, it } from 'vitest';
import { makeWorld, run, winter } from './helpers.js';

function throwAndHit(
  w: ReturnType<typeof makeWorld>,
  fromId: string,
  targetId: string,
  startNow: number,
): number {
  const prevSplashIds = new Set(
    (w.snapshotFrame(startNow).splashes ?? []).map((sp) => sp.id),
  );
  const target = w.snapshot().find((c) => c.id === targetId)!;
  w.throwSnowball({
    userId: fromId,
    login: `user${fromId}`,
    displayName: `User${fromId}`,
    x: target.x,
    y: target.y,
    now: startNow,
  });
  let t = startNow;
  for (let i = 0; i < 30; i++) {
    t += 50;
    w.tick(t);
    const splashes = w.snapshotFrame(t).splashes ?? [];
    if (splashes.some((sp) => !prevSplashIds.has(sp.id) && sp.hitId === targetId)) {
      return t;
    }
  }
  return t;
}

describe('здоровье, регенерация и нокаут от снежков', () => {
  it('тратит всё здоровье за 10 попаданий и регенерирует через 5 секунд без урона', () => {
    const w = makeWorld({ location: winter, manualMoveTtlMs: 120_000 });
    w.moveCharacter({ userId: '1', login: 'u1', displayName: 'U1', x: 150, y: 280, now: 0 });
    w.moveCharacter({ userId: '2', login: 'u2', displayName: 'U2', x: 200, y: 280, now: 0 });
    let t = run(w, 0, 5000);

    expect(w.snapshot().find((c) => c.id === '2')?.hp).toBe(CHARACTER_MAX_HP);

    // 1 попадание — 10 урона
    t = throwAndHit(w, '1', '2', t);
    const afterOneHit = w.snapshot().find((c) => c.id === '2')!;
    expect(afterOneHit.hp).toBe(CHARACTER_MAX_HP - SNOWBALL_DAMAGE);
    expect(afterOneHit.ko).toBeUndefined();

    // В течение 4.8 с регенерация ещё не начинается
    t = run(w, t, HP_REGEN_DELAY_MS - 200);
    expect(w.snapshot().find((c) => c.id === '2')?.hp).toBe(CHARACTER_MAX_HP - SNOWBALL_DAMAGE);

    // После 5 с здоровье начинает восстанавливаться
    t = run(w, t, 800);
    const afterRegen = w.snapshot().find((c) => c.id === '2')!;
    expect(afterRegen.hp).toBeGreaterThan(CHARACTER_MAX_HP - SNOWBALL_DAMAGE);

    // Повторное попадание снова сбрасывает таймер регенерации (на 3 с урон не даёт расти HP)
    t = throwAndHit(w, '1', '2', t);
    const rightAfterSecond = w.snapshot().find((c) => c.id === '2')!.hp!;
    expect(rightAfterSecond).toBeLessThan(afterRegen.hp!);
    t = run(w, t, 3000);
    expect(w.snapshot().find((c) => c.id === '2')!.hp).toBeCloseTo(rightAfterSecond, 1);

    // До полного восстановления, затем 10 попаданий подряд сносят 100% HP
    t = run(w, t, 10_000);
    expect(w.snapshot().find((c) => c.id === '2')?.hp).toBe(CHARACTER_MAX_HP);

    for (let i = 1; i <= 9; i++) {
      t = throwAndHit(w, '1', '2', t);
      const mid = w.snapshot().find((c) => c.id === '2')!;
      expect(mid.hp).toBe(CHARACTER_MAX_HP - i * SNOWBALL_DAMAGE);
      expect(mid.ko).toBeUndefined();
    }

    // 10-е попадание опускает HP до 0 и вызывает нокаут
    t = throwAndHit(w, '1', '2', t);
    const koChar = w.snapshot().find((c) => c.id === '2')!;
    expect(koChar.hp).toBe(0);
    expect(koChar.ko).toBe(true);
  });

  it('держит персонажа в нокауте 10 с, блокирует движение/действия, разрешает чат и встаёт с половиной HP', () => {
    const logged: ChatHistoryItem[] = [];
    const w = makeWorld({
      location: winter,
      manualMoveTtlMs: 120_000,
      onChatMessage: (e) => logged.push(e),
    });
    w.moveCharacter({ userId: '1', login: 'u1', displayName: 'U1', x: 150, y: 280, now: 0 });
    w.moveCharacter({ userId: '2', login: 'u2', displayName: 'U2', x: 200, y: 280, now: 0 });
    w.moveCharacter({ userId: '3', login: 'u3', displayName: 'U3', x: 215, y: 280, now: 0 });
    let t = run(w, 0, 5000);

    // Перед нокаутом держит пиво и танцует
    w.useBeer({ userId: '2', login: 'u2', displayName: 'U2', now: t }, { kind: 'hold', hold: true });
    w.useBeer({ userId: '3', login: 'u3', displayName: 'U3', now: t }, { kind: 'hold', hold: true });
    w.playAnimation({ userId: '2', login: 'u2', displayName: 'U2', anim: 'dance', now: t });
    w.tick(t);

    for (let i = 0; i < 10; i++) {
      t = throwAndHit(w, '1', '2', t);
    }

    const koStart = t;
    const fallen = w.snapshot().find((c) => c.id === '2')!;
    expect(fallen.hp).toBe(0);
    expect(fallen.ko).toBe(true);
    expect(fallen.beer).toBeUndefined();

    // Во время нокаута все движения и действия на сцене заблокированы
    w.moveCharacter({ userId: '2', login: 'u2', displayName: 'U2', x: 260, y: 280, now: t });
    w.moveCharacterInDirection({ userId: '2', login: 'u2', displayName: 'U2', x: 1, y: 0, now: t });
    w.throwSnowball({ userId: '2', login: 'u2', displayName: 'U2', x: 150, y: 280, now: t });
    w.playAnimation({ userId: '2', login: 'u2', displayName: 'U2', anim: 'cheer', now: t });
    w.useBeer({ userId: '2', login: 'u2', displayName: 'U2', now: t }, { kind: 'hold', hold: true });
    w.useBeer({ userId: '3', login: 'u3', displayName: 'U3', now: t }, { kind: 'toast', targetId: '2' });

    // Но писать в чат можно (и пузырь над головой тоже появляется)
    w.onChat({ userId: '2', login: 'u2', displayName: 'U2', text: 'ай сбили Kappa', now: t });
    w.tick(t);
    expect(logged).toHaveLength(1);
    expect(logged[0]?.text).toBe('ай сбили Kappa');
    expect(w.snapshot().find((c) => c.id === '2')?.b).toBe('ай сбили Kappa');

    t = run(w, t, 5000);
    const midKo = w.snapshot().find((c) => c.id === '2')!;
    expect(midKo.ko).toBe(true);
    expect(midKo.hp).toBe(0);
    expect(midKo.x).toBe(fallen.x);
    expect(midKo.y).toBe(fallen.y);
    expect(midKo.beer).toBeUndefined();
    expect(midKo.a).toBe('idle');

    // Через 10 секунд после падения персонаж встаёт с половиной HP
    const remaining = koStart + KNOCKOUT_DURATION_MS - t;
    t = run(w, t, remaining);
    const revived = w.snapshot().find((c) => c.id === '2')!;
    expect(revived.ko).toBeUndefined();
    expect(revived.hp).toBe(KNOCKOUT_REVIVE_HP);

    // После подъёма управление снова работает
    w.moveCharacter({ userId: '2', login: 'u2', displayName: 'U2', x: 240, y: 280, now: t });
    t = run(w, t, 1000);
    const moved = w.snapshot().find((c) => c.id === '2')!;
    expect(moved.x).toBeGreaterThan(fallen.x);
  });
});
