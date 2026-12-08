import { Container, Graphics, Sprite, Texture } from 'pixi.js';
import type { Location } from '@chatscene/shared';

interface Snowflake {
  sprite: Sprite;
  x: number;
  y: number;
  vy: number;
  vx: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
}

interface SmokePuff {
  sprite: Sprite;
  originX: number;
  originY: number;
  age: number;
  life: number;
  vx: number;
  vy: number;
  swayAmp: number;
  phase: number;
}

interface GarlandLight {
  core: Sprite;
  halo: Sprite;
  glint: Sprite;
  phase: number;
  speed: number;
}

/** Атмосферные эффекты зимней локации: дым из труб, гирлянды, ёлка и снегопад. */
export class WinterAmbienceController {
  private snowLayer: Container | null = null;
  private snowMask: Graphics | null = null;
  private snowflakes: Snowflake[] = [];
  private snowClock = 0;
  private ambientLayer: Container | null = null;
  private treeLightsLayer: Container | null = null;
  private smokePuffs: SmokePuff[] = [];
  private garlandLights: GarlandLight[] = [];
  private starGlow: Sprite | null = null;
  private ambientClock = 0;

  constructor(private readonly world: Container) {}

  clear(): void {
    if (this.snowLayer) {
      this.snowLayer.mask = null;
      this.snowLayer.destroy({ children: true });
      this.snowLayer = null;
    }
    if (this.snowMask) {
      this.snowMask.destroy();
      this.snowMask = null;
    }
    this.snowflakes = [];
    this.snowClock = 0;

    if (this.ambientLayer) {
      this.ambientLayer.destroy({ children: true });
      this.ambientLayer = null;
    }
    if (this.treeLightsLayer) {
      this.treeLightsLayer.destroy({ children: true });
      this.treeLightsLayer = null;
    }
    this.smokePuffs = [];
    this.garlandLights = [];
    this.starGlow = null;
    this.ambientClock = 0;
  }

  init(loc: Location, treeTexture: Texture | null): void {
    this.initAmbience(loc.christmasTree, treeTexture);
    this.initSnow(loc.width, loc.height);
  }

  private initAmbience(tree: Location['christmasTree'], texture: Texture | null): void {
    const ambient = new Container();
    ambient.zIndex = 60;
    ambient.eventMode = 'none';
    this.world.addChild(ambient);
    this.ambientLayer = ambient;

    const chimneys = [
      { x: 104, y: 38 },
      { x: 208, y: 44 },
      { x: 362, y: 30 },
      { x: 484, y: 40 },
      { x: 618, y: 38 },
    ];
    for (const ch of chimneys) {
      for (let i = 0; i < 6; i++) {
        const sprite = new Sprite(Texture.WHITE);
        sprite.tint = 0xeef5ff;
        ambient.addChild(sprite);
        const life = 2.4 + Math.random() * 0.8;
        this.smokePuffs.push({
          sprite,
          originX: ch.x + (Math.random() - 0.5) * 2,
          originY: ch.y,
          age: (i / 6) * life,
          life,
          vx: 3.5 + Math.random() * 2.5,
          vy: -10 - Math.random() * 4,
          swayAmp: 1.5 + Math.random() * 1.5,
          phase: Math.random() * Math.PI * 2,
        });
      }
    }

    const addBulb = (layer: Container, x: number, y: number, color: number, idx: number, speed: number): void => {
      const halo = new Sprite(Texture.WHITE);
      halo.anchor.set(0.5);
      halo.width = 6;
      halo.height = 6;
      halo.position.set(x + 1, y + 1);
      halo.tint = color;

      const core = new Sprite(Texture.WHITE);
      core.width = 2;
      core.height = 2;
      core.position.set(x, y);
      core.tint = color;

      const glint = new Sprite(Texture.WHITE);
      glint.width = 1;
      glint.height = 1;
      glint.position.set(x, y);
      glint.tint = 0xffffff;

      layer.addChild(halo, core, glint);
      this.garlandLights.push({ core, halo, glint, phase: idx * 0.72, speed });
    };

    const houseCols = [0xff5964, 0xffe066, 0x4dd2ff, 0x6ef7a7];
    const houses = [
      { x: 8, y: 46, w: 108 },
      { x: 122, y: 52, w: 98 },
      { x: 228, y: 38, w: 146 },
      { x: 382, y: 48, w: 114 },
      { x: 504, y: 46, w: 126 },
    ];
    let idx = 0;
    for (const h of houses) {
      for (let lx = h.x + 3; lx < h.x + h.w - 4; lx += 8) {
        addBulb(ambient, lx, h.y + 27, houseCols[Math.floor(lx / 8) % houseCols.length]!, idx++, 2.8);
      }
    }

    const strings = [
      { x1: 74, y1: 135, x2: 224, y2: 135, droop: 10 },
      { x1: 416, y1: 135, x2: 566, y2: 135, droop: 10 },
    ];
    for (const s of strings) {
      const steps = Math.max(1, Math.abs(s.x2 - s.x1));
      for (let i = 0; i <= steps; i += 6) {
        const t = i / steps;
        const bx = Math.round(s.x1 + (s.x2 - s.x1) * t);
        const by = Math.round(s.y1 + (s.y2 - s.y1) * t + Math.sin(t * Math.PI) * s.droop) + 1;
        addBulb(ambient, bx, by, houseCols[(i / 6) % houseCols.length]!, idx++, 3.3);
      }
    }

    const treeCols = [0xff5964, 0xffe066, 0x4dd2ff, 0xff85d8, 0x6ef7a7];
    if (!tree || !texture) return;
    const treeLayer = new Container();
    treeLayer.zIndex = tree.y;
    treeLayer.eventMode = 'none';
    treeLayer.addChild(new Sprite(texture));
    this.world.addChild(treeLayer);
    this.treeLightsLayer = treeLayer;

    const { x: tcx, y: treeBaseY } = tree;
    const garlandRows = [
      { y: treeBaseY - 62, hw: 10 },
      { y: treeBaseY - 47, hw: 17 },
      { y: treeBaseY - 31, hw: 24 },
      { y: treeBaseY - 14, hw: 31 },
    ];
    garlandRows.forEach((g, rowIdx) => {
      for (let x = -g.hw + 3; x <= g.hw - 3; x += 4) {
        if (Math.abs(x) % 8 === 3) {
          const droop = Math.round(Math.cos((x / g.hw) * 1.3) * 3);
          addBulb(treeLayer, tcx + x - 1, g.y + droop, treeCols[(Math.abs(x) + rowIdx) % treeCols.length]!, idx++, 3.6);
        }
      }
    });

    const star = new Sprite(Texture.WHITE);
    star.anchor.set(0.5);
    star.position.set(tcx, treeBaseY - 90);
    star.width = 14;
    star.height = 14;
    star.tint = 0xffe67a;
    treeLayer.addChild(star);
    this.starGlow = star;
  }

