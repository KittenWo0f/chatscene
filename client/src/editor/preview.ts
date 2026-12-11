import { Application, Container, Graphics } from 'pixi.js';
import { deriveAssetInteraction, type SceneDocument } from '@chatscene/shared';
import { SceneRenderer } from '../scene/renderer.js';
import { uiButton } from '../ui/icons.js';

type ViewportPreset = 'desktop' | 'tablet' | 'mobile';

export async function openScenePreviewModal(doc: SceneDocument, httpBase = ''): Promise<void> {
  const backdrop = document.createElement('div');
  backdrop.className = 'cs-studio-preview-overlay';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');

  const topbar = document.createElement('div');
  topbar.className = 'cs-studio-preview-bar';

  const title = document.createElement('span');
  title.className = 'cs-studio-preview-title';
  title.textContent = `Предпросмотр: ${doc.meta.name}`;

  const presetsWrap = document.createElement('div');
  presetsWrap.className = 'cs-studio-segmented';

  const stageHost = document.createElement('div');
  stageHost.className = 'cs-studio-preview-stage';

  const frame = document.createElement('div');
  frame.className = 'cs-studio-preview-frame is-desktop';
  stageHost.appendChild(frame);

  let preset: ViewportPreset = 'desktop';
  let showZones = false;

  const presetButtons = new Map<ViewportPreset, HTMLButtonElement>();
  const presets: ReadonlyArray<{ id: ViewportPreset; label: string }> = [
    { id: 'desktop', label: 'Десктоп 100%' },
    { id: 'tablet', label: 'Планшет 768×520' },
    { id: 'mobile', label: 'Телефон 390×680' },
  ];

  const zoneGfx = new Graphics();
  zoneGfx.zIndex = 50_000;
  zoneGfx.visible = false;

  const drawZones = (): void => {
    zoneGfx.clear();
    for (const r of doc.navigation.walkable) {
      zoneGfx.rect(r.x, r.y, r.w, r.h).fill({ color: 0x22c55e, alpha: 0.16 }).stroke({ color: 0x4ade80, width: 1.5 });
    }
    for (const r of doc.navigation.obstacles) {
      zoneGfx.rect(r.x, r.y, r.w, r.h).fill({ color: 0xef4444, alpha: 0.22 }).stroke({ color: 0xf87171, width: 1.5 });
    }
    if (doc.navigation.bench) {
      const b = doc.navigation.bench.hitArea;
      zoneGfx.rect(b.x, b.y, b.w, b.h).stroke({ color: 0xfbbf24, width: 1.5 });
      for (const s of doc.navigation.bench.seats) {
        zoneGfx.circle(s.x, s.y, 4).fill(0x38bdf8);
      }
    }
    const groupHidden = new Set(doc.groups.filter((g) => g.hidden).map((g) => g.id));
    for (const a of doc.assets) {
      if (a.hidden || (a.groupId && groupHidden.has(a.groupId))) continue;
      const d = deriveAssetInteraction(a, doc.settings.width, doc.settings.height);
      if (!d) continue;
      if (d.obstacle) {
        zoneGfx.rect(d.obstacle.x, d.obstacle.y, d.obstacle.w, d.obstacle.h).fill({ color: 0xf97316, alpha: 0.2 }).stroke({ color: 0xfb923c, width: 1.4 });
      }
      if (d.kind === 'bench') {
        const b = d.bench.hitArea;
        zoneGfx.rect(b.x, b.y, b.w, b.h).stroke({ color: 0xfbbf24, width: 1.5 });
        for (const s of d.bench.seats) zoneGfx.circle(s.x, s.y, 4).fill(0x38bdf8);
      } else if (d.kind === 'snowman') {
        zoneGfx.circle(d.snowman.x, d.snowman.y, 5).fill(0x22d3ee);
      } else if (d.kind === 'christmasTree') {
        zoneGfx.circle(d.pos.x, d.pos.y, 5).fill(0xfacc15);
      }
    }
    zoneGfx.circle(doc.navigation.entrance.x, doc.navigation.entrance.y, 5).fill(0x22c55e);
    zoneGfx.circle(doc.navigation.exit.x, doc.navigation.exit.y, 5).fill(0xf97316);
  };
  drawZones();

  const applyFrameSize = (): void => {
    frame.classList.remove('is-desktop', 'is-tablet', 'is-mobile');
    frame.classList.add(`is-${preset}`);
    for (const [k, btn] of presetButtons) {
      btn.classList.toggle('is-active', k === preset);
    }
    window.requestAnimationFrame(() => layout());
  };

  for (const p of presets) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cs-studio-seg-btn';
    btn.textContent = p.label;
    btn.onclick = () => {
      preset = p.id;
      applyFrameSize();
    };
    presetButtons.set(p.id, btn);
    presetsWrap.appendChild(btn);
  }

  const zonesBtn = uiButton('Зоны', () => {
    showZones = !showZones;
    zoneGfx.visible = showZones;
    zonesBtn.classList.toggle('cs-btn-primary', showZones);
  }, 'ghost', true);

  let closed = false;
  const app = new Application();
  const world = new Container();
  world.sortableChildren = true;
  world.addChild(zoneGfx);

  let renderer: SceneRenderer | null = null;
  let pointerNorm: { x: number; y: number } | null = null;

  const layout = (): void => {
    if (closed) return;
    app.resize();
    const sw = Math.max(1, app.screen.width);
    const sh = Math.max(1, app.screen.height);
    const scale = Math.min(sw / doc.settings.width, sh / doc.settings.height);
    world.scale.set(scale);
    world.position.set((sw - doc.settings.width * scale) / 2, (sh - doc.settings.height * scale) / 2);
  };

  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', layout);
    ro?.disconnect();
    renderer?.destroy();
    app.destroy(true, { children: true });
    backdrop.remove();
  };

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      cleanup();
    }
  };
  window.addEventListener('keydown', onKey);

  const closeBtn = uiButton('Закрыть предпросмотр', cleanup, 'primary', true);
  topbar.append(title, presetsWrap, zonesBtn, closeBtn);
  backdrop.append(topbar, stageHost);
  document.body.appendChild(backdrop);

  await app.init({
    resizeTo: frame,
    background: 0x0f1218,
    antialias: false,
    autoDensity: true,
    resolution: window.devicePixelRatio || 1,
  });
  if (closed) {
    app.destroy(true, { children: true });
    return;
  }
  app.canvas.style.display = 'block';
  app.canvas.style.width = '100%';
  app.canvas.style.height = '100%';
  frame.appendChild(app.canvas);
  app.stage.addChild(world);

  app.canvas.addEventListener('pointermove', (e) => {
    const r = app.canvas.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      pointerNorm = {
        x: Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1)),
        y: Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1)),
      };
    }
  });
  app.canvas.addEventListener('pointerleave', () => {
    pointerNorm = null;
  });

  renderer = new SceneRenderer(world, httpBase);
  await renderer.applyScene(doc);
  if (closed) return;

  app.ticker.add((t) => {
    renderer?.update(t.deltaMS / 1000, pointerNorm);
  });

  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(layout) : null;
  ro?.observe(frame);
  window.addEventListener('resize', layout);
  applyFrameSize();
}
