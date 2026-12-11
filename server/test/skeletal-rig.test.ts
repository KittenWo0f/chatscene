import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MANUAL_ANIMS,
  evaluateSkeletonMatrices,
  expressionForAnim,
  sampleBoneTrack,
  type AnimName,
  type SkeletonData,
  type SkinIndex,
  type SkinManifest,
} from '@chatscene/shared';
import { makeWorld, winter } from './helpers.js';

const SKINS_DIR = resolve(process.cwd(), 'client/public/skins');

function readPngSize(filePath: string): { width: number; height: number } {
  const buf = readFileSync(filePath);
  expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

describe('скелетная математика', () => {
  const skel = JSON.parse(readFileSync(join(SKINS_DIR, 'skeleton.json'), 'utf8')) as SkeletonData;

  it('содержит базовые клипы анимации, кости и слоты', () => {
    const expectedAnims: AnimName[] = [
      'idle',
      'walk',
      'throw',
      'hit',
      'sit',
      ...MANUAL_ANIMS,
    ];
    for (const anim of expectedAnims) {
      expect(skel.animations[anim]?.duration ?? 0, anim).toBeGreaterThan(0);
      const mats = evaluateSkeletonMatrices(skel, anim, 0.15);
      expect(Number.isFinite(mats.head.tx)).toBe(true);
      expect(Number.isFinite(mats.torso.ty)).toBe(true);
    }
    expect(skel.bones.map((b) => b.name)).toContain('hip');
    expect(skel.bones.map((b) => b.name)).toContain('head');
    expect(skel.bones.map((b) => b.name)).toContain('hat');
    expect(skel.slots[0]?.name).toBe('shadow');
    expect(skel.slots.at(-1)?.name).toBe('hat');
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
    const hat = skel.bones.find((bone) => bone.name === 'hat')!;
    const head = mThrow.head;
    expect(hat.y).toBeLessThan(0);
    expect(mThrow.hat.tx).toBeCloseTo(head.tx + head.a * hat.x + head.c * hat.y, 4);
    expect(mThrow.hat.ty).toBeCloseTo(head.ty + head.b * hat.x + head.d * hat.y, 4);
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
      const { width, height } = readPngSize(join(SKINS_DIR, id, m.atlas));
      expect(m.parts.torso).toBeDefined();
      expect(m.parts.head).toBeDefined();
      expect(m.parts.headBlink).toBeDefined();
      const head = m.parts.head!;
      for (const anim of MANUAL_ANIMS) {
        const expression = expressionForAnim(anim);
        if (!expression) throw new Error(`У анимации ${anim} нет выражения лица`);
        expect(m.parts[`head_${expression}`], `${id}.${anim}`).toMatchObject({
          w: head.w, h: head.h, ax: head.ax, ay: head.ay,
        });
      }

      for (const [partName, reg] of Object.entries(m.parts)) {
        expect(reg, `${id}.${partName}`).toBeDefined();
        expect(reg!.x).toBeGreaterThanOrEqual(0);
        expect(reg!.y).toBeGreaterThanOrEqual(0);
        expect(reg!.w).toBeGreaterThan(0);
        expect(reg!.h).toBeGreaterThan(0);
        expect(reg!.x + reg!.w, `${id}.${partName} width`).toBeLessThanOrEqual(width);
        expect(reg!.y + reg!.h, `${id}.${partName} height`).toBeLessThanOrEqual(height);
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
