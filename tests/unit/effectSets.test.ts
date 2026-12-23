import { summarizeAssets } from '../../src/core/summary'
import type { EditChange } from '../../src/core/edits'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { readValueDraft, readValueVersion } from '../../src/core/effectAssets'
import {
  createEffectSet, effectSetsDir, effectSetView, listEffectSets, makeEffectSetVariant, makeEffectVariant, newPhaseEffect,
  readEffectSetVersion, redoEffectSet, saveEffectSetVersion, saveSetPreview, setPhaseEffect, setTravelPath, undoEffectSet, upgradePhase
} from '../../src/core/effectSets'
import type { Library } from '../../src/core/library'
import { documentHash, StageStore } from '../../src/core/stage'
import {
  duplicateStartShape, listStartShapes, moveStartShape, readStartShape, removeStartShape, renameStartShape, saveStartShapeFrom
} from '../../src/core/startShapes'
import { createEffectValues } from '../../src/core/methods/effectValues'
import { EFFECT_VALUES_STAGE } from '../../src/shared/effects/editor'
import { PARAM_SPECS } from '../../src/shared/effects/params'
import type { EffectFile } from '../../src/shared/effects/types'
import { effectColors, swapMap, templateEffect, templateSummary } from '../../src/shared/effectTemplates'
import { SET_PHASES, SET_TEMPLATES, type EffectSetFile } from '../../src/shared/effectSets'
import { tempLibrary } from './helpers'

/** Saves `change` on the value effect's working copy and confirms it as the next version. */
async function commitNext(lib: Library, assetId: string, change: (doc: EffectFile) => EffectFile): Promise<number> {
  const store = new StageStore<EffectFile>(await openAsset(lib, assetId), EFFECT_VALUES_STAGE)
  const before = (await store.readDraft()).document
  const after = change(structuredClone(before))
  await store.applyEdit({ author: 'human', baseHash: documentHash(before), changes: [effectValuesChange(before, after)] })
  return (await store.commitVersion('human')).version
}

/** The value editor's change record (`MethodChange` names only its type). */
const effectValuesChange = (before: EffectFile, after: EffectFile): EditChange => ({ type: 'effect-values', before, after } as EditChange)

describe('M33c 묶음 템플릿', () => {
  it('템플릿 4종의 값은 모두 값 범위 안이고, 만들어질 것을 단계 순서로 적는다', () => {
    for (const template of SET_TEMPLATES) {
      for (const phase of SET_PHASES) {
        const file = templateEffect(template, phase)
        if (!file) continue
        for (const layer of file.layers) {
          if (layer.style === 'stroke') throw new Error('템플릿에는 경로 선 층이 없습니다.')
          for (const spec of PARAM_SPECS[layer.style]) {
            const value = (layer.params as unknown as Record<string, number>)[spec.key]
            expect(value, `${template} ${phase} ${layer.style}.${spec.key}`).toBeGreaterThanOrEqual(spec.min)
            expect(value, `${template} ${phase} ${layer.style}.${spec.key}`).toBeLessThanOrEqual(spec.max)
          }
        }
      }
    }
    expect(templateSummary('fireball')).toEqual([
      { phase: 'cast', name: '시전 불꽃' }, { phase: 'travel', name: '불덩이 몸통(꼬리 포함)' }, { phase: 'hit', name: '맞은 자리 폭발' }
    ])
    expect(templateSummary('empty')).toEqual([])
  })

  it('불덩이를 고르면 값 이펙트 3개(각 판 1)와 묶음 판 1이 생긴다', async () => {
    const lib = await tempLibrary()
    const setId = await createEffectSet(lib, { template: 'fireball', name: '불덩이' })
    const view = await effectSetView(lib, setId)
    expect(view.file).toMatchObject({ name: '불덩이', version: 1, template: 'fireball', preview: { distance: 96, travelMs: 600 } })
    expect(view.phases.map((p) => [p.phase, p.name, p.method, p.ref?.version ?? null, p.newer])).toEqual([
      ['cast', '시전 불꽃', 'values', 1, null], ['travel', '불덩이 몸통', 'values', 1, null], ['hit', '맞은 자리 폭발', 'values', 1, null], ['end', null, null, null, null]
    ])
    expect(view.phases[1].effect).toMatchObject({ kind: 'values', file: { layers: [{ style: 'streak' }, { style: 'orb' }] } })
    expect(view.changed).toBe(false)
    expect(await listEffectSets(lib)).toMatchObject([{ setId, name: '불덩이', version: 1, filled: 3, newer: 0 }])
    const rows = await summarizeAssets(lib)
    expect(rows).toHaveLength(3)
    expect(rows.map((row) => row.exportText)).toEqual(Array(3).fill('묶음 불덩이 안 · 따로 보낼 필요 없음'))
  })
})

