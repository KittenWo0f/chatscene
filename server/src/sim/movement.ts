import { isWalkable, type Location, type Vec2 } from '@chatscene/shared';

export interface StepResult {
  pos: Vec2;
  moved: boolean;
}

/**
 * Шаг к цели длиной не более `dist`. Прямое движение; если шаг упирается в препятствие
 * или границу зоны — пробуем скольжение по осям. Без поиска пути.
 * Персонаж, стартовавший вне зоны (например, на входе), может двигаться свободно,
 * пока не окажется внутри.
 */
export function stepToward(loc: Location, pos: Vec2, target: Vec2, dist: number): StepResult {
  const dx = target.x - pos.x;
  const dy = target.y - pos.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return { pos, moved: false };
  const k = Math.min(1, dist / len);
  const direct: Vec2 = { x: pos.x + dx * k, y: pos.y + dy * k };
  const startInside = isWalkable(loc, pos);
  if (!startInside || isWalkable(loc, direct)) return { pos: direct, moved: true };

  const slideX: Vec2 = { x: pos.x + dx * k, y: pos.y };
  const slideY: Vec2 = { x: pos.x, y: pos.y + dy * k };
  const first = Math.abs(dx) >= Math.abs(dy) ? [slideX, slideY] : [slideY, slideX];
  for (const p of first) {
    if ((p.x !== pos.x || p.y !== pos.y) && isWalkable(loc, p)) return { pos: p, moved: true };
  }
  // Обход препятствия: пробуем шаг перпендикулярно направлению.
  const nx = -dy / len;
  const ny = dx / len;
  for (const s of [1, -1]) {
    const p: Vec2 = { x: pos.x + nx * dist * s, y: pos.y + ny * dist * s };
    if (isWalkable(loc, p)) return { pos: p, moved: true };
  }
  return { pos, moved: false };
}

/** Ближайшая к точке проходимая позиция: сдвиг к `toward`, пока не станет проходимой. */
export function clampToWalkable(loc: Location, p: Vec2, toward: Vec2): Vec2 {
  if (isWalkable(loc, p)) return p;
  for (let i = 1; i <= 20; i++) {
    const t = i / 20;
    const q = { x: p.x + (toward.x - p.x) * t, y: p.y + (toward.y - p.y) * t };
    if (isWalkable(loc, q)) return q;
  }
  return toward;
}
