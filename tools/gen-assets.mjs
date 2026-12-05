// Генератор пиксель-арт ассетов в стиле Stardew Valley: фоны локаций и спрайт-листы персонажей.
// Запуск: npm run gen-assets. Результат — в client/public/.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const root = path.resolve(import.meta.dirname, '..');
const pub = path.join(root, 'client/public');

function rng(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hex = (s) => [
  parseInt(s.slice(1, 3), 16),
  parseInt(s.slice(3, 5), 16),
  parseInt(s.slice(5, 7), 16),
  s.length >= 9 ? parseInt(s.slice(7, 9), 16) : 255,
];

function shade(col, delta) {
  const c = typeof col === 'string' ? hex(col) : col;
  return [
    Math.max(0, Math.min(255, c[0] + delta)),
    Math.max(0, Math.min(255, c[1] + delta)),
    Math.max(0, Math.min(255, c[2] + delta)),
    c[3],
  ];
}

function mix(c1, c2, t) {
  const a = typeof c1 === 'string' ? hex(c1) : c1;
  const b = typeof c2 === 'string' ? hex(c2) : c2;
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
    Math.round(a[3] + (b[3] - a[3]) * t),
  ];
}

class Canvas {
  constructor(w, h) {
    this.png = new PNG({ width: w, height: h });
    this.w = w;
    this.h = h;
  }
  get(x, y) {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return [0, 0, 0, 0];
    const i = (y * this.w + x) * 4;
    return [this.png.data[i], this.png.data[i + 1], this.png.data[i + 2], this.png.data[i + 3]];
  }
  px(x, y, c) {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const col = typeof c === 'string' ? hex(c) : c;
    const i = (y * this.w + x) * 4;
    if (col[3] === 255) {
      this.png.data[i] = col[0];
      this.png.data[i + 1] = col[1];
      this.png.data[i + 2] = col[2];
      this.png.data[i + 3] = 255;
    } else if (col[3] > 0) {
      const a = col[3] / 255;
      const ia = 1 - a;
      const da = this.png.data[i + 3] / 255;
      const outA = a + da * ia;
      if (outA > 0) {
        this.png.data[i] = Math.round((col[0] * a + this.png.data[i] * da * ia) / outA);
        this.png.data[i + 1] = Math.round((col[1] * a + this.png.data[i + 1] * da * ia) / outA);
        this.png.data[i + 2] = Math.round((col[2] * a + this.png.data[i + 2] * da * ia) / outA);
        this.png.data[i + 3] = Math.round(outA * 255);
      }
    }
  }
  rect(x, y, w, h, c) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.px(x + i, y + j, c);
  }
  ellipse(cx, cy, rx, ry, c) {
    for (let y = -Math.ceil(ry); y <= Math.ceil(ry); y++) {
      for (let x = -Math.ceil(rx); x <= Math.ceil(rx); x++) {
        if ((x * x) / (rx * rx) + (y * y) / (ry * ry) <= 1) this.px(cx + x, cy + y, c);
      }
    }
  }
  outline(ox, oy, w, h, outlineCol) {
    const src = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (this.get(ox + x, oy + y)[3] > 180) src[y * w + x] = 1;
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (src[y * w + x]) continue;
        const n =
          (x > 0 && src[y * w + (x - 1)]) ||
          (x < w - 1 && src[y * w + (x + 1)]) ||
          (y > 0 && src[(y - 1) * w + x]) ||
          (y < h - 1 && src[(y + 1) * w + x]);
        if (n) this.px(ox + x, oy + y, outlineCol);
      }
    }
  }
  save(file) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, PNG.sync.write(this.png));
  }
}

// ------------------------------------------------------------------ скины (Stardew-стиль 24x32)
const FW = 24;
const FH = 32;
const SKINS = [
  {
    id: 'person1',
    name: 'Красная футболка',
    skin: '#f6c89f',
    skinShade: '#dc9f74',
    cheek: '#e98b78',
    hair: '#6b3e26',
    hairHi: '#8c5535',
    hairLo: '#4a2818',
    shirt: '#d64541',
    shirtHi: '#ec6b5b',
    shirtLo: '#9f2c2b',
    accent: '#f7d794',
    pants: '#3f5b7d',
    pantsLo: '#2b4059',
    shoes: '#5b3924',
    style: 'flannel',
  },
  {
    id: 'person2',
    name: 'Зелёная куртка',
    skin: '#d99b66',
    skinShade: '#b77946',
    cheek: '#cf745c',
    hair: '#292226',
    hairHi: '#453b42',
    hairLo: '#171215',
    shirt: '#3b8c52',
    shirtHi: '#59ad6c',
    shirtLo: '#266138',
    accent: '#e8c170',
    pants: '#5d4736',
    pantsLo: '#402f22',
    shoes: '#38251a',
    style: 'jacket',
  },
  {
    id: 'person3',
    name: 'Синий свитер',
    skin: '#ffe0bd',
    skinShade: '#e5b98e',
    cheek: '#f0948a',
    hair: '#e0ad42',
    hairHi: '#f4ce6a',
    hairLo: '#b38126',
    shirt: '#3e6ec2',
    shirtHi: '#5e90df',
    shirtLo: '#2b4d8f',
    accent: '#f5efe0',
    pants: '#363b4e',
    pantsLo: '#232736',
    shoes: '#6e432c',
    style: 'sweater',
  },
  {
    id: 'person4',
    name: 'Фиолетовая толстовка',
    skin: '#a4683b',
    skinShade: '#814c26',
    cheek: '#b55f4d',
    hair: '#2f1c1b',
    hairHi: '#4a2f2c',
    hairLo: '#1d1010',
    shirt: '#8b4fa8',
    shirtHi: '#ab6ecc',
    shirtLo: '#61337a',
    accent: '#f2c9e0',
    pants: '#4e5d6c',
    pantsLo: '#36414d',
    shoes: '#2d2936',
    style: 'hoodie',
  },
  {
    id: 'winter1',
    name: 'Новогодний колпак',
    skin: '#f6c89f',
    skinShade: '#dc9f74',
    cheek: '#e98b78',
    hair: '#6b3e26',
    hairHi: '#8c5535',
    hairLo: '#4a2818',
    shirt: '#c93438',
    shirtHi: '#e65054',
    shirtLo: '#8f1f24',
    accent: '#f5f7fa',
    scarf: '#3b8c52',
    pants: '#324259',
    pantsLo: '#212c3d',
    shoes: '#472a1a',
    style: 'winter',
    winterHat: 'santa',
  },
  {
    id: 'winter2',
    name: 'Вязаная шапка',
    skin: '#d99b66',
    skinShade: '#b77946',
    cheek: '#cf745c',
    hair: '#292226',
    hairHi: '#453b42',
    hairLo: '#171215',
    shirt: '#2e7d58',
    shirtHi: '#48a175',
    shirtLo: '#1d543a',
    accent: '#f2e8cf',
    scarf: '#d94848',
    pants: '#4d3b2c',
    pantsLo: '#33261c',
    shoes: '#2b1c14',
    style: 'winter',
    winterHat: 'beanie',
  },
  {
    id: 'winter3',
    name: 'Синий пуховик',
    skin: '#ffe0bd',
    skinShade: '#e5b98e',
    cheek: '#f0948a',
    hair: '#e0ad42',
    hairHi: '#f4ce6a',
    hairLo: '#b38126',
    shirt: '#3767b8',
    shirtHi: '#5a8be0',
    shirtLo: '#244682',
    accent: '#eef5fc',
    scarf: '#e05353',
    pants: '#2f3545',
    pantsLo: '#1d212b',
    shoes: '#593622',
    style: 'winter',
    winterHat: 'earmuffs',
  },
  {
    id: 'winter4',
    name: 'Снежная парка',
    skin: '#a4683b',
    skinShade: '#814c26',
    cheek: '#b55f4d',
    hair: '#2f1c1b',
    hairHi: '#4a2f2c',
    hairLo: '#1d1010',
    shirt: '#7e439c',
    shirtHi: '#9e5ec2',
    shirtLo: '#572b6e',
    accent: '#f7f1e8',
    scarf: '#f2b84b',
    pants: '#3f4c59',
    pantsLo: '#29323b',
    shoes: '#24202b',
    style: 'winter',
    winterHat: 'hood',
  },
  { id: 'robot', name: 'Робот', bot: true },
  {
    id: 'hrrh2008',
    name: 'hrrh2008 · 2008 Рокер',
    skin: '#f5cfa6',
    skinShade: '#d8a67a',
    cheek: '#e68c7a',
    hair: '#221c24',
    hairHi: '#3d3342',
    hairLo: '#141016',
    shirt: '#2a2d38',
    shirtHi: '#424759',
    shirtLo: '#191b22',
    accent: '#e63946',
    pants: '#232630',
    pantsLo: '#161820',
    shoes: '#d62828',
    style: 'hoodie',
    hat: 'headphones',
    hairStyle: 'emo',
  },
  {
    id: 'breidenbacher',
    name: 'breidenbacher · Аристократ',
    skin: '#f7d5b2',
    skinShade: '#dab086',
    cheek: '#e69482',
    hair: '#4a3525',
    hairHi: '#6b4d37',
    hairLo: '#2e2015',
    shirt: '#1d3557',
    shirtHi: '#2d4f7c',
    shirtLo: '#122238',
    accent: '#f4c95d',
    pants: '#262b38',
    pantsLo: '#181b24',
    shoes: '#241812',
    style: 'suit',
    hat: 'tophat',
    accessory: 'monocle',
  },
  {
    id: 'kittenwo0f',
    name: 'KittenWo0f · Котопёс',
    skin: '#ffe0c2',
    skinShade: '#e3b88e',
    cheek: '#f2948d',
    hair: '#e08b3e',
    hairHi: '#f7ad63',
    hairLo: '#b36322',
    shirt: '#f4a261',
    shirtHi: '#f9be89',
    shirtLo: '#c97638',
    accent: '#fff5e4',
    pants: '#574236',
    pantsLo: '#3d2d24',
    shoes: '#8c5230',
    style: 'hoodie',
    hat: 'catdog',
    accessory: 'tail',
  },
  {
    id: 'flaming_255',
    name: 'flaming_255 · Пламенный',
    skin: '#f2c197',
    skinShade: '#d4996a',
    cheek: '#eb7a65',
    hair: '#ff5400',
    hairHi: '#ffbd00',
    hairLo: '#c92a00',
    shirt: '#2b2429',
    shirtHi: '#ff6d00',
    shirtLo: '#1a1518',
    accent: '#ffd000',
    pants: '#28252e',
    pantsLo: '#19171e',
    shoes: '#d9381e',
    style: 'flame',
    hairStyle: 'spiky',
  },
  {
    id: 'garones',
    name: 'garones · Барон',
    skin: '#eec49c',
    skinShade: '#cf9a6e',
    cheek: '#df8272',
    hair: '#3b2422',
    hairHi: '#593936',
    hairLo: '#241413',
    shirt: '#7a2335',
    shirtHi: '#9e3348',
    shirtLo: '#4f1421',
    accent: '#e8b954',
    pants: '#2f2d38',
    pantsLo: '#1f1d26',
    shoes: '#3b2419',
    style: 'cloak',
    hat: 'beret',
  },
  {
    id: 'alina_kolokol4ik',
    name: 'alina_kolokol4ik · Колокольчик',
    skin: '#ffe3c8',
    skinShade: '#e5bc96',
    cheek: '#f59aa2',
    hair: '#e8c468',
    hairHi: '#fae091',
    hairLo: '#bd973e',
    shirt: '#6fb8eb',
    shirtHi: '#96cff5',
    shirtLo: '#468dc2',
    accent: '#ffd84d',
    pants: '#eef6fc',
    pantsLo: '#cde0f0',
    shoes: '#5a7fa6',
    style: 'dress',
    hat: 'bell',
    longHair: true,
  },
  {
    id: 'lyaden_',
    name: 'Lyaden_ · Ледяной',
    skin: '#f2ddc8',
    skinShade: '#d2b8a3',
    cheek: '#d898a8',
    hair: '#8fe3f9',
    hairHi: '#c4f3ff',
    hairLo: '#57b8d9',
    shirt: '#3276a6',
    shirtHi: '#529cd1',
    shirtLo: '#1f4f73',
    accent: '#e6f9ff',
    scarf: '#7adcf5',
    pants: '#2d3f59',
    pantsLo: '#1d293b',
    shoes: '#385170',
    style: 'winter',
    hat: 'icecrown',
  },
  {
    id: 'yuriygr',
    name: 'yuriygr · Зелёный геймер',
    skin: '#f3c69c',
    skinShade: '#d69d6e',
    cheek: '#e68875',
    hair: '#3a2b24',
    hairHi: '#574238',
    hairLo: '#241914',
    shirt: '#2b9348',
    shirtHi: '#55a630',
    shirtLo: '#1b6330',
    accent: '#f0f7f4',
    pants: '#343a40',
    pantsLo: '#212529',
    shoes: '#2b9348',
    style: 'track',
    hat: 'capback',
  },
  {
    id: 'devka_is_gone',
    name: 'devka_is_gone · Призрак',
    skin: '#e5e0ec',
    skinShade: '#c4bcd1',
    cheek: '#b99cd9',
    hair: '#d8d4e6',
    hairHi: '#f3f0fa',
    hairLo: '#9d95b5',
    shirt: '#5a3d7a',
    shirtHi: '#7c58a6',
    shirtLo: '#392452',
    accent: '#c79bff',
    pants: '#34294a',
    pantsLo: '#221933',
    shoes: '#2c223d',
    style: 'ghost',
    accessory: 'wisp',
    longHair: true,
  },
  {
    id: 'gateau_paresseux',
    name: 'Gateau_Paresseux · Тортик-ленивец',
    skin: '#f0cfa8',
    skinShade: '#cfa47a',
    cheek: '#eb9688',
    hair: '#87634b',
    hairHi: '#a87f64',
    hairLo: '#5e4230',
    shirt: '#a67c52',
    shirtHi: '#c49b71',
    shirtLo: '#785433',
    accent: '#fff1d6',
    pants: '#5c4636',
    pantsLo: '#3d2d22',
    shoes: '#4a3222',
    style: 'sweater',
    hat: 'cake',
  },
  {
    id: 'demyanim',
    name: 'DemyanIM · Кибер-воин',
    skin: '#eac096',
    skinShade: '#c9976b',
    cheek: '#d67c6a',
    hair: '#2b2424',
    hairHi: '#4a3f3f',
    hairLo: '#171212',
    shirt: '#394867',
    shirtHi: '#52658c',
    shirtLo: '#212a3e',
    accent: '#e63946',
    pants: '#283042',
    pantsLo: '#1a202e',
    shoes: '#1e222b',
    style: 'armor',
    accessory: 'visor',
  },
  {
    id: 'al6otros',
    name: 'Al6otros · Альбатрос',
    skin: '#f6cca0',
    skinShade: '#d9a172',
    cheek: '#e68c7a',
    hair: '#69442c',
    hairHi: '#8a5c3d',
    hairLo: '#472c1b',
    shirt: '#234b7a',
    shirtHi: '#366aa6',
    shirtLo: '#163152',
    accent: '#f8fafc',
    pants: '#f1f5f9',
    pantsLo: '#cbd5e1',
    shoes: '#242b38',
    style: 'sailor',
    hat: 'captain',
    accessory: 'wings',
  },
  {
    id: 'evglenagreene',
    name: 'evglenagreene · Эвглена зелёная',
    skin: '#d9f2cc',
    skinShade: '#a8d496',
    cheek: '#88c973',
    hair: '#2d8a4e',
    hairHi: '#52b86d',
    hairLo: '#1b5e34',
    shirt: '#38b000',
    shirtHi: '#70e000',
    shirtLo: '#007200',
    accent: '#e63946',
    pants: '#1b4332',
    pantsLo: '#081c15',
    shoes: '#2d6a4f',
    style: 'euglena',
    hat: 'flagellum',
  },
  {
    id: 'moobotsosi',
    name: 'MoobotSosi · Мега-Мообот',
    bot: true,
    botTheme: 'moobot',
  },
  {
    id: 'gufather',
    name: 'gufather · Крёстный отец',
    skin: '#eec39a',
    skinShade: '#cc976a',
    cheek: '#d47c6e',
    hair: '#1f1b20',
    hairHi: '#3a333b',
    hairLo: '#110e12',
    shirt: '#1d1f26',
    shirtHi: '#323642',
    shirtLo: '#101217',
    accent: '#d92638',
    pants: '#1a1c22',
    pantsLo: '#0f1014',
    shoes: '#121216',
    style: 'suit',
    hat: 'fedora',
    accessory: 'shades',
  },
  {
    id: 'gufovicky',
    name: 'gufovicky · Монокль в шляпе',
    skin: '#d97b29',
    skinShade: '#a65314',
    cheek: '#f5b26b',
    hair: '#e38f42',
    hairHi: '#f7b97c',
    hairLo: '#b05f1e',
    shirt: '#181a20',
    shirtHi: '#2c303a',
    shirtLo: '#0e0f14',
    accent: '#d91e2a',
    pants: '#17191f',
    pantsLo: '#0c0d11',
    shoes: '#111217',
    style: 'gufovickySuit',
    headStyle: 'monocle',
    hat: 'jauntyTophat',
  },
];

