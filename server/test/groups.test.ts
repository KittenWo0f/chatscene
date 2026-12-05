import { describe, expect, it } from 'vitest';
import {
  addLink,
  assignGroupIds,
  circleSlots,
  computeGroups,
  pruneLinks,
  removeLinksOf,
  sameGroupSets,
  type LinkMap,
} from '../src/sim/groups.js';

describe('computeGroups', () => {
  it('компоненты связности: a-b, b-c → одна группа; d-e → вторая', () => {
    const l: LinkMap = new Map();
    addLink(l, 'a', 'b', 0, 1000);
    addLink(l, 'b', 'c', 0, 1000);
    addLink(l, 'd', 'e', 0, 1000);
    expect(computeGroups(l, 10, 8)).toEqual([['a', 'b', 'c'], ['d', 'e']]);
  });
  it('протухшие связи не образуют группу', () => {
    const l: LinkMap = new Map();
    addLink(l, 'a', 'b', 0, 1000);
    expect(computeGroups(l, 1000, 8)).toEqual([]);
    pruneLinks(l, 1000);
    expect(l.size).toBe(0);
  });
  it('новый тег продлевает связь', () => {
    const l: LinkMap = new Map();
    addLink(l, 'a', 'b', 0, 1000);
    addLink(l, 'b', 'a', 900, 1000);
    expect(computeGroups(l, 1500, 8)).toEqual([['a', 'b']]);
  });
  it('лимит размера оставляет самых свежих', () => {
    const l: LinkMap = new Map();
    addLink(l, 'a', 'b', 0, 1000);
    addLink(l, 'b', 'c', 200, 1000);
    addLink(l, 'c', 'd', 500, 1000);
    expect(computeGroups(l, 10, 3)).toEqual([['b', 'c', 'd']]);
  });
  it('removeLinksOf разрывает связи персонажа', () => {
    const l: LinkMap = new Map();
    addLink(l, 'a', 'b', 0, 1000);
    addLink(l, 'b', 'c', 0, 1000);
    removeLinksOf(l, 'b');
    expect(computeGroups(l, 10, 8)).toEqual([]);
  });
});

describe('assignGroupIds / sameGroupSets', () => {
  it('сохраняет id при небольшом изменении состава', () => {
    let n = 0;
    const res = assignGroupIds(new Map([['g1', ['a', 'b']]]), [['a', 'b', 'c']], () => `new${++n}`);
    expect([...res.keys()]).toEqual(['g1']);
  });
  it('новая группа получает новый id', () => {
    const res = assignGroupIds(new Map([['g1', ['a', 'b']]]), [['x', 'y']], () => 'fresh');
    expect([...res.keys()]).toEqual(['fresh']);
  });
  it('sameGroupSets не зависит от порядка', () => {
    expect(sameGroupSets([['b', 'a'], ['c', 'd']], [['d', 'c'], ['a', 'b']])).toBe(true);
    expect(sameGroupSets([['a', 'b']], [['a', 'c']])).toBe(false);
  });
});

describe('circleSlots', () => {
  const center = { x: 100, y: 100 };
  it('возвращает n уникальных точек', () => {
    for (const n of [2, 5, 8, 12]) {
      const s = circleSlots(center, n);
      expect(s).toHaveLength(n);
      expect(new Set(s.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`)).size).toBe(n);
    }
  });
  it('для большой группы получается два кольца', () => {
    const dist = circleSlots(center, 10, { yScale: 1 }).map((p) => Math.round(Math.hypot(p.x - 100, p.y - 100)));
    expect(new Set(dist).size).toBe(2);
  });
});