  private initSnow(width: number, height: number): void {
    const layer = new Container();
    layer.zIndex = 10000;
    layer.eventMode = 'none';
    const mask = new Graphics().rect(0, 0, width, height).fill(0xffffff);
    mask.eventMode = 'none';
    layer.mask = mask;
    this.world.addChild(mask, layer);
    this.snowLayer = layer;
    this.snowMask = mask;

    const count = 115;
    for (let i = 0; i < count; i++) {
      const near = i % 3 === 0;
      const size = near ? 2 : 1;
      const sprite = new Sprite(Texture.WHITE);
      sprite.width = size;
      sprite.height = size;
      sprite.tint = i % 5 === 0 ? 0xd9ecff : 0xffffff;
      sprite.alpha = near ? 0.55 + Math.random() * 0.35 : 0.35 + Math.random() * 0.35;
      const x = Math.random() * width;
      const y = Math.random() * height;
      sprite.position.set(x, y);
      layer.addChild(sprite);
      this.snowflakes.push({
        sprite,
        x,
        y,
        vy: near ? 26 + Math.random() * 18 : 14 + Math.random() * 12,
        vx: near ? -7 - Math.random() * 6 : -4 - Math.random() * 4,
        swayAmp: near ? 6 + Math.random() * 6 : 3 + Math.random() * 4,
        swayFreq: 0.9 + Math.random() * 1.1,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  update(loc: Location | null, dt: number): void {
    if (!loc || (this.snowflakes.length === 0 && this.smokePuffs.length === 0 && this.garlandLights.length === 0)) return;
    const stepDt = Math.min(dt, 0.1);
    this.snowClock += stepDt;
    this.ambientClock += stepDt;
    const { width, height } = loc;

    for (const f of this.snowflakes) {
      f.y += f.vy * stepDt;
      f.x += f.vx * stepDt;
      if (f.y >= height) f.y -= height;
      if (f.x < 0) f.x += width;
      else if (f.x >= width) f.x -= width;
      const sway = Math.sin(this.snowClock * f.swayFreq + f.phase) * f.swayAmp;
      f.sprite.position.set((f.x + sway + width) % width, f.y);
    }

    for (const p of this.smokePuffs) {
      p.age += stepDt;
      if (p.age >= p.life) p.age -= p.life;
      const t = p.age / p.life;
      const px = Math.round(p.originX + p.vx * p.age + Math.sin(p.age * 2.4 + p.phase) * p.swayAmp);
      const py = Math.round(p.originY + p.vy * p.age);
      const w = 2 + Math.round(t * 4);
      const h = 2 + Math.round(t * 2);
      p.sprite.width = w;
      p.sprite.height = h;
      p.sprite.position.set(px - Math.floor(w / 2), py - Math.floor(h / 2));
      p.sprite.tint = t < 0.45 ? 0xf2f7ff : 0xd0dfef;
      const fadeIn = Math.min(1, t / 0.14);
      const fadeOut = Math.max(0, 1 - t);
      p.sprite.alpha = 0.62 * fadeIn * fadeOut * fadeOut;
    }

    for (let i = 0; i < this.garlandLights.length; i++) {
      const g = this.garlandLights[i]!;
      const wave = 0.5 + 0.5 * Math.sin(this.ambientClock * g.speed + g.phase);
      const twinkle = 0.5 + 0.5 * Math.sin(this.ambientClock * 5.7 + i * 2.13);
      const intensity = Math.min(1, wave * 0.72 + twinkle * 0.42);
      g.core.alpha = 0.12 + 0.88 * intensity;
      g.halo.alpha = 0.03 + 0.34 * intensity * intensity;
      g.glint.alpha = intensity > 0.72 ? (intensity - 0.72) / 0.28 : 0;
    }

    if (this.starGlow) {
      const pulse = 0.5 + 0.5 * Math.sin(this.ambientClock * 2.4);
      this.starGlow.alpha = 0.14 + 0.24 * pulse;
      const size = 12 + pulse * 5;
      this.starGlow.width = size;
      this.starGlow.height = size;
    }
  }
}
