import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import { SNOWBALL_COOLDOWN_MS, SNOWBALL_MAX_RANGE, SNOWBALL_LANDING_HEIGHT, snowballHeight, type SnowSplashView, type SnowballView } from '@chatscene/shared';

interface SnowballNode {
  box: Container;
  shadow: Graphics;
  ball: Graphics;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  durationMs: number;
  elapsedMs: number;
  splashed: boolean;
}

interface SplashParticle {
  sprite: Sprite;
  vx: number;
  vy: number;
  x: number;
  y: number;
}

interface SplashEffect {
  box: Container;
  age: number;
  life: number;
  particles: SplashParticle[];
}

function drawCooldownArc(
  gfx: Graphics,
  cx: number,
  cy: number,
  radius: number,
  arcWidth: number,
  progress: number,
  innerBase: number,
  innerSpan: number,
): void {
  const startAngle = -Math.PI / 2;
  const endAngle = startAngle + Math.PI * 2 * progress;
  gfx
    .circle(cx, cy, radius)
    .stroke({ color: 0x94a3b8, width: 1.15, alpha: 0.35 })
    .moveTo(cx + Math.cos(startAngle) * radius, cy + Math.sin(startAngle) * radius)
    .arc(cx, cy, radius, startAngle, endAngle)
    .stroke({ color: 0x38bdf8, width: arcWidth, alpha: 0.95 })
    .circle(cx, cy, innerBase + progress * innerSpan)
    .fill({ color: 0xffffff, alpha: 0.5 + progress * 0.45 });
}

/** Отрисовка летящих снежков, всплесков, индикатора перезарядки и прицела. */
export class SnowballController {
  private readonly snowballNodes = new Map<string, SnowballNode>();
  private readonly seenSplashes = new Map<string, number>();
  private localLandings: { x: number; y: number; at: number }[] = [];
  private readonly splashEffects: SplashEffect[] = [];
  private readonly rangeRing = new Graphics();
  private readonly selfChargeFx = new Graphics();
  private readonly aimReticle = new Graphics();
  aimWorld: { x: number; y: number } | null = null;
  private cooldownUntil = 0;
  private cooldownMs = SNOWBALL_COOLDOWN_MS;
  private readyFlashUntil = 0;

  constructor(private readonly world: Container) {
    this.rangeRing.zIndex = 50;
    this.rangeRing.eventMode = 'none';
    this.rangeRing.visible = false;
    this.selfChargeFx.zIndex = 51;
    this.selfChargeFx.eventMode = 'none';
    this.selfChargeFx.visible = false;
    this.aimReticle.zIndex = 9500;
    this.aimReticle.eventMode = 'none';
    this.aimReticle.visible = false;
    this.world.addChild(this.rangeRing, this.selfChargeFx, this.aimReticle);
  }

  clear(): void {
    for (const sb of this.snowballNodes.values()) sb.box.destroy({ children: true });
    this.snowballNodes.clear();
    for (const sp of this.splashEffects) sp.box.destroy({ children: true });
    this.splashEffects.length = 0;
    this.seenSplashes.clear();
    this.localLandings = [];
  }

  isCoolingDown(nowPerf = performance.now()): boolean {
    return nowPerf < this.cooldownUntil;
  }

  triggerCooldown(nowPerf = performance.now()): void {
    this.cooldownMs = SNOWBALL_COOLDOWN_MS;
    this.cooldownUntil = nowPerf + SNOWBALL_COOLDOWN_MS;
    this.readyFlashUntil = 0;
  }

