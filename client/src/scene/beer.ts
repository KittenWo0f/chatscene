import { Container, Graphics, Point, type PointData } from 'pixi.js';
import { BEER_CLINK_MS, BEER_SHATTER_MS, BEER_THROW_MS, BEER_TOAST_MS, type BeerView } from '@chatscene/shared';

const HOLD = -30;
const REACH = -66;
const DRINK = -240;
const WINDUP = -210;
const RELEASE = -279;
const GRIP = 14;
const THROW_DISTANCE = 54;

function blend(from: number, to: number, t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return from + (to - from) * u * u * (3 - 2 * u);
}

/** Кружка в руке и её полёт, привязанные к общему времени тоста. */
export class BeerProp {
  readonly root = new Container({ eventMode: 'none' });
  readonly flightRoot = new Container({ eventMode: 'none' });
  private readonly mug = new Container();
  private readonly fill = new Graphics().rect(-4, -8, 8, 8).fill(0xc87829)
    .rect(-3, -7, 2, 6).fill(0xf4b94f);
  private readonly foam = new Graphics().rect(-5, -6, 10, 3).fill(0xffedb5)
    .rect(-4, -7, 7, 2).fill(0xfff8dc);
  private readonly spark = new Graphics().poly([0, -6, 1, -1, 6, 0, 1, 1, 0, 6, -1, 1, -6, 0, -1, -1])
    .fill(0xffd871).stroke({ color: 0x37293a, width: 0.6 });
  private readonly fragments = new Container();
  private readonly shards: Graphics[] = [];
  private readonly impact = new Graphics().ellipse(0, 0, 7, 2).stroke({ width: 0.9, color: 0xffe6a3 });
  private readonly point = new Point();
  private releaseOrigin: PointData | null = null;
  private view: BeerView | undefined;
  private elapsed = 0;

  constructor() {
    this.root.position.set(0, GRIP);
    this.root.visible = false;
    this.flightRoot.visible = false;
    const glass = new Graphics()
      .rect(3, -4, 6, 7).fill(0x302a37)
      .rect(5, -3, 3, 5).fill(0xffd67c)
      .rect(5, -2, 2, 3).fill(0x302a37)
      .rect(-5, -6, 10, 12).fill(0x302a37)
      .rect(-4, -5, 8, 10).fill(0xffd998);
    this.fill.y = 4;
    this.spark.position.set(6, -9);
    this.mug.addChild(glass, this.fill, this.foam, this.spark);
    this.root.addChild(this.mug);
    this.flightRoot.addChild(this.fragments);
    this.fragments.addChild(this.impact);
    for (let i = 0; i < 7; i++) {
      const shard = new Graphics().poly([-2, 1, 0, -2 - (i % 3), 2 + (i % 2), 1])
        .fill(i % 2 === 0 ? 0xffe6ac : 0xb97f3d)
        .stroke({ width: 0.6, color: 0x302a37 });
      this.fragments.addChild(shard);
      this.shards.push(shard);
    }
  }

  get toasting(): boolean {
    return typeof this.view === 'object';
  }

  sync(view: BeerView | undefined): void {
    if (typeof view === 'object') {
      if (typeof this.view === 'object' && view.startedAt === this.view.startedAt) {
        this.elapsed = Math.max(this.elapsed, view.elapsedMs);
      } else {
        this.elapsed = view.elapsedMs;
        this.releaseOrigin = null;
      }
    } else {
      this.elapsed = 0;
      this.releaseOrigin = null;
    }
    this.view = view;
  }

  update(dt: number): number | undefined {
    this.root.visible = this.view !== undefined;
    if (!this.view) {
      this.flightRoot.visible = false;
      return undefined;
    }
    if (this.view === 'held') {
      this.fill.scale.y = 1;
      this.foam.alpha = 1;
      this.spark.alpha = 0;
      return HOLD;
    }
    this.elapsed = Math.min(BEER_TOAST_MS, this.elapsed + dt * 1000);
    const t = this.elapsed;
    const remaining = Math.max(0, Math.min(1, (1740 - t) / 560));
    this.fill.scale.y = remaining;
    this.foam.alpha = remaining;

    const spark = Math.max(0, 1 - Math.abs(t - BEER_CLINK_MS - 25) / 155);
    this.spark.alpha = this.view.spark ? spark : 0;
    this.spark.scale.set(0.7 + spark * 0.45);
    if (t < 690) return blend(HOLD, REACH, t / BEER_CLINK_MS);
    if (t < 1730) return blend(REACH, DRINK, (t - 690) / 420);
    if (t < 1900) return blend(DRINK, WINDUP, (t - 1730) / 170);
    if (t < BEER_THROW_MS) return blend(WINDUP, RELEASE, (t - 1900) / (BEER_THROW_MS - 1900));
    return blend(RELEASE, HOLD - 360, (t - BEER_THROW_MS) / 290);
  }

  align(arm: Container): void {
    if (!this.view) return;
    if (this.elapsed < BEER_THROW_MS) {
      if (this.mug.parent !== this.root) this.root.addChild(this.mug);
      this.mug.visible = true;
      this.mug.position.set(0, 0);
      this.flightRoot.visible = false;
      const tiltIn = blend(0, 0.78, (this.elapsed - 970) / 350);
      const tilt = this.elapsed < 1730 ? tiltIn : blend(0.78, 0, (this.elapsed - 1730) / 220);
      this.mug.rotation = -arm.rotation + tilt;
      return;
    }

    let from = this.releaseOrigin;
    if (!from) {
      const rad = (RELEASE * Math.PI) / 180;
      this.point.set(arm.x - GRIP * Math.sin(rad), arm.y + GRIP * Math.cos(rad));
      from = this.flightRoot.toLocal(this.point, arm.parent ?? undefined);
      this.releaseOrigin = from;
    }
    if (this.mug.parent !== this.flightRoot) this.flightRoot.addChild(this.mug);
    this.flightRoot.visible = true;
    const landingX = from.x - THROW_DISTANCE;

    if (this.elapsed < BEER_SHATTER_MS) {
      const p = (this.elapsed - BEER_THROW_MS) / (BEER_SHATTER_MS - BEER_THROW_MS);
      this.mug.visible = true;
      this.mug.position.set(from.x - THROW_DISTANCE * p, from.y * (1 - p) - 2 * p - 24 * Math.sin(Math.PI * p));
      this.mug.rotation = -p * Math.PI * 2.6;
      this.fragments.visible = false;
    } else {
      this.mug.visible = false;
      this.fragments.visible = true;
      this.fragments.position.set(landingX, -2);
      this.drawFragments((this.elapsed - BEER_SHATTER_MS) / (BEER_TOAST_MS - BEER_SHATTER_MS));
    }
  }

  private drawFragments(p: number): void {
    this.fragments.alpha = 1 - p;
    this.impact.scale.set(0.45 + p * 1.4);
    this.impact.alpha = Math.max(0, 1 - p * 2.5);
    for (const [i, shard] of this.shards.entries()) {
      const x = (i - 3.8) * (2 + 5.2 * p);
      const y = -(9 + (i % 3) * 5) * Math.sin(p * Math.PI);
      shard.position.set(x, y);
      shard.rotation = (i - 3) * p;
    }
  }
}
