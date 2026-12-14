import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunRigSnapshot } from '../../src/shared/runs'
import type { StageCheck, StageGraph, StageView } from '../../src/shared/stages'
import { StageSettingsProvider } from '../../src/renderer/common/StageSettings'
import { recheckAfterAccept } from '../../src/renderer/stage/useStageChecks'
import { partRunMarks } from '../../src/renderer/stage/Picture'
import { runLockWhy, taskActionWords } from '../../src/renderer/stage/words'
import { poseSteps } from '../../src/renderer/stage/tasks/PoseFirst'
import { PoseParts, posePartList, redrawHint } from '../../src/renderer/stage/tasks/PoseParts'
import { PoseLayers, poseBlockText, type PoseStages } from '../../src/renderer/stage/tasks/PoseTask'
import { compareRig } from '../../src/core/aiDraft'

// W75 poseflow: 자세 확인 흐름 — 가려진 칸 다시 받기와 경계 고치기 권하기, 받은 뒤 다시 검사, 모형 맞추기 결과 받는 길,
// 결과를 기다릴 때 잠긴 까닭, 부위 색 층, AI가 바꾼 칸 표시와 「리그」라는 말.

const shown = (element: ReactElement): string => renderToStaticMarkup(element).replaceAll('<!-- -->', '')
const noop = (): void => {}

function stage(id: string, over: Partial<StageView> = {}): StageView {
  return {
    assetId: 'a', def: { id, label: id, inputs: [], editable: true }, state: 'idle', blocked: 0, versions: [], draft: null, upstream: [],
    design: null, checks: null, proposals: [], activeRunId: null, confirmWhy: null, redoWhy: null, ...over
  } as unknown as StageView
}
const draft = (hash: string) => ({ documentHash: hash, startedFrom: null, changedCells: 0, preview: 'data:draft' })
const row = (over: Partial<StageCheck>): StageCheck => ({ id: 'x', label: 'x', ok: false, level: 'block', text: '', amount: '', cells: [], ...over } as StageCheck)

const rig: RunRigSnapshot = {
  width: 8, height: 8, partCount: 2, ikEnds: [], tips: {},
  bones: [{ id: 'torso', parent: null, pivot: { x: 4, y: 4 } }, { id: 'leg', parent: 'torso', pivot: { x: 4, y: 6 } }]
}
const parts = stage('06-parts', {
  draft: draft('p'),
  partIds: ['torso', 'leg'],
  partGuide: [{ id: 'torso', color: '#ff0000', spans: [{ x: 3, y: 3, width: 2 }] }, { id: 'leg', color: '#00ff00', spans: [] }]
} as Partial<StageView>)
const graph = { kind: 'character', method: 'pixel', stages: [] } as unknown as StageGraph

