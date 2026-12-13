const OUTLINE = '#263345';
const SNOW = '#f3f8ff';
const SNOW_SHADE = '#a6bed7';
const SHADOW = '#25374b55';

function shade(hex: string, delta: number): string {
  const value = Number.parseInt(hex.slice(1), 16);
  const channel = (offset: number) => Math.max(0, Math.min(255, ((value >> offset) & 255) + delta));
  return '#' + [16, 8, 0].map((offset) => channel(offset).toString(16).padStart(2, '0')).join('');
}

type Point = readonly [number, number];

class Pixels {
  constructor(private readonly ctx: CanvasRenderingContext2D) {}

  rect(x: number, y: number, w: number, h: number, color: string): void {
    this.ctx.fillStyle = color;
    this.ctx.fillRect(x, y, w, h);
  }

  oval(x: number, y: number, rx: number, ry: number, color: string): void {
    for (let row = -ry; row <= ry; row++) {
      const half = Math.floor(rx * Math.sqrt(1 - (row / (ry + 0.4)) ** 2));
      this.rect(x - half, y + row, half * 2 + 1, 1, color);
    }
  }

  poly(points: readonly Point[], color: string): void {
    const ys = points.map(([, y]) => y);
    for (let y = Math.min(...ys); y < Math.max(...ys); y++) {
      const scan = y + 0.5;
      const edges: number[] = [];
      for (let i = 0; i < points.length; i++) {
        const [ax, ay] = points[i]!;
        const [bx, by] = points[(i + 1) % points.length]!;
        if ((ay > scan) !== (by > scan)) edges.push(ax + (bx - ax) * (scan - ay) / (by - ay));
      }
      edges.sort((a, b) => a - b);
      for (let i = 0; i + 1 < edges.length; i += 2) {
        const start = Math.ceil(edges[i]! - 0.5);
        const end = Math.ceil(edges[i + 1]! - 0.5);
        this.rect(start, y, end - start, 1, color);
      }
    }
  }

  wood(x: number, y: number, w: number, h: number, base: string): void {
    this.rect(x, y, w, h, OUTLINE);
    this.rect(x + 1, y + 1, w - 2, h - 2, base);
    this.rect(x + 2, y + 1, w - 4, 1, shade(base, 42));
    this.rect(x + 2, y + h - 2, w - 4, 1, shade(base, -26));
    this.rect(x + 4, y + 2, Math.floor(w / 3), 1, shade(base, 17));
    this.rect(x + Math.floor(w * 0.55), y + h - 3, Math.floor(w / 4), 1, shade(base, -13));
  }

  snow(x: number, y: number, w: number, color = SNOW): void {
    this.rect(x + 1, y + 2, w - 1, 2, shade(color, -32));
    this.rect(x, y, w, 2, color);
    this.rect(x + 2, y - 1, Math.max(2, w - 5), 1, color);
    this.rect(x + Math.floor(w * 0.62), y + 2, Math.max(2, Math.floor(w * 0.26)), 1, color);
  }

  gift(x: number, y: number, w: number, h: number, box: string, ribbon: string): void {
    this.rect(x, y, w, h, OUTLINE);
    this.rect(x + 1, y + 1, w - 2, h - 2, shade(box, -18));
    this.rect(x + 1, y + 1, w - 2, 2, shade(box, 32));
    this.rect(x + w - 3, y + 3, 2, h - 4, shade(box, -41));
    this.rect(x + Math.floor(w / 2), y + 1, 2, h - 2, ribbon);
    this.rect(x + 1, y + Math.floor(h * 0.45), w - 2, 2, ribbon);
    this.rect(x + Math.floor(w / 2) - 2, y - 2, 2, 2, ribbon);
    this.rect(x + Math.floor(w / 2) + 2, y - 2, 2, 2, shade(ribbon, 22));
  }
}

