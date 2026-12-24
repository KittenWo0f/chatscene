import { parseClientMessage } from '@chatscene/shared';
import { describe, expect, it } from 'vitest';
import { makeWorld, town } from './helpers.js';

const control = (userId: string, now = 0) => ({ userId, login: userId, displayName: userId, now });
const toggle = { kind: 'toggle' } as const;
const ride = { kind: 'ride', ownerId: 'owner' } as const;

function setup() {
  const world = makeWorld({ location: { ...town, entrance: { x: 180, y: 300 } } });
  world.useSled(control('owner'), toggle);
  for (const id of ['rider', 'other']) {
    world.moveCharacter({ ...control(id), x: 180, y: 300 });
  }
  world.tick(0);
  return world;
}

describe('Санки', () => {
  it('проверяет команды', () => {
    for (const action of [toggle, ride]) {
      const message = { type: 'sled', action };
      expect(parseClientMessage(JSON.stringify(message))).toEqual(message);
    }
    expect(parseClientMessage('{"type":"sled","action":{"kind":"ride"}}')).toBeNull();
  });

  it('везёт одного пассажира и высаживает его при повторном нажатии', () => {
    const world = setup();
    const initial = world.snapshot()[1]!.sled!;
    expect(initial.riderId).toBeNull();
    world.useSled(control('owner'), ride);
    world.useSled(control('rider'), ride);
    world.useSled(control('other'), ride);
    world.moveCharacterInDirection({ ...control('owner'), x: 1, y: 0 });
    world.tick(200);
    const [, owner, rider] = world.snapshot();
    expect(owner!.sled!.x).toBeGreaterThan(initial.x);
    expect(owner!.sled!.riderId).toBe('rider');
    expect(rider).toMatchObject({ a: 'sit', x: owner!.sled!.x, y: owner!.sled!.y });
    world.useSled(control('owner', 201), toggle);
    expect(world.snapshot()[1]!.sled).toBeUndefined();
    expect(world.snapshot()[2]!.a).toBe('idle');
  });

  it('плавно проходит разворот и скользит после остановки', () => {
    const world = setup();
    const move = (x: number, now: number) => world.moveCharacterInDirection({ ...control('owner', now), x, y: 0 });
    move(1, 0);
    world.tick(200);
    move(-1, 200);
    let previous = world.snapshot()[1]!.sled!;
    for (let now = 250; now <= 1200; now += 50) {
      world.tick(now);
      const owner = world.snapshot()[1]!;
      const sled = owner.sled!;
      expect(Math.hypot(sled.x - owner.x, sled.y - owner.y)).toBeLessThanOrEqual(42.1);
      expect(Math.hypot(sled.x - previous.x, sled.y - previous.y)).toBeLessThan(14);
      previous = sled;
    }
    expect(previous.x).toBeGreaterThan(world.snapshot()[1]!.x);
    move(0, 1200);
    world.tick(1300);
    const stopped = world.snapshot()[1]!.sled!;
    expect(stopped.x).toBeLessThan(previous.x);
    world.tick(1800);
    expect(stopped.x - world.snapshot()[1]!.sled!.x).toBeLessThan(3);
  });

  it('освобождает место при движении пассажира и при уходе владельца', () => {
    const world = setup();
    world.useSled(control('rider'), ride);
    world.moveCharacter({ ...control('rider'), x: 230, y: 300 });
    expect(world.snapshot()[1]!.sled!.riderId).toBeNull();
    world.useSled(control('rider'), ride);
    world.kick('owner');
    expect(world.snapshot()[1]!.sled).toBeUndefined();
    expect(world.snapshot()[2]!.a).toBe('idle');
  });

  it('учитывает блокировку между игроками', () => {
    const world = makeWorld({ isBlacklisted: () => true });
    world.useSled(control('owner'), toggle);
    world.moveCharacter({ ...control('rider'), x: 6, y: 300 });
    world.useSled(control('rider'), ride);
    expect(world.snapshot()[0]!.sled!.riderId).toBeNull();
  });
});
