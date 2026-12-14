import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CharacterTasksView, CharacterTaskView, PoseTaskView } from '../../src/shared/characterTasks'
import type { RunTool } from '../../src/shared/runs'
import type { StageView } from '../../src/shared/stages'
import { StageSettingsProvider } from '../../src/renderer/common/StageSettings'
import { RigRefreshNotice } from '../../src/renderer/stage/RigRefreshNotice'
import { RigChainCard, RigChainQuestion } from '../../src/renderer/stage/RigChainCard'
import { aiFitReason, AiFitCard, calculateWithInitialModel, prepareModelDraft, sendAiFit } from '../../src/renderer/stage/tasks/PoseFirst'
import {
  freshLoses, poseBlocks, poseNow, PoseTask, RecutButtons, recutWords, unseenEdits, upstreamRequest
} from '../../src/renderer/stage/tasks/PoseTask'
import type { TaskCompare } from '../../src/renderer/stage/tasks/TaskCompare'

// W74 C2 자세 확인 화면: 첫 진입, AI 맞추기와 직접 맞추기, 앞 판 바뀜 세 선택, 가려진 픽셀이 걸릴 때의 물음.

const shown = (element: ReactElement): string => renderToStaticMarkup(element).replaceAll('<!-- -->', '')
const noop = (): void => {}

function stage(id: string, over: Partial<StageView> = {}): StageView {
  return {
    assetId: 'a', def: { id, label: id, inputs: [] }, state: 'idle', blocked: 0, versions: [], draft: null, upstream: [],
    design: null, checks: null, proposals: [], activeRunId: null, confirmWhy: null, redoWhy: null, ...over
  } as unknown as StageView
}
const draft = (hash: string, over: Record<string, unknown> = {}) => ({ documentHash: hash, startedFrom: null, changedCells: 0, preview: 'data:draft', ...over })
const version = (n: number, inputs: { stageId: string; version: number }[] = []) =>
  ({ version: n, documentHash: `v${n}`, preview: `data:v${n}`, inputs: inputs.map((i) => ({ assetId: 'a', hash: 'h', ...i })) })

const touch = stage('04-touch', { state: 'confirmed', versions: [version(1), version(2)] } as Partial<StageView>)
const unfittedModel = stage('mannequin', { draft: draft('m'), model: { picture: 'p', guide: 'data:guide', lastEdit: null } } as Partial<StageView>)
const fittedModel = stage('mannequin', { draft: draft('m'), model: { picture: 'p', guide: 'data:guide', lastEdit: '크기 맞춤' } } as Partial<StageView>)
const joints = stage('05-joints', { draft: draft('j') } as Partial<StageView>)
const parts = stage('06-parts', {
  draft: draft('p'), partEdits: { draft: { moved: 0, hidden: 5, points: 2 }, versions: {} }
} as Partial<StageView>)

function task(over: Partial<CharacterTaskView> = {}): CharacterTaskView {
  return {
    id: 'pose', stageIds: ['mannequin', '05-joints', '06-parts'], representativeStageId: '06-parts', versions: [], hasDraft: true,
    lockedWhy: null, confirmWhy: null, draftHash: 'p', confirmHash: 'p', ...over
  }
}

const compare: TaskCompare = {
  mode: null, pick: noop, diff: false, toggleDiff: noop, opacity: 60, setOpacity: noop, backdrop: 'dark', setBackdrop: noop
}

const state = (over: Partial<PoseTaskView>): PoseTaskView => ({ status: 'review', recut: null, upstream: null, confirmReason: null, ...over })
const ref = (version: number) => ({ assetId: 'a', stageId: '04-touch', version, hash: `t${version}` })

function screen(stages: StageView[], t: CharacterTaskView, pose: PoseTaskView): string {
  const view = { graph: { stages: [] }, stages, tasks: [t], pixel: null, pose } as unknown as CharacterTasksView
  return shown(h(StageSettingsProvider, null, h(PoseTask, {
    root: 'r', assetId: 'a', method: 'pixel', task: t, view, run: null, compare, busy: false, setBusy: noop, setMessage: noop,
    setFailed: noop, reload: noop, onEditor: noop, onClassic: noop, onOpenBody: noop, head: null, checks: null, records: null, side: null,
    action: (buttons, text, done, top) => h('section', { 'data-action': '' }, top?.row, h('p', null, done ?? text), buttons)
  })))
}