  syncSnapshot(
    snowballs: readonly SnowballView[],
    splashes: readonly SnowSplashView[],
    selfId: string | null,
    onThrowAnim: (fromId: string) => void,
    onHitAnim: (hitId: string) => void,
  ): void {
    const aliveBalls = new Set<string>();
    for (const b of snowballs) {
      aliveBalls.add(b.id);
      let node = this.snowballNodes.get(b.id);
      if (!node) {
        const box = new Container();
        box.eventMode = 'none';
        const shadow = new Graphics().ellipse(0, 0, 3, 1.2).fill({ color: 0x162233, alpha: 0.35 });
        const ball = new Graphics().circle(0, 0, 3).fill(0xffffff).stroke({ color: 0x3b638f, width: 1 });
        box.addChild(shadow, ball);
        this.world.addChild(box);
        node = {
          box,
          shadow,
          ball,
          sx: b.sx,
          sy: b.sy,
          tx: b.tx,
          ty: b.ty,
          durationMs: Math.max(1, b.durationMs),
          elapsedMs: Math.max(0, b.elapsedMs),
          splashed: false,
        };
        this.snowballNodes.set(b.id, node);
        if (b.fromId && b.fromId !== selfId && b.elapsedMs < 220) {
          onThrowAnim(b.fromId);
        }
        if (node.elapsedMs >= node.durationMs) {
          this.splashNode(node);
        } else {
          this.positionSnowball(node);
        }
      } else if (!node.splashed) {
        node.sx = b.sx;
        node.sy = b.sy;
        node.tx = b.tx;
        node.ty = b.ty;
        node.durationMs = Math.max(1, b.durationMs);
        if (Math.abs(b.elapsedMs - node.elapsedMs) > 90) {
          node.elapsedMs = Math.max(0, b.elapsedMs);
          if (node.elapsedMs >= node.durationMs) {
            this.splashNode(node);
          } else {
            this.positionSnowball(node);
          }
        }
      }
    }

    for (const [id, node] of this.snowballNodes) {
      if (!aliveBalls.has(id)) {
        node.box.destroy({ children: true });
        this.snowballNodes.delete(id);
      }
    }

    const nowPerf = performance.now();
    this.localLandings = this.localLandings.filter((l) => nowPerf - l.at < 800);
    for (const sp of splashes) {
      if (this.seenSplashes.has(sp.id)) continue;
      this.seenSplashes.set(sp.id, nowPerf);
      if (sp.hitId) {
        this.spawnSplash(sp.x, sp.y, true);
        onHitAnim(sp.hitId);
      } else {
        const idx = this.localLandings.findIndex((l) => Math.hypot(l.x - sp.x, l.y - sp.y) <= 8);
        if (idx !== -1) this.localLandings.splice(idx, 1);
        else this.spawnSplash(sp.x, sp.y, false);
      }
    }
    const cutoff = nowPerf - 5000;
    for (const [id, ts] of this.seenSplashes) {
      if (ts < cutoff) this.seenSplashes.delete(id);
    }
  }

  private splashNode(node: SnowballNode): void {
    node.splashed = true;
    node.box.visible = false;
    this.spawnSplash(node.tx, node.ty, false);
    this.localLandings.push({ x: node.tx, y: node.ty, at: performance.now() });
  }

  private spawnSplash(x: number, y: number, hit: boolean): void {
    const box = new Container();
    box.position.set(x, y - (hit ? 12 : 2));
    box.zIndex = y + 8;
    box.eventMode = 'none';
    const particles: SplashParticle[] = [];
    const count = hit ? 10 : 7;
    for (let i = 0; i < count; i++) {
      const a = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      const spd = (hit ? 34 : 24) + Math.random() * 20;
      const sprite = new Sprite(Texture.WHITE);
      const sz = i % 3 === 0 ? 2 : 1.5;
      sprite.width = sz;
      sprite.height = sz;
      sprite.tint = i % 2 === 0 ? 0xffffff : 0xbbe8ff;
      box.addChild(sprite);
      particles.push({ sprite, vx: Math.cos(a) * spd, vy: Math.sin(a) * spd - 14, x: 0, y: 0 });
    }
    this.world.addChild(box);
    this.splashEffects.push({ box, age: 0, life: 0.36, particles });
  }

  private positionSnowball(node: SnowballNode): void {
    const u = Math.max(0, Math.min(1, node.elapsedMs / node.durationMs));
    const bx = node.sx + (node.tx - node.sx) * u;
    const by = node.sy + (node.ty - node.sy) * u;
    const dist = Math.hypot(node.tx - node.sx, node.ty - node.sy);
    const h = snowballHeight(u, dist);
    node.box.position.set(bx, by);
    node.box.zIndex = by + 4;
    node.ball.position.set(0, -h);
    const s = Math.max(0.55, 1 - (h - SNOWBALL_LANDING_HEIGHT) / 52);
    node.shadow.scale.set(s);
    node.shadow.alpha = 0.65 + 0.35 * s;
  }