/** Draws on the same integer grid as the square's pixel artwork. */
export function paintWinterAsset(
  ctx: CanvasRenderingContext2D,
  key: string,
  variant: string,
  parts: Readonly<Record<string, string>>,
): void {
  const p = new Pixels(ctx);
  const color = (name: string) => parts[name] ?? '#777c88';
  const shadow = (x: number, y: number, rx: number, ry = 2) => p.oval(x, y, rx, ry, SHADOW);
  const light = (x: number, y: number, c: string) => {
    p.rect(x - 1, y, 4, 4, shade(c, -50));
    p.rect(x, y, 2, 3, c);
    p.rect(x, y, 1, 1, shade(c, 44));
  };

  switch (key) {
    case 'tree':
    case 'pine': {
      const festive = key === 'tree' && variant === 'decorated';
      const white = festive || variant === 'snowy';
      const trunk = color('trunk');
      const foliage = color('foliage');
      const cx = ctx.canvas.width / 2;
      const bottom = ctx.canvas.height - 7;
      shadow(cx, bottom + 2, cx - 4, 3);
      p.wood(cx - 4, bottom - 13, 8, 14, trunk);
      for (let i = 0; i < 5; i++) {
        const y = bottom - 7 - Math.round(i * bottom * 0.155);
        const w = Math.round(cx * (0.95 - i * 0.15));
        const top = y - Math.round(bottom * 0.30);
        p.poly([[cx, top], [cx + w, y - 2], [cx + w - 5, y + 1], [cx - w + 4, y + 1], [cx - w, y - 2]], OUTLINE);
        p.poly([[cx, top + 3], [cx + w - 3, y - 3], [cx + w - 6, y - 1], [cx - w + 4, y - 1]], shade(foliage, -16));
        p.poly([[cx - 1, top + 5], [cx + 6, y - 4], [cx - w + 6, y - 3]], shade(foliage, 12));
        if (white) {
          const snow = color('snow');
          for (let dx = -w + 5; dx < w - 4; dx += 6) {
            const dy = (dx + w) % 4;
            p.snow(cx + dx, y - 5 + dy, 5, snow);
          }
        }
        if (festive) {
          for (let dx = -w + 8; dx < w - 4; dx += 12) {
            light(cx + dx, y - 7 - Math.abs(dx % 3), dx % 2 ? color('star') : color('ornaments'));
          }
        }
      }
      if (festive) {
        p.rect(cx - 2, 1, 4, 10, color('star'));
        p.rect(cx - 5, 4, 10, 4, color('star'));
        p.rect(cx - 1, 4, 2, 3, '#fff8d5');
        p.gift(cx - 21, bottom - 3, 9, 7, color('ornaments'), color('star'));
        p.gift(cx + 13, bottom - 5, 11, 8, '#536fb2', color('snow'));
      }
      break;
    }
    case 'snowman': {
      const body = color('body');
      shadow(15, 32, 12);
      for (const [x, y, rx, ry] of [[15, 25, 10, 7], [15, 14, 7, 6]] as const) {
        p.oval(x, y, rx, ry, OUTLINE);
        p.oval(x, y, rx - 1, ry - 1, shade(body, -35));
        p.oval(x - 1, y - 1, rx - 3, ry - 2, body);
        p.oval(x - 2, y - 2, rx - 5, Math.max(1, ry - 4), shade(body, 14));
      }
      p.rect(11, 12, 2, 2, OUTLINE);
      p.rect(17, 12, 2, 2, OUTLINE);
      p.rect(15, 15, 4, 1, color('nose'));
      p.rect(14, 24, 2, 2, OUTLINE);
      p.rect(14, 28, 2, 2, OUTLINE);
      if (variant === 'scarf') {
        p.wood(9, 4, 12, 6, color('hat'));
        p.rect(7, 9, 16, 2, OUTLINE);
        p.rect(9, 8, 12, 1, color('scarf'));
        p.rect(8, 18, 14, 3, shade(color('scarf'), -13));
        p.rect(17, 20, 3, 6, color('scarf'));
      }
      break;
    }
    case 'sleigh': {
      const body = variant === 'wood' ? '#955933' : color('body');
      shadow(33, 37, 29, 3);
      p.poly([[5, 32], [56, 32], [64, 27], [64, 31], [57, 36], [7, 36]], OUTLINE);
      p.poly([[7, 33], [56, 33], [62, 29], [62, 31], [56, 35], [8, 35]], color('runners'));
      p.rect(14, 26, 4, 7, color('trim'));
      p.rect(45, 25, 4, 8, color('trim'));
      p.gift(17, 11, 13, 13, '#367851', color('trim'));
      p.gift(33, 6, 13, 17, '#3f629d', SNOW);
      p.gift(10, 17, 12, 9, '#a63b45', color('trim'));
      p.poly([[7, 22], [15, 24], [49, 24], [57, 16], [61, 17], [54, 29], [10, 29]], OUTLINE);
      p.poly([[9, 23], [16, 25], [50, 25], [57, 18], [59, 18], [53, 28], [11, 28]], shade(body, 9));
      p.rect(15, 26, 35, 1, color('trim'));
      break;
    }
    case 'garland': {
      const bulbs = variant === 'warm' ? ['#ffcc74', '#ffecb6', '#f7a550']
        : variant === 'ice' ? ['#b2d8fa', '#f1f7ff', '#69bade'] : [color('bulb1'), color('bulb2'), color('bulb3')];
      const yAt = (x: number) => 4 + Math.round(13 * Math.sin((x - 3) / 103 * Math.PI));
      for (let x = 3; x < 107; x++) p.rect(x, yAt(x), 1, 2, color('wire'));
      for (let i = 0; i < 12; i++) {
        const x = 5 + i * 9;
        light(x, yAt(x) + 2, bulbs[i % bulbs.length]!);
      }
      p.snow(2, 4, 5);
      p.snow(103, 4, 5);
      break;
    }
    case 'stall': {
      const wood = color('wood');
      const roof = color('roof');
      shadow(38, 60, 33, 4);
      p.wood(12, 22, 8, 37, wood);
      p.wood(55, 22, 8, 37, wood);
      p.wood(12, 40, 51, 19, wood);
      for (let y = 44; y < 57; y += 4) p.rect(15, y, 44, 1, shade(wood, -19));
      p.wood(8, 38, 59, 6, shade(wood, 34));
      if (variant === 'treats') {
        p.gift(24, 29, 10, 9, '#a43b49', color('accent'));
        p.gift(36, 31, 12, 7, '#45619b', SNOW);
      } else {
        p.oval(26, 31, 5, 5, color('accent'));
        p.rect(24, 24, 4, 3, shade(color('accent'), 17));
        p.rect(35, 32, 5, 5, '#ab4a44');
        p.rect(43, 32, 5, 5, '#4b78a5');
      }
      p.poly([[13, 8], [62, 8], [69, 23], [6, 23]], OUTLINE);
      for (let i = 0; i < 10; i++) {
        const x = 8 + i * 6;
        const inset = i === 0 ? 5 : i === 9 ? -4 : 0;
        const stripe = i % 2 === 0 ? roof : color('stripe');
        p.poly([[x + inset, 10], [x + 5 + inset, 10], [x + 5, 23], [x, 23]], shade(stripe, -10));
        p.rect(x + 1, 22, 4, 3, stripe);
      }
      p.snow(14, 8, 48);
      p.rect(36, 48, 9, 4, shade(color('accent'), -21));
      light(58, 26, color('accent'));
      break;
    }
    case 'candy_cane': {
      const base = color('base');
      const stripe = variant === 'mint' ? '#3d9876' : color('stripe');
      shadow(9, 41, 7);
      p.poly([[5, 39], [5, 10], [8, 5], [13, 4], [18, 7], [20, 12], [20, 16], [14, 16], [14, 12], [12, 10], [11, 12], [11, 39]], OUTLINE);
      p.rect(6, 11, 4, 27, base);
      p.poly([[6, 11], [9, 6], [14, 6], [18, 9], [19, 15], [15, 15], [15, 11], [12, 9], [10, 11]], base);
      for (let y = 12; y <= 34; y += 6) {
        p.rect(6, y + 1, 2, 2, shade(stripe, -13));
        p.rect(8, y, 2, 2, stripe);
      }
      p.rect(10, 6, 3, 3, stripe);
      p.rect(15, 9, 3, 2, stripe);
      break;
    }
    case 'gifts': {
      shadow(20, 26, 18, 2);
      const ribbon = color('ribbon');
      if (variant === 'single') {
        p.gift(8, 7, 24, 18, color('box1'), ribbon);
      } else {
        p.gift(9, 5, 16, 14, color('box2'), SNOW);
        p.gift(20, 12, 17, 13, color('box1'), ribbon);
        p.gift(3, 16, 16, 10, shade(color('box2'), 22), ribbon);
      }
      break;
    }
    case 'oak':
    case 'blossom': {
      const blossom = key === 'blossom';
      const crown = variant === 'autumn' ? '#a96838' : variant === 'white' ? '#d9d3e2' : color('crown');
      const glow = variant === 'autumn' ? '#e5a84e' : variant === 'white' ? '#f5f3f6' : color('highlight');
      const trunk = color('trunk');
      shadow(33, 74, 26, 4);
      p.poly([[25, 73], [30, 65], [28, 42], [38, 41], [37, 66], [42, 74]], OUTLINE);
      p.poly([[28, 72], [32, 64], [30, 43], [36, 43], [35, 68], [38, 73]], trunk);
      p.rect(32, 52, 2, 15, shade(trunk, 36));
      const clumps = [[15, 34, 12, 14], [28, 25, 16, 19], [49, 30, 14, 17], [47, 43, 13, 12], [25, 43, 18, 13]] as const;
      for (const [x, y, rx, ry] of clumps) p.oval(x, y, rx, ry, OUTLINE);
      for (const [x, y, rx, ry] of clumps) p.oval(x, y, rx - 1, ry - 2, shade(crown, -21));
      for (const [i, [x, y, rx]] of clumps.entries()) {
        p.oval(x - 1, y - 5, rx - 4, 6, shade(crown, 2));
        for (let j = 0; j < 5; j++) {
          const dx = (j * 7 + i * 3) % 17 - 8;
          const dy = (j * 11 + i * 4) % 9;
          p.rect(x + dx, y - 7 + dy, blossom ? 2 : 3, 2, glow);
          if (blossom) p.rect(x + dx + 1, y - 8 + dy, 1, 1, shade(glow, 27));
        }
      }
      break;
    }
    case 'pond': {
      const ice = variant === 'frozen';
      const shore = color('shore');
      const water = ice ? '#a4c4db' : color('water');
      shadow(59, 34, 56, 19);
      p.oval(59, 28, 56, 24, OUTLINE);
      p.oval(59, 27, 54, 22, shade(shore, -13));
      p.oval(59, 25, 52, 20, shade(shore, 32));
      p.oval(59, 25, 47, 16, shade(water, -30));
      p.oval(59, 23, 45, 14, water);
      for (let i = 0; i < 12; i++) p.rect(18 + i * 7, 20 + i * 7 % 14, ice ? 8 : 5, 1, color('ripple'));
      p.snow(18, 40, 15);
      p.snow(87, 30, 15);
      break;
    }
    case 'bush': {
      const green = color('foliage');
      shadow(18, 23, 16);
      for (const [x, y, rx, ry] of [[8, 15, 7, 7], [16, 12, 8, 9], [26, 14, 9, 8]] as const) {
        p.oval(x, y, rx, ry, OUTLINE);
        p.oval(x, y, rx - 1, ry - 2, shade(green, -13));
        p.oval(x - 1, y - 3, rx - 3, ry - 4, shade(green, 19));
        if (variant === 'snowy') p.snow(x - 4, y - ry + 2, 8, color('snow'));
        else {
          p.rect(x - 3, y - 4, 2, 1, shade(green, 41));
          p.rect(x + 2, y + 1, 2, 1, shade(green, 27));
        }
      }
      break;
    }
    case 'bench': {
      const frame = color('frame');
      const wood = color('wood');
      shadow(24, 25, 22);
      p.wood(6, 7, 6, 19, frame);
      p.wood(36, 7, 6, 19, frame);
      p.wood(3, 4, 42, 5, wood);
      p.wood(3, 9, 42, 5, wood);
      p.wood(2, 15, 44, 8, shade(wood, 18));
      p.rect(4, 18, 40, 1, shade(wood, -8));
      p.snow(4, 4, 40, color('snow'));
      if (variant === 'snowy') p.snow(4, 16, 39, color('snow'));
      break;
    }
    case 'lantern': {
      const post = color('post');
      const glow = variant === 'unlit' ? '#697c91' : color('glow');
      shadow(12, 66, 10, 2);
      p.wood(10, 24, 4, 40, post);
      p.wood(7, 57, 10, 8, post);
      p.wood(4, 64, 16, 3, shade(post, 23));
      p.poly([[4, 12], [20, 12], [17, 25], [7, 25]], OUTLINE);
      p.poly([[6, 14], [18, 14], [16, 23], [8, 23]], shade(glow, -22));
      p.rect(9, 15, 6, 7, glow);
      p.rect(11, 13, 1, 10, shade(post, 23));
      p.poly([[3, 12], [7, 7], [11, 5], [14, 5], [21, 12]], color('cap'));
      p.snow(7, 7, 11);
      p.snow(6, 64, 13);
      break;
    }
    case 'snow_lantern': {
      const snow = color('snow');
      const glow = variant === 'dim' ? '#6d7f96' : color('glow');
      shadow(13, 25, 11);
      p.oval(13, 22, 11, 5, OUTLINE);
      p.oval(13, 21, 10, 4, shade(snow, -29));
      p.oval(13, 20, 9, 3, snow);
      p.wood(8, 10, 10, 11, '#475768');
      p.rect(10, 12, 6, 6, shade(glow, -22));
      p.rect(11, 13, 4, 4, glow);
      p.rect(13, 14, 1, 2, shade(glow, 35));
      p.oval(13, 10, 8, 3, SNOW_SHADE);
      p.oval(12, 9, 7, 2, snow);
      break;
    }
    case 'fountain': {
      const stone = color('stone');
      const wet = variant === 'active';
      const water = wet ? color('water') : shade(stone, -29);
      shadow(36, 44, 34, 9);
      p.oval(36, 42, 33, 11, OUTLINE);
      p.oval(36, 41, 31, 10, shade(stone, -24));
      p.oval(36, 37, 32, 9, shade(stone, 24));
      p.oval(36, 36, 27, 6, water);
      for (let x = 10; x < 66; x += 8) p.rect(x, 45 + (x % 3), 1, 3, shade(stone, -44));
      p.wood(32, 21, 9, 16, stone);
      p.oval(36, 20, 15, 4, OUTLINE);
      p.oval(36, 18, 14, 3, shade(stone, 27));
      if (wet) {
        for (let i = -9; i <= 9; i += 3) p.rect(36 + i, 9 + Math.round(i * i / 16), 1, 2, color('foam'));
        p.rect(35, 9, 2, 8, water);
        p.rect(16, 34, 7, 1, color('foam'));
        p.rect(51, 36, 5, 1, color('foam'));
      } else p.snow(25, 17, 23);
      p.snow(6, 35, 10);
      p.snow(54, 36, 10);
      break;
    }
    case 'mailbox': {
      const body = variant === 'blue' ? '#476b9f' : color('body');
      shadow(12, 35, 10);
      p.wood(10, 20, 5, 16, color('post'));
      p.poly([[3, 11], [6, 7], [17, 7], [21, 10], [21, 24], [3, 24]], OUTLINE);
      p.poly([[4, 11], [7, 8], [17, 8], [20, 11], [20, 23], [4, 23]], shade(body, -20));
      p.rect(5, 11, 10, 10, body);
      p.rect(6, 13, 9, 3, OUTLINE);
      p.rect(7, 15, 7, 1, shade(body, 26));
      p.rect(8, 18, 5, 2, color('accent'));
      p.snow(6, 8, 13);
      break;
    }
  }
}
