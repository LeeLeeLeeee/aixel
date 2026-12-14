import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CharacterTasksView, CharacterTaskVersion, CharacterTaskView, PoseTaskView } from '../../src/shared/characterTasks'
import type { StageView } from '../../src/shared/stages'
import { StageSettingsProvider } from '../../src/renderer/common/StageSettings'
import { poseSteps } from '../../src/renderer/stage/tasks/PoseFirst'
import { poseRigLinks } from '../../src/renderer/stage/tasks/PoseParts'
import { PoseLayers, poseReasonText, PoseTask } from '../../src/renderer/stage/tasks/PoseTask'
import type { TaskCompare } from '../../src/renderer/stage/tasks/TaskCompare'
import { laterWords } from '../../src/renderer/stage/tasks/TaskStrip'

// W74 2차 화면 바깥 리뷰 2~9번 (review-w74c2b.md). 그림 크기를 읽은 것으로 두어 그림 위 표시까지 그린다.
vi.mock('../../src/renderer/common/images', async (actual) => ({
  ...(await actual<typeof import('../../src/renderer/common/images')>()),
  useImageSize: (src: string | null) => (src ? { width: 10, height: 10 } : null)
}))

const shown = (element: React.ReactElement): string => renderToStaticMarkup(element).replaceAll('<!-- -->', '')
const noop = (): void => {}

function stage(id: string, over: Partial<StageView> = {}): StageView {
  return {
    assetId: 'a', def: { id, label: id, inputs: [] }, state: 'idle', blocked: 0, versions: [], draft: null, upstream: [],
    design: null, checks: null, proposals: [], activeRunId: null, confirmWhy: null, redoWhy: null, ...over
  } as unknown as StageView
}
const draft = (hash: string) => ({ documentHash: hash, startedFrom: null, changedCells: 0, preview: 'data:draft' })
const row = (n: number) => ({ version: n, documentHash: `v${n}`, preview: `data:v${n}`, inputs: [] })
const touch = stage('04-touch', { state: 'confirmed', versions: [row(1), row(2)] } as unknown as Partial<StageView>)
const model = stage('mannequin', { draft: draft('m'), model: { picture: 'p', guide: 'data:guide', lastEdit: '크기 맞춤' } } as Partial<StageView>)
const joints = stage('05-joints', { draft: draft('j') } as Partial<StageView>)
const parts = stage('06-parts', { draft: draft('p'), partEdits: { draft: { moved: 0, hidden: 0, points: 0 }, versions: {} } } as Partial<StageView>)

function poseTask(over: Partial<CharacterTaskView> = {}): CharacterTaskView {
  return {
    id: 'pose', stageIds: ['mannequin', '05-joints', '06-parts'], representativeStageId: '06-parts', versions: [], hasDraft: true,
    lockedWhy: null, confirmWhy: null, draftHash: 'p', confirmHash: 'p', ...over
  }
}
const compare = (over: Partial<TaskCompare> = {}): TaskCompare => ({
  mode: null, pick: noop, diff: false, toggleDiff: noop, opacity: 60, setOpacity: noop, backdrop: 'dark', setBackdrop: noop, ...over
})
const state = (over: Partial<PoseTaskView>): PoseTaskView => ({ status: 'review', recut: null, upstream: null, confirmReason: null, ...over })

function screen(pose: PoseTaskView, extra: Record<string, unknown> = {}): string {
  const t = poseTask()
  const view = { graph: { stages: [] }, stages: [touch, model, joints, parts], tasks: [t], pixel: null, pose } as unknown as CharacterTasksView
  return shown(h(StageSettingsProvider, null, h(PoseTask, {
    root: 'r', assetId: 'a', method: 'pixel', task: t, view, run: null, compare: compare(), busy: false, setBusy: noop, setMessage: noop,
    setFailed: noop, reload: noop, onEditor: noop, onClassic: noop, onOpenBody: noop, head: null, checks: null, records: null, side: null,
    action: (buttons: React.ReactNode, text: string | null) => h('section', { 'data-action': '' }, h('p', null, text), buttons),
    ...extra
  })))
}

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: noop })
  vi.stubGlobal('window', { aixelStages: { preparePose: vi.fn(), confirmTask: vi.fn() }, aixelRuns: { startRun: vi.fn() }, aixelMannequin: { act: vi.fn() } })
})
afterEach(() => vi.unstubAllGlobals())

