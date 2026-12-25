import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { colorVariant } from '../../src/core/colorVariant'
import { writeExportBundle } from '../../src/core/exportBundle'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { decodePng, encodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { pixelDocument } from '../../src/core/stages/pictures'
import { changeTrail, latestTrail, openTrail, trailSendIssues } from '../../src/core/trail'
import { applyVariantColors, rgbaColor } from '../../src/shared/colorVariant'
import { TRAIL_PARTS, type SnakeDoc, type TrailAction, type TrailBox, type TrailDoc, type TrailPartId, type TrailView } from '../../src/shared/trail'
import { snakeCharacter, snakePicture, SNAKE_COLORS } from '../fixtures/snake'
import { confirmSnakeParts } from '../fixtures/snakeParts'
import { tempLibrary } from './helpers'

const [EDGE, SKIN, STRIPE, , PUPIL] = SNAKE_COLORS
const COLORS = { [SKIN]: STRIPE, [STRIPE]: SKIN }
const BOXES: Record<TrailPartId, TrailBox> = {
  tail: { x: 2, y: 22, width: 22, height: 20 }, body: { x: 20, y: 22, width: 24, height: 20 }, head: { x: 40, y: 18, width: 24, height: 28 }
}
type Change = TrailAction extends infer A ? A extends { hash: string } ? Omit<A, 'hash'> : never : never

type SnakeView = TrailView & { doc: SnakeDoc }

async function snake() {
  const lib = await tempLibrary()
  const asset = await snakeCharacter(lib)
  const { assetId } = asset.meta
  const act = async (id: string, change: Change) => {
    const target = { root: lib.root, assetId: id }
    return await changeTrail(target, { ...change, hash: (await openTrail(target)).hash } as TrailAction) as SnakeView
  }
  const edit = (id: string, count: number) => act(id, { kind: 'edit', doc: { count, joined: { head: true, tail: true }, points: {} } })
  const cut = (id = assetId) => act(id, { kind: 'cut', source: { stageId: '04-touch', frameId: 'f1', turns: 3 }, boxes: BOXES })
  const recolor = async (id = assetId, kept: Record<string, number[]> = {}) => {
    const { view } = await colorVariant(lib.root, id, { kind: 'open' })
    const made = await colorVariant(lib.root, id, { kind: 'create', name: '노란뱀', snapshot: view!.snapshot, colors: COLORS, kept })
    return made.assetId!
  }
  const open = (id: string) => openTrail({ root: lib.root, assetId: id })
  /** The same character with a newer confirmed 손질: another outline color. */
  const newTouch = async () => {
    const touch = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    const draft = await touch.readDraft()
    const picture = snakePicture()
    applyVariantColors(picture.data, { [EDGE]: PUPIL }, new Set())
    await touch.replaceDraft(pixelDocument(64, 64, [...SNAKE_COLORS], await asset.blobs.put(encodePng(picture), 'png')), 'human',
      { inputs: [], startedFrom: null }, draft)
    await touch.commitVersion('human')
  }
  return { lib, asset, assetId, act, edit, cut, recolor, open, newTouch }
}

/** Every part of `to` is the one of `from` with the colors changed; the cells in `kept` are not. */
async function expectRecolored(source: AssetHandle, from: TrailDoc, variant: AssetHandle, to: TrailDoc, kept: Partial<Record<TrailPartId, number[]>> = {}) {
  for (const id of TRAIL_PARTS) {
    const [a, b] = [from.parts[id]!, to.parts[id]!]
    const picture = decodePng(await source.blobs.get(a.image))
    applyVariantColors(picture.data, COLORS, new Set(kept[id]))
    expect(Buffer.from(decodePng(await variant.blobs.get(b.image)).data).equals(Buffer.from(picture.data))).toBe(true)
    expect(b.image.hash).not.toBe(a.image.hash)
    expect({ ...b, image: null }).toEqual({ ...a, image: null })
  }
}

it('확정한 뱀의 부위 색만 바꾸고 점, 원본, 판을 옮겨 뱀이 든 묶음을 보낸다', async () => {
  const { lib, asset, assetId, act, cut, edit, recolor, open } = await snake()
  await cut()
  await edit(assetId, 7)
  const { doc } = await act(assetId, { kind: 'confirm' })
  const head = decodePng(await asset.blobs.get(doc.parts.head!.image))
  const cell = Array.from({ length: head.width * head.height }, (_, i) => i)
    .find((i) => head.data[i * 4 + 3] && rgbaColor(head.data, i * 4) === SKIN)!

  const made = await recolor(assetId, { 'trail-head.png': [cell] })
  const variant = await openAsset(lib, made)
  const view = await open(made)
  expect(view).toMatchObject({ version: 1, confirmed: true, undo: false, behind: [], doc: { count: 7, source: doc.source, joined: doc.joined } })
  await expectRecolored(asset, doc, variant, view.doc, { head: [cell] })
  expect((await latestTrail(asset))!.document).toEqual(doc)

  const sent = await writeExportBundle(lib, made)
  expect(sent.exportJson.version).toBe(4)
  const sentHead = decodePng(await readFile(join(sent.dir, 'trail-head.png')))
  expect(rgbaColor(sentHead.data, cell * 4)).toBe(SKIN)
  expect(new Set(Array.from({ length: head.width * head.height }, (_, i) => rgbaColor(sentHead.data, i * 4)))).toContain(EDGE)
})

it('확정하지 않은 뱀은 작업본으로만, 확정 뒤 고친 뱀은 확정판과 작업본을 따로 옮긴다', async () => {
  const { lib, asset, assetId, act, cut, edit, recolor, open } = await snake()
  await cut()
  const { doc: first } = await edit(assetId, 7)
  const draftOnly = await recolor()
  const draft = await open(draftOnly)
  expect(draft).toMatchObject({ version: null, confirmed: false, undo: false, doc: { count: 7 } })
  await expectRecolored(asset, first, await openAsset(lib, draftOnly), draft.doc)
  expect((await writeExportBundle(lib, draftOnly)).exportJson.version).toBe(2)

  await act(assetId, { kind: 'confirm' })
  await edit(assetId, 11)
  await changeTrail({ root: lib.root, assetId }, { kind: 'basicOnly', on: true })
  const both = await recolor()
  const variant = await openAsset(lib, both)
  expect(await open(both)).toMatchObject({ version: 1, confirmed: false, basicOnly: true, doc: { count: 11 } })
  expect((await latestTrail(variant))!.document).toMatchObject({ count: 7 })
  await expectRecolored(asset, first, variant, (await latestTrail(variant))!.document)
})

it('원본의 새 판으로 다시 만들면 뱀 판을 이어 붙이고, 변형에서 고친 뱀은 되돌리기로 남긴다', async () => {
  const { lib, assetId, act, cut, edit, recolor, open, newTouch } = await snake()
  await cut()
  await edit(assetId, 7)
  await act(assetId, { kind: 'confirm' })
  const made = await recolor()
  const variant = await openAsset(lib, made)
  const before = await latestTrail(variant)
  await edit(made, 5)

  await newTouch()
  await cut()
  await edit(assetId, 9)
  await act(assetId, { kind: 'confirm' })
  expect(await recolor(made)).toBe(made)
  const view = await open(made)
  // v1 of the variant stays; the two versions of the original follow it, cut from the variant's own 손질 판.
  expect(view).toMatchObject({ version: 3, confirmed: true, undo: true, behind: [], doc: { count: 9, source: { version: 3 } } })
  expect((await new StageStore(variant, 'trail').listVersions())).toEqual([1, 2, 3])
  expect(JSON.parse(await readFile(join(variant.dir, 'stages/trail/versions/v1.json'), 'utf8')).document).toEqual(before!.document)
  expect((await act(made, { kind: 'undo' })).doc.count).toBe(5)
})

it('원본에 뱀이 없으면 변형에서 만든 뱀을 다시 만들 때 그대로 둔다', async () => {
  const { lib, assetId, act, cut, edit, recolor, open, newTouch } = await snake()
  const made = await recolor()
  await cut(made)
  await edit(made, 5)
  const { doc } = await act(made, { kind: 'confirm' })
  await newTouch()
  await recolor(made)
  expect(await open(made)).toMatchObject({ doc, version: 1, confirmed: true, behind: TRAIL_PARTS.map((part) => ({ part, reason: 'version' })) })
  expect(await latestTrail(await openAsset(lib, assetId))).toBeNull()
})

it('06 부위로 만든 뱀은 새 캐릭터의 06을 가리키고, 다시 만들어도 오래된 부위로 뜨지 않는다', async () => {
  const { lib, asset, assetId, act, recolor, open, newTouch } = await snake()
  await confirmSnakeParts(asset, {})
  await act(assetId, { kind: 'reuse', source: { stageId: '06-parts', turns: 3 }, parts: { head: 'head.base', body: 'body_1.base', tail: 'tail_fin.base' } })
  const { doc } = await act(assetId, { kind: 'confirm' })
  const made = await recolor()
  const view = await open(made)
  expect(view).toMatchObject({ version: 1, confirmed: true, behind: [], doc: { parts: { head: { from: { stageId: '06-parts', version: 1, shapeId: 'head.base' } } } } })
  await expectRecolored(asset, doc, await openAsset(lib, made), view.doc)
  expect(await trailSendIssues(await openAsset(lib, made))).toEqual(await trailSendIssues(await openAsset(lib, assetId)))

  await newTouch()
  await recolor(made)
  expect(await open(made)).toMatchObject({ version: 2, confirmed: true, behind: [], doc: { parts: { head: { from: { stageId: '06-parts', version: 2 } } } } })
})
