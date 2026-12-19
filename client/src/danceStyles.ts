import type { ManualAnimName } from '@chatscene/shared';

export const DANCE_MENU_ITEMS = [
  { anim: 'danceShuffle', emoji: '👟', label: 'Shuffle' },
  { anim: 'danceDisco', emoji: '🪩', label: 'Disco Point' },
  { anim: 'danceRobot', emoji: '🤖', label: 'The Robot' },
  { anim: 'danceGabber', emoji: '⚡', label: 'Hakken' },
  { anim: 'danceDnb', emoji: '🎧', label: 'DnB Step' },
  { anim: 'danceTecktonik', emoji: '🔀', label: 'Electro Dance' },
  { anim: 'danceMilkman', emoji: '🥛', label: 'Milkman' },
] as const satisfies readonly { anim: ManualAnimName; emoji: string; label: string }[];
