import { describe, expect, it } from 'vitest';
import { SNOWBALL_MAX_RANGE, isWalkable, parseServerMessage, type ChatHistoryItem } from '@chatscene/shared';
import { makeWorld, run, say, town, winter } from './helpers.js';

describe('присутствие', () => {
  it('персонаж появляется на входе по первому сообщению', () => {
    const w = makeWorld();
    say(w, '1', 'привет', 0);
    const [c] = w.snapshot();
    expect(c).toMatchObject({ id: '1', x: town.entrance.x, y: town.entrance.y, b: null });
  });

  it('идёт к точке простоя и остаётся в проходимой зоне', () => {
    const w = makeWorld();
    say(w, '1', 'привет', 0);
    run(w, 0, 20_000);
    const c = w.snapshot()[0]!;
    expect(isWalkable(town, c)).toBe(true);
    expect(c.a).toBe('idle');
  });

  it('молчание дольше TTL: уходит к выходу и исчезает; сообщение продлевает присутствие', () => {
    const w = makeWorld({ presenceTtlMs: 10_000 });
    say(w, '1', 'a', 0);
    say(w, '2', 'b', 0);
    let t = run(w, 0, 8000);
    say(w, '1', 'ещё я', t); // продлевает
    t = run(w, t, 5000); // 13с: 2 ушёл (молчал >10с), 1 ещё нет
    expect(w.has('2')).toBe(true); // уходящий пока виден
    expect(w.activeCount).toBe(1);
    run(w, t, 30_000);
    expect(w.has('2')).toBe(false);
  });

  it('при превышении лимита остаются самые недавно писавшие', () => {
    const w = makeWorld({ maxCharacters: 2 });
    say(w, '1', 'a', 0);
    say(w, '2', 'b', 1000);
    say(w, '3', 'c', 2000);
    expect(w.activeCount).toBe(2);
    run(w, 2000, 60_000);
    expect(w.has('1')).toBe(false);
    expect(w.has('2') && w.has('3')).toBe(true);
  });

  it('боты получают скин-робот, люди — детерминированный скин', () => {
    const w = makeWorld();
    w.onChat({ userId: '9', login: 'MooBot', displayName: 'MooBot', text: 'hi', now: 0 });
    say(w, '1', 'hi', 0);
    const snap = Object.fromEntries(w.snapshot().map((c) => [c.id, c.skin]));
    expect(snap['9']).toBe('robot');
    expect(['person1', 'person2']).toContain(snap['1']);
    const w2 = makeWorld();
    say(w2, '1', 'x', 0);
    expect(w2.snapshot()[0]!.skin).toBe(snap['1']);
  });
});

describe('пауза автоматического движения после действий', () => {
  const player = { userId: '1', login: 'user1', displayName: 'User1' };

  it('останавливает автоматическую ходьбу на время анимации и на 30 секунд после неё', () => {
    const w = makeWorld();
    say(w, '1', 'привет', 0);
    w.tick(0);
    const now = run(w, 0, 400);
    const { x, y } = w.snapshot()[0]!;
    expect(w.snapshot()[0]!.a).toBe('walk');

    w.playAnimation({ ...player, anim: 'dance', now });
    let t = run(w, now, 4000);
    expect(w.snapshot()[0]).toMatchObject({ x, y, a: 'dance' });
    t = run(w, t, 33_800);
    expect(w.snapshot()[0]).toMatchObject({ x, y, a: 'idle' });

    run(w, t, 400);
    expect(w.snapshot()[0]?.a).toBe('walk');
  });

  it('продлевает паузу после нового действия', () => {
    const w = makeWorld({ location: { ...town, enableSnowballs: true } });
    w.useBeer({ ...player, now: 0 }, { kind: 'hold', hold: true });
    w.tick(0);
    const { x, y } = w.snapshot()[0]!;
    const now = run(w, 0, 20_000);
    w.throwSnowball({ ...player, x: x + 40, y, now });

    const t = run(w, now, 29_800);
    expect(w.snapshot()[0]).toMatchObject({ x, y, a: 'idle' });
    run(w, t, 400);
    expect(w.snapshot()[0]?.a).toBe('walk');
  });

  it('не блокирует клик для ходьбы и WASD во время паузы', () => {
    const w = makeWorld();
    w.playAnimation({ ...player, anim: 'dance', now: 0 });
    w.tick(0);
    const { x, y } = town.entrance;

    w.moveCharacter({ ...player, x: x + 80, y, now: 0 });
    const now = run(w, 0, 200);
    const afterClick = w.snapshot()[0]!.x;
    expect(afterClick).toBeGreaterThan(x);

    w.moveCharacterInDirection({ ...player, x: -1, y: 0, now });
    run(w, now, 200);
    expect(w.snapshot()[0]!.x).toBeLessThan(afterClick);
  });
});

