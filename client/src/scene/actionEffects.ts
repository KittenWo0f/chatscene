import { Container, Graphics, GraphicsContext } from 'pixi.js';
import type { ExpressionAnimName, Vec2 } from '@chatscene/shared';

const SHAPES = {
  spark: ['..#..', '..#..', '##+##', '..#..', '..#..'],
  note: ['...##', '...#.', '...#.', '.###.', '###+.', '.##..'],
  tear: ['.#.', '.#.', '###', '#+#', '.#.'],
  laugh: ['..##', '.##.', '##..', '#...'],
  confetti: ['.##', '###', '##.'],
  steam: ['..##..', '.##+..', '.####.', '##++##', '.####.', '..##..'],
  sleep: ['#####', '...#.', '..#..', '.#...', '#####'],
  heart: ['.##.##.', '##+####', '#######', '.#####.', '..###..', '...#...'],
  sweat: ['..#..', '.##..', '.###.', '##+#.', '.###.'],
} as const;

type Shape = keyof typeof SHAPES;

interface Origin extends Vec2 {
  bone: 'head' | 'armR';
}

interface Effect {
  shape: Shape;
  every: number;
  life: number;
  colors: readonly number[];
  origins: readonly Origin[];
  vx: number;
  vy: number;
  gravity: number;
  growth?: number;
  sway?: number;
}

const EFFECTS: Record<ExpressionAnimName, Effect> = {
  wave: {
    shape: 'spark', every: 0.18, life: 0.50, colors: [0xffdb73, 0x9dece5],
    origins: [{ bone: 'armR', x: 2, y: 18 }],
    vx: 14, vy: -17, gravity: 3, growth: -0.5,
  },
  dance: {
    shape: 'note', every: 0.24, life: 1.10, colors: [0xb69bff, 0x75eddf, 0xff9fce],
    origins: [{ bone: 'head', x: -18, y: -7 }, { bone: 'head', x: 18, y: -15 }],
    vx: 12, vy: -33, gravity: 6, sway: 3.5,
  },
  sad: {
    shape: 'tear', every: 0.15, life: 0.58, colors: [0x62c8ff, 0x93e2ff],
    origins: [{ bone: 'head', x: -4, y: -7 }, { bone: 'head', x: 4, y: -7 }],
    vx: 6, vy: 19, gravity: 66,
  },
  laugh: {
    shape: 'laugh', every: 0.15, life: 0.60, colors: [0xffb84f, 0xffe083],
    origins: [{ bone: 'head', x: -14, y: -15 }, { bone: 'head', x: 14, y: -15 }],
    vx: 25, vy: -26, gravity: 24,
  },
  cheer: {
    shape: 'confetti', every: 0.10, life: 1.0, colors: [0xff6e9c, 0xffd66b, 0x79e8bc, 0xc3a3ff],
    origins: [{ bone: 'head', x: -12, y: -20 }, { bone: 'head', x: 12, y: -20 }],
    vx: 29, vy: -46, gravity: 106, sway: 3,
  },
  angry: {
    shape: 'steam', every: 0.12, life: 0.86, colors: [0xff453c, 0xff694c, 0xde304d],
    origins: [{ bone: 'head', x: -12, y: -16 }, { bone: 'head', x: 12, y: -16 }],
    vx: 17, vy: -24, gravity: -11, growth: 1.65, sway: 3,
  },
  sleep: {
    shape: 'sleep', every: 0.39, life: 1.40, colors: [0x9baaff, 0xc0c7ff],
    origins: [{ bone: 'head', x: 11, y: -16 }],
    vx: 12, vy: -24, gravity: 0, growth: 0.45, sway: 3.5,
  },
  love: {
    shape: 'heart', every: 0.20, life: 1.26, colors: [0xff3f72, 0xff729d, 0xffa4c0],
    origins: [{ bone: 'head', x: -9, y: -19 }, { bone: 'head', x: 9, y: -19 }],
    vx: 12, vy: -32, gravity: -3, growth: 0.3, sway: 4,
  },
  panic: {
    shape: 'sweat', every: 0.15, life: 0.72, colors: [0x5bddf3, 0xa2efff],
    origins: [{ bone: 'head', x: -12, y: -17 }, { bone: 'head', x: 12, y: -17 }],
    vx: 33, vy: -31, gravity: 104,
  },
};

