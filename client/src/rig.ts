import { Container, Point, RenderLayer, Sprite, Texture } from 'pixi.js';
import {
  expressionForAnim,
  resolveSkinSlotsOrdered,
  sampleBoneTrack,
  type AnimName,
  type BeerView,
  type BoneDef,
  type BoneTransform,
  type ExpressionPartName,
  type RigBoneName,
  type RigPartName,
  type RigSlotName,
  type SkeletonData,
} from '@chatscene/shared';
import { ActionEffects } from './scene/actionEffects.js';
import type { LoadedSkin } from './skins.js';
import { BeerProp } from './scene/beer.js';
import { SwordProp } from './scene/sword.js';

const BLEND_DURATION_SEC = 0.09;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Скелетный рендерер персонажа на базе PixiJS Container-иерархии.
 * Строит дерево костей из `skeleton.json` и навешивает на них модульные части из атласа скина.
 */
export class SkeletalActor {
  readonly root = new Container();

  private readonly boneTree = new Container();
  private readonly slotLayer = new RenderLayer({ sortableChildren: true });
  private readonly actionEffects = new ActionEffects();
  private readonly effectPoint = new Point();
  private readonly bones = new Map<RigBoneName, Container>();
  private readonly boneDefs = new Map<RigBoneName, BoneDef>();
  private readonly slots = new Map<RigSlotName, Sprite>();
  private skeleton: SkeletonData | null = null;
  private skin: LoadedSkin | null = null;

  private baseAnim: AnimName = 'idle';
  private baseTime = Math.random() * 10;
  private seatMode = false;
  private prevSeatMode = false;
  private blendFromAnim: AnimName | null = null;
  private blendFromTime = 0;
  private blendAlpha = 1;

  private oneShotAnim: AnimName | null = null;
  private oneShotTime = 0;

  private readonly beer = new BeerProp();
  private readonly sword = new SwordProp();
  private blinkTimer = 1.2 + Math.random() * 3.0;
  private blinkOpen = true;
  private tintColor = 0xffffff;
  private headBobWorldY = 0;
  private ko = false;
  private lying = false;
  private koBlend = 0;
  private koTime = 0;

  constructor() {
    this.root.eventMode = 'none';
    this.root.addChild(this.boneTree, this.slotLayer, this.actionEffects.root);
  }

  setSkeleton(skeleton: SkeletonData): void {
    if (this.skeleton === skeleton) return;
    this.skeleton = skeleton;
    this.bones.clear();
    this.boneDefs.clear();
    this.slots.clear();
    this.slotLayer.detachAll();
    this.beer.root.removeFromParent();
    this.sword.root.removeFromParent();
    this.sword.slashRoot.removeFromParent();
    this.boneTree.removeChildren().forEach((c) => c.destroy({ children: true }));

    for (const b of skeleton.bones) {
      const container = new Container();
      container.position.set(b.x, b.y);
      container.rotation = ((b.rot ?? 0) * Math.PI) / 180;
      container.scale.set(b.sx ?? 1, b.sy ?? 1);
      this.bones.set(b.name, container);
      this.boneDefs.set(b.name, b);

      const parent = b.parent ? this.bones.get(b.parent) : undefined;
      if (parent) parent.addChild(container);
      else this.boneTree.addChild(container);
    }

    // Кости наследуют трансформации, а слой рисует части в порядке slots.
    for (const s of skeleton.slots) {
      const bone = this.bones.get(s.bone);
      if (!bone) continue;
      const sprite = new Sprite(Texture.EMPTY);
      sprite.visible = false;
      sprite.eventMode = 'none';
      bone.addChild(sprite);
      this.slotLayer.attach(sprite);
      this.slots.set(s.name, sprite);
    }

    const hand = this.bones.get('armR');
    if (hand) {
      hand.addChild(this.beer.root);
      hand.addChild(this.sword.root);
      this.slotLayer.attach(this.beer.root);
      this.slotLayer.attach(this.sword.root);
      this.root.addChild(this.beer.flightRoot);
      this.root.addChild(this.sword.slashRoot);
    }
    this.applyScale();
    this.applySlotOrder();
    this.applySkinSlots();
  }

  setSkin(skin: LoadedSkin | null): void {
    if (this.skin === skin) return;
    this.skin = skin;
    this.applyScale();
    this.applySlotOrder();
    this.applySkinSlots();
  }

