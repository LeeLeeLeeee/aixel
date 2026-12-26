import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { pixelMethod } from '../../src/core/methods/pixel'
import { checkPixelDocument } from '../../src/core/methods/pixel/checks'
import { parsePixelDocument, type Cel, type Layer, type PixelDocument, type PixelLayer } from '../../src/core/methods/pixel/document'
import { cellsToLayer, duplicateLayer, mergeLayers, refuseWholeCuts } from '../../src/core/methods/pixel/layerChanges'
import { BODY_KINDS, PREVIEW_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { pixelDocument } from '../../src/core/stages/pictures'
import { documentHash, StageStore } from '../../src/core/stage'
import { EditorSession } from '../../src/main/editorService'
import type { EditorAction } from '../../src/shared/editor'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

const GREEN = '#8ea26a'
const FRAMES = ['f1', 'f2', 'f3']
type Paint = [x: number, y: number, color: string][]

async function setup(layers: { id: string; kind?: 'pixel' | 'fx'; visible?: boolean; locked?: true; cels: Record<string, Paint | { paint: Paint; cel: Partial<Cel> }> }[]) {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '시험', palette: [DARK, RED, GREEN] })
  const asset = await openAsset(lib, assetId)
  const made = await Promise.all(layers.map(async ({ id, kind = 'pixel', visible = true, locked, cels }): Promise<Layer> => ({
    id, name: kind === 'fx' ? `fx.${id}` : id, kind, visible, ...(locked && { locked }),
    cels: Object.fromEntries(await Promise.all(Object.entries(cels).map(async ([frame, value]) => {
      const { paint, cel } = Array.isArray(value) ? { paint: value, cel: {} } : value
      const image = blankImage(6, 6)
      for (const [x, y, color] of paint) setPixel(image, x, y, color)
      return [frame, { image: await asset.blobs.put(encodePng(image), 'png'), x: 0, y: 0, z: 0, ...cel }] as const
    })))
  })))
  const doc: PixelDocument = { ...pixelDocument(6, 6, [DARK, RED, GREEN]), frames: FRAMES.map((id) => ({ id, durationMs: 100 })), layers: made }
  const stage = new StageStore<PixelDocument>(asset, `motion-${randomUUID()}`)
  await stage.createDraft(doc, 'human')
  const session = await EditorSession.open(lib.root, assetId, stage.stageId)
  return { asset, stage, session, doc: await session.document() }
}
type Fixture = Awaited<ReturnType<typeof setup>>

const pictures = async ({ asset }: Fixture, doc: PixelDocument): Promise<string[]> => (await Promise.all(doc.frames.flatMap(({ id }) =>
  [PREVIEW_KINDS, BODY_KINDS].map((kinds) => renderFrame(doc, asset, id, kinds))))).map(({ data }) => Buffer.from(data).toString('base64'))

/** Does it, undoes it and does it again: one step each way, back to exactly the same document. */
async function step(fixture: Fixture, action: EditorAction): Promise<PixelDocument> {
  const { session } = fixture
  const before = await session.document()
  const { history } = await session.view()
  await session.act(action)
  const after = await session.document()
  expect((await session.view()).history).toHaveLength(history.length + 1)
  await session.undo()
  expect(await session.document()).toEqual(before)
  await session.redo()
  expect(await session.document()).toEqual(after)
  return after
}

const BODY: Paint = [[1, 1, DARK], [2, 1, RED], [3, 1, RED], [2, 2, GREEN]]
const simple = () => setup([{ id: 'back', cels: { f1: [[3, 1, GREEN]], f2: [[1, 1, GREEN]] } },
  { id: 'body', cels: { f1: BODY, f2: BODY, f3: BODY } }, { id: 'hat', cels: { f1: [[2, 1, DARK]], f2: [[2, 2, RED]] } }])