describe('리뷰 2: 게임에 보내기와 동작 카드는 쓰는 판의 기준과 최신 여부를 말한다', () => {
  const version = (n: number, touchVersion: number, stale: boolean): CharacterTaskVersion => ({
    representative: row(n), inputs: [{ assetId: 'a', stageId: '01-design', version: 3, hash: 'd' }, { assetId: 'a', stageId: '04-touch', version: touchVersion, hash: 't' }], problems: [], stale
  } as unknown as CharacterTaskVersion)
  const pixel: CharacterTaskView = { ...poseTask(), id: 'pixel', stageIds: ['04-touch'], representativeStageId: '04-touch', versions: [{ representative: row(2), inputs: [], problems: [], stale: false } as unknown as CharacterTaskVersion] }
  const design: CharacterTaskView = { ...poseTask(), id: 'design', stageIds: ['01-design'], representativeStageId: '01-design', versions: [{ representative: row(3), inputs: [], problems: [], stale: false } as unknown as CharacterTaskVersion] }
  const sent = stage('06-parts', { versions: [row(1)] } as unknown as Partial<StageView>)
  const view = (stale: boolean) => ({
    graph: { exportStage: '06-parts' }, stages: [touch, stage('05-joints'), sent], tasks: [design, pixel, poseTask({ versions: [version(1, 1, stale)] })]
  }) as unknown as CharacterTasksView
  const labels = new Map([['04-touch', '픽셀 손질'], ['06-parts', '부위']])

  it('자세가 앞 판보다 늦으면 두 카드 모두 최신 아님을 단다(기준은 바로 앞 일인 손질)', () => {
    const words = laterWords(view(true), labels)
    expect(words.send.sub).toBe('부위 1판을 보낼 수 있음 · 픽셀 손질 1판 기준')
    expect(words.send.chip).toEqual({ text: '최신 아님', tone: 'changed' })
    expect(words.motion.sub).toBe('지은 동작과 새 동작 · 자세 확인 1판 기준')
    expect(words.motion.chip).toEqual({ text: '최신 아님', tone: 'changed' })
  })

  it('최신이면 기준 판만 말한다', () => {
    const words = laterWords(view(false), labels)
    expect(words.send.chip).toBeNull()
    expect(words.motion.sub).toBe('지은 동작과 새 동작 · 자세 확인 1판 기준')
    expect(words.motion.chip).toBeNull()
  })
})

describe('리뷰 4: 비교하는 동안 그림 위 표시', () => {
  it('밀어 보기나 겹쳐 보기 중에는 네 보기를 끔으로 두고 까닭을 말한다', () => {
    const html = screen(state({ partsPreview: 'data:merged' }), { compare: compare({ mode: 'wipe' }) })
    const why = '비교하는 동안은 그림 위 표시를 끕니다. 비교를 끄면 다시 보입니다.'
    expect(html).toContain(`<button type="button" aria-pressed="false" disabled="" title="${why}">모형 · 끔</button>`)
    expect(html).toContain(`<button type="button" aria-pressed="false" disabled="" title="${why}">부위 색 · 끔</button>`)
    expect(html).not.toContain('모형 · 켬')
  })
})

describe('리뷰 5: 배경', () => {
  it('자세 미리보기도 고른 배경을 따른다', () => {
    expect(screen(state({}), { compare: compare({ backdrop: 'light' }) })).toContain('class="task-picture pose-picture pose-bg-light"')
    expect(screen(state({}))).toContain('class="task-picture pose-picture pose-bg-dark"')
  })
})

describe('리뷰 6: 검사 표시', () => {
  it('고른 검사 행의 칸을 자세 미리보기에 그린다', () => {
    const marks = [{ key: 'k', cell: { x: 1, y: 2 }, label: '1 다른 픽셀', strong: true }]
    const html = screen(state({}), { checkMarks: marks })
    expect(html).toContain('1 다른 픽셀')
    expect(html).toContain('pic-mark')
    const layers = shown(h(PoseLayers, { touch: 'data:t', guide: null, parts: null, rig: null, views: { model: true, joints: true, parts: true, hidden: false }, label: 'x', marks }))
    expect(layers).toContain('1 다른 픽셀')
  })
})

describe('리뷰 7: 몸 틀 열기', () => {
  it('몸 틀 초안은 몸 틀 편집기로 연다(부위 단계 화면이 아니라)', () => {
    const onOpenBody = vi.fn()
    const onClassic = vi.fn()
    const links = poseRigLinks({ method: 'pixel', onEditor: noop, onClassic, onOpenBody })
    links.onOpenBody('plan-1', '06-parts')
    expect(onOpenBody).toHaveBeenCalledWith('plan-1', '06-parts')
    expect(onClassic).not.toHaveBeenCalled()
  })
})

describe('리뷰 8: 부위 나누기 안내', () => {
  it('없는 단추 대신 자세 화면에 있는 AI 단추를 말한다', () => {
    const parts = poseSteps('parts', 'Codex').find(({ name }) => name === '부위 나누기')!
    expect(parts.who).not.toContain('부위 초안 받기')
    expect(parts.who).toContain('「가려진 픽셀 다시 받기」')
    expect(parts.who).toContain('「가려진 곳 그리기」')
  })
})

describe('리뷰 9: 모형 다리 까닭', () => {
  const core = '모형 다리가 그림과 맞지 않습니다. 「AI로 모형 맞추기」나 「모형 맞추기」로 고치거나, 정말 맞출 수 없는 그림이면 까닭을 적고 확정해 주세요.'

  it('자세 화면의 단추 이름으로 바꿔 말한다', () => {
    const reason = { checks: ['mannequin-legs-off'], text: `${core} 몸통이나 팔다리 하나가 통째로 비었습니다.` }
    expect(poseReasonText(reason)).toBe('모형 다리가 그림과 맞지 않습니다. 「AI로 다시」나 「모형 다시 맞추기」로 고치거나, 정말 맞출 수 없는 그림이면 까닭을 적고 확정해 주세요. 몸통이나 팔다리 하나가 통째로 비었습니다.')
    const html = screen(state({ confirmReason: { checks: ['mannequin-legs-off'], text: core } }))
    expect(html).toContain('「AI로 다시」나 「모형 다시 맞추기」로 고치거나')
    expect(html).not.toContain('「AI로 모형 맞추기」나')
  })
})