describe('M33c 묶음 판', () => {
  it('이전 묶음의 마지막 수정 시각을 최초 생성 시각으로 유지한다', async () => {
    const lib = await tempLibrary()
    const setId = await createEffectSet(lib, { template: 'slash', name: '이전 베기' })
    const path = join(effectSetsDir(lib), setId, 'set.json')
    const { createdAt, ...previous } = JSON.parse(await readFile(path, 'utf8')) as EffectSetFile
    // Two clock readings of one save: the second can be a moment later.
    const later = Date.parse(previous.updatedAt) - Date.parse(createdAt)
    expect(later).toBeGreaterThanOrEqual(0)
    expect(later).toBeLessThan(1000)
    const updatedAt = '2025-05-01T10:00:00.000Z'
    await writeFile(path, JSON.stringify({ ...previous, updatedAt }))
    expect(await listEffectSets(lib)).toMatchObject([{ setId, createdAt: updatedAt, changed: false }])

    await setPhaseEffect(lib, setId, 'end', previous.phases.hit!.assetId)
    expect(await listEffectSets(lib)).toMatchObject([{ setId, createdAt: updatedAt, changed: true }])
    await saveEffectSetVersion(lib, setId)
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ createdAt: updatedAt, version: 2 })
    expect((await readEffectSetVersion(lib, setId, 2)).createdAt).toBe(updatedAt)
  })

  it('고친 묶음을 판으로 저장하고 다시 열면 같은 판이고, 되돌리기는 저장한 판을 바꾸지 않는다', async () => {
    const lib = await tempLibrary()
    const setId = await createEffectSet(lib, { template: 'slash', name: '베기' })
    const hitId = (await effectSetView(lib, setId)).phases[2].ref!.assetId
    let view = await setPhaseEffect(lib, setId, 'end', hitId)
    expect(view.changed).toBe(true)
    expect(view.canUndo).toBe(true)
    view = await saveEffectSetVersion(lib, setId)
    expect(view.file.version).toBe(2)
    expect(view.changed).toBe(false)
    expect((await readEffectSetVersion(lib, setId, 2)).phases.end).toEqual({ assetId: hitId, version: 1 })
    expect((await readEffectSetVersion(lib, setId, 1)).phases.end).toBeNull()
    // Saving again without a change keeps the number.
    expect((await saveEffectSetVersion(lib, setId)).file.version).toBe(2)

    view = await undoEffectSet(lib, setId)
    expect(view.file.phases.end).toBeNull()
    expect(view.changed).toBe(true)
    expect((await readEffectSetVersion(lib, setId, 2)).phases.end).toEqual({ assetId: hitId, version: 1 })
    view = await redoEffectSet(lib, setId)
    expect(view.file.phases.end).toEqual({ assetId: hitId, version: 1 })
    expect(view.canRedo).toBe(false)

    // The preview is saved but is not an undo step and not a change to save.
    view = await saveSetPreview(lib, setId, { ...view.file.preview, distance: 120 })
    expect(view.file.preview.distance).toBe(120)
    expect(view.changed).toBe(false)
  })

  it('이펙트에 새 판이 생기면 「새 판 있음」이고, 올리기 전에는 묶음 판이 그대로다', async () => {
    const lib = await tempLibrary()
    const setId = await createEffectSet(lib, { template: 'fireball', name: '불덩이' })
    const travel = (await effectSetView(lib, setId)).phases[1].ref!
    expect(await commitNext(lib, travel.assetId, (doc) => ({ ...doc, layers: doc.layers.map((l) => ({ ...l, scale: 2 })) }))).toBe(2)

    let view = await effectSetView(lib, setId)
    expect(view.phases[1]).toMatchObject({ ref: { version: 1 }, latestVersion: 2, newer: 2 })
    expect(view.phases[1].effect).toMatchObject({ kind: 'values', file: { layers: [{ scale: 1 }, { scale: 1 }] } })
    expect(view.changed).toBe(false)
    expect(await listEffectSets(lib)).toMatchObject([{ newer: 1 }])

    view = await upgradePhase(lib, setId, 'travel')
    expect(view.phases[1]).toMatchObject({ ref: { version: 2 }, newer: null })
    expect(view.phases[1].effect).toMatchObject({ file: { layers: [{ scale: 2 }, { scale: 2 }] } })
    expect(view.changed).toBe(true)
    view = await undoEffectSet(lib, setId)
    expect(view.phases[1]).toMatchObject({ ref: { version: 1 }, newer: 2 })
  })

  it('날아감 길은 칸에 붙고, 곧게로 되돌리면 빠지며, 이펙트를 바꿔도 길은 남는다', async () => {
    const lib = await tempLibrary()
    const setId = await createEffectSet(lib, { template: 'fireball', name: '불덩이' })
    const castId = (await effectSetView(lib, setId)).phases[0].ref!.assetId
    let view = await setTravelPath(lib, setId, { pathId: 'arc', revision: 2 })
    expect(view.file.phases.travel?.path).toEqual({ pathId: 'arc', revision: 2 })
    view = await setPhaseEffect(lib, setId, 'travel', castId)
    expect(view.file.phases.travel).toEqual({ assetId: castId, version: 1, path: { pathId: 'arc', revision: 2 } })
    view = await setTravelPath(lib, setId, null)
    expect(view.file.phases.travel).toEqual({ assetId: castId, version: 1 })
  })

  it('[새로]는 시작 모양으로 값 이펙트(판 1)를 만들어 칸에 넣는다', async () => {
    const lib = await tempLibrary()
    const setId = await createEffectSet(lib, { template: 'empty', name: '빈 묶음' })
    const { view, assetId } = await newPhaseEffect(lib, setId, 'end', 'builtin-dust')
    expect(view.phases[3]).toMatchObject({ ref: { assetId, version: 1 }, name: '빈 묶음 사라짐', method: 'values' })
    expect((await readValueVersion(await openAsset(lib, assetId), 1)).layers.map((l) => l.style)).toEqual(['dust'])
  })
})