const OUTLINE = '#241614';

function drawPersonFrame(c, ox, oy, s, { bob, step, blink }) {
  // Мягкая овальная тень на земле
  c.ellipse(ox + 12, oy + 29, 6, 2, [28, 18, 12, 85]);

  // Временный буфер кадра, чтобы сделать чёткий контур без обводки тени
  const f = new Canvas(FW, FH);
  const y0 = bob;

  // Фазы шага: 0 нейтраль, 1 левая нога поднята, 2 нейтраль, 3 правая нога поднята
  const lLift = step === 1 ? 2 : 0;
  const rLift = step === 3 ? 2 : 0;
  const armL = step === 1 ? 1 : step === 3 ? -1 : 0;
  const armR = step === 3 ? 1 : step === 1 ? -1 : 0;

  // Аксессуары за спиной (крылья альбатроса / хвостик котопса)
  if (s.accessory === 'wings') {
    f.rect(3, 15 + y0, 3, 5, '#eef4fa');
    f.rect(2, 16 + y0, 2, 3, '#cbd5e1');
    f.rect(18, 15 + y0, 3, 5, '#eef4fa');
    f.rect(20, 16 + y0, 2, 3, '#cbd5e1');
  } else if (s.accessory === 'tail') {
    const wag = step % 2 === 1 ? -1 : 0;
    f.rect(3, 19 + y0 + wag, 3, 2, s.shirt);
    f.px(2, 18 + y0 + wag, s.accent);
    f.px(3, 18 + y0 + wag, s.shirtHi);
  }

  // Ноги и ботинки
  f.rect(8, 22 - lLift + Math.floor(y0 / 2), 4, 5, s.pants);
  f.rect(8, 25 - lLift + Math.floor(y0 / 2), 4, 2, s.pantsLo);
  f.rect(8, 27 - lLift, 4, 2, s.shoes);
  f.px(8, 27 - lLift, shade(s.shoes, 28));

  f.rect(12, 22 - rLift + Math.floor(y0 / 2), 4, 5, s.pants);
  f.rect(12, 25 - rLift + Math.floor(y0 / 2), 4, 2, s.pantsLo);
  f.rect(12, 27 - rLift, 4, 2, s.shoes);
  f.px(12, 27 - rLift, shade(s.shoes, 28));

  // Корпус
  f.rect(7, 14 + y0, 10, 9, s.shirt);
  f.rect(8, 14 + y0, 8, 2, s.shirtHi);
  f.rect(7, 21 + y0, 10, 2, s.shirtLo);
  f.rect(8, 22 + y0, 8, 1, s.pantsLo);

  if (s.style === 'flannel') {
    f.rect(10, 14 + y0, 4, 2, s.accent);
    f.rect(11, 16 + y0, 2, 5, s.shirtLo);
    f.px(11, 17 + y0, s.accent);
    f.px(11, 19 + y0, s.accent);
  } else if (s.style === 'jacket') {
    f.rect(9, 14 + y0, 6, 2, s.accent);
    f.rect(11, 16 + y0, 2, 6, s.shirtLo);
    f.rect(8, 18 + y0, 2, 2, s.shirtHi);
    f.rect(14, 18 + y0, 2, 2, s.shirtHi);
  } else if (s.style === 'sweater') {
    f.rect(10, 14 + y0, 4, 1, s.accent);
    f.rect(7, 17 + y0, 10, 2, s.accent);
    f.rect(7, 18 + y0, 10, 1, mix(s.accent, s.shirtLo, 0.25));
  } else if (s.style === 'hoodie') {
    f.rect(9, 14 + y0, 6, 2, s.shirtHi);
    f.px(10, 16 + y0, s.accent);
    f.px(13, 16 + y0, s.accent);
    f.rect(9, 19 + y0, 6, 3, s.shirtLo);
  } else if (s.style === 'winter') {
    f.rect(7, 21 + y0, 10, 2, s.accent);
    f.rect(11, 16 + y0, 2, 5, s.shirtLo);
    f.rect(8, 13 + y0, 8, 3, s.scarf);
    f.rect(12, 15 + y0, 3, 4, shade(s.scarf, -20));
    f.rect(12, 15 + y0, 2, 3, s.scarf);
  } else if (s.style === 'suit') {
    // Белая рубашка V-вырез, галстук/бутоньерка, золотые пуговицы
    f.rect(10, 14 + y0, 4, 3, '#f5f7fa');
    f.rect(11, 15 + y0, 2, 5, s.accent);
    f.px(9, 16 + y0, s.accent);
    f.px(13, 19 + y0, '#f4c95d');
  } else if (s.style === 'flame') {
    // Огненные языки по низу куртки и воротнику
    f.rect(9, 14 + y0, 6, 2, '#ff6d00');
    f.rect(7, 20 + y0, 10, 2, '#ff5400');
    f.px(8, 19 + y0, '#ffbd00');
    f.px(11, 18 + y0, '#ffbd00');
    f.px(14, 19 + y0, '#ffbd00');
    f.px(10, 21 + y0, '#ffd000');
    f.px(13, 21 + y0, '#ffd000');
  } else if (s.style === 'cloak') {
    // Плащ с золотой застёжкой и кожаным поясом
    f.rect(6, 14 + y0, 12, 9, s.shirt);
    f.rect(8, 14 + y0, 8, 2, s.shirtHi);
    f.rect(11, 15 + y0, 2, 1, s.accent);
    f.rect(7, 20 + y0, 10, 1, '#3b2419');
    f.px(11, 20 + y0, s.accent);
  } else if (s.style === 'dress') {
    // Платьице с белым воротничком и оборкой
    f.rect(10, 14 + y0, 4, 2, '#ffffff');
    f.rect(6, 20 + y0, 12, 4, s.shirt);
    f.rect(6, 23 + y0, 12, 1, '#ffffff');
    f.px(11, 16 + y0, s.accent);
  } else if (s.style === 'track') {
    // Спортивная ветровка с белыми лампасами
    f.rect(11, 14 + y0, 2, 8, s.shirtLo);
    f.rect(9, 14 + y0, 6, 2, s.accent);
    f.rect(7, 21 + y0, 10, 1, s.accent);
  } else if (s.style === 'ghost') {
    // Рваный дымчатый край плаща
    f.rect(6, 14 + y0, 12, 9, s.shirt);
    f.rect(9, 14 + y0, 6, 2, s.accent);
    f.px(7, 23 + y0, s.shirtLo);
    f.px(10, 23 + y0, s.accent);
    f.px(14, 23 + y0, s.shirtLo);
  } else if (s.style === 'armor') {
    // Нагрудник и алый знак
    f.rect(7, 14 + y0, 10, 7, '#5c6d8a');
    f.rect(8, 15 + y0, 8, 2, '#8fa1bf');
    f.rect(11, 17 + y0, 2, 2, s.accent);
    f.rect(7, 21 + y0, 10, 2, '#283042');
  } else if (s.style === 'sailor') {
    // Морской китель поверх тельняшки
    f.rect(9, 14 + y0, 6, 7, '#f8fafc');
    f.rect(9, 16 + y0, 6, 1, '#234b7a');
    f.rect(9, 18 + y0, 6, 1, '#234b7a');
    f.px(8, 17 + y0, '#f4c95d');
    f.px(15, 17 + y0, '#f4c95d');
  } else if (s.style === 'euglena') {
    // Костюм эвглены с красным глазком-стигмой и светлой полосой
    f.rect(8, 15 + y0, 8, 6, '#70e000');
    f.rect(9, 16 + y0, 6, 4, '#38b000');
    f.rect(9, 16 + y0, 2, 2, s.accent); // красный глазок-стигма!
    f.px(9, 16 + y0, '#ffccd5');
  } else if (s.style === 'gufovickySuit') {
    // Чёрный фрак/камзол с серебристым жилетом и золотыми эполетами (как на референсе)
    f.rect(10, 14 + y0, 4, 5, '#cbd5e1');
    f.rect(11, 14 + y0, 2, 3, '#f8fafc');
    f.rect(7, 14 + y0, 2, 1, '#e6b84c');
    f.rect(15, 14 + y0, 2, 1, '#e6b84c');
    f.px(9, 16 + y0, '#e6b84c');
    f.px(14, 16 + y0, '#e6b84c');
  }

  // Руки и кисти (в варежках для зимних скинов)
  const handCol = s.style === 'winter' ? s.scarf : s.skin;
  const handShade = s.style === 'winter' ? shade(s.scarf, -25) : s.skinShade;
  f.rect(5, 14 + y0 + armL, 2, 6, s.shirt);
  f.px(5, 14 + y0 + armL, s.style === 'track' ? s.accent : s.shirtHi);
  f.rect(5, 20 + y0 + armL, 2, 2, handCol);

  f.rect(17, 14 + y0 + armR, 2, 6, s.shirtLo);
  f.px(17, 14 + y0 + armR, s.style === 'track' ? s.accent : s.shirt);
  f.rect(17, 20 + y0 + armR, 2, 2, handShade);

  // Голова и лицо
  if (s.headStyle === 'monocle') {
    // Круглая медно-оранжевая голова-монокль с большим глазом и пышными рыжими усами
    f.rect(7, 4 + y0, 10, 10, s.skin);
    f.rect(6, 6 + y0, 12, 6, s.skin);
    f.rect(8, 5 + y0, 3, 1, '#f6b873'); // блик на ободке монокля
    f.px(7, 7 + y0, '#f6b873');
    f.rect(7, 13 + y0, 10, 1, s.skinShade);

    // Большая белая склера внутри круглого медного ободка и плоское верхнее веко
    if (blink) {
      f.rect(8, 7 + y0, 8, 4, s.skin);
      f.rect(8, 10 + y0, 8, 1, s.skinShade);
    } else {
      f.rect(8, 7 + y0, 8, 4, '#ffffff');
      f.rect(8, 6 + y0, 8, 1, s.skinShade);
      f.px(15, 7 + y0, '#d9e2ec');
      // Большой круглый чёрный зрачок с бликом внутри
      f.rect(12, 7 + y0, 3, 4, '#111216');
      f.px(12, 10 + y0, '#ffffff');
      f.px(12, 8 + y0, '#ffffff');
    }

    // Пышные рыжие закрученные усы
    f.rect(7, 11 + y0, 4, 2, s.hair);
    f.rect(13, 11 + y0, 4, 2, s.hair);
    f.rect(10, 10 + y0, 4, 2, s.hairHi);
    f.rect(6, 12 + y0, 3, 1, s.hairLo);
    f.rect(15, 12 + y0, 3, 1, s.hairLo);
    f.px(5, 11 + y0, s.hairHi);
    f.px(18, 11 + y0, s.hairHi);
  } else {
    f.rect(7, 5 + y0, 10, 9, s.skin);
    f.rect(7, 12 + y0, 10, 2, s.skinShade);
    f.rect(16, 6 + y0, 1, 7, s.skinShade);

    // Румянец и глаза
    f.px(8, 11 + y0, s.cheek);
    f.px(15, 11 + y0, s.cheek);
    if (s.style === 'ghost') {
      // Светящиеся мистические глаза призрака
      f.rect(9, 9 + y0, 2, 2, '#c79bff');
      f.rect(13, 9 + y0, 2, 2, '#c79bff');
      if (!blink) {
        f.px(9, 9 + y0, '#ffffff');
        f.px(13, 9 + y0, '#ffffff');
      }
    } else if (blink) {
      f.rect(9, 10 + y0, 2, 1, '#2b1b17');
      f.rect(13, 10 + y0, 2, 1, '#2b1b17');
    } else {
      f.rect(9, 9 + y0, 2, 2, '#1f1618');
      f.rect(13, 9 + y0, 2, 2, '#1f1618');
      f.px(9, 9 + y0, '#ffffff');
      f.px(13, 9 + y0, '#ffffff');
    }

    // Лицевые аксессуары (монокль, очки, визор, усы/бородка)
    if (s.accessory === 'monocle') {
      f.rect(12, 8 + y0, 4, 4, '#f4c95d');
      f.rect(13, 9 + y0, 2, 2, '#9ce0fa');
      f.px(13, 9 + y0, '#ffffff');
      f.rect(10, 12 + y0, 4, 1, s.hairLo); // усы
    } else if (s.accessory === 'shades') {
      f.rect(8, 9 + y0, 4, 2, '#111217');
      f.rect(12, 9 + y0, 4, 2, '#111217');
      f.px(11, 9 + y0, '#323642');
      f.px(9, 9 + y0, '#6c758a');
      f.px(13, 9 + y0, '#6c758a');
      f.rect(10, 12 + y0, 4, 1, s.hairLo); // усы
    } else if (s.accessory === 'visor') {
      f.rect(8, 9 + y0, 8, 2, '#e63946');
      f.px(9, 9 + y0, '#ffb3ba');
      f.px(13, 9 + y0, '#ffb3ba');
      f.rect(9, 12 + y0, 6, 2, s.hairLo); // бородка
    }

    // Волосы (базовая шапка, длинные локоны, чёлка)
    f.rect(7, 3 + y0, 10, 4, s.hair);
    f.rect(8, 2 + y0, 8, 2, s.hairHi);
    f.rect(6, 5 + y0, 2, s.longHair ? 10 : 5, s.hair);
    f.rect(16, 5 + y0, 2, s.longHair ? 10 : 5, s.hairLo);
    f.rect(8, 6 + y0, 3, 2, s.hair);
    f.px(11, 6 + y0, s.hairLo);
    f.rect(13, 6 + y0, 3, 1, s.hair);
    f.px(9, 3 + y0, s.hairHi);
    f.px(10, 3 + y0, s.hairHi);

    if (s.hairStyle === 'emo') {
      // Косая чёлка 2008 года, частично прикрывающая глаз
      f.rect(8, 5 + y0, 5, 3, s.hair);
      f.rect(8, 8 + y0, 3, 2, s.hairLo);
      f.px(12, 6 + y0, s.accent); // красная прядь
    } else if (s.hairStyle === 'spiky') {
      // Огненные торчащие вверх языки-вихоры
      f.rect(8, 1 + y0, 2, 2, s.hairHi);
      f.rect(11, 0 + y0, 2, 3, '#ffd000');
      f.rect(14, 1 + y0, 2, 2, s.hair);
    }

    if (s.style === 'hoodie' && !s.hat) {
      f.rect(7, 4 + y0, 10, 1, s.accent);
    } else if (s.style === 'flannel') {
      f.rect(11, 1 + y0, 3, 1, s.hairHi);
    }
  }

  // Головные уборы
  const hat = s.hat ?? s.winterHat;
  if (hat === 'santa') {
    f.rect(7, 3 + y0, 10, 2, '#d63b3b');
    f.rect(8, 1 + y0, 7, 2, '#ec5252');
    f.rect(10, 0 + y0, 4, 2, '#c02b2b');
    f.rect(14, 1 + y0, 2, 2, '#ffffff');
    f.rect(6, 4 + y0, 12, 2, '#f5f7fa');
  } else if (hat === 'beanie') {
    f.rect(7, 2 + y0, 10, 3, s.scarf);
    f.rect(8, 3 + y0, 8, 1, s.accent);
    f.rect(6, 4 + y0, 12, 2, shade(s.scarf, -20));
    f.rect(10, 0 + y0, 4, 2, s.accent);
  } else if (hat === 'earmuffs') {
    f.rect(7, 2 + y0, 10, 1, s.scarf);
    f.rect(5, 6 + y0, 2, 4, s.accent);
    f.rect(17, 6 + y0, 2, 4, s.accent);
  } else if (hat === 'hood') {
    f.rect(6, 2 + y0, 12, 3, s.shirt);
    f.rect(5, 4 + y0, 2, 7, s.shirt);
    f.rect(17, 4 + y0, 2, 7, s.shirtLo);
    f.rect(7, 3 + y0, 10, 2, s.accent);
  } else if (hat === 'headphones') {
    f.rect(7, 2 + y0, 10, 1, '#323642');
    f.rect(5, 6 + y0, 2, 4, s.accent);
    f.rect(17, 6 + y0, 2, 4, s.accent);
  } else if (hat === 'tophat') {
    f.rect(8, 1 + y0, 8, 4, '#1b1f29');
    f.rect(8, 4 + y0, 8, 1, s.accent);
    f.rect(6, 5 + y0, 12, 1, '#12151c');
  } else if (hat === 'fedora') {
    f.rect(8, 2 + y0, 8, 3, '#171920');
    f.rect(8, 4 + y0, 8, 1, '#f1f5f9');
    f.rect(6, 5 + y0, 12, 1, '#101217');
  } else if (hat === 'catdog') {
    // Левое острое рыжее кошачье ушко, правое висячее тёмное собачье!
    f.rect(7, 1 + y0, 2, 2, s.shirt);
    f.px(8, 2 + y0, '#ffb5c2');
    f.rect(15, 2 + y0, 3, 2, '#574236');
    f.rect(17, 4 + y0, 2, 3, '#3d2d24');
  } else if (hat === 'beret') {
    f.rect(7, 2 + y0, 10, 3, s.shirt);
    f.rect(9, 1 + y0, 7, 2, s.shirtHi);
    f.px(11, 1 + y0, s.accent);
  } else if (hat === 'bell') {
    // Бантик и золотой колокольчик на макушке
    f.rect(8, 2 + y0, 3, 2, '#ffffff');
    f.rect(13, 2 + y0, 3, 2, '#ffffff');
    f.rect(11, 1 + y0, 2, 3, '#ffd84d');
    f.px(11, 4 + y0, '#e6a817');
  } else if (hat === 'icecrown') {
    // Ледяная коронка
    f.rect(7, 3 + y0, 10, 2, '#62ccf5');
    f.px(8, 1 + y0, '#c4f3ff');
    f.rect(11, 1 + y0, 2, 2, '#ffffff');
    f.px(15, 1 + y0, '#c4f3ff');
  } else if (hat === 'capback') {
    // Бейсболка козырьком назад
    f.rect(7, 2 + y0, 10, 3, '#1b6330');
    f.rect(8, 2 + y0, 8, 1, '#2b9348');
    f.rect(16, 4 + y0, 3, 1, '#f0f7f4');
  } else if (hat === 'cake') {
    // Тортик с кремом и красной вишенкой на голове
    f.rect(8, 2 + y0, 8, 3, '#f2c794');
    f.rect(8, 2 + y0, 8, 2, '#fff5e4');
    f.px(10, 3 + y0, '#ff6b8b');
    f.rect(11, 1 + y0, 2, 1, '#e63946');
  } else if (hat === 'captain') {
    // Капитанская фуражка с золотым козырьком
    f.rect(7, 2 + y0, 10, 3, '#f8fafc');
    f.rect(11, 2 + y0, 2, 1, '#f4c95d');
    f.rect(7, 4 + y0, 10, 1, '#163152');
    f.rect(8, 5 + y0, 8, 1, '#f4c95d');
  } else if (hat === 'flagellum') {
    // Зелёный жгутик эвглены на макушке
    f.rect(11, 1 + y0, 1, 2, '#70e000');
    f.rect(12, 1 + y0, 3, 1, '#b5ff4d');
  } else if (hat === 'jauntyTophat') {
    // Небольшой чёрный цилиндр набекрень с красной лентой
    f.rect(5, 1 + y0, 6, 4, '#1b1d24');
    f.rect(6, 1 + y0, 2, 2, '#343947');
    f.rect(6, 4 + y0, 5, 1, s.accent);
    f.rect(4, 5 + y0, 9, 1, '#121318');
  }

  // Магический огонёк для призрака
  if (s.accessory === 'wisp') {
    const floatY = bob ? -1 : 0;
    f.rect(3, 8 + floatY, 2, 2, '#c79bff');
    f.px(3, 8 + floatY, '#ffffff');
  }

  // Тёмный тёплый контур по периметру
  f.outline(0, 0, FW, FH, OUTLINE);

  // Переносим на основной лист
  for (let y = 0; y < FH; y++) {
    for (let x = 0; x < FW; x++) {
      const col = f.get(x, y);
      if (col[3] > 0) c.px(ox + x, oy + y, col);
    }
  }
}