interface Particle {
  graphic: Graphics;
  effect: Effect;
  start: Vec2;
  velocity: Vec2;
  age: number;
  scale: number;
  spin: number;
}

const OUTLINE_COLOR = 0x192138;
const glyphs = new Map<string, GraphicsContext>();

function makeGlyph(shape: Shape, color: number): Graphics {
  const key = `${shape}:${color}`;
  let context = glyphs.get(key);
  if (!context) {
    const pattern = SHAPES[shape];
    const width = pattern[0].length;
    const height = pattern.length;
    const occupied = (x: number, y: number): boolean => {
      const pixel = pattern[y]?.[x];
      return pixel === '#' || pixel === '+';
    };

    context = new GraphicsContext();
    for (let y = -1; y <= height; y++) {
      for (let x = -1; x <= width; x++) {
        const touchesGlyph = [-1, 0, 1].some((dy) => [-1, 0, 1].some((dx) => occupied(x + dx, y + dy)));
        if (!occupied(x, y) && touchesGlyph) context.rect(x - width / 2, y - height / 2, 1, 1);
      }
    }
    context.fill(OUTLINE_COLOR);

    for (const [mark, fill] of [['#', color], ['+', 0xfff6ef]] as const) {
      if (!pattern.some((row) => row.includes(mark))) continue;
      for (const [y, row] of pattern.entries()) {
        for (let x = 0; x < row.length; x++) {
          if (row[x] === mark) context.rect(x - width / 2, y - height / 2, 1, 1);
        }
      }
      context.fill(fill);
    }
    glyphs.set(key, context);
  }
  return new Graphics(context);
}

export class ActionEffects {
  readonly root = new Container({ eventMode: 'none' });

  private action: ExpressionAnimName | null = null;
  private untilEmit = 0;
  private emission = 0;
  private readonly particles: Particle[] = [];

  update(action: ExpressionAnimName | null, dt: number, facingLeft: boolean, resolveOrigin: (origin: Origin) => Vec2 | null): void {
    if (action !== this.action) {
      this.action = action;
      this.untilEmit = 0;
      this.emission = 0;
    }

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const particle = this.particles[i]!;
      particle.age += dt;
      if (particle.age >= particle.effect.life) {
        particle.graphic.destroy();
        this.particles.splice(i, 1);
      } else {
        this.draw(particle, facingLeft);
      }
    }

    if (!action || (this.untilEmit -= dt) > 0) return;
    const effect = EFFECTS[action];
    this.untilEmit += effect.every;
    const origin = effect.origins[this.emission % effect.origins.length]!;
    const start = resolveOrigin(origin);
    if (!start) return;
    const color = effect.colors[this.emission % effect.colors.length]!;
    this.emission++;
    const graphic = makeGlyph(effect.shape, color);
    const side = Math.sign(origin.x) || 1;
    const particle: Particle = {
      graphic,
      effect,
      start,
      velocity: { x: effect.vx * side * (0.65 + Math.random() * 0.7), y: effect.vy * (0.85 + Math.random() * 0.3) },
      age: 0,
      scale: 0.9 + Math.random() * 0.45,
      spin: effect.shape === 'confetti' ? (Math.random() - 0.5) * 9 : 0,
    };
    this.root.addChild(graphic);
    this.particles.push(particle);
    this.draw(particle, facingLeft);
  }

  private draw(particle: Particle, facingLeft: boolean): void {
    const { graphic, age, effect, start, velocity } = particle;
    const progress = age / effect.life;
    graphic.position.set(
      start.x + velocity.x * age + (effect.sway ?? 0) * Math.sin(progress * Math.PI * 2),
      start.y + velocity.y * age + effect.gravity * age * age / 2,
    );
    const readable = effect.shape === 'sleep' || effect.shape === 'note';
    const scale = particle.scale * (1 + (effect.growth ?? 0) * progress);
    graphic.scale.set(facingLeft && readable ? -scale : scale, scale);
    graphic.rotation = particle.spin * age;
    graphic.alpha = (effect.shape === 'steam' ? 0.75 : 0.95) * Math.min(1, (age + 0.035) * 18, (1 - progress) * 3);
  }
}
