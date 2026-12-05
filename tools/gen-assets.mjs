// Генератор пиксель-арт плейсхолдеров: фон локации и скины.
// Запуск: npm run gen-assets. Результат — в client/public/ (коммитится в репозиторий).
// Свои спрайты можно положить в client/public/skins/<id>/ с manifest.json — код менять не нужно.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const root = path.resolve(import.meta.dirname, '..');
const pub = path.join(root, 'client/public');

/** Простейший ГСЧ для повторяемости. */
function rng(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hex = (s) => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16), 255];

class Canvas {
  constructor(w, h) {
    this.png = new PNG({ width: w, height: h });
    this.w = w;
    this.h = h;
  }
  px(x, y, c) {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const col = typeof c === 'string' ? hex(c) : c;
    const i = (y * this.w + x) * 4;
    for (let k = 0; k < 4; k++) this.png.data[i + k] = col[k];
  }
  rect(x, y, w, h, c) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.px(x + i, y + j, c);
  }
  circle(cx, cy, r, c) {
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r) this.px(cx + x, cy + y, c);
  }
  save(file) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, PNG.sync.write(this.png));
  }
}

// ------------------------------------------------------------------ скины
const FW = 24;
const FH = 32;
const SKINS = [
  { id: 'person1', name: 'Красная футболка', skin: '#f1c27d', hair: '#4a2c17', shirt: '#d64541', pants: '#34495e' },
  { id: 'person2', name: 'Зелёная куртка', skin: '#c68642', hair: '#1c1c1c', shirt: '#2e9e5b', pants: '#4b3a2a' },
  { id: 'person3', name: 'Синий свитер', skin: '#ffdbac', hair: '#d9a441', shirt: '#3b6fd4', pants: '#2c2c3a' },
  { id: 'person4', name: 'Фиолетовая толстовка', skin: '#8d5524', hair: '#2b1b12', shirt: '#8e44ad', pants: '#5d6d7e' },
  { id: 'robot', name: 'Робот', bot: true },
];

/** Рисует один кадр. t: фаза шага 0..3 для ходьбы, bob: смещение корпуса. */
function drawPerson(c, ox, s, { bob, step }) {
  const y0 = bob;
  const legL = step === 1 ? -2 : step === 3 ? 0 : 0;
  const legR = step === 3 ? -2 : step === 1 ? 0 : 0;
  // тень
  c.rect(ox + 6, 30, 12, 2, [0, 0, 0, 70]);
  // ноги
  c.rect(ox + 8, 22 + legL, 4, 8 - legL, s.pants);
  c.rect(ox + 12, 22 + legR, 4, 8 - legR, s.pants);
  c.rect(ox + 8, 29, 4, 1, '#222222');
  c.rect(ox + 12, 29, 4, 1, '#222222');
  // корпус и руки
  const armSwing = step === 1 ? 1 : step === 3 ? -1 : 0;
  c.rect(ox + 7, 12 + y0, 10, 10, s.shirt);
  c.rect(ox + 5, 13 + y0 + armSwing, 2, 8, s.shirt);
  c.rect(ox + 17, 13 + y0 - armSwing, 2, 8, s.shirt);
  c.rect(ox + 5, 21 + y0 + armSwing, 2, 2, s.skin);
  c.rect(ox + 17, 21 + y0 - armSwing, 2, 2, s.skin);
  // голова
  c.rect(ox + 8, 4 + y0, 8, 8, s.skin);
  c.rect(ox + 8, 3 + y0, 8, 3, s.hair);
  c.rect(ox + 7, 4 + y0, 1, 4, s.hair);
  c.rect(ox + 16, 4 + y0, 1, 4, s.hair);
  c.px(ox + 10, 8 + y0, '#111111');
  c.px(ox + 13, 8 + y0, '#111111');
}

