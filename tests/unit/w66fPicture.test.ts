import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { RunResult, RunView } from '../../src/shared/runs'
import type { StageDef, StageView } from '../../src/shared/stages'
import { StageSettingsProvider } from '../../src/renderer/common/StageSettings'
import { StageBody } from '../../src/renderer/stage/StageScreen'

const review = vi.hoisted(() => ({ result: null as RunResult | null, paint: false }))

// The server renderer skips layout effects. Supply measurements for a 24×32 picture at 10× zoom.
vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return {
    ...react,
    useSyncExternalStore<T>(subscribe: (notify: () => void) => () => void, read: () => T, readServer = read) {
      return react.useSyncExternalStore(subscribe, read, readServer)
    },
    useState<T>(initial: T | (() => T)) {
      if (initial && typeof initial === 'object' && 'width' in initial && 'height' in initial && initial.width === 0 && initial.height === 0) {
        return react.useState({ ...initial, width: 304, height: 384 })
      }
      if (review.paint && initial && typeof initial === 'object' && 'kind' in initial && 'painted' in initial) {
        return react.useState({ ...initial, kind: 'painted' })
      }
      return react.useState(initial)
    }
  }
})
vi.mock('../../src/renderer/common/images', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/renderer/common/images')>(),
  useImageSize: (src: string | null) => src ? { width: 24, height: 32 } : null
}))
vi.mock('../../src/renderer/stage/useRunReview', () => ({
  useRunReview: () => ({ result: review.result, error: null, keep: new Map(), picks: [], picksMissing: 0 })
}))
vi.mock('../../src/renderer/stage/useStageChecks', async (importOriginal) => {
  const { useStageChecks } = await importOriginal<typeof import('../../src/renderer/stage/useStageChecks')>()
  return {
    useStageChecks(props: Parameters<typeof useStageChecks>[0]) {
      const checks = useStageChecks(props)
      if (props.cleanup.length && !checks.selected) checks.select('clean:closed')
      return checks
    }
  }
})

const target = { root: '/lib', assetId: 'prop', stageId: '03-clean' }
const def: StageDef = {
  id: target.stageId, label: '정리', branch: 'base', runner: 'script', inputs: [], candidates: false, editable: false, autoNext: null
}
const result: RunResult = {
  runId: 'clean-run', aiHash: 'cleaned', draftHash: 'cleaned', canTakeUnderlay: false, aiCells: [], overlaps: [], mineCount: 0,
  outsidePainted: [], candidateIds: [], edits: [], beforePreview: '/before.png', afterPreview: '/after.png',
  cleaned: { dots: 1, closed: 1, closedInside: 1 },
  cleanedCells: { dots: [{ x: 1, y: 1 }], closed: [{ x: 4, y: 6 }], closedInside: [{ x: 7, y: 9 }] }
}

function renderStage(decision: 'waiting' | 'accepted'): string {
  vi.stubGlobal('localStorage', { getItem: () => null })
  const waiting = decision === 'waiting'
  const stage: StageView = {
    assetId: target.assetId, def, state: 'review', blocked: 0, versions: [],
    draft: waiting ? null : { documentHash: result.draftHash, startedFrom: null, changedCells: 2, preview: result.afterPreview },
    upstream: [], design: null, checks: null, proposals: [], activeRunId: waiting ? result.runId : null, confirmWhy: null, redoWhy: null
  }
  const run: RunView = {
    runId: result.runId, number: 1, target, task: { kind: 'stage' }, worker: { type: 'app', job: 'script', name: '정리' },
    state: 'done', decision, stopping: false, ahead: null, queuedAt: '', startedAt: null, endedAt: null,
    progress: { done: null, total: null, lastLine: '', lastLineAt: null }, message: null, failure: null,
    cancelReason: null, baseHash: null, refused: [], lateResultRefused: false
  }
  const noop = () => {}
  const body = createElement(StageBody, {
    ...target, assetName: '소품', note: null, graph: { kind: 'prop', method: 'pixel', stages: [def] },
    stage, stages: [stage], labels: new Map([[def.id, def.label]]), runs: [run], message: null, busy: false,
    onTodo: noop, onLibrary: noop, onCreateFromRender: noop, onStage: noop, onEditor: noop, onMotions: noop,
    onOpenBody: noop, onGraphChanged: noop, setMessage: noop, setBusy: noop, applyStage: noop
  })
  return renderToStaticMarkup(createElement(StageSettingsProvider, { children: body }))
}

afterEach(() => {
  review.result = null
  review.paint = false
  vi.unstubAllGlobals()
})

it.each([
  { decision: 'waiting', paint: false, picture: '스크립트 결과' },
  { decision: 'accepted', paint: false, picture: '작업본</span>' },
  { decision: 'accepted', paint: true, picture: '작업본 · 칠할 곳을 고르는 중' }
] as const)('정리 그림에 선택한 좌표만 그린다 ($decision, 칠하기 $paint)', ({ decision, paint, picture }) => {
  review.result = result
  review.paint = paint
  const markup = renderStage(decision)
  expect(markup).toContain(picture)
  expect(markup.includes('<canvas class="pic-paint px"')).toBe(paint)
  expect(markup.match(/class="pic-mark pic-mark-strong" style="[^"]+"/g)).toEqual([
    'class="pic-mark pic-mark-strong" style="left:38px;top:58px;width:14px;height:14px"',
    'class="pic-mark pic-mark-strong" style="left:68px;top:88px;width:14px;height:14px"'
  ])
})

it.each([
  { decision: 'waiting', action: '버리기</button>' },
  { decision: 'accepted', action: '다시 요청</h3>' }
] as const)('결과를 읽기 전에도 정리 규칙과 확대 카드 자리를 잡는다 ($decision)', ({ decision, action }) => {
  const before = renderStage(decision)
  expect(before).toMatch(new RegExp(`clean-rules is-placeholder.*zoom-card is-placeholder.*${action}`))
  review.result = result
  const after = renderStage(decision)
  expect(after).toMatch(new RegExp(`class="card clean-rules".*class="card zoom-card".*${action}`))
})
