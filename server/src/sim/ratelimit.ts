/** Токен-бакет (чистое состояние, время передаётся снаружи). */
export interface Bucket {
  tokens: number;
  last: number;
  capacity: number;
  refillPerSec: number;
}

export function createBucket(capacity: number, refillPerSec: number, now: number): Bucket {
  return { tokens: capacity, last: now, capacity, refillPerSec };
}

/** Пытается потратить один токен; true — действие разрешено. */
export function tryConsume(b: Bucket, now: number): boolean {
  const elapsed = Math.max(0, now - b.last) / 1000;
  b.tokens = Math.min(b.capacity, b.tokens + elapsed * b.refillPerSec);
  b.last = now;
  if (b.tokens >= 1) {
    b.tokens -= 1;
    return true;
  }
  return false;
}
