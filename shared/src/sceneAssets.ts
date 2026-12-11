export type AssetCategory = 'holiday' | 'nature' | 'street';

export interface AssetPartSpec {
  key: string;
  label: string;
  defaultColor: string;
}

export interface AssetVariantSpec {
  id: string;
  label: string;
}

export type InteractiveBehavior = 'bench' | 'snowman' | 'christmasTree';

export interface BuiltinAssetPreset {
  id: string;
  name: string;
  category: AssetCategory;
  interactive?: InteractiveBehavior;
  width: number;
  height: number;
  variants: readonly AssetVariantSpec[];
  defaultVariant: string;
  parts: readonly AssetPartSpec[];
  description: string;
}

export interface BuiltinBackgroundPreset {
  id: string;
  name: string;
  kind: 'image' | 'gradient' | 'solid';
  src?: string;
  color?: string;
  angle?: number;
  stops?: { offset: number; color: string }[];
}

export const ASSET_CATEGORY_LABELS: Record<AssetCategory, string> = {
  holiday: 'Праздник',
  nature: 'Природа',
  street: 'Улица',
};

export const BUILTIN_ASSET_PRESETS: readonly BuiltinAssetPreset[] = [
  {
    id: 'tree',
    name: 'Ёлка',
    category: 'holiday',
    interactive: 'christmasTree',
    width: 72,
    height: 102,
    defaultVariant: 'decorated',
    variants: [
      { id: 'decorated', label: 'Нарядная' },
      { id: 'snowy', label: 'Заснеженная' },
      { id: 'classic', label: 'Обычная' },
    ],
    parts: [
      { key: 'foliage', label: 'Хвоя', defaultColor: '#1f6f43' },
      { key: 'snow', label: 'Снег', defaultColor: '#e8f4ff' },
      { key: 'trunk', label: 'Ствол', defaultColor: '#5c3c24' },
      { key: 'star', label: 'Звезда', defaultColor: '#ffe67a' },
      { key: 'ornaments', label: 'Игрушки', defaultColor: '#ff5964' },
    ],
    description: 'Интерактивная новогодняя ель с препятствием и гирляндой',
  },
  {
    id: 'snowman',
    name: 'Снеговик',
    category: 'holiday',
    interactive: 'snowman',
    width: 30,
    height: 36,
    defaultVariant: 'scarf',
    variants: [
      { id: 'scarf', label: 'В шарфе и шляпе' },
      { id: 'classic', label: 'Классический' },
    ],
    parts: [
      { key: 'body', label: 'Снег', defaultColor: '#f4f8ff' },
      { key: 'scarf', label: 'Шарф', defaultColor: '#d94848' },
      { key: 'hat', label: 'Шляпа', defaultColor: '#2c3447' },
      { key: 'nose', label: 'Морковка', defaultColor: '#f97316' },
    ],
    description: 'Интерактивный снеговик — реагирует на попадания снежков',
  },
  {
    id: 'sleigh',
    name: 'Сани',
    category: 'holiday',
    width: 68,
    height: 42,
    defaultVariant: 'red',
    variants: [
      { id: 'red', label: 'Праздничные' },
      { id: 'wood', label: 'Деревянные' },
    ],
    parts: [
      { key: 'body', label: 'Корпус', defaultColor: '#b91c1c' },
      { key: 'trim', label: 'Отделка', defaultColor: '#fbbf24' },
      { key: 'runners', label: 'Полозья', defaultColor: '#cbd5e1' },
    ],
    description: 'Декоративные сани для новогодней площади',
  },
  {
    id: 'garland',
    name: 'Гирлянда',
    category: 'holiday',
    width: 110,
    height: 26,
    defaultVariant: 'festive',
    variants: [
      { id: 'festive', label: 'Разноцветная' },
      { id: 'warm', label: 'Тёплая' },
      { id: 'ice', label: 'Ледяная' },
    ],
    parts: [
      { key: 'wire', label: 'Провод', defaultColor: '#1f2937' },
      { key: 'bulb1', label: 'Цвет 1', defaultColor: '#ff5964' },
      { key: 'bulb2', label: 'Цвет 2', defaultColor: '#ffe066' },
      { key: 'bulb3', label: 'Цвет 3', defaultColor: '#4dd2ff' },
    ],
    description: 'Подвесная дуговая гирлянда с лампочками',
  },
  {
    id: 'stall',
    name: 'Ларёк с какао',
    category: 'holiday',
    width: 76,
    height: 66,
    defaultVariant: 'cocoa',
    variants: [
      { id: 'cocoa', label: 'Какао' },
      { id: 'treats', label: 'Сладости' },
    ],
    parts: [
      { key: 'roof', label: 'Тент', defaultColor: '#dc2626' },
      { key: 'stripe', label: 'Полосы', defaultColor: '#f8fafc' },
      { key: 'wood', label: 'Стены', defaultColor: '#7c4a2d' },
      { key: 'accent', label: 'Вывеска', defaultColor: '#fbbf24' },
    ],
    description: 'Ярмарочный киоск с полосатым навесом',
  },
  {
    id: 'candy_cane',
    name: 'Леденец',
    category: 'holiday',
    width: 22,
    height: 44,
    defaultVariant: 'classic',
    variants: [
      { id: 'classic', label: 'Красно-белый' },
      { id: 'mint', label: 'Мятный' },
    ],
    parts: [
      { key: 'base', label: 'Основа', defaultColor: '#f8fafc' },
      { key: 'stripe', label: 'Полосы', defaultColor: '#ef4444' },
    ],
    description: 'Полосатая карамельная трость',
  },
  {
    id: 'gifts',
    name: 'Подарки',
    category: 'holiday',
    width: 40,
    height: 30,
    defaultVariant: 'stack',
    variants: [
      { id: 'stack', label: 'Набор' },
      { id: 'single', label: 'Коробка' },
    ],
    parts: [
      { key: 'box1', label: 'Коробка 1', defaultColor: '#ef4444' },
      { key: 'box2', label: 'Коробка 2', defaultColor: '#3b82f6' },
      { key: 'ribbon', label: 'Лента', defaultColor: '#fde047' },
    ],
    description: 'Стопка праздничных коробок с бантами',
  },
  {
    id: 'pine',
    name: 'Сосна',
    category: 'nature',
    width: 50,
    height: 80,
    defaultVariant: 'snowy',
    variants: [
      { id: 'snowy', label: 'Зимняя' },
      { id: 'green', label: 'Летняя' },
    ],
    parts: [
      { key: 'foliage', label: 'Хвоя', defaultColor: '#1b5e3c' },
      { key: 'snow', label: 'Снег', defaultColor: '#e2f1ff' },
      { key: 'trunk', label: 'Ствол', defaultColor: '#4b3322' },
    ],
    description: 'Стройная хвойная сосна',
  },
  {
    id: 'oak',
    name: 'Дерево',
    category: 'nature',
    width: 66,
    height: 80,
    defaultVariant: 'summer',
    variants: [
      { id: 'summer', label: 'Летнее' },
      { id: 'autumn', label: 'Осеннее' },
    ],
    parts: [
      { key: 'crown', label: 'Крона', defaultColor: '#3b7a3d' },
      { key: 'highlight', label: 'Блик', defaultColor: '#5fa352' },
      { key: 'trunk', label: 'Ствол', defaultColor: '#5c3c24' },
    ],
    description: 'Лиственное парковое дерево',
  },
  {
    id: 'blossom',
    name: 'Сакура',
    category: 'nature',
    width: 64,
    height: 78,
    defaultVariant: 'pink',
    variants: [
      { id: 'pink', label: 'Розовая' },
      { id: 'white', label: 'Белая' },
    ],
    parts: [
      { key: 'crown', label: 'Цветы', defaultColor: '#f472b6' },
      { key: 'highlight', label: 'Свет', defaultColor: '#fbcfe8' },
      { key: 'trunk', label: 'Ствол', defaultColor: '#4c3228' },
    ],
    description: 'Цветущее декоративное дерево',
  },
  {
    id: 'pond',
    name: 'Пруд',
    category: 'nature',
    width: 118,
    height: 56,
    defaultVariant: 'water',
    variants: [
      { id: 'water', label: 'Вода' },
      { id: 'frozen', label: 'Лёд' },
    ],
    parts: [
      { key: 'water', label: 'Поверхность', defaultColor: '#2563eb' },
      { key: 'shore', label: 'Берег', defaultColor: '#64748b' },
      { key: 'ripple', label: 'Блики', defaultColor: '#93c5fd' },
    ],
    description: 'Декоративный водоём или каток',
  },
  {
    id: 'bush',
    name: 'Куст',
    category: 'nature',
    width: 36,
    height: 26,
    defaultVariant: 'green',
    variants: [
      { id: 'green', label: 'Зелёный' },
      { id: 'snowy', label: 'В снегу' },
    ],
    parts: [
      { key: 'foliage', label: 'Листва', defaultColor: '#2d6a4f' },
      { key: 'snow', label: 'Снег', defaultColor: '#e6f2ff' },
    ],
    description: 'Декоративный кустарник',
  },
  {
    id: 'bench',
    name: 'Скамейка',
    category: 'street',
    interactive: 'bench',
    width: 48,
    height: 28,
    defaultVariant: 'wood',
    variants: [
      { id: 'wood', label: 'Обычная' },
      { id: 'snowy', label: 'Заснеженная' },
    ],
    parts: [
      { key: 'wood', label: 'Дерево', defaultColor: '#8b5a2b' },
      { key: 'frame', label: 'Каркас', defaultColor: '#334155' },
      { key: 'snow', label: 'Снег', defaultColor: '#e8f4ff' },
    ],
    description: 'Интерактивная скамейка — персонажи могут на неё садиться',
  },
  {
    id: 'lantern',
    name: 'Фонарь',
    category: 'street',
    width: 24,
    height: 70,
    defaultVariant: 'lit',
    variants: [
      { id: 'lit', label: 'Горит' },
      { id: 'unlit', label: 'Выключен' },
    ],
    parts: [
      { key: 'post', label: 'Столб', defaultColor: '#1e293b' },
      { key: 'glow', label: 'Свет', defaultColor: '#fde68a' },
      { key: 'cap', label: 'Крышка', defaultColor: '#334155' },
    ],
    description: 'Уличный кованый фонарь',
  },
  {
    id: 'snow_lantern',
    name: 'Снежный фонарик',
    category: 'street',
    width: 26,
    height: 30,
    defaultVariant: 'lit',
    variants: [
      { id: 'lit', label: 'Со свечой' },
      { id: 'dim', label: 'Погашен' },
    ],
    parts: [
      { key: 'snow', label: 'Снег', defaultColor: '#e2e8f0' },
      { key: 'glow', label: 'Огонёк', defaultColor: '#fbbf24' },
    ],
    description: 'Небольшой светильник из снежков',
  },
  {
    id: 'fountain',
    name: 'Фонтан',
    category: 'street',
    width: 72,
    height: 56,
    defaultVariant: 'active',
    variants: [
      { id: 'active', label: 'С водой' },
      { id: 'dry', label: 'Каменный' },
    ],
    parts: [
      { key: 'stone', label: 'Камень', defaultColor: '#94a3b8' },
      { key: 'water', label: 'Вода', defaultColor: '#38bdf8' },
      { key: 'foam', label: 'Пена', defaultColor: '#e0f2fe' },
    ],
    description: 'Каменный городской фонтан',
  },
  {
    id: 'mailbox',
    name: 'Почтовый ящик',
    category: 'street',
    width: 24,
    height: 40,
    defaultVariant: 'red',
    variants: [
      { id: 'red', label: 'Красный' },
      { id: 'blue', label: 'Синий' },
    ],
    parts: [
      { key: 'body', label: 'Корпус', defaultColor: '#dc2626' },
      { key: 'post', label: 'Опора', defaultColor: '#334155' },
      { key: 'accent', label: 'Флажок', defaultColor: '#fde047' },
    ],
    description: 'Ящик для писем и пожеланий',
  },
];