function drawRobot(c, ox, { bob, step }) {
  const y0 = bob;
  const legL = step === 1 ? -2 : 0;
  const legR = step === 3 ? -2 : 0;
  c.rect(ox + 6, 30, 12, 2, [0, 0, 0, 70]);
  c.rect(ox + 8, 22 + legL, 3, 8 - legL, '#5d6d7e');
  c.rect(ox + 13, 22 + legR, 3, 8 - legR, '#5d6d7e');
  c.rect(ox + 7, 29, 5, 1, '#2c3e50');
  c.rect(ox + 12, 29, 5, 1, '#2c3e50');
  c.rect(ox + 6, 12 + y0, 12, 10, '#95a5a6');
  c.rect(ox + 8, 14 + y0, 8, 4, '#2c3e50');
  c.px(ox + 10, 15 + y0, '#2ecc71');
  c.px(ox + 13, 15 + y0, '#e74c3c');
  c.rect(ox + 4, 13 + y0, 2, 8, '#7f8c8d');
  c.rect(ox + 18, 13 + y0, 2, 8, '#7f8c8d');
  c.rect(ox + 7, 3 + y0, 10, 9, '#bdc3c7');
  c.rect(ox + 9, 6 + y0, 2, 2, '#00e5ff');
  c.rect(ox + 13, 6 + y0, 2, 2, '#00e5ff');
  c.rect(ox + 9, 9 + y0, 6, 1, '#2c3e50');
  c.rect(ox + 11, 0 + y0, 2, 3, '#7f8c8d');
  c.px(ox + 11, 0 + y0, '#e74c3c');
  c.px(ox + 12, 0 + y0, '#e74c3c');
}