  update(dt: number, showAim: boolean, selfPos: { x: number; y: number; facing: 'l' | 'r' } | null): void {
    const stepMs = Math.min(dt, 0.1) * 1000;
    for (const sb of this.snowballNodes.values()) {
      if (sb.splashed) continue;
      sb.elapsedMs = Math.min(sb.durationMs, sb.elapsedMs + stepMs);
      this.positionSnowball(sb);
      if (sb.elapsedMs >= sb.durationMs) this.splashNode(sb);
    }

    const nowPerf = performance.now();
    let cooling = false;
    let chargeProgress = 1;
    if (this.cooldownUntil > 0) {
      if (nowPerf < this.cooldownUntil) {
        cooling = true;
        const remMs = this.cooldownUntil - nowPerf;
        chargeProgress = Math.max(0, Math.min(1, 1 - remMs / Math.max(1, this.cooldownMs)));
      } else {
        this.cooldownUntil = 0;
        this.readyFlashUntil = nowPerf + 280;
      }
    }
    const readyFlash = nowPerf < this.readyFlashUntil ? Math.max(0, (this.readyFlashUntil - nowPerf) / 280) : 0;

    if (showAim && selfPos) {
      this.rangeRing.visible = true;
      this.rangeRing
        .clear()
        .circle(selfPos.x, selfPos.y, SNOWBALL_MAX_RANGE)
        .fill({ color: 0x7dd3fc, alpha: 0.04 })
        .stroke({ color: 0x7dd3fc, width: 1.5, alpha: cooling ? 0.28 : 0.48 });

      const handX = selfPos.x + (selfPos.facing === 'l' ? -8.5 : 8.5);
      const handY = selfPos.y - 12;
      this.selfChargeFx.visible = true;
      this.selfChargeFx.zIndex = selfPos.y + 2;
      this.selfChargeFx.clear();
      if (cooling) {
        drawCooldownArc(this.selfChargeFx, handX, handY, 6, 1.8, chargeProgress, 0.8, 2.0);
      } else {
        this.selfChargeFx
          .circle(handX, handY, 2.6)
          .fill({ color: 0xffffff, alpha: 0.95 })
          .stroke({ color: 0x3b638f, width: 0.9, alpha: 0.9 });
        if (readyFlash > 0) {
          this.selfChargeFx
            .circle(handX, handY, 4 + (1 - readyFlash) * 6.5)
            .stroke({ color: 0x86efac, width: 1.5, alpha: readyFlash * 0.85 });
        }
      }

      if (this.aimWorld) {
        let dx = this.aimWorld.x - selfPos.x;
        let dy = this.aimWorld.y - selfPos.y;
        const d = Math.hypot(dx, dy);
        if (d > SNOWBALL_MAX_RANGE) {
          dx *= SNOWBALL_MAX_RANGE / d;
          dy *= SNOWBALL_MAX_RANGE / d;
        }
        const ax = selfPos.x + dx;
        const ay = selfPos.y + dy;
        this.aimReticle.visible = true;
        this.aimReticle.clear();
        if (cooling) {
          drawCooldownArc(this.aimReticle, ax, ay, 6.2, 2, chargeProgress, 0.9, 2.0);
        } else {
          this.aimReticle
            .circle(ax, ay, 5.2)
            .stroke({ color: readyFlash > 0 ? 0x86efac : 0xffffff, width: 1.3, alpha: 0.9 })
            .circle(ax, ay, 1.4)
            .fill({ color: 0x38bdf8, alpha: 0.95 });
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
      this.selfChargeFx.visible = false;
      this.aimReticle.visible = false;
    }

    for (let i = this.splashEffects.length - 1; i >= 0; i--) {
      const sp = this.splashEffects[i]!;
      sp.age += dt;
      if (sp.age >= sp.life) {
        sp.box.destroy({ children: true });
        this.splashEffects.splice(i, 1);
        continue;
      }
      const alpha = Math.max(0, 1 - sp.age / sp.life);
      for (const p of sp.particles) {
        p.vy += 90 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.sprite.position.set(p.x, p.y);
        p.sprite.alpha = alpha;
      }
    }
  }
}