describe('облачка', () => {
  it('очередь: сообщения показываются по очереди, потом исчезают', () => {
    const w = makeWorld();
    say(w, '1', 'первое', 0);
    say(w, '1', 'второе', 0);
    w.tick(0);
    expect(w.snapshot()[0]!.b).toBe('первое');
    let t = run(w, 0, 1000);
    expect(w.snapshot()[0]!.b).toBe('первое');
    t = run(w, t, 3000);
    expect(w.snapshot()[0]!.b).toBe('второе');
    run(w, t, 5000);
    expect(w.snapshot()[0]!.b).toBeNull();
  });

  it('длинный текст обрезается при положительном лимите и сохраняется целиком при bubbleMaxChars = 0', () => {
    const w = makeWorld({ bubbleMaxChars: 10 });
    say(w, '1', 'x'.repeat(50), 0);
    w.tick(0);
    expect(Array.from(w.snapshot()[0]!.b!).length).toBe(10);

    const wFull = makeWorld({ bubbleMaxChars: 0 });
    say(wFull, '1', 'y'.repeat(450), 0);
    wFull.tick(0);
    expect(wFull.snapshot()[0]!.b!).toBe('y'.repeat(450));
  });
});

describe('теги и группы', () => {
  it('@тег создаёт группу, участники встают по кругу лицом к центру', () => {
    const w = makeWorld();
    say(w, '1', 'a', 0);
    say(w, '2', 'b', 0);
    let t = run(w, 0, 20_000);
    say(w, '1', '@user2 привет', t);
    t = run(w, t, 30_000);
    expect(w.groupMembers()).toEqual([['1', '2']]);
    const [a, b] = w.snapshot();
    expect(a!.g).toBe(b!.g);
    expect(a!.g).not.toBeNull();
    const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
    expect(d).toBeGreaterThan(10);
    expect(d).toBeLessThan(60);
    // лицом друг к другу
    const left = a!.x < b!.x ? a! : b!;
    const right = left === a ? b! : a!;
    expect(left.f).toBe('r');
    expect(right.f).toBe('l');
  });

  it('тег на отсутствующего на сцене не создаёт группу', () => {
    const w = makeWorld();
    say(w, '1', '@user2 привет', 0);
    run(w, 0, 10_000);
    expect(w.groupMembers()).toEqual([]);
  });

  it('reply связывает так же, как @', () => {
    const w = makeWorld();
    say(w, '1', 'a', 0);
    say(w, '2', 'b', 0);
    say(w, '2', 'ответ', 100, 'user1');
    run(w, 100, 10_000);
    expect(w.groupMembers()).toEqual([['1', '2']]);
  });

  it('когда связь протухает, группа распадается; участники расходятся по своим точкам', () => {
    const w = makeWorld({ tagLinkTtlMs: 20_000 });
    say(w, '1', 'a', 0);
    say(w, '2', 'b', 0);
    let t = run(w, 0, 15_000);
    say(w, '1', '@user2', t);
    t = run(w, t, 10_000);
    expect(w.groupMembers()).toHaveLength(1);
    t = run(w, t, 60_000);
    expect(w.groupMembers()).toEqual([]);
    expect(w.snapshot().every((c) => c.g === null)).toBe(true);
  });

  it('гистерезис: перестроение групп не чаще заданного интервала', () => {
    const w = makeWorld({ groupRebalanceMs: 5000 });
    for (const id of ['1', '2', '3', '4']) say(w, id, 'x', 0);
    let t = run(w, 0, 10_000);
    say(w, '1', '@user2', t);
    t = run(w, t, 400); // группа 1-2 применилась сразу (давно не было перестроений)
    expect(w.groupMembers()).toEqual([['1', '2']]);
    say(w, '3', '@user4', t);
    t = run(w, t, 2000); // < 5 с с прошлого применения — новая группа ждёт
    expect(w.groupMembers()).toEqual([['1', '2']]);
    run(w, t, 4000);
    expect(w.groupMembers()).toEqual([['1', '2'], ['3', '4']]);
  });

  it('связь A-B и B-C даёт общую группу из трёх; id группы сохраняется при росте', () => {
    const w = makeWorld({ groupRebalanceMs: 1000 });
    for (const id of ['1', '2', '3']) say(w, id, 'x', 0);
    let t = run(w, 0, 10_000);
    say(w, '1', '@user2', t);
    t = run(w, t, 2000);
    const gid = w.groupOf('1');
    expect(gid).not.toBeNull();
    say(w, '2', '@user3', t);
    run(w, t, 3000);
    expect(w.groupMembers()).toEqual([['1', '2', '3']]);
    expect(w.groupOf('1')).toBe(gid);
  });

  it('уходящий персонаж покидает группу', () => {
    const w = makeWorld({ presenceTtlMs: 15_000, tagLinkTtlMs: 600_000, groupRebalanceMs: 1000 });
    for (const id of ['1', '2', '3']) say(w, id, 'x', 0);
    say(w, '1', '@user2 @user3', 100);
    let t = run(w, 100, 10_000);
    expect(w.groupMembers()).toEqual([['1', '2', '3']]);
    say(w, '1', 'я тут', t);
    say(w, '2', 'и я', t);
    t = run(w, t, 10_000); // 3 молчит > 15с и уходит
    t = run(w, t, 5000);
    expect(w.groupMembers()).toEqual([['1', '2']]);
  });
});

