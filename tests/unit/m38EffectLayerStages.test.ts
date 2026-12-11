import { describe, expect, it } from 'vitest'
import { openStage, listStages, setLayered, undoFinish, confirmStage } from '../../src/core/stages'
import { createKindAsset, exportStageOf } from '../../src/core/stages/kinds'
import { documentHash, StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import type { KindSettings } from '../../src/shared/kinds'
import type { StageTarget } from '../../src/shared/stages'
import { tempLibrary } from './helpers'
import { listEffectTemplates, moveEffectTemplate, removeEffectTemplate, renameEffectTemplate, saveEffectTemplateFrom } from '../../src/core/effectLayerTemplates'
import { openLibrary } from '../../src/core/library'

const effect = (width = 80, height = 40): Extract<KindSettings, { kind: 'effect' }> => ({
  kind: 'effect', effect: { frameWidth: width, frameHeight: height, frameCount: 4, durationMs: 100, loop: false }
})

async function make(template: 'magic-circle' | 'explosion' | 'empty' = 'magic-circle', width = 80, height = 40) {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({ root: lib.root, name: '마법진', request: '불의 마법진', gameId: null, settings: effect(width, height), layered: { template } })
  const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  return { lib, asset, target }
}

describe('M38 레이어 이펙트 단계', () => {
  it('레이어 이펙트는 레이어 편집 한 단계이고 그 단계를 보냅니다. 옛 이펙트는 그대로입니다', async () => {
    const { asset } = await make()
    const { graph } = await listStages({ root: asset.lib.root, assetId: asset.meta.assetId })
    expect(graph.stages.map(({ id }) => id)).toEqual(['04-layers'])
    expect(graph.stages[0]).toMatchObject({ label: '레이어 편집', runner: 'human', inputs: [], editable: true, kindPanel: 'layers' })
    expect(await exportStageOf(asset)).toBe('04-layers')

    const lib = await tempLibrary()
    const { asset: plain } = await createKindAsset({ root: lib.root, name: '불꽃', request: '불꽃', gameId: null, settings: effect(32, 32) })
    expect((await listStages({ root: lib.root, assetId: plain.meta.assetId })).graph.stages.map(({ id }) => id)).toEqual(['01-design', '02-pixel', '04-frames', '05-effect'])
  })

  it('처음 작업본은 템플릿 문서이고, 단계 화면은 이펙트 갈래를 받습니다', async () => {
    const { target } = await make()
    const opened = await openStage(target('04-layers'))
    const view = opened.kindPanel?.layered
    expect(view?.kind).toBe('effect')
    expect(view?.doc.anchor).toEqual({ x: 40, y: 20 })
    expect(view?.doc.layers.map((layer) => layer.id)).toEqual(['rise', 'band', 'rune'])
    expect(view?.doc.layers.every((layer) => layer.play)).toBe(true)
  })

  it('기준점 옮기기는 되돌릴 수 있는 한 편집이고, 이펙트 규칙으로 막습니다', async () => {
    const { asset, target } = await make()
    const t = target('04-layers')
    const store = new StageStore<PixelDocument>(asset, '04-layers')
    const before = (await store.readDraft()).document
    const doc = before.layered!
    const moved = await setLayered(t, documentHash(before), { ...doc, anchor: { x: 30, y: 25 } }, '기준점 (40, 20) → (30, 25)')
    expect(moved.kindPanel?.layered?.doc.anchor).toEqual({ x: 30, y: 25 })
    const after = (await store.readDraft()).document
    await expect(setLayered(t, documentHash(after), { ...after.layered!, layers: after.layered!.layers.map((l, i) => i === 0 ? { ...l, id: '1-rise' } : l) }, 'id'))
      .rejects.toThrow('레이어 이름표(id)는 영문 소문자로 시작해야 합니다: 1-rise')
    const undone = await undoFinish(t, documentHash(after))
    expect(undone.kindPanel?.layered?.doc.anchor).toEqual({ x: 40, y: 20 })
  })

  it('템플릿과 다른 캔버스면 기준점은 가운데, 빈 문서는 레이어 없이 열고 확정할 수 있습니다', async () => {
    const { target } = await make('explosion', 96, 80)
    expect((await openStage(target('04-layers'))).kindPanel?.layered?.doc.anchor).toEqual({ x: 48, y: 40 })
    const empty = await make('empty', 32, 32)
    const opened = await openStage(empty.target('04-layers'))
    expect(opened.kindPanel?.layered?.doc).toMatchObject({ layers: [], anchor: { x: 16, y: 16 } })
    const confirmed = await confirmStage(empty.target('04-layers'), opened.draft!.documentHash)
    expect(confirmed.versions.map((row) => row.version)).toEqual([1])
  })

  it('소품 템플릿으로 이펙트를, 이펙트 템플릿으로 소품을 만들지 않습니다', async () => {
    const lib = await tempLibrary()
    await expect(createKindAsset({ root: lib.root, name: '폭포', request: '폭포', gameId: null, settings: effect(), layered: { template: 'waterfall' } }))
      .rejects.toThrow('이 템플릿은 소품용입니다.')
    await expect(createKindAsset({
      root: lib.root, name: '마법진', request: '마법진', gameId: null,
      settings: { kind: 'prop', prop: { footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 1, shadow: false, view: 'side', light: null, exitFrame: false } },
      layered: { template: 'magic-circle' }
    })).rejects.toThrow('이 템플릿은 이펙트용입니다.')
  })

  it('이펙트 템플릿: 기본 둘 다음에 내가 저장한 것, 그림은 빼고 기준점과 캔버스를 담음, 소품 템플릿과 섞이지 않음', async () => {
    const { lib, asset } = await make('explosion', 96, 80)
    const library = await openLibrary(lib.root)
    expect((await listEffectTemplates(library)).map((t) => t.id)).toEqual(['builtin-magic-circle', 'builtin-explosion'])
    const saved = await saveEffectTemplateFrom(library, { assetId: asset.meta.assetId, name: '큰 폭발' })
    expect(saved).toMatchObject({ builtin: false, template: 'empty', canvas: { width: 96, height: 80 }, anchor: { x: 48, y: 40 } })
    expect(saved.layers.every((layer) => layer.play)).toBe(true)
    const listed = await listEffectTemplates(library)
    expect(listed.map((t) => t.name)).toEqual(['마법진', '폭발', '큰 폭발'])
    // 내 템플릿으로 새 이펙트를 만들면 같은 레이어와 기준점으로 시작합니다.
    const { asset: again } = await createKindAsset({ root: lib.root, name: '또 폭발', request: '폭발', gameId: null, settings: effect(96, 80),
      layered: { template: 'empty', own: { id: saved.id, name: saved.name, anchor: saved.anchor, canvas: saved.canvas, layers: saved.layers } } })
    const view = (await openStage({ root: lib.root, assetId: again.meta.assetId, stageId: '04-layers' })).kindPanel?.layered
    expect(view?.doc.anchor).toEqual({ x: 48, y: 40 })
    expect(view?.doc.layers.map((layer) => layer.id)).toEqual(saved.layers.map((layer) => layer.id))
    expect((await removeEffectTemplate(library, saved.id)).map((t) => t.id)).toEqual(['builtin-magic-circle', 'builtin-explosion'])
    await expect(removeEffectTemplate(library, 'builtin-explosion')).rejects.toThrow('기본 템플릿은 지우지 못합니다.')
  })

  it('M45 내가 만든 이펙트 템플릿만 이름과 순서를 바꾸고, 기본 템플릿은 맨 위에 그대로 둡니다', async () => {
    const { lib, asset } = await make('explosion', 96, 80)
    const library = await openLibrary(lib.root)
    const first = await saveEffectTemplateFrom(library, { assetId: asset.meta.assetId, name: '큰 폭발' })
    const second = await saveEffectTemplateFrom(library, { assetId: asset.meta.assetId, name: '작은 폭발' })
    expect((await renameEffectTemplate(library, first.id, '  불꽃 폭발 ')).map((t) => t.name)).toEqual(['마법진', '폭발', '불꽃 폭발', '작은 폭발'])
    expect((await moveEffectTemplate(library, second.id, -1)).map((t) => t.name)).toEqual(['마법진', '폭발', '작은 폭발', '불꽃 폭발'])
    // 내 템플릿의 맨 위에서 더 올려도 기본 템플릿 위로 가지 않습니다.
    expect((await moveEffectTemplate(library, second.id, -1)).map((t) => t.name)).toEqual(['마법진', '폭발', '작은 폭발', '불꽃 폭발'])
    expect((await listEffectTemplates(library)).map((t) => t.name)).toEqual(['마법진', '폭발', '작은 폭발', '불꽃 폭발'])
    await expect(renameEffectTemplate(library, 'builtin-explosion', '펑')).rejects.toThrow('기본 템플릿은 이름을 바꾸지 못합니다.')
    await expect(moveEffectTemplate(library, 'builtin-explosion', 1)).rejects.toThrow('기본 템플릿은 순서를 바꾸지 못합니다.')
    await expect(renameEffectTemplate(library, first.id, ' ')).rejects.toThrow('템플릿 이름을 적어 주세요.')
  })
})
