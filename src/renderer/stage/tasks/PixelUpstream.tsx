import { useState } from 'react'
import type { PixelUpstream } from '../../../shared/characterTasks'

/** A new design was confirmed under the 손질 작업본 (view.pixelUpstream, 1차 리뷰 4·5). */
export type PixelUpstreamPick = PixelUpstream

export type PixelUpstreamChoice = 'keep' | 'fresh' | 'previous'

export const UPSTREAM_BEFORE = '지금 손질 작업본 · 앞 디자인에서'
export const UPSTREAM_AFTER = '새 디자인 · 게임 크기로 바꾼 그대로'

/** What 「지금 할 일」 says while the choice is open, and before 처음부터 다시 is sent. */
export function upstreamText(upstream: PixelUpstreamPick, freshAsked: boolean): string {
  const n = upstream.modifiedCells
  const pixels = n === null ? '직접 칠한 픽셀 수를 세지 못함' : `직접 칠한 픽셀 ${n}개`
  if (freshAsked) return `새 작업본에는 이전 칠이 사라집니다. ${pixels}`
  return [pixels, upstream.keepBlockedWhy ?? '고친 것 유지 · 새 디자인에 기존 칠을 얹음',
    '이전 판 그대로 · 새 디자인 적용 없이 손질 이어가기'].join(' · ')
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
        {upstream.modifiedCells === null ? '고친 픽셀 버리고 처음부터 다시' : `고친 픽셀 ${upstream.modifiedCells}개 버리고 처음부터 다시`}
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
