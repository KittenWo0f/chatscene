import {
  SNOWBALL_LANDING_HEIGHT,
  SNOWBALL_MAX_RANGE,
  SNOWMAN_HITS_TO_BREAK,
  SNOWMAN_RESET_MS,
  SNOWMAN_SWING_MS,
  hitsSnowman,
  snowballHeight,
  type Facing,
  type Location,
  type SnowSplashView,
  type SnowballView,
  type SnowmanSpec,
  type SnowmanView,
  type Vec2,
} from '@chatscene/shared';
import { clampToWalkable, hasLineOfSight, stepToward } from './movement.js';

interface Snowball {
  id: string;
  fromId: string;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  startAt: number;
  durationMs: number;
  lastCheckU: number;
}

interface SnowSplash {
  id: string;
  x: number;
  y: number;
  hitId?: string;
  endsAt: number;
}

export interface SnowballCharacterTarget {
  id: string;
  pos: Vec2;
  leaving: boolean;
  ko?: boolean;
}

type Pursuit =
  | { kind: 'chase'; targetId: string; strikeAt: number | null }
  | { kind: 'return' };

interface SnowmanMovement {
  location: Location;
  dt: number;
  walkSpeed: number;
  onStrike: (targetId: string) => void;
}

interface Snowman {
  id: string;
  pos: Vec2;
  base: Vec2;
  facing: Facing;
  roundOwner: string | null;
  soloBreaks: Map<string, number>;
  pursuit: Pursuit | null;
  stuckFor: number;
  scale: number;
  hits: number;
  breakingAt: number | null;
}

const MAX_SNOWBALLS = 40;
const SOLO_BREAKS_TO_ANGER = 2;
const STRIKE_RANGE = 18;
const STRIKE_INTERVAL_MS = 750;
const STUCK_TIMEOUT_SEC = 4;
const distance = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

function normalizeSnowmenInput(spec?: Vec2 | SnowmanSpec | readonly (Vec2 | SnowmanSpec)[]): Snowman[] {
  if (!spec) return [];
  const rawList: readonly (Vec2 | SnowmanSpec)[] = Array.isArray(spec) ? spec : [spec as Vec2 | SnowmanSpec];
  return rawList.map((entry, idx) => {
    const id = 'id' in entry && typeof entry.id === 'string' && entry.id ? entry.id : `snowman_${idx}`;
    const scale = 'scale' in entry && typeof entry.scale === 'number' && Number.isFinite(entry.scale) ? entry.scale : 1;
    return {
      id,
      pos: { x: entry.x, y: entry.y },
      base: { x: entry.x, y: entry.y },
      facing: 'r',
      roundOwner: null,
      soloBreaks: new Map(),
      pursuit: null,
      stuckFor: 0,
      scale,
      hits: 0,
      breakingAt: null,
    };
  });
}

/** Изолированная симуляция полёта снежков и всплесков при попадании/приземлении. */
export class SnowballSim {
  private counter = 0;
  private snowballs: Snowball[] = [];
  private splashes: SnowSplash[] = [];
  private snowmen: Snowman[] = [];

  constructor(snowman?: Vec2 | SnowmanSpec | readonly (Vec2 | SnowmanSpec)[]) {
    this.clear(snowman);
  }

  clear(snowman?: Vec2 | SnowmanSpec | readonly (Vec2 | SnowmanSpec)[]): void {
    this.snowballs = [];
    this.splashes = [];
    this.snowmen = normalizeSnowmenInput(snowman);
  }

  throwFrom(
    fromId: string,
    sx: number,
    sy: number,
    facing: Facing,
    targetX: number,
    targetY: number,
    locWidth: number,
    locHeight: number,
    now: number,
  ): Facing {
    let dx = targetX - sx;
    const aimedAtSnowman = this.snowmen.some(
      (sm) => !sm.pursuit && sm.breakingAt === null && hitsSnowman(sm.pos, sm.hits, targetX, targetY, 0, sm.scale),
    );
    let dy = targetY - sy + (aimedAtSnowman ? SNOWBALL_LANDING_HEIGHT : 0);
    const rawDist = Math.hypot(dx, dy);
    if (rawDist < 4) {
      dx = facing === 'l' ? -18 : 18;
      dy = 0;
    } else if (rawDist > SNOWBALL_MAX_RANGE) {
      const k = SNOWBALL_MAX_RANGE / rawDist;
      dx *= k;
      dy *= k;
    }
    const nextFacing: Facing = Math.abs(dx) > 1 ? (dx < 0 ? 'l' : 'r') : facing;

    const tx = Math.max(4, Math.min(locWidth - 4, sx + dx));
    const ty = Math.max(4, Math.min(locHeight - 4, sy + dy));
    const dist = Math.hypot(tx - sx, ty - sy);
    const durationMs = Math.max(240, Math.min(760, Math.round((dist / 240) * 1000)));
    if (this.snowballs.length >= MAX_SNOWBALLS) this.snowballs.shift();
    this.snowballs.push({
      id: `sb${++this.counter}`,
      fromId,
      sx,
      sy,
      tx,
      ty,
      startAt: now,
      durationMs,
      lastCheckU: 0,
    });
    return nextFacing;
  }

