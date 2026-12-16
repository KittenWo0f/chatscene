import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import { SWORD_COOLDOWN_MS, SWORD_MAX_RANGE, type SwordSlashView } from '@chatscene/shared';
import { getRoleTextures } from '../roleBadges.js';

const SWING_MS = 360;
const GRIP_Y = 14;
const WINDUP_START = -35;
const WINDUP_PEAK = -205;
const STRIKE_END = -18;

function smoothstepBlend(from: number, to: number, t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return from + (to - from) * u * u * (3 - 2 * u);
}

/** Меч модератора в руке при взмахе и дуга рассечения воздуха. */
export class SwordProp {
  readonly root = new Container({ eventMode: 'none' });
  readonly slashRoot = new Container({ eventMode: 'none' });
  private readonly sprite: Sprite;
  private readonly slashGfx = new Graphics();
  private swinging = false;
  private elapsed = 0;

  constructor() {
    const tex = getRoleTextures().mod;
    this.sprite = new Sprite(tex);
    this.sprite.anchor.set(2 / 12, 9 / 12);
    this.sprite.rotation = (122 * Math.PI) / 180;
    this.sprite.scale.set(2.15);

    this.root.position.set(0, GRIP_Y);
    this.root.visible = false;
    this.root.addChild(this.sprite);

    this.slashRoot.position.set(8, -26);
    this.slashRoot.visible = false;
    this.slashRoot.addChild(this.slashGfx);
  }

  get isSwinging(): boolean {
    return this.swinging;
  }

  playSlash(): void {
    this.swinging = true;
    this.elapsed = 0;
  }

  update(dt: number): number | undefined {
    if (!this.swinging) {
      this.root.visible = false;
      this.slashRoot.visible = false;
      return undefined;
    }
    this.elapsed += Math.max(0, dt) * 1000;
    if (this.elapsed >= SWING_MS) {
      this.swinging = false;
      this.elapsed = 0;
      this.root.visible = false;
      this.slashRoot.visible = false;
      this.slashGfx.clear();
      return undefined;
    }

    this.root.visible = true;
    const t = this.elapsed;

    if (t >= 85 && t <= 300) {
      const p = (t - 85) / 215;
      const alpha = Math.max(0, 1 - Math.pow(p, 1.45));
      const sweepStart = -1.7 + p * 0.55;
      const sweepEnd = Math.min(0.65, -0.75 + p * 2.1);
      this.slashRoot.visible = true;
      this.slashGfx
        .clear()
        .arc(0, 0, 26, sweepStart, sweepEnd)
        .stroke({ color: 0x4ade80, width: 6.5 * (1 - p * 0.45), alpha: alpha * 0.72, cap: 'round' })
        .arc(0, 0, 24.5, sweepStart + 0.08, sweepEnd)
        .stroke({ color: 0xffffff, width: 2.8 * (1 - p * 0.35), alpha: alpha * 0.95, cap: 'round' });
    } else {
      this.slashRoot.visible = false;
      this.slashGfx.clear();
    }

    if (t < 90) return smoothstepBlend(WINDUP_START, WINDUP_PEAK, t / 90);
    if (t < 210) return smoothstepBlend(WINDUP_PEAK, STRIKE_END, (t - 90) / 120);
    return smoothstepBlend(STRIKE_END, 0, (t - 210) / (SWING_MS - 210));
  }
}

interface SlashSpark {
  sprite: Sprite;
  vx: number;
  vy: number;
  x: number;
  y: number;
}

interface HitEffect {
  box: Container;
  slashLine: Graphics;
  age: number;
  life: number;
  particles: SlashSpark[];
}

function drawSwordCooldownArc(
  gfx: Graphics,
  cx: number,
  cy: number,
  radius: number,
  arcWidth: number,
  progress: number,
): void {
  const startAngle = -Math.PI / 2;
  const endAngle = startAngle + Math.PI * 2 * progress;
  gfx
    .circle(cx, cy, radius)
    .stroke({ color: 0x94a3b8, width: 1.15, alpha: 0.35 })
    .moveTo(cx + Math.cos(startAngle) * radius, cy + Math.sin(startAngle) * radius)
    .arc(cx, cy, radius, startAngle, endAngle)
    .stroke({ color: 0x4ade80, width: arcWidth, alpha: 0.95 })
    .circle(cx, cy, 1 + progress * 1.8)
    .fill({ color: 0xdcfce7, alpha: 0.55 + progress * 0.4 });
}

