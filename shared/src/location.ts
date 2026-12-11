/** Описание локации (JSON в /shared/locations/<id>.json). */

export interface Vec2 {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BenchSpec {
  hitArea: Rect;
  seats: Vec2[];
}

export interface SnowmanSpec {
  id: string;
  x: number;
  y: number;
  scale?: number;
}

export interface Location {
  id: string;
  name: string;
  /** Размер сцены в пикселях. */
  width: number;
  height: number;
  /** Путь к фону относительно корня клиента (public/). */
  background: string;
  /** Включены ли снежки (по умолчанию true только для id === 'winter'). */
  enableSnowballs?: boolean;
  /** Координаты основания новогодней ёлки. */
  christmasTree?: Vec2;
  /** Координаты оснований всех новогодних ёлок на сцене. */
  christmasTrees?: Vec2[];
  /** Координаты основания снеговика. */
  snowman?: Vec2;
  /** Все интерактивные снеговики на сцене. */
  snowmen?: SnowmanSpec[];
  /** Проходимые прямоугольники (объединение). */
  walkable: Rect[];
  /** Непроходимые прямоугольники (мебель, деревья). */
  obstacles: Rect[];
  /** Область клика по скамейке и проходимые точки подхода к местам. */
  bench?: BenchSpec;
  /** Все интерактивные скамейки на сцене. */
  benches?: BenchSpec[];
  entrance: Vec2;
  exit: Vec2;
  /** Точки простоя одиночных персонажей. */
  idleSpots: Vec2[];
  /** Места сбора групп. */
  gatherSpots: Vec2[];
}

export function pointInRect(p: Vec2, r: Rect): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

/** Точка проходима, если лежит в одном из walkable и ни в одном obstacle. */
export function isWalkable(loc: Location, p: Vec2): boolean {
  return loc.walkable.some((r) => pointInRect(p, r)) && !loc.obstacles.some((r) => pointInRect(p, r));
}

/** Проверка описания локации. Возвращает список проблем (пустой — всё в порядке). */
export function validateLocation(loc: Location): string[] {
  const errors: string[] = [];
  if (loc.width <= 0 || loc.height <= 0) errors.push('width/height должны быть положительными');
  if (loc.walkable.length === 0) errors.push('walkable пуст');
  const check = (name: string, p: Vec2): void => {
    if (!isWalkable(loc, p)) errors.push(`${name} (${p.x},${p.y}) не в проходимой зоне`);
  };
  check('entrance', loc.entrance);
  check('exit', loc.exit);
  loc.bench?.seats.forEach((p, i) => check(`bench.seats[${i}]`, p));
  loc.benches?.forEach((b, bi) => {
    b.seats.forEach((p, si) => check(`benches[${bi}].seats[${si}]`, p));
  });
  loc.idleSpots.forEach((p, i) => check(`idleSpots[${i}]`, p));
  loc.gatherSpots.forEach((p, i) => check(`gatherSpots[${i}]`, p));
  if (loc.idleSpots.length === 0) errors.push('нет ни одной точки простоя');
  return errors;
}
