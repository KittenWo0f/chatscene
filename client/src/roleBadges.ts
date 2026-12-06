import { ImageSource, Texture } from 'pixi.js';
import type { ChatRole } from '@chatscene/shared';

export interface RolePixelArt {
  rows: readonly string[];
  palette: Readonly<Record<string, string>>;
  anchor: [number, number];
}

export const ROLE_BADGE_ART: Record<ChatRole, RolePixelArt> = {
  mod: {
    rows: [
      '.........OOO',
      '........OBLO',
      '.......OBLSO',
      '......OBLSO.',
      '.....OBLSO..',
      '.OO.OBLSO...',
      'OGGOBLSO....',
      '.OGGSSO.....',
      '.OHDGO......',
      'OHHOO.......',
      'OGO.........',
      'OO..........',
    ],
    palette: {
      O: '#241614',
      B: '#cbd5e1',
      L: '#ffffff',
      S: '#64748b',
      G: '#f4c95d',
      D: '#b8860b',
      H: '#6b3e26',
    },
    anchor: [2 / 12, 9 / 12],
  },
  broadcaster: {
    rows: [
      '..OOOOOO.....',
      '.OMMMMMMO....',
      '.OO....OO....',
      'OOOOOOOOOO...',
      'OMMMMMMMCCOO.',
      'OCRRCCCCGELO.',
      'OCCCCCCCGEGO.',
      'ODDDDDDDGGOO.',
      '.OOOOOOOOOO..',
    ],
    palette: {
      O: '#241614',
      C: '#2d3340',
      M: '#4b5568',
      D: '#1b1f28',
      G: '#94a3b8',
      E: '#38bdf8',
      L: '#ffffff',
      R: '#ff3b3b',
    },
    anchor: [4 / 13, 6 / 9],
  },
  vip: {
    rows: [
      '..OOOOOOO..',
      '.OLLAACCCO.',
      'OLLAAACCCDO',
      'OCLCCCCDDDO',
      '.OCCCDDDDO.',
      '..OCCDDDO..',
      '...OCDDO...',
      '....OCO....',
      '.....O.....',
    ],
    palette: {
      O: '#152b3c',
      L: '#ffffff',
      A: '#a5f3fc',
      C: '#38bdf8',
      D: '#0284c7',
    },
    anchor: [0.5, 1],
  },
};

export function buildRoleCanvas(role: ChatRole): HTMLCanvasElement {
  const art = ROLE_BADGE_ART[role];
  const h = art.rows.length;
  const w = art.rows[0]?.length ?? 1;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (ctx) {
    for (let y = 0; y < h; y++) {
      const row = art.rows[y]!;
      for (let x = 0; x < w; x++) {
        const col = art.palette[row[x]!];
        if (col) {
          ctx.fillStyle = col;
          ctx.fillRect(x, y, 1, 1);
        }
      }
    }
  }
  return c;
}

let cachedTextures: Record<ChatRole, Texture> | null = null;

export function getRoleTextures(): Record<ChatRole, Texture> {
  if (cachedTextures) return cachedTextures;
  const make = (role: ChatRole) =>
    new Texture({
      source: new ImageSource({
        resource: buildRoleCanvas(role),
        scaleMode: 'nearest',
        alphaMode: 'premultiply-alpha-on-upload',
      }),
    });
  cachedTextures = {
    mod: make('mod'),
    broadcaster: make('broadcaster'),
    vip: make('vip'),
  };
  return cachedTextures;
}

/** Рисует значок роли на 2D-canvas превью персонажа в координатах относительно якоря персонажа (anchorX, anchorY). */
export function drawRoleOnPreview(
  ctx: CanvasRenderingContext2D,
  role: ChatRole,
  scale: number,
  anchorX: number,
  anchorY: number,
): void {
  const art = ROLE_BADGE_ART[role];
  const badge = buildRoleCanvas(role);
  const bw = badge.width;
  const bh = badge.height;
  let localX = 0;
  let localY = 0;
  if (role === 'mod') {
    localX = 5.5 - art.anchor[0] * bw;
    localY = -9.5 - art.anchor[1] * bh;
  } else if (role === 'broadcaster') {
    localX = 6.5 - art.anchor[0] * bw;
    localY = -11.5 - art.anchor[1] * bh;
  } else {
    localX = -art.anchor[0] * bw;
    localY = -32.5 - art.anchor[1] * bh;
  }
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(
    badge,
    Math.round((anchorX + localX) * scale),
    Math.round((anchorY + localY) * scale),
    bw * scale,
    bh * scale,
  );
}