let stages: Record<string, ReturnType<typeof vi.fn>>
beforeEach(() => {
  stages = { preparePose: vi.fn(), confirmTask: vi.fn() }
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: noop })
  vi.stubGlobal('window', { aixelStages: stages, aixelRuns: { startRun: vi.fn() }, aixelMannequin: { act: vi.fn() } })
})
afterEach(() => vi.unstubAllGlobals())

describe('첫 진입', () => {
  it('모형 작업본이 있어도 view.pose가 아직 맞추기 전이면 첫 진입이다', () => {
    expect(poseNow({ touch, model: unfittedModel }, state({ status: 'fit' }), false).first).toBe(true)
    expect(poseNow({ touch, model: fittedModel }, state({ status: 'calculate' }), false).first).toBe(false)
  })

  it('네 단계 중 지금 할 차례를 고른다', () => {
    expect(poseNow({ touch, model: unfittedModel }, state({ status: 'fit' }), false).at).toBe('fit')
    expect(poseNow({ touch, model: unfittedModel }, state({ status: 'fit' }), true).at).toBe('fitting')
    expect(poseNow({ touch, model: fittedModel }, state({ status: 'calculate' }), false).at).toBe('joints')
    expect(poseNow({ touch, model: fittedModel, joints }, state({ status: 'calculate' }), false).at).toBe('parts')
    expect(poseNow({ touch, model: fittedModel, joints, parts }, state({ status: 'review' }), false).at).toBe('look')
  })

  it('첫 화면은 손질 그림과 두 맞추기 단추, 꺼진 보기와 꺼진 확정을 보이고 아무것도 보내지 않는다', () => {
    const html = screen([touch, unfittedModel], task({ confirmHash: null, hasDraft: false }), state({ status: 'fit' }))
    expect(html).toContain('손질 그림 · 픽셀 손질 2판 · 모형은 아직 없음')
    expect(html).toContain('>AI로 모형 맞추기</button>')
    expect(html).toContain('>모형 직접 맞추기</button>')
    expect(html).toMatch(/<button type="button" aria-pressed="false" disabled="">모형 · 끔<\/button>/)
    expect(html).toMatch(/<button type="button" class="btn btn-primary pose-wide" disabled="">자세 확인 확정<\/button>/)
    expect(html).not.toContain('자세 확인 안에서 일어나는 일')
    expect(html).not.toContain('>보내기</button>')
    expect(stages.preparePose).not.toHaveBeenCalled()
  })

  it('처음 모형이 이미 맞으면 「처음 모형 그대로 쓰기」로 그 모형에서 계산한다(리뷰 6)', async () => {
    const html = screen([touch, unfittedModel], task({ confirmHash: null, hasDraft: false }), state({ status: 'fit' }))
    expect(html).toContain('>처음 모형 그대로 쓰기</button>')
    expect(stages.preparePose).not.toHaveBeenCalled()
    stages.preparePose.mockResolvedValue({ ok: true, view: {}, message: '준비함' })
    expect(await calculateWithInitialModel({ root: 'r', assetId: 'a' })).toEqual({ ok: true, view: {}, message: '준비함' })
    expect(stages.preparePose).toHaveBeenCalledWith({ root: 'r', assetId: 'a', taskId: 'pose' }, { kind: 'calculate', useInitialModel: true })
    const locked = screen([stage('04-touch')], task({ lockedWhy: '픽셀 손질을 먼저 확정해 주세요.', confirmHash: null }), state({ status: 'fit' }))
    expect(locked).toContain('disabled="">처음 모형 그대로 쓰기</button>')
  })

  it('픽셀 손질 확정 전에는 까닭을 쓰고 두 단추를 끈다', () => {
    const html = screen([stage('04-touch')], task({ lockedWhy: '픽셀 손질을 먼저 확정해 주세요.', confirmHash: null }), state({ status: 'fit' }))
    expect(html).toContain('픽셀 손질을 먼저 확정해 주세요.')
    expect(html).toContain('disabled="">AI로 모형 맞추기</button>')
    expect(html).toContain('disabled="">모형 직접 맞추기</button>')
  })
})