function drawRobotFrame(c, ox, oy, s, { bob, step, blink }) {
  c.ellipse(ox + 12, oy + 29, 6, 2, [28, 18, 12, 85]);
  const f = new Canvas(FW, FH);
  const y0 = bob;
  const lLift = step === 1 ? 2 : 0;
  const rLift = step === 3 ? 2 : 0;
  const isMoo = s.botTheme === 'moobot';

  const legCol = isMoo ? '#4c3a7a' : '#5c6b7a';
  const bootCol = isMoo ? '#281d45' : '#34414f';
  const bodyCol = isMoo ? '#6b4cb8' : '#8d9aa6';
  const bodyHi = isMoo ? '#9370eb' : '#bcc7d1';
  const bodyLo = isMoo ? '#452f80' : '#5e6b78';
  const headCol = isMoo ? '#8361d9' : '#b5c1cc';
  const headHi = isMoo ? '#ab8cff' : '#dde6ee';
  const earCol = isMoo ? '#ffd166' : '#c88b4b';
  const eyeCol = isMoo ? '#ff6bff' : '#4df0ff';

  // Ноги
  f.rect(8, 22 - lLift, 3, 6, legCol);
  f.rect(7, 27 - lLift, 4, 2, bootCol);
  f.rect(13, 22 - rLift, 3, 6, legCol);
  f.rect(13, 27 - rLift, 4, 2, bootCol);

  // Корпус с экраном
  f.rect(6, 13 + y0, 12, 10, bodyCol);
  f.rect(7, 13 + y0, 10, 2, bodyHi);
  f.rect(6, 21 + y0, 12, 2, bodyLo);
  f.rect(8, 15 + y0, 8, 5, '#211c33');
  if (isMoo) {
    // Буква M / сердцевина Мообота на экране
    f.px(9, 16 + y0, '#4df0ff');
    f.px(9, 17 + y0, '#4df0ff');
    f.px(10, 17 + y0, '#4df0ff');
    f.px(11, 18 + y0, '#4df0ff');
    f.px(12, 17 + y0, '#4df0ff');
    f.px(13, 17 + y0, '#4df0ff');
    f.px(13, 16 + y0, '#4df0ff');
  } else {
    f.px(10, 17 + y0, blink ? '#6ef7a7' : '#2ecc71');
    f.px(11, 17 + y0, '#2ecc71');
    f.px(14, 17 + y0, blink ? '#ffd166' : '#e67e22');
  }

  // Руки-клешни
  const armL = step === 1 ? 1 : step === 3 ? -1 : 0;
  const armR = step === 3 ? 1 : step === 1 ? -1 : 0;
  f.rect(4, 14 + y0 + armL, 2, 6, bodyLo);
  f.rect(4, 20 + y0 + armL, 2, 2, earCol);
  f.rect(18, 14 + y0 + armR, 2, 6, bodyLo);
  f.rect(18, 20 + y0 + armR, 2, 2, shade(earCol, -24));

  // Голова и визор
  f.rect(7, 4 + y0, 10, 9, headCol);
  f.rect(8, 4 + y0, 8, 2, headHi);
  f.rect(8, 7 + y0, 8, 4, '#1b1829');
  if (!blink) {
    f.rect(9, 8 + y0, 2, 2, eyeCol);
    f.rect(13, 8 + y0, 2, 2, eyeCol);
    f.px(9, 8 + y0, '#ffffff');
    f.px(13, 8 + y0, '#ffffff');
  } else {
    f.rect(9, 9 + y0, 2, 1, shade(eyeCol, -40));
    f.rect(13, 9 + y0, 2, 1, shade(eyeCol, -40));
  }
  f.rect(6, 7 + y0, 1, 3, earCol);
  f.rect(17, 7 + y0, 1, 3, shade(earCol, -24));
  if (isMoo) {
    // Рожки-антенны для Мообота
    f.rect(8, 1 + y0, 2, 3, earCol);
    f.rect(14, 1 + y0, 2, 3, earCol);
    f.px(8, 1 + y0, '#ffffff');
    f.px(14, 1 + y0, '#ffffff');
  } else {
    f.rect(11, 2 + y0, 2, 2, '#6c7a87');
    f.rect(11, 0 + y0, 2, 2, blink ? '#ff6b6b' : '#f7b731');
  }

  f.outline(0, 0, FW, FH, OUTLINE);
  for (let y = 0; y < FH; y++) {
    for (let x = 0; x < FW; x++) {
      const col = f.get(x, y);
      if (col[3] > 0) c.px(ox + x, oy + y, col);
    }
  }
}