  update(
    now: number,
    chars: Iterable<SnowballCharacterTarget>,
    onHit?: (hitId: string) => void,
    canHit?: (fromId: string, targetId: string) => boolean,
    movement?: SnowmanMovement,
  ): void {
    this.splashes = this.splashes.filter((s) => s.endsAt > now);
    const targets = [...chars].filter(c => !c.leaving && !c.ko);
    for (const sm of this.snowmen) {
      if (sm.pursuit && movement) this.moveSnowman(sm, now, movement, targets);
      if (sm.breakingAt != null && now - sm.breakingAt >= SNOWMAN_RESET_MS) {
        sm.hits = 0;
        sm.roundOwner = null;
        sm.breakingAt = null;
      }
    }
    if (this.snowballs.length === 0) return;

    const remaining: Snowball[] = [];
    for (const b of this.snowballs) {
      const u = Math.max(0, Math.min(1, (now - b.startAt) / b.durationMs));
      const uStart = Math.max(0.12, b.lastCheckU);
      let snowmanHit = false;
      let hit: { c: SnowballCharacterTarget; x: number; y: number } | null = null;
      if (u >= 0.12 && u >= uStart) {
        const eligible = targets.filter(c => c.id !== b.fromId && (canHit?.(b.fromId, c.id) ?? true));
        const distance = Math.hypot(b.tx - b.sx, b.ty - b.sy);
        // Проверяем всю проекцию дуги, даже если за один тик снежок пролетел далеко.
        const steps = Math.max(4, Math.ceil(((u - uStart) * (distance + 88)) / 5));
        for (let s = 1; s <= steps && !hit && !snowmanHit; s++) {
          const su = uStart + ((u - uStart) * s) / steps;
          const bx = b.sx + (b.tx - b.sx) * su;
          const by = b.sy + (b.ty - b.sy) * su;
          for (const c of eligible) {
            if (Math.hypot(bx - c.pos.x, by - c.pos.y) <= 13) {
              hit = { c, x: bx, y: by };
              break;
            }
          }
          if (!hit) {
            const airY = by - snowballHeight(su, distance);
            for (const sm of this.snowmen) {
              if (!sm.pursuit && sm.breakingAt === null && hitsSnowman(sm.pos, sm.hits, bx, airY, 2, sm.scale)) {
                snowmanHit = true;
                this.hitSnowman(sm, b.fromId, now);
                break;
              }
            }
          }
        }
      }
      b.lastCheckU = u;
      if (snowmanHit) continue;
      if (hit) {
        this.splashes.push({ id: `sp${++this.counter}`, x: hit.x, y: hit.y, hitId: hit.c.id, endsAt: now + 380 });
        onHit?.(hit.c.id);
      } else if (u >= 1) {
        this.splashes.push({ id: `sp${++this.counter}`, x: b.tx, y: b.ty, endsAt: now + 320 });
      } else {
        remaining.push(b);
      }
    }
    this.snowballs = remaining;
  }

  private hitSnowman(sm: Snowman, fromId: string, now: number): void {
    if ((sm.soloBreaks.get(fromId) ?? 0) >= SOLO_BREAKS_TO_ANGER) {
      sm.soloBreaks.delete(fromId);
      sm.hits = SNOWMAN_HITS_TO_BREAK;
      sm.roundOwner = null;
      sm.pursuit = { kind: 'chase', targetId: fromId, strikeAt: null };
      sm.stuckFor = 0;
      return;
    }
    if (sm.hits === 0) sm.roundOwner = fromId;
    else if (sm.roundOwner !== fromId) sm.roundOwner = null;
    sm.hits++;
    if (sm.hits !== SNOWMAN_HITS_TO_BREAK) return;
    sm.breakingAt = now;
    if (sm.roundOwner !== null) {
      sm.soloBreaks.set(sm.roundOwner, (sm.soloBreaks.get(sm.roundOwner) ?? 0) + 1);
    }
  }