describe('M33c 색 변형', () => {
  it('미리 정한 맞바꾸기는 색상만 옮기고 흰색은 그대로 둔다', () => {
    const map = swapMap(['#ff7a1a', '#ffd27a', '#ffffff'], { kind: 'preset', preset: 'ice' })
    expect(map['#ffffff']).toBeUndefined()
    const oldSwap = { kind: 'preset', preset: 'shadow' } as unknown as Parameters<typeof swapMap>[1]
    expect(swapMap(['#ff7a1a'], oldSwap)).toEqual({})
    const blue = (hex: string): boolean => Number.parseInt(hex.slice(5, 7), 16) > Number.parseInt(hex.slice(1, 3), 16)
    expect(blue(map['#ff7a1a']) && blue(map['#ffd27a'])).toBe(true)
  })

  it('묶음 변형은 값 이펙트를 모두 새 에셋으로 복제하고 원본은 바꾸지 않는다', async () => {
    const lib = await tempLibrary()
    const setId = await createEffectSet(lib, { template: 'fireball', name: '불덩이' })
    const source = await effectSetView(lib, setId)
    const before = await Promise.all(source.phases.filter((p) => p.ref).map(async (p) => readValueDraft(await openAsset(lib, p.ref!.assetId))))

    const variantId = await makeEffectSetVariant(lib, setId, { name: '얼음덩이', swap: { kind: 'preset', preset: 'ice' } })
    const variant = await effectSetView(lib, variantId)
    expect(variant.file).toMatchObject({ name: '얼음덩이', version: 1, variantOf: { setId, version: 1, name: '불덩이' } })
    for (const [index, phase] of variant.phases.entries()) {
      const original = source.phases[index]
      if (!original.ref) {
        expect(phase.ref).toBeNull()
        continue
      }
      expect(phase.ref!.assetId).not.toBe(original.ref.assetId)
      const asset = await openAsset(lib, phase.ref!.assetId)
      expect(asset.meta.variantOf).toEqual({ assetId: original.ref.assetId, version: 1 })
      expect(asset.meta.name).toBe(`${original.name} (얼음덩이)`)
      const copy = await readValueVersion(asset, 1)
      expect(effectColors(copy)).not.toEqual(effectColors(before[index]))
      expect(copy.layers.map((l) => l.style)).toEqual(before[index].layers.map((l) => l.style))
    }
    const after = await Promise.all(source.phases.filter((p) => p.ref).map(async (p) => readValueDraft(await openAsset(lib, p.ref!.assetId))))
    expect(after).toEqual(before)
    expect((await effectSetView(lib, setId)).file).toEqual(source.file)

    // Changing the original later does not reach the variant.
    await commitNext(lib, source.phases[0].ref!.assetId, (doc) => ({ ...doc, layers: doc.layers.map((l) => ({ ...l, scale: 3 })) }))
    expect((await effectSetView(lib, variantId)).phases[0].effect).toMatchObject({ file: { layers: [{ scale: 1 }, { scale: 1 }] } })
  })

  it('이펙트 하나의 변형은 가장 새 판을 복제하고 「원본」을 적는다', async () => {
    const lib = await tempLibrary()
    const asset = await createEffectValues(lib, { name: '불꽃', startShape: 'sparks' })
    await expect(makeEffectVariant(lib, asset.meta.assetId, { name: '독 불꽃', swap: { kind: 'preset', preset: 'poison' } })).rejects.toThrow('판으로 저장한 뒤')
    await new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE).commitVersion('human')
    const id = await makeEffectVariant(lib, asset.meta.assetId, { name: '독 불꽃', swap: { kind: 'map', map: { '#ffd27a': '#7ee08f' } } })
    const variant = await openAsset(lib, id)
    expect(variant.meta).toMatchObject({ name: '독 불꽃', variantOf: { assetId: asset.meta.assetId, version: 1 } })
    expect((await readValueVersion(variant, 1)).layers[0].params).toMatchObject({ colors: ['#7ee08f', '#ffffff'] })
    expect((await readValueDraft(asset)).layers[0].params).toMatchObject({ colors: ['#ffd27a', '#ffffff'] })
  })
})