function genSkin(s) {
  const cols = 4;
  const c = new Canvas(FW * cols, FH * 2);
  const draw = s.bot
    ? (ox, oy, st) => drawRobotFrame(c, ox, oy, s, st)
    : (ox, oy, st) => drawPersonFrame(c, ox, oy, s, st);

  // Строка 0: idle (2 кадра — лёгкое дыхание и моргание)
  draw(0, 0, { bob: 0, step: 0, blink: false });
  draw(FW, 0, { bob: 1, step: 0, blink: true });

  // Строка 1: walk (4 кадра)
  for (let i = 0; i < 4; i++) {
    draw(i * FW, FH, { bob: i % 2 === 1 ? -1 : 0, step: i, blink: false });
  }

  const dir = path.join(pub, 'skins', s.id);
  c.save(path.join(dir, 'sheet.png'));
  const manifest = {
    id: s.id,
    name: s.name,
    sheet: 'sheet.png',
    frameWidth: FW,
    frameHeight: FH,
    anchor: { x: 12, y: 30 },
    anims: { idle: { row: 0, frames: 2, fps: 1.5 }, walk: { row: 1, frames: 4, fps: 8 } },
    ...(s.bot ? { bot: true } : {}),
  };
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
}

// ------------------------------------------------------------------ общие элементы окружения
function drawCloud(c, cx, cy, w, h) {
  c.ellipse(cx, cy, w, h, '#e8f3fb');
  c.ellipse(cx - w * 0.45, cy + 2, w * 0.55, h * 0.72, '#e8f3fb');
  c.ellipse(cx + w * 0.48, cy + 3, w * 0.5, h * 0.65, '#e8f3fb');
  c.ellipse(cx, cy - 2, w * 0.85, h * 0.65, '#ffffff');
  c.ellipse(cx - w * 0.4, cy, w * 0.42, h * 0.45, '#ffffff');
  c.ellipse(cx, cy + h * 0.55, w * 0.85, h * 0.28, '#c7dfef');
}

function drawStardewTree(c, cx, baseY, r, variant = 'oak') {
  // Тень под деревом
  c.ellipse(cx, baseY + 2, 20, 6, [25, 38, 20, 75]);
  // Ствол с корой и корнями
  c.rect(cx - 5, baseY - 22, 10, 23, '#5c3923');
  c.rect(cx - 4, baseY - 22, 4, 22, '#784c2e');
  c.rect(cx + 3, baseY - 22, 2, 22, '#432717');
  c.rect(cx - 7, baseY - 2, 14, 3, '#5c3923');
  c.rect(cx - 6, baseY - 2, 5, 2, '#784c2e');
  // Контур ствола
  c.rect(cx - 6, baseY - 20, 1, 18, '#2d1a10');
  c.rect(cx + 5, baseY - 20, 1, 18, '#2d1a10');

  const pal =
    variant === 'blossom'
      ? { dark: '#8d3b5c', mid: '#c45a7d', light: '#ea8aaa', hi: '#f9bed0', out: '#3c1828' }
      : { dark: '#1e5229', mid: '#2d7636', light: '#459c44', hi: '#6ec456', out: '#143318' };

  const cy = baseY - 34;
  // Тёмный контур кроны
  c.ellipse(cx, cy, 24, 20, pal.out);
  c.ellipse(cx - 14, cy + 7, 13, 11, pal.out);
  c.ellipse(cx + 14, cy + 7, 13, 11, pal.out);
  c.ellipse(cx, cy - 11, 15, 11, pal.out);

  // Нижний теневой слой листвы
  c.ellipse(cx, cy, 22, 18, pal.dark);
  c.ellipse(cx - 13, cy + 6, 12, 10, pal.dark);
  c.ellipse(cx + 13, cy + 6, 12, 10, pal.dark);
  c.ellipse(cx, cy - 10, 14, 10, pal.dark);

  // Средний слой пышных пучков
  c.ellipse(cx - 1, cy - 2, 20, 15, pal.mid);
  c.ellipse(cx - 12, cy + 4, 10, 8, pal.mid);
  c.ellipse(cx + 10, cy + 4, 10, 8, pal.mid);
  c.ellipse(cx - 2, cy - 11, 12, 8, pal.mid);

  // Светлый слой (солнце сверху слева)
  c.ellipse(cx - 4, cy - 6, 13, 9, pal.light);
  c.ellipse(cx - 13, cy + 1, 7, 6, pal.light);
  c.ellipse(cx + 7, cy - 2, 7, 6, pal.light);
  c.ellipse(cx - 2, cy - 13, 9, 5, pal.light);

  // Блик на макушке + лиственные точки
  c.ellipse(cx - 5, cy - 12, 6, 3, pal.hi);
  c.ellipse(cx - 14, cy - 1, 4, 3, pal.hi);
  for (let i = 0; i < 24; i++) {
    const lx = cx + Math.round((r() - 0.5) * 34);
    const ly = cy + Math.round((r() - 0.55) * 26);
    c.px(lx, ly, r() > 0.45 ? pal.hi : pal.dark);
  }
}

function drawBench(c, x, y, w, h) {
  // Тень под скамейкой
  c.ellipse(x + w / 2, y + h, w / 2 + 2, 3, [20, 15, 10, 85]);
  // Чугунные ножки (плотно соединены с сиденьем от y+7 до y+h)
  c.rect(x + 3, y + 7, 3, h - 7, '#232833');
  c.rect(x + 4, y + 7, 1, h - 8, '#465063');
  c.rect(x + 2, y + h - 2, 5, 2, '#1d222b');

  c.rect(x + w - 6, y + 7, 3, h - 7, '#232833');
  c.rect(x + w - 5, y + 7, 1, h - 8, '#465063');
  c.rect(x + w - 7, y + h - 2, 5, 2, '#1d222b');

  // Перекладина между ножками
  c.rect(x + 5, y + h - 4, w - 10, 2, '#2d3442');

  // Спинка (с тёплой деревянной текстурой)
  c.rect(x, y - 10, w, 10, '#3a2214');
  c.rect(x + 1, y - 9, w - 2, 3, '#a96b3b');
  c.rect(x + 1, y - 9, w - 2, 1, '#c98850');
  c.rect(x + 1, y - 5, w - 2, 3, '#945a2f');
  c.rect(x + 1, y - 5, w - 2, 1, '#b67644');
  // Сиденье
  c.rect(x - 1, y, w + 2, 8, '#3a2214');
  c.rect(x, y + 1, w, 3, '#b87642');
  c.rect(x, y + 1, w, 1, '#d6975c');
  c.rect(x, y + 4, w, 3, '#8a5229');
  // Подлокотники (примыкают к ножкам)
  c.rect(x, y - 3, 3, 10, '#4c2f1b');
  c.rect(x + w - 3, y - 3, 3, 10, '#4c2f1b');
  c.px(x + 1, y - 3, '#8f5f39');
  c.px(x + w - 2, y - 3, '#8f5f39');
}

function drawLantern(c, cx, baseY) {
  c.ellipse(cx, baseY + 1, 5, 2, [20, 15, 10, 75]);
  // Столб
  c.rect(cx - 2, baseY - 28, 4, 29, '#232833');
  c.rect(cx - 1, baseY - 28, 2, 28, '#3c4557');
  c.rect(cx - 3, baseY - 4, 6, 4, '#232833');
  // Фонарь и свечение
  c.ellipse(cx, baseY - 31, 9, 8, [255, 224, 120, 42]);
  c.rect(cx - 4, baseY - 36, 8, 8, '#232833');
  c.rect(cx - 3, baseY - 34, 6, 5, '#ffe588');
  c.rect(cx - 2, baseY - 33, 4, 3, '#fff7cf');
  c.rect(cx - 5, baseY - 37, 10, 2, '#232833');
  c.rect(cx - 2, baseY - 39, 4, 2, '#3c4557');
}

