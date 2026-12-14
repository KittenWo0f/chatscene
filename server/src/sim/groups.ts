import type { Vec2 } from '@chatscene/shared';

/** Связи «тег»: ключ пары → момент истечения (мс). */
export type LinkMap = Map<string, number>;

export function linkKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/** Создаёт или продлевает связь между двумя персонажами. */
export function addLink(links: LinkMap, a: string, b: string, now: number, ttlMs: number): void {
  if (a === b) return;
  const key = linkKey(a, b);
  links.set(key, Math.max(links.get(key) ?? 0, now + ttlMs));
}

/** Удаляет протухшие связи. */
export function pruneLinks(links: LinkMap, now: number, canLink?: (a: string, b: string) => boolean): void {
  for (const [key, expires] of links) {
    if (expires <= now) {
      links.delete(key);
    } else if (canLink) {
      const [a, b] = key.split('|') as [string, string];
      if (!canLink(a, b)) links.delete(key);
    }
  }
}

/** Удаляет все связи, в которых участвует персонаж. */
export function removeLinksOf(links: LinkMap, id: string): void {
  for (const key of links.keys()) {
    const [a, b] = key.split('|');
    if (a === id || b === id) links.delete(key);
  }
}

/**
 * Компоненты связности активных связей с ≥2 участниками.
 * Если компонента больше maxSize, остаются самые «свежие» по связям;
 * лишние остаются без группы. Результат детерминирован (члены и группы отсортированы по id).
 */
export function computeGroups(links: LinkMap, now: number, maxSize: number): string[][] {
  const adj = new Map<string, Set<string>>();
  const activity = new Map<string, number>();
  for (const [key, expires] of links) {
    if (expires <= now) continue;
    const [a, b] = key.split('|') as [string, string];
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a)!.add(b);
    adj.get(b)!.add(a);
    activity.set(a, Math.max(activity.get(a) ?? 0, expires));
    activity.set(b, Math.max(activity.get(b) ?? 0, expires));
  }

  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const start of [...adj.keys()].sort()) {
    if (seen.has(start)) continue;
    const comp: string[] = [];
    const stack = [start];
    seen.add(start);
    while (stack.length > 0) {
      const cur = stack.pop()!;
      comp.push(cur);
      for (const n of adj.get(cur)!) {
        if (!seen.has(n)) {
          seen.add(n);
          stack.push(n);
        }
      }
    }
    let members = comp;
    if (members.length > maxSize) {
      members = [...members]
        .sort((x, y) => (activity.get(y) ?? 0) - (activity.get(x) ?? 0) || (x < y ? -1 : 1))
        .slice(0, maxSize);
    }
    if (members.length >= 2) groups.push(members.sort());
  }
  return groups.sort((g1, g2) => (g1[0]! < g2[0]! ? -1 : 1));
}

/**
 * Сохраняет идентификаторы групп между пересчётами: новая группа наследует id
 * предыдущей с наибольшим пересечением состава.
 */
export function assignGroupIds(
  prev: ReadonlyMap<string, readonly string[]>,
  next: readonly (readonly string[])[],
  newId: () => string,
): Map<string, string[]> {
  const pairs: { prevId: string; idx: number; overlap: number }[] = [];
  next.forEach((members, idx) => {
    const set = new Set(members);
    for (const [prevId, prevMembers] of prev) {
      const overlap = prevMembers.filter((m) => set.has(m)).length;
      if (overlap > 0) pairs.push({ prevId, idx, overlap });
    }
  });
  pairs.sort((a, b) => b.overlap - a.overlap || (a.prevId < b.prevId ? -1 : 1) || a.idx - b.idx);

  const usedPrev = new Set<string>();
  const idxToId = new Map<number, string>();
  for (const p of pairs) {
    if (usedPrev.has(p.prevId) || idxToId.has(p.idx)) continue;
    usedPrev.add(p.prevId);
    idxToId.set(p.idx, p.prevId);
  }
  const result = new Map<string, string[]>();
  next.forEach((members, idx) => result.set(idxToId.get(idx) ?? newId(), [...members]));
  return result;
}

/** Совпадают ли два набора групп по составу (id не учитываются). */
export function sameGroupSets(a: readonly (readonly string[])[], b: readonly (readonly string[])[]): boolean {
  const norm = (gs: readonly (readonly string[])[]): string[] => gs.map((g) => [...g].sort().join(',')).sort();
  const na = norm(a);
  const nb = norm(b);
  return na.length === nb.length && na.every((v, i) => v === nb[i]);
}

export interface CircleOptions {
  /** Расстояние между соседями по кольцу, px. */
  spacing: number;
  /** Максимум участников во внутреннем кольце. */
  innerCapacity: number;
  /** Сжатие по Y для «вида сверху под углом». */
  yScale: number;
}

const DEFAULT_CIRCLE: CircleOptions = { spacing: 24, innerCapacity: 6, yScale: 0.6 };

/** Позиции по кругу (одно или два кольца) вокруг центра. */
export function circleSlots(center: Vec2, n: number, opts: Partial<CircleOptions> = {}): Vec2[] {
  const { spacing, innerCapacity, yScale } = { ...DEFAULT_CIRCLE, ...opts };
  if (n <= 0) return [];
  const inner = n <= innerCapacity ? n : Math.min(innerCapacity, Math.ceil(n / 2));
  const outer = n - inner;
  const radius = (k: number): number => Math.max(16, (k * spacing) / (2 * Math.PI));
  const rInner = radius(inner);
  const rOuter = Math.max(rInner + spacing, radius(outer));

  const ring = (count: number, r: number, phase: number): Vec2[] =>
    Array.from({ length: count }, (_, i) => {
      const a = phase + (2 * Math.PI * i) / count;
      return { x: center.x + Math.cos(a) * r, y: center.y + Math.sin(a) * r * yScale };
    });

  // Фаза со сдвигом на π/n: при двух участниках они стоят слева и справа (а не друг над другом),
  // иначе взгляд «лицом к центру» (только влево/вправо) теряет смысл.
  const innerPhase = -Math.PI / 2 + Math.PI / inner;
  const outerPhase = -Math.PI / 2 + Math.PI / Math.max(outer, 1) + 0.3;
  return [...ring(inner, rInner, innerPhase), ...ring(outer, rOuter, outerPhase)];
}