describe('M33c 시작 모양 관리', () => {
  it('기본 7종은 고치지 못하고 복제해서 고치며, 저장한 시작 모양은 숨긴 층을 뺀다', async () => {
    const lib = await tempLibrary()
    let list = await listStartShapes(lib)
    expect(list.map((s) => [s.id, s.builtin])).toEqual(['ring', 'dust', 'sparks', 'slash', 'lines', 'orb', 'streak'].map((s) => [`builtin-${s}`, true]))
    await expect(renameStartShape(lib, 'builtin-ring', '고리')).rejects.toThrow('복제해서')
    await expect(removeStartShape(lib, 'builtin-ring')).rejects.toThrow('지우지 못합니다')

    const copy = await duplicateStartShape(lib, 'builtin-ring')
    expect(copy.list.map((s) => s.id).slice(0, 2)).toEqual(['builtin-ring', copy.id])
    expect(copy.list[1]).toMatchObject({ name: '충격파 고리 복제', builtin: false, copiedFrom: '충격파 고리' })
    list = await renameStartShape(lib, copy.id, '큰 고리')
    expect(list[1].name).toBe('큰 고리')
    list = await moveStartShape(lib, copy.id, -1)
    expect(list.slice(0, 2).map((s) => s.id)).toEqual([copy.id, 'builtin-ring'])
    list = await moveStartShape(lib, copy.id, -1)
    expect(list[0].id).toBe(copy.id)

    const asset = await createEffectValues(lib, { name: '맞은 자리 불꽃', startShape: 'ring' })
    await commitNext(lib, asset.meta.assetId, (doc) => ({ ...doc, layers: [...doc.layers, { ...doc.layers[0], id: 'layer-2', hidden: true }] }))
    const saved = await saveStartShapeFrom(lib, { assetId: asset.meta.assetId, name: '푸른 불꽃 터짐' })
    expect(saved).toMatchObject({ builtin: false, from: { assetId: asset.meta.assetId, version: 1, name: '맞은 자리 불꽃' } })
    expect(saved.layers.map((l) => l.id)).toEqual(['layer-1'])
    list = await listStartShapes(lib)
    expect(list.at(-1)?.id).toBe(saved.id)
    expect(await readStartShape(lib, saved.id)).toEqual(saved)

    list = await removeStartShape(lib, copy.id)
    expect(list.map((s) => s.id)).not.toContain(copy.id)
    expect(list).toHaveLength(8)
    expect(JSON.parse(await readFile(join(lib.root, 'start-shapes', 'order.json'), 'utf8')).order).not.toContain(copy.id)
  })
})