describe('ручное перемещение кликом', () => {
  it('если персонажа нет на сцене — появляется на входе и идёт в указанную точку (в пределах проходимого поля)', () => {
    const w = makeWorld({ manualMoveTtlMs: 10_000 });
    expect(w.has('42')).toBe(false);
    w.moveCharacter({ userId: '42', login: 'u42', displayName: 'U42', x: 10, y: 10, now: 0 });
    expect(w.has('42')).toBe(true);
    const initial = w.snapshot()[0]!;
    expect(initial).toMatchObject({ x: town.entrance.x, y: town.entrance.y });
    run(w, 0, 8000);
    const moved = w.snapshot()[0]!;
    expect(isWalkable(town, moved)).toBe(true);
    expect(Math.hypot(moved.x - town.entrance.x, moved.y - town.entrance.y)).toBeGreaterThan(20);
  });

  it('после простоя без кликов возвращается к автономному движению', () => {
    const w = makeWorld({ manualMoveTtlMs: 3000 });
    const target = { x: 100, y: 210 };
    w.moveCharacter({ userId: '42', login: 'u42', displayName: 'U42', x: target.x, y: target.y, now: 0 });
    let t = run(w, 0, 2600);
    const atManual = w.snapshot()[0]!;
    expect(Math.hypot(atManual.x - target.x, atManual.y - target.y)).toBeLessThan(10);
    t = run(w, t, 5000); // истёк manualMoveTtlMs — персонаж уходит к своей точке простоя
    const autonomous = w.snapshot()[0]!;
    expect(Math.hypot(autonomous.x - atManual.x, autonomous.y - atManual.y)).toBeGreaterThan(5);
  });
});

describe('цвета ников с Twitch', () => {
  it('сохраняет валидный hex-цвет, игнорирует невалидный и восстанавливает через colorLookup', () => {
    const colors = new Map<string, string>();
    const w = makeWorld({ colorLookup: (id) => colors.get(id) ?? null });
    w.onChat({ userId: '1', login: 'u1', displayName: 'U1', text: 'hi', color: '#FF69B4', now: 0 });
    w.onChat({ userId: '2', login: 'u2', displayName: 'U2', text: 'hi', color: 'red', now: 0 });
    expect(w.snapshot().find((c) => c.id === '1')?.c).toBe('#FF69B4');
    expect(w.snapshot().find((c) => c.id === '2')?.c).toBeUndefined();

    colors.set('3', '#1E90FF');
    w.moveCharacter({ userId: '3', login: 'u3', displayName: 'U3', x: 100, y: 200, now: 10 });
    expect(w.snapshot().find((c) => c.id === '3')?.c).toBe('#1E90FF');

    w.setColor('3', '#00FF7F');
    expect(w.snapshot().find((c) => c.id === '3')?.c).toBe('#00FF7F');
  });
});

