import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import type { EditChange } from '../../src/core/edits'
import { importPicture } from '../../src/core/importPicture'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import {
  addFrame, addTag, appendReturnCuts, changedCuts, deleteFrame, duplicateFrame, editTag, moveFrame, restoreCut, setFrameDuration, setFrameDurations, tagsOf
} from '../../src/core/methods/pixel/frameChanges'
import { documentHash, StageStore } from '../../src/core/stage'
import { touchChanges } from '../../src/core/stages/pictures'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

async function setup(): Promise<StageStore<PixelDocument>> {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '시험', palette: [DARK, RED] })
  return new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
}

async function edit(stage: StageStore<PixelDocument>, build: (doc: PixelDocument) => EditChange[]): Promise<PixelDocument> {
  const doc = (await stage.readDraft()).document
  const saved = await stage.saveEdit({ author: 'human', baseHash: documentHash(doc), changes: build(doc) })
  if (!saved) throw new Error('바뀐 것이 없습니다')
  return saved.document
}

const ids = (doc: PixelDocument): string[] => doc.frames.map((f) => f.id)

describe('frame changes', () => {
  it('appends the interior backwards with its times and cels, extends only this tag and undoes once', async () => {
    const stage = await setup()
    for (let n = 2; n <= 6; n++) await edit(stage, d => addFrame(d, { id: 'f' + n, durationMs: n * 30 }).changes)
    await edit(stage, () => [{ type: 'cells', layerId: 'body', frameId: 'f3', cells: [{ x: 0, y: 0, before: null, after: RED }] }])
    await edit(stage, d => addTag(d, { name: '추', from: 'f1', to: 'f5', repeat: 1 }))
    await edit(stage, d => addTag(d, { name: '끝', from: 'f6', to: 'f6' }))
    const base = await edit(stage, d => addTag(d, { name: '둘', from: 'f4', to: 'f5' }))
    for (const tag of ['끝', '둘']) expect(() => appendReturnCuts(base, tag)).toThrow('3컷')
    const result = await edit(stage, d => appendReturnCuts(d, '추'))
    expect(result.frames.slice(5, 8).map(f => f.durationMs)).toEqual([120, 90, 60])
    const layer = result.layers[0]
    if (layer.kind !== 'pixel') throw new Error('pixel')
    expect(layer.cels.f3).toBeDefined()
    expect(layer.cels[result.frames[6].id]).toEqual(layer.cels.f3)
    expect(new Set(ids(result)).size).toBe(9)
    expect(result.frames[8].id).toBe('f6')
    expect(result.tags[0]).toEqual({ ...base.tags[0], to: result.frames[7].id })
    expect(result.tags.slice(1)).toEqual(base.tags.slice(1))
    await stage.undo()
    expect((await stage.readDraft()).document).toEqual(base)
  })

  it('compares the later pictures, empty cuts, order, individual times, ranges and repeats', async () => {
    const stage = await setup()
    await edit(stage, d => duplicateFrame(d, 'f1').changes)
    const base = await edit(stage, d => addTag(d, { name: '추', from: 'f1', to: d.frames[1].id }))
    const compare = (doc: PixelDocument) => touchChanges(stage.asset, base, doc)
    expect(await compare(structuredClone(base))).toEqual({ changedCells: 0, cutChanges: '' })
    const changed = structuredClone(base)
    const layer = changed.layers[0]
    if (layer.kind !== 'pixel') throw new Error('pixel')
    delete layer.cels[changed.frames[1].id]
    expect(await compare(changed)).toEqual({ changedCells: 5, cutChanges: '2번 컷에서 5칸 변경' })
    const reversed = { ...base, frames: [...base.frames].reverse(), tags: [{ ...base.tags[0], from: base.frames[1].id, to: 'f1' }] }
    expect((await compare(reversed)).cutChanges).toBe('순서 변경')
    const timed = structuredClone(base)
    timed.frames[0].durationMs += 5
    timed.frames[1].durationMs -= 5
    expect((await compare(timed)).cutChanges).toContain('시간 변경')
    const tag = base.tags[0]
    expect((await compare({ ...base, tags: [{ ...tag, to: 'f1' }] })).cutChanges).toBe('구간 변경')
    expect((await compare({ ...base, tags: [{ ...tag, repeat: 1 }] })).cutChanges).toBe('반복 변경')
    expect((await compare({ ...base, tags: [{ ...tag, direction: 'reverse' }] })).cutChanges).toBe('반복 변경')
    expect((await compare({ ...base, frames: [...base.frames, { id: 'blank', durationMs: 10 }] })).cutChanges).toBe('2→3컷')
  })

  it('keeps cut IDs through add, duplicate, move and delete, and undoes each in turn', async () => {
    const stage = await setup()
    let made = ''
    let doc = await edit(stage, (d) => {
      const r = addFrame(d, { durationMs: 80 })
      made = r.frameId
      return r.changes
    })
    expect(ids(doc)).toEqual(['f1', made])
    expect(doc.frames[1].durationMs).toBe(80)
    let copy = ''
    doc = await edit(stage, (d) => {
      const r = duplicateFrame(d, 'f1')
      copy = r.frameId
      return r.changes
    })
    expect(ids(doc)).toEqual(['f1', copy, made])
    const body = doc.layers.find((l) => l.id === 'body')
    if (!body || body.kind !== 'pixel') throw new Error('body 레이어')
    expect(body.cels[copy]).toEqual(body.cels.f1)
    doc = await edit(stage, (d) => moveFrame(d, 'f1', 2))
    expect(ids(doc)).toEqual([copy, made, 'f1'])
    doc = await edit(stage, (d) => deleteFrame(d, copy))
    expect(ids(doc)).toEqual([made, 'f1'])
    const after = doc.layers.find((l) => l.id === 'body')
    if (!after || after.kind !== 'pixel') throw new Error('body 레이어')
    expect(after.cels[copy]).toBeUndefined()
    expect(after.cels.f1).toEqual(body.cels.f1)

    await stage.undo()
    await stage.undo()
    expect(ids((await stage.readDraft()).document)).toEqual(['f1', copy, made])
    await stage.redo()
    expect(ids((await stage.readDraft()).document)).toEqual([copy, made, 'f1'])
  })

  it('moves tags with their cuts: insert inside grows, after the end does not, delete shrinks, an emptied tag goes', async () => {
    const stage = await setup()
    let second = ''
    let doc = await edit(stage, (d) => {
      const r = addFrame(d)
      second = r.frameId
      return r.changes
    })
    doc = await edit(stage, (d) => addTag(d, { name: '걷기', from: 'f1', to: second }))
    expect(doc.tags[0]).toMatchObject({ name: '걷기', from: 'f1', to: second, direction: 'forward', repeat: 0 })
    let after = ''
    doc = await edit(stage, (d) => {
      const r = duplicateFrame(d, second)
      after = r.frameId
      return r.changes
    })
    expect(doc.tags[0].to).toBe(second)
    expect(tagsOf(doc, after)).toEqual([])
    let third = ''
    doc = await edit(stage, (d) => {
      const r = addFrame(d, { at: 1 })
      third = r.frameId
      return r.changes
    })
    expect(ids(doc)).toEqual(['f1', third, second, after])
    expect(tagsOf(doc, third)).toEqual(['걷기'])
    // Moving keeps the tag's places: the cut moved out leaves it, the cut pushed in joins it.
    doc = await edit(stage, (d) => moveFrame(d, second, 3))
    expect(ids(doc)).toEqual(['f1', third, after, second])
    expect(doc.tags[0]).toMatchObject({ from: 'f1', to: after })
    doc = await edit(stage, (d) => deleteFrame(d, third))
    doc = await edit(stage, (d) => deleteFrame(d, after))
    expect(ids(doc)).toEqual(['f1', second])
    expect(doc.tags[0]).toMatchObject({ from: 'f1', to: 'f1' })
    expect(() => addTag(doc, { name: '걷기', from: 'f1', to: 'f1' })).toThrow('같은 이름')
    expect(() => addTag(doc, { name: '뛰기', from: second, to: 'f1' })).toThrow('뒤에')
    doc = await edit(stage, (d) => editTag(d, '걷기', { name: '서 있기', from: 'f1', to: 'f1', repeat: 0 }))
    expect(doc.tags.map((t) => t.name)).toEqual(['서 있기'])
    doc = await edit(stage, (d) => addTag(d, { name: '한 컷', from: second, to: second }))
    doc = await edit(stage, (d) => deleteFrame(d, second))
    expect(doc.tags).toEqual([{ name: '서 있기', from: 'f1', to: 'f1', direction: 'forward', repeat: 0 }])
    expect(() => deleteFrame(doc, 'f1')).toThrow('마지막 한 컷')
  })

  it('changes cut times in one bundle and refuses times out of range before changing any', async () => {
    const stage = await setup()
    let second = ''
    await edit(stage, (d) => {
      const r = addFrame(d)
      second = r.frameId
      return r.changes
    })
    const doc = await edit(stage, (d) => setFrameDurations(d, { f1: 150, [second]: 70 }))
    expect(doc.frames.map((f) => f.durationMs)).toEqual([150, 70])
    expect(() => setFrameDurations(doc, { f1: 90, [second]: 0 })).toThrow('컷 시간')
    expect(setFrameDuration(doc, 'f1', 150)).toEqual([])
  })

  it('puts one cut back as a confirmed version has it, and names the cuts that changed', async () => {
    const stage = await setup()
    let second = ''
    await edit(stage, (d) => {
      const r = duplicateFrame(d, 'f1')
      second = r.frameId
      return r.changes
    })
    const version = (await stage.commitVersion('human')).document
    let doc = await edit(stage, (d) => [
      { type: 'cells', layerId: 'body', frameId: second, cells: [{ x: 0, y: 0, before: null, after: RED }] } as EditChange,
      ...setFrameDuration(d, second, 300)
    ])
    expect(changedCuts(version, doc)).toEqual({ changed: [second], added: [], removed: [], reordered: false })
    doc = await edit(stage, (d) => restoreCut(d, version, second))
    expect(changedCuts(version, doc).changed).toEqual([])
    expect(restoreCut(doc, version, second)).toEqual([])
    const added = addFrame(doc)
    expect(() => restoreCut({ ...doc, frames: [...doc.frames, { id: added.frameId, durationMs: 100 }] }, version, added.frameId)).toThrow('견줄 판에 없어')
  })
})
