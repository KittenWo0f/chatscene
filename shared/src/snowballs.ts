import type { Vec2 } from './location.js';

export const SNOWMAN_HITS_TO_BREAK = 20;
export const SNOWMAN_BREAK_WINDUP_MS = 320;
export const SNOWMAN_RESET_MS = 1450;
export const SNOWMAN_SWING_MS = 420;

export function snowmanScale(hits: number): number {
  return 1 + (1.2 * hits) / SNOWMAN_HITS_TO_BREAK;
}

export const SNOWBALL_LANDING_HEIGHT = 10;

export function snowballHeight(progress: number, distance: number): number {
  return SNOWBALL_LANDING_HEIGHT + Math.sin(progress * Math.PI) * Math.min(28, 8 + distance * 0.11);
}

/** Проверяет силуэт снеговика в координатах, в которых игрок видит цель. */
export function hitsSnowman(pos: Vec2, hits: number, x: number, y: number, radius = 0, baseScale = 1): boolean {
  const scale = snowmanScale(hits) * Math.max(0.4, baseScale);
  const localX = (x - pos.x) / scale;
  const localY = (y - pos.y) / scale;
  const margin = radius / scale;
  const lower = Math.hypot(localX / (8 + margin), (localY + 6) / (7 + margin)) <= 1;
  const upper = Math.hypot(localX / (6 + margin), (localY + 15) / (5 + margin)) <= 1;
  const hat = Math.abs(localX) <= 5 + margin && localY >= -25 - margin && localY <= -18 + margin;
  return lower || upper || hat;
}
