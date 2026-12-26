/**
 * W231 역할별 레이어: 컷 그림의 칸마다 번쩍임, 연기, 파편, 몸통 가운데 하나를 정합니다. 화면의 미리보기와 새 이펙트를
 * 만드는 쪽이 같은 함수를 씁니다. 그림은 바꾸지 않습니다.
 */

/** 새 이펙트의 레이어 순서(앞부터). 연기는 캐릭터 뒤입니다. */
export const EFFECT_ROLES = ['flash', 'shard', 'body', 'smoke'] as const
export type EffectRole = (typeof EFFECT_ROLES)[number]
export const EFFECT_ROLE_LABELS: Readonly<Record<EffectRole, string>> = { flash: '번쩍임', shard: '파편', body: '몸통', smoke: '연기' }

export interface RoleRules {
  /** 밝기(0–255)가 이 값 이상이면 번쩍임. */
  flash: number
  /** 가장 센 색과 가장 약한 색의 차이가 이 값보다 작으면 연기. */
  smoke: number
  /** 이어진 칸이 이 수보다 적은 덩어리면 파편. */
  shard: number
}
export const DEFAULT_ROLE_RULES: RoleRules = { flash: 220, smoke: 28, shard: 60 }
export const ROLE_RULE_LIMITS: Readonly<Record<keyof RoleRules, { min: number; max: number }>> = {
  flash: { min: 0, max: 256 }, smoke: { min: 0, max: 256 }, shard: { min: 0, max: 400 }
}

interface Picture { width: number; height: number; data: ArrayLike<number> }

/**
 * 칸마다 `EFFECT_ROLES`의 번호, 빈 칸은 -1. 밝은 칸을 먼저 번쩍임으로, 남은 무채색을 연기로 정합니다. 연기를 뺀 나머지가
 * 작은 덩어리로 떨어져 있으면 밝은 칸까지 통째로 파편입니다(8방향으로 이어진 칸을 셉니다).
 */
export function effectRoles({ width, height, data }: Picture, rules: RoleRules): Int8Array {
  const [flash, shard, body, smoke] = EFFECT_ROLES.map((_, i) => i)
  const roles = new Int8Array(width * height).fill(-1)
  for (let i = 0; i < roles.length; i++) {
    if (!data[i * 4 + 3]) continue
    const [r, g, b] = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]]
    if (0.299 * r + 0.587 * g + 0.114 * b >= rules.flash) roles[i] = flash
    else roles[i] = Math.max(r, g, b) - Math.min(r, g, b) < rules.smoke ? smoke : body
  }
  const seen = new Uint8Array(roles.length)
  for (let start = 0; start < roles.length; start++) {
    if (seen[start] || roles[start] < 0 || roles[start] === smoke) continue
    const piece = [start]
    seen[start] = 1
    for (let at = 0; at < piece.length; at++) {
      const x = piece[at] % width
      const y = Math.floor(piece[at] / width)
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          const next = ny * width + nx
          if (seen[next] || roles[next] < 0 || roles[next] === smoke) continue
          seen[next] = 1
          piece.push(next)
        }
      }
    }
    if (piece.length < rules.shard) for (const i of piece) roles[i] = shard
  }
  return roles
}