it('울타리에서 같은 좌표에 겹친 픽셀을 보이는 부위와 가려진 부위에 각각 센다', () => {
  const span = { x: 1, y: 2, width: 2 }
  const guide = { id: 'head', color: '#000000', spans: [span] }
  const html = screen([touch, fittedModel, joints, { ...parts, partGuide: [guide] }], task(), state({
    guides: { v: 1, touch: ref(2), width: 8, height: 8, bodyPlan: null, direction: 's',
      groups: [{ id: 'head', parts: ['head', 'neck', 'torso'], shapes: [] }] },
    hiddenParts: [
      { id: 'neck', spans: [{ ...span, painted: true }, { ...span, y: 3, painted: false }] },
      { id: 'torso', spans: [{ ...span, painted: true }] }
    ]
  }))
  expect(html).toContain('보이는 픽셀 2')
  expect(html).toContain('가려진 픽셀 4')
})

describe('AI로 맞추기와 직접 맞추기', () => {
  const pick = { choice: { tool: 'codex' as const, account: null, model: null, effort: null }, tools: ['claude', 'codex'] as RunTool[], accounts: [], model: '', why: null, ready: true, setTool: noop, change: noop, both: false, offerBoth: false }

  it('「AI로 모형 맞추기」는 보낼 내용과 AI를 보여 주고, 보내기는 그 아래 단추로 한 번 더 누른다', () => {
    const closed = shown(h(AiFitCard, { pick, open: false, why: null, busy: false, onSend: noop, onClose: noop }))
    expect(closed).toContain('Codex')
    expect(closed).not.toContain('보내기</button>')
    const onSend = vi.fn()
    const open = shown(h(AiFitCard, { pick, open: true, why: null, busy: false, onSend, onClose: noop }))
    expect(open).toContain('보낼 내용 · 확정한 손질 그림과 모형 작업본')
    expect(open).toContain('>보내기</button>')
    expect(open).toContain('결과 · 견준 뒤 받기 또는 버리기')
    expect(shown(h(AiFitCard, { pick, open: true, why: '이 일의 실행이 끝난 뒤 할 수 있습니다.', busy: false, onSend, onClose: noop })))
      .toContain('disabled="">보내기</button>')
    expect(onSend).not.toHaveBeenCalled()
  })

  it('보내기는 없는 모형 작업본만 만들고 첫 맞춤 요청을 한 번 보낸다', async () => {
    stages.preparePose.mockResolvedValue({ ok: true, view: { stages: [unfittedModel] } })
    const startRun = vi.fn().mockResolvedValue({ ok: true, message: '보냄' })
    vi.stubGlobal('window', { aixelStages: stages, aixelRuns: { startRun }, aixelMannequin: { act: vi.fn() } })
    const choice = { tool: 'codex' as const, account: null, model: null, effort: null }
    expect(await sendAiFit({ root: 'r', assetId: 'a' }, choice)).toEqual({ ok: true, message: '보냄' })
    expect(stages.preparePose).toHaveBeenCalledWith({ root: 'r', assetId: 'a', taskId: 'pose' }, { kind: 'model' })
    expect(startRun).toHaveBeenCalledTimes(1)
    expect(startRun.mock.calls[0][0]).toEqual({
      target: { root: 'r', assetId: 'a', stageId: 'mannequin' },
      task: { kind: 'redo', redo: { kind: 'reason', reason: aiFitReason([]) } },
      worker: { type: 'cli', choice }, seenDraftHash: 'm'
    })
  })

  it('다리가 가려진 모형은 그리기 자세로 다시 놓고, 그것으로 맞으면 보내지 않는다', async () => {
    const hidden = stage('mannequin', { draft: draft('m'), checks: { checks: [{ id: 'mannequin-legs-hidden', ok: false, level: 'block', text: '다리가 가려짐' }] } } as Partial<StageView>)
    stages.preparePose.mockResolvedValue({ ok: true, view: { stages: [hidden] } })
    const startRun = vi.fn()
    const act = vi.fn().mockResolvedValue({ ok: true, value: { hash: 'm2', checks: [] } })
    vi.stubGlobal('window', { aixelStages: stages, aixelRuns: { startRun }, aixelMannequin: { act } })
    const r = await sendAiFit({ root: 'r', assetId: 'a' }, { tool: 'codex', account: null, model: null, effort: null })
    expect(act).toHaveBeenCalledWith({ root: 'r', assetId: 'a', stageId: 'mannequin' }, { type: 'drawPose', hash: 'm' })
    expect(r.ok && r.message).toContain('AI에 보내지 않음')
    expect(startRun).not.toHaveBeenCalled()
  })

  it('직접 맞추기는 preparePose로 모형 작업본을 준비한다', async () => {
    stages.preparePose.mockResolvedValue({ ok: true, view: { stages: [stage('mannequin')] } })
    expect(await prepareModelDraft({ root: 'r', assetId: 'a' })).toEqual({ ok: false, error: expect.stringContaining('모형 작업본 없음') })
    stages.preparePose.mockResolvedValue({ ok: false, error: '앞 단계를 먼저 확정해 주세요' })
    expect(await prepareModelDraft({ root: 'r', assetId: 'a' })).toEqual({ ok: false, error: '앞 단계를 먼저 확정해 주세요' })
    stages.preparePose.mockResolvedValue({ ok: true, view: { stages: [unfittedModel] } })
    expect(await prepareModelDraft({ root: 'r', assetId: 'a' })).toEqual({ ok: true, stage: unfittedModel })
    expect(stages.preparePose).toHaveBeenCalledWith({ root: 'r', assetId: 'a', taskId: 'pose' }, { kind: 'model' })
  })
})

