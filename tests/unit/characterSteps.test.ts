import { DirectionRows } from '../../src/renderer/stage/DirectionRows'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { readFile } from 'node:fs/promises'
import { assetPaths, createAsset, openAsset, parseAssetMeta, saveAssetMeta } from '../../src/core/asset'
import { writeHold } from '../../src/core/migrationHold'
import { addDirections, createCharacter } from '../../src/core/stages/character'
import { rigCheck } from '../../src/core/stages/rigStages'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { setGoal } from '../../src/core/stages/motionPick'
import { DIRECTIONS_STAGE, directionPartsStage } from '../../src/shared/rig'
import { tempLibrary } from './helpers'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { TodoBar } from '../../src/renderer/workspace/assets/TodoBar'
import { describe, expect, it } from 'vitest'
import { characterGoal, characterSteps, nextAfterBasis, nextAfterDirections, standsInGame, usesCharacterMap } from '../../src/shared/characterSteps'
import { DIRECTIONS_MODEL_WHY, type CharacterTasksView } from '../../src/shared/characterTasks'
import { motionPictureWords, type MotionSummary } from '../../src/shared/motions'
import type { DesignCandidateRedraw, StageView } from '../../src/shared/stages'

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

describe('이 캐릭터의 목표', () => {
  it.each(['idle', 'IDLE', 'stand', ' Stand ', '대기', '서 있기', '서있기', '기준그림'])('%s만 확정하고 걷기는 작업본이면 서 있기만', (name) => {
    const confirmed = { ...walk, name, version: 1, hasDraft: false }
    expect(characterGoal(character(drawing), [confirmed, walk])).toBe('stand')
    expect(characterGoal(character(drawing), [{ ...confirmed, name: name + '-n', direction: { of: name, dir: 'n' } }])).toBe('stand')
    expect(characterGoal(character(drawing), [confirmed, { ...walk, version: 1 }])).toBe('move')
  })

  it('기준 그림 문서에 이름으로 붙은 옛 동작도 확정한 동작으로 센다 (옮긴 캐릭터)', () => {
    expect(characterGoal({ ...character(drawing), baseMotions: ['walk'] }, [])).toBe('move')
    expect(characterGoal({ ...character(drawing), baseMotions: ['idle', '대기'] }, [])).toBe('stand')
    expect(characterGoal({ ...character(drawing), baseMotions: ['walk'], goal: 'stand' }, [])).toBe('stand')
  })

  it.each(['mannequin', '05-joints', '06-parts'])('%s 한 단계만 확정해도 움직임까지이고 직접 고른 목표가 우선이다', (id) => {
    const view = character([stage(id, 1)])
    expect(characterGoal(view, [])).toBe('move')
    expect(characterGoal({ ...view, goal: 'stand' }, [{ ...walk, version: 1 }])).toBe('stand')
    expect(characterSteps({ ...view, goal: 'stand' }, []).find(s => s.version === 1)?.status).toBe('끝')
  })

  it('목표와 방향을 동시에 저장하고 먼저 열었던 핸들로 저장해도 목표가 남는다', async () => {
    const lib = await tempLibrary()
    await writeJsonAtomic(join(lib.root, 'profiles', 'top.json'), {
      schemaVersion: 1, gameId: 'top', version: 1, view: 'top', tileSize: null, referenceHeight: null,
      palette: ['#773300', '#ffffff'], style: '낮은 채도', characters: [], items: []
    })
    const { asset } = await createCharacter(lib.root, { name: '사람', request: '사람', gameId: 'top', partRig: 'biped' })
    const target = { root: lib.root, assetId: asset.meta.assetId }
    await Promise.all([setGoal(target, 'move'), addDirections(target, 'top-down')])
    const saved = await openAsset(lib, target.assetId)
    expect(saved.meta).toMatchObject({ goal: 'move', directionSet: 'top-down' })
    await setGoal(target, 'stand')
    saved.meta.outline = false
    await saveAssetMeta(saved)
    expect((await openAsset(lib, target.assetId)).meta).toMatchObject({ goal: 'stand', directionSet: 'top-down', outline: false })
  })

  it('이전 준비 중과 준비 완료에는 목표 저장을 막고 보류하면 허용한다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '사람', request: '사람', gameId: null })
    const target = { root: lib.root, assetId: asset.meta.assetId }
    for (const state of ['preparing', 'prepared', 'deferred'] as const) {
      await writeHold(asset.dir, { planId: 'plan-1', entryId: 'e1', sourceRoot: '/게임/사본', state, heldAt: new Date().toISOString(), exportVersion: 1 })
      if (state === 'deferred') await setGoal(target, 'move')
      else await expect(setGoal(target, 'move')).rejects.toThrow('이전 중')
      const { meta } = await openAsset(lib, target.assetId)
      expect(meta.goal).toBe(state === 'deferred' ? 'move' : undefined)
      expect(meta.migration?.state).toBe(state)
    }
  })

  it('몸 종류와 모형 설정만 있어도 기본값을 저장하지 않고 고른 목표만 기록한다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '사람', request: '사람', gameId: null, partRig: 'biped', mannequin: true })
    const target = { root: lib.root, assetId: asset.meta.assetId }
    const read = () => readFile(assetPaths.meta(asset.dir), 'utf8')
    const before = await read()
    const tasks = await readCharacterTasks(target)
    expect(tasks.goal).toBeUndefined()
    expect(characterGoal(tasks, [])).toBe('stand')
    expect(await read()).toBe(before)
    for (const goal of ['move', 'stand'] as const) {
      await setGoal(target, goal)
      expect(parseAssetMeta(JSON.parse(await read()))).toEqual({ ...parseAssetMeta(JSON.parse(before)), goal })
      expect((await readCharacterTasks(target)).goal).toBe(goal)
    }
    const made = await createAsset(lib, { kind: 'character', method: 'pixel', name: '새 사람', goal: 'move' })
    expect(parseAssetMeta(JSON.parse(await readFile(assetPaths.meta(made.dir), 'utf8'))).goal).toBe('move')
  })
})

