import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { KindRequestFile } from '../../src/core/kinds/registry'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { confirmStage, createCharacter, listStages, openStage } from '../../src/core/stages'
import { stageContext } from '../../src/core/stages/character'
import { createKindAsset, exportStageOf } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { saveStageArtifacts } from '../../src/core/stages/state'
import { summarizeAssets } from '../../src/core/summary'
import { sharedExportStage } from '../../src/cli/commands/mcp'
import type { KindSettings } from '../../src/shared/kinds'
import type { StageTarget } from '../../src/shared/stages'
import { DARK, RED, tempLibrary } from './helpers'

const item = (held: boolean, madeFor: string | null = null): KindSettings => ({ kind: 'item', item: { size: 32, held, madeFor } })
const prop: KindSettings = {
  kind: 'prop',
  prop: { footprint: { cols: 2, rows: 1 }, tileSize: 16, heightAllowance: 1, shadow: false, view: 'side', light: null, exitFrame: false }
}
const effect: KindSettings = { kind: 'effect', effect: { frameWidth: 48, frameHeight: 40, frameCount: 6, durationMs: 80, loop: true } }

async function make(settings: KindSettings) {
  const lib = await tempLibrary()
  const { asset, defaults } = await createKindAsset({ root: lib.root, name: '시험 물건', request: '작은 물건', gameId: null, settings })
  const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  return { lib, asset, defaults, target }
}

