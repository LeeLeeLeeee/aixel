import { useState } from 'react'
import type { PixelUpstream } from '../../../shared/characterTasks'
import type { WorkspaceCommand } from '../../workspace/contract'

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
  primary: WorkspaceCommand | null
  secondary: [] | [WorkspaceCommand] | [WorkspaceCommand, WorkspaceCommand]
  text: string | null
} {
  const [freshAsked, setFreshAsked] = useState<string | null>(null)
  if (!upstream) return { buttons: null, primary: null, secondary: [], text: null }
  const asked = freshAsked === upstream.sourceHash
  const choose = (choice: PixelUpstreamChoice): void => {
    setFreshAsked(null)
    onChoose(choice, upstream.sourceHash)
  }
  const command = (id: string, label: string, run: () => void, why?: string | null): WorkspaceCommand =>
    ({ id, label, run, disabledWhy: busy ? '작업 중' : why })
  const primary = asked
    ? command('fresh-confirm', upstream.modifiedCells === null ? '고친 픽셀 버리고 처음부터 다시'
      : `고친 픽셀 ${upstream.modifiedCells}개 버리고 처음부터 다시`, () => choose('fresh'))
    : command('keep', '고친 것 유지하며 다시 만들기', () => choose('keep'), upstream.keepBlockedWhy)
  const secondary: [WorkspaceCommand] | [WorkspaceCommand, WorkspaceCommand] = asked
    ? [command('fresh-cancel', '그만두기', () => setFreshAsked(null))]
    : [command('fresh-ask', '처음부터 다시…', () => setFreshAsked(upstream.sourceHash)),
      command('previous', '이전 판 그대로', () => choose('previous'))]
  const buttons = [primary, ...secondary].map(({ id, label, run, disabledWhy }) =>
    <button key={id} type="button" className={id === primary.id ? 'btn btn-primary' : 'btn'} disabled={!!disabledWhy}
      title={disabledWhy ?? undefined} onClick={run}>{label}</button>)
  return { buttons, primary, secondary, text: upstreamText(upstream, asked) }
}
