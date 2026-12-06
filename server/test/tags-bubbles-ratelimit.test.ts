import { describe, expect, it } from 'vitest';
import { bubbleDurationMs, sanitizeBubbleText } from '../src/sim/bubbles.js';
import { createBucket, tryConsume } from '../src/sim/ratelimit.js';
import { extractMentions, resolveTagTargets } from '../src/sim/tags.js';

describe('extractMentions', () => {
  it('находит @логины без учёта регистра и без дублей', () => {
    expect(extractMentions('привет @Alice и @alice, а ещё @Bob_1!')).toEqual(['alice', 'bob_1']);
  });
  it('не считает email упоминанием', () => {
    expect(extractMentions('пиши на me@example.com')).toEqual([]);
  });
});

describe('resolveTagTargets', () => {
  const idx = new Map([['alice', '1'], ['bob', '2'], ['me', '3']]);
  it('учитывает только персонажей на сцене и не самого автора', () => {
    expect(resolveTagTargets({ authorId: '3', text: '@alice @me @ghost' }, idx)).toEqual(['1']);
  });
  it('учитывает reply', () => {
    expect(resolveTagTargets({ authorId: '3', text: 'ок', replyToLogin: 'Bob' }, idx)).toEqual(['2']);
  });
  it('не дублирует reply и @', () => {
    expect(resolveTagTargets({ authorId: '3', text: '@bob', replyToLogin: 'bob' }, idx)).toEqual(['2']);
  });
});

describe('bubbles', () => {
  it('обрезает по кодпоинтам при лимите и не обрезает без лимита', () => {
    expect(sanitizeBubbleText('a\u0000b\n  c', 10)).toBe('a b c');
    expect(sanitizeBubbleText('😀😀😀😀😀', 3)).toBe('😀😀…');
    expect(sanitizeBubbleText('x'.repeat(400), 0)).toBe('x'.repeat(400));
    expect(sanitizeBubbleText('x'.repeat(400))).toBe('x'.repeat(400));
  });
  it('длительность растёт с длиной и ограничена', () => {
    const cfg = { base_sec: 2, per_char_ms: 100, max_sec: 5 };
    expect(bubbleDurationMs('abc', cfg)).toBe(2300);
    expect(bubbleDurationMs('x'.repeat(500), cfg)).toBe(5000);
  });
});

describe('rate limit', () => {
  it('пропускает burst и восстанавливается со временем', () => {
    const b = createBucket(2, 1, 0);
    expect([tryConsume(b, 0), tryConsume(b, 0), tryConsume(b, 0)]).toEqual([true, true, false]);
    expect(tryConsume(b, 1000)).toBe(true);
  });
});