describe('픽셀 캐릭터 단계 지도', () => {
  it('선택 단계인 관절의 막힘도 단계 지도에 전달한다', () => {
    const joints = { ...stage('05-joints'), blocked: 1 }
    const steps = characterSteps(character([...drawing, joints]), [])
    expect(steps.find(s => s.id === 'joints')?.blocked).toBe(true)
  })

  it.each(['modelOverlap', 'modelJoints'])('%s가 실패한 관절 작업본에는 끝을 표시하지 않는다', (failed) => {
    const joints = stage('05-joints')
    joints.state = 'review'
    joints.checks = { subject: { kind: 'draft' }, documentHash: 'draft', checkedAt: '',
      checks: ['modelOverlap', 'modelJoints'].map(id => rigCheck(id, id !== failed, id)) }
    const view = character([...drawing, body(1)[0], joints])
    view.pose = { status: 'review', recut: null, upstream: null, confirmReason: null }
    const jointStep = () => characterSteps(view, []).find(s => s.kind === 'joints')
    expect(jointStep()?.status).toBe('지금')
    joints.checks.checks.find(check => check.id === failed)!.ok = true
    expect(jointStep()?.status).toBe('끝')
  })

  it('돌쇠는 손질 2판과 몸 1판이 맞고 걷기 작업본이 있다', () => {
    const steps = characterSteps(character([...drawing, ...body(2)]), [walk])
    expect(steps.filter((s) => s.stale)).toEqual([])
    expect(steps.find((s) => s.kind === 'touch')).toMatchObject({ status: '끝', version: 2 })
    expect(steps.filter((s) => s.group === 'body').map((s) => s.version)).toEqual([1, 1, 1])
    expect(steps.slice(8).map((s) => s.status)).toEqual(['해당 없음', '지금', null, '선택', '필요', '필요'])
  })

  it('달이는 몸과 방향, 걷기에 점을 붙여도 확정 판은 유지한다', () => {
    const previous = [...body(1), stage('07-directions', 1, { '06-parts': 1 })]
    for (const row of previous) {
      row.state = 'upstream-changed'
      row.draft = { documentHash: 'h1', matchesLatest: true, startedFrom: null, changedCells: 0, preview: null }
    }
    const view = character([...drawing, ...previous])
    view.staleConfirmedStages = ['mannequin', '05-joints', '06-parts', 'motion-walk', '07-directions']
    const steps = characterSteps(view, [{ ...walk, version: 1, upstreamChanged: true, draftChanged: false }])
    const stale = steps.filter((s) => s.stale)
    expect(stale.map((s) => s.kind)).toEqual(['blocks', 'joints', 'pose', 'motion', 'directions'])
    for (const step of stale) expect(step).toMatchObject({ status: '끝', version: 1 })
    expect(nextAfterBasis('move', steps)).toBe('new')
  })

  it('손질 확정 뒤 목표에 따라 모형이나 보내기를 추천하고 몸을 만들었으면 동작 추가를 추천한다', () => {
    expect(nextAfterBasis('move', characterSteps(character(drawing), []))).toBe('blocks')
    expect(nextAfterBasis('stand', characterSteps(character(drawing), []))).toBe('send')
    expect(nextAfterBasis('move', characterSteps(character([...drawing, ...body(1)]), [{ ...walk, version: 1 }]))).toBe('new')
  })

  it('확정한 몸이나 동작이 있어도 작업 중인 관절과 동작을 먼저 연다', () => {
    const inProgress = stage('05-joints')
    inProgress.state = 'working'
    const withJoints = character([...drawing, body(1)[0], inProgress])
    expect(nextAfterBasis('move', characterSteps(withJoints, [{ ...walk, version: 1 }]))).toBe('joints')

    const withBody = character([...drawing, ...body(1)])
    expect(nextAfterBasis('move', characterSteps(withBody, [walk]))).toBe(walk.stageId)
    expect(nextAfterBasis('move', characterSteps(withBody, [{ ...walk, version: 1, draftChanged: true }]))).toBe(walk.stageId)
  })

  it('방향별 부위를 보고 있어도 손질 다음에는 진행 중인 동작을 연다', () => {
    const directions = stage('07-directions', 1, { '06-parts': 1 })
    const northParts = stage('08-parts-n')
    northParts.state = 'working'
    const view = character([...drawing, ...body(1), directions, northParts])
    const steps = characterSteps(view, [walk], undefined, { directionStageId: northParts.def.id })
    expect(steps.find((step) => step.kind === 'directions')).toMatchObject({
      id: 'directions', group: 'other', status: '지금'
    })
    expect(nextAfterBasis('move', steps)).toBe(walk.stageId)
  })

  it.each(['move', 'stand'] as const)('목표가 %s여도 필요한 첫 서 있기를 먼저 고르고, 확정하면 목표로 돌아간다', (goal) => {
    const standing = { ...walk, name: '서 있기', stageId: 'motion-standing' }
    const view = { ...character(drawing), goal }
    const active = new Set([standing.stageId])
    const first = { initialStandRequired: true }
    expect(nextAfterBasis(goal, characterSteps(view, [], undefined, first))).toBe('stand')
    expect(nextAfterBasis(goal, characterSteps(view, [standing], active, first))).toBe('stand')
    const expected = goal === 'move' ? 'blocks' : 'send'
    expect(nextAfterBasis(goal, characterSteps(view, [standing], active))).toBe(standing.stageId)
    expect(nextAfterBasis(goal, characterSteps(view, [{ ...standing, version: 1 }], undefined, first))).toBe(expected)
  })

  it('대기 이름 동작 중 확정한 기준 방향 동작을 서 있기 칸으로 읽는다', () => {
    const stand = (motions: MotionSummary[]) => characterSteps(character(drawing), motions, undefined, { initialStandRequired: true })
      .filter((s) => s.kind === 'stand').map(({ name, status, version }) => ({ name, status, version }))
    const motion = (name: string, version: number | null, extra: Partial<MotionSummary> = {}): MotionSummary =>
      ({ ...walk, stageId: 'motion-' + name, name, version, hasDraft: version === null, ...extra })
    expect(stand([motion('대기', 1)])).toEqual([{ name: '대기', status: '끝', version: 1 }])
    expect(stand([motion(' IDLE ', 2)])).toEqual([{ name: ' IDLE ', status: '끝', version: 2 }])
    expect(stand([motion('서 있기', null), motion('대기', 1)])).toEqual([{ name: '대기', status: '끝', version: 1 }])
    expect(stand([motion('stand', 1), motion('대기', 1)])).toEqual([{ name: 'stand', status: '끝', version: 1 }])
    expect(stand([motion('서 있기', 1), motion('서 있기-e', null, { direction: { dir: 'e', of: '서 있기' } })]))
      .toEqual([{ name: '서 있기', status: '끝', version: 1 }])
    expect(stand([motion('서 있기-e', 1, { direction: { dir: 'e', of: '서 있기' } })])).toEqual([{ name: undefined, status: '필요', version: undefined }])
    expect(stand([motion('기준그림', 1)])).toEqual([{ name: undefined, status: '필요', version: undefined }])
  })

  it('기는 몸은 쉬기를 선택할 수 있고 도착한 그림은 받기로 표시한다', () => {
    const steps = characterSteps(character(drawing), [walk], new Set(), { resting: true, receiving: new Set([walk.stageId]) })
    expect(steps.find(s => s.kind === 'stand')).toMatchObject({ name: '쉬기', status: '선택' })
    expect(steps.find(s => s.id === walk.stageId)?.need).toBe('그림 받기')
  })

  it('자세만 정한 동작과 그림까지 확정한 동작을 다른 말로 표시한다', () => {
    const pose: MotionSummary = { ...walk, poseId: 'p', hasDraft: false }
    const need = (motion: MotionSummary, running?: ReadonlySet<string>) =>
      characterSteps(character(drawing), [motion], running, { initialStandRequired: true }).find((s) => s.id === motion.stageId)?.need
    for (const name of ['서 있기', '걷기']) {
      expect(need({ ...pose, name })).toBe('그림 필요')
      expect(need({ ...pose, name }, new Set([pose.stageId]))).toBeUndefined()
      expect(need({ ...pose, name, hasDraft: true })).toBe('확정 필요')
      expect(need({ ...pose, name, version: 1 })).toBeUndefined()
    }
    expect(motionPictureWords(pose)).toBe('자세 정함 · 그림 전')
    expect(motionPictureWords({ ...pose, poseId: undefined })).toBe('그림 전')
    expect(motionPictureWords({ ...pose, hasDraft: true })).toBe('그림 확정 전')
    expect(motionPictureWords({ ...pose, hasDraft: true, version: 2 })).toBe('그림 확정 · 2판')
    expect(motionPictureWords({ ...pose, hasDraft: true, draftChanged: true, version: 2 })).toBe('작업본 · 그림 확정 2판')
  })

  it('방향 그림을 확정한 뒤 서 있기 · 방향별 부위 · 동작이 남아 있으면 보내기보다 먼저 추천한다', () => {
    const directions = stage(DIRECTIONS_STAGE, 1)
    directions.versions[0].directionPictures = [
      { direction: 's', image: '', kind: 'base' }, { direction: 'e', image: '', kind: 'drawn' }, { direction: 'w', image: '', kind: 'flip', flipFrom: 'e' }
    ] as unknown as StageView['directionPictures']
    const next = (parts: number, motions: MotionSummary[], goal: 'stand' | 'move' = 'move') => {
      const view = character([...drawing, ...body(2), directions, stage(directionPartsStage('e'), parts)])
      return nextAfterDirections(goal, characterSteps({ ...view, goal }, motions, undefined, { initialStandRequired: true }), view, motions)
    }
    const stand: MotionSummary = { ...walk, stageId: 'motion-stand', name: '서 있기', hasDraft: false, poseId: 'p' }
    const stood = { ...stand, version: 1 }
    expect(next(0, [stand])).toBe('stand')
    expect(next(0, [stood])).toBe(directionPartsStage('e'))
    expect(next(1, [stood])).toBe('new')
    expect(next(1, [stood, { ...walk, hasDraft: false }])).toBe(walk.stageId)
    expect(next(1, [stood, { ...walk, hasDraft: false, version: 1 }])).toBe('send')
    expect(next(0, [stand], 'stand')).toBe('stand')
    expect(next(0, [stood], 'stand')).toBe('send')
  })

  it('W132: 부위 없는 캐릭터는 방향 그림 뒤에 방향별 부위 대신 동작을 추천한다', () => {
    const directions = stage(DIRECTIONS_STAGE, 1)
    directions.versions[0].directionPictures = [{ direction: 's', kind: 'base' }, { direction: 'e', kind: 'drawn' }] as unknown as StageView['directionPictures']
    const view = character([...drawing, stage('mannequin', 1), stage('05-joints'), stage('06-parts'), directions, stage(directionPartsStage('e'))])
    expect(nextAfterDirections('move', characterSteps({ ...view, goal: 'move' }, []), view, [])).toBe('new')
  })

  it('W148: 동작이 모두 새 방식이면 부위를 연 화면에서도 부위는 선택이고, 옛 방식 동작이 섞이면 필요하다', () => {
    const directions = stage(DIRECTIONS_STAGE, 1)
    directions.versions[0].directionPictures = [{ direction: 's', kind: 'base' }, { direction: 'e', kind: 'drawn' }] as unknown as StageView['directionPictures']
    const east = directionPartsStage('e')
    const view = { ...character([...drawing, ...body(2), directions, stage(east)]), goal: 'move' as const }
    const old = { ...walk, version: 1, hasDraft: false }
    const read = (motions: MotionSummary[]) => {
      const steps = characterSteps(view, motions, undefined, { directionStageId: east })
      return [steps.find(({ kind }) => kind === 'directions')?.status, nextAfterDirections('move', steps, view, motions)]
    }
    expect(read([{ ...old, whole: true }])).toEqual(['선택', 'send'])
    expect(read([old])).toEqual(['필요', east])
    expect(read([{ ...old, whole: true }, { ...old, stageId: 'motion-hit', name: '맞기' }])).toEqual(['필요', east])
    expect(read([])).toEqual(['필요', east])
  })

  it('한쪽 동작이 확정되면 게임이 뒤집어 쓰는 반대쪽 동작과 부위는 남은 일로 세지 않는다', () => {
    const directions = stage('07-directions', 1, { '06-parts': 1 })
    directions.versions[0].directionPictures = [
      { direction: 's', kind: 'base' }, { direction: 'e', kind: 'drawn' }, { direction: 'w', kind: 'drawn' }
    ] as unknown as StageView['directionPictures']
    const view = { ...character([...drawing, ...body(2), directions, stage(directionPartsStage('e'), 1), stage(directionPartsStage('w'))]), goal: 'move' as const }
    const done = { ...walk, version: 1, hasDraft: false }
    const right: MotionSummary = { ...done, stageId: 'motion-e', name: '걷기-e', direction: { dir: 'e', of: '걷기' } }
    const left: MotionSummary = { ...walk, stageId: 'motion-w', name: '걷기-w', hasDraft: false, poseId: 'p', direction: { dir: 'w', of: '걷기' } }
    const next = (open: MotionSummary[], all: MotionSummary[]) => nextAfterDirections('move', characterSteps(view, [done, ...open]), view, [done, ...all])
    expect(next([], [right])).toBe('send')
    expect(next([{ ...left, mirroredFrom: 'e' }], [right, left])).toBe('send')
    expect(next([{ ...left, mirroredFrom: 'e', hasDraft: true }], [right, left])).toBe('send')
    // Neither side, or only a standing right side: the left is still to make.
    expect(next([left], [left])).toBe(directionPartsStage('w'))
    expect(next([], [{ ...right, name: '대기-e', direction: { dir: 'e', of: '대기' } }])).toBe(directionPartsStage('w'))
    const step = (motion: MotionSummary) => characterSteps(view, [done, motion]).find(({ id }) => id === left.stageId)
    expect(step(left)).toMatchObject({ status: '지금', need: '그림 필요' })
    expect(step({ ...left, mirroredFrom: 'e' })).toMatchObject({ status: '선택' })
    expect(step({ ...left, mirroredFrom: 'e' })).not.toHaveProperty('need')
    expect(step({ ...left, mirroredFrom: 'e', hasDraft: true })).toMatchObject({ status: '선택', need: '확정 필요' })
  })

  it('방향 화면은 게임이 뒤집어 쓰는 쪽의 부위를 확정하라고 하지 않는다', () => {
    const right: MotionSummary = { ...walk, version: 1, hasDraft: false, stageId: 'motion-e', name: '걷기-e', direction: { dir: 'e', of: '걷기' } }
    const rows = (motions: MotionSummary[], base = 1) => renderToStaticMarkup(createElement(DirectionRows, {
      current: '07-directions', directions: { ...stage('07-directions', 1), directionBase: 's' }, slots: [], set: 'top-down', pictures: [],
      parts: [stage('06-parts', base), stage(directionPartsStage('e'), base), stage(directionPartsStage('w'))],
      motions, onStage: () => {}, onMotions: () => {}, motionWhy: null
    }))
    expect(rows([])).toContain('왼쪽 · 부위 확정 필요')
    expect(rows([right])).not.toContain('부위 확정 필요')
    expect(rows([], 0)).not.toContain('부위 확정 필요')
    // The parts row itself stays, to draw the left side apart.
    expect(rows([right])).toContain('왼쪽 · 만들기 전')
    expect(rows([{ ...right, name: '대기-e', direction: { dir: 'e', of: '대기' } }])).toContain('왼쪽 · 부위 확정 필요')
  })

  it('방향이 있으면 손질 확정부터 모형이 필요하다', () => {
    const status = (stages: StageView[]) => characterSteps({
      ...character([...stages, stage('mannequin')]), goal: 'move'
    }, []).find(s => s.kind === 'blocks')?.status
    const directions = stage('07-directions')
    expect(status([...drawing.slice(0, -1), stage('04-touch'), { ...directions, redoWhy: DIRECTIONS_MODEL_WHY }])).toBe('추천')
    expect(status([...drawing, directions])).toBe('필요')
    expect(status(drawing)).toBe('추천')
  })

  it('서 있기가 필요하면 모형만 필요하고 관절과 부위는 선택이다', () => {
    const kinds = (view: CharacterTasksView, required: boolean, motions: MotionSummary[] = []) =>
      characterSteps(view, motions, undefined, { initialStandRequired: required }).filter((s) => s.group === 'body').map((s) => s.status)
    const graphless = character(drawing)
    expect(kinds(graphless, true)).toEqual(['필요', '선택', '선택'])
    expect(characterSteps(graphless, [], undefined, { initialStandRequired: true }).find((s) => s.kind === 'blocks')).toMatchObject({ add: true })
    expect(nextAfterBasis('stand', characterSteps(graphless, [], undefined, { initialStandRequired: true }))).toBe('stand')
    expect(kinds(graphless, false)).toEqual(['선택', '선택', '선택'])
    expect(kinds({ ...character([...drawing, stage('mannequin', 1), stage('05-joints'), stage('06-parts')]), goal: 'move' }, true)).toEqual(['끝', '선택', '선택'])
    expect(kinds(character([...drawing, ...body(2)]), true)).toEqual(['끝', '끝', '끝'])
    expect(kinds(character([...drawing, stage('mannequin'), stage('05-joints'), stage('06-parts')]), true, [{ ...walk, name: '대기', version: 1 }]))
      .toEqual(['선택', '선택', '선택'])
  })

  it('기준 그림에 이름으로 붙은 대기가 있으면 보내기처럼 서 있기를 인정해 서 있기와 몸 칸을 「필요」로 만들지 않는다', () => {
    const view = { ...character(drawing), baseMotions: ['idle'] }
    const steps = characterSteps(view, [], undefined, { initialStandRequired: true })
    expect(steps.find((s) => s.kind === 'stand')?.status).toBe('끝')
    expect(steps.filter((s) => s.group === 'body').map((s) => s.status)).toEqual(['선택', '선택', '선택'])
    expect(nextAfterBasis('stand', steps)).toBe('send')
    expect(characterSteps(view, [{ ...walk, name: '대기' }], undefined, { initialStandRequired: true }).find((s) => s.kind === 'stand')?.status).toBe('지금')
    expect(standsInGame([], ['walk'])).toBe(false)
    expect(standsInGame([{ name: '대기', confirmed: true, direction: true }], [])).toBe(false)
    expect(standsInGame([{ name: ' Stand ', confirmed: true }], [])).toBe(true)
  })

  it('디자인 판과 별개로 고른 시안의 특징 기록과 이미지 개선을 구분한다', () => {
    const design = stage('01-design', 1)
    const record: DesignCandidateRedraw = {
      pose: 'free', style: null, styleUnreadable: false, asIsWhy: null, features: null, removed: [], running: null,
      last: null, received: null, improved: null, pixelization: { running: null, last: null, received: null }, use: 'preview'
    }
    const status = (skipped = false) => characterSteps(character([design]), [], undefined, { record, skipped }).slice(1, 3).map(s => s.status)
    expect(status()).toEqual(['추천', '추천'])
    record.features = []
    record.pixelization.running = { phase: 'draft', phaseAt: '', startedAt: '', runId: 'p',
      targetSize: { width: 64, height: 64, characterHeight: 56 } }
    expect(status()).toEqual(['끝', '선택'])
    record.pixelization.running = null
    record.running = { startedAt: '', runId: 'r' }
    expect(status()).toEqual(['끝', '지금'])
    record.running = null
    record.improved = { at: '', runId: 'r', src: 'a.png', hash: 'h' }
    expect(status()).toEqual(['끝', '끝'])
    expect(status(true)).toEqual(['끝', '선택'])
  })

  it('현재 디자인 판을 받은 앱 변환만 픽셀화가 끝난 것으로 표시한다', () => {
    const design = stage('01-design', 1)
    design.versions[0].candidateId = 'a'
    design.design = { pickedId: 'a', candidates: [], confirmed: [{ version: 1, candidateId: 'a' }] }
    const pixel = stage('02-pixel')
    const view = character([design, pixel])
    const status = (running?: ReadonlySet<string>) => characterSteps(view, [], running).find(s => s.kind === 'pixelize')?.status
    expect(status()).toBe('필요')
    pixel.state = 'working'
    pixel.draft = { documentHash: 'pixels', startedFrom: { assetId: 'a', stageId: '01-design', version: 1, hash: 'h1' },
      changedCells: 0, preview: null }
    expect(status()).toBe('끝')
    expect(status(new Set(['02-pixel']))).toBe('지금')
    design.design.pickedId = 'b'
    expect(status()).toBe('지금')
    pixel.versions = stage('02-pixel', 1).versions
    pixel.state = 'confirmed'
    expect(status()).toBe('필요')
    design.design.pickedId = 'a'
    pixel.state = 'working'
    design.versions = stage('01-design', 2).versions
    expect(status()).toBe('지금')
  })

  it('손질 작업본이 있어도 받은 픽셀화는 끝이고 새 결과를 받기 전에는 지금이다', () => {
    const pixel = stage('02-pixel')
    pixel.state = 'working'
    const targetSize = { width: 64, height: 64, characterHeight: 56 }
    const received = { runId: 'p', at: '', targetSize, source: 'a', sourceHash: 'h', draft: 'b', result: 'c', resultHash: 'i' }
    const record: DesignCandidateRedraw = {
      pose: 'free', style: null, styleUnreadable: false, asIsWhy: null, features: null, removed: [], running: null,
      last: null, received: null, improved: null, pixelization: { running: null, last: null, received }, use: 'redraw'
    }
    const status = () => characterSteps(character([pixel]), [], undefined, { record }).find(s => s.kind === 'pixelize')?.status
    expect(status()).toBe('끝')
    record.pixelization.running = { phase: 'draft', phaseAt: '', startedAt: '', runId: 'q', targetSize }
    expect(status()).toBe('지금')
    record.pixelization.running = null
    record.pixelization.last = { ...received, runId: 'q', state: 'ready' }
    expect(status()).toBe('지금')
  })

  it('앞 판을 고르기 전에는 작업본과 경고를 함께 표시한다', () => {
    const model = stage('mannequin')
    model.state = 'upstream-changed'
    model.draft = { documentHash: 'h', startedFrom: null, changedCells: 1, preview: null }
    const steps = characterSteps(character([...drawing, model]), [{ ...walk, version: 1, upstreamChanged: true }])
    for (const kind of ['blocks', 'motion']) {
      expect(steps.find(s => s.kind === kind)).toMatchObject({ status: '지금', stale: false, needsChoice: true })
    }
  })

  it('다른 방향의 실행은 지도에만 표시하고 지금 연 방향의 받기를 남긴다', () => {
    const step = characterSteps(character(drawing), [walk], new Set([walk.stageId])).find(s => s.kind === 'motion')!
    expect(step.running).toBe(true)
    const bar = (running: boolean, needsChoice = false, whole?: true) => renderToStaticMarkup(createElement(TodoBar, {
      step: { ...step, stale: needsChoice, needsChoice, whole }, current: step.id, keyboardTarget: { current: null }, running,
      state: '', next: { id: 'take', label: '받기', run: () => {} }, explain: () => {}, showBlock: () => {}
    }))
    expect(bar(false)).toContain('>받기</button>')
    expect(bar(true)).not.toContain('>받기</button>')
    expect(bar(true)).not.toContain('받을 결과 1')
    expect(bar(false, true)).toContain('어느 판을 쓸지 골라 주세요')
    // W148: the stage words start where the motion does.
    expect(bar(false)).toContain('계획 → 그림 → 특징 확인')
    expect(bar(false, false, true)).toContain('자세 → 그림 → 특징 확인')
    expect(characterSteps(character(drawing), [{ ...walk, whole: true }]).find((s) => s.kind === 'motion')).toMatchObject({ whole: true })
  })

  it('비어 있는 모형은 추천, 그래프에 없으면 선택 · 더하기', () => {
    const model = stage('mannequin')
    model.heldWhy = '손질 확정 전'
    const steps = characterSteps({ ...character([stage('01-design'), model]), goal: 'move' }, [])
    expect(steps[0].status).toBe('필요')
    expect(steps.find((s) => s.kind === 'blocks')).toMatchObject({ status: '추천', add: false, lockedWhy: model.heldWhy })
    expect(characterSteps(character(drawing), []).find((s) => s.kind === 'blocks')).toMatchObject({ status: '선택', add: true })
  })

  it('앱이 놓은 첫 모형은 손대기 전까지 하던 일로 세지 않는다 (W132)', () => {
    const model: StageView = { ...stage('mannequin'), state: 'working', draft: { matchesLatest: false } as StageView['draft'] }
    const status = (pose: 'fit' | 'calculate', blocks?: 'draft') => characterSteps({ ...character([...drawing, model]), goal: 'move', ...(blocks && { blocks }),
      pose: { status: pose } as CharacterTasksView['pose'] }, []).find((s) => s.kind === 'blocks')!.status
    expect(status('fit')).toBe('추천')
    expect(status('fit', 'draft')).toBe('지금')
    expect(status('calculate')).toBe('끝')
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
