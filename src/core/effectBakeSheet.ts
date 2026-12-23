import type { EffectJson } from '../shared/kinds'
import type { EffectSendIssue } from '../shared/api'

export function effectSheetSizeIssue(
  { frameWidth, frameHeight }: Pick<EffectJson['sheet'], 'frameWidth' | 'frameHeight'>, referenceHeight?: number | null
): EffectSendIssue | null {
  if (!referenceHeight) return null
  const ratio = Math.max(frameWidth, frameHeight) / referenceHeight
  if (ratio > 0.1 && ratio < 4) return null
  return { level: 'warn', text: `이펙트 크기는 검사 기준 캐릭터 키의 ${Number(ratio.toPrecision(2))}배입니다.` }
}
