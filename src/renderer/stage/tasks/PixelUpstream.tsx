import { useState } from 'react'
import type { PixelUpstream } from '../../../shared/characterTasks'
import { wordJosa } from '../../../shared/korean'

/** A new design was confirmed under the 손질 작업본 (view.pixelUpstream, 1차 리뷰 4·5). */
export type PixelUpstreamPick = PixelUpstream

export type PixelUpstreamChoice = 'keep' | 'fresh' | 'previous'

export const UPSTREAM_BEFORE = '지금 손질 작업본 · 앞 디자인에서'
export const UPSTREAM_AFTER = '새 디자인 · 게임 크기로 바꾼 그대로'

/** What 「지금 할 일」 says while the choice is open, and before 처음부터 다시 is sent. */
export function upstreamText(upstream: PixelUpstreamPick, freshAsked: boolean): string {
  const n = upstream.modifiedCells
  const cells = n === null ? '직접 칠한 칸' : `직접 칠한 칸 ${n}개`
  const uncounted = n === null ? ' 몇 칸인지는 세지 못했습니다.' : ''
  if (freshAsked) return `처음부터 다시 하면 ${cells}${wordJosa(cells, '이', '가')} 새 작업본에 남지 않습니다.${uncounted} 그래도 다시 할지 아래 단추로 정합니다.`
  const keep = upstream.keepBlockedWhy
    ? `고친 것 유지는 할 수 없습니다. ${upstream.keepBlockedWhy} 두 그림을 비교해 보고 고릅니다.`
    : '고친 것 유지: 새 디자인 그림 위에 고친 칸을 다시 얹습니다.'
  return `${keep} 처음부터 다시: ${cells}${wordJosa(cells, '을', '를')} 버리고 새로 만듭니다.${uncounted} 이전 판 그대로: 새 디자인을 쓰지 않고 지금 손질을 이어 갑니다. 고르기 전에는 칠하기와 확정이 꺼져 있습니다.`
}

/** 앞 판 선택: three buttons, and 처음부터 다시 asks once before it drops the painted cells. */
export function usePixelUpstream(upstream: PixelUpstreamPick | null, busy: boolean, onChoose: (choice: PixelUpstreamChoice, sourceHash: string) => void): {
  buttons: React.ReactNode
  text: string | null
} {
  const [freshAsked, setFreshAsked] = useState<string | null>(null)
  if (!upstream) return { buttons: null, text: null }
  const asked = freshAsked === upstream.sourceHash
  const choose = (choice: PixelUpstreamChoice): void => {
    setFreshAsked(null)
    onChoose(choice, upstream.sourceHash)
  }
  const buttons = asked ? (
    <>
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => choose('fresh')}>
        {upstream.modifiedCells === null ? '고친 칸 버리고 처음부터 다시' : `고친 ${upstream.modifiedCells}칸 버리고 처음부터 다시`}
      </button>
      <button type="button" className="btn" disabled={busy} onClick={() => setFreshAsked(null)}>그만두기</button>
    </>
  ) : (
    <>
      <button type="button" className="btn btn-primary" disabled={busy || !!upstream.keepBlockedWhy} title={upstream.keepBlockedWhy ?? undefined} onClick={() => choose('keep')}>고친 것 유지하며 다시 만들기</button>
      <button type="button" className="btn" disabled={busy} onClick={() => setFreshAsked(upstream.sourceHash)}>처음부터 다시…</button>
      <button type="button" className="btn" disabled={busy} onClick={() => choose('previous')}>이전 판 그대로</button>
    </>
  )
  return { buttons, text: upstreamText(upstream, asked) }
}
