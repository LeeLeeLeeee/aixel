import type { PickOption } from '../../shared/motions'
import { wordJosa } from '../../shared/korean'

/**
 * 2판 2-6: a library motion's card line. It is called 「내 동작」 as everywhere else, and says which character it was
 * made on and when, so two 「걷기」 of 6컷 · 0.66초 can be told apart.
 */
export function libraryCardLine(option: Pick<PickOption, 'version' | 'fromTemplate' | 'confirmedAt' | 'madeFor'>): string {
  const day = option.confirmedAt ? new Date(option.confirmedAt) : null
  const when = day && !Number.isNaN(day.getTime()) ? `${day.getMonth() + 1}월 ${day.getDate()}일` : null
  return [`내 동작 v${option.version}`, option.fromTemplate ? '기본 동작 값' : null, option.madeFor ? `${option.madeFor}에서 만듦` : null, when].filter(Boolean).join(' · ')
}

/** M50 남은 것 (2판): a held item's arm follows the motion's arm swing; said in words, not changed. */
export function heldArmNote(held: string | undefined): string | null {
  if (!held) return null
  return `${held}${wordJosa(held, '을', '를')} 든 팔도 다른 팔처럼 동작의 팔 흔들기대로 흔들립니다. 팔 흔들기를 「없음」으로 하면 두 팔 모두 멈춥니다.`
}