describe('роли чата Twitch (стример, модератор, VIP)', () => {
  it('передаёт role в снимок и восстанавливает через roleLookup и broadcasterLogin', () => {
    const roles = new Map<string, 'broadcaster' | 'mod' | 'vip'>();
    const w = makeWorld({
      broadcasterLogin: 'MyStreamer',
      roleLookup: (id) => roles.get(id) ?? null,
    });

    w.onChat({ userId: '1', login: 'mod1', displayName: 'Mod1', text: 'hi', role: 'mod', now: 0 });
    w.onChat({ userId: '2', login: 'vip1', displayName: 'Vip1', text: 'hi', role: 'vip', now: 0 });
    w.onChat({ userId: '3', login: 'viewer', displayName: 'Viewer', text: 'hi', role: null, now: 0 });
    w.moveCharacter({ userId: '4', login: 'mystreamer', displayName: 'MyStreamer', x: 100, y: 200, now: 0 });

    const byId = (id: string) => w.snapshot().find((c) => c.id === id);
    expect(byId('1')?.role).toBe('mod');
    expect(byId('2')?.role).toBe('vip');
    expect(byId('3')?.role).toBeUndefined();
    expect(byId('4')?.role).toBe('broadcaster');

    // Сообщение с сайта без IRC-тегов сохраняет текущую роль, а снятие роли в IRC убирает её
    w.onChat({ userId: '1', login: 'mod1', displayName: 'Mod1', text: 'site msg', now: 10 });
    expect(byId('1')?.role).toBe('mod');
    w.onChat({ userId: '1', login: 'mod1', displayName: 'Mod1', text: 'unmodded', role: null, now: 20 });
    expect(byId('1')?.role).toBeUndefined();

    // roleLookup восстанавливает роль при входе движением
    roles.set('5', 'vip');
    w.moveCharacter({ userId: '5', login: 'vip2', displayName: 'Vip2', x: 100, y: 200, now: 30 });
    expect(byId('5')?.role).toBe('vip');
  });
});

describe('скамейка на зимней локации', () => {
  it('подходит к месту, садится и остаётся после истечения времени ручного движения', () => {
    const w = makeWorld({ location: winter, manualMoveTtlMs: 15_000, presenceTtlMs: 60_000 });
    w.moveCharacter({ userId: '1', login: 'u1', displayName: 'U1', x: 210, y: 330, now: 0 });
    let t = run(w, 0, 1000);
    expect(w.snapshot()[0]?.a).toBe('walk');
    t = run(w, t, 19_000);
    expect(w.snapshot()[0]).toMatchObject({ x: 210, y: 354, a: 'sit' });
    w.moveCharacter({ userId: '1', login: 'u1', displayName: 'U1', x: 190, y: 315, now: t });
    run(w, t, 3000);
    expect(w.snapshot()[0]).toMatchObject({ x: 190, y: 315, a: 'idle' });
  });

  it('резервирует отдельные места по пути и освобождает их при смене цели', () => {
    const w = makeWorld({ location: winter, presenceTtlMs: 60_000 });
    const move = (userId: string, now: number, x = 210, y = 337): void => {
      w.moveCharacter({ userId, login: `u${userId}`, displayName: `U${userId}`, x, y, now });
    };
    move('1', 0);
    move('2', 0);
    move('3', 0);
    const t = run(w, 0, 10_000);
    const [first, second, third] = w.snapshot();
    expect(first).toMatchObject({ x: 210, y: 354, a: 'sit' });
    expect(second).toMatchObject({ x: 230, y: 354, a: 'sit' });
    expect(third?.a).not.toBe('sit');
    move('1', t, 190, 315);
    move('3', t);
    run(w, t, 10_000);
    expect(w.snapshot()[2]).toMatchObject({ x: 210, y: 354, a: 'sit' });
  });

  it('поддерживает несколько скамеек одновременно через location.benches', () => {
    const multiBenchLoc = {
      ...winter,
      obstacles: [...winter.obstacles, { x: 480, y: 332, w: 60, h: 16 }],
      benches: [
        winter.bench!,
        {
          hitArea: { x: 478, y: 318, w: 64, h: 42 },
          seats: [
            { x: 496, y: 350 },
            { x: 524, y: 350 },
          ],
        },
      ],
    };
    const w = makeWorld({ location: multiBenchLoc, manualMoveTtlMs: 20_000, presenceTtlMs: 60_000 });
    w.moveCharacter({ userId: '1', login: 'u1', displayName: 'U1', x: 210, y: 330, now: 0 });
    w.moveCharacter({ userId: '2', login: 'u2', displayName: 'U2', x: 496, y: 330, now: 0 });
    run(w, 0, 20_000);
    const snap = Object.fromEntries(w.snapshot().map((c) => [c.id, c]));
    expect(snap['1']).toMatchObject({ x: 210, y: 354, a: 'sit' });
    expect(snap['2']).toMatchObject({ x: 496, y: 350, a: 'sit' });
  });
});

