import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  evaluateSkeletonMatrices,
  sampleBoneTrack,
  type AnimName,
  type SkeletonData,
  type SkinIndex,
  type SkinManifest,
} from '@chatscene/shared';
import { makeWorld, winter } from './helpers.js';

const SKINS_DIR = resolve(process.cwd(), 'client/public/skins');

function decodePngRgba(filePath: string): { width: number; height: number; data: Uint8Array } {
  const buf = readFileSync(filePath);
  expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const idats: Buffer[] = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString('ascii');
    const chunk = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IDAT') idats.push(chunk);
    off += 12 + len;
    if (type === 'IEND') break;
  }
  const raw = inflateSync(Buffer.concat(idats));
  const stride = width * 4;
  const out = new Uint8Array(height * stride);
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const rowIn = y * (stride + 1);
    const filter = raw[rowIn]!;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[rowIn + 1 + x]!;
      const left = x >= 4 ? out[rowOut + x - 4]! : 0;
      const up = y > 0 ? out[rowOut - stride + x]! : 0;
      const upLeft = y > 0 && x >= 4 ? out[rowOut - stride + x - 4]! : 0;
      let recon = v;
      if (filter === 1) recon = (v + left) & 0xff;
      else if (filter === 2) recon = (v + up) & 0xff;
      else if (filter === 3) recon = (v + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) recon = (v + paeth(left, up, upLeft)) & 0xff;
      out[rowOut + x] = recon;
    }
  }
  return { width, height, data: out };
}

describe('скелетная математика', () => {
  const skel = JSON.parse(readFileSync(join(SKINS_DIR, 'skeleton.json'), 'utf8')) as SkeletonData;

  it('содержит базовые клипы анимации, кости и слоты', () => {
    const expectedAnims: AnimName[] = ['idle', 'walk', 'throw', 'hit', 'wave', 'dance', 'sit'];
    for (const anim of expectedAnims) {
      expect(skel.animations[anim]?.duration ?? 0).toBeGreaterThan(0);
    }
    expect(skel.bones.map((b) => b.name)).toContain('hip');
    expect(skel.bones.map((b) => b.name)).toContain('head');
    expect(skel.bones.map((b) => b.name)).toContain('hat');
    expect(skel.slots[0]?.name).toBe('shadow');
    expect(skel.slots.at(-1)?.name).toBe('hat');
  });

  it('гарантирует правильный порядок наложения слотов (шляпы и очки поверх головы, спина позади)', () => {
    const idx = (name: string) => skel.slots.findIndex((s) => s.name === name);
    expect(idx('shadow')).toBeLessThan(idx('backAcc'));
    expect(idx('backAcc')).toBeLessThan(idx('legL'));
    expect(idx('backAcc')).toBeLessThan(idx('legR'));
    expect(idx('legL')).toBeLessThan(idx('torso'));
    expect(idx('legR')).toBeLessThan(idx('torso'));
    expect(idx('torso')).toBeLessThan(idx('armL'));
    expect(idx('torso')).toBeLessThan(idx('armR'));
    expect(idx('armL')).toBeLessThan(idx('head'));
    expect(idx('armR')).toBeLessThan(idx('head'));
    expect(idx('head')).toBeLessThan(idx('faceAcc'));
    expect(idx('faceAcc')).toBeLessThan(idx('hat'));
  });

  it('sampleBoneTrack интерполирует зацикленные и одноразовые треки корректно', () => {
    const hip = skel.bones.find((b) => b.name === 'hip')!;
    const idle = skel.animations.idle;
    const p0 = sampleBoneTrack(hip, idle.tracks.hip, idle, 0);
    const pMid = sampleBoneTrack(hip, idle.tracks.hip, idle, idle.duration / 2);
    const pWrap = sampleBoneTrack(hip, idle.tracks.hip, idle, idle.duration * 2);
    expect(p0.y).toBeCloseTo(hip.y, 4);
    expect(pMid.y).toBeGreaterThan(hip.y);
    expect(pWrap.y).toBeCloseTo(p0.y, 4);

    const thr = skel.animations.throw;
    const armR = skel.bones.find((b) => b.name === 'armR')!;
    const pClamped = sampleBoneTrack(armR, thr.tracks.armR, thr, thr.duration + 5);
    const pEnd = sampleBoneTrack(armR, thr.tracks.armR, thr, thr.duration);
    expect(pClamped.rot).toBeCloseTo(pEnd.rot, 4);
  });

  it('evaluateSkeletonMatrices наследует поворот и сдвиг родительской кости для аксессуаров головы', () => {
    const mThrow = evaluateSkeletonMatrices(skel, 'throw', 0.12);
    expect(mThrow.hat.tx).toBeCloseTo(mThrow.head.tx, 4);
    expect(mThrow.hat.ty).toBeCloseTo(mThrow.head.ty, 4);
    expect(mThrow.faceAcc.a).toBeCloseTo(mThrow.head.a, 4);
    expect(mThrow.faceAcc.b).toBeCloseTo(mThrow.head.b, 4);
    expect(Math.hypot(mThrow.armR.b, mThrow.armR.a)).toBeGreaterThan(0.5);
  });
});

