import {
  SNOWBALL_MAX_RANGE,
  type Facing,
  type SnowSplashView,
  type SnowballView,
  type Vec2,
} from '@chatscene/shared';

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
}

const MAX_SNOWBALLS = 40;

/** Изолированная симуляция полёта снежков и всплесков при попадании/приземлении. */
export class SnowballSim {
  private counter = 0;
  private snowballs: Snowball[] = [];
  private splashes: SnowSplash[] = [];

  clear(): void {
    this.snowballs = [];
    this.splashes = [];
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
    let dy = targetY - sy;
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

  update(now: number, chars: Iterable<SnowballCharacterTarget>): void {
    this.splashes = this.splashes.filter((s) => s.endsAt > now);
    if (this.snowballs.length === 0) return;

    const targets = [...chars];
    const remaining: Snowball[] = [];
    for (const b of this.snowballs) {
      const u = Math.max(0, Math.min(1, (now - b.startAt) / b.durationMs));
      const uStart = Math.max(0.12, b.lastCheckU);
      let hit: { c: SnowballCharacterTarget; x: number; y: number } | null = null;
      if (u >= 0.12 && u >= uStart) {
        const steps = 4;
        for (let s = 1; s <= steps && !hit; s++) {
          const su = uStart + ((u - uStart) * s) / steps;
          const bx = b.sx + (b.tx - b.sx) * su;
          const by = b.sy + (b.ty - b.sy) * su;
          for (const c of targets) {
            if (c.id === b.fromId || c.leaving) continue;
            if (Math.hypot(bx - c.pos.x, by - c.pos.y) <= 13) {
              hit = { c, x: bx, y: by };
              break;
            }
          }
        }
      }
      b.lastCheckU = u;
      if (hit) {
        this.splashes.push({ id: `sp${++this.counter}`, x: hit.x, y: hit.y, hitId: hit.c.id, endsAt: now + 380 });
      } else if (u >= 1) {
        this.splashes.push({ id: `sp${++this.counter}`, x: b.tx, y: b.ty, endsAt: now + 320 });
      } else {
        remaining.push(b);
      }
    }
    this.snowballs = remaining;
  }

  snapshot(now: number): { snowballs?: SnowballView[]; splashes?: SnowSplashView[] } {
    const snowballs: SnowballView[] = this.snowballs.map((b) => {
      const elapsedMs = Math.max(0, Math.min(b.durationMs, now - b.startAt));
      const u = elapsedMs / b.durationMs;
      const dist = Math.hypot(b.tx - b.sx, b.ty - b.sy);
      const h = 10 + Math.sin(u * Math.PI) * Math.min(28, 8 + dist * 0.11);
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
    return {
      ...(snowballs.length > 0 ? { snowballs } : {}),
      ...(splashes.length > 0 ? { splashes } : {}),
    };
  }
}
