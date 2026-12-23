import { describe, expect, it } from 'vitest'
import { todoRows } from '../../src/renderer/stage/todoRows'
import type { CharacterTodosView } from '../../src/shared/characterTodos'
import type { RunView } from '../../src/shared/runs'

describe('M29 동작 직접 설계', () => {
  it('계획 검사로 멈춘 실행의 할 일은 계정이 아니라 계획과 실제 검사 결과를 가리킨다', () => {
    const stageId = 'motion-00000000-0000-4000-8000-000000000000'
    const at = '2026-01-01T00:00:00.000Z'
    const run: RunView = {
      runId: 'run-1', number: 1, target: { root: '/lib', assetId: 'a', stageId }, task: { kind: 'stage' },
      worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }, state: 'failed', stopping: false, ahead: null,
      queuedAt: at, startedAt: at, endedAt: at, progress: { done: null, total: null, lastLine: '', lastLineAt: null },
      message: null, failure: { reason: '실행을 시작하지 못했습니다.', detail: '4번이 1번과 같음. 반복하면 같은 그림이 두 번 나와 멈칫함' },
      cancelReason: null, decision: null, baseHash: null, refused: [], lateResultRefused: false
    }
    const view: CharacterTodosView = { rows: [], stageLabels: { [stageId]: '동작' }, changedAt: {}, poseReviewRuns: [] }
    const [row] = todoRows(view, [run], stageId)
    expect(row.problem).toContain('계획 검사')
    expect(row.problem).toContain('4번이 1번과 같음')
    expect(row.remedy).toContain('계획')
    expect(row.remedy).not.toContain('계정')
    expect(row.focus).toEqual({ kind: 'plan' })

    const redo: RunView = { ...run, task: { kind: 'redo', redo: { kind: 'cuts', frameIds: ['cut-1'], reason: '' } } }
    const [redoRow] = todoRows(view, [redo], stageId)
    expect(redoRow.problem).toContain('계획 검사')
    expect(redoRow.remedy).not.toContain('계정')
    expect(redoRow.focus).toEqual({ kind: 'status' })
  })
})