describe('4x HD скелетные атласы скинов', () => {
  it('все скины из index.json имеют валидные manifest.json и atlas.png в границах текстуры', () => {
    const index = JSON.parse(readFileSync(join(SKINS_DIR, 'index.json'), 'utf8')) as SkinIndex;
    expect(index.skins.length).toBeGreaterThanOrEqual(25);

    for (const id of index.skins) {
      const m = JSON.parse(readFileSync(join(SKINS_DIR, id, 'manifest.json'), 'utf8')) as SkinManifest;
      expect(m.id).toBe(id);
      expect(m.rigScale).toBe(0.5);
      expect(m.height).toBeGreaterThanOrEqual(24);
      expect(m.atlas).toBe('atlas.png');
      const png = decodePngRgba(join(SKINS_DIR, id, m.atlas));
      const { width, height } = png;
      expect(m.parts.torso).toBeDefined();
      expect(m.parts.head).toBeDefined();
      expect(m.parts.headBlink).toBeDefined();

      for (const [partName, reg] of Object.entries(m.parts)) {
        expect(reg, `${id}.${partName}`).toBeDefined();
        expect(reg!.x).toBeGreaterThanOrEqual(0);
        expect(reg!.y).toBeGreaterThanOrEqual(0);
        expect(reg!.w).toBeGreaterThan(0);
        expect(reg!.h).toBeGreaterThan(0);
        expect(reg!.x + reg!.w, `${id}.${partName} width`).toBeLessThanOrEqual(width);
        expect(reg!.y + reg!.h, `${id}.${partName} height`).toBeLessThanOrEqual(height);
      }

      const countPixelsInEyeBox = (reg: { x: number; y: number; w: number; h: number; ax: number; ay: number }): number => {
        let count = 0;
        for (let py = 0; py < reg.h; py++) {
          for (let px = 0; px < reg.w; px++) {
            const idx = ((reg.y + py) * width + (reg.x + px)) * 4;
            if (png.data[idx + 3]! <= 20) continue;
            const lx = px - reg.ax;
            const ly = py - reg.ay;
            if (ly >= -11 && ly <= -8 && ((lx >= -5 && lx <= -2) || (lx >= 2 && lx <= 5))) {
              count++;
            }
          }
        }
        return count;
      };

      if (m.parts.hat) {
        expect(countPixelsInEyeBox(m.parts.hat), `${id}.hat перекрывает глаза`).toBe(0);
      }
      if (m.parts.faceAcc) {
        expect(countPixelsInEyeBox(m.parts.faceAcc), `${id}.faceAcc не попадает на область глаз`).toBeGreaterThan(0);
      }
    }
  });

  it('snowballs в snapshotFrame передают fromId для триггера анимации броска', () => {
    const w = makeWorld({ location: winter });
    w.onChat({ userId: 'u1', login: 'u1', displayName: 'U1', text: 'hi', now: 100 });
    const c = w.snapshotFrame(100).characters[0]!;
    w.throwSnowball({ userId: 'u1', login: 'u1', displayName: 'U1', x: c.x + 40, y: c.y, now: 120 });
    const frame = w.snapshotFrame(150);
    expect(frame.snowballs).toBeDefined();
    expect(frame.snowballs?.length).toBe(1);
    expect(frame.snowballs?.[0]?.fromId).toBe('u1');
  });
});