function drawBuildingBase(c, x, y, w, h, roofCol, wallCol, trimCol, winter) {
  const wallY = y + 26;
  const wallH = h - 26;
  // Фасад и каменный цоколь
  c.rect(x, wallY, w, wallH, '#362118');
  c.rect(x + 1, wallY + 1, w - 2, wallH - 2, wallCol);
  c.rect(x + 1, y + h - 10, w - 2, 9, '#7f776d');
  for (let bx = x + 3; bx < x + w - 4; bx += 8) {
    c.rect(bx, y + h - 9, 6, 3, '#9c9387');
    c.rect(bx + 3, y + h - 5, 5, 3, '#6b635a');
  }
  // Фахверковые балки
  c.rect(x + 2, wallY + 1, 3, wallH - 10, trimCol);
  c.rect(x + w - 5, wallY + 1, 3, wallH - 10, trimCol);
  c.rect(x + 2, wallY + 20, w - 4, 2, trimCol);

  // Черепичная крыша
  const roofDark = shade(roofCol, -34);
  const roofLight = shade(roofCol, 24);
  for (let row = 0; row < 28; row++) {
    const inset = Math.max(0, Math.floor((26 - row) * 0.42));
    const rw = w + 6 - inset * 2;
    const rx = x - 3 + inset;
    const ry = y + row;
    c.rect(rx, ry, rw, 1, '#2b1912');
    if (row > 1 && row < 27) {
      let band = row % 4 === 0 ? roofDark : row % 4 === 2 ? roofLight : roofCol;
      c.rect(rx + 2, ry, rw - 4, 1, band);
      // Заснеженные скаты крыши зимой
      if (winter && row <= 11) {
        const snowLine = row <= 6 || (row <= 9 && ((rx + row) % 3 !== 0));
        if (snowLine) {
          c.rect(rx + 2, ry, rw - 4, 1, row <= 4 ? '#f2f7ff' : '#dce9f7');
        }
      }
    }
  }
  c.rect(x - 2, wallY + 2, w + 4, 3, '#4e3120');
  c.rect(x + 1, wallY + 5, w - 2, 2, [30, 18, 12, 85]);

  // Труба (с дымком и шапкой снега зимой)
  const chX = x + w - 16;
  c.rect(chX, y - 6, 9, 16, '#362118');
  c.rect(chX + 1, y - 5, 7, 14, '#9a5a44');
  c.rect(chX, y - 7, 9, 2, '#734130');
  if (winter) {
    c.rect(chX, y - 8, 9, 2, '#eef6ff');
  }
}

function drawAwning(c, x, y, w, colA, colB) {
  c.rect(x, y, w, 10, '#362118');
  for (let ax = x + 1; ax < x + w - 1; ax++) {
    const stripe = Math.floor((ax - x) / 5) % 2 === 0;
    c.rect(ax, y + 1, 1, 6, stripe ? colA : colB);
    c.px(ax, y + 7, stripe ? shade(colA, -32) : shade(colB, -24));
    c.px(ax, y + 8, '#362118');
  }
}

function drawDoor(c, dx, baseY, woodCol, winter, hasGlass = false) {
  const dy = baseY - 28;
  c.rect(dx, dy, 16, 28, '#362118');
  c.rect(dx + 1, dy + 1, 14, 26, woodCol);
  if (hasGlass) {
    c.rect(dx + 3, dy + 3, 10, 11, '#ffe38f');
    c.rect(dx + 7, dy + 3, 2, 11, woodCol);
    c.rect(dx + 3, dy + 8, 10, 2, woodCol);
  } else {
    c.rect(dx + 3, dy + 3, 10, 10, shade(woodCol, -18));
  }
  c.rect(dx + 3, dy + 15, 10, 10, shade(woodCol, -18));
  c.px(dx + 12, dy + 14, '#f2c94c');
  if (winter) {
    // Рождественский венок на двери
    const wx = dx + 8;
    const wy = dy + 10;
    c.ellipse(wx, wy, 4, 4, '#1e5c2e');
    c.ellipse(wx, wy, 2, 2, hasGlass ? '#ffe38f' : shade(woodCol, -18));
    c.px(wx, wy - 3, '#ff4d5a');
    c.px(wx - 2, wy + 1, '#ffe066');
    c.px(wx + 2, wy + 1, '#ff4d5a');
  }
}

function drawWinterHouseTrim(c, x, y, w, r) {
  const festCols = ['#ff5964', '#ffe066', '#4dd2ff', '#6ef7a7'];
  c.rect(x + 8, y + 1, w - 16, 3, '#f2f7ff');
  c.rect(x - 1, y + 25, w + 2, 3, '#eef5ff');
  for (let ix = x + 6; ix < x + w - 6; ix += 11) {
    const ih = 2 + Math.floor(r() * 3);
    c.rect(ix, y + 28, 2, ih, '#cde4fa');
    c.px(ix, y + 28 + ih, '#eef7ff');
  }
  for (let lx = x + 3; lx < x + w - 4; lx += 8) {
    c.rect(lx, y + 27, 2, 2, festCols[Math.floor(lx / 8) % festCols.length]);
  }
}

function drawThemedTownRow(c, r, winter) {
  // 1. БУЛОЧНАЯ / ПЕКАРНЯ (x: 8..116)
  {
    const x = 8, y = 46, w = 108, h = 110, by = y + h;
    drawBuildingBase(c, x, y, w, h, winter ? '#b3463d' : '#c95642', winter ? '#f2e1c7' : '#f7e5c6', '#6b4228', winter);
    // Тент булочной + вывеска с круассаном/кренделем
    drawAwning(c, x + 6, y + 36, 56, '#d9534f', '#fff3dc');
    // Вывеска
    c.rect(x + 22, y + 24, 24, 11, '#362118');
    c.rect(x + 23, y + 25, 22, 9, '#f2c777');
    c.ellipse(x + 34, y + 29, 6, 3, '#a85f24');
    c.ellipse(x + 34, y + 29, 4, 2, '#e3963e');
    // Витрина с хлебом и пирогами
    const wx = x + 10, wy = y + 54;
    c.rect(wx, wy, 48, 30, '#362118');
    c.rect(wx + 2, wy + 2, 44, 26, '#ffe596');
    c.rect(wx + 2, wy + 14, 44, 2, '#8c5530');
    c.rect(wx + 2, wy + 25, 44, 3, '#7a4624');
    // Буханки и кексы на полке
    c.ellipse(wx + 10, wy + 11, 5, 3, '#c8772e');
    c.ellipse(wx + 24, wy + 11, 6, 3, '#d98c3f');
    c.ellipse(wx + 38, wy + 11, 5, 3, '#b85442');
    c.ellipse(wx + 12, wy + 22, 5, 3, '#d98c3f');
    c.ellipse(wx + 26, wy + 22, 4, 3, '#f2c14e');
    c.ellipse(wx + 38, wy + 22, 5, 3, '#c8772e');
    c.rect(wx + 23, wy + 2, 2, 26, '#5c361e');
    // Дверь + мешок муки и корзина багетов снаружи
    drawDoor(c, x + 74, by, '#945832', winter, true);
    c.ellipse(x + 67, by - 4, 5, 4, '#362118');
    c.ellipse(x + 67, by - 4, 4, 3, '#efe4cc');
    c.rect(x + 95, by - 10, 10, 10, '#362118');
    c.rect(x + 96, by - 9, 8, 8, '#a86b3a');
    c.rect(x + 97, by - 13, 2, 4, '#d98c3f');
    c.rect(x + 101, by - 13, 2, 4, '#c8772e');
    if (winter) drawWinterHouseTrim(c, x, y, w, r);
  }

  // 2. УЮТНОЕ КАФЕ (x: 122..220)
  {
    const x = 122, y = 52, w = 98, h = 104, by = y + h;
    drawBuildingBase(c, x, y, w, h, winter ? '#3e5c78' : '#4a6e8f', winter ? '#e3d9c8' : '#ede0cc', '#463329', winter);
    drawAwning(c, x + 8, y + 36, w - 16, '#3b7359', '#f7edd9');
    // Вывеска с дымящейся чашкой кофе
    c.rect(x + 36, y + 23, 26, 12, '#2d1c14');
    c.rect(x + 37, y + 24, 24, 10, '#fff2d8');
    c.rect(x + 45, y + 28, 7, 5, '#7a4526');
    c.px(x + 52, y + 30, '#7a4526');
    c.px(x + 47, y + 26, '#b8a99a');
    c.px(x + 50, y + 25, '#b8a99a');
    // Большое окно кафе с тёплым светом
    const wx = x + 12, wy = y + 54;
    c.rect(wx, wy, 38, 28, '#2d1c14');
    c.rect(wx + 2, wy + 2, 34, 24, '#ffd87a');
    c.rect(wx + 18, wy + 2, 2, 24, '#593722');
    c.rect(wx + 6, wy + 18, 10, 8, '#854e2c');
    c.rect(wx + 22, wy + 18, 10, 8, '#854e2c');
    // Меловая доска с меню у двери
    drawDoor(c, x + 64, by, '#7a4b2b', winter, true);
    c.rect(x + 84, by - 15, 9, 15, '#2d1c14');
    c.rect(x + 85, by - 14, 7, 11, '#2f3d36');
    c.rect(x + 86, by - 12, 5, 1, '#fff3cc');
    c.rect(x + 86, by - 9, 4, 1, '#f2b84b');
    if (winter) drawWinterHouseTrim(c, x, y, w, r);
  }

  // 3. ГЛАВНЫЙ МАГАЗИН (x: 228..374) — как магазин Пьера в Stardew!
  {
    const x = 228, y = 38, w = 146, h = 118, by = y + h;
    drawBuildingBase(c, x, y, w, h, winter ? '#a63834' : '#c2463a', winter ? '#efe5d3' : '#f7ebd2', '#6e452a', winter);
    // Центральный фронтон с городскими часами
    for (let row = 0; row < 16; row++) {
      const hw = row + 2;
      c.rect(x + 73 - hw, y + 8 + row, hw * 2, 1, '#2b1912');
      if (row > 1) c.rect(x + 73 - hw + 2, y + 8 + row, (hw - 2) * 2, 1, '#f0dfc2');
    }
    c.ellipse(x + 73, y + 19, 5, 5, '#362118');
    c.ellipse(x + 73, y + 19, 4, 4, '#fff8e6');
    c.rect(x + 73, y + 16, 1, 3, '#2b1912');
    c.rect(x + 73, y + 19, 3, 1, '#2b1912');

    // Широкий полосатый тент и вывеска магазина
    drawAwning(c, x + 10, y + 40, w - 20, '#367a48', '#fff4dc');
    c.rect(x + 48, y + 28, 50, 11, '#362118');
    c.rect(x + 49, y + 29, 48, 9, '#d9a44e');
    c.rect(x + 51, y + 31, 44, 5, '#7a4923');
    // Пиксельные буквы / значок магазина
    c.rect(x + 55, y + 32, 8, 3, '#ffe79e');
    c.rect(x + 66, y + 32, 12, 3, '#ffe79e');
    c.rect(x + 81, y + 32, 10, 3, '#ffe79e');

    // Две широкие витрины с товарами
    for (const wx of [x + 12, x + w - 50]) {
      const wy = y + 58;
      c.rect(wx, wy, 38, 28, '#362118');
      c.rect(wx + 2, wy + 2, 34, 24, '#ffe599');
      c.rect(wx + 2, wy + 13, 34, 2, '#7d4c2a');
      // Банки/подарки/фрукты
      c.rect(wx + 5, wy + 7, 5, 6, '#e05353');
      c.rect(wx + 13, wy + 8, 5, 5, '#4da866');
      c.rect(wx + 22, wy + 6, 6, 7, '#4d9de0');
      c.rect(wx + 7, wy + 18, 6, 6, '#f2b84b');
      c.rect(wx + 17, wy + 17, 6, 7, '#d94848');
      c.rect(wx + 26, wy + 18, 6, 6, '#9b59b6');
    }

    // Двойная дверь магазина + ящики снаружи
    drawDoor(c, x + 65, by, '#8f5530', winter, true);
    for (const cx of [x + 48, x + 88]) {
      c.rect(cx, by - 11, 12, 11, '#362118');
      c.rect(cx + 1, by - 10, 10, 9, '#b0723e');
      c.px(cx + 3, by - 11, '#e34848');
      c.px(cx + 6, by - 12, '#57b85c');
      c.px(cx + 8, by - 11, '#ffd94a');
    }
    if (winter) drawWinterHouseTrim(c, x, y, w, r);
  }

  // 4. ТАВЕРНА / БАР «ЗВЕЗДНАЯ КАПЛЯ» (x: 382..496)
  {
    const x = 382, y = 48, w = 114, h = 108, by = y + h;
    drawBuildingBase(c, x, y, w, h, winter ? '#2e573b' : '#3a7048', winter ? '#d4b898' : '#deb892', '#472a19', winter);
    // Вывеска бара с кружкой
    c.rect(x + 8, y + 26, 26, 13, '#2b1912');
    c.rect(x + 9, y + 27, 24, 11, '#6e4124');
    c.rect(x + 17, y + 30, 6, 7, '#d99a3b');
    c.rect(x + 17, y + 29, 6, 2, '#fff7e0');
    c.rect(x + 23, y + 31, 2, 4, '#d99a3b');
    // Тёплые витражные окна паба
    for (const wx of [x + 12, x + 78]) {
      const wy = y + 54;
      c.rect(wx, wy, 24, 24, '#2b1912');
      c.rect(wx + 2, wy + 2, 20, 20, '#ffb84d');
      c.rect(wx + 2, wy + 2, 8, 8, '#ff7b54');
      c.rect(wx + 12, wy + 12, 10, 10, '#ffe082');
      c.rect(wx + 11, wy + 2, 2, 20, '#4a2b18');
      c.rect(wx + 2, wy + 11, 20, 2, '#4a2b18');
    }
    // Дверь таверны с фонариком и дубовыми бочками
    drawDoor(c, x + 49, by, '#5c341d', winter, false);
    c.rect(x + 42, by - 24, 5, 6, '#ffe588');
    for (const bx of [x + 32, x + 70]) {
      c.rect(bx, by - 12, 10, 12, '#2b1912');
      c.rect(bx + 1, by - 11, 8, 10, '#8f562e');
      c.rect(bx + 1, by - 9, 8, 2, '#3d4554');
      c.rect(bx + 1, by - 4, 8, 2, '#3d4554');
    }
    if (winter) drawWinterHouseTrim(c, x, y, w, r);
  }

  // 5. ЛАВКА ПОДАРКОВ И КНИГ (x: 504..630)
  {
    const x = 504, y = 46, w = 126, h = 110, by = y + h;
    drawBuildingBase(c, x, y, w, h, winter ? '#a36434' : '#c97c3e', winter ? '#ede0cb' : '#f5e4c6', '#613c24', winter);
    drawAwning(c, x + 10, y + 36, w - 20, '#8e44ad', '#fff0d6');
    // Вывеска с коробочкой-подарком
    c.rect(x + 48, y + 23, 30, 12, '#2b1912');
    c.rect(x + 49, y + 24, 28, 10, '#fce9c7');
    c.rect(x + 59, y + 26, 8, 7, '#d94848');
    c.rect(x + 62, y + 26, 2, 7, '#ffd94a');
    c.rect(x + 59, y + 29, 8, 2, '#ffd94a');
    // Витрины со снежными шарами, книгами и игрушками
    for (const wx of [x + 12, x + w - 42]) {
      const wy = y + 55;
      c.rect(wx, wy, 30, 26, '#2b1912');
      c.rect(wx + 2, wy + 2, 26, 22, '#ffe89e');
      c.rect(wx + 2, wy + 14, 26, 2, '#754728');
      c.rect(wx + 5, wy + 7, 4, 7, '#c0392b');
      c.rect(wx + 10, wy + 8, 4, 6, '#2980b9');
      c.rect(wx + 15, wy + 7, 4, 7, '#27ae60');
      c.ellipse(wx + 22, wy + 11, 3, 3, '#a8e6ff');
      c.rect(wx + 6, wy + 17, 7, 6, '#e05353');
      c.rect(wx + 16, wy + 18, 8, 5, '#8e44ad');
    }
    drawDoor(c, x + 55, by, '#854e2b', winter, true);
    // Стопка подарков у входа
    c.rect(x + 76, by - 9, 10, 9, '#2b1912');
    c.rect(x + 77, by - 8, 8, 7, '#d94848');
    c.rect(x + 80, by - 8, 2, 7, '#ffd94a');
    c.rect(x + 78, by - 15, 7, 6, '#2b1912');
    c.rect(x + 79, by - 14, 5, 4, '#3b82d6');
    if (winter) drawWinterHouseTrim(c, x, y, w, r);
  }
}