describe('맞춘 뒤', () => {
  it('모형을 맞추면 네 보기가 켜지고, 가려진 픽셀이 없으면 까닭과 함께 꺼 둔다', () => {
    const html = screen([touch, fittedModel, joints, parts], task(), state({}))
    expect(html).toContain('aria-pressed="true">모형 · 켬</button>')
    expect(html).toContain('aria-pressed="true">부위 색 · 켬</button>')
    expect(html).toContain('disabled="" title="가려진 픽셀 없음">가려진 픽셀 · 끔</button>')
    expect(html).toContain('그림에 안 보이는 변경: 가려진 픽셀 5픽셀 칠함, 관절 점 2개 옮김')
    expect(html).toMatch(/<button type="button" class="btn btn-primary"[^>]*>자세 확인 확정<\/button>/)
    expect(html).toContain('>모형 다시 맞추기</button>')
  })

  it('「이전 판 그대로」로 쓰는 중이면 자세가 기준으로 쓴 손질 판의 이름과 그림을 보인다', () => {
    const upstream = { sourceHash: 's', used: ref(1), latest: ref(2), asking: false }
    const html = screen([touch, fittedModel, joints, parts], task(), state({ upstream }))
    expect(html).toContain('자세 미리보기 · 픽셀 손질 1판')
    expect(html).toContain('src="data:v1" alt="손질 그림"')
    expect(html).not.toContain('src="data:v2"')
    const first = screen([touch, unfittedModel], task({ confirmHash: null }), state({ status: 'fit', upstream }))
    expect(first).toContain('손질 그림 · 픽셀 손질 1판 · 모형은 아직 없음')
    const latest = screen([touch, fittedModel, joints, parts], task(), state({}))
    expect(latest).toContain('자세 미리보기 · 픽셀 손질 2판')
  })

  it('확정을 막는 검사는 어느 단계의 무슨 검사인지 지금 할 일에 쓴다', () => {
    const legs = { id: 'mannequin-legs-off', ok: false, level: 'block', text: '그림 밖 다리 · 오른앞다리의 41%만 그림 위에 있습니다.' }
    const model = stage('mannequin', { ...fittedModel, blocked: 1, checks: { checks: [legs, { id: 'x', ok: false, level: 'warn', text: '알림' }] } } as Partial<StageView>)
    expect(poseBlocks({ touch, model, joints, parts })).toBe('모형 검사 · 그림 밖 다리 · 오른앞다리의 41%만 그림 위에 있습니다')
    expect(poseBlocks({ touch, model: fittedModel, joints, parts })).toBeNull()
    const html = screen([touch, model, joints, parts], task({ confirmHash: null, confirmWhy: '확정을 막는 검사 문제를 고쳐 주세요.' }), state({}))
    expect(html).toContain('모형 검사 · 그림 밖 다리 · 오른앞다리의 41%만 그림 위에 있습니다 · 모형 다시 맞추기')
  })

  it('W75 리뷰: 옛 규칙으로 자른 부위는 주 작업 자리에 「새 규칙으로 다시 자르기」를 권하고, 손수정이 사라질 수 있다고 미리 말한다', () => {
    const plain = screen([touch, fittedModel, joints, parts], task(), state({ cutRule: { edited: false } }))
    expect(plain).toMatch(/>새 규칙으로 다시 자르기<\/button>.*>자세 확인 확정<\/button>/s)
    expect(plain).toContain('옛 규칙으로 자름')
    const edited = screen([touch, fittedModel, joints, parts], task(), state({ cutRule: { edited: true }, confirmReason: { checks: ['partReach'], text: '모형보다 넓게 퍼진 부위가 있습니다.' } }))
    expect(edited).toContain('옛 규칙으로 자름')
    expect(edited).toContain('옮길 수 있는 경계·관절 점 유지')
    expect(edited).toContain('가려진 칠과 옮기지 못한 편집은 버리기 전 확인')
    expect(screen([touch, fittedModel, joints, parts], task(), state({}))).not.toContain('새 규칙으로 다시 자르기')
  })

  it('W75real2-01: 확정한 자세도 옛 규칙으로 잘랐으면 같은 단추를 두고, 확정한 판은 그대로 둔다고 말한다', () => {
    const confirmedParts = stage('06-parts', { state: 'confirmed', versions: [version(1)], partEdits: { draft: null, versions: {} } } as Partial<StageView>)
    const done = task({ confirmHash: null, confirmWhy: '이미 확정한 판입니다.' })
    const html = screen([touch, fittedModel, joints, confirmedParts], done, state({ status: 'confirmed', cutRule: { edited: false } }))
    expect(html).toMatch(/>새 규칙으로 다시 자르기<\/button>.*>자세 확인 확정<\/button>/s)
    expect(html).toContain('확정한 판 유지 · 새 작업본에서 자름')
    expect(screen([touch, fittedModel, joints, confirmedParts], done, state({ status: 'confirmed' }))).not.toContain('새 규칙으로 다시 자르기')
  })

  it('W75real2-03: 다시 자르기를 권할 때 까닭 줄은 「다시 잘라도 남으면」으로 시작한다', () => {
    const reason = { checks: ['partReach'], text: '모형보다 넓게 퍼진 부위가 있습니다. 「AI로 모형 맞추기」나 「모형 맞추기」로 모형을 다시 맞춘 뒤 관절과 부위를 다시 준비하거나, 그대로 확정하려면 까닭을 적어 주세요.' }
    const offered = screen([touch, fittedModel, joints, parts], task(), state({ cutRule: { edited: false }, confirmReason: reason }))
    expect(offered).toContain('다시 잘라도 남으면: 모형보다 넓게 퍼진 부위가 있습니다. 「AI로 다시」나 「모형 다시 맞추기」로')
    const plain = screen([touch, fittedModel, joints, parts], task(), state({ confirmReason: reason }))
    expect(plain).not.toContain('다시 잘라도 남으면')
    expect(plain).toContain('모형보다 넓게 퍼진 부위가 있습니다. 「AI로 다시」나 「모형 다시 맞추기」로')
  })

  it('모형만 맞췄으면 앱이 관절과 부위를 준비하는 단추를 둔다', () => {
    const html = screen([touch, fittedModel], task({ confirmHash: null }), state({ status: 'calculate' }))
    expect(html).toContain('>관절과 부위 준비</button>')
    expect(stages.preparePose).not.toHaveBeenCalled()
  })

  it('부위 단계의 미리보기는 부위 색 그림이라, 손질 그림은 view.pose의 부위를 합친 그림과 견준다(리뷰 10)', () => {
    const confirmedParts = stage('06-parts', { versions: [version(1)], partEdits: { draft: null, versions: {} } } as Partial<StageView>)
    const none = screen([touch, fittedModel, joints, confirmedParts], task(), state({ status: 'confirmed', partsPreview: null }))
    expect(none).toContain('부위를 자른 뒤 비교 가능')
    expect(none).not.toContain('비교: 손질 그림 ↔ 부위를 합친 그림')
    const merged = screen([touch, fittedModel, joints, confirmedParts], task(), state({ status: 'confirmed', partsPreview: 'data:merged' }))
    expect(merged).toContain('비교: 손질 그림 ↔ 부위를 합친 그림')
    expect(merged).not.toContain('부위를 자른 뒤 비교 가능')
  })

  it('가려진 픽셀이 있으면 「가려진 픽셀」 보기를 켤 수 있다(리뷰 11)', () => {
    const hiddenParts = [{ id: 'arm', spans: [{ x: 1, y: 2, width: 3, painted: true }] }]
    const html = screen([touch, fittedModel, joints, parts], task(), state({ hiddenParts }))
    expect(html).toContain('<button type="button" aria-pressed="false">가려진 픽셀 · 끔</button>')
  })

  it('그림 차이가 0칸이어도 안 보이는 변경을 따로 센다', () => {
    expect(unseenEdits(null)).toBe('그림에 안 보이는 변경 · 부위 준비 전')
    expect(unseenEdits({ moved: 0, hidden: 0, points: 0 })).toBe('그림에 안 보이는 변경: 없음')
    expect(unseenEdits({ moved: 3, hidden: 0, points: 1 })).toBe('그림에 안 보이는 변경: 관절 점 1개 옮김, 부위 경계 3픽셀 옮김')
  })
})

