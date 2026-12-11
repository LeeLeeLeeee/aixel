import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { openAsset } from '../../src/core/asset'
import { openLibrary } from '../../src/core/library'
import { mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { decodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { confirmStage, createCharacter, openStage } from '../../src/core/stages'
import { listCharacterTodos } from '../../src/core/stages/characterTodos'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import { modelLegProblems } from '../../src/renderer/stage/stageModel'
import { tempLibrary } from './helpers'

const FIXTURES = join(__dirname, '../fixtures/m50')

/** 따라 하기 1 고블린: its 04 picture, and a 모형 draft holding the old 자동 맞춤 (차렷) fit. */
async function goblin() {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '고블린', request: '고블린', gameId: null, partRig: 'biped', mannequin: true })
  const png = await readFile(join(FIXTURES, 'goblin-touch.png'))
  const image = decodePng(png)
  const colors = new Set<string>()
  for (let i = 0; i < image.data.length; i += 4) if (image.data[i + 3]) colors.add(`#${[0, 1, 2].map((c) => image.data[i + c].toString(16).padStart(2, '0')).join('')}`)
  const doc = pixelDocument(64, 64, [...colors], await asset.blobs.put(png, 'png'))
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  await touch.createDraft(doc, 'human', { inputs: [], startedFrom: null })
  const v1 = await touch.commitVersion('human')
  const target = { root: lib.root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE }
  return { lib, asset, doc, v1, target }
}

describe('M50 모형 단계: 그리기 자세 작업본, 막힘, 까닭 적고 확정, 옛 확정 모형', () => {
  it('새 모형 작업본은 그리기 자세로 열리고, 이 그림에서는 다리 검사를 통과합니다', async () => {
    const { target } = await goblin()
    const view = await openStage(target)
    const fit = mannequinLayer((await new StageStore<PixelDocument>(await openAsset(await openLibrary(target.root), target.assetId), MANNEQUIN_STAGE).readDraft()).document)!.layer.mannequin
    expect(fit.rest['leg_l_up.raise']).toBe(10)
    expect(view.checks!.checks.filter((c) => c.level === 'block' && !c.ok)).toEqual([])
  })

  it('다리가 숨은 작업본은 확정을 막고, 까닭을 적으면 확정합니다', async () => {
    const { asset, doc, v1, target } = await goblin()
    const fit = JSON.parse(await readFile(join(FIXTURES, 'goblin-fit.json'), 'utf8')) as MannequinFit
    const layer = { id: 'mannequin', name: '모형', visible: true, kind: 'rig-part' as const, parts: [], shapes: [], frames: {}, mannequin: fit }
    await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).createDraft({ ...doc, layers: [...doc.layers, layer] }, 'tool:stage', { inputs: [versionRef(asset, v1)], startedFrom: null })
    const view = await openStage(target)
    expect(view.confirmReason?.checks).toEqual(['mannequin-legs-hidden'])
    expect(view.confirmReason?.text).toContain('AI로 모형 맞추기')
    await expect(confirmStage(target, view.draft!.documentHash)).rejects.toThrow('확정 까닭')
    await confirmStage(target, view.draft!.documentHash, { reason: '다리를 아주 가늘게 그린 그림', checks: view.confirmReason!.checks })
    expect((await openStage(target)).versions).toHaveLength(1)
  })

  it('M50 리뷰 2: 까닭을 적어 확정한 모형은 할 일과 단계 화면에 같은 검사를 다시 띄우지 않습니다', async () => {
    const { lib, asset, doc, v1, target } = await goblin()
    const fit = JSON.parse(await readFile(join(FIXTURES, 'goblin-fit.json'), 'utf8')) as MannequinFit
    const layer = { id: 'mannequin', name: '모형', visible: true, kind: 'rig-part' as const, parts: [], shapes: [], frames: {}, mannequin: fit }
    await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).createDraft({ ...doc, layers: [...doc.layers, layer] }, 'tool:stage', { inputs: [versionRef(asset, v1)], startedFrom: null })
    const view = await openStage(target)
    await confirmStage(target, view.draft!.documentHash, { reason: '다리를 아주 가늘게 그린 그림', checks: view.confirmReason!.checks })
    const after = await openStage(target)
    expect(after.state).toBe('confirmed')
    expect(after.confirmReason).toBeUndefined()
    expect(modelLegProblems(after)).toEqual([])
    const todos = await listCharacterTodos({ root: lib.root, assetId: asset.meta.assetId })
    expect(todos.rows.filter((row) => row.stageId === MANNEQUIN_STAGE)).toEqual([])
  })

  it('옛 자동 맞춤으로 확정한 모형: 확정 판은 그대로 열리고, 할 일에 어긋남과 AI로 맞추기가 보입니다', async () => {
    const { lib, asset, doc, v1, target } = await goblin()
    const fit = JSON.parse(await readFile(join(FIXTURES, 'goblin-fit.json'), 'utf8')) as MannequinFit
    const layer = { id: 'mannequin', name: '모형', visible: true, kind: 'rig-part' as const, parts: [], shapes: [], frames: {}, mannequin: fit }
    const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    await model.createDraft({ ...doc, layers: [...doc.layers, layer] }, 'tool:stage', { inputs: [versionRef(asset, v1)], startedFrom: null })
    await model.commitVersion('human')
    const file = join(asset.dir, 'stages', MANNEQUIN_STAGE, 'versions', 'v1.json')
    const before = await readFile(file)
    const view = await openStage(target)
    expect(view.state).toBe('confirmed')
    expect(mannequinLayer((await model.readVersion(1)).document)!.layer.mannequin).toEqual(fit)
    const todos = await listCharacterTodos({ root: lib.root, assetId: asset.meta.assetId })
    const row = JSON.stringify(todos)
    expect(row).toContain('확정한 모형이 그림과 어긋납니다: 왼다리가 오른다리 뒤에 숨어 안 보입니다')
    expect(row).toContain('단계에서 AI로 모형 맞추기')
    // M50 리뷰 3: 「단계에서 AI로 모형 맞추기」 opens the stage (where the AI button is), not the 모형 editor.
    const legRows = todos.rows.filter((r) => r.stageId === MANNEQUIN_STAGE)
    expect(legRows.length).toBeGreaterThan(0)
    expect(legRows.every((r) => r.focus.kind === 'check' && r.focus.editor === false)).toBe(true)
    expect(await readFile(file)).toEqual(before)
  })
})
