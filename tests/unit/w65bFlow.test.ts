/// <reference path="../../src/renderer/env.d.ts" />
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ChecksCard, RigQualityCard } from '../../src/renderer/stage/Cards'
import { rigCheck } from '../../src/core/stages/rigStages'
import { pickGroups } from '../../src/renderer/stage/pickCards'
import { motionMatch } from '../../src/shared/bodyMotion'
import { bodyMotionDefaults } from '../../src/shared/bodyMotionDefaults'
import { initialFit } from '../../src/core/methods/pixel/mannequin'
import { blankImage } from '../../src/core/png'
import type { StageCheck, StageView } from '../../src/shared/stages'
import type { MotionDoc } from '../../src/shared/mannequinMotion'

// W65b: the flows the 녹슨 종탑 analysis found out of step (W64 analysis 장 3·4, W65 verify-B).

const shown = (element: React.ReactElement): string => renderToStaticMarkup(element).replaceAll('<!-- -->', '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

const stageWith = (id: string, checks: StageCheck[]): StageView => ({
  def: { id, label: id === '06-parts' ? '부위' : '정리', candidates: false },
  draft: { documentHash: 'h' }, confirmReason: { text: '까닭' },
  checks: { subject: { kind: 'draft' }, documentHash: 'h', checkedAt: '', checks }
}) as unknown as StageView

describe('W65b 부위 품질 카드와 검사가 같은 문제를 보인다', () => {
  it('「빈 몸통과 팔다리」가 막으면 카드도 그 줄을 「확정 막음」으로 보이고 까닭 칸으로 가는 단추를 둔다', () => {
    const stage = stageWith('06-parts', [
      rigCheck('brokenParts', false, '골반 보이는 칸 0칸: 그림의 칸이 모두 다른 부위에 들어갔습니다.', 'block'),
      rigCheck('emptyParts', true, '칸이 하나도 없는 부위 없음(가려진 칸 포함)')
    ])
    const text = shown(h(RigQualityCard, { stage, model: false, onModel: () => {} }))
    expect(text).toContain('빈 몸통과 팔다리 확정 막음')
    expect(text).toContain('빈 부위 통과')
    expect(text).toContain('확정 까닭 적기')
  })
})

describe('W65b 접힌 검사 글이 확정을 막는 것과 알림을 나눈다', () => {
  const folded = (checks: StageCheck[]): string =>
    shown(h(ChecksCard, { stage: stageWith('03-cleanup', checks), selected: null, onSelect: () => {}, recheck: null, folded: true, inTodo: false }))
  it('막는 검사가 모두 통과면 「확정 가능 · 알림 N개」', () => {
    expect(folded([rigCheck('a', true, '', 'block'), rigCheck('b', false, ''), rigCheck('c', false, ''), rigCheck('d', true, '')]))
      .toContain('확정 가능 · 알림 2개')
  })
  it('막는 검사가 실패면 「확정 막는 검사 N개 · 알림 M개」', () => {
    expect(folded([rigCheck('a', false, '', 'block'), rigCheck('a2', false, '', 'block'), rigCheck('b', false, '')]))
      .toContain('확정 막는 검사 2개 · 알림 1개')
  })
})

describe('W65b 동작 고르기: 이 몸에 안 맞는 동작은 「다른 몸의 동작」으로 묶고 내부 이름을 쓰지 않는다', () => {
  const fit = { ...initialFit({ template: 'quadruped', templateVersion: 1 }, { azimuth: 270, elevation: 0 }, blankImage(96, 96)), ground: { x: 48, y: 72 }, scale: 42 }
  // The app's 사람형 걷기 (the defaults list every built-in body's motions).
  const humanoid = (id: string): MotionDoc => bodyMotionDefaults([{
    id, label: id, version: 1, builtIn: true, problem: null, from: null, parts: 0, confirmed: { label: id, parts: 0 }, broken: []
  }]).find(({ doc }) => doc.template === 'humanoid' && doc.name === '걷기')!.doc

  it('사람형 동작을 네발에 맞출 수 없다는 글에 arm_r 같은 사슬 id가 없다', () => {
    // An attack needs the right arm (사슬 arm_r), which a 네발 body has not.
    const problem = motionMatch({ ...humanoid('humanoid'), requires: ['arm_r'] }, fit).problem
    expect(problem).toContain('사슬 오른 팔')
    expect(problem).not.toMatch(/\b[a-z]+_[a-z0-9_]+\b/)
  })

  it('기본 동작, 이 몸에 맞는 내 동작, 다른 몸의 동작(까닭마다 한 번)으로 나눈다', () => {
    const card = (kind: 'template' | 'library', id: string, otherBody = false, problem?: string) => ({ choice: { kind, id }, otherBody, problem })
    const why = '이 몸에는 두 마디 사슬 오른 팔이 없습니다'
    const groups = pickGroups([
      card('template', 'walk'), card('library', 'a'), card('library', 'b', true, why),
      card('library', 'c', true, why), card('library', 'd', true, '다른 까닭'), card('library', 'e', true)
    ])
    expect(groups.templates.map(({ choice }) => choice.id)).toEqual(['walk'])
    expect(groups.fits.map(({ choice }) => choice.id)).toEqual(['a'])
    expect(groups.otherCount).toBe(4)
    expect(groups.others.map(({ reason, cards }) => [reason, cards.map(({ choice }) => choice.id)])).toEqual([[why, ['b', 'c']], ['다른 까닭', ['d']], [null, ['e']]])
  })
})

describe('W65b 작은 글 고침', () => {
  it('다시 요청 단추가 실행 주체를 말한다', async () => {
    const { redoButtonText } = await import('../../src/renderer/stage/Cards')
    expect(redoButtonText({ type: 'app', job: 'script', name: '픽셀' }, false, '관절')).toBe('관절 다시 계산')
    const codex = { type: 'cli' as const, choice: { tool: 'codex' as const, account: null, model: null, effort: null } }
    expect(redoButtonText(codex)).toBe('Codex에 다시 요청')
    expect(redoButtonText(codex, true)).toBe('Codex와 agy에 다시 요청')
  })

  it('모형 편집기와 단계 화면이 검사 상태를 같은 말로 쓴다', async () => {
    const { checkStateWord } = await import('../../src/shared/stages')
    expect(checkStateWord({ ok: true, level: 'notice' })).toBe('통과')
    expect(checkStateWord({ ok: false, level: 'notice' })).toBe('알림')
    expect(checkStateWord({ ok: false, level: 'block' })).toBe('확정 막음')
  })

  it('뒤 단계까지 확정한 캐릭터에서 다른 시안을 고르면 뒤 단계를 다시 확인한다고 말한다', async () => {
    const { confirmText, stageSituation } = await import('../../src/renderer/stage/stageModel')
    const def = (id: string, label: string, candidates = false) => ({ id, label, branch: 'base', runner: 'ai', inputs: [], candidates, editable: false, autoNext: null })
    const version = (n: number) => ({ version: n, inputs: [], runId: null, committedAt: '', documentHash: `h${n}`, candidateId: 'c1', exported: false, preview: null })
    const view = (d: ReturnType<typeof def>, versions: ReturnType<typeof version>[], extra = {}) => ({
      assetId: 'a', def: d, state: 'confirmed', blocked: 0, versions, draft: null, upstream: [], design: null, checks: null, proposals: [], activeRunId: null, confirmWhy: null, redoWhy: null, ...extra
    }) as unknown as StageView
    const design = view(def('01-design', '디자인', true), [version(1)], { design: { candidates: [{ id: 'c1', number: 1 }, { id: 'c2', number: 2 }], pickedId: 'c2' } })
    const stages = [design, view(def('02-pixel', '픽셀'), [version(1)]), view(def('03-clean', '정리'), [version(1)]), view(def('04-touch', '손질'), [])]
    const s = stageSituation(design, { kind: 'character', method: 'pixel', stages: [] }, stages, [], new Map())
    // W66 T3-a: the line first says that picking the confirmed 시안 1 again keeps things as they were.
    expect(confirmText(s, '')).toBe('시안 2를 골라 두었습니다 · 확정하거나, 그대로 두려면 확정한 시안 1을 다시 고르세요. 시안 2를 확정하면 디자인 2판이 되고 픽셀·정리는 새 디자인으로 다시 확인할 차례가 됩니다. 지금 확정 판은 지우지 않습니다.')
  })

  it('소품 마무리의 저장 안 한 값을 저장된 값과 함께 쓴다', async () => {
    const { unsavedText } = await import('../../src/renderer/stage/kinds/KindCard')
    const fields = [
      { key: 'lightOn', label: '빛', kind: 'light-on' as const, empty: false, value: 'true', pick: null },
      { key: 'lightRadius', label: '빛 반지름 (px)', kind: 'light-radius' as const, empty: false, value: '96', pick: null }
    ]
    expect(unsavedText(fields, {})).toBe('')
    expect(unsavedText(fields, { lightRadius: '80' })).toBe('저장 안 한 값: 빛 반지름 (px) 96 → 80')
    expect(unsavedText(fields, { lightOn: 'false', lightRadius: '96' })).toBe('저장 안 한 값: 빛 켬 → 끔')
  })

  it('소품의 기본 부딪힘 영역은 위쪽 여유 아래 전체다(파이썬 default_placement와 같은 식)', async () => {
    const { defaultPropCollision } = await import('../../src/shared/kinds')
    const prop = { footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 1, view: 'side' } as Parameters<typeof defaultPropCollision>[0]
    expect(defaultPropCollision(prop)).toEqual({ x: 0, y: 16, width: 16, height: 16 })
  })

  it('마지막 보낸 묶음을 기준 그림과 동작마다 판으로 쓴다', async () => {
    const { lastSentText } = await import('../../src/shared/api')
    expect(lastSentText(null)).toBe('')
    expect(lastSentText({ exportVersion: 2, at: '', parts: [{ label: '기준 그림', version: 1 }, { label: '뛰기', version: 1 }] }))
      .toBe('마지막 보냄: 기준 그림 1판 · 뛰기 1판')
  })

  it('그림 검토는 캐릭터 부위 이름 중에서 고르게 한다', async () => {
    const { reviewPartWords } = await import('../../src/core/stages/motionRuns')
    const doc = { layers: [{ kind: 'rig-part', parts: [{ id: 'torso', name: '몸통' }, { id: 'arm_r', name: '오른 팔' }, { id: 'glow', name: '빛', role: 'fx' }] }] }
    expect(reviewPartWords(doc as never)).toBe('다음 중 하나를 글자 그대로: 몸통, 오른 팔, 전체')
    expect(reviewPartWords({ layers: [] } as never)).toBe('몸통, 앞팔, 전체 등')
  })
})

describe('W65b 리뷰 3: 동작 없이 서 있는 그림만 보낸 캐릭터도 마지막 보냄을 보인다', () => {
  it('기준 그림 판만 적는다', async () => {
    const { tempDir, tempLibrary, DARK, RED } = await import('./helpers')
    const { writeFile } = await import('node:fs/promises')
    const { join } = await import('node:path')
    const { blankImage, encodePng, setPixel } = await import('../../src/core/png')
    const { importPicture } = await import('../../src/core/importPicture')
    const { openAsset } = await import('../../src/core/asset')
    const { StageStore } = await import('../../src/core/stage')
    const { assetGameState, sendToGame } = await import('../../src/core/sendToGame')
    const lib = await tempLibrary()
    const image = blankImage(16, 16)
    for (let y = 4; y < 12; y++) for (let x = 5; x < 11; x++) setPixel(image, x, y, DARK)
    const path = join(await tempDir(), 'base.png')
    await writeFile(path, encodePng(image))
    const { assetId } = await importPicture(lib, path, { name: '서 있는 인형', palette: [DARK, RED] })
    await new StageStore(await openAsset(lib, assetId), '04-touch').commitVersion('human')
    expect(await sendToGame(lib, assetId, 1)).toEqual({ version: 1, exportVersion: 1 })
    expect((await assetGameState(lib, assetId)).exported).toMatchObject({ exportVersion: 1, parts: [{ label: '기준 그림', version: 1 }], newer: [] })
  }, 30_000)
})
