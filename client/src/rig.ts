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
  private blinkTimer = 1.2 + Math.random() * 3.0;
  private blinkOpen = true;
  private tintColor = 0xffffff;
  private headBobWorldY = 0;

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
      this.slotLayer.attach(this.beer.root);
      this.root.addChild(this.beer.flightRoot);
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

  getHeadBobY(): number {
    return this.headBobWorldY;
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
      if (s.name === 'armR') {
        this.beer.root.zIndex = idx * 10 + 1;
      }
    });
    this.slotLayer.sortRenderLayerChildren();
  }

  private applySkinSlots(forceBlinkOverride?: boolean): void {
    if (!this.skeleton) return;
    const isHitWince =
      (this.oneShotAnim === 'hit' && this.oneShotTime < 0.26) ||
      (this.oneShotAnim === null && this.baseAnim === 'hit' && (this.baseTime % 0.6) < 0.26);
    const activeAnim = this.oneShotAnim ?? this.baseAnim;
    const action = expressionForAnim(activeAnim);
    const expression: ExpressionPartName | null = action ? `head_${action}` : null;
    const isSleeping = activeAnim === 'sleep';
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

  update(nextBaseAnim: AnimName, rawDt: number, nextEmoteAnim: AnimName | null = null, facingLeft = false): void {
    const skel = this.skeleton;
    if (!skel) return;
    const dt = Math.min(Math.max(rawDt, 0), 0.1);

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
    const activeTime = this.oneShotAnim ? this.oneShotTime : this.baseTime;
    const activeClip = skel.animations[activeAnim] ?? skel.animations.idle;

    const fromAnim = !this.oneShotAnim && this.blendAlpha < 1 ? this.blendFromAnim : null;
    const fromClip = fromAnim ? skel.animations[fromAnim] : undefined;

    const beerArm = this.beer.update(dt);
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

      if (boneDef.name === 'armR' && beerArm !== undefined && (!this.oneShotAnim || this.beer.toasting)) {
        pose = { ...pose, x: boneDef.x, y: boneDef.y, rot: beerArm };
      }
      container.position.set(pose.x, pose.y);
      container.rotation = (pose.rot * Math.PI) / 180;
      if (boneDef.name === 'armR') this.beer.align(container);
      container.scale.set(pose.sx, pose.sy);
    }

    const action = this.skin ? expressionForAnim(activeAnim) : null;
    this.actionEffects.update(action, dt, facingLeft, (origin) => {
      const bone = this.bones.get(origin.bone);
      return bone ? this.root.toLocal(this.effectPoint.set(origin.x, origin.y), bone) : null;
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
      shadow.scale.set(baseSx * s, baseSy * s);
      shadow.alpha = Math.max(0.6, 1 - lift * 0.02);
    }
  }

  /** Выставляет конкретный кадр анимации без накопления dt (для скраббера в редакторе скинов). */
  setPoseAt(anim: AnimName, timeSec: number, opts?: { forceBlink?: boolean; facingLeft?: boolean; actionDt?: number }): void {
    const skel = this.skeleton;
    if (!skel) return;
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
      return bone ? this.root.toLocal(this.effectPoint.set(origin.x, origin.y), bone) : null;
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