describe('M6a 종류 단계', () => {
  it('아이템은 01–04 뒤에 05 마무리, 들 캐릭터를 고르면 06 자세가 붙고 06을 보냅니다', async () => {
    const lib = await tempLibrary()
    const { asset: hero } = await createCharacter(lib.root, { name: '기사', request: '칼 든 기사', gameId: null })
    const { asset, defaults } = await createKindAsset({ root: lib.root, name: '칼', request: '짧은 칼', gameId: null, settings: item(true, hero.meta.assetId) })
    const { graph } = await listStages({ root: lib.root, assetId: asset.meta.assetId })
    expect(graph.stages.map(({ id }) => id)).toEqual(['01-design', '02-pixel', '03-clean', '04-touch', '05-item', '06-poses'])
    expect(graph.stages.find(({ id }) => id === '05-item')).toMatchObject({ runner: 'ai', inputs: ['04-touch'], kindPanel: 'item' })
    expect(graph.stages.find(({ id }) => id === '06-poses')).toMatchObject({ runner: 'ai', editable: true, kindPanel: 'poses' })
    expect(await exportStageOf(asset)).toBe('06-poses')
    expect(defaults).toMatchObject({ canvas: { width: 32, height: 32 }, characterHeight: 30, personSize: true })
    const saved = JSON.parse(await readFile(join(asset.dir, 'kind-request.json'), 'utf8')) as KindRequestFile
    expect(saved).toMatchObject({ schemaVersion: 1, fit: 'object', settings: item(true, hero.meta.assetId) })
  })

  it('들 캐릭터가 캐릭터가 아니거나 설정이 범위 밖이면 만들지 않습니다', async () => {
    const lib = await tempLibrary()
    const { asset: potion } = await createKindAsset({ root: lib.root, name: '물약', request: '빨간 물약', gameId: null, settings: item(false) })
    await expect(createKindAsset({ root: lib.root, name: '칼', request: '칼', gameId: null, settings: item(true, potion.meta.assetId) }))
      .rejects.toThrow('들 캐릭터는 이 라이브러리의 캐릭터 에셋으로 골라 주세요')
    await expect(createKindAsset({ root: lib.root, name: '칼', request: '칼', gameId: null, settings: item(false, potion.meta.assetId) }))
      .rejects.toThrow('손에 드는 물건일 때만')
    await expect(createKindAsset({ root: lib.root, name: '불', request: '불', gameId: null, settings: { kind: 'effect', effect: { ...effect.effect, frameCount: 65 } } }))
      .rejects.toThrow('프레임 수는 1부터 64장까지')
  })

  it('소품은 차지하는 칸과 위쪽 여유로 캔버스를 정하고 05 마무리를 보냅니다', async () => {
    const { asset, defaults } = await make(prop)
    expect(defaults.canvas).toEqual({ width: 32, height: 32 })
    expect(defaults.characterHeight).toBe(31)
    const { graph } = await listStages({ root: asset.lib.root, assetId: asset.meta.assetId })
    expect(graph.stages.at(-1)).toMatchObject({ id: '05-prop', runner: 'script', inputs: ['04-touch'], kindPanel: 'prop' })
    expect(await exportStageOf(asset)).toBe('05-prop')
  })

  it('이펙트는 03과 04 손질 없이 02 → 04 프레임 → 05 마무리이고, 02를 확정해도 03으로 이어 돌지 않습니다', async () => {
    const { asset, defaults } = await make(effect)
    const { graph } = await listStages({ root: asset.lib.root, assetId: asset.meta.assetId })
    expect(graph.stages.map(({ id }) => id)).toEqual(['01-design', '02-pixel', '04-frames', '05-effect'])
    expect(graph.stages[1].autoNext).toBeNull()
    expect(graph.stages[2]).toMatchObject({ inputs: ['02-pixel'], editable: true, kindPanel: 'effect-frames' })
    expect(defaults.canvas).toEqual({ width: 48, height: 40 })
  })

  it('05 마무리는 04 확정본으로 작업본을 열고, 마무리 검사를 하기 전에는 확정을 막습니다', async () => {
    const { asset, target } = await make(item(true))
    const doc = pixelDocument(32, 32, [DARK, RED])
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(doc, 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')

    const opened = await openStage(target('05-item'))
    expect(opened.draft).not.toBeNull()
    expect(opened.kindPanel).toMatchObject({ panel: 'item', finish: null, review: [] })
    expect(opened.checks?.checks.find(({ id }) => id === 'finish-run')).toMatchObject({ ok: false, level: 'block' })
    expect(opened.confirmWhy).toBe('확정을 막는 검사 문제를 고쳐 주세요.')

    const ctx = await stageContext(target('05-item'))
    await saveStageArtifacts(ctx, (await new StageStore<PixelDocument>(asset, '05-item').readDraft()).document, {
      checks: [], proposals: [], kind: { suggestedCollision: null, review: [] }
    })
    const judged = await openStage(target('05-item'))
    expect(judged.checks?.checks.find(({ id }) => id === 'finish-run')?.ok).toBe(true)
    expect(judged.confirmWhy).toBeNull()
    const confirmed = await confirmStage(target('05-item'), judged.draft!.documentHash)
    expect(confirmed.versions.map(({ version }) => version)).toEqual([1])
    expect(await exportStageOf(asset)).toBe('05-item')
  })

  it('마무리 검사 뒤 작업본을 바꾸면 「다시 검사 필요」로 막고 첫 실행이 아닙니다', async () => {
    const { asset, target } = await make(item(false))
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(32, 32, [DARK, RED]), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    const opened = await openStage(target('05-item'))
    expect(opened.kindPanel?.firstRun).toBe(true)

    const finish = new StageStore<PixelDocument>(asset, '05-item')
    const draft = await finish.readDraft()
    await saveStageArtifacts(await stageContext(target('05-item')), draft.document, { checks: [], proposals: [], kind: { suggestedCollision: null, review: [] } })
    await finish.replaceDraft(pixelDocument(32, 32, [RED, DARK]), 'human', draft.origin!, draft)
    const changed = await openStage(target('05-item'))
    expect(changed.checks?.checks.find(({ id }) => id === 'finish-run')).toMatchObject({ ok: false, amount: '다시 검사 필요' })
    expect(changed.kindPanel?.firstRun).toBe(false)
  })

  it('이펙트 04 프레임은 02 그림을 요청한 시간의 첫 컷으로 열고, 장 수가 모자라면 확정을 막습니다', async () => {
    const { asset, target } = await make(effect)
    const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
    await pixel.createDraft(pixelDocument(48, 40, [DARK, RED]), 'human', { inputs: [], startedFrom: null })
    await pixel.commitVersion('human')
    const opened = await openStage(target('04-frames'))
    const doc = (await new StageStore<PixelDocument>(asset, '04-frames').readDraft()).document
    expect(doc.frames.map(({ durationMs }) => durationMs)).toEqual([80])
    expect(opened.checks?.checks.find(({ id }) => id === 'frame-count')).toMatchObject({ ok: false, level: 'block', amount: '1/6장' })
    expect(opened.kindPanel?.firstRun).toBe(true)
    expect(opened.confirmWhy).toBe('확정을 막는 검사 문제를 고쳐 주세요.')
  })

  it('보낼 단계에 그림이 없으면 목록은 가장 가까운 앞 단계의 그림을 보입니다', async () => {
    const { lib, asset } = await make(item(false))
    expect((await summarizeAssets(lib))[0].previewPng).toBeNull()
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(32, 32, [DARK, RED]), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    const [row] = await summarizeAssets(lib)
    expect(row.stageLabel).toContain('05')
    expect(row.previewPng).not.toBeNull()
  })

  it('MCP 열쇠는 기본 단계가 다른 에셋을 단계 없이 함께 묶지 않습니다', async () => {
    const { lib, asset: chest } = await make(prop)
    const { asset: hero } = await createCharacter(lib.root, { name: '기사', request: '기사', gameId: null })
    expect(await sharedExportStage([chest])).toBe('05-prop')
    await expect(sharedExportStage([hero, chest])).rejects.toThrow('에셋마다 기본 단계가 다릅니다(기사 04-touch, 시험 물건 05-prop)')
  })
})
