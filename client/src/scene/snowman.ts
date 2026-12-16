import { Container, Graphics, Sprite, type Texture } from 'pixi.js';
import { SNOWMAN_BREAK_WINDUP_MS, SNOWMAN_RESET_MS, SNOWMAN_SWING_MS, snowmanScale, type SnowmanView, type Vec2 } from '@chatscene/shared';

interface Fragment {
  node: Graphics;
  x: number;
  y: number;
  vx: number;
  vy: number;
  spin: number;
}

export interface SnowmanActorOptions {
  anchorX?: number;
  anchorY?: number;
  displayWidth?: number;
  displayHeight?: number;
  flipX?: boolean;
  flipY?: boolean;
  rotationDeg?: number;
  opacity?: number;
  tint?: number;
}

/** Рисует общий для всех игроков размер снеговика и разлетающиеся обломки. */
export class SnowmanActor {
  private readonly root = new Container({ eventMode: 'none' });
  private readonly sprite: Sprite;
  private readonly debris = new Container();
  private readonly gear = new Container();
  private readonly stick = new Graphics()
    .poly([-1.5, 2, 1.5, 2, 3, -9, 2.5, -19, -1.5, -20, -3, -11])
    .fill(0x986039)
    .stroke({ color: 0x35241e, width: 1.2 })
    .moveTo(-1, -17).lineTo(-0.5, -7).stroke({ color: 0xd6a272, width: 0.8 });
  private target: Vec2;
  private phase: SnowmanView['phase'];
  private facingLeft = false;
  private swingAgeMs = Infinity;
  private stride = 0;
  private readonly fragments: Fragment[];
  private readonly baseScaleX: number;
  private readonly baseScaleY: number;
  private hits = 0;
  private baseScale = 1;
  private hasSnapshot = false;
  private breakElapsedMs: number | null = null;
  private ageSinceHit = Infinity;
  private ageSinceRespawn = Infinity;

  constructor(world: Container, private readonly base: Vec2, texture: Texture, opt: SnowmanActorOptions = {}) {
    this.target = { ...base };
    this.root.position.set(base.x, base.y);
    this.root.zIndex = base.y;
    if (opt.rotationDeg) this.root.rotation = (opt.rotationDeg * Math.PI) / 180;
    if (typeof opt.opacity === 'number') this.root.alpha = opt.opacity;

    this.sprite = new Sprite(texture);
    this.sprite.anchor.set(opt.anchorX ?? 0.5, opt.anchorY ?? 26 / 31);
    if (opt.tint !== undefined) this.sprite.tint = opt.tint;

    const texW = Math.max(1, texture.width);
    const texH = Math.max(1, texture.height);
    const sx = opt.displayWidth ? opt.displayWidth / texW : 1;
    const sy = opt.displayHeight ? opt.displayHeight / texH : 1;
    this.baseScaleX = sx * (opt.flipX ? -1 : 1);
    this.baseScaleY = sy * (opt.flipY ? -1 : 1);

    this.fragments = this.makeFragments();
    this.debris.visible = false;
    const face = new Graphics()
      .rect(-4.5, -17.8, 8.5, 4.2).fill(0xe4eff7)
      .poly([-4.4, -18.6, -0.5, -16.9, -0.8, -15.7, -4.7, -17.4])
      .poly([4.4, -18.6, 0.5, -16.9, 0.8, -15.7, 4.7, -17.4]).fill(0x30293b)
      .rect(-3.6, -16.1, 1.7, 1.6).rect(1.9, -16.1, 1.7, 1.6).fill(0xb72d38);
    this.stick.position.set(6, -10);
    this.gear.addChild(face, this.stick);
    this.gear.visible = false;
    this.root.addChild(this.sprite, this.gear, this.debris);
    world.addChild(this.root);
  }

  sync(view: SnowmanView): void {
    this.target = view.x !== undefined && view.y !== undefined ? { x: view.x, y: view.y } : this.base;
    if (!this.hasSnapshot || (this.phase && !view.phase)) {
      this.root.position.set(this.target.x, this.target.y);
      this.root.zIndex = this.target.y;
    }
    this.phase = view.phase;
    this.facingLeft = view.facing === 'l';
    this.swingAgeMs = view.swingElapsedMs ?? Infinity;
    if (!this.hasSnapshot) {
      this.hasSnapshot = true;
      this.baseScale = snowmanScale(view.hits);
    } else if (view.hits > this.hits) {
      this.ageSinceHit = 0;
    } else if (view.hits === 0 && this.breakElapsedMs !== null) {
      this.baseScale = 1;
      this.ageSinceRespawn = 0;
    }
    this.hits = view.hits;
    this.breakElapsedMs = view.breakElapsedMs === undefined
      ? null
      : Math.max(view.breakElapsedMs, this.breakElapsedMs ?? 0);
  }