  setBeer(beer: BeerView | undefined): void {
    this.beer.sync(beer);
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

  /** Проигрывает взмах мечом модератора. */
  playSwordSlash(): void {
    this.sword.playSlash();
  }

  isSwingingSword(): boolean {
    return this.sword.isSwinging;
  }

  getHeadBobY(): number {
    return this.headBobWorldY;
  }

  getKoBlend(): number {
    return this.lying ? 1 - (1 - this.koBlend) * (1 - this.koBlend) : this.koBlend;
  }

  private applyScale(): void {
    const scale = this.skin?.manifest.rigScale ?? this.skeleton?.rigScale ?? 0.5;
    this.root.scale.set(scale);
  }

  private applySlotOrder(): void {
    if (!this.skeleton) return;
    const ordered = resolveSkinSlotsOrdered(this.skeleton.slots, this.skin?.manifest.slotOrder);
    ordered.forEach((s, idx) => {
      const sprite = this.slots.get(s.name);
      if (sprite) sprite.zIndex = idx * 10;
    });
    // Кружка и меч должны быть поверх головы и аксессуаров, иначе во время действия они уходят за голову.
    this.beer.root.zIndex = ordered.length * 10;
    this.sword.root.zIndex = ordered.length * 10 + 1;
    this.slotLayer.sortRenderLayerChildren();
  }

  private applySkinSlots(forceBlinkOverride?: boolean): void {
    if (!this.skeleton) return;
    const isHitWince =
      !this.ko &&
      ((this.oneShotAnim === 'hit' && this.oneShotTime < 0.26) ||
        (this.oneShotAnim === null && this.baseAnim === 'hit' && (this.baseTime % 0.6) < 0.26));
    const activeAnim = this.oneShotAnim ?? this.baseAnim;
    const action = this.ko ? 'sleep' : expressionForAnim(activeAnim);
    const expression: ExpressionPartName | null = action ? `head_${action}` : null;
    const isSleeping = this.ko || activeAnim === 'sleep' || activeAnim === 'sleepLie';
    const showBlink = forceBlinkOverride ?? (!this.blinkOpen || isHitWince || isSleeping);

    for (const s of this.skeleton.slots) {
      const sprite = this.slots.get(s.name);
      if (!sprite) continue;
      let partKey: RigPartName = s.part;
      if (s.name === 'head') {
        if (expression && this.skin?.parts[expression]) partKey = expression;
        else if (showBlink && this.skin?.parts.headBlink) partKey = 'headBlink';
      }
      const tex = this.skin?.parts[partKey];
      const region = this.skin?.manifest.parts[partKey];
      if (tex && region && region.w > 0 && region.h > 0) {
        sprite.texture = tex;
        sprite.anchor.set(region.ax / region.w, region.ay / region.h);
        sprite.scale.set(region.sx ?? 1, region.sy ?? 1);
        sprite.tint = s.name === 'shadow' ? 0xffffff : this.tintColor;
        sprite.visible = true;
      } else {
        sprite.texture = Texture.EMPTY;
        sprite.scale.set(1, 1);
        sprite.visible = false;
      }
    }
  }

  update(nextBaseAnim: AnimName, rawDt: number, nextEmoteAnim: AnimName | null = null, facingLeft = false, isKo = false): void {
    const skel = this.skeleton;
    if (!skel) return;
    const dt = Math.min(Math.max(rawDt, 0), 0.1);

    if (isKo && !this.ko) {
      this.oneShotAnim = null;
      this.oneShotTime = 0;
    }
    this.ko = isKo;

    const isSeated = nextBaseAnim === 'sit';
    const targetAnim: AnimName = isSeated && nextEmoteAnim ? nextEmoteAnim : nextBaseAnim;
    if (targetAnim !== this.baseAnim || isSeated !== this.seatMode) {
      this.prevSeatMode = this.seatMode;
      this.seatMode = isSeated;
      this.blendFromAnim = this.baseAnim;
      this.blendFromTime = this.baseTime;
      this.blendAlpha = 0;
      this.baseAnim = targetAnim;
      this.baseTime = 0;
    } else {
      this.baseTime += dt;
    }

    if (this.blendAlpha < 1) {
      this.blendAlpha = Math.min(1, this.blendAlpha + dt / BLEND_DURATION_SEC);
      this.blendFromTime += dt;
      if (this.blendAlpha >= 1) {
        this.blendFromAnim = null;
        this.prevSeatMode = this.seatMode;
      }
    }

    if (this.oneShotAnim) {
      const clip = skel.animations[this.oneShotAnim];
      this.oneShotTime += dt;
      if (!clip || this.oneShotTime >= clip.duration) {
        this.prevSeatMode = this.seatMode;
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

    const activeAnim = this.oneShotAnim ?? this.baseAnim;
    const isLying = isKo || ((!this.oneShotAnim || this.oneShotAnim === 'hit') && targetAnim === 'sleepLie');
    this.lying = isLying;
    if (isLying) {
      this.koBlend = Math.min(1, this.koBlend + dt / 0.24);
      this.koTime += dt;
    } else if (this.koBlend > 0) {
      this.koBlend = Math.max(0, this.koBlend - dt / 0.22);
      if (this.koBlend === 0) this.koTime = 0;
    }

    const activeTime = this.oneShotAnim ? this.oneShotTime : this.baseTime;
    const resolvedAnim = activeAnim === 'sleepLie' ? 'idle' : activeAnim;
    const activeClip = skel.animations[resolvedAnim] ?? skel.animations.idle;

    const fromAnim = !this.oneShotAnim && this.blendAlpha < 1 ? this.blendFromAnim : null;
    const resolvedFromAnim = fromAnim === 'sleepLie' ? 'idle' : fromAnim;
    const fromClip = resolvedFromAnim ? skel.animations[resolvedFromAnim] : undefined;

    const beerArm = this.beer.update(dt);
    const swordArm = this.sword.update(dt);
    const koWeight = this.getKoBlend();
    const breath = Math.sin(this.koTime * 2.1);

    for (const boneDef of skel.bones) {
      const container = this.bones.get(boneDef.name);
      if (!container) continue;

      // Снежки и эмоуты на скамейке анимируют верх тела, не отрывая сидящего персонажа от скамейки.
      const supportBone = boneDef.name === 'hip' || boneDef.name === 'legL' || boneDef.name === 'legR';
      const seatClip = this.seatMode && supportBone ? skel.animations.sit : undefined;
      const clip = seatClip ?? activeClip;
      let pose: BoneTransform = sampleBoneTrack(boneDef, clip.tracks[boneDef.name], clip, activeTime);
      const enteringSeat = this.seatMode && !this.prevSeatMode;
      const leavingSeat = !this.seatMode && this.prevSeatMode;
      const prevClip = leavingSeat && supportBone && skel.animations.sit ? skel.animations.sit : fromClip;
      if (prevClip && (!seatClip || enteringSeat)) {
        const prevPose = sampleBoneTrack(boneDef, prevClip.tracks[boneDef.name], prevClip, this.blendFromTime);
        const w = this.blendAlpha;
        pose = {
          x: lerp(prevPose.x, pose.x, w),
          y: lerp(prevPose.y, pose.y, w),
          rot: lerp(prevPose.rot, pose.rot, w),
          sx: lerp(prevPose.sx, pose.sx, w),
          sy: lerp(prevPose.sy, pose.sy, w),
        };
      }

      if (boneDef.name === 'armR') {
        if (swordArm !== undefined) {
          pose = { ...pose, x: boneDef.x, y: boneDef.y, rot: swordArm };
        } else if (beerArm !== undefined && (!this.oneShotAnim || this.beer.toasting)) {
          pose = { ...pose, x: boneDef.x, y: boneDef.y, rot: beerArm };
        }
      }

      if (koWeight > 0) {
        const koPose = this.sampleKoPose(boneDef, breath);
        pose = {
          x: lerp(pose.x, koPose.x, koWeight),
          y: lerp(pose.y, koPose.y, koWeight),
          rot: lerp(pose.rot, koPose.rot, koWeight),
          sx: lerp(pose.sx, koPose.sx, koWeight),
          sy: lerp(pose.sy, koPose.sy, koWeight),
        };
      }

      container.position.set(pose.x, pose.y);
      container.rotation = (pose.rot * Math.PI) / 180;
      if (boneDef.name === 'armR') this.beer.align(container);
      container.scale.set(pose.sx, pose.sy);
    }

    const action = this.ko ? 'sleep' : this.skin ? expressionForAnim(activeAnim) : null;
    this.actionEffects.update(action, dt, facingLeft, (origin) => {
      const bone = this.bones.get(origin.bone);
      if (!bone) return null;
      if (this.lying || activeAnim === 'sleepLie') {
        const p = this.root.toLocal(this.effectPoint.set(0, 0), bone);
        return { x: p.x + 2, y: p.y - 12 };
      }
      return this.root.toLocal(this.effectPoint.set(origin.x, origin.y), bone);
    });

    const hipContainer = this.bones.get('hip');
    const hipBase = this.boneDefs.get('hip');
    const headContainer = this.bones.get('head');
    const headBase = this.boneDefs.get('head');
    const scale = this.skin?.manifest.rigScale ?? skel.rigScale ?? 0.5;
    const hipDelta = hipContainer && hipBase ? hipContainer.y - hipBase.y : 0;
    const headDelta = headContainer && headBase ? headContainer.y - headBase.y : 0;
    this.headBobWorldY = (hipDelta + headDelta) * scale;

    const shadow = this.slots.get('shadow');
    if (shadow && shadow.visible) {
      const shadowRegion = this.skin?.manifest.parts.shadow;
      const baseSx = shadowRegion?.sx ?? 1;
      const baseSy = shadowRegion?.sy ?? 1;
      const lift = Math.max(0, -hipDelta);
      const s = Math.max(0.76, 1 - lift * 0.018);
      shadow.scale.set(baseSx * s * (1 + 0.45 * koWeight), baseSy * s * (1 - 0.1 * koWeight));
      shadow.alpha = Math.max(0.6, 1 - lift * 0.02);
    }
  }

  private sampleKoPose(boneDef: BoneDef, breath: number): BoneTransform {
    const base: BoneTransform = {
      x: boneDef.x,
      y: boneDef.y,
      rot: boneDef.rot ?? 0,
      sx: boneDef.sx ?? 1,
      sy: boneDef.sy ?? 1,
    };
    switch (boneDef.name) {
      case 'hip':
        return { ...base, x: boneDef.x + 4, y: boneDef.y + 11.5, rot: -86 };
      case 'torso':
        return { ...base, rot: 2 * breath, sx: 1 + 0.02 * breath, sy: 0.98 - 0.02 * breath };
      case 'head':
        return { ...base, y: boneDef.y + 0.5, rot: -4 + 3 * breath };
      case 'armL':
        return { ...base, rot: 28 + 4 * breath };
      case 'armR':
        return { ...base, rot: -22 - 4 * breath };
      case 'legL':
        return { ...base, rot: -8 };
      case 'legR':
        return { ...base, rot: 10 };
      case 'backAcc':
        return { ...base, rot: 6 };
      default:
        return base;
    }
  }

  /** Выставляет конкретный кадр анимации без накопления dt (для скраббера в редакторе скинов). */
  setPoseAt(anim: AnimName, timeSec: number, opts?: { forceBlink?: boolean; facingLeft?: boolean; actionDt?: number }): void {
    const skel = this.skeleton;
    if (!skel) return;
    this.ko = false;
    this.lying = anim === 'sleepLie';
    this.koBlend = this.lying ? 1 : 0;
    this.oneShotAnim = null;
    this.blendFromAnim = null;
    this.blendAlpha = 1;
    this.seatMode = anim === 'sit';
    this.baseAnim = anim;
    this.baseTime = timeSec;
    this.applySkinSlots(opts?.forceBlink);

    const clip = skel.animations[anim] ?? skel.animations.idle;
    for (const boneDef of skel.bones) {
      const container = this.bones.get(boneDef.name);
      if (!container) continue;
      const pose = sampleBoneTrack(boneDef, clip.tracks[boneDef.name], clip, timeSec);
      container.position.set(pose.x, pose.y);
      container.rotation = (pose.rot * Math.PI) / 180;
      container.scale.set(pose.sx, pose.sy);
    }

    const action = this.skin ? expressionForAnim(anim) : null;
    this.actionEffects.update(action, opts?.actionDt ?? 0, Boolean(opts?.facingLeft), (origin) => {
      const bone = this.bones.get(origin.bone);
      if (!bone) return null;
      if (anim === 'sleepLie') {
        const p = this.root.toLocal(this.effectPoint.set(0, 0), bone);
        return { x: p.x + 2, y: p.y - 12 };
      }
      return this.root.toLocal(this.effectPoint.set(origin.x, origin.y), bone);
    });

    const hipContainer = this.bones.get('hip');
    const hipBase = this.boneDefs.get('hip');
    const headContainer = this.bones.get('head');
    const headBase = this.boneDefs.get('head');
    const scale = this.skin?.manifest.rigScale ?? skel.rigScale ?? 0.5;
    const hipDelta = hipContainer && hipBase ? hipContainer.y - hipBase.y : 0;
    const headDelta = headContainer && headBase ? headContainer.y - headBase.y : 0;
    this.headBobWorldY = (hipDelta + headDelta) * scale;
  }
}
