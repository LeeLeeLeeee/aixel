import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanCellSpans, type RunResult, type RunView } from '../../src/shared/runs'
import type { StageDef, StageView } from '../../src/shared/stages'
import { StageSettingsProvider } from '../../src/renderer/common/StageSettings'
import { drawCellMarks, type CompareMode } from '../../src/renderer/stage/Picture'
import { StageBody } from '../../src/renderer/stage/StageScreen'

const review = vi.hoisted(() => ({
  result: null as RunResult | null, paint: false, size: null as number | null, rule: 'closed',
  mode: 'wipe' as CompareMode, wipePosition: 50, box: { width: 304, height: 384 }
}))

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
        return react.useState({ ...initial, ...review.box })
      }
      if (review.paint && initial && typeof initial === 'object' && 'kind' in initial && 'painted' in initial) {
        return react.useState({ ...initial, kind: 'painted' })
      }
      if (initial === 'wipe') return react.useState(review.mode as T)
      if (initial === 50) return react.useState(review.wipePosition as T)
      return react.useState(initial)
    }
  }
})
vi.mock('../../src/renderer/common/images', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/renderer/common/images')>(),
  useImageSize: (src: string | null) => src ? { width: review.size ?? 24, height: review.size ?? 32 } : null
}))
vi.mock('../../src/renderer/stage/useRunReview', () => ({
  useRunReview: () => ({ result: review.result, error: null, keep: new Map(), picks: [], picksMissing: 0 })
}))
vi.mock('../../src/renderer/stage/useStageChecks', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/renderer/stage/useStageChecks')>()
  const { useStageChecks } = original
  return {
    ...original,
    useStageChecks(props: Parameters<typeof useStageChecks>[0]) {
      const checks = useStageChecks(props)
      if (props.cleanup.length && !checks.selected) checks.select(`clean:${review.rule}`)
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

function renderStage(outcome: 'waiting' | 'accepted' | 'failed' | 'canceled'): string {
  vi.stubGlobal('localStorage', { getItem: () => null })
  const waiting = outcome === 'waiting'
  const stopped = outcome === 'failed' || outcome === 'canceled'
  const step: StageDef = stopped ? { ...def, id: '01-design', label: '디자인', runner: 'ai', candidates: true } : def
  const stageTarget = { ...target, stageId: step.id }
  const stage: StageView = {
    assetId: target.assetId, def: step, state: stopped ? 'empty' : 'review', blocked: 0, versions: [],
    draft: outcome === 'accepted' ? { documentHash: result.draftHash, startedFrom: null, changedCells: 2, preview: result.afterPreview } : null,
    upstream: [], design: null, checks: null, proposals: [], activeRunId: waiting ? result.runId : null, confirmWhy: null, redoWhy: null
  }
  const run: RunView = {
    runId: result.runId, number: 1, target: stageTarget, task: { kind: 'stage' },
    worker: stopped ? { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } } : { type: 'app', job: 'script', name: '정리' },
    state: stopped ? outcome : 'done', decision: stopped ? null : outcome, stopping: false, ahead: null, queuedAt: '', startedAt: null, endedAt: null,
    progress: { done: null, total: null, lastLine: '', lastLineAt: null }, message: null, failure: null,
    cancelReason: null, baseHash: null, refused: [], lateResultRefused: false
  }
  const noop = () => {}
  const body = createElement(StageBody, {
    ...stageTarget, assetName: '소품', note: null, graph: { kind: 'prop', method: 'pixel', stages: [step] },
    stage, stages: [stage], labels: new Map([[step.id, step.label]]), runs: [run], message: null, busy: false,
    propPreview: null, continueProp: noop, continuingMaterial: false, onMaterialStep: noop, onTodo: noop, onLibrary: noop, onCreateFromRender: noop, onStage: noop, onEditor: noop, onMotions: noop,
    onOpenBody: noop, onGraphChanged: noop, setMessage: noop, setBusy: noop, applyStage: noop
  })
  return renderToStaticMarkup(createElement(StageSettingsProvider, { children: body }))
}

it.each(['failed', 'canceled'] as const)('첫 디자인 실행이 %s이면 단계 띠와 제목이 둘 다 막힘을 표시한다', (outcome) => {
  expect(renderStage(outcome).match(/<span class="chip chip-blocked">막힘<\/span>/g) ?? []).toHaveLength(2)
})

afterEach(() => {
  review.result = null
  review.paint = false
  review.size = null
  review.rule = 'closed'
  review.mode = 'wipe'
  review.wipePosition = 50
  review.box = { width: 304, height: 384 }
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
  expect(markup).toContain('<canvas class="pic-cell-marks px" width="240" height="320"')
  expect(markup).toContain('style="left:38px;top:76px">외곽선 틈 메움')
})

it.each([
  { mode: 'wipe', wipePosition: 27, zoom: 10 },
  { mode: 'wipe', wipePosition: 73, zoom: 5 },
  { mode: 'split', wipePosition: 50, zoom: 5 },
  { mode: 'overlay', wipePosition: 50, zoom: 10 }
] as const)('비교 화면에서 표시 층은 결과 그림과 같은 자리에 놓인다 ($mode, $wipePosition%, $zoom 배)', ({ mode, wipePosition, zoom }) => {
  review.result = { ...result, cleaned: { closed: 2 }, cleanedCells: { closed: '4,6,2' } }
  review.mode = mode
  review.wipePosition = wipePosition
  review.box = { width: 24 * zoom + 64, height: 32 * zoom + 64 }
  const markup = renderStage('waiting')
  const frame = `class="pic-frame" style="width:${24 * zoom}px;height:${32 * zoom}px"`
  const picture = `<img class="px" src="/after.png" alt="" width="${24 * zoom}" height="${32 * zoom}" draggable="false"/>`
  const canvas = `<canvas class="pic-cell-marks px" width="${24 * zoom}" height="${32 * zoom}"`
  if (mode === 'split') {
    expect(markup).toContain(`${frame}>${picture}${canvas}`)
  } else {
    expect(markup).toContain(`${frame}>${picture}</div></div><div class="pic-layer" style="pointer-events:none"><div ${frame}>${canvas}`)
  }
  if (mode === 'wipe') expect(markup).toContain(`clip-path:inset(0 0 0 ${wipePosition}%)`)
  if (mode === 'overlay') expect(markup).toContain('class="pic-layer pic-upper" style="opacity:0.5"')
})

it('가로 구간과 옛 좌표를 그림의 정확한 칸에 그린다', () => {
  const context = { canvas: { width: 72, height: 96 }, clearRect: vi.fn(), fillStyle: '', beginPath: vi.fn(), rect: vi.fn(), fill: vi.fn() }
  const spans = [...cleanCellSpans('4,6,3,9,6,1,4,7,2'), ...cleanCellSpans([{ x: 7, y: 9 }])]
  drawCellMarks(context as unknown as CanvasRenderingContext2D, { width: 24, height: 32 }, spans, 3)
  expect(context.clearRect).toHaveBeenCalledWith(0, 0, 72, 96)
  expect(context.rect.mock.calls).toEqual([
    [12, 18, 9, 1], [27, 18, 3, 1], [12, 21, 6, 1], [21, 27, 3, 1],
    [12, 20, 9, 1], [27, 20, 3, 1], [12, 23, 6, 1], [21, 29, 3, 1]
  ])
  expect(context.fill).toHaveBeenCalledTimes(2)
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

it.each([512, 64])('%i px 정리 규칙을 골라도 표시하는 그림 층은 하나다', (size) => {
  const cells = Array.from({ length: (size / 4) ** 2 }, (_, i) => ({ x: (i * 4) % size, y: Math.floor(i * 4 / size) * 4 }))
  review.size = size
  review.rule = 'dots'
  review.result = { ...result, cleaned: { dots: cells.length }, cleanedCells: { dots: cells.map(({ x, y }) => `${x},${y},1`).join(',') } }
  const markup = renderStage('waiting')
  const elements = [...markup.matchAll(/class="pic-(?:mark pic-mark-strong|cell-marks px)"/g)].length
  console.info(`${size} px · ${cells.length} dots · ${elements} overlay elements`)
  expect(elements).toBe(1)
})
