import { Container, Matrix, Sprite, Texture } from 'pixi.js';
import {
  sampleBoneTrack,
  type AnimName,
  type BoneDef,
  type BoneTransform,
  type RigBoneName,
  type RigPartName,
  type RigSlotName,
  type SkeletonData,
  type WorldBoneMatrix,
} from '@chatscene/shared';
import type { LoadedSkin } from './skins.js';

const BLEND_DURATION_SEC = 0.09;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Скелетный рендерер персонажа на базе PixiJS.
 * Хранит слоты строго в порядке `skeleton.slots` напрямую внутри `root`,
 * вычисляя мировые аффинные матрицы костей (чтобы порядок отрисовки никогда не нарушался иерархией костей).
 */
export class SkeletalActor {
  readonly root = new Container();

  private readonly boneDefs = new Map<RigBoneName, BoneDef>();
  private readonly bonePoses = new Map<RigBoneName, BoneTransform>();
  private readonly boneMatrices = new Map<RigBoneName, WorldBoneMatrix>();
  private readonly slots = new Map<RigSlotName, Sprite>();
  private readonly tmpMatrix = new Matrix();
  private skeleton: SkeletonData | null = null;
  private skin: LoadedSkin | null = null;

  private baseAnim: AnimName = 'idle';
  private baseTime = Math.random() * 10;
  private blendFromAnim: AnimName | null = null;
  private blendFromTime = 0;
  private blendAlpha = 1;

  private oneShotAnim: AnimName | null = null;
  private oneShotTime = 0;

  private blinkTimer = 1.2 + Math.random() * 3.0;
  private blinkOpen = true;
  private tintColor = 0xffffff;
  private headBobWorldY = 0;

  constructor() {
    this.root.eventMode = 'none';
  }

  setSkeleton(skeleton: SkeletonData): void {
    if (this.skeleton === skeleton) return;
    this.skeleton = skeleton;
    this.boneDefs.clear();
    this.bonePoses.clear();
    this.boneMatrices.clear();
    this.slots.clear();
    this.root.removeChildren().forEach((c) => c.destroy({ children: true }));

    for (const b of skeleton.bones) {
      this.boneDefs.set(b.name, b);
    }

    // Слоты добавляются напрямую в root в строгом порядке наложения снизу вверх.
    for (const s of skeleton.slots) {
      if (!this.boneDefs.has(s.bone)) continue;
      const sprite = new Sprite(Texture.EMPTY);
      sprite.visible = false;
      sprite.eventMode = 'none';
      this.root.addChild(sprite);
      this.slots.set(s.name, sprite);
    }

    this.applyScale();
    this.applySkinSlots();
    this.applyPoseTransforms();
  }

  setSkin(skin: LoadedSkin | null): void {
    if (this.skin === skin) return;
    this.skin = skin;
    this.applyScale();
    this.applySkinSlots();
  }

  setTint(color: number): void {
    if (this.tintColor === color) return;
    this.tintColor = color;
    for (const [slotName, sprite] of this.slots) {
      if (slotName !== 'shadow') sprite.tint = color;
    }
  }

  /** Запускает одноразовую скелетную анимацию (например, `throw`, `hit`, `wave`) поверх основного цикла. */
  playOneShot(anim: AnimName): void {
    if (!this.skeleton?.animations[anim]) return;
    this.oneShotAnim = anim;
    this.oneShotTime = 0;
  }

  getHeadBobY(): number {
    return this.headBobWorldY;
  }

  private applyScale(): void {
    const scale = this.skin?.manifest.rigScale ?? this.skeleton?.rigScale ?? 0.5;
    this.root.scale.set(scale);
  }

  private applySkinSlots(): void {
    if (!this.skeleton) return;
    const isHitWince = this.oneShotAnim === 'hit' && this.oneShotTime < 0.26;
    const showBlink = !this.blinkOpen || isHitWince;

    for (const s of this.skeleton.slots) {
      const sprite = this.slots.get(s.name);
      if (!sprite) continue;
      let partKey: RigPartName = s.part;
      if (s.name === 'head' && showBlink && this.skin?.parts.headBlink) {
        partKey = 'headBlink';
      }
      const tex = this.skin?.parts[partKey];
      const region = this.skin?.manifest.parts[partKey];
      if (tex && region && region.w > 0 && region.h > 0) {
        sprite.texture = tex;
        sprite.anchor.set(region.ax / region.w, region.ay / region.h);
        sprite.tint = s.name === 'shadow' ? 0xffffff : this.tintColor;
        sprite.visible = true;
      } else {
        sprite.texture = Texture.EMPTY;
        sprite.visible = false;
      }
    }
  }

