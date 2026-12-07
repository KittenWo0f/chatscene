import { parseClientMessage } from '@chatscene/shared';
import { describe, expect, it } from 'vitest';
import { makeWorld, run, town } from './helpers.js';

const location = {
  ...town,
  walkable: [{ x: 0, y: 0, w: town.width, h: town.height }],
  obstacles: [],
  entrance: { x: 100, y: 200 },
};

function press(w: ReturnType<typeof makeWorld>, x: number, y: number, now: number): void {
  w.moveCharacterInDirection({ userId: '1', login: 'user1', displayName: 'Игрок', x, y, now });
}

describe('движение клавишами', () => {
  it('проверяет направление из WebSocket и принимает остановку', () => {
    expect(parseClientMessage('{"type":"moveDirection","x":1,"y":-1}')).toEqual({
      type: 'moveDirection', x: 1, y: -1,
    });
    expect(parseClientMessage('{"type":"moveDirection","x":0,"y":0}')).toEqual({
      type: 'moveDirection', x: 0, y: 0,
    });
    for (const x of [2, -10, 0.5, '1', null]) {
      expect(parseClientMessage(JSON.stringify({ type: 'moveDirection', x, y: 0 }))).toBeNull();
    }
  });

  it('идёт по диагонали с обычной скоростью и останавливается после отпускания', () => {
    const w = makeWorld({ location });
    w.tick(0);
    press(w, 1, -1, 0);
    const t = run(w, 0, 1000);
    const moving = w.snapshot()[0]!;
    expect(moving).toMatchObject({ a: 'walk', f: 'r' });
    expect(moving.x).toBeGreaterThan(100);
    expect(moving.y).toBeLessThan(200);
    expect(Math.hypot(moving.x - 100, moving.y - 200)).toBeCloseTo(70, 0);
    press(w, 0, 0, t);
    run(w, t, 3000);
    expect(w.snapshot()[0]).toMatchObject({ a: 'idle', x: moving.x, y: moving.y });
  });

  it('останавливается у препятствия и не проходит сквозь него даже при долгом тике', () => {
    const w = makeWorld({ location: { ...location, obstacles: [{ x: 140, y: 180, w: 12, h: 40 }] } });
    w.tick(0);
    press(w, 1, 0, 0);
    w.tick(1000);
    expect(w.snapshot()[0]!.x).toBeGreaterThan(135);
    expect(w.snapshot()[0]!.x).toBeLessThan(140);
    w.tick(1200);
    expect(w.snapshot()[0]).toMatchObject({ y: 200, a: 'idle' });
  });

  it('останавливается, если перестали приходить обновления направления', () => {
    const w = makeWorld({ location });
    w.tick(0);
    press(w, 1, 0, 0);
    const t = run(w, 0, 3000);
    const stopped = w.snapshot()[0]!;
    expect(stopped.a).toBe('idle');
    run(w, t, 2000);
    expect(w.snapshot()[0]).toMatchObject({ x: stopped.x, y: stopped.y });
  });
});