describe('앞 판 바뀜 세 선택', () => {
  const up = { sourceHash: 'u', used: ref(1), latest: ref(2), asking: true }
  const staleTask = task({ hasDraft: false, confirmHash: null })

  it('쓴 손질 판과 지금 판, 아직 묻는지를 view.pose.upstream에서 읽는다', () => {
    expect(poseNow({ touch, model: fittedModel }, state({}), false).stale).toBeNull()
    expect(poseNow({ touch, model: fittedModel }, state({ upstream: up }), false).stale).toEqual({ used: 1, now: 2, sourceHash: 'u', asking: true })
    // 「이전 판 그대로」로 답한 뒤에도 최신 아님은 남는다.
    expect(poseNow({ touch, model: fittedModel }, state({ upstream: { ...up, asking: false } }), false).stale).toEqual({ used: 1, now: 2, sourceHash: 'u', asking: false })
  })

  it('세 선택을 「지금 할 일」에 두고 판 번호를 적는다', () => {
    const html = screen([touch, fittedModel, joints, parts], staleTask, state({ status: 'confirmed', upstream: up }))
    expect(html).toContain('픽셀 손질 1판 기준 · 최신 2판')
    expect(html).toContain('>유지하며 다시 만들기</button>')
    expect(html).toContain('>모형부터 다시 맞추기…</button>')
    expect(html).toContain('>이전 판 그대로</button>')
    expect(html).toContain('자세 미리보기 · 픽셀 손질 1판 · 최신 아님')
  })

  it('답한 뒤에는 이전 판을 쓰는 중이라고 남긴다', () => {
    const html = screen([touch, fittedModel, joints, parts], staleTask, state({ status: 'confirmed', upstream: { ...up, asking: false } }))
    expect(html).not.toContain('>이전 판 그대로</button>')
    expect(html).toContain('이전 판 · 픽셀 손질 1판 기준 · 최신 아님')
  })

  it('처음부터 다시는 잃을 것을 먼저 센다', () => {
    expect(freshLoses({ model: fittedModel, parts })).toEqual(['모형 맞춤(크기 맞춤)', '옮긴 관절 점 2개', '칠한 가려진 픽셀 5픽셀'])
    expect(freshLoses({ model: unfittedModel })).toEqual([])
  })
})

