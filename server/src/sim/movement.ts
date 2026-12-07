import { isWalkable, type Location, type Vec2 } from '@chatscene/shared';

export interface StepResult {
  pos: Vec2;
  moved: boolean;
}

const CELL = 8;
const CLEARANCE = 3;

interface NavGrid {
  cols: number;
  rows: number;
  clear: Uint8Array;
}

const gridCache = new WeakMap<Location, NavGrid>();

function getNavGrid(loc: Location): NavGrid {
  const cached = gridCache.get(loc);
  if (cached) return cached;
  const cols = Math.max(1, Math.ceil(loc.width / CELL));
  const rows = Math.max(1, Math.ceil(loc.height / CELL));
  const clear = new Uint8Array(cols * rows);
  for (let cy = 0; cy < rows; cy++) {
    const py = cy * CELL + CELL / 2;
    for (let cx = 0; cx < cols; cx++) {
      const px = cx * CELL + CELL / 2;
      const ok =
        isWalkable(loc, { x: px, y: py }) &&
        isWalkable(loc, { x: px - CLEARANCE, y: py }) &&
        isWalkable(loc, { x: px + CLEARANCE, y: py }) &&
        isWalkable(loc, { x: px, y: py - CLEARANCE }) &&
        isWalkable(loc, { x: px, y: py + CLEARANCE });
      clear[cy * cols + cx] = ok ? 1 : 0;
    }
  }
  const g: NavGrid = { cols, rows, clear };
  gridCache.set(loc, g);
  return g;
}

/** Проверяет, проходит ли отрезок целиком по проходимой зоне (без столкновения с препятствиями). */
export function hasLineOfSight(loc: Location, a: Vec2, b: Vec2): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return isWalkable(loc, a);
  const steps = Math.max(2, Math.ceil(len / 4));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    if (!isWalkable(loc, { x: a.x + dx * t, y: a.y + dy * t })) return false;
  }
  return true;
}

function nearestClearCell(loc: Location, g: NavGrid, p: Vec2): number {
  const sx = Math.max(0, Math.min(g.cols - 1, Math.floor(p.x / CELL)));
  const sy = Math.max(0, Math.min(g.rows - 1, Math.floor(p.y / CELL)));
  const idx0 = sy * g.cols + sx;
  if (g.clear[idx0]) return idx0;
  let bestIdx = -1;
  let bestD = Infinity;
  for (let r = 1; r <= 4; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const cx = sx + dx;
        const cy = sy + dy;
        if (cx < 0 || cy < 0 || cx >= g.cols || cy >= g.rows) continue;
        const idx = cy * g.cols + cx;
        if (!g.clear[idx]) continue;
        const wx = cx * CELL + CELL / 2;
        const wy = cy * CELL + CELL / 2;
        const d = Math.hypot(wx - p.x, wy - p.y);
        if (d < bestD && hasLineOfSight(loc, p, { x: wx, y: wy })) {
          bestD = d;
          bestIdx = idx;
        }
      }
    }
    if (bestIdx !== -1) return bestIdx;
  }
  // Запасной вариант без проверки видимости (если точка зажата в узком месте).
  for (let r = 1; r <= 6; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const cx = sx + dx;
        const cy = sy + dy;
        if (cx < 0 || cy < 0 || cx >= g.cols || cy >= g.rows) continue;
        const idx = cy * g.cols + cx;
        if (g.clear[idx]) return idx;
      }
    }
  }
  return -1;
}

const DIRS: readonly [number, number, number][] = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, Math.SQRT2],
  [1, -1, Math.SQRT2],
  [-1, 1, Math.SQRT2],
  [-1, -1, Math.SQRT2],
];