describe('W230 떼기와 복사', () => {
  it('떼면 모든 컷 그림이 같고 원래 레이어의 고른 칸만 빠지며 바로 앞에 놓인다', async () => {
    const fixture = await simple()
    const before = await pictures(fixture, fixture.doc)
    const after = await step(fixture, { type: 'cellsToLayer', layerId: 'body', frameId: 'f1', cells: [{ x: 2, y: 1 }, { x: 3, y: 1 }, { x: 5, y: 5 }], keep: false })
    expect(await pictures(fixture, after)).toEqual(before)
    expect(after.layers.map(({ name }) => name)).toEqual(['back', 'body', 'body 조각', 'hat'])
    const { layers } = await fixture.session.view()
    expect([layers[1].cells[8], layers[1].cells[9], layers[1].cells[7]]).toEqual([null, null, DARK])
    expect(layers[2].cells.flatMap((c, i) => c ? [i] : [])).toEqual([8, 9])
    expect((after.layers[2] as PixelLayer).cels).not.toHaveProperty('f2')
    expect((after.layers[1] as PixelLayer).cels.f2).toEqual((fixture.doc.layers[1] as PixelLayer).cels.f2)
  })

  it('복사는 원래 레이어를 그대로 두고 그림도 바꾸지 않는다', async () => {
    const fixture = await simple()
    const after = await step(fixture, { type: 'cellsToLayer', layerId: 'body', frameId: 'f1', cells: [{ x: 2, y: 1 }], keep: true })
    expect(after.layers[1]).toEqual(fixture.doc.layers[1])
    expect(await pictures(fixture, after)).toEqual(await pictures(fixture, fixture.doc))
  })

  it('컷마다 다른 앞뒤 순서, 겹쳐 그린 칸, 섞기 표시가 있어도 떼고 복사한 그림이 같다', async () => {
    const at = (x: number, y: number) => ({ x, y })
    const fixture = await setup([
      { id: 'arm', cels: { f1: { paint: [[1, 1, RED], [2, 1, RED]], cel: { overdraw: [{ layerId: 'body', cells: [at(1, 1)] }] } }, f2: { paint: [[1, 1, RED]], cel: { z: 2 } } } },
      { id: 'body', cels: { f1: { paint: [[1, 1, DARK], [2, 1, GREEN], [3, 3, DARK]], cel: { dither: [at(1, 1), at(3, 3)], overdraw: [{ layerId: 'leg', cells: [at(3, 3), at(2, 1)] }] } }, f2: { paint: [[1, 1, DARK]], cel: { z: 1 } } } },
      { id: 'leg', cels: { f1: [[3, 3, RED], [2, 1, DARK]], f2: { paint: [[1, 1, GREEN]], cel: { z: -1 } } } }
    ])
    const before = await pictures(fixture, fixture.doc)
    for (const frameId of ['f1', 'f2']) {
      for (const keep of [true, false]) {
        const { changes } = await cellsToLayer(fixture.doc, fixture.asset, 'body', frameId, [at(1, 1), at(3, 3)], keep)
        const after = parsePixelDocument({ ...fixture.doc, layers: (changes[0] as { after: unknown }).after })
        expect(await pictures(fixture, after)).toEqual(before)
      }
    }
    for (const id of ['arm', 'body', 'leg']) {
      const copy = parsePixelDocument({ ...fixture.doc, layers: (duplicateLayer(fixture.doc, id).changes[0] as { after: unknown }).after })
      expect(await pictures(fixture, copy)).toEqual(before)
    }
  })

  it('떼기 앞뒤의 검사 결과와 내보낸 그림이 같다', async () => {
    const fixture = await simple()
    const exported = async (doc: PixelDocument) => (await pixelMethod.exportFiles({ ...doc, tags: [{ name: '공격', from: 'f1', to: 'f3', direction: 'forward', repeat: 1 }] }, fixture.asset, fixture.asset.meta))
      .files.map(({ path, bytes }) => [path, Buffer.from(bytes).toString('base64')])
    const checks = (doc: PixelDocument) => checkPixelDocument(doc, fixture.asset)
    const [files, found] = [await exported(fixture.doc), await checks(fixture.doc)]
    const after = await step(fixture, { type: 'cellsToLayer', layerId: 'body', frameId: 'f1', cells: [{ x: 2, y: 1 }], keep: false })
    expect(await exported(after)).toEqual(files)
    expect(await checks(after)).toEqual(found)
  })

  it('떼자마자 쓴 이름은 떼기와 함께 되돌리고, 그 뒤에 다른 것을 고쳤으면 따로 되돌린다', async () => {
    const fixture = await simple()
    const split = { type: 'cellsToLayer' as const, layerId: 'body', frameId: 'f1', cells: [{ x: 2, y: 1 }], keep: false }
    const id = await fixture.session.act(split) as string
    await fixture.session.act({ type: 'renameLayer', layerId: id, name: '목도리', fresh: true })
    const named = await fixture.session.document()
    expect(named.layers[2].name).toBe('목도리')
    expect((await fixture.session.view()).history).toHaveLength(1)
    await fixture.session.undo()
    expect(await fixture.session.document()).toEqual(fixture.doc)
    await fixture.session.redo()
    expect(await fixture.session.document()).toEqual(named)

    const second = await fixture.session.act({ ...split, cells: [{ x: 1, y: 1 }] }) as string
    const { document } = await fixture.stage.readDraft()
    await fixture.session.act({ type: 'cells', layerId: 'hat', cells: [{ x: 5, y: 5, before: null, after: RED }] })
    await fixture.session.act({ type: 'renameLayer', layerId: second, name: '끈', fresh: true })
    await fixture.session.undo()
    await fixture.session.undo()
    expect(await fixture.session.document()).toEqual(document)
  })

  it('고른 곳에 픽셀이 없으면 아무것도 바꾸지 않고 거절한다', async () => {
    const fixture = await simple()
    await expect(fixture.session.act({ type: 'cellsToLayer', layerId: 'body', frameId: 'f1', cells: [{ x: 5, y: 5 }], keep: false })).rejects.toThrow('픽셀이 없습니다')
    expect(await fixture.session.document()).toEqual(fixture.doc)
  })
})

