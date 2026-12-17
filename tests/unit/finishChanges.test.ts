import { describe, expect, it } from 'vitest'
import { applyValueChange } from '../../src/core/edits'
import { compareFinish, finishEdit, finishProblem, finishScopeProblem, finishTake, readFinish } from '../../src/core/kinds/finishChanges'
import { parsePixelDocument } from '../../src/core/methods/pixel/document'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { documentHash, StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { setFinish } from '../../src/core/stages/state'
import { pixelDocument } from '../../src/core/stages/pictures'
import type { KindFinish, PoseCell, WeaponPose } from '../../src/shared/kinds'
import { DARK, RED, tempLibrary } from './helpers'

const doc = pixelDocument(32, 32, [DARK, RED])
const grip = (x: number, y: number): KindFinish => ({ kind: 'item', grip: { x, y } })
const pose = (grip: PoseCell['grip'], tip: PoseCell['tip'] = null): PoseCell => ({ frameId: doc.frames[0].id, grip, tip })
const poses = (held: PoseCell): KindFinish => ({
  kind: 'poses',
  poses: { held, raised: pose(null), swing_a: pose(null), swing_b: pose(null) } satisfies Record<WeaponPose, PoseCell>
})

describe('M6a 마무리 값 (finishChanges)', () => {
  it('값 편집 하나로 넣고 되돌립니다', () => {
    const change = finishEdit(doc, grip(7, 20))
    expect(change).toEqual({ type: 'value', path: ['finish'], before: null, after: grip(7, 20) })
    const set = applyValueChange(doc, change, 'forward')
    expect(readFinish(set)).toEqual(grip(7, 20))
    expect(readFinish(applyValueChange(set, change, 'backward'))).toBeNull()
  })

  it('단계와 다른 종류, 그림 밖의 점, 문서에 없는 컷은 거절합니다', () => {
    expect(finishProblem(doc, grip(7, 20), 'item')).toBeNull()
    expect(finishProblem(doc, grip(7, 20), 'prop')).toBe('이 단계에는 소품의 마무리 값만 넣습니다')
    expect(finishProblem(doc, grip(32, 0), 'item')).toContain('그림 밖입니다')
    expect(finishProblem(doc, { kind: 'prop', anchor: { x: 32, y: 32 }, collision: { x: 0, y: 30, width: 32, height: 2 }, light: null }, 'prop')).toBeNull()
    expect(finishProblem(doc, { kind: 'prop', anchor: { x: 16, y: 32 }, collision: { x: 1, y: 30, width: 32, height: 2 }, light: null }, 'prop'))
      .toBe('부딪히는 영역이 그림 밖으로 나갑니다')
    expect(finishProblem(doc, poses({ frameId: 'nope', grip: null, tip: null }), 'poses')).toContain('문서에 없습니다')
  })

  it('열쇠 범위 밖의 마무리 값은 바꾸지 않습니다', () => {
    expect(finishScopeProblem(null, grip(1, 1), { cells: false, finish: { kind: 'grip' } })).toBeNull()
    expect(finishScopeProblem(null, grip(1, 1), { cells: true, finish: null })).toBe('이 실행은 마무리 값을 바꿀 수 없습니다')
    const now = poses(pose(null))
    const scope = { cells: true, finish: { kind: 'poses' as const, poses: ['held' as const] } }
    expect(finishScopeProblem(now, poses(pose({ x: 3, y: 4 }, { x: 9, y: 9 })), scope)).toBeNull()
    expect(finishScopeProblem(now, poses({ frameId: 'other', grip: null, tip: null }), scope)).toContain('컷은 바꿀 수 없습니다')
    expect(finishScopeProblem(now, poses(pose(null)), { cells: true, finish: { kind: 'poses', poses: ['raised'] } })).toBeNull()
  })

  it('AI가 바꾼 값은 사람이 그사이 고치지 않았을 때만 통째로 받아들입니다', () => {
    expect(compareFinish(grip(7, 20), grip(7, 20), grip(1, 1))).toBeNull()
    expect(compareFinish(grip(7, 20), grip(8, 21), grip(7, 20))).toEqual({ text: '잡는 점 (7, 20) → (8, 21)', takeable: true, why: null })
    expect(compareFinish(null, grip(8, 21), grip(2, 2))).toMatchObject({
      text: '잡는 점 없음 → (8, 21)', takeable: false,
      why: '실행을 시작한 뒤 잡는 점을 옮겨서 AI가 정한 값을 넣지 않았습니다. 그림 칸만 받아들이거나 실행을 다시 하세요'
    })
    expect(compareFinish(poses(pose(null)), poses(pose({ x: 1, y: 1 })), poses(pose(null)))?.text).toBe('자세 1개의 점이 바뀜')
    // 흠 11: 스크립트가 정한 소품과 이펙트 값도 글로 보입니다.
    const prop = (x: number): KindFinish => ({ kind: 'prop', anchor: { x, y: 32 }, collision: { x: 2, y: 20, width: 28, height: 12 }, light: null })
    expect(compareFinish(null, prop(16), null)?.text).toBe('기준점 (16, 32) · 부딪히는 영역 (2, 20) 28×12 · 빛 없음')
    expect(compareFinish(prop(16), prop(15), prop(16))?.text).toBe('기준점 (16, 32) → (15, 32)')
    expect(compareFinish(null, { kind: 'effect', anchor: { x: 8, y: 8 }, loop: true }, null)?.text).toBe('기준점 (8, 8) · 반복 함')
    const mine = applyValueChange(doc, finishEdit(doc, grip(7, 20)), 'forward')
    expect(finishTake(grip(7, 20), grip(8, 21), mine)).toEqual({ type: 'value', path: ['finish'], before: grip(7, 20), after: grip(8, 21) })
    expect(finishTake(null, grip(8, 21), mine)).toBeNull()
  })

  it('문서를 읽을 때 마무리 값을 그대로 두고, 없는 컷을 가리키는 자세는 거절합니다', () => {
    const prop: KindFinish = { kind: 'prop', anchor: { x: 16, y: 32 }, collision: { x: 0, y: 30, width: 32, height: 2 }, light: { color: '#ffcc66', radius: 4.5, at: { x: 16, y: 8 } } }
    for (const finish of [grip(7, 20), prop, poses(pose({ x: 1, y: 2 }, null)), { kind: 'effect', anchor: { x: 24, y: 20 }, loop: false } satisfies KindFinish]) {
      expect(parsePixelDocument(JSON.parse(JSON.stringify({ ...doc, finish }))).finish).toEqual(finish)
    }
    expect(parsePixelDocument(JSON.parse(JSON.stringify(doc))).finish).toBeUndefined()
    expect(() => parsePixelDocument({ ...doc, finish: poses({ frameId: 'nope', grip: null, tip: null }) })).toThrow('문서에 없는 컷 nope')
  })
})

async function tilesetWeightsDraft() {
  const { root } = await tempLibrary()
  const { asset } = await createKindAsset({ root, name: '타일셋', request: '두 재질', gameId: null,
    settings: { kind: 'tileset', tileset: { tileSize: 16, view: 'top-down', layout: 16,
      upper: { source: 'words', description: '풀' }, lower: { source: 'words', description: '흙' } } } })
  const draft = pixelDocument(16, 16, [DARK, RED])
  draft.frames = Array.from({ length: 17 }, (_, i) => ({ id: `f${i + 1}`, durationMs: 100 }))
  const finish = { kind: 'tileset', tiles: draft.frames.slice(0, 16).map(({ id }) => id), lower: null,
    variants: { upper: ['f17'], lower: [] }, weights: { upper: [3, 2], lower: [1] }, harmonized: null } satisfies KindFinish
  draft.finish = finish
  const target = { root, assetId: asset.meta.assetId, stageId: '05-tileset' }
  const store = new StageStore<PixelDocument>(asset, target.stageId)
  await store.createDraft(draft, 'human')
  return { store, target, finish, hash: documentHash(draft) }
}

describe('타일셋 재질별 변형 비율', () => {
  it('0이 섞인 비율을 저장하고 다시 읽습니다', async () => {
    const { store, target, finish, hash } = await tilesetWeightsDraft()
    const weights = { upper: [0, 4_294_967_295], lower: [1] }
    await setFinish(target, { ...finish, weights }, hash)
    expect((await store.readDraft()).document.finish).toEqual({ ...finish, weights })
  })

  it('한쪽 합이 0이면 거절하고 이전 비율을 유지합니다', async () => {
    const { store, target, finish, hash } = await tilesetWeightsDraft()
    for (const weights of [{ upper: [0, 0], lower: [1] }, { upper: [3, 2], lower: [0] }]) {
      await expect(setFinish(target, { ...finish, weights }, hash)).rejects.toThrow('재질별 비율 합은 1–4,294,967,295여야 합니다.')
    }
    expect((await store.readDraft()).document.finish).toEqual(finish)
  })
})