// ------------------------------------------------------------------ Городская площадь (town)
function genTown() {
  const loc = JSON.parse(readFileSync(path.join(root, 'shared/locations/town.json'), 'utf8'));
  const c = new Canvas(loc.width, loc.height);
  const r = rng(42);

  // Тёплое ясное небо Stardew
  for (let y = 0; y < 86; y++) {
    const t = y / 86;
    c.rect(0, y, loc.width, 1, mix('#6fb8ea', '#d6f0fa', t));
  }
  drawCloud(c, 92, 24, 28, 9);
  drawCloud(c, 280, 18, 34, 10);
  drawCloud(c, 505, 28, 30, 9);

  // Дальние зелёные холмы и деревья за домами
  for (let x = 0; x < loc.width; x++) {
    const hillY = 58 + Math.round(Math.sin(x * 0.015) * 6 + Math.cos(x * 0.035) * 4);
    c.rect(x, hillY, 1, 160 - hillY, '#5b944f');
    c.rect(x, hillY + 8, 1, 160 - (hillY + 8), '#497d42');
  }

  // Тематические дома площади: Булочная, Кафе, Магазин, Бар, Лавка подарков
  drawThemedTownRow(c, r, false);

  // Деревянные заборчики и кустики между домами
  for (const fx of [115, 219, 373, 495]) {
    c.rect(fx, 138, 9, 18, '#4a2c18');
    c.rect(fx + 1, 139, 7, 16, '#8f5d38');
    c.ellipse(fx + 4, 149, 7, 6, '#245d2a');
    c.ellipse(fx + 4, 147, 5, 4, '#419642');
  }

  // Бордюр у основания домов (y: 155..161)
  c.rect(0, 155, loc.width, 6, '#75685a');
  c.rect(0, 155, loc.width, 2, '#a79a8a');
  c.rect(0, 160, loc.width, 2, '#473d34');

  // Тёплая мостовая площади (16x16 округлые плитки Stardew)
  const tileBase = ['#dfc08e', '#d6b480', '#e3c798', '#cfb07e'];
  for (let y = 161; y < loc.height; y++) {
    for (let x = 0; x < loc.width; x++) {
      const tx = Math.floor(x / 16);
      const ty = Math.floor((y - 161) / 14);
      const lx = x % 16;
      const ly = (y - 161) % 14;
      const isGrout = lx === 0 || ly === 0 || (lx === 1 && (ly === 1 || ly === 13)) || (lx === 15 && (ly === 1 || ly === 13));
      const hash = ((tx * 73 + ty * 139) >>> 0) % tileBase.length;
      if (isGrout) {
        c.px(x, y, '#9b7f5d');
      } else {
        let col = hex(tileBase[hash]);
        if (ly === 1) col = shade(col, 14);
        else if (ly === 12) col = shade(col, -12);
        else if (r() < 0.04) col = shade(col, r() > 0.5 ? 8 : -8);
        c.px(x, y, col);
      }
    }
  }
  // Редкие пучки травинок в швах плитки
  for (let i = 0; i < 45; i++) {
    const gx = Math.floor(r() * 40) * 16;
    const gy = 161 + Math.floor(r() * 14) * 14;
    c.px(gx, gy, '#559648');
    c.px(gx + 1, gy - 1, '#6eb858');
  }

  // Декоративная брусчатая окантовка центральной площади вокруг фонтана
  const [fountain, treeL, treeR, bench] = loc.obstacles;
  const fcx = fountain.x + fountain.w / 2;
  const fcy = fountain.y + fountain.h / 2;
  for (let y = fcy - 44; y <= fcy + 44; y++) {
    for (let x = fcx - 64; x <= fcx + 64; x++) {
      const d = Math.hypot((x - fcx) / 62, (y - fcy) / 42);
      if (d > 0.86 && d < 1.0) {
        c.px(x, y, d > 0.96 || d < 0.89 ? '#7d6852' : '#c6ae89');
      }
    }
  }

  // Боковые входы/выходы (уютные деревянные арки/дорожки на краях)
  for (const sideX of [0, loc.width - 12]) {
    c.rect(sideX, 272, 12, 56, '#4f3b2c');
    c.rect(sideX === 0 ? 0 : sideX + 2, 274, 10, 52, '#b99362');
    c.rect(sideX, 270, 12, 5, '#6e4529');
    c.rect(sideX, 326, 12, 5, '#6e4529');
  }

  // Каменный фонтан Stardew (точные границы obstacles[0]: x=290, y=212, w=60, h=40)
  c.ellipse(fcx, fcy + 5, 34, 22, [30, 22, 15, 75]);
  c.ellipse(fcx, fcy, 31, 20, '#3e352f');
  c.ellipse(fcx, fcy, 29, 18, '#a69d92');
  c.ellipse(fcx, fcy - 1, 28, 17, '#c7bfb3');
  c.ellipse(fcx, fcy + 1, 25, 14, '#295770');
  c.ellipse(fcx, fcy + 1, 23, 12, '#3d8eb8');
  c.ellipse(fcx - 3, fcy, 16, 8, '#5bb5df');
  // Рябь воды
  c.rect(fcx - 16, fcy + 4, 10, 1, '#bfe9fa');
  c.rect(fcx + 7, fcy - 4, 9, 1, '#bfe9fa');
  // Центральная колонна и струя воды
  c.rect(fcx - 5, fcy - 14, 10, 18, '#4a433d');
  c.rect(fcx - 4, fcy - 13, 8, 16, '#b5ada1');
  c.rect(fcx - 3, fcy - 13, 3, 15, '#dad3c7');
  c.ellipse(fcx, fcy - 15, 9, 4, '#4a433d');
  c.ellipse(fcx, fcy - 15, 8, 3, '#cfc7bb');
  c.rect(fcx - 2, fcy - 24, 4, 9, '#8dd8f8');
  c.rect(fcx - 1, fcy - 25, 2, 10, '#e0f7ff');
  // Брызги
  c.px(fcx - 5, fcy - 20, '#d8f4ff');
  c.px(fcx + 4, fcy - 20, '#d8f4ff');
  c.px(fcx - 6, fcy - 16, '#a7e2fb');
  c.px(fcx + 5, fcy - 16, '#a7e2fb');

  // Фонарные столбы у краёв площади
  drawLantern(c, 74, 168);
  drawLantern(c, 224, 168);
  drawLantern(c, 416, 168);
  drawLantern(c, 566, 168);

  // Деревья на площади (obstacles[1], obstacles[2])
  drawStardewTree(c, treeL.x + treeL.w / 2, treeL.y + treeL.h, r, 'oak');
  drawStardewTree(c, treeR.x + treeR.w / 2, treeR.y + treeR.h, r, 'blossom');

  // Скамейка (obstacles[3])
  drawBench(c, bench.x, bench.y, bench.w, bench.h);

  // Лёгкая тёплая рамка снизу
  for (let y = loc.height - 6; y < loc.height; y++) {
    c.rect(0, y, loc.width, 1, [30, 18, 10, 18 + (y - (loc.height - 6)) * 8]);
  }
  c.save(path.join(pub, 'locations/town/bg.png'));
}