describe('поиск пути вокруг препятствий (ёлка на зимней локации)', () => {
  it('проходит под кроной по дорожке за основанием ёлки', () => {
    const w = makeWorld({ location: winter, manualMoveTtlMs: 30_000 });
    w.moveCharacter({ userId: '1', login: 'u1', displayName: 'U1', x: 265, y: 233, now: 0 });
    const t = run(w, 0, 6000);
    w.moveCharacter({ userId: '1', login: 'u1', displayName: 'U1', x: 320, y: 233, now: t });
    run(w, t, 3000);
    expect(w.snapshot()[0]).toMatchObject({ x: 320, y: 233 });
  });

  it('обходит ёлку и не застревает при движении с одной стороны на другую', () => {
    const w = makeWorld({ location: winter, manualMoveTtlMs: 30_000 });
    w.moveCharacter({ userId: '1', login: 'u1', displayName: 'U1', x: 180, y: 252, now: 0 });
    let t = run(w, 0, 5000);
    // Цель строго на другой стороне от препятствия ёлки (x: 284..356, y: 244..262)
    w.moveCharacter({ userId: '1', login: 'u1', displayName: 'U1', x: 430, y: 252, now: t });
    for (let i = 0; i < 40; i++) {
      t = run(w, t, 200);
      const c = w.snapshot()[0]!;
      expect(isWalkable(winter, c)).toBe(true);
    }
    const after = w.snapshot()[0]!;
    expect(Math.hypot(after.x - 430, after.y - 252)).toBeLessThan(8);
  });
});

describe('боты-стражники на входе и выходе', () => {
  it('дежурят у входа и выхода, не вступают в @тег-группы, не исчезают и поворачиваются к проходящим', () => {
    const w = makeWorld({
      presenceTtlMs: 5000,
      botLogins: new Set(['moobot', 'streamelements']),
    });
    w.onChat({ userId: 'b1', login: 'moobot', displayName: 'Moobot', text: 'guard1', now: 0 });
    w.onChat({ userId: 'b2', login: 'streamelements', displayName: 'StreamElements', text: 'guard2', now: 0 });
    say(w, 'u1', '@moobot @streamelements привет', 0);

    let t = run(w, 0, 15_000);
    // Боты не должны попадать в группы по @тегу и не должны исчезать по TTL
    expect(w.groupMembers()).toEqual([]);
    expect(w.has('b1')).toBe(true);
    expect(w.has('b2')).toBe(true);
    expect(w.has('u1')).toBe(false); // человек ушёл по presenceTtlMs

    const snap = Object.fromEntries(w.snapshot().map((c) => [c.id, c]));
    const b1 = snap['b1']!;
    const b2 = snap['b2']!;
    expect(Math.hypot(b1.x - town.entrance.x, b1.y - town.entrance.y)).toBeLessThan(60);
    expect(Math.hypot(b2.x - town.exit.x, b2.y - town.exit.y)).toBeLessThan(60);

    // Человек подходит справа от первого стражника — стражник оборачивается направо ('r')
    w.moveCharacter({ userId: 'u2', login: 'u2', displayName: 'U2', x: b1.x + 28, y: b1.y, now: t });
    t = run(w, t, 4000);
    const turned = w.snapshot().find((c) => c.id === 'b1')!;
    expect(turned.f).toBe('r');
  });
});

describe('снежки на зимней локации', () => {
  it('работают только на winter, ограничивают дальность и дают всплеск при попадании', () => {
    const wTown = makeWorld({ location: town });
    wTown.throwSnowball({ userId: '1', login: 'u1', displayName: 'U1', x: 100, y: 200, now: 0 });
    expect(wTown.snapshotFrame(0).snowballs).toBeUndefined();

    const w = makeWorld({ location: winter, manualMoveTtlMs: 20_000 });
    w.moveCharacter({ userId: '1', login: 'u1', displayName: 'U1', x: 150, y: 280, now: 0 });
    w.moveCharacter({ userId: '2', login: 'u2', displayName: 'U2', x: 220, y: 280, now: 0 });
    let t = run(w, 0, 5000);

    // Слишком далёкий бросок режется до SNOWBALL_MAX_RANGE
    w.throwSnowball({ userId: '1', login: 'u1', displayName: 'U1', x: 600, y: 280, now: t });
    const startFrame = w.snapshotFrame(t);
    expect(startFrame.snowballs).toHaveLength(1);

    const thrower = w.snapshot().find((c) => c.id === '1')!;
    let hitSplash = false;
    for (let i = 0; i < 15; i++) {
      t += 50;
      w.tick(t);
      const fr = w.snapshotFrame(t);
      for (const b of fr.snowballs ?? []) {
        expect(Math.hypot(b.x - thrower.x, b.y - thrower.y)).toBeLessThanOrEqual(SNOWBALL_MAX_RANGE + 1);
      }
      if (fr.splashes?.some((sp) => sp.hitId === '2')) {
        hitSplash = true;
        break;
      }
    }
    expect(hitSplash).toBe(true);
  });
});