function genSkin(s) {
  const cols = 4;
  const c = new Canvas(FW * cols, FH * 2);
  const draw = s.bot ? (ox, st) => drawRobot(c, ox, st) : (ox, st) => drawPerson(c, ox, s, st);
  // строка 0: стояние (2 кадра, «дыхание»)
  for (let i = 0; i < 2; i++) {
    const sub = new Canvas(FW, FH);
    void sub;
    draw(i * FW, { bob: i, step: 0 });
  }
  // строка 1: ходьба (4 кадра) — смещаем рисование на строку через временный холст
  const row = new Canvas(FW * cols, FH);
  const rowDraw = s.bot ? (ox, st) => drawRobot(row, ox, st) : (ox, st) => drawPerson(row, ox, s, st);
  for (let i = 0; i < 4; i++) rowDraw(i * FW, { bob: i % 2 === 0 ? 0 : 1, step: i });
  // собираем итог: строка 0 уже в c (кадры 0-1 на y=0), перенос row вниз
  for (let y = 0; y < FH; y++) {
    for (let x = 0; x < FW * cols; x++) {
      const si = (y * row.w + x) * 4;
      const di = ((y + FH) * c.w + x) * 4;
      for (let k = 0; k < 4; k++) c.png.data[di + k] = row.png.data[si + k];
    }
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

// ------------------------------------------------------------------ фон
function genTown() {
  const loc = JSON.parse(readFileSync(path.join(root, 'shared/locations/town.json'), 'utf8'));
  const c = new Canvas(loc.width, loc.height);
  const r = rng(42);
  // небо
  for (let y = 0; y < 70; y++) {
    const t = y / 70;
    c.rect(0, y, loc.width, 1, [Math.round(120 + 90 * t), Math.round(180 + 50 * t), 235, 255]);
  }
  // здания
  let x = 0;
  while (x < loc.width) {
    const w = 50 + Math.floor(r() * 40);
    const h = 60 + Math.floor(r() * 40);
    const tone = 90 + Math.floor(r() * 70);
    const base = [tone, Math.round(tone * 0.8), Math.round(tone * 0.7), 255];
    c.rect(x, 160 - h, w, h, base);
    c.rect(x, 160 - h, w, 3, [base[0] - 25, base[1] - 25, base[2] - 25, 255]);
    for (let wy = 160 - h + 10; wy < 140; wy += 16) {
      for (let wx = x + 6; wx < x + w - 10; wx += 14) c.rect(wx, wy, 7, 9, r() > 0.3 ? '#cfe8ff' : '#f6e58d');
    }
    x += w + 2;
  }
  // тротуар/площадь
  for (let y = 160; y < loc.height; y += 1) {
    for (let xx = 0; xx < loc.width; xx++) {
      const tile = ((xx >> 4) + (y >> 4)) & 1;
      const n = Math.floor(r() * 6);
      const base = tile ? 168 : 156;
      c.px(xx, y, [base + n, base - 6 + n, base - 20 + n, 255]);
    }
  }
  c.rect(0, 160, loc.width, 2, '#7a6a55');
  // вход/выход — тёмные проёмы
  c.rect(0, 280, 10, 40, [60, 55, 50, 255]);
  c.rect(loc.width - 10, 280, 10, 40, [60, 55, 50, 255]);

  const [fountain, treeL, treeR, bench] = loc.obstacles;
  // фонтан
  c.rect(fountain.x - 2, fountain.y - 2, fountain.w + 4, fountain.h + 4, '#8d8d8d');
  c.rect(fountain.x, fountain.y, fountain.w, fountain.h, '#5dade2');
  c.rect(fountain.x + 24, fountain.y + 8, 12, 24, '#c9c9c9');
  c.rect(fountain.x + 27, fountain.y - 6, 6, 14, '#aed6f1');
  // деревья
  for (const t of [treeL, treeR]) {
    c.rect(t.x + 10, t.y + 6, 8, t.h - 6, '#6e4b2a');
    c.circle(t.x + 14, t.y - 8, 18, '#2e7d32');
    c.circle(t.x + 6, t.y - 2, 12, '#388e3c');
    c.circle(t.x + 22, t.y - 2, 12, '#43a047');
  }
  // скамейка
  c.rect(bench.x, bench.y, bench.w, bench.h, '#8b5a2b');
  c.rect(bench.x, bench.y - 6, bench.w, 4, '#a0703a');
  // нижняя виньетка
  for (let y = loc.height - 8; y < loc.height; y++) c.rect(0, y, loc.width, 1, [0, 0, 0, 20 + (y - (loc.height - 8)) * 6]);
  c.save(path.join(pub, 'locations/town/bg.png'));
}

for (const s of SKINS) genSkin(s);
writeFileSync(path.join(pub, 'skins/index.json'), JSON.stringify({ skins: SKINS.map((s) => s.id) }, null, 2) + '\n');
function genPark() {
  const loc = JSON.parse(readFileSync(path.join(root, 'shared/locations/park.json'), 'utf8'));
  const c = new Canvas(loc.width, loc.height);
  const r = rng(7);
  for (let y = 0; y < 128; y++) {
    const t = y / 128;
    c.rect(0, y, loc.width, 1, [Math.round(135 + 70 * t), Math.round(195 + 40 * t), 240, 255]);
  }
  // дальний лес
  for (let x = -10; x < loc.width + 20; x += 22) c.circle(x, 112 + Math.floor(r() * 14), 24 + Math.floor(r() * 8), [30 + Math.floor(r() * 20), 100 + Math.floor(r() * 30), 50, 255]);
  // трава
  for (let y = 128; y < loc.height; y++) {
    for (let x = 0; x < loc.width; x++) {
      const n = Math.floor(r() * 14);
      c.px(x, y, [70 + n, 150 + n, 62 + (n >> 1), 255]);
    }
  }
  // дорожка
  for (let y = 292; y < 328; y++) for (let x = 0; x < loc.width; x++) {
    const n = Math.floor(r() * 8);
    c.px(x, y, [200 + n, 180 + n, 140 + n, 255]);
  }
  c.rect(0, 300, 10, 40, [50, 70, 40, 255]);
  c.rect(loc.width - 10, 300, 10, 40, [50, 70, 40, 255]);
  const [pond, ...rest] = loc.obstacles;
  const bench = rest.pop();
  // пруд
  c.rect(pond.x - 3, pond.y - 3, pond.w + 6, pond.h + 6, '#a8926a');
  c.rect(pond.x, pond.y, pond.w, pond.h, '#4aa3df');
  c.rect(pond.x + 20, pond.y + 20, 24, 3, '#9fd4f5');
  c.rect(pond.x + 90, pond.y + 40, 30, 3, '#9fd4f5');
  for (const t of rest) {
    c.rect(t.x + 10, t.y + 6, 8, t.h - 6, '#6e4b2a');
    c.circle(t.x + 14, t.y - 8, 18, '#2e7d32');
    c.circle(t.x + 5, t.y - 1, 12, '#388e3c');
    c.circle(t.x + 23, t.y - 1, 12, '#43a047');
  }
  c.rect(bench.x, bench.y, bench.w, bench.h, '#8b5a2b');
  c.rect(bench.x, bench.y - 6, bench.w, 4, '#a0703a');
  c.save(path.join(pub, 'locations/park/bg.png'));
}

genTown();
genPark();
console.log('Ассеты сгенерированы в client/public');