export const BUILTIN_ASSET_BY_ID = new Map<string, BuiltinAssetPreset>(
  BUILTIN_ASSET_PRESETS.map((p) => [p.id, p]),
);

export function defaultInteractiveForAsset(kind: 'preset' | 'upload' | 'legacy', assetKey: string): InteractiveBehavior | null {
  if (kind === 'preset') {
    return BUILTIN_ASSET_BY_ID.get(assetKey)?.interactive ?? null;
  }
  if (kind === 'legacy') {
    if (assetKey === 'locations/winter/tree.png') return 'christmasTree';
    if (assetKey === 'locations/winter/snowman.png') return 'snowman';
  }
  return null;
}

export const BUILTIN_BACKGROUNDS: readonly BuiltinBackgroundPreset[] = [
  { id: 'bg-town', name: 'Городская площадь', kind: 'image', src: 'locations/town/bg.png' },
  { id: 'bg-park', name: 'Парк', kind: 'image', src: 'locations/park/bg.png' },
  { id: 'bg-winter', name: 'Новогодняя площадь', kind: 'image', src: 'locations/winter/bg.png' },
  {
    id: 'grad-winter-night',
    name: 'Зимняя ночь',
    kind: 'gradient',
    angle: 180,
    stops: [
      { offset: 0, color: '#0b1528' },
      { offset: 0.52, color: '#1b2e4b' },
      { offset: 1, color: '#cbd5e1' },
    ],
  },
  {
    id: 'grad-sunset',
    name: 'Тёплый закат',
    kind: 'gradient',
    angle: 180,
    stops: [
      { offset: 0, color: '#1e1b4b' },
      { offset: 0.45, color: '#9d174d' },
      { offset: 0.72, color: '#f59e0b' },
      { offset: 1, color: '#334155' },
    ],
  },
  {
    id: 'grad-meadow',
    name: 'Летний парк',
    kind: 'gradient',
    angle: 180,
    stops: [
      { offset: 0, color: '#38bdf8' },
      { offset: 0.45, color: '#bae6fd' },
      { offset: 0.46, color: '#4d7c0f' },
      { offset: 1, color: '#365314' },
    ],
  },
  { id: 'solid-night', name: 'Ночной фон', kind: 'solid', color: '#14161a' },
];
