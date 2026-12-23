import type { CanvasSize } from './pixelSize'

/** W154 D2: 역할마다 게임 화면 높이에서 차지하는 몫. 새 캐릭터의 키를 제안할 때만 쓰고 저장하지 않습니다. */
export const CHARACTER_ROLES = {
  hero: { label: '주인공', share: 0.23, from: 0.12, to: 0.3 },
  enemy: { label: '보통 적', share: 0.2, from: 0.05, to: 0.28 },
  big: { label: '큰 적', share: 0.36, from: 0.25, to: 0.45 },
  boss: { label: '보스', share: 0.65, from: 0.42, to: 0.9 }
} as const
export type CharacterRole = keyof typeof CHARACTER_ROLES
export const ROLE_IDS = Object.keys(CHARACTER_ROLES) as CharacterRole[]

/** W195: 높이 540부터는 세상이 넓게 보이도록 몫을 줄입니다(주인공 16%). 더 낮은 화면의 게임은 있던 캐릭터와 크기가 맞게 그대로 둡니다. */
export function roleShare(role: CharacterRole, screenHeight: number): { share: number; from: number; to: number } {
  const { share, from, to } = CHARACTER_ROLES[role], fit = screenHeight >= 540 ? 0.7 : 1
  return { share: share * fit, from: from * fit, to: to * fit }
}

export const roleHeight = (role: CharacterRole, screenHeight: number): number => Math.max(8, Math.round(screenHeight * roleShare(role, screenHeight).share))

/** 키 1을 기준으로 한 몸의 범위. `up`은 바닥에서 팔이나 무기 끝까지, `wide`는 가장 넓을 때의 폭입니다. */
export interface BodyReach {
  up: number
  wide: number
  /** 모형의 팔이나 날개를 들어 잰 값. 아니면 어림한 값입니다. */
  measured: boolean
}
/** 팔을 들어 볼 모형이 없을 때 머리 위로 남기는 몫. */
export const GUESSED_UP = 1.3

// 픽셀 처리(picture_pixels.render)는 바닥에 한 칸, 양옆에 한 칸씩 비웁니다.
const spare = (height: number, board: CanvasSize, reach: BodyReach): { up: number; wide: number } =>
  ({ up: board.height - 1 - Math.round(height * reach.up), wide: board.width - 2 - Math.round(height * reach.wide) })

/** 이 캔버스에서 잘릴 칸 수. 잘리지 않으면 null입니다. */
export function reachCut(height: number, board: CanvasSize, reach: BodyReach): { up: number; wide: number } | null {
  const left = spare(height, board, reach)
  return left.up >= 0 && left.wide >= 0 ? null : { up: Math.max(0, -left.up), wide: Math.max(0, -left.wide) }
}

export function reachCutWords(height: number, board: CanvasSize, reach: BodyReach): string | null {
  const cut = reachCut(height, board, reach)
  if (!cut) return null
  const parts = [...(cut.up ? [`위로 ${cut.up}칸`] : []), ...(cut.wide ? [`옆으로 ${cut.wide}칸`] : [])].join(', ')
  return `${reach.measured ? '팔이나 무기를 뻗으면' : '동작에 따라'} ${parts} 잘릴 수 있음`
}

/** 끝까지 들어가는 가장 작은 캔버스(8의 배수). 512px를 넘지 않습니다. */
export function boardForReach(height: number, reach: BodyReach): CanvasSize {
  const step = (n: number): number => Math.min(512, Math.max(8, Math.ceil(n / 8) * 8))
  return { width: step(Math.round(height * reach.wide) + 2), height: step(Math.max(height + 2, Math.round(height * reach.up) + 1)) }
}