describe('W230 복사, 지우기, 합치기', () => {
  it('레이어를 복사하고 지운다', async () => {
    const fixture = await simple()
    const copied = await step(fixture, { type: 'duplicateLayer', layerId: 'body' })
    expect(copied.layers.map(({ name }) => name)).toEqual(['back', 'body', 'body 복사', 'hat'])
    expect(await pictures(fixture, copied)).toEqual(await pictures(fixture, fixture.doc))
    const deleted = await step(fixture, { type: 'deleteLayer', layerId: copied.layers[2].id })
    expect(await pictures(fixture, deleted)).toEqual(await pictures(fixture, fixture.doc))
    expect(deleted.layers.map(({ id }) => id)).toEqual(['back', 'body', 'hat'])
  })

  it('아래와 합치면 한 레이어가 되고 모든 컷 그림이 같다', async () => {
    const fixture = await simple()
    const after = await step(fixture, { type: 'mergeDown', layerId: 'hat' })
    expect(after.layers.map(({ id }) => id)).toEqual(['back', 'body'])
    expect(await pictures(fixture, after)).toEqual(await pictures(fixture, fixture.doc))
  })

  it('보이는 것만 한 장으로 합치고 숨긴 레이어는 남긴다', async () => {
    const fixture = await setup([{ id: 'back', cels: { f1: BODY } }, { id: 'hidden', visible: false, cels: { f1: [[0, 0, RED]] } },
      { id: 'body', cels: { f1: [[2, 1, GREEN]], f2: BODY } }, { id: 'hat', cels: { f1: [[2, 1, DARK]], f3: BODY } }])
    const after = await step(fixture, { type: 'mergeVisible' })
    expect(after.layers.map(({ id }) => id)).toEqual(['back', 'hidden'])
    expect(after.layers[1]).toMatchObject({ visible: false, cels: (fixture.doc.layers[1] as PixelLayer).cels })
    expect(await pictures(fixture, after)).toEqual(await pictures(fixture, fixture.doc))
  })

  it('캔버스 밖 그림과 컷마다 다른 앞뒤 순서를 지키며 합친다', async () => {
    const fixture = await setup([{ id: 'a', cels: { f1: { paint: [[0, 0, RED], [3, 3, RED]], cel: { x: -2, y: 1, dither: [{ x: 3, y: 3 }] } }, f2: { paint: BODY, cel: { z: 1 } } } },
      { id: 'b', cels: { f1: { paint: [[2, 1, GREEN], [5, 5, DARK]], cel: { x: 3 } }, f2: [[2, 1, GREEN]] } }])
    const after = await step(fixture, { type: 'mergeVisible' })
    expect(await pictures(fixture, after)).toEqual(await pictures(fixture, fixture.doc))
    const cel = (after.layers[0] as PixelLayer).cels.f1
    expect(cel).toMatchObject({ x: -2, y: 0, dither: [{ x: 3, y: 4 }] })
  })

  it('어느 컷이든 사이에 낀 레이어로 그림이 달라지면 이유를 말하고 막는다', async () => {
    const fixture = await setup([{ id: 'a', cels: { f1: [[0, 0, RED]], f2: [[1, 1, RED]] } }, { id: 'mid', cels: { f1: [[4, 4, DARK]], f2: { paint: [[1, 1, DARK], [2, 2, DARK]], cel: {} } } },
      { id: 'b', cels: { f1: [[0, 0, GREEN]], f2: [[2, 2, GREEN]] } }])
    await expect(mergeLayers(fixture.doc, fixture.asset, ['a', 'b'])).rejects.toThrow('2번 컷 그림이 달라져 합치지 않음 · 사이에 「mid」 레이어 있음')
  })

  it('숨긴 레이어, 이펙트와 그림, 맨 아래는 합치기 이유를 보인다', async () => {
    const fixture = await setup([{ id: 'a', cels: { f1: BODY } }, { id: 'fire', kind: 'fx', cels: { f1: BODY } }, { id: 'b', visible: false, cels: { f1: BODY } }])
    const { layers, mergeVisibleWhy } = await fixture.session.view()
    expect(layers.map(({ mergeDownWhy }) => mergeDownWhy)).toEqual(['아래 레이어 없음', '그림과 이펙트는 따로 써서 한 장으로 못 합침', '「b」 레이어 숨김 · 보이기 먼저'])
    expect(mergeVisibleWhy).toBe('그림과 이펙트는 따로 써서 한 장으로 못 합침')
    await expect(fixture.session.act({ type: 'mergeVisible' })).rejects.toThrow('따로 써서')
  })
})