  private moveSnowman(sm: Snowman, now: number, movement: SnowmanMovement, targets: readonly SnowballCharacterTarget[]): void {
    const pursuit = sm.pursuit;
    if (!pursuit) return;
    if (pursuit.kind === 'chase') {
      const target = targets.find(c => c.id === pursuit.targetId);
      const sinceStrike = pursuit.strikeAt === null ? Infinity : now - pursuit.strikeAt;
      if (sinceStrike < SNOWMAN_SWING_MS) return;
      if (!target || sm.stuckFor >= STUCK_TIMEOUT_SEC) {
        sm.pursuit = { kind: 'return' };
        sm.stuckFor = 0;
        return;
      }
      if (distance(sm.pos, target.pos) <= STRIKE_RANGE && hasLineOfSight(movement.location, sm.pos, target.pos)) {
        const dx = target.pos.x - sm.pos.x;
        if (dx !== 0) sm.facing = dx < 0 ? 'l' : 'r';
        sm.stuckFor = 0;
        if (sinceStrike >= STRIKE_INTERVAL_MS) {
          pursuit.strikeAt = now;
          movement.onStrike(target.id);
        }
        return;
      }
      this.stepSnowman(sm, target.pos, movement, Math.max(100, movement.walkSpeed * 1.4));
      return;
    }

    // The base can be inside the snowman's own static obstacle.
    const approach = clampToWalkable(movement.location, sm.base, sm.pos);
    if (distance(sm.pos, approach) <= Math.max(1, movement.walkSpeed * movement.dt) || sm.stuckFor >= STUCK_TIMEOUT_SEC) {
      sm.pos = sm.base;
      sm.pursuit = null;
      sm.breakingAt = now;
      return;
    }
    this.stepSnowman(sm, approach, movement, movement.walkSpeed);
  }

  private stepSnowman(sm: Snowman, target: Vec2, movement: SnowmanMovement, speed: number): void {
    if (movement.dt <= 0) return;
    const step = stepToward(movement.location, sm.pos, target, speed * movement.dt);
    const dx = step.pos.x - sm.pos.x;
    if (Math.abs(dx) > 0.1) sm.facing = dx < 0 ? 'l' : 'r';
    sm.pos = step.pos;
    sm.stuckFor = step.moved ? 0 : sm.stuckFor + movement.dt;
  }

  private snowmanView(sm: Snowman, now: number): SnowmanView {
    const strikeAt = sm.pursuit?.kind === 'chase' ? sm.pursuit.strikeAt : null;
    const sinceStrike = strikeAt === null ? Infinity : now - strikeAt;
    return {
      hits: sm.hits,
      ...(sm.breakingAt !== null ? { breakElapsedMs: Math.max(0, now - sm.breakingAt) } : {}),
      ...(sm.pursuit ? { phase: sm.pursuit.kind, facing: sm.facing } : {}),
      ...(sinceStrike < SNOWMAN_SWING_MS ? { swingElapsedMs: sinceStrike } : {}),
    };
  }

  snapshot(now: number): {
    snowballs?: SnowballView[];
    splashes?: SnowSplashView[];
    snowman?: SnowmanView;
    snowmen?: SnowmanView[];
  } {
    const snowballs: SnowballView[] = this.snowballs.map((b) => {
      const elapsedMs = Math.max(0, Math.min(b.durationMs, now - b.startAt));
      const u = elapsedMs / b.durationMs;
      const dist = Math.hypot(b.tx - b.sx, b.ty - b.sy);
      const h = snowballHeight(u, dist);
      return {
        id: b.id,
        fromId: b.fromId,
        x: Math.round((b.sx + (b.tx - b.sx) * u) * 10) / 10,
        y: Math.round((b.sy + (b.ty - b.sy) * u) * 10) / 10,
        h: Math.round(h * 10) / 10,
        sx: Math.round(b.sx * 10) / 10,
        sy: Math.round(b.sy * 10) / 10,
        tx: Math.round(b.tx * 10) / 10,
        ty: Math.round(b.ty * 10) / 10,
        durationMs: b.durationMs,
        elapsedMs: Math.round(elapsedMs),
      };
    });
    const splashes: SnowSplashView[] = this.splashes
      .filter((s) => s.endsAt > now)
      .map((s) => ({
        id: s.id,
        x: Math.round(s.x * 10) / 10,
        y: Math.round(s.y * 10) / 10,
        ...(s.hitId ? { hitId: s.hitId } : {}),
      }));
    const first = this.snowmen[0];
    const snowmenViews: SnowmanView[] = this.snowmen.map((sm) => ({
      id: sm.id,
      x: sm.pos.x,
      y: sm.pos.y,
      ...this.snowmanView(sm, now),
    }));
    return {
      ...(first ? {
        snowman: {
          ...this.snowmanView(first, now),
          ...(first.pursuit ? first.pos : {}),
        },
      } : {}),
      ...(snowmenViews.length > 0 ? { snowmen: snowmenViews } : {}),
      ...(snowballs.length > 0 ? { snowballs } : {}),
      ...(splashes.length > 0 ? { splashes } : {}),
    };
  }
}
