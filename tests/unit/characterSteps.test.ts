import { describe, expect, it } from 'vitest'
import { characterSteps, usesCharacterMap } from '../../src/shared/characterSteps'
import type { CharacterTasksView } from '../../src/shared/characterTasks'
import type { MotionSummary } from '../../src/shared/motions'
import type { StageView } from '../../src/shared/stages'

function stage(id: string, version = 0, from: Record<string, number> = {}): StageView {
  const inputs = Object.entries(from).map(([stageId, version]) => ({ assetId: 'a', stageId, version, hash: 'h' + version }))
  return {
    assetId: 'a', state: version ? 'confirmed' : 'empty', blocked: 0, draft: null, upstream: [], design: null,
    checks: null, proposals: [], activeRunId: null, confirmWhy: null, redoWhy: null,
    def: { id, label: id, branch: 'base', runner: 'human', inputs: Object.keys(from), candidates: false, editable: true, autoNext: null },
    versions: version ? [{ version, inputs, runId: null, committedAt: '', documentHash: 'h' + version, candidateId: null, exported: false, preview: null }] : []
  }
}

function character(stages: StageView[]): CharacterTasksView {
  return { graph: { kind: 'character', method: 'pixel', stages: stages.map((s) => s.def) }, stages, tasks: [],
    pixel: null, pose: null, pixelUpstream: null }
}

// 돌쇠와 달이 사본의 판 연결만 재현한다. 달이는 몸을 손질 1판에서 만들고 손질만 2판이 됐다.
const drawing = [stage('01-design', 1), stage('02-pixel', 1, { '01-design': 1 }), stage('03-clean', 1, { '02-pixel': 1 }), stage('04-touch', 2, { '03-clean': 1 })]
const body = (touch: number) => [stage('mannequin', 1, { '04-touch': touch }),
  stage('05-joints', 1, { '04-touch': touch, mannequin: 1 }), stage('06-parts', 1, { '05-joints': 1 })]
const walk: MotionSummary = { stageId: 'motion-walk', name: '걷기', version: null, hasDraft: true, upstreamChanged: false, sourceVersion: 1 }

describe('픽셀 캐릭터 단계 지도', () => {
  it('돌쇠는 손질 2판과 몸 1판이 맞고 걷기 작업본이 있다', () => {
    const steps = characterSteps(character([...drawing, ...body(2)]), [walk])
    expect(steps.filter((s) => s.stale)).toEqual([])
    expect(steps.find((s) => s.kind === 'touch')).toMatchObject({ status: '끝', version: 2 })
    expect(steps.filter((s) => s.group === 'body').map((s) => s.version)).toEqual([1, 1, 1])
    expect(steps.slice(8).map((s) => s.status)).toEqual(['해당 없음', '지금', null, '선택', '필요', '필요'])
  })

  it('달이는 몸과 방향, 걷기에 점을 붙여도 확정 판은 유지한다', () => {
    const view = character([...drawing, ...body(1), stage('07-directions', 1, { '06-parts': 1 })])
    const steps = characterSteps(view, [{ ...walk, version: 1 }])
    const stale = steps.filter((s) => s.stale)
    expect(stale.map((s) => s.kind)).toEqual(['blocks', 'joints', 'pose', 'motion', 'directions'])
    for (const step of stale) expect(step).toMatchObject({ status: '끝', version: 1 })
  })

  it('비어 있는 모형은 추천, 그래프에 없으면 선택 · 더하기', () => {
    const model = stage('mannequin')
    model.heldWhy = '손질 확정 전'
    const steps = characterSteps(character([stage('01-design'), model]), [])
    expect(steps[0].status).toBe('필요')
    expect(steps.find((s) => s.kind === 'blocks')).toMatchObject({ status: '추천', add: false, lockedWhy: model.heldWhy })
    expect(characterSteps(character(drawing), []).find((s) => s.kind === 'blocks')).toMatchObject({ status: '선택', add: true })
  })

  it('방향을 추가할 수 있는 경우에만 방향 칸에 더하기를 표시한다', () => {
    const view = character(drawing)
    const direction = () => characterSteps(view, []).find((s) => s.kind === 'directions')
    expect(direction()?.add).toBe(false)
    view.graph.directionSetsToAdd = ['quarter']
    expect(direction()).toMatchObject({ add: true, status: '선택' })
  })

  it('실행 중인 동작만 ↻ 표시하고 서 있기와 다른 동작을 모두 남긴다', () => {
    const motions = ['서 있기', '걷기', '달리기', '점프'].map((name) => ({ ...walk, stageId: name, name, version: 1 }))
    const steps = characterSteps(character(drawing), motions, new Set(['달리기']))
    expect(steps.filter((s) => s.running).map((s) => [s.name, s.status])).toEqual([['달리기', '지금']])
    expect(steps.filter((s) => s.name).map((s) => s.name)).toEqual(motions.map((m) => m.name))
  })

  it('한 장 시작 및 다른 종류와 방식은 기존 탭을 쓴다', () => {
    const view = character(drawing)
    expect(usesCharacterMap(view)).toBe(true)
    expect(usesCharacterMap(character([stage('04-touch', 1), ...body(1)]))).toBe(false)
    for (const graph of [{ ...view.graph, kind: 'prop' }, { ...view.graph, method: 'vector' }]) {
      expect(usesCharacterMap({ ...view, graph })).toBe(false)
    }
  })
})
