import { describe, expect, it } from 'vitest'
import { editorFrom, type MotionOrigin, type StageOrigin } from '../../src/renderer/editor/editorEntry'

describe('편집기를 열고 돌아가기', () => {
  it('다른 단계의 편집기를 열어도 자세 확인을 열었던 단계와 할 일을 보존한다', () => {
    const pose: StageOrigin = {
      kind: 'stage', assetId: 'soldier', stageId: '04-touch', note: '자세 확인',
      todoFocus: { kind: 'check', checkKey: 'overlap' }
    }
    const start = { partId: 'hand_r', tool: 'pivot' } as const
    const editor = editorFrom(pose, '06-parts', { method: 'pixel', start })
    expect(editor).toMatchObject({ kind: 'editor', assetId: 'soldier', stageId: '06-parts', start })
    expect(editor.back).toBe(pose)
  })

  it('검사 칸을 넘기고 다시 그릴 컷이 있는 동작 화면으로 돌아간다', () => {
    const motion: MotionOrigin = { kind: 'motion', assetId: 'soldier', stageId: 'motion-walk', frameIds: ['cut-2'] }
    const issueCell = { frameId: 'cut-3', x: 8, y: 13, partId: 'foot_l' }
    const editor = editorFrom(motion, 'motion-walk', { start: { issueCell } })
    expect(editor.start?.issueCell).toBe(issueCell)
    expect(editor.back).toBe(motion)
  })
})
