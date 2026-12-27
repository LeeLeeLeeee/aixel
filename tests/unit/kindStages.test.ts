import { readFile } from 'node:fs/promises'
import { assetPaths, openAsset, saveAssetMeta } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths } from '../../src/core/library'
import { createEffectValues } from '../../src/core/methods/effectValues'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { KindRequestFile } from '../../src/core/kinds/registry'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { chooseUpstream, confirmStage, createCharacter, listStages, openStage, setFinish, undoFinish } from '../../src/core/stages'
import { takeRun } from '../../src/core/aiDraft'
import { applyValueChange } from '../../src/core/edits'
import { finishEdit } from '../../src/core/kinds/finishChanges'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { sendToGame } from '../../src/core/sendToGame'
import { documentHash } from '../../src/core/stage'
import { PROP_LIGHT_COLORS, type KindFinish } from '../../src/shared/kinds'
import { propFinishChanges } from '../../src/shared/propFinish'
import { stageContext } from '../../src/core/stages/character'
import { createKindAsset, exportStageOf } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { acceptPixelStage, prepareStageRun, runPixelStage } from '../../src/core/stages/runs'
import { saveStageArtifacts } from '../../src/core/stages/state'
import { summarizeAssets } from '../../src/core/summary'
import { sharedExportStage } from '../../src/cli/commands/mcp'
import type { KindSettings } from '../../src/shared/kinds'
import type { StageTarget } from '../../src/shared/stages'
import { DARK, RED, tempDir, tempLibrary } from './helpers'
import { EditorSession } from '../../src/main/editorService'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const item = (held: boolean, madeFor: string | null = null): KindSettings => ({ kind: 'item', item: { size: 32, held, madeFor } })
const prop: KindSettings = {
  kind: 'prop',
  prop: { footprint: { cols: 2, rows: 1 }, tileSize: 16, heightAllowance: 1, view: 'side', light: null, exitFrame: false }
}
const effect: KindSettings = { kind: 'effect', effect: { frameWidth: 48, frameHeight: 40, frameCount: 6, durationMs: 80, loop: true } }
const pythonPath = process.env.AIXEL_TEST_PYTHON

async function make(settings: KindSettings) {
  const lib = await tempLibrary()
  const { asset, defaults } = await createKindAsset({ root: lib.root, name: '시험 물건', request: '작은 물건', gameId: null, settings })
  const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  return { lib, asset, defaults, target }
}

