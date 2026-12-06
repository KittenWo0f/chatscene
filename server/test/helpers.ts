import { readFileSync } from 'node:fs';
import type { Location } from '@chatscene/shared';
import { World, type WorldOptions } from '../src/sim/world.js';

export const town = JSON.parse(
  readFileSync(new URL('../../shared/locations/town.json', import.meta.url), 'utf8'),
) as Location;

export const winter = JSON.parse(
  readFileSync(new URL('../../shared/locations/winter.json', import.meta.url), 'utf8'),
) as Location;

/** Детерминированный ГСЧ (mulberry32). */
export function seeded(seed = 1): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeWorld(over: Partial<WorldOptions> = {}): World {
  return new World({
    location: town,
    humanSkins: ['person1', 'person2'],
    botSkin: 'robot',
    botLogins: new Set(['moobot']),
    presenceTtlMs: 10 * 60_000,
    maxCharacters: 60,
    maxGroupSize: 8,
    tagLinkTtlMs: 120_000,
    groupRebalanceMs: 4000,
    walkSpeed: 70,
    bubbleMaxChars: 20,
    bubble: { base_sec: 2, per_char_ms: 50, max_sec: 6 },
    rng: seeded(),
    ...over,
  });
}

export function say(w: World, id: string, text: string, now: number, replyToLogin?: string): void {
  w.onChat({ userId: id, login: `user${id}`, displayName: `User${id}`, text, now, replyToLogin: replyToLogin ?? null });
}

/** Прогоняет тики с шагом 200 мс; возвращает итоговое время. */
export function run(w: World, from: number, ms: number): number {
  let t = from;
  const end = from + ms;
  while (t < end) {
    t += 200;
    w.tick(t);
  }
  return t;
}