// ------------------------------------------------------------------ Парк (park)
function genPark() {
  const loc = JSON.parse(readFileSync(path.join(root, 'shared/locations/park.json'), 'utf8'));
  const c = new Canvas(loc.width, loc.height);
  const r = rng(7);

  // Ясное небо + дальние горы/лес
  for (let y = 0; y < 120; y++) {
    const t = y / 120;
    c.rect(0, y, loc.width, 1, mix('#6cb5e8', '#d2eefb', t));
  }
  drawCloud(c, 118, 28, 30, 9);
  drawCloud(c, 340, 20, 38, 11);
  drawCloud(c, 550, 32, 26, 8);

  // Дальние холмы (полностью закрывают горизонт до травы y=140)
  for (let x = 0; x < loc.width; x++) {
    const hillY = 82 + Math.round(Math.sin(x * 0.012) * 8 + Math.cos(x * 0.03) * 4);
    c.rect(x, hillY, 1, 140 - hillY, '#336b3c');
    c.rect(x, hillY + 12, 1, 140 - (hillY + 12), '#24522d');
  }
  // Слой сосен и пышного подлеска в лесу Сидерсэп
  for (let x = -8; x < loc.width + 16; x += 26) {
    const peak = 54 + Math.floor(r() * 18);
    for (let row = 0; row < 48; row++) {
      const half = Math.floor(row * 0.36);
      c.rect(x - half, peak + row, half * 2 + 1, 1, row % 12 < 4 ? '#35733e' : '#26592f');
      c.rect(x - Math.floor(half * 0.5), peak + row, Math.max(1, half), 1, '#43894b');
    }
  }
  for (let x = -10; x < loc.width + 15; x += 18) {
    const by = 118 + Math.floor(r() * 10);
    c.ellipse(x, by, 16, 14, '#1e4624');
    c.ellipse(x - 2, by - 3, 12, 10, '#2d6833');
    c.ellipse(x - 4, by - 6, 7, 5, '#418842');
  }
  // Сплошная тень/подлесок за забором до линии травы (y=140)
  c.rect(0, 128, loc.width, 12, '#1f4725');
  // Деревянная изгородь на границе леса (y: 128..140)
  c.rect(0, 134, loc.width, 3, '#52321c');
  c.rect(0, 135, loc.width, 1, '#9b673e');
  for (let x = 8; x < loc.width; x += 24) {
    c.rect(x, 128, 4, 13, '#472a17');
    c.rect(x + 1, 129, 2, 11, '#8c5a35');
  }

  // Сочная луговая трава Stardew (y: 140..360)
  for (let y = 140; y < loc.height; y++) {
    for (let x = 0; x < loc.width; x++) {
      const wave = ((Math.floor(x / 8) + Math.floor(y / 8)) & 1) ? 4 : 0;
      const n = Math.floor(r() * 10);
      c.px(x, y, [78 + wave + n, 152 + wave + n, 60 + (n >> 1), 255]);
    }
  }
  // Кустики травы, клевер и полевые цветочки
  const flowerCols = ['#fff4b8', '#ff7b89', '#8cd3ff', '#ffffff'];
  for (let i = 0; i < 220; i++) {
    const gx = Math.floor(r() * loc.width);
    const gy = 146 + Math.floor(r() * (loc.height - 152));
    c.px(gx, gy, '#3c8539');
    c.px(gx + 2, gy - 1, '#4ca344');
    c.px(gx + 1, gy + 1, '#79cf58');
    if (r() < 0.25) {
      const fc = flowerCols[Math.floor(r() * flowerCols.length)];
      c.px(gx + 1, gy - 1, fc);
      c.px(gx + 2, gy - 1, fc);
    }
  }

  // Тёплая песчано-гравийная тропинка от входа (6, 320) к выходу (634, 320)
  for (let x = 0; x < loc.width; x++) {
    const center = 318 + Math.round(Math.sin(x * 0.012) * 8);
    for (let dy = -18; dy <= 18; dy++) {
      const y = center + dy;
      if (y < 140 || y >= loc.height) continue;
      if (Math.abs(dy) >= 16) {
        if (r() < 0.65) c.px(x, y, '#9b7b4f');
      } else {
        const edge = Math.abs(dy) > 13;
        const n = Math.floor(r() * 10);
        const col = edge ? [175 + n, 146 + n, 102 + n, 255] : [214 + n, 188 + n, 138 + n, 255];
        c.px(x, y, col);
        if (!edge && r() < 0.025) c.rect(x, y, 2, 1, '#b6996a');
      }
    }
  }

  // Указатели на входе/выходе
  for (const sx of [4, loc.width - 14]) {
    c.rect(sx + 3, 286, 4, 18, '#4e2f1c');
    c.rect(sx, 280, 10, 9, '#4e2f1c');
    c.rect(sx + 1, 281, 8, 7, '#c78c52');
    c.rect(sx + 2, 283, 6, 1, '#7a4b25');
  }

  const [pond, t1, t2, t3, bench] = loc.obstacles;

  // Пруд Stardew (obstacles[0]: x=380, y=230, w=160, h=70)
  const pcx = pond.x + pond.w / 2;
  const pcy = pond.y + pond.h / 2;
  // Песчаный/земляной берег
  c.ellipse(pcx, pcy, pond.w / 2 + 5, pond.h / 2 + 4, '#6b5539');
  c.ellipse(pcx, pcy, pond.w / 2 + 3, pond.h / 2 + 2, '#c8ae7d');
  // Тёмная кромка воды + слои глубины
  c.ellipse(pcx, pcy + 1, pond.w / 2 - 1, pond.h / 2 - 2, '#225d7d');
  c.ellipse(pcx, pcy + 2, pond.w / 2 - 3, pond.h / 2 - 4, '#368ab8');
  c.ellipse(pcx - 4, pcy + 3, pond.w / 2 - 12, pond.h / 2 - 9, '#4ba7d6');
  // Блики и кувшинки
  c.rect(pcx - 46, pcy - 6, 22, 2, '#9ce0fa');
  c.rect(pcx + 12, pcy + 8, 28, 2, '#9ce0fa');
  c.rect(pcx - 10, pcy + 14, 16, 1, '#bcebfd');
  for (const [lx, ly, flower] of [
    [pcx - 32, pcy + 8, true],
    [pcx - 20, pcy + 12, false],
    [pcx + 34, pcy - 10, true],
    [pcx + 44, pcy - 5, false],
  ]) {
    c.ellipse(lx, ly, 5, 3, '#2d7a36');
    c.ellipse(lx - 1, ly - 1, 3, 2, '#4ba849');
    if (flower) {
      c.rect(lx - 1, ly - 2, 3, 2, '#ff8fb1');
      c.px(lx, ly - 2, '#fff2a6');
    }
  }
  // Камыши у края пруда
  for (const rx of [pond.x + 10, pond.x + 16, pond.x + pond.w - 14]) {
    c.rect(rx, pond.y + 4, 1, 10, '#2d6b2e');
    c.rect(rx - 1, pond.y + 2, 3, 4, '#6e4528');
  }

  // Фонарик у дорожки
  drawLantern(c, 226, 304);

  // Три дерева парка
  drawStardewTree(c, t1.x + t1.w / 2, t1.y + t1.h, r, 'oak');
  drawStardewTree(c, t2.x + t2.w / 2, t2.y + t2.h, r, 'blossom');
  drawStardewTree(c, t3.x + t3.w / 2, t3.y + t3.h, r, 'oak');

  // Скамейка у тропинки
  drawBench(c, bench.x, bench.y, bench.w, bench.h);

  c.save(path.join(pub, 'locations/park/bg.png'));
}

// ------------------------------------------------------------------ Новогодняя площадь (winter)
function drawChristmasTree(c, cx, baseY, r) {
  // Тёплое праздничное сияние и мягкая тень на снегу
  c.ellipse(cx, baseY + 2, 46, 16, [255, 226, 130, 35]);
  c.ellipse(cx, baseY + 3, 38, 12, [15, 25, 45, 95]);

  // Крепкий ствол в нарядной красной юбке/подставке под ёлкой
  c.ellipse(cx, baseY + 1, 15, 5, '#7a1f24');
  c.ellipse(cx, baseY, 13, 4, '#c93438');
  c.ellipse(cx, baseY, 10, 3, '#ffd94a');
  c.rect(cx - 5, baseY - 22, 10, 22, '#4d2c19');
  c.rect(cx - 3, baseY - 22, 4, 22, '#704227');

  // Пышные ярусы заснеженной ели — плотное перекрытие от основания (baseY - 5) до макушки
  const tiers = [
    { y: baseY - 5, half: 37, h: 26 },
    { y: baseY - 22, half: 31, h: 24 },
    { y: baseY - 38, half: 25, h: 22 },
    { y: baseY - 54, half: 18, h: 20 },
    { y: baseY - 68, half: 11, h: 18 },
  ];
  for (const t of tiers) {
    for (let row = 0; row < t.h; row++) {
      const frac = row / t.h;
      const hw = Math.max(2, Math.round(t.half * frac));
      const yy = t.y - t.h + row;
      c.rect(cx - hw - 1, yy, hw * 2 + 3, 1, '#0e241a');
      c.rect(cx - hw, yy, hw * 2 + 1, 1, row > t.h - 4 ? '#17422d' : '#216140');
      if (hw > 2) c.rect(cx - hw + 1, yy, Math.max(1, hw - 1), 1, '#2f8252');
      if (row >= t.h - 3) {
        for (let sx = cx - hw; sx <= cx + hw; sx += 3) {
          c.px(sx, yy, '#eef6ff');
          if (row === t.h - 2) c.px(sx + 1, yy, '#cde0f5');
        }
      }
    }
  }

  // Яркая золотая звезда на макушке
  const sy = baseY - 90;
  c.ellipse(cx, sy, 9, 9, [255, 232, 115, 65]);
  c.rect(cx - 1, sy - 5, 3, 11, '#d98c1e');
  c.rect(cx - 5, sy - 1, 11, 3, '#d98c1e');
  c.rect(cx - 3, sy - 3, 7, 7, '#ffd94a');
  c.rect(cx - 1, sy - 4, 3, 9, '#fff5a8');
  c.rect(cx - 4, sy - 1, 9, 3, '#fff5a8');
  c.px(cx, sy, '#ffffff');

  // Гирлянды и разноцветные шары по всей высоте кроны
  const lights = ['#ff5964', '#ffe066', '#4dd2ff', '#ff85d8', '#6ef7a7'];
  const garlandRows = [
    { y: baseY - 62, hw: 10 },
    { y: baseY - 47, hw: 17 },
    { y: baseY - 31, hw: 24 },
    { y: baseY - 14, hw: 31 },
  ];
  garlandRows.forEach((g, idx) => {
    for (let x = -g.hw + 3; x <= g.hw - 3; x += 4) {
      const droop = Math.round(Math.cos((x / g.hw) * 1.3) * 3);
      const ly = g.y + droop;
      c.px(cx + x, ly, '#fff4b8');
      if (Math.abs(x) % 8 === 3) {
        const col = lights[(Math.abs(x) + idx) % lights.length];
        c.ellipse(cx + x, ly + 1, 2, 2, [255, 240, 170, 55]);
        c.rect(cx + x - 1, ly, 2, 2, col);
        c.px(cx + x - 1, ly, '#ffffff');
      }
    }
  });
  for (let i = 0; i < 20; i++) {
    const oy = baseY - 11 - Math.floor(r() * 64);
    const heightFrac = (baseY - 11 - oy) / 72;
    const maxW = Math.max(3, Math.round(30 * (1 - heightFrac)));
    const ox = cx + Math.round((r() - 0.5) * maxW * 1.7);
    const col = lights[i % lights.length];
    c.rect(ox, oy, 2, 2, col);
    c.px(ox, oy, '#ffffff');
  }

  // Яркие коробки с подарками плотно вокруг основания ёлки
  const gifts = [
    { x: cx - 31, y: baseY - 6, w: 12, h: 9, box: '#d94848', rib: '#ffd94a' },
    { x: cx - 18, y: baseY - 4, w: 11, h: 8, box: '#3b82d6', rib: '#ffffff' },
    { x: cx - 6, y: baseY - 3, w: 12, h: 8, box: '#f2b84b', rib: '#d94848' },
    { x: cx + 7, y: baseY - 5, w: 13, h: 9, box: '#3fa35d', rib: '#ff5964' },
    { x: cx + 21, y: baseY - 7, w: 11, h: 10, box: '#9b59b6', rib: '#ffe066' },
  ];
  for (const g of gifts) {
    c.rect(g.x, g.y, g.w, g.h, '#1d192b');
    c.rect(g.x + 1, g.y + 1, g.w - 2, g.h - 2, g.box);
    c.rect(g.x + 1, g.y + 1, g.w - 2, 2, shade(g.box, 24));
    c.rect(g.x + Math.floor(g.w / 2) - 1, g.y + 1, 2, g.h - 2, g.rib);
    c.rect(g.x + 1, g.y + Math.floor(g.h / 2), g.w - 2, 2, g.rib);
    c.px(g.x + Math.floor(g.w / 2) - 1, g.y - 1, g.rib);
    c.px(g.x + Math.floor(g.w / 2), g.y - 1, g.rib);
  }
}

function drawSnowPine(c, cx, baseY) {
  c.ellipse(cx, baseY + 2, 18, 5, [15, 25, 45, 75]);
  c.rect(cx - 4, baseY - 14, 8, 15, '#4a2c18');
  c.rect(cx - 2, baseY - 14, 3, 15, '#6e4327');
  for (const t of [
    { y: baseY - 10, half: 19, h: 18 },
    { y: baseY - 24, half: 14, h: 16 },
    { y: baseY - 36, half: 9, h: 13 },
  ]) {
    for (let row = 0; row < t.h; row++) {
      const hw = Math.max(1, Math.round((t.half * row) / t.h));
      const yy = t.y - t.h + row;
      c.rect(cx - hw - 1, yy, hw * 2 + 3, 1, '#142c24');
      c.rect(cx - hw, yy, hw * 2 + 1, 1, '#235e43');
      if (row >= t.h - 3) {
        for (let sx = cx - hw; sx <= cx + hw; sx += 2) c.px(sx, yy, '#eef6ff');
      }
    }
  }
}

function drawSnowman(c, cx, baseY) {
  c.ellipse(cx, baseY + 1, 10, 3, [15, 25, 45, 80]);
  c.ellipse(cx, baseY - 6, 8, 7, '#29394f');
  c.ellipse(cx, baseY - 6, 7, 6, '#dbe8f5');
  c.ellipse(cx - 1, baseY - 7, 5, 4, '#ffffff');

  c.ellipse(cx, baseY - 15, 6, 5, '#29394f');
  c.ellipse(cx, baseY - 15, 5, 4, '#e3eef9');
  c.ellipse(cx - 1, baseY - 16, 3, 3, '#ffffff');
  c.rect(cx - 4, baseY - 11, 8, 2, '#d94848');
  c.rect(cx + 2, baseY - 10, 2, 4, '#b83232');
  c.px(cx - 2, baseY - 16, '#1a2230');
  c.px(cx + 1, baseY - 16, '#1a2230');
  c.rect(cx, baseY - 15, 3, 1, '#f28b30');
  c.rect(cx - 5, baseY - 20, 10, 2, '#222836');
  c.rect(cx - 3, baseY - 25, 6, 5, '#2c3447');
  c.rect(cx - 3, baseY - 21, 6, 1, '#d94848');
}

