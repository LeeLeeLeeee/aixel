import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createAsset } from '../../src/core/asset'
import type { ExportJson } from '../../src/core/exportBundle'
import { gameExportDir } from '../../src/core/gameExport'
import { sha256 } from '../../src/core/hash'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { readSendParts } from '../../src/core/sendParts'
import { bundleExportedAs, sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { setAssetFinish, versionRef } from '../../src/core/stages/state'
import { EditorSession } from '../../src/main/editorService'
import { itemAnimationStage, ITEM_FINISH_STAGE, ITEM_POSES_STAGE, WEAPON_POSES, type ItemJson } from '../../src/shared/kinds'
import { DARK, RED, tempLibrary, writeTestProfile } from './helpers'

async function item(withPoses = false) {
  const lib = await tempLibrary('first')
  const holder = withPoses ? await createAsset(lib, { kind: 'character', method: 'pixel', name: '선원' }) : null
  const { asset } = await createKindAsset({ root: lib.root, name: '손전등', request: '작은 손전등', gameId: 'first',
    settings: { kind: 'item', item: { size: 16, held: true, madeFor: holder?.meta.assetId ?? null } } })
  const id = asset.meta.assetId
  const image = blankImage(16, 16)
  const grip = { x: 7, y: 10 }
  const tip = { x: 7, y: 8 }
  setPixel(image, grip.x, grip.y, RED)
  setPixel(image, tip.x, tip.y, DARK)
  const blob = await asset.blobs.put(encodePng(image), 'png')
  const doc = pixelDocument(16, 16, [DARK, RED], blob)
  const finish = new StageStore<PixelDocument>(asset, ITEM_FINISH_STAGE)
  await finish.createDraft({ ...doc, finish: { kind: 'item', grip, hold: { hand: 'left', layer: 'front' } } }, 'human')
  const source = await finish.commitVersion('human')
  const read = (name: string, gameId?: string) => readFile(join(gameExportDir(lib.root, id, gameId), name))
  const itemJson = async (gameId?: string) => JSON.parse(await read('item.json', gameId).then(bytes => bytes.toString())) as ItemJson
  const manifest = async (gameId?: string) => JSON.parse(await read('export.json', gameId).then(bytes => bytes.toString())) as ExportJson
  const open = (version = source.version) => EditorSession.open(lib.root, id, itemAnimationStage(version))
  return { lib, asset, id, doc, blob, grip, tip, finish, source, open, read, itemJson, manifest }
}

it('sends only confirmed cuts and tracks animation-only resends and source changes per game', async () => {
  const { lib, id, finish, source, tip, open, read, itemJson, manifest } = await item()
  await writeTestProfile(lib, 'second')
  const editor = await open()
  const hash = async () => (await editor.view(true)).docHash
  await expect(editor.commit(await hash())).rejects.toThrow('컷이 두 개 이상')
  await editor.act({ type: 'duplicateFrame', frameId: 'f1' })
  const second = (await editor.view(true)).frames[1].id
  await editor.act({ type: 'setDuration', frameId: second, ms: 170 })
  await editor.act({ type: 'moveFrame', frameId: second, toIndex: 0 })
  await editor.act({ type: 'setItemAnimationLoop', loop: false })
  expect(await sendToGame(lib, id, 1)).toMatchObject({ exportVersion: 1 })
  const still = await itemJson()
  expect(still.animation).toBeUndefined()
  expect((await manifest()).files).not.toHaveProperty('item.animation.png')
  await editor.commit(await hash())
  expect(await bundleExportedAs(finish, 1, true)).toBeNull()
  expect(await sendToGame(lib, id, 1)).toMatchObject({ exportVersion: 2 })
  expect(await sendToGame(lib, id, 1, { exportGameId: 'second' })).toMatchObject({ exportVersion: 3 })
  expect(await itemJson()).toEqual({ ...still, animation: { sheet: 'item.animation.png', frameCount: 2, durations: [170, 100], loop: false } })
  expect((await manifest()).files['item.animation.png']).toBe(sha256(await read('item.animation.png')))
  expect(await itemJson('second')).toEqual(await itemJson())
  await expect(sendToGame(lib, id, 1, { exportGameId: 'second' })).rejects.toThrow('이미 게임에 보냈습니다')

  await editor.act({ type: 'setItemAnimationLoop', loop: true })
  const previousHash = await hash()
  const nextDoc = { ...source.document, finish: { kind: 'item', grip: tip } } satisfies PixelDocument
  await finish.replaceDraft(nextDoc, 'human', { inputs: [], startedFrom: null }, await finish.readDraft())
  const next = await finish.commitVersion('human')
  await expect(editor.commit(previousHash)).rejects.toThrow('연결한 마무리가 바뀌었습니다')
  await expect(open()).rejects.toThrow('연결한 마무리가 바뀌었습니다')
  expect((await (await open(next.version)).view(true)).frames).toHaveLength(1)
  await sendToGame(lib, id, next.version)
  expect(await itemJson()).toEqual({ size: 16, grip: [tip.x, tip.y] })
  expect((await manifest()).files).not.toHaveProperty('item.animation.png')
  await expect(read('item.animation.png')).rejects.toMatchObject({ code: 'ENOENT' })
})

it('does not reuse a placement animation when the finished picture settings change', async () => {
  const { lib, id, source, open, itemJson } = await item()
  const editor = await open()
  await editor.act({ type: 'duplicateFrame', frameId: 'f1' })
  await editor.commit((await editor.view(true)).docHash)
  await sendToGame(lib, id, source.version)
  expect((await itemJson()).animation).toBeDefined()

  const finish = { outline: { neighbors: 4, color: DARK }, shade: false, antialias: false } as const
  await setAssetFinish({ root: lib.root, assetId: id }, finish)
  await expect(editor.commit((await editor.view(true)).docHash)).rejects.toThrow('연결한 마무리가 바뀌었습니다')
  const fresh = await EditorSession.open(lib.root, id, itemAnimationStage(source.version, finish))
  expect((await fresh.view(true)).frames).toHaveLength(1)
  await sendToGame(lib, id, source.version)
  expect((await itemJson()).animation).toBeUndefined()
})

it('keeps the paired pose sheet, icon and grip when adding placement animation', async () => {
  const { lib, asset, id, doc, source, grip, tip, blob, open, read, itemJson } = await item(true)
  const editor = await open()
  await editor.act({ type: 'duplicateFrame', frameId: 'f1' })
  const stage = new StageStore<PixelDocument>(asset, ITEM_POSES_STAGE)
  const frames = WEAPON_POSES.map(id => ({ id, durationMs: 100 }))
  const cell = (frameId: string) => ({ frameId, grip, tip })
  const cels = Object.fromEntries(frames.map(({ id }) => [id, { image: blob, x: 0, y: 0, z: 0 }]))
  const pin = versionRef(asset, source)
  await stage.createDraft({ ...doc, frames, layers: [{ id: 'body', name: '기준 그림', kind: 'pixel', visible: true, cels }],
    finish: { kind: 'poses', poses: { held: cell('held'), raised: cell('raised'), swing_a: cell('swing_a'), swing_b: cell('swing_b') } } },
    'human', { inputs: [pin], startedFrom: pin })
  await stage.commitVersion('human')
  await sendToGame(lib, id, 1)
  const still = await itemJson()
  const poses = await read(still.poseSet!.sheet)
  const icon = await read('item.png')
  await editor.commit((await editor.view(true)).docHash)
  expect((await readSendParts(lib, id, 1)).parts).toEqual([
    { text: '아이콘 1판', changed: false },
    { text: '자세 1판', changed: false },
    { text: '배치 애니메이션 1판(2컷)', changed: true }
  ])
  await sendToGame(lib, id, 1)
  expect(await itemJson()).toEqual({ ...still, animation: { sheet: 'item.animation.png', frameCount: 2, durations: [100, 100], loop: true } })
  expect(await read(still.poseSet!.sheet)).toEqual(poses)
  expect(await read('item.png')).toEqual(icon)
})