describe('가려진 픽셀이 걸릴 때의 물음', () => {
  it('다시 자르기 전에 유지, 새로 자르기, 취소를 묻는다', () => {
    const words = recutWords({ kind: 'choice', sourceHash: 's', hidden: 5 })
    expect(words.title).toBe('칠한 가려진 픽셀 5개')
    expect(words.buttons.map(({ kind }) => kind)).toEqual(['keep', 'fresh', 'cancel'])
    expect(recutWords({ kind: 'choice', sourceHash: 's', hidden: null }).title).toContain('처음 자른 부위를 찾지 못함')
  })

  it('기준을 찾지 못한 경우 잃을 수 있는 부위 편집을 보여 주고 취소를 먼저 둔다', () => {
    const words = recutWords({ kind: 'choice', sourceHash: 's', hidden: null })
    expect(words.text).toContain('부위 경계')
    expect(words.text).toContain('붙는 점과 도는 점')
    expect(words.text).toContain('가려진 칠')
    expect(words.buttons.map(({ kind }) => kind)).toEqual(['cancel', 'fresh'])
  })

  it('옮기지 못한 편집은 종류별로 세고 유지는 묻지 않는다', () => {
    const words = recutWords({ kind: 'conflict', sourceHash: 's', unkept: 2, unkeptPoints: 1, unkeptMoves: 0, unkeptFx: 1, previousPreview: null, cutPreview: null })
    expect(words.text).toContain('가려진 픽셀 2개, 관절 점 1개, 이펙트 부위 1개(새 팔레트에 없는 색)')
    expect(words.buttons).toEqual([
      { kind: 'cancel', label: '취소 · 직전 결과 유지' },
      { kind: 'fresh', label: '새로 자르기 · 옮기지 못한 편집 버림' }
    ])
  })

  it('W75real2-02: 옮기지 못한 편집이 있으면 두 그림을 부위 색으로 견주고, 다른 픽셀이 무엇인지 말한다', () => {
    const ask = { kind: 'conflict' as const, sourceHash: 's', unkept: 0, unkeptPoints: 0, unkeptMoves: 3, unkeptFx: 0, previousPreview: 'data:old', cutPreview: 'data:new' }
    expect(recutWords(ask).text).toContain('다른 픽셀 = 새로 자르면 부위가 바뀌는 곳')
    const html = screen([touch, fittedModel, joints, parts], task(), state({ recut: ask }))
    expect(html).toContain('지금 부위 색')
    expect(html).toContain('새로 자른 부위 색')
  })

  it('가려진 칠을 버리기로 한 뒤 경계가 충돌하면 첫 선택을 다시 알려 준다', () => {
    const ask = { kind: 'conflict' as const, sourceHash: 's', unkept: 0, unkeptPoints: 0, unkeptMoves: 3, unkeptFx: 0,
      previousPreview: null, cutPreview: null, discardHidden: true as const }
    expect(recutWords(ask).text).toContain('앞서 고른 가려진 칠 버리기 적용 · 옮길 수 있는 나머지 편집 유지')
  })

  it('물음이 있는 동안 확정 대신 답할 단추를 지금 할 일에 두고, 고른 답을 돌려준다', () => {
    const html = screen([touch, fittedModel, joints, parts], task(), state({ recut: { kind: 'choice', sourceHash: 's', hidden: 5 } }))
    expect(html).toContain('칠한 가려진 픽셀 5개')
    expect(html).not.toContain('>자세 확인 확정</button>')
    const onDecide = vi.fn()
    const buttons = RecutButtons({ ask: { kind: 'choice', sourceHash: 's', hidden: 5 }, busy: false, onDecide })
    const list = (buttons.props as { children: ReactElement<{ onClick: () => void }>[] }).children
    list[1].props.onClick()
    expect(onDecide).toHaveBeenCalledWith('fresh')
  })

  it('W2-05: 관절과 부위 준비 차례에 물음이 오면 「지금 할 일」 주 단추가 물음의 답이다', () => {
    const html = screen([touch, fittedModel], task({ confirmHash: null }), state({ status: 'calculate', recut: { kind: 'choice', sourceHash: 's', hidden: 2 } }))
    const action = /<section data-action="">(.*?)<\/section>/.exec(html)?.[1] ?? ''
    expect(action).toMatch(/class="btn btn-primary"[^>]*>유지하며 자르기<\/button>/)
    expect(action).toContain('>새로 자르기 · 가려진 칠 버림</button>')
    expect(action).toContain('>취소</button>')
    expect(html).not.toContain('>관절과 부위 준비</button>')
    // The card below keeps the explanation only: one set of answer buttons on the screen.
    expect(html.match(/>유지하며 자르기<\/button>/g)).toHaveLength(1)
  })
})

