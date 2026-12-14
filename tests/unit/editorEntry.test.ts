import { describe, expect, it } from 'vitest'
import { pathEditorBack } from '../../src/renderer/effects/pathNav'
import { editorFrom, editorReturnLabel, todoEditorStart, type MotionOrigin, type StageOrigin } from '../../src/renderer/editor/editorEntry'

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

  // W74 wfix-d (W4-05): the editor's way back is named for the screen it opens.
  it('돌아가기 단추 이름이 실제로 돌아가는 화면을 말한다', () => {
    const task = (stageId: string): StageOrigin => ({ kind: 'stage', assetId: 'soldier', stageId, note: null })
    const motion: MotionOrigin = { kind: 'motion', assetId: 'soldier', stageId: 'motion-walk' }
    expect(editorReturnLabel(motion, false)).toBe('동작으로 돌아가기')
    expect(editorReturnLabel(undefined, true)).toBe('동작으로 돌아가기')
    expect(editorReturnLabel(task('06-parts'), false)).toBe('자세 확인으로 돌아가기')
    expect(editorReturnLabel(task('mannequin'), false)).toBe('자세 확인으로 돌아가기')
    expect(editorReturnLabel(task('04-touch'), false)).toBe('픽셀 손질로 돌아가기')
    expect(editorReturnLabel(task('01-design'), false)).toBe('디자인 고르기로 돌아가기')
    expect(editorReturnLabel({ ...task('04-touch'), classic: true }, false)).toBe('단계 화면으로')
    expect(editorReturnLabel(undefined, false)).toBe('단계 화면으로')
  })

  // W74 wfix-d review 3: 「편집기에서 손질」 in a task screen's to-do list opens the editor from that task screen.
  it('일 화면의 할 일에서 연 편집기는 그 일 화면으로 돌아가고 그 이름을 말한다', () => {
    const issueCell = { frameId: 'cut-1', x: 3, y: 5, partId: 'head' }
    const start = todoEditorStart({ kind: 'check', checkKey: 'stray', editor: true, cell: issueCell, frameId: 'cut-1' })
    expect(start).toEqual({ issueCell, frameId: 'cut-1' })
    expect(todoEditorStart({ kind: 'check', checkKey: 'stray', recheck: true })).toBeNull()
    expect(todoEditorStart({ kind: 'status' })).toBeNull()
    const pixel: StageOrigin = { kind: 'stage', assetId: 'soldier', stageId: '04-touch', note: null }
    const editor = editorFrom(pixel, '03-clean', { start: start ?? undefined })
    expect(editor.back).toBe(pixel)
    expect(editorReturnLabel(editor.back, false)).toBe('픽셀 손질로 돌아가기')
  })

  // W74 wfix-d (W1-03): the library tab is the library's own state, so the address can still say 「팔레트」.
  it('경로 탭에서 연 경로 그리기는 닫으면 경로 탭으로 돌아간다', () => {
    const fromPalette = { kind: 'library', tab: 'palettes' } as const
    expect(pathEditorBack(fromPalette, {})).toEqual({ kind: 'library', tab: 'paths' })
    expect(pathEditorBack(fromPalette, { open: { pathId: 'p1', revision: 1 } })).toEqual({ kind: 'library', tab: 'paths' })
    // 새 에셋 만들기의 「선으로 모양 그리기」 has a target and goes back to the form as it was.
    const shape = { use: 'effectShape', target: { kind: 'valueLayer', assetId: null, name: '불꽃' } } as const
    expect(pathEditorBack({ kind: 'library' }, shape)).toEqual({ kind: 'library' })
    const motion: MotionOrigin = { kind: 'motion', assetId: 'soldier', stageId: null }
    expect(pathEditorBack(motion, {})).toBe(motion)
  })
})