  update(nextBaseAnim: AnimName, rawDt: number): void {
    const skel = this.skeleton;
    if (!skel) return;
    const dt = Math.min(Math.max(rawDt, 0), 0.1);

    if (nextBaseAnim !== this.baseAnim) {
      this.blendFromAnim = this.baseAnim;
      this.blendFromTime = this.baseTime;
      this.blendAlpha = 0;
      this.baseAnim = nextBaseAnim;
      this.baseTime = 0;
    } else {
      this.baseTime += dt;
    }

    if (this.blendAlpha < 1) {
      this.blendAlpha = Math.min(1, this.blendAlpha + dt / BLEND_DURATION_SEC);
      this.blendFromTime += dt;
      if (this.blendAlpha >= 1) this.blendFromAnim = null;
    }

    if (this.oneShotAnim) {
      const clip = skel.animations[this.oneShotAnim];
      this.oneShotTime += dt;
      if (!clip || this.oneShotTime >= clip.duration) {
        this.blendFromAnim = this.oneShotAnim;
        this.blendFromTime = clip ? clip.duration : 0;
        this.blendAlpha = 0;
        this.oneShotAnim = null;
        this.oneShotTime = 0;
      }
    }

    this.blinkTimer -= dt;
    if (this.blinkTimer <= 0) {
      this.blinkOpen = !this.blinkOpen;
      this.blinkTimer = this.blinkOpen ? 2.4 + Math.random() * 2.8 : 0.13;
    }
    this.applySkinSlots();
    this.applyPoseTransforms();
  }

  private applyPoseTransforms(): void {
    const skel = this.skeleton;
    if (!skel) return;

    const activeAnim = this.oneShotAnim ?? this.baseAnim;
    const activeTime = this.oneShotAnim ? this.oneShotTime : this.baseTime;
    const activeClip = skel.animations[activeAnim] ?? skel.animations.idle;

    const fromAnim = !this.oneShotAnim && this.blendAlpha < 1 ? this.blendFromAnim : null;
    const fromClip = fromAnim ? skel.animations[fromAnim] : undefined;

    for (const boneDef of skel.bones) {
      // Снежки анимируют верх тела, не отрывая сидящего персонажа от скамейки.
      const supportBone = boneDef.name === 'hip' || boneDef.name === 'legL' || boneDef.name === 'legR';
      const seatClip = this.baseAnim === 'sit' && supportBone ? skel.animations.sit : undefined;
      const clip = seatClip ?? activeClip;
      let pose: BoneTransform = sampleBoneTrack(boneDef, clip.tracks[boneDef.name], clip, activeTime);
      const enteringSeat = fromAnim === 'walk' || fromAnim === 'idle';
      if (fromClip && (!seatClip || enteringSeat)) {
        const prevPose = sampleBoneTrack(boneDef, fromClip.tracks[boneDef.name], fromClip, this.blendFromTime);
        const w = this.blendAlpha;
        pose = {
          x: lerp(prevPose.x, pose.x, w),
          y: lerp(prevPose.y, pose.y, w),
          rot: lerp(prevPose.rot, pose.rot, w),
          sx: lerp(prevPose.sx, pose.sx, w),
          sy: lerp(prevPose.sy, pose.sy, w),
        };
      }

      this.bonePoses.set(boneDef.name, pose);
      const rad = (pose.rot * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const la = cos * pose.sx;
      const lb = sin * pose.sx;
      const lc = -sin * pose.sy;
      const ld = cos * pose.sy;
      const ltx = pose.x;
      const lty = pose.y;

      const p = boneDef.parent ? this.boneMatrices.get(boneDef.parent) : undefined;
      const mat: WorldBoneMatrix = p
        ? {
            a: p.a * la + p.c * lb,
            b: p.b * la + p.d * lb,
            c: p.a * lc + p.c * ld,
            d: p.b * lc + p.d * ld,
            tx: p.a * ltx + p.c * lty + p.tx,
            ty: p.b * ltx + p.d * lty + p.ty,
          }
        : { a: la, b: lb, c: lc, d: ld, tx: ltx, ty: lty };
      this.boneMatrices.set(boneDef.name, mat);
    }

    const hipPose = this.bonePoses.get('hip');
    const hipBase = this.boneDefs.get('hip');
    const headPose = this.bonePoses.get('head');
    const headBase = this.boneDefs.get('head');
    const scale = this.skin?.manifest.rigScale ?? skel.rigScale ?? 0.5;
    const hipDelta = hipPose && hipBase ? hipPose.y - hipBase.y : 0;
    const headDelta = headPose && headBase ? headPose.y - headBase.y : 0;
    this.headBobWorldY = (hipDelta + headDelta) * scale;

    const shadowLift = Math.max(0, -hipDelta);
    const shadowScale = Math.max(0.76, 1 - shadowLift * 0.018);

    for (const s of skel.slots) {
      const sprite = this.slots.get(s.name);
      const mat = this.boneMatrices.get(s.bone);
      if (!sprite || !mat) continue;

      if (s.name === 'shadow') {
        this.tmpMatrix.set(
          mat.a * shadowScale,
          mat.b * shadowScale,
          mat.c * shadowScale,
          mat.d * shadowScale,
          mat.tx,
          mat.ty,
        );
        sprite.setFromMatrix(this.tmpMatrix);
        sprite.alpha = Math.max(0.6, 1 - shadowLift * 0.02);
      } else {
        this.tmpMatrix.set(mat.a, mat.b, mat.c, mat.d, mat.tx, mat.ty);
        sprite.setFromMatrix(this.tmpMatrix);
      }
    }
  }
}
