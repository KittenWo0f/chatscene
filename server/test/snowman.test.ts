import {
  SNOWMAN_BREAK_WINDUP_MS,
  SNOWMAN_HITS_TO_BREAK,
  SNOWMAN_RESET_MS,
  snowmanScale,
} from '@chatscene/shared';
import { describe, expect, it } from 'vitest';
import { SnowballSim } from '../src/sim/snowballs.js';
import { makeWorld, town, winter } from './helpers.js';

const target = { x: 432, y: 348 };

function shoot(sim: SnowballSim, now: number, x = target.x, y = target.y - 17, fromX = 337): void {
  sim.throwFrom('player', fromX, 331, 'r', x, y, winter.width, winter.height, now);
}

describe('снеговик на зимней площади', () => {
  it('растёт за каждое попадание и рассыпается после двадцатого', () => {
    const sim = new SnowballSim(target);
    expect(SNOWMAN_HITS_TO_BREAK).toBe(20);
    expect(sim.snapshot(0).snowman).toEqual({ hits: 0 });

    let now = 0;
    for (let hits = 1; hits <= SNOWMAN_HITS_TO_BREAK; hits++) {
      shoot(sim, now);
      sim.update(now + 800, []);
      const frame = sim.snapshot(now + 800);
      expect(frame.snowman?.hits).toBe(hits);
      expect(frame.snowballs).toBeUndefined();
      expect(snowmanScale(hits)).toBeGreaterThan(snowmanScale(hits - 1));
      expect(frame.snowman?.breakElapsedMs).toBe(hits === SNOWMAN_HITS_TO_BREAK ? 0 : undefined);
      now += 800;
    }

    shoot(sim, now);
    sim.update(now + 800, []);
    expect(sim.snapshot(now + 800).snowman).toEqual({ hits: 20, breakElapsedMs: 800 });
    expect(sim.snapshot(now + SNOWMAN_BREAK_WINDUP_MS).snowman?.breakElapsedMs).toBe(SNOWMAN_BREAK_WINDUP_MS);
    sim.update(now + SNOWMAN_RESET_MS, []);
    expect(sim.snapshot(now + SNOWMAN_RESET_MS).snowman).toEqual({ hits: 0 });

    shoot(sim, now + SNOWMAN_RESET_MS + 100);
    sim.update(now + SNOWMAN_RESET_MS + 900, []);
    expect(sim.snapshot(now + SNOWMAN_RESET_MS + 900).snowman).toEqual({ hits: 1 });
  });

  it('не растёт от промаха, броска вне дальности или попадания в другого персонажа', () => {
    const sim = new SnowballSim(target);
    shoot(sim, 0, target.x + 35, target.y - 32);
    sim.update(800, []);
    shoot(sim, 900, target.x, target.y - 17, 15);
    sim.update(1700, []);
    shoot(sim, 1800);
    sim.update(2600, [{ id: 'other', pos: { x: 385, y: 331 }, leaving: false }]);
    expect(sim.snapshot(2600).splashes?.[0]?.hitId).toBe('other');
    expect(sim.snapshot(2600).snowman).toEqual({ hits: 0 });
  });

  it('сбрасывает состояние при смене локации и не отправляет снеговика вне зимней площади', () => {
    const world = makeWorld({ location: { ...winter, entrance: { x: 337, y: 331 } } });
    world.throwSnowball({ userId: 'player', login: 'test-player', displayName: 'Игрок', x: target.x, y: target.y - 16, now: 0 });
    world.tick(800);
    expect(world.snapshotFrame(800).snowman).toEqual({ hits: 1 });
    world.setLocation(town);
    expect(world.snapshotFrame(801).snowman).toBeUndefined();
    world.setLocation(winter);
    expect(world.snapshotFrame(802).snowman).toEqual({ hits: 0 });
  });
});
