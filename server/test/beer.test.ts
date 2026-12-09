import { BEER_SHATTER_MS, BEER_TOAST_MS, parseClientMessage, type BeerAction } from '@chatscene/shared';
import { describe, expect, it } from 'vitest';
import { makeWorld, run, town, winter } from './helpers.js';

type TestWorld = ReturnType<typeof makeWorld>;
const control = (userId: string, now: number) => ({ userId, login: userId, displayName: userId, now });
const beer = (w: TestWorld, id: string, now: number, action: BeerAction = { kind: 'hold', hold: true }) =>
  w.useBeer(control(id, now), action);
const move = (w: TestWorld, id: string, x: number, y: number, now: number) =>
  w.moveCharacter({ ...control(id, now), x, y });
const toast = (w: TestWorld, now: number, targetId = 'two') => beer(w, 'one', now, { kind: 'toast', targetId });

describe('парное действие с кружками', () => {
  it('проверяет формат команд от клиента', () => {
    expect(parseClientMessage('{"type":"beer","action":{"kind":"hold","hold":true}}'))
      .toEqual({ type: 'beer', action: { kind: 'hold', hold: true } });
    expect(parseClientMessage('{"type":"beer","action":{"kind":"toast","targetId":"two"}}'))
      .toEqual({ type: 'beer', action: { kind: 'toast', targetId: 'two' } });
    for (const action of [{ kind: 'hold', hold: 'true' }, { kind: 'toast', targetId: '' }, { kind: 'toast', targetId: 'a/b' }, null]) {
      expect(parseClientMessage(JSON.stringify({ type: 'beer', action }))).toBeNull();
    }
  });

  it('требует две кружки и небольшую дистанцию, запускает общий тост и убирает обе кружки в конце', () => {
    const w = makeWorld({ location: { ...town, entrance: { x: 190, y: 280 } } });
    beer(w, 'one', 0);
    move(w, 'one', 240, 280, 0);
    move(w, 'two', 300, 280, 0);
    let now = run(w, 0, 3000);
    toast(w, now);
    expect(w.snapshot().map((c) => c.beer)).toEqual(['held', undefined]);
    beer(w, 'two', now);
    toast(w, now);
    expect(w.snapshot().map((c) => c.beer)).toEqual(['held', 'held']);

    move(w, 'one', 272, 280, now);
    now = run(w, now, 800);
    toast(w, now, 'one');
    expect(w.snapshot().map((c) => c.beer)).toEqual(['held', 'held']);
    toast(w, now);
    const started = w.snapshotFrame(now).characters;
    expect(started[0]).toMatchObject({ f: 'r', beer: { startedAt: now, elapsedMs: 0, spark: true } });
    expect(started[1]).toMatchObject({ f: 'l', beer: { startedAt: now, elapsedMs: 0, spark: false } });
    move(w, 'one', 200, 320, now + 50);
    beer(w, 'two', now + 70, { kind: 'hold', hold: false });
    w.tick(now + 600);
    const raised = w.snapshotFrame(now + 600).characters;
    expect(raised.map((c) => [c.x, c.y])).toEqual(started.map((c) => [c.x, c.y]));
    expect(raised[0]?.beer).toMatchObject({ elapsedMs: 600 });
    expect(raised[1]?.beer).toMatchObject({ elapsedMs: 600 });

    w.tick(now + BEER_SHATTER_MS);
    expect(w.snapshot().map((c) => c.beer)).toEqual([
      { startedAt: now, elapsedMs: BEER_SHATTER_MS, spark: true },
      { startedAt: now, elapsedMs: BEER_SHATTER_MS, spark: false },
    ]);
    w.tick(now + BEER_TOAST_MS);
    expect(w.snapshot().map((c) => c.beer)).toEqual([undefined, undefined]);
    beer(w, 'one', now + BEER_TOAST_MS + 1);
    expect(w.snapshot()[0]?.beer).toBe('held');
  });

  it('не запускает тост через препятствие и отменяет начатый тост при уходе партнёра', () => {
    const w = makeWorld({ location: { ...town, entrance: { x: 290, y: 280 } } });
    for (const id of ['one', 'two']) beer(w, id, 0);
    const now = run(w, 0, 200);
    toast(w, now);
    expect(w.snapshot()[0]?.beer).toMatchObject({ spark: true });
    w.setHidden('two', true);
    expect(w.snapshot()[0]?.beer).toBe('held');
    w.setLocation(winter);
    expect(w.snapshot()[0]?.beer).toBeUndefined();

    const blocked = makeWorld({
      location: { ...town, entrance: { x: 300, y: 280 }, obstacles: [{ x: 309, y: 264, w: 8, h: 31 }] },
    });
    beer(blocked, 'one', 0);
    beer(blocked, 'two', 0);
    move(blocked, 'one', 300, 280, 0);
    move(blocked, 'two', 327, 280, 0);
    const when = run(blocked, 0, 3000);
    expect(blocked.snapshot()[1]?.x).toBe(327);
    toast(blocked, when);
    expect(blocked.snapshot().map((c) => c.beer)).toEqual(['held', 'held']);
  });
});