describe('история чата', () => {
  it('передаёт очищенное сообщение в onChatMessage и игнорирует скрытых и пустые строки', () => {
    const logged: ChatHistoryItem[] = [];
    const w = makeWorld({ onChatMessage: (e) => logged.push(e) });
    w.setHidden('2', true);
    w.onChat({ userId: '2', login: 'hidden', displayName: 'Hidden', text: 'не должно попасть', now: 100 });
    w.onChat({ userId: '1', login: 'alice', displayName: 'Alice', text: '   ', now: 200 });
    w.onChat({
      userId: '1',
      login: 'alice',
      displayName: 'Alice',
      text: '  привет  Kappa  ',
      emotes: [{ start: 10, end: 14, url: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0' }],
      color: '#ff5500',
      role: 'mod',
      now: 300,
    });
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({
      userId: '1',
      name: 'Alice',
      text: 'привет Kappa',
      color: '#ff5500',
      role: 'mod',
      ts: 300,
      emotes: [{ s: 7, l: 5, u: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0' }],
    });
  });

  it('не дублирует сообщение с одинаковым messageId, но пропускает разные сообщения с тем же текстом', () => {
    const logged: ChatHistoryItem[] = [];
    const w = makeWorld({ onChatMessage: (e) => logged.push(e) });
    w.onChat({ messageId: 'tw-1', userId: '1', login: 'alice', displayName: 'Alice', text: 'привет', now: 1000 });
    w.onChat({ messageId: 'tw-1', userId: '1', login: 'alice', displayName: 'Alice', text: 'привет', now: 2600 });
    w.onChat({ messageId: 'tw-2', userId: '1', login: 'alice', displayName: 'Alice', text: 'привет', now: 3000 });
    expect(logged).toHaveLength(2);
    expect(logged.map((m) => m.twitchId)).toEqual(['tw-1', 'tw-2']);
  });

  it('parseServerMessage строго проверяет chatHistory и chatMessage', () => {
    const validMsg = {
      id: 'cm1',
      userId: '1',
      name: 'Alice',
      text: 'hi Kappa',
      color: '#112233',
      role: 'vip',
      ts: 12345,
      emotes: [{ s: 3, l: 5, u: 'https://cdn.7tv.app/emote/abc/1x.webp' }],
    };
    expect(parseServerMessage(JSON.stringify({ type: 'chatMessage', message: validMsg }))).toEqual({
      type: 'chatMessage',
      message: validMsg,
    });
    expect(parseServerMessage(JSON.stringify({ type: 'chatHistory', messages: [validMsg] }))).toEqual({
      type: 'chatHistory',
      messages: [validMsg],
    });
    // Запрещённый хост эмоута или невалидный цвет отклоняются
    expect(
      parseServerMessage(
        JSON.stringify({
          type: 'chatMessage',
          message: { ...validMsg, emotes: [{ s: 0, l: 2, u: 'https://evil.example/a.png' }] },
        }),
      ),
    ).toBeNull();
    expect(parseServerMessage(JSON.stringify({ type: 'chatMessage', message: { ...validMsg, color: 'red' } }))).toBeNull();
    expect(
      parseServerMessage(
        JSON.stringify({
          type: 'emoteCatalog',
          emotes: [{ name: 'Kappa', url: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0', source: 'twitch' }],
        }),
      ),
    ).toEqual({
      type: 'emoteCatalog',
      emotes: [{ name: 'Kappa', url: 'https://static-cdn.jtvnw.net/emoticons/v2/25/default/dark/1.0', source: 'twitch' }],
    });
    expect(
      parseServerMessage(
        JSON.stringify({
          type: 'emoteCatalog',
          emotes: [{ name: 'Bad', url: 'https://evil.example/x.png' }],
        }),
      ),
    ).toBeNull();
  });
});