describe('W230 잠그기', () => {
  it('잠금을 문서에 담고, 값이 없는 옛 문서는 같은 판과 해시로 안 잠긴 채 연다', async () => {
    const fixture = await simple()
    expect(fixture.doc.schemaVersion).toBe(3)
    const { hash } = { hash: documentHash(fixture.doc) }
    expect(documentHash(parsePixelDocument(JSON.parse(JSON.stringify(fixture.doc))))).toBe(hash)
    expect((await fixture.session.view()).layers.map(({ locked }) => locked)).toEqual([false, false, false])
    const locked = await step(fixture, { type: 'setLayerLocked', layerId: 'body', locked: true })
    expect(locked).toMatchObject({ schemaVersion: 10, layers: [{}, { locked: true }, {}] })
    const open = await step(fixture, { type: 'setLayerLocked', layerId: 'body', locked: false })
    expect(documentHash(open)).toBe(hash)
  })

  it('사람의 어떤 고치기도 잠근 레이어를 바꾸지 못하고 다른 레이어는 고친다', async () => {
    const fixture = await simple()
    await fixture.session.act({ type: 'setLayerLocked', layerId: 'body', locked: true })
    const doc = await fixture.session.document()
    const refused: EditorAction[] = [
      { type: 'cells', layerId: 'body', cells: [{ x: 1, y: 1, before: DARK, after: RED }] },
      { type: 'translateFrame', frameId: 'f1', dx: 0, dy: 1, expectedHash: documentHash(doc) },
      { type: 'editColor', from: GREEN, to: '#123456' },
      { type: 'cellsToLayer', layerId: 'body', frameId: 'f1', cells: [{ x: 1, y: 1 }], keep: false },
      { type: 'deleteLayer', layerId: 'body' }, { type: 'mergeDown', layerId: 'body' }, { type: 'mergeDown', layerId: 'hat' }, { type: 'mergeVisible' }
    ]
    for (const action of refused) await expect(fixture.session.act(action), action.type).rejects.toThrow('잠')
    expect(await fixture.session.document()).toEqual(doc)
    await fixture.session.act({ type: 'cells', layerId: 'hat', cells: [{ x: 5, y: 5, before: null, after: RED }] })
    await fixture.session.act({ type: 'cellsToLayer', layerId: 'body', frameId: 'f1', cells: [{ x: 1, y: 1 }], keep: true })
    expect((await fixture.session.document()).layers.map(({ locked }) => locked)).toEqual([undefined, true, undefined, undefined])
  })

  it('잠그기 전에 고친 것도 되돌리고 다시 한다', async () => {
    const fixture = await simple()
    await fixture.session.act({ type: 'cells', layerId: 'body', cells: [{ x: 1, y: 1, before: DARK, after: RED }] })
    await fixture.session.act({ type: 'setLayerLocked', layerId: 'body', locked: true })
    const doc = await fixture.session.document()
    await fixture.session.undo()
    await fixture.session.undo()
    expect(await fixture.session.document()).toEqual(fixture.doc)
    await fixture.session.redo()
    await fixture.session.redo()
    expect(await fixture.session.document()).toEqual(doc)
  })

  it('AI 실행은 칸, 문서 값, 작업본 바꾸기 어느 쪽으로도 잠근 레이어를 못 바꾼다', async () => {
    const fixture = await simple()
    await fixture.session.act({ type: 'setLayerLocked', layerId: 'body', locked: true })
    const draft = await fixture.stage.readDraft()
    const baseHash = documentHash(draft.document)
    const cells = { type: 'cells' as const, layerId: 'body', frameId: 'f1', cells: [{ x: 1, y: 1, before: DARK, after: RED }] }
    await expect(fixture.stage.applyEdit({ author: 'run:r1', reason: 'AI', baseHash, changes: [cells] })).rejects.toThrow('레이어 잠김')
    const emptied = structuredClone(draft.document)
    delete (emptied.layers[1] as PixelLayer).cels.f2
    await expect(fixture.stage.applyEdit({ author: 'run:r1', reason: 'AI', baseHash, changes: [{ type: 'value', path: ['layers'], before: draft.document.layers, after: emptied.layers } as never] })).rejects.toThrow('레이어 잠김')
    await expect(fixture.stage.replaceDraft(emptied, 'run:r1', { inputs: [], startedFrom: null }, draft)).rejects.toThrow('레이어 잠김')
    expect((await fixture.stage.readDraft()).document).toEqual(draft.document)
  })
})

describe('W230 AI가 컷을 통째로 다시 그릴 때', () => {
  it('나눈 레이어나 잠근 레이어가 있는 컷은 시작하기 전에 막고, 한 장인 컷은 둔다', async () => {
    const { doc } = await setup([{ id: 'body', cels: { f1: BODY, f2: BODY, f3: BODY } }, { id: 'scarf', cels: { f1: BODY } }, { id: 'old', visible: false, cels: { f2: BODY } }])
    expect(() => refuseWholeCuts(doc, ['f2', 'f1'])).toThrow('1번 컷 그림이 레이어 2장에 나뉘어')
    expect(() => refuseWholeCuts(doc, ['f2', 'f3'])).not.toThrow()
    const locked = { ...doc, layers: doc.layers.map((layer) => layer.id === 'body' ? { ...layer, locked: true as const } : layer) }
    expect(() => refuseWholeCuts(locked, ['f2'])).toThrow('2번 컷 · 「body」 레이어 잠김')
  })
})