function findPath(loc: Location, from: Vec2, to: Vec2): Vec2[] | null {
  const g = getNavGrid(loc);
  const start = nearestClearCell(loc, g, from);
  const goal = nearestClearCell(loc, g, to);
  if (start === -1 || goal === -1) return null;
  if (start === goal) return [to];

  const total = g.cols * g.rows;
  const gScore = new Float32Array(total).fill(Infinity);
  const fScore = new Float32Array(total).fill(Infinity);
  const parent = new Int32Array(total).fill(-1);
  const closed = new Uint8Array(total);
  const open: number[] = [start];

  const gx = goal % g.cols;
  const gy = Math.floor(goal / g.cols);
  const heuristic = (idx: number): number => {
    const cx = idx % g.cols;
    const cy = Math.floor(idx / g.cols);
    const dx = Math.abs(cx - gx);
    const dy = Math.abs(cy - gy);
    return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
  };

  gScore[start] = 0;
  fScore[start] = heuristic(start);

  while (open.length > 0) {
    let bestPos = 0;
    for (let i = 1; i < open.length; i++) {
      if (fScore[open[i]!]! < fScore[open[bestPos]!]!) bestPos = i;
    }
    const cur = open.splice(bestPos, 1)[0]!;
    if (cur === goal) {
      const cells: Vec2[] = [];
      let p = cur;
      while (p !== -1 && p !== start) {
        const cx = p % g.cols;
        const cy = Math.floor(p / g.cols);
        cells.push({ x: cx * CELL + CELL / 2, y: cy * CELL + CELL / 2 });
        p = parent[p]!;
      }
      cells.reverse();
      // Сглаживание пути (string-pulling): убираем лишние промежуточные точки при прямой видимости.
      const pts: Vec2[] = [from, ...cells];
      if (isWalkable(loc, to)) pts.push(to);
      const smooth: Vec2[] = [];
      let i = 0;
      while (i < pts.length - 1) {
        let furthest = i + 1;
        for (let j = pts.length - 1; j > i + 1; j--) {
          if (hasLineOfSight(loc, pts[i]!, pts[j]!)) {
            furthest = j;
            break;
          }
        }
        smooth.push(pts[furthest]!);
        i = furthest;
      }
      return smooth.length > 0 ? smooth : null;
    }
    closed[cur] = 1;
    const cx = cur % g.cols;
    const cy = Math.floor(cur / g.cols);
    for (const [dx, dy, cost] of DIRS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= g.cols || ny >= g.rows) continue;
      const nIdx = ny * g.cols + nx;
      if (closed[nIdx] || !g.clear[nIdx]) continue;
      // Не срезаем углы препятствий по диагонали.
      if (dx !== 0 && dy !== 0 && (!g.clear[cy * g.cols + nx] || !g.clear[ny * g.cols + cx])) continue;
      const tentative = gScore[cur]! + cost;
      if (tentative < gScore[nIdx]!) {
        parent[nIdx] = cur;
        gScore[nIdx] = tentative;
        fScore[nIdx] = tentative + heuristic(nIdx);
        if (!open.includes(nIdx)) open.push(nIdx);
      }
    }
  }
  return null;
}

function stepDirect(loc: Location, pos: Vec2, target: Vec2, dist: number): StepResult {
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
  const nx = -dy / len;
  const ny = dx / len;
  for (const s of [1, -1]) {
    const p: Vec2 = { x: pos.x + nx * dist * s, y: pos.y + ny * dist * s };
    if (isWalkable(loc, p)) return { pos: p, moved: true };
  }
  return { pos, moved: false };
}

/**
 * Шаг к цели длиной не более `dist` с обходом препятствий по A*.
 * Если путь по прямой свободен — идёт напрямую без сетки; если мешает препятствие (например, ёлка),
 * строит сглаженный маршрут по сетке и обходит его.
 */
export function stepToward(loc: Location, pos: Vec2, target: Vec2, dist: number): StepResult {
  const len = Math.hypot(target.x - pos.x, target.y - pos.y);
  if (len < 1e-6) return { pos, moved: false };
  if (!isWalkable(loc, pos) || hasLineOfSight(loc, pos, target)) {
    return stepDirect(loc, pos, target, dist);
  }
  const path = findPath(loc, pos, target);
  if (path && path.length > 0) {
    return stepDirect(loc, pos, path[0]!, dist);
  }
  return stepDirect(loc, pos, target, dist);
}

/** Движение по направлению ввода. У препятствия скользит вдоль него, если нажата диагональ. */
export function stepInDirection(loc: Location, pos: Vec2, direction: Vec2, dist: number): StepResult {
  const count = Math.ceil(dist / CLEARANCE);
  if (count < 1) return { pos, moved: false };
  const dx = (direction.x * dist) / count;
  const dy = (direction.y * dist) / count;
  let next = pos;
  for (let i = 0; i < count; i++) {
    const direct = { x: next.x + dx, y: next.y + dy };
    if (hasLineOfSight(loc, next, direct)) {
      next = direct;
      continue;
    }
    if (dx === 0 || dy === 0) break;
    const slideX = { x: direct.x, y: next.y };
    const slideY = { x: next.x, y: direct.y };
    if (hasLineOfSight(loc, next, slideX)) next = slideX;
    else if (hasLineOfSight(loc, next, slideY)) next = slideY;
    else break;
  }
  return { pos: next, moved: next.x !== pos.x || next.y !== pos.y };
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