describe('동작 화면의 리그 알림과 이어 만들기 카드', () => {
  it('일 화면 캐릭터는 자세 확인을 열고, 기존 화면은 그대로 관절·부위 단계를 연다', () => {
    expect(shown(h(RigRefreshNotice, { id: 'n', step: '06-parts', onStage: noop, onPose: noop }))).toContain('>자세 확인 열기</button>')
    expect(shown(h(RigRefreshNotice, { id: 'n', step: '06-parts', onStage: noop }))).toContain('>부위 단계 열기</button>')
  })

  it('이어 만들기 카드는 묻는 것이 없으면 단추와 부위 확정 상태를 보인다', () => {
    const html = shown(h(RigChainCard, { root: 'r', assetId: 'a', stageId: '06-parts', behind: ['06-parts'], stages: [], busy: false, setBusy: noop, onStage: noop }))
    expect(html).toContain('>뒤 단계 이어서 만들기</button>')
    expect(html).toContain('부위 확정 판 없음')
  })

  it('무기 추가 질문에는 무기 없이 이어 갈 때의 경고와 선택 단추가 보인다', () => {
    const html = shown(h(RigChainQuestion, {
      stageId: '05-joints', busy: false, onStage: noop,
      chain: {
        asked: {
          kind: 'ask', stageId: '05-joints', weapon: { name: '장검', draftHash: 'j' },
          text: '무기 관절 없음 · 무기 없이 이어 가면 동작에 무기 끝이 없음', keep: '무기 없이 이어 가기', fresh: null
        },
        choices: {}, withoutWeapon: undefined, error: null, run: vi.fn(), addWeapon: vi.fn()
      }
    }))
    expect(html).toContain('그림에서 장검 찾지 못함')
    expect(html).toContain('무기 관절 없음 · 무기 없이 이어 가면 동작에 무기 끝이 없음')
    expect(html).toContain('>무기 관절 만들기</button>')
    expect(html).toContain('>무기 없이 이어 가기</button>')
  })
})