describe('M6a 종류 단계', () => {
  it('새 에셋은 만든 때의 시점을 저장하고 빈 옛 값은 저장해도 비워 둔다', async () => {
    const lib = await tempLibrary()
    const profile = {
      schemaVersion: 1 as const, gameId: 'A', version: 1, camera: 'quarter' as const, view: 'top' as const,
      tileSize: null, palette: null, style: null, referenceHeight: 32, characters: [], items: []
    }
    const profileFile = join(libraryPaths.profiles(lib.root), 'A.json')
    await writeJsonAtomic(profileFile, profile)
    const { asset: character } = await createCharacter(lib.root, { name: '기사', request: '기사', gameId: 'A' })
    const create = { root: lib.root, name: '시험', request: '시험', gameId: 'A' }
    const saved = await Promise.all([
      createKindAsset({ ...create, settings: item(false) }),
      createKindAsset({ ...create, name: '두 번째', settings: item(false) }),
      createKindAsset({ ...create, settings: effect }),
      createKindAsset({ ...create, settings: effect, viewpoint: 'side' })
    ])
    const values = await createEffectValues(lib, { name: '값 이펙트', profile })
    await writeJsonAtomic(profileFile, { ...profile, version: 2, camera: 'side', view: 'side' })
    for (const asset of [character, ...saved.slice(0, 3).map(entry => entry.asset), values]) {
      expect((await openAsset(lib, asset.meta.assetId)).meta.viewpoint).toBe('quarter')
    }
    expect((await openAsset(lib, saved[3].asset.meta.assetId)).meta.viewpoint).toBe('side')
    const { viewpoint, ...legacy } = character.meta
    expect(viewpoint).toBe('quarter')
    await writeJsonAtomic(assetPaths.meta(character.dir), legacy)
    const opened = await openAsset(lib, character.meta.assetId)
    opened.meta.name = '이름을 고친 기사'
    await saveAssetMeta(opened)
    expect(JSON.parse(await readFile(assetPaths.meta(character.dir), 'utf8'))).not.toHaveProperty('viewpoint')
  })

  it('첫 시안 요청 글을 바꿀 때 소품 설정과 참조를 보존한다', async () => {
    const { asset, target } = await make(prop)
    const saved = async () => JSON.parse(await readFile(join(asset.dir, 'kind-request.json'), 'utf8')) as KindRequestFile
    const before = await saved()
    const prepared = await prepareStageRun({
      target: target('01-design'), task: { kind: 'stage', design: { count: 1, request: '  둥근 항아리  ' } },
      worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }, seenDraftHash: null
    })
    expect(prepared.prompt).toContain('에셋 요청 글\n둥근 항아리')
    expect(await saved()).toEqual({ ...before, request: '둥근 항아리' })
  })

  it('아이템은 01–04 뒤에 마무리, 들 캐릭터를 고르면 자세가 붙고 06을 보냅니다', async () => {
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
      .rejects.toThrow('컷 수는 1부터 64까지')
  })

  it('소품은 차지하는 칸과 위쪽 여유로 캔버스를 정하고 마무리를 보냅니다', async () => {
    const { asset, defaults } = await make(prop)
    expect(defaults.canvas).toEqual({ width: 32, height: 32 })
    expect(defaults.characterHeight).toBe(31)
    const { graph } = await listStages({ root: asset.lib.root, assetId: asset.meta.assetId })
    expect(graph.stages.at(-1)).toMatchObject({ id: '05-prop', runner: 'script', inputs: ['04-touch'], kindPanel: 'prop' })
    expect(await exportStageOf(asset)).toBe('05-prop')
  })

  it.skipIf(!pythonPath)('빛을 켜고 자리를 옮기고 색과 반지름을 바꾸거나 끈 소품을 검사하고 보냅니다', async () => {
    const { lib, asset, target } = await make(prop)
    const image = blankImage(32, 32)
    for (let y = 28; y < 32; y++) for (let x = 13; x < 19; x++) setPixel(image, x, y, DARK)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const blob = await asset.blobs.put(encodePng(image), 'png')
    await touch.createDraft(pixelDocument(32, 32, [DARK], blob), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')

    const stage = target('05-prop')
    const run = async (first = false) => {
      const opened = await openStage(stage)
      const prepared = await prepareStageRun({ target: stage, worker: { type: 'app', job: 'script', name: '마무리' },
        task: first ? { kind: 'stage' } : { kind: 'check', question: '마무리를 검사해 주세요.' },
        seenDraftHash: opened.draft!.documentHash }, { pythonPath })
      const result = await runPixelStage(prepared, await tempDir())
      if (first) await acceptPixelStage(prepared, result, 'prop-finish')
      const ready = await openStage(stage)
      return confirmStage(stage, ready.draft!.documentHash)
    }
    const first = await run(true)
    const before = first.versions[0].propFinish!
    expect(before.light).toBeNull()
    const lit = { ...before, light: { at: { x: 6, y: 11 }, color: PROP_LIGHT_COLORS.warm, radius: 96 } }
    await setFinish(stage, lit, first.draft!.documentHash)
    const litVersion = await run()
    expect(litVersion.versions.at(-1)?.propFinish).toEqual(lit)
    const edited = { ...lit, light: { at: { x: 8, y: 9 }, color: PROP_LIGHT_COLORS.white, radius: 128 } }
    await setFinish(stage, edited, litVersion.draft!.documentHash)
    const editedVersion = await run()
    const [, beforeRow, afterRow] = editedVersion.versions
    expect(afterRow.preview).toEqual(beforeRow.preview)
    expect(propFinishChanges(beforeRow.propFinish!, afterRow.propFinish!)).toEqual([
      '빛 자리 (6, 11) → (8, 9)', '빛 색 따뜻한 색 → 흰색', '빛 반지름 96px → 128px'
    ])
    const exported = join(lib.root, 'exports', asset.meta.assetId, 'prop.json')
    await sendToGame(lib, asset.meta.assetId, 3, { pythonPath })
    expect(JSON.parse(await readFile(exported, 'utf8'))).toMatchObject({ light: { at: [8, 9], color: PROP_LIGHT_COLORS.white, radius: 128 } })

    await setFinish(stage, { ...edited, light: null }, editedVersion.draft!.documentHash)
    const darkVersion = await run()
    expect(propFinishChanges(afterRow.propFinish!, darkVersion.versions.at(-1)!.propFinish!)).toEqual(['빛 켬 → 끔'])
    await sendToGame(lib, asset.meta.assetId, 4, { pythonPath })
    expect(JSON.parse(await readFile(exported, 'utf8'))).not.toHaveProperty('light')
  })

  it('이펙트는 03과 손질 없이 02 → 프레임 → 마무리이고, 02를 확정해도 03으로 이어 돌지 않습니다', async () => {
    const { asset, defaults } = await make(effect)
    const { graph } = await listStages({ root: asset.lib.root, assetId: asset.meta.assetId })
    expect(graph.stages.map(({ id }) => id)).toEqual(['01-design', '02-pixel', '04-frames', '05-effect'])
    expect(graph.stages[1].autoNext).toBeNull()
    expect(graph.stages[2]).toMatchObject({ inputs: ['02-pixel'], editable: true, kindPanel: 'effect-frames' })
    expect(defaults.canvas).toEqual({ width: 48, height: 40 })
  })

  it('마무리는 04 확정본으로 작업본을 열고, 마무리 검사를 하기 전에는 확정을 막습니다', async () => {
    const { asset, target } = await make(item(true))
    const doc = pixelDocument(32, 32, [DARK, RED])
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(doc, 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')

    const opened = await openStage(target('05-item'))
    expect(opened.draft).not.toBeNull()
    expect(opened.kindPanel).toMatchObject({ panel: 'item', finish: { kind: 'item', grip: null }, review: [] })
    expect(opened.checks?.checks.find(({ id }) => id === 'finish-run')).toMatchObject({ ok: false, level: 'block' })
    expect(opened.confirmWhy).toBe('확정을 막는 검사 문제를 고쳐 주세요.')
    expect(opened.checks?.checks.find(({ id }) => id === 'finish-values')).toMatchObject({ ok: false, level: 'block', amount: '없음' })

    await setFinish(target('05-item'), { kind: 'item', grip: { x: 1, y: 1 } }, opened.draft!.documentHash)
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
    await finish.replaceDraft({ ...pixelDocument(32, 32, [RED, DARK]), finish: { kind: 'item', grip: null } }, 'human', draft.origin!, draft)
    const changed = await openStage(target('05-item'))
    expect(changed.checks?.checks.find(({ id }) => id === 'finish-run')).toMatchObject({ ok: false, amount: '다시 검사 필요' })
    expect(changed.kindPanel?.firstRun).toBe(false)
  })

  it('이펙트 마무리는 뒤 컷과 추가·삭제한 컷을 순서대로 비교하고 컷 크기가 다르면 크기만 알린다', async () => {
    const { asset, target } = await make(effect)
    const frames = new StageStore<PixelDocument>(asset, '04-frames')
    const image = blankImage(2, 1)
    setPixel(image, 0, 0, RED)
    setPixel(image, 1, 0, RED)
    const ref = await asset.blobs.put(encodePng(image), 'png')
    const cuts = (count: number, width = 48) => {
      const doc = pixelDocument(width, 40, [DARK, RED])
      doc.frames = Array.from({ length: count }, (_, i) => ({ id: `f${i + 1}`, durationMs: 80 }))
      const layer = doc.layers[0]
      if (layer.kind !== 'pixel') throw new Error('픽셀 레이어가 필요합니다.')
      for (const { id } of doc.frames) layer.cels[id] = { image: ref, x: 1, y: 3, z: 0 }
      return doc
    }
    await frames.createDraft(cuts(6), 'human', { inputs: [], startedFrom: null })
    await frames.commitVersion('human')
    const finish = target('05-effect')
    await openStage(finish)
    const compare = async (doc: PixelDocument) => {
      const draft = await frames.readDraft()
      await frames.replaceDraft(doc, 'human', draft.origin!, draft)
      await frames.commitVersion('human')
      return (await openStage(finish)).upstream[0]
    }
    const edited = cuts(6)
    const layer = edited.layers[0]
    if (layer.kind !== 'pixel') throw new Error('픽셀 레이어가 필요합니다.')
    for (const id of ['f4', 'f6']) layer.cels[id].x++
    expect(await compare(edited)).toMatchObject({ frameDiff: { cuts: [4, 6], changedCells: 4, sheet: { columns: 3 } } })
    expect(await compare(cuts(4))).toMatchObject({ frameDiff: { cuts: [5, 6], changedCells: 4, sheet: { columns: 2 } } })
    expect(await compare(cuts(7))).toMatchObject({ frameDiff: { cuts: [7], changedCells: 2 } })
    const resized = await compare(cuts(6, 24))
    expect(resized).toMatchObject({ changedCells: [], resized: { from: { width: 48, height: 40 }, to: { width: 24, height: 40 } } })
    expect(resized.frameDiff).toBeUndefined()
  })

  it('흠 14: 새 04에서 다시 시작한 05는 맞는 마무리 값을 이어받고, 맞지 않으면 실행 전으로 막습니다', async () => {
    const { asset, target } = await make(effect)
    const frames = new StageStore<PixelDocument>(asset, '04-frames')
    const sixCuts = (width: number): PixelDocument => {
      const doc = pixelDocument(width, 40, [DARK, RED])
      return { ...doc, frames: Array.from({ length: 6 }, (_, i) => ({ ...doc.frames[0], id: `f${i + 1}`, durationMs: 80 })) }
    }
    await frames.createDraft(sixCuts(48), 'human', { inputs: [], startedFrom: null })
    await frames.commitVersion('human')
    const opened = await openStage(target('05-effect'))
    const finish: KindFinish = { kind: 'effect', anchor: { x: 30, y: 20 }, loop: false }
    const set = await setFinish(target('05-effect'), finish, opened.draft!.documentHash)
    const store = new StageStore<PixelDocument>(asset, '05-effect')
    await saveStageArtifacts(await stageContext(target('05-effect')), (await store.readDraft()).document, { checks: [], proposals: [] })
    await confirmStage(target('05-effect'), set.draft!.documentHash)

    // 04 v2 (시간만 바뀜) → 05 「04 v2에서 다시 시작」: 기준점과 반복이 그대로 갑니다.
    const timed = sixCuts(48)
    timed.frames[2].durationMs = 120
    await frames.replaceDraft(timed, 'human', (await frames.readDraft()).origin!, await frames.readDraft())
    await frames.commitVersion('human')
    // 흠 24: the 앞이 바뀜 view carries the times, so 「다른 칸 0개」 is not all it can say.
    expect((await openStage(target('05-effect'))).upstream[0]).toMatchObject({ changedCells: [], frameTimes: { before: [80, 80, 80, 80, 80, 80], after: [80, 80, 120, 80, 80, 80] } })
    const restarted = await chooseUpstream(target('05-effect'), '04-frames', 'restart')
    expect((await store.readDraft()).document.finish).toEqual(finish)
    expect(restarted.checks?.checks.find(({ id }) => id === 'finish-values')?.ok).toBe(true)
    expect(restarted.kindPanel?.firstRun).toBe(false)

    // 04 v3 is narrower than the anchor: the values do not fit, so 05 must run again before it can be confirmed.
    await frames.replaceDraft(sixCuts(24), 'human', (await frames.readDraft()).origin!, await frames.readDraft())
    await frames.commitVersion('human')
    const narrow = await chooseUpstream(target('05-effect'), '04-frames', 'restart')
    expect((await store.readDraft()).document.finish ?? null).toBeNull()
    expect(narrow.kindPanel?.firstRun).toBe(true)
    expect(narrow.checks?.checks.find(({ id }) => id === 'finish-values')).toMatchObject({ ok: false, level: 'block' })
    expect(narrow.confirmWhy).not.toBeNull()
  })

  it('이펙트 프레임은 02 그림을 요청한 시간의 첫 컷으로 열고, 장 수가 모자라면 확정을 막습니다', async () => {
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
    // 지금 단계 is the last stage holding work, with its own state (not 「빈 에셋」 of the empty export stage).
    expect(row.stageLabel).toBe('손질')
    expect(row.stateText).toBe('1판 확정')
    expect(row.previewPng).not.toBeNull()
  })

  it('MCP 열쇠는 기본 단계가 다른 에셋을 단계 없이 함께 묶지 않습니다', async () => {
    const { lib, asset: chest } = await make(prop)
    const { asset: hero } = await createCharacter(lib.root, { name: '기사', request: '기사', gameId: null })
    expect(await sharedExportStage([chest])).toBe('05-prop')
    await expect(sharedExportStage([hero, chest])).rejects.toThrow('에셋마다 기본 단계가 다릅니다(기사 04-touch, 시험 물건 05-prop)')
  })

  it('화면에서 고친 마무리 값은 작업본에 편집 하나로 들어가고, 바뀐 작업본이나 다른 종류의 값은 거절합니다', async () => {
    const { asset, target } = await make(item(true))
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(32, 32, [DARK, RED]), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    const opened = await openStage(target('05-item'))
    const hash = opened.draft!.documentHash
    const grip: KindFinish = { kind: 'item', grip: { x: 3, y: 4 } }
    await expect(setFinish(target('05-item'), { kind: 'effect', anchor: { x: 1, y: 1 }, loop: true }, hash)).rejects.toThrow('이 단계에는 아이템의 마무리 값만 넣습니다')
    await expect(setFinish(target('05-item'), grip, 'old')).rejects.toThrow('화면을 연 뒤 작업본이 바뀌었습니다')
    const set = await setFinish(target('05-item'), grip, hash)
    expect(set.kindPanel).toMatchObject({ finish: grip, held: true, lastFinishEdit: '마무리 값 옮김' })
    const store = new StageStore<PixelDocument>(asset, '05-item')
    expect((await store.readDraft()).document.finish).toEqual(grip) // read back through parsePixelDocument
    // 05 has no editor: 「되돌리기」 on the stage screen takes the finishing edit back to the values and hash before.
    await expect(undoFinish(target('05-item'), hash)).rejects.toThrow('화면을 연 뒤 작업본이 바뀌었습니다')
    const undone = await undoFinish(target('05-item'), set.draft!.documentHash)
    expect(undone.kindPanel).toMatchObject({ finish: { kind: 'item', grip: null }, lastFinishEdit: null })
    expect(undone.draft?.documentHash).toBe(hash)
    await expect(undoFinish(target('05-item'), hash)).rejects.toThrow('가장 최근 편집이 마무리 값 편집이 아니라')
  })

  it('AI가 정한 잡는 점은 사람이 그사이 옮기지 않았을 때만 받아들이며 칸만 받을 수도 있습니다', async () => {
    const { asset } = await make(item(true))
    const stage = new StageStore<PixelDocument>(asset, '05-item')
    const base = applyValueChange(pixelDocument(32, 32, [DARK, RED]), finishEdit(pixelDocument(32, 32, [DARK, RED]), { kind: 'item', grip: { x: 7, y: 20 } }), 'forward')
    await stage.createDraft(base, 'human', { inputs: [], startedFrom: null })
    const ai = applyValueChange(base, finishEdit(base, { kind: 'item', grip: { x: 8, y: 21 } }), 'forward')
    const input = { stage, base, ai, ctx: { blobs: asset.blobs }, runId: 'r1', draftHash: documentHash(base), picks: [], reason: '받아들임' }
    const taken = await takeRun(input)
    expect([taken.taken, taken.finish]).toEqual([0, true])
    expect((await stage.readDraft()).document.finish).toEqual({ kind: 'item', grip: { x: 8, y: 21 } })

    const moved = (await stage.saveEdit({ author: 'human', baseHash: documentHash((await stage.readDraft()).document), changes: [finishEdit(ai, { kind: 'item', grip: { x: 2, y: 2 } })] }))!.document
    const again = { ...input, draftHash: documentHash(moved) }
    await expect(takeRun(again)).rejects.toThrow('잡는 점을 옮겨서 AI가 정한 값을 넣지 않았습니다')
    expect(await takeRun({ ...again, cellsOnly: true })).toMatchObject({ bundle: null, finish: false })
  })

  it('자세는 네 자세에 점 여덟 개가 모두 있어야 확정됩니다', async () => {
    const lib = await tempLibrary()
    const { asset: hero } = await createCharacter(lib.root, { name: '기사', request: '칼 든 기사', gameId: null })
    const { asset } = await createKindAsset({ root: lib.root, name: '칼', request: '짧은 칼', gameId: null, settings: item(true, hero.meta.assetId) })
    const doc = pixelDocument(32, 32, [DARK, RED])
    doc.frames = ['p1', 'p2', 'p3', 'p4'].map((id) => ({ id, durationMs: 100 }))
    const cell = (frameId: string, at: { x: number; y: number } | null) => ({ frameId, grip: at, tip: at })
    doc.finish = { kind: 'poses', poses: { held: cell('p1', null), raised: cell('p2', null), swing_a: cell('p3', null), swing_b: cell('p4', null) } }
    const poses = new StageStore<PixelDocument>(asset, '06-poses')
    await poses.createDraft(doc, 'human', { inputs: [], startedFrom: null })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '06-poses' }
    const empty = await openStage(target)
    expect(empty.checks?.checks.find(({ id }) => id === 'pose-points')).toMatchObject({ ok: false, amount: '0/8점', text: '네 자세에 잡는 점과 끝점을 찍어 주세요.' })
    expect(empty.kindPanel?.finish).toEqual(doc.finish)
    const full: KindFinish = { kind: 'poses', poses: { held: cell('p1', { x: 1, y: 1 }), raised: cell('p2', { x: 2, y: 2 }), swing_a: cell('p3', { x: 3, y: 3 }), swing_b: cell('p4', { x: 4, y: 4 }) } }
    const marked = await setFinish(target, full, empty.draft!.documentHash)
    expect(marked.checks?.checks.find(({ id }) => id === 'pose-points')).toMatchObject({ ok: true, amount: '8/8점' })
    // A fifth cut (added by a tool around the editor's lock) blocks confirming.
    await poses.replaceDraft({ ...doc, finish: full, frames: [...doc.frames, { id: 'p5', durationMs: 100 }] }, 'human', { inputs: [], startedFrom: null }, await poses.readDraft())
    expect((await openStage(target)).checks?.checks.find(({ id }) => id === 'pose-points')).toMatchObject({ ok: false, text: expect.stringContaining('지금 5컷') })
  })

  it('자세의 네 컷은 편집기에서 더하거나 지우거나 옮길 수 없고 까닭을 보입니다', async () => {
    const lib = await tempLibrary()
    const { asset: hero } = await createCharacter(lib.root, { name: '기사', request: '칼 든 기사', gameId: null })
    const { asset } = await createKindAsset({ root: lib.root, name: '칼', request: '짧은 칼', gameId: null, settings: item(true, hero.meta.assetId) })
    const doc = pixelDocument(32, 32, [DARK, RED])
    doc.frames = ['p1', 'p2', 'p3', 'p4'].map((id) => ({ id, durationMs: 100 }))
    const cell = (frameId: string) => ({ frameId, grip: null, tip: null })
    doc.finish = { kind: 'poses', poses: { held: cell('p1'), raised: cell('p2'), swing_a: cell('p3'), swing_b: cell('p4') } }
    await new StageStore<PixelDocument>(asset, '06-poses').createDraft(doc, 'human', { inputs: [], startedFrom: null })
    const session = await EditorSession.open(lib.root, asset.meta.assetId, '06-poses')
    const why = '자세는 네 자세마다 한 컷이라 컷을 더하거나 지우거나 옮길 수 없습니다'
    expect(await session.view()).toMatchObject({ cutsWhy: why, firstCutWhy: null })
    for (const action of [{ type: 'addFrame', after: 'p1' }, { type: 'duplicateFrame', frameId: 'p1' }, { type: 'deleteFrame', frameId: 'p4' }, { type: 'moveFrame', frameId: 'p1', toIndex: 2 }] as const) {
      await expect(session.act(action)).rejects.toThrow(why)
    }
  })

  it('AI가 바꾼 자세의 점은 자세마다 받고, 같은 자세를 사람이 옮겼을 때만 막습니다', async () => {
    const { asset } = await make(item(true))
    const stage = new StageStore<PixelDocument>(asset, '06-poses')
    const doc = pixelDocument(32, 32, [DARK, RED])
    doc.frames = ['p1', 'p2', 'p3', 'p4'].map((id) => ({ id, durationMs: 100 }))
    const cell = (frameId: string, x: number) => ({ frameId, grip: { x, y: 1 }, tip: { x, y: 9 } })
    doc.finish = { kind: 'poses', poses: { held: cell('p1', 1), raised: cell('p2', 2), swing_a: cell('p3', 3), swing_b: cell('p4', 4) } }
    await stage.createDraft(doc, 'human', { inputs: [], startedFrom: null })
    const base = (await stage.readDraft()).document
    if (base.finish?.kind !== 'poses') throw new Error('자세가 필요합니다.')
    const ai = applyValueChange(base, finishEdit(base, { ...base.finish, poses: { ...base.finish.poses, held: { frameId: 'p1', grip: null, tip: null } } }), 'forward')
    const move = async (pose: 'raised' | 'held') => {
      const now = (await stage.readDraft()).document
      if (now.finish?.kind !== 'poses') throw new Error('자세가 필요합니다.')
      return (await stage.saveEdit({ author: 'human', baseHash: documentHash(now), changes: [finishEdit(now, { ...now.finish, poses: { ...now.finish.poses, [pose]: cell(now.finish.poses[pose].frameId, 7) } })] }))!.document
    }
    const input = { stage, base, ai, ctx: { blobs: asset.blobs }, runId: 'r1', picks: [], reason: '받아들임' }
    const other = await move('raised')
    await takeRun({ ...input, draftHash: documentHash(other) })
    expect((await stage.readDraft()).document.finish).toMatchObject({ poses: { held: { grip: null, tip: null }, raised: cell('p2', 7) } })
    const same = await move('held')
    await expect(takeRun({ ...input, draftHash: documentHash(same) })).rejects.toThrow('앞으로 내린 채 듦 자세의 점을 옮겨서')
  })

  it('리그 없는 캐릭터와 06을 아직 확정하지 않은 부위 리그 캐릭터는 손질을 보냅니다', async () => {
    // W99 k4: a part rig takes over the bundle only once its first 06 is confirmed (06 confirmed: w99PlannedMotion).
    const lib = await tempLibrary()
    const { asset: plain } = await createCharacter(lib.root, { name: '기사', request: '기사', gameId: null })
    const { asset: rigged } = await createCharacter(lib.root, { name: '도적', request: '도적', gameId: null, partRig: 'biped' })
    expect([await exportStageOf(plain), await exportStageOf(rigged)]).toEqual(['04-touch', '04-touch'])
    expect((await listStages({ root: lib.root, assetId: rigged.meta.assetId })).graph.exportStage).toBe('04-touch')
  })
})
