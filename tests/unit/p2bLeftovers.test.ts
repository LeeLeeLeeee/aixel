import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { blankImage, setPixel } from '../../src/core/png'
import { modelOverlapCheck } from '../../src/core/stages/rigStages'
import type { MannequinFit } from '../../src/shared/mannequin'
import type { StageDef, StageGraph, StageView } from '../../src/shared/stages'
import { stageSituation } from '../../src/renderer/stage/stageModel'

/** 받침 있는 마지막 글자 뒤엔 은, 없으면 는 (시험이 따로 셈). */
const topic = (word: string): string => ((word.charCodeAt(word.length - 1) - 0xac00) % 28 === 0 ? '는' : '은')

describe('p2b 2: 이름 뒤 조사를 받침에 맞춘다', () => {
  it('관절 단계의 가려진 부위 글이 「왼 위팔는」이 아니라 받침대로 조사를 붙인다', () => {
    const body = blankImage(64, 64)
    for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(body, x, y, '#c0602e')
    // Side view, arms down: the far arm hides behind the body.
    const fit: MannequinFit = { ...initialFit('humanoid', { azimuth: 270, elevation: 0 }, body), rest: {} }
    const text = modelOverlapCheck(fit, guideImage(fit, fit.rest, 64, 64, { joints: false }), 'f').text
    const m = /가려 보이지 않는 부위 (.+?)(은|는) 부위 단계에서/.exec(text)
    expect(m, text).not.toBeNull()
    expect(m![2]).toBe(topic(m![1]))
  })
})

describe('p2b 1: 사용자 글에 단계 번호를 쓰지 않는다', () => {
  // Strings people read, in the files 2판 left numbers in; AI prompts and code comments are not scanned.
  const files = [
    'src/renderer/stage/StageScreen.tsx', 'src/renderer/mannequin/ElevationChoices.tsx', 'src/core/bodyPlanCharacter.ts',
    'src/core/partsToBody.ts', 'src/core/methods/pixel/mannequinRig.ts', 'src/core/stages/state.ts', 'src/main/stages.ts',
    'src/main/sceneEditor.ts', 'src/main/runner/runner.ts', 'src/shared/partsToBody.ts', 'python/stage.py', 'python/kinds_material.py', 'python/tile_fit.py'
  ]
  const numbered = /(['"`])(?:(?!\1).)*?(?<![\d.\-:×x/])0[1-9](?:를|을|에서|에 |의 | 그림| 위| 변환| 확정| 판| 시안| 견본| 동작은| 레이어|–0[1-9])(?:(?!\1).)*\1/
  it.each(files)('%s', (file) => {
    const lines = readFileSync(join(__dirname, '../..', file), 'utf-8').split('\n')
      .filter((line) => !/^\s*(\/\/|\*|\/\*|#)/.test(line) && !line.includes('prompt') && !line.includes('"""'))
    const hits = lines.filter((line) => numbered.test(line))
    expect(hits).toEqual([])
  })
})

describe('p2b 3: 「다음 단계로」는 확정한 단계를 건너뛴다', () => {
  const def = (id: string, label: string): StageDef => ({ id, label, branch: 'base', runner: 'script', inputs: [], candidates: false, editable: false, autoNext: null })
  const done = (d: StageDef, state: StageView['state'] = 'confirmed'): StageView => ({
    assetId: 'a1', def: d, state, blocked: 0, upstream: [], design: null, checks: null, proposals: [], activeRunId: null, confirmWhy: null, redoWhy: null,
    versions: [{ version: 1, inputs: [], runId: null, committedAt: '2026-12-11T00:00:00Z', documentHash: 'h1', candidateId: null, exported: false, preview: null }],
    draft: { documentHash: 'h1', startedFrom: null, changedCells: 0, preview: null }
  })
  const TOUCH = def('04-touch', '손질'), MODEL = def('mannequin', '모형'), JOINTS = def('05-joints', '관절'), PARTS = def('06-parts', '부위')
  const graph: StageGraph = { kind: 'character', method: 'pixel', stages: [] }
  const following = (stages: StageView[]) => stageSituation(stages[0], graph, stages, [], new Map())?.following?.def.label

  it('손질을 다시 열어도 모형 v1을 확정했으면 「다음 단계로 · 모형」이 아니다', () => {
    expect(following([done(TOUCH), done(MODEL), done(JOINTS, 'empty'), done(PARTS, 'empty')])).toBe('관절')
  })
  it('뒤 단계가 모두 확정이면 마지막 단계(보내는 곳)로 간다', () => {
    expect(following([done(TOUCH), done(MODEL), done(JOINTS), done(PARTS)])).toBe('부위')
  })
  it('바로 뒤 단계가 아직이면 그대로 바로 뒤', () => {
    expect(following([done(TOUCH), done(MODEL, 'working'), done(JOINTS, 'empty')])).toBe('모형')
  })
})