function drawCandyCane(c, x, baseY) {
  c.rect(x, baseY - 12, 3, 12, '#362118');
  c.rect(x + 1, baseY - 13, 4, 3, '#362118');
  for (let i = 0; i < 11; i++) {
    c.px(x + 1, baseY - 1 - i, i % 3 === 0 ? '#d94848' : '#ffffff');
  }
  c.px(x + 2, baseY - 12, '#d94848');
  c.px(x + 3, baseY - 12, '#ffffff');
  c.px(x + 4, baseY - 11, '#d94848');
}

function drawHolidayStall(c, x, baseY) {
  // Ларёк с горячим какао и имбирными пряниками вдоль тротуара
  c.ellipse(x + 20, baseY + 1, 22, 3, [15, 25, 45, 70]);
  c.rect(x + 2, baseY - 22, 3, 22, '#4f2f1c');
  c.rect(x + 35, baseY - 22, 3, 22, '#4f2f1c');
  // Прилавок
  c.rect(x, baseY - 11, 40, 11, '#362118');
  c.rect(x + 1, baseY - 10, 38, 9, '#9c6034');
  c.rect(x + 1, baseY - 10, 38, 2, '#c98850');
  // Самовар / термос и кружки какао
  c.rect(x + 6, baseY - 16, 6, 6, '#d9a44e');
  c.rect(x + 16, baseY - 14, 4, 4, '#d94848');
  c.rect(x + 22, baseY - 14, 4, 4, '#3b82d6');
  c.px(x + 17, baseY - 16, '#eef5ff');
  c.px(x + 23, baseY - 16, '#eef5ff');
  // Красно-белый полосатый козырёк в снегу
  drawAwning(c, x - 2, baseY - 30, 44, '#c93438', '#ffffff');
  c.rect(x - 1, baseY - 31, 42, 2, '#eef6ff');
  // Тёплый фонарик на углу
  c.rect(x + 31, baseY - 22, 4, 5, '#ffe588');
}

function drawFestiveSleigh(c, x, baseY) {
  c.ellipse(x + 16, baseY + 1, 18, 4, [15, 25, 45, 80]);
  // Полозья
  c.rect(x + 2, baseY - 2, 28, 2, '#d9a44e');
  c.rect(x + 29, baseY - 5, 3, 3, '#d9a44e');
  c.rect(x + 7, baseY - 5, 2, 3, '#8f5932');
  c.rect(x + 22, baseY - 5, 2, 3, '#8f5932');
  // Кузов саней + подарки внутри
  c.rect(x + 2, baseY - 13, 25, 8, '#362118');
  c.rect(x + 3, baseY - 12, 23, 6, '#b83232');
  c.rect(x + 3, baseY - 12, 23, 1, '#e05353');
  c.rect(x + 6, baseY - 17, 7, 5, '#3fa35d');
  c.rect(x + 9, baseY - 17, 1, 5, '#ffd94a');
  c.rect(x + 15, baseY - 18, 8, 6, '#3b82d6');
  c.rect(x + 18, baseY - 18, 2, 6, '#ffffff');
}

function drawStringLights(c, x1, y1, x2, y2, droop) {
  const festCols = ['#ff5964', '#ffe066', '#4dd2ff', '#6ef7a7'];
  const steps = Math.max(1, Math.abs(x2 - x1));
  for (let i = 0; i <= steps; i += 2) {
    const t = i / steps;
    const x = Math.round(x1 + (x2 - x1) * t);
    const y = Math.round(y1 + (y2 - y1) * t + Math.sin(t * Math.PI) * droop);
    c.px(x, y, '#2b2433');
    if (i % 6 === 0) {
      const col = festCols[(i / 6) % festCols.length];
      c.ellipse(x, y + 1, 2, 2, [255, 235, 160, 45]);
      c.rect(x, y + 1, 2, 2, col);
    }
  }
}

function genWinter() {
  const loc = JSON.parse(readFileSync(path.join(root, 'shared/locations/winter.json'), 'utf8'));
  const c = new Canvas(loc.width, loc.height);
  const r = rng(2026);

  // Зимнее сумеречное небо с мягким сиянием и звёздочками
  for (let y = 0; y < 90; y++) {
    const t = y / 90;
    c.rect(0, y, loc.width, 1, mix('#1a284d', '#557bad', t));
  }
  for (let i = 0; i < 48; i++) {
    const sx = Math.floor(r() * loc.width);
    const sy = Math.floor(r() * 48);
    c.px(sx, sy, r() > 0.35 ? '#e6f2ff' : '#fff3b0');
  }
  // Луна
  c.ellipse(575, 24, 14, 14, [255, 244, 190, 42]);
  c.ellipse(575, 24, 8, 8, '#fff5c8');
  c.ellipse(578, 22, 6, 6, '#2a416e');

  // Заснеженные дальние холмы
  for (let x = 0; x < loc.width; x++) {
    const hillY = 58 + Math.round(Math.sin(x * 0.015) * 6 + Math.cos(x * 0.035) * 4);
    c.rect(x, hillY, 1, 160 - hillY, '#9eb5cf');
    c.rect(x, hillY + 2, 1, 4, '#eef6ff');
    c.rect(x, hillY + 10, 1, 160 - (hillY + 10), '#4a6b8c');
  }

  // Тематические заснеженные домики: Булочная, Кафе, Магазин, Таверна, Лавка подарков
  drawThemedTownRow(c, r, true);

  // Заснеженные кустики с красными ягодами падуба между домами
  for (const fx of [115, 219, 373, 495]) {
    c.ellipse(fx + 4, 149, 7, 6, '#1c4d2b');
    c.ellipse(fx + 4, 146, 6, 3, '#eef6ff');
    c.px(fx + 2, 150, '#ff4d5a');
    c.px(fx + 6, 149, '#ff4d5a');
  }

  // Бордюр в снегу (y: 155..161)
  c.rect(0, 155, loc.width, 6, '#9cb0c7');
  c.rect(0, 155, loc.width, 3, '#eff6ff');
  c.rect(0, 160, loc.width, 2, '#5c708a');

  // Заснеженная брусчатка площади (y: 161..360)
  const snowTiles = ['#dde8f4', '#d1dfee', '#e6eff8', '#c6d6e8'];
  for (let y = 161; y < loc.height; y++) {
    for (let x = 0; x < loc.width; x++) {
      const tx = Math.floor(x / 16);
      const ty = Math.floor((y - 161) / 14);
      const lx = x % 16;
      const ly = (y - 161) % 14;
      const isGrout = lx === 0 || ly === 0 || (lx === 1 && (ly === 1 || ly === 13)) || (lx === 15 && (ly === 1 || ly === 13));
      const hash = ((tx * 73 + ty * 139) >>> 0) % snowTiles.length;
      if (isGrout) {
        c.px(x, y, '#92a8c2');
      } else {
        let col = hex(snowTiles[hash]);
        if (ly === 1) col = shade(col, 10);
        else if (ly === 12) col = shade(col, -12);
        else if (r() < 0.05) col = shade(col, r() > 0.5 ? 8 : -8);
        c.px(x, y, col);
      }
    }
  }

  // Мягкие сугробы вдоль тротуара и по углам площади
  for (let sx = 16; sx < loc.width - 16; sx += 28) {
    if (sx > 140 && sx < 205) continue;
    c.ellipse(sx, 162, 14, 4, '#eef6ff');
    c.ellipse(sx, 163, 11, 2, '#ffffff');
  }
  c.ellipse(26, 354, 34, 8, '#eef6ff');
  c.ellipse(614, 354, 34, 8, '#eef6ff');

  // Тёплый отсвет из окон магазинов на снег
  for (const wx of [34, 150, 258, 340, 416, 472, 530, 600]) {
    c.ellipse(wx, 168, 14, 5, [255, 224, 130, 35]);
  }

  // Круглая каменная площадка вокруг главной ёлки
  const [treeCenter, pineL, pineR, snowman, bench] = loc.obstacles;
  const tcx = treeCenter.x + treeCenter.w / 2;
  const tcy = treeCenter.y + treeCenter.h / 2 + 6;
  for (let y = tcy - 44; y <= tcy + 44; y++) {
    for (let x = tcx - 66; x <= tcx + 66; x++) {
      const d = Math.hypot((x - tcx) / 64, (y - tcy) / 42);
      if (d > 0.86 && d < 1.0) {
        c.px(x, y, d > 0.96 || d < 0.89 ? '#6b7e96' : '#b8c8db');
      }
    }
  }

  // Вход и выход — украшенные хвойными гирляндами с красными бантами
  for (const sideX of [0, loc.width - 12]) {
    c.rect(sideX, 272, 12, 56, '#4f5d73');
    c.rect(sideX === 0 ? 0 : sideX + 2, 274, 10, 52, '#a7b9cf');
    c.rect(sideX, 268, 12, 7, '#1e5c2e');
    c.rect(sideX, 267, 12, 2, '#eef5ff');
    c.rect(sideX + 4, 270, 4, 3, '#ff4d5a');
    c.rect(sideX, 326, 12, 5, '#eef5ff');
  }

  // Ларёк с горячим какао и пряниками (возле кафе и магазина)
  drawHolidayStall(c, 154, 168);

  // Фонарные столбы со снежными шапками, бантиками и гирляндами между ними
  drawStringLights(c, 74, 135, 224, 135, 10);
  drawStringLights(c, 416, 135, 566, 135, 10);
  for (const lx of [74, 224, 416, 566]) {
    c.ellipse(lx, 170, 14, 5, [255, 224, 130, 45]);
    drawLantern(c, lx, 168);
    c.rect(lx - 4, 130, 8, 2, '#f0f6ff');
    c.rect(lx - 3, 149, 6, 3, '#d94848');
    c.px(lx, 150, '#ffd94a');
  }

  // Боковые заснеженные ели + леденцы рядом
  drawSnowPine(c, pineL.x + pineL.w / 2, pineL.y + pineL.h);
  drawSnowPine(c, pineR.x + pineR.w / 2, pineR.y + pineR.h);
  drawCandyCane(c, 250, 226);
  drawCandyCane(c, 386, 226);

  // Большая наряженная новогодняя ёлка с полным основанием и подарками по центру!
  drawChristmasTree(c, tcx, treeCenter.y + treeCenter.h - 2, r);

  // Почтовый ящик Санты у лавки подарков и снежный фонарик в правом углу
  c.ellipse(596, 167, 6, 2, [15, 25, 45, 70]);
  c.rect(594, 154, 3, 13, '#3b2416');
  c.rect(590, 145, 11, 10, '#2b1912');
  c.rect(591, 146, 9, 8, '#c93438');
  c.rect(591, 145, 9, 2, '#eef6ff');
  c.rect(593, 149, 5, 1, '#ffd94a');

  // Снежный фонарик и стопка ёлочных коробок в правом нижнем углу
  c.ellipse(582, 349, 10, 4, [255, 224, 130, 55]);
  c.ellipse(582, 348, 8, 5, '#4c617a');
  c.ellipse(582, 347, 7, 4, '#eef6ff');
  c.rect(579, 341, 6, 6, '#3b4e66');
  c.rect(580, 342, 4, 4, '#ffe588');
  c.ellipse(582, 339, 6, 3, '#eef6ff');

  // Праздничные сани с подарками в левом углу, снеговик и заснеженная скамейка
  drawFestiveSleigh(c, 36, 348);
  drawSnowman(c, snowman.x + snowman.w / 2, snowman.y + snowman.h);
  drawBench(c, bench.x, bench.y, bench.w, bench.h);
  c.rect(bench.x, bench.y - 10, bench.w, 2, '#eef6ff');
  drawCandyCane(c, bench.x - 10, bench.y + bench.h);

  // Падающий снежок (снежинки и мягкие крупинки) по всей сцене
  for (let i = 0; i < 165; i++) {
    const sx = Math.floor(r() * loc.width);
    const sy = Math.floor(r() * loc.height);
    const kind = r();
    if (kind < 0.08) {
      c.px(sx, sy, '#ffffff');
      c.px(sx - 1, sy, [235, 246, 255, 190]);
      c.px(sx + 1, sy, [235, 246, 255, 190]);
      c.px(sx, sy - 1, [235, 246, 255, 190]);
      c.px(sx, sy + 1, [235, 246, 255, 190]);
    } else if (kind < 0.25) {
      c.rect(sx, sy, 2, 2, [240, 248, 255, 185]);
    } else {
      c.px(sx, sy, [245, 250, 255, 175]);
    }
  }

  c.save(path.join(pub, 'locations/winter/bg.png'));
}

for (const s of SKINS) genSkin(s);
writeFileSync(path.join(pub, 'skins/index.json'), JSON.stringify({ skins: SKINS.map((s) => s.id) }, null, 2) + '\n');
genTown();
genPark();
genWinter();
console.log('Ассеты в стиле Stardew Valley сгенерированы в client/public');