describe('A6b 계약(view.pose)으로 읽기', () => {
  const s = { touch, model: fittedModel, joints, parts }

  it('상태를 첫 진입, 관절·부위 준비, 확인, 확정함으로 옮긴다', () => {
    expect(poseNow(s, state({ status: 'fit' }), false)).toMatchObject({ first: true, at: 'fit' })
    expect(poseNow(s, state({ status: 'fit' }), true)).toMatchObject({ first: true, at: 'fitting' })
    expect(poseNow({ touch, model: fittedModel }, state({ status: 'calculate' }), false).at).toBe('joints')
    expect(poseNow({ touch, model: fittedModel, joints }, state({ status: 'calculate' }), false).at).toBe('parts')
    expect(poseNow(s, state({ status: 'review' }), false)).toMatchObject({ first: false, at: 'look' })
    expect(poseNow(s, state({ status: 'confirmed' }), false).at).toBe('done')
  })

  it('앞 판 바뀜은 view.pose.upstream의 판과 sourceHash로 묻고, 답도 그것으로 보낸다', () => {
    const up = { sourceHash: 'u', used: ref(1), latest: ref(2), asking: true }
    const now = poseNow(s, state({ status: 'fit', upstream: up }), false)
    expect(now.first).toBe(false)
    expect(now.stale).toEqual({ used: 1, now: 2, sourceHash: 'u', asking: true })
    expect(upstreamRequest(now.stale, 'previous')).toEqual({ kind: 'upstream', choice: 'previous', sourceHash: 'u' })
    expect(upstreamRequest(null, 'fresh')).toBeNull()
    const html = screen([touch, fittedModel, joints, parts], task(), state({ upstream: up }))
    expect(html).toContain('픽셀 손질 1판 기준 · 최신 2판')
    expect(html).toContain('>이전 판 그대로</button>')
    const answered = screen([touch, fittedModel, joints, parts], task(), state({ upstream: { ...up, asking: false } }))
    expect(answered).toContain('이전 판 · 픽셀 손질 1판 기준 · 최신 아님')
  })

  it('다시 자르기 물음은 view.pose.recut에서 읽는다', () => {
    const html = screen([touch, fittedModel, joints, parts], task(), state({ recut: { kind: 'choice', sourceHash: 's', hidden: 3 } }))
    expect(html).toContain('칠한 가려진 픽셀 3개')
    expect(html).not.toContain('>자세 확인 확정</button>')
  })

  it('까닭이 필요한 확정은 까닭을 적기 전까지 끈다', () => {
    const html = screen([touch, fittedModel, joints, parts], task(), state({ confirmReason: { checks: ['look'], text: '부위 검토 지적 1개가 남았습니다.' } }))
    expect(html).toContain('부위 검토 지적 1개가 남았습니다.')
    expect(html).toMatch(/disabled=""[^>]*title="넘어가는 까닭을 적어 주세요."[^>]*>자세 확인 확정<\/button>/)
  })
})
