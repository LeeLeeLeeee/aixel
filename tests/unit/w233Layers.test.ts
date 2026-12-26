import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parsePixelDocument, type PixelDocument, type PixelLayer } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { stageContext } from '../../src/core/stages/character'
import { confirmLayers, layersView } from '../../src/core/stages/layerConfirm'
import { measureLayers, redrawnLayerChanges, withLayerPicture } from '../../src/core/stages/layerSplit'
import { versionRef } from '../../src/core/stages/state'
import { layerNames, LAYERS_STAGE } from '../../src/shared/characterLayers'
import { seedTouch } from '../fixtures/rigCharacter'
import { tempDir, tempLibrary } from './helpers'

const RED = '#c03030', BLUE = '#3030c0', GREEN = '#30c030'

function box(color: string, left: number, top: number, right: number, bottom: number): Rgba {
  const image = blankImage(16, 16)
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) setPixel(image, x, y, color)
  return image
}

/** A red body with a blue hat over its top rows. */
function picture(): Rgba {
  const image = box(RED, 4, 4, 12, 14)
  for (let y = 4; y < 7; y++) for (let x = 4; x < 12; x++) setPixel(image, x, y, BLUE)
  return image
}

async function splitFolder(hat = box(BLUE, 4, 4, 12, 7), rows: object[] = [{ id: 'body', name: '몸' }, { id: 'hat', name: '모자' }]) {
  const folder = await tempDir()
  await mkdir(join(folder, 'out'))
  await writeFile(join(folder, 'out', 'body.png'), encodePng(box(RED, 4, 4, 12, 14)))
  await writeFile(join(folder, 'out', 'hat.png'), encodePng(hat))
  await writeFile(join(folder, 'out', 'layers.json'), JSON.stringify(rows))
  return folder
}

async function character() {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '톨', request: '정비공', gameId: null })
  await seedTouch(asset, picture())
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  const layers = new StageStore<PixelDocument>(asset, LAYERS_STAGE)
  const source = (await touch.latestVersion())!
  const put = async (image: Rgba) => ({ x: 0, y: 0, z: 0, image: await asset.blobs.put(encodePng(image), 'png') })
  const frame = source.document.frames[0].id
  const split: PixelDocument = { ...source.document, layers: [
    { kind: 'pixel', id: 'body', name: '몸', visible: true, cels: { [frame]: await put(box(RED, 4, 4, 12, 14)) } },
    { kind: 'pixel', id: 'hat', name: '모자', visible: true, cels: { [frame]: await put(box(BLUE, 4, 4, 12, 7)) } }
  ] }
  await layers.createDraft(split, 'human', { inputs: [versionRef(asset, source)], startedFrom: null })
  const ctx = await stageContext({ root: lib.root, assetId: asset.meta.assetId, stageId: LAYERS_STAGE })
  const recolor = async () => {
    const image = await asset.blobs.put(encodePng(box(GREEN, 4, 4, 12, 7)), 'png')
    const draft = await layers.readDraft()
    await layers.replaceDraft(withLayerPicture(draft.document, 'hat', image, [GREEN]), 'human', draft.origin!, draft)
  }
  return { asset, touch, layers, ctx, split, recolor }
}

describe('W233 나눈 레이어 검사', () => {
  it('합친 그림이 같으면 받고 가린 칸도 남긴다', async () => {
    const { layers, failure } = await measureLayers(await splitFolder(), picture(), null)
    expect(failure).toBeNull()
    expect(layers.map(({ name }) => name)).toEqual(['몸', '모자'])
  })

  it('빠진 칸, 새 색, 빈 레이어를 세고 레이어 이름을 말한다', async () => {
    const missing = await measureLayers(await splitFolder(box(BLUE, 4, 4, 12, 6)), picture(), null)
    expect(missing.failure).toMatchObject({ newColors: 0, empty: [] })
    expect(missing.failure?.cells).toHaveLength(8)
    expect(missing.wrong.length).toBeGreaterThan(0)
    expect((await measureLayers(await splitFolder(box(GREEN, 4, 4, 12, 7)), picture(), null)).failure?.newColors).toBe(1)
    expect((await measureLayers(await splitFolder(blankImage(16, 16)), picture(), null)).failure?.empty).toEqual(['모자'])
  })

  it('직접 적은 이름은 다듬고 겹치거나 빈 목록은 거절한다', () => {
    expect(layerNames(undefined)).toBeNull()
    expect(layerNames([' 망토 ', '머리'])).toEqual(['망토', '머리'])
    expect(() => layerNames(['망토', '망토'])).toThrow()
    expect(() => layerNames([])).toThrow()
  })
})

