import { describe, expect, it } from 'vitest'
import { createLineReader, pictureRefusedBriefly } from '../../src/main/runner/activity'
import { aiRun, generationWarning, runGenerationWarning, usualTime, waitText } from '../../src/renderer/workspace/runWaitWords'
import type { RunView } from '../../src/shared/runs'

const stageId = 'motion-00000000-0000-0000-0000-000000000000'
function done(minutes: number, day = minutes): RunView {
  const start = day * 86400000
  const startedAt = new Date(start).toISOString()
  return {
    runId: String(day), number: day, target: { root: '', assetId: 'a', stageId }, task: { kind: 'stage' },
    worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } },
    state: 'done', stopping: false, ahead: null, queuedAt: startedAt, startedAt,
    endedAt: new Date(start + minutes * 60000).toISOString(),
    progress: { done: null, total: null, lastLine: '', lastLineAt: null },
    message: null, failure: null, cancelReason: null, decision: 'accepted', baseHash: null, refused: [], lateResultRefused: false
  }
}

describe('AI 대기', () => {
  it('같은 작업에서 가장 최근에 끝난 5건의 중앙값을 쓴다', () => {
    const history = [done(80, 0), done(4), done(1), done(50), done(2), done(3)]
    expect(usualTime(history, 'stage', stageId)).toBe('보통 3분')
    expect(usualTime([done(1), done(3)], 'stage', stageId)).toBe('보통 2분')
    expect(usualTime(history, 'motionPlan', stageId)).toBeNull()
    expect(usualTime(history, 'stage', 'mannequin')).toBeNull()
  })

  it('직접 만든 시트는 후처리 중에도 시간을 표시하고 성공하면 표본에 넣는다', () => {
    const run = done(4)
    run.sheetRunId = run.runId
    expect(aiRun({ ...run, state: 'running' })).toBe(true)
    expect(usualTime([run], 'stage', stageId)).toBe('보통 4분')
  })

  it('성공한 AI 실행이 없으면 경과 시간만 남긴다', () => {
    expect(usualTime([], 'stage', stageId)).toBeNull()
    const run = done(0)
    expect(usualTime([run, { ...done(2), state: 'failed' }, { ...done(3), state: 'canceled' },
      { ...done(4), sheetRunId: 'reuse' }], 'stage', stageId)).toBeNull()
    expect(waitText({ ...run, state: 'running' }, 190000)).toBe('AI 그리는 중 · 3:10')
  })

  it('확인한 횟수가 허용치를 초과한 경우에만 경고한다', () => {
    const run = done(1)
    expect(generationWarning(run)).toBeNull()
    run.progress.generation = { count: 2, limit: 2 }
    expect(generationWarning(run)).toBeNull()
    run.progress.generation.limit = 1
    expect(generationWarning(run)).toBe('규칙 위반 · 그림을 2번 생성함')
  })

  it('Codex의 완료 이벤트에서만 생성 식별자를 읽는다', () => {
    const read = createLineReader('codex')
    const item = { type: 'tool_call', tool: 'image_generation', id: 'image' }
    const ids = (type: string, status: string) => read(JSON.stringify({ type, item: { ...item, status } })).map(e => e.generationId).filter(Boolean)
    expect(ids('item.started', 'in_progress')).toEqual([])
    expect(ids('item.completed', 'failed')).toEqual([])
    expect(ids('item.completed', 'completed')).toEqual(['image'])
    expect(read('image_generation completed').some(e => e.generationId)).toBe(false)
  })

  it('Claude는 지정된 생성 명령과 성공 결과를 연결한다', () => {
    const read = createLineReader('claude', ['gen.sh', '/run', '1'])
    const result = (id: string, command: string, failed: boolean) => {
      const call = { type: 'tool_use', name: 'Bash', id, input: { command } }
      read(JSON.stringify({ type: 'assistant', message: { content: [call] } }))
      const reply = { type: 'tool_result', tool_use_id: id, is_error: failed }
      return read(JSON.stringify({ type: 'user', message: { content: [reply] } })).map(e => e.generationId).filter(Boolean)
    }
    expect(result('a', 'echo gen.sh', false)).toEqual([])
    expect(result('b', '"gen.sh" "/run" 1', true)).toEqual([])
    expect(result('c', '"gen.sh" "/run" 1', false)).toEqual(['c'])
    expect(result('d', 'gen.sh /run 1', false)).toEqual(['d'])
    expect(result('e', 'gen.sh /other 1', false)).toEqual([])
  })
})

it('review-runexit 6: the run line says both a broken picture limit and a count it could not save', () => {
  const run = (progress: Partial<RunView['progress']>) => ({ progress: { done: null, total: null, ...progress } }) as Pick<RunView, 'progress'>
  const unsaved = '그림 생성 3번(요청 1장)을 실행 기록에 저장하지 못해 다시 저장하는 중입니다'
  expect(runGenerationWarning(run({ generation: { count: 2, limit: 1 }, generationUnsaved: unsaved })))
    .toEqual({ violation: true, text: `규칙 위반 · 그림을 2번 생성함 / ${unsaved}` })
  expect(runGenerationWarning(run({ generationUnsaved: unsaved }))).toEqual({ violation: false, text: unsaved })
  expect(runGenerationWarning(run({ generation: { count: 2, limit: 1 } }))).toEqual({ violation: true, text: '규칙 위반 · 그림을 2번 생성함' })
  expect(runGenerationWarning(run({ generation: { count: 1, limit: 1 } }))).toBeNull()
  expect(runGenerationWarning(undefined)).toBeNull()
})

it.each([
  ['Please try again in 806ms.', true], ['Please try again in 1m30s.', true], ['', true],
  ['Please try again in 7h12m.', false], ['Limit reached on requests per day (RPD).', false],
  ['You have hit your weekly usage limit.', false], ['insufficient_quota', false]
])('429 「%s」 잠깐 기다리면 풀리는 거절인지: %s', (message, brief) => {
  expect(pictureRefusedBriefly(`ERROR codex_core::tools::router: error=image generation failed: http 429 Too Many Requests: Some("${message}")`)).toBe(brief)
  expect(pictureRefusedBriefly(`ERROR codex_core: image generation failed: http 500: ${message}`)).toBe(false)
})