/** Отрисовка радиуса удара мечом модератора, прицела и искр попадания. */
export class SwordController {
  private readonly seenSlashes = new Map<string, number>();
  private readonly hitEffects: HitEffect[] = [];
  private readonly rangeRing = new Graphics();
  private readonly aimReticle = new Graphics();
  aimWorld: { x: number; y: number } | null = null;
  private cooldownUntil = 0;
  private readyFlashUntil = 0;
  private localSwingAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly world: Container) {
    this.rangeRing.zIndex = 50;
    this.rangeRing.eventMode = 'none';
    this.rangeRing.visible = false;
    this.aimReticle.zIndex = 9500;
    this.aimReticle.eventMode = 'none';
    this.aimReticle.visible = false;
    this.world.addChild(this.rangeRing, this.aimReticle);
  }

  clear(): void {
    for (const fx of this.hitEffects) fx.box.destroy({ children: true });
    this.hitEffects.length = 0;
    this.seenSlashes.clear();
  }

  isCoolingDown(nowPerf = performance.now()): boolean {
    return nowPerf < this.cooldownUntil;
  }

  triggerCooldown(nowPerf = performance.now()): void {
    this.cooldownUntil = nowPerf + SWORD_COOLDOWN_MS;
    this.readyFlashUntil = 0;
  }

  markLocalSwing(nowPerf = performance.now()): void {
    this.localSwingAt = nowPerf;
  }

  syncSnapshot(
    slashes: readonly SwordSlashView[],
    selfId: string | null,
    onSwingAnim: (fromId: string) => void,
    onHitAnim: (hitId: string) => void,
  ): void {
    const nowPerf = performance.now();
    for (const sl of slashes) {
      if (this.seenSlashes.has(sl.id)) continue;
      this.seenSlashes.set(sl.id, nowPerf);
      const isFreshLocal = Boolean(selfId && sl.fromId === selfId && nowPerf - this.localSwingAt < 550);
      if (!isFreshLocal) {
        onSwingAnim(sl.fromId);
      }
      if (sl.hitId && sl.hx !== undefined && sl.hy !== undefined) {
        this.spawnHitEffect(sl.hx, sl.hy);
        onHitAnim(sl.hitId);
      }
    }
    const cutoff = nowPerf - 5000;
    for (const [id, ts] of this.seenSlashes) {
      if (ts < cutoff) this.seenSlashes.delete(id);
    }
  }

  private spawnHitEffect(x: number, y: number): void {
    const box = new Container();
    box.position.set(x, y - 12);
    box.zIndex = y + 10;
    box.eventMode = 'none';

    const slashLine = new Graphics()
      .moveTo(-10, -10)
      .lineTo(10, 10)
      .stroke({ color: 0x4ade80, width: 3.4, alpha: 0.9, cap: 'round' })
      .moveTo(-8, -8)
      .lineTo(8, 8)
      .stroke({ color: 0xffffff, width: 1.5, alpha: 1, cap: 'round' });
    box.addChild(slashLine);

    const particles: SlashSpark[] = [];
    for (let i = 0; i < 12; i++) {
      const a = (Math.PI * 2 * i) / 12 + (Math.random() - 0.5) * 0.35;
      const spd = 38 + Math.random() * 26;
      const sprite = new Sprite(Texture.WHITE);
      const sz = i % 3 === 0 ? 2.2 : 1.6;
      sprite.width = sz;
      sprite.height = sz;
      sprite.tint = i % 2 === 0 ? 0x4ade80 : 0xffffff;
      box.addChild(sprite);
      particles.push({ sprite, vx: Math.cos(a) * spd, vy: Math.sin(a) * spd - 16, x: 0, y: 0 });
    }
    this.world.addChild(box);
    this.hitEffects.push({ box, slashLine, age: 0, life: 0.36, particles });
  }

  update(dt: number, showAim: boolean, selfPos: { x: number; y: number; facing: 'l' | 'r' } | null): void {
    const nowPerf = performance.now();
    let cooling = false;
    let chargeProgress = 1;
    if (this.cooldownUntil > 0) {
      if (nowPerf < this.cooldownUntil) {
        cooling = true;
        const remMs = this.cooldownUntil - nowPerf;
        chargeProgress = Math.max(0, Math.min(1, 1 - remMs / SWORD_COOLDOWN_MS));
      } else {
        this.cooldownUntil = 0;
        this.readyFlashUntil = nowPerf + 260;
      }
    }
    const readyFlash = nowPerf < this.readyFlashUntil ? Math.max(0, (this.readyFlashUntil - nowPerf) / 260) : 0;

    if (showAim && selfPos) {
      this.rangeRing.visible = true;
      this.rangeRing
        .clear()
        .circle(selfPos.x, selfPos.y, SWORD_MAX_RANGE)
        .fill({ color: 0x4ade80, alpha: 0.05 })
        .stroke({ color: 0x4ade80, width: 1.5, alpha: cooling ? 0.25 : 0.55 });

      if (this.aimWorld) {
        let dx = this.aimWorld.x - selfPos.x;
        let dy = this.aimWorld.y - selfPos.y;
        const d = Math.hypot(dx, dy);
        if (d > SWORD_MAX_RANGE) {
          dx *= SWORD_MAX_RANGE / d;
          dy *= SWORD_MAX_RANGE / d;
        }
        const ax = selfPos.x + dx;
        const ay = selfPos.y + dy;
        this.aimReticle.visible = true;
        this.aimReticle.clear();
        if (cooling) {
          drawSwordCooldownArc(this.aimReticle, ax, ay, 6.2, 2, chargeProgress);
        } else {
          this.aimReticle
            .circle(ax, ay, 5.2)
            .stroke({ color: readyFlash > 0 ? 0xbef264 : 0x4ade80, width: 1.4, alpha: 0.92 })
            .circle(ax, ay, 1.5)
            .fill({ color: 0xffffff, alpha: 0.95 });
          if (readyFlash > 0) {
            this.aimReticle
              .circle(ax, ay, 5.2 + (1 - readyFlash) * 6)
              .stroke({ color: 0x86efac, width: 1.4, alpha: readyFlash * 0.75 });
          }
        }
      } else {
        this.aimReticle.visible = false;
      }
    } else {
      this.rangeRing.visible = false;
      this.aimReticle.visible = false;
    }

    for (let i = this.hitEffects.length - 1; i >= 0; i--) {
      const fx = this.hitEffects[i]!;
      fx.age += dt;
      if (fx.age >= fx.life) {
        fx.box.destroy({ children: true });
        this.hitEffects.splice(i, 1);
        continue;
      }
      const p = fx.age / fx.life;
      fx.slashLine.alpha = Math.max(0, 1 - p * 1.9);
      fx.slashLine.scale.set(0.85 + p * 0.45);
      const alpha = Math.max(0, 1 - p);
      for (const sp of fx.particles) {
        sp.vy += 95 * dt;
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        sp.sprite.position.set(sp.x, sp.y);
        sp.sprite.alpha = alpha;
      }
    }
  }
}
