/**
 * The motion names game-workbench gives a use (대기, 걷기, 공격, 쏘기, 맞기, 쓰러지기). A copy of game-workbench
 * `app/src/shared/motionNames.json` (04082087); the two repositories share no test, so a change there is copied
 * here by hand. game-workbench compares names NFC-normalized, trimmed and case-insensitive (export bundle spec 65).
 */
export const GAME_MOTION_NAMES = {
  idle: ['idle', '대기', '서 있기', '서있기', 'stand'],
  walk: ['walk', '걷기'],
  attack: ['attack', '공격'],
  shoot: ['shoot', '쏘기'],
  hurt: ['hurt', '맞기', '맞음'],
  die: ['die', '쓰러지기', '쓰러짐', 'death']
} as const satisfies Record<string, readonly string[]>

export type GameMotionUse = keyof typeof GAME_MOTION_NAMES

export const normalizeMotionName = (name: string): string => name.normalize('NFC').trim().toLowerCase()

export function isGameMotionName(name: string, use: GameMotionUse): boolean {
  return (GAME_MOTION_NAMES[use] as readonly string[]).includes(normalizeMotionName(name))
}