describe('W233 레이어 확정', () => {
  it('그림이 그대로면 레이어만 확정한다', async () => {
    const { touch, layers, ctx, split } = await character()
    await confirmLayers(ctx, documentHash(split))
    expect(await touch.listVersions()).toEqual([1])
    expect(await layers.listVersions()).toEqual([1])
  })

  it('그림이 달라졌으면 손질 새 판과 함께 확정하고 레이어는 그 판을 가리킨다', async () => {
    const { touch, layers, ctx, recolor } = await character()
    await recolor()
    const draft = await layers.readDraft()
    expect((await layersView(ctx, draft)).nextTouch).toBe(2)
    await confirmLayers(ctx, documentHash(draft.document))
    expect(await touch.listVersions()).toEqual([1, 2])
    expect((await layers.latestVersion())?.inputs).toMatchObject([{ stageId: '04-touch', version: 2 }])
    expect((await layers.readDraft()).origin?.inputs).toMatchObject([{ stageId: '04-touch', version: 2 }])
    // The 손질 draft follows as one step that can be undone.
    expect(documentHash((await touch.readDraft()).document)).toBe((await touch.latestVersion())?.documentHash)
    await touch.undo()
    expect(documentHash((await touch.readDraft()).document)).toBe((await touch.readVersion(1)).documentHash)
  })

  it.each(['prepared', 'verified', 'journal', '04-touch'])('%s 직후 실패하면 손질과 레이어 모두 남지 않는다', async (stop) => {
    const { touch, layers, ctx, recolor } = await character()
    await recolor()
    const before = documentHash((await touch.readDraft()).document)
    await expect(confirmLayers(ctx, documentHash((await layers.readDraft()).document), { checkpoint: async (point, file) => {
      if (point === stop || (point === 'published' && file?.includes(`/${stop}/`))) throw new Error('쓰기 실패')
    } })).rejects.toThrow('쓰기 실패')
    expect(await touch.listVersions()).toEqual([1])
    expect(await layers.listVersions()).toEqual([])
    expect(documentHash((await touch.readDraft()).document)).toBe(before)
  })

  it('손질에 새 판이 있으면 확정하지 않는다', async () => {
    const { touch, layers, ctx } = await character()
    const draft = await touch.readDraft()
    await touch.replaceDraft({ ...draft.document, palette: [...draft.document.palette, GREEN] }, 'human', draft.origin!, draft)
    await touch.commitVersion('human')
    await expect(confirmLayers(ctx, documentHash((await layers.readDraft()).document))).rejects.toThrow('다시 나눠')
  })
})

describe('W233 한 레이어만 다시 그리기', () => {
  it('고른 레이어와 더한 색만 바뀌고 나머지는 그대로다', async () => {
    const { asset, split } = await character()
    const image = await asset.blobs.put(encodePng(box(GREEN, 3, 2, 13, 7)), 'png')
    const ai = withLayerPicture(split, 'hat', image, [GREEN])
    expect(ai.layers[0]).toBe(split.layers[0])
    expect(ai.palette).toEqual([...split.palette, GREEN])
    const moved: PixelDocument = { ...split, layers: split.layers.map((layer) => layer.id === 'body' ? { ...layer, name: '몸통' } : layer) }
    const changes = redrawnLayerChanges(moved, split, ai, 'hat')
    expect(JSON.stringify(changes)).toContain('몸통')
    expect(() => redrawnLayerChanges(ai, split, ai, 'hat')).toThrow('이 레이어가 바뀌었습니다')
  })
})

it('W233: 레이어가 그린 팔다리는 판 13으로 저장되고 그대로 읽힌다', async () => {
  const { split } = await character()
  const document = { ...split, schemaVersion: 13, layers: [{ ...split.layers[0], limb: { part: 'arm', depth: 'far' } }, split.layers[1]] }
  expect((parsePixelDocument(document).layers[0] as PixelLayer).limb).toEqual({ part: 'arm', depth: 'far' })
})