function partsCard(picked: string): string {
  return shown(h(StageSettingsProvider, null, h(PoseParts, {
    root: 'r', assetId: 'a', method: 'pixel', graph, stages: [], parts, joints: undefined, rig,
    picked, onPick: noop, onHover: noop, busy: false, setBusy: noop, setMessage: noop, reload: noop,
    onEditor: noop, onClassic: noop, onOpenBody: noop
  })))
}

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: noop })
  vi.stubGlobal('window', {
    aixelStages: { setRigWeapon: vi.fn(), passRigLook: vi.fn(), checkSettings: vi.fn() },
    aixelRuns: { startRun: vi.fn(), listRuns: vi.fn(), onRunsChanged: vi.fn() }
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('W75real-09 가려진 칸 다시 받기', () => {
  it('단추 이름이 하는 일(가려진 칸만 다시 받기)을 말한다', () => {
    const html = partsCard('torso')
    expect(html).toContain('>가려진 칸 다시 받기…</button>')
    expect(html).not.toContain('이 부위만 다시 받기')
    expect(poseSteps('parts', 'Codex').find(({ name }) => name === '부위 나누기')?.who).toContain('「가려진 칸 다시 받기」')
  })

  it('보이는 칸이 없는 부위는 경계 고치기를 먼저 권하고 그 단추를 앞세운다', () => {
    const [torso, leg] = posePartList(parts, rig)
    expect(redrawHint(leg).warn).toBe(true)
    expect(redrawHint(leg).text).toContain('먼저 「편집기로 · 부위 경계 고치기」')
    expect(redrawHint(torso).warn).toBe(false)
    expect(redrawHint(torso).text).toContain('「편집기로 · 부위 경계 고치기」')
    expect(partsCard('leg')).toContain('class="btn btn-primary">편집기로 · 부위 경계 고치기</button>')
    expect(partsCard('torso')).toContain('class="btn">편집기로 · 부위 경계 고치기</button>')
  })
})

describe('W75real-10 결과를 받은 뒤 다시 검사', () => {
  const stale = stage('06-parts', { draft: draft('n'), checks: { checks: [row({ id: 'crumbs', amount: '다시 검사 필요' })] } } as unknown as Partial<StageView>)
  const fresh = stage('06-parts', { draft: draft('n'), checks: { checks: [row({ id: 'crumbs', ok: true })] } } as unknown as Partial<StageView>)

  it('관절·부위 단계는 받아들인 작업본의 검사가 낡았으면 그 작업본을 다시 검사한다', () => {
    expect(recheckAfterAccept(stale, true)).toBe('n')
    expect(recheckAfterAccept(fresh, true)).toBeNull()
    expect(recheckAfterAccept(stale, false)).toBeNull()
  })

  it('지금 할 일은 낡은 검사에 편집기 대신 「다시 검사」를 권한다', () => {
    const s: PoseStages = { parts: stale }
    const words = poseBlockText(s, '06-parts')
    expect(words.recheck).toBe(true)
    expect(words.text).toContain('「다시 검사」')
    expect(words.text).not.toContain('편집기에서 관절·부위 고치기')
    const broken = stage('06-parts', { draft: draft('n'), checks: { checks: [row({ id: 'recompose', text: '손질 그림과 다른 칸을 고쳐 주세요.' })] } } as unknown as Partial<StageView>)
    expect(poseBlockText({ parts: broken }, '06-parts')).toMatchObject({ recheck: false })
    expect(poseBlockText({ parts: broken }, '06-parts').text).toContain('편집기에서 관절·부위 고치기')
  })
})

describe('W75real-11 모형 맞추기 결과 받는 길', () => {
  it('자세 확인의 「결과가 왔습니다」는 결과를 받는 실제 단추를 말한다', () => {
    const c = { latest: null, viewing: null, confirmWhy: null, lockedWhy: null, saveError: null, runWhat: null }
    expect(taskActionWords('result', { ...c, task: 'pose' }).text).toContain('「결과 보기 · 단계 화면」')
    expect(taskActionWords('result', { ...c, task: 'pixel' }).text).toBe('그림에서 견주어 보고 받거나 버립니다.')
  })
})

describe('W75real-12 결과를 기다릴 때 잠긴 까닭', () => {
  it('결과를 받거나 버릴 차례면 그렇게 말한다', () => {
    expect(runLockWhy(false, true, '단계')).toBe('결과를 받거나 버린 뒤 할 수 있습니다')
    expect(runLockWhy(true, false, '단계')).toBe('이 단계의 실행이 끝난 뒤 할 수 있습니다')
    expect(runLockWhy(true, false, '일')).toBe('이 일의 실행이 끝난 뒤 할 수 있습니다')
    expect(runLockWhy(false, false, '단계')).toBeNull()
  })
})

describe('W75real-13 부위 색과 모형 색', () => {
  it('모형 층은 부위 점과 헷갈리지 않게 따로 표시한다', () => {
    const html = shown(h(PoseLayers, {
      touch: null, guide: 'data:guide', parts: 'data:parts', rig: null, views: { model: true, joints: false, parts: true, hidden: false }, label: 'l'
    }))
    expect(html).toContain('class="pose-layer pose-model"')
    expect(html).toContain('class="pose-layer pose-parts"')
  })
})

describe('W75real-26 AI가 바꾼 칸 표시와 리그라는 말', () => {
  it('바꾼 칸 네모에 이름표를 달지 않는다(그림 아래 글이 말한다)', () => {
    const marks = partRunMarks([{ x: 1, y: 2 }], 1)
    expect(marks).toHaveLength(1)
    expect(marks[0].label).toBeNull()
  })

  it('AI 결과의 관절·부위 바뀜을 「리그」라고 하지 않는다', () => {
    const base = { width: 1, height: 1, palette: ['#000000'], frames: [{ id: 'f' }], layers: [{ id: 'r', kind: 'rig-part', parts: [], shapes: [], frames: {} }] }
    const ai = { ...base, palette: ['#000000', '#ffffff'] }
    const rigged = compareRig(base as never, ai as never, base as never)
    expect(rigged.summary).not.toContain('리그')
    expect(rigged.blocked).toBeNull()
    const blocked = compareRig(base as never, ai as never, { ...base, palette: ['#111111'] } as never)
    expect(blocked.blocked).toContain('관절과 부위')
    expect(blocked.blocked).not.toContain('리그')
  })
})