  destroy(): void {
    this.root.destroy({ children: true });
  }

  update(rawDt: number): void {
    const dt = Math.min(rawDt, 0.1);
    const follow = 1 - Math.exp(-14 * dt);
    const dx = this.target.x - this.root.x;
    const dy = this.target.y - this.root.y;
    this.root.position.set(this.root.x + dx * follow, this.root.y + dy * follow);
    this.root.zIndex = this.root.y;
    this.swingAgeMs += dt * 1000;
    const moving = this.phase !== undefined && Math.hypot(dx, dy) > 0.6;
    if (moving) this.stride += dt * (this.phase === 'chase' ? 16 : 10);
    else this.stride = 0;
    this.ageSinceHit += dt;
    this.ageSinceRespawn += dt;
    this.baseScale += (snowmanScale(this.hits) - this.baseScale) * (1 - Math.exp(-14 * dt));

    if (this.breakElapsedMs !== null) {
      this.breakElapsedMs = Math.min(SNOWMAN_RESET_MS, this.breakElapsedMs + dt * 1000);
      if (this.breakElapsedMs >= SNOWMAN_BREAK_WINDUP_MS) {
        this.sprite.visible = false;
        this.gear.visible = false;
        this.debris.visible = true;
        this.drawDebris((this.breakElapsedMs - SNOWMAN_BREAK_WINDUP_MS) / 1000);
        return;
      }
    }

    this.sprite.visible = true;
    this.debris.visible = false;
    const pulse = this.ageSinceHit < 0.32 ? 0.11 * Math.sin((this.ageSinceHit / 0.32) * Math.PI) : 0;
    const respawn = this.ageSinceRespawn < 0.28
      ? 1 - 0.47 * (1 - this.ageSinceRespawn / 0.28) ** 2
      : 1;
    const windup = (this.breakElapsedMs ?? 0) / SNOWMAN_BREAK_WINDUP_MS;
    this.sprite.scale.set(
      this.baseScaleX * this.baseScale * respawn * (1 + pulse * 0.65 + windup * 0.11),
      this.baseScaleY * this.baseScale * respawn * (1 + pulse - windup * 0.12),
    );
    this.sprite.rotation = windup * 0.12 * Math.sin(windup * Math.PI * 5) + Math.sin(this.stride) * 0.08;
    this.sprite.y = -Math.abs(Math.sin(this.stride)) * 2.3;
    this.gear.visible = this.phase === 'chase';
    if (this.gear.visible) {
      const size = this.sprite.height / 31;
      this.gear.scale.set(this.facingLeft ? -size : size, size);
      this.gear.y = this.sprite.y + (26 - this.sprite.anchor.y * 31) * size;
      this.gear.rotation = this.sprite.rotation;
      const swing = Math.min(1, this.swingAgeMs / SNOWMAN_SWING_MS);
      this.stick.rotation = 0.43 + 1.9 * Math.sin(Math.PI * swing);
    }
  }

  private makeFragments(): Fragment[] {
    const fragments: Fragment[] = [];
    for (let i = 0; i < 13; i++) {
      const size = 2.8 + (i % 4) * 1.3;
      const node = new Graphics()
        .roundRect(-size / 2, -size / 2, size, size, 1)
        .fill(i % 3 === 0 ? 0xc3ddf2 : 0xf7fbff)
        .stroke({ color: 0x7a9abb, width: 0.65 });
      this.debris.addChild(node);
      const side = i % 2 === 0 ? 1 : -1;
      fragments.push({
        node,
        x: side * (i % 4) * 2.3,
        y: -3 - (i % 5) * 6,
        vx: side * (24 + (i % 6) * 7),
        vy: -32 - (i % 5) * 9,
        spin: side * (1 + (i % 4) * 0.7),
      });
    }
    const hat = new Graphics().rect(-4, -6, 8, 8).fill(0x2c3447)
      .rect(-4, -1, 8, 2).fill(0xd94848).rect(-7, 1, 14, 2).fill(0x222836);
    this.debris.addChild(hat);
    fragments.push({ node: hat, x: 0, y: -42, vx: 42, vy: -41, spin: 3.4 });
    return fragments;
  }

  private drawDebris(age: number): void {
    const opacity = Math.max(0, Math.min(1, (0.95 - age) / 0.35));
    for (const fragment of this.fragments) {
      const y = fragment.y + fragment.vy * age + 190 * age * age;
      fragment.node.position.set(fragment.x + fragment.vx * Math.min(age, 0.75), Math.min(-1, y));
      fragment.node.rotation = fragment.spin * age;
      fragment.node.alpha = opacity;
    }
  }
}
