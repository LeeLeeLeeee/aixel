import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openLibrary } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { listParts, readPart, removePart } from '../../src/core/partDrawer'
import { partPicture } from '../../src/shared/partDrawer'
import { DARK, RED } from './helpers'
import { GREEN, pictures, setup, step } from './layerFixture'

const scarf = () => setup([
  { id: 'body', cels: { f1: [[2, 5, DARK]], f2: [[2, 5, DARK]], f3: [[2, 5, DARK]] } },
  { id: 'cloth', cels: { f1: [[2, 2, RED], [3, 2, RED]], f2: [[3, 3, RED]] } },
  { id: 'trim', cels: { f1: [[3, 2, GREEN]] } }
])
const painted = async (fixture: Awaited<ReturnType<typeof setup>>, doc: PixelDocument, at: number, frameId: string): Promise<[number, number, string][]> => {
  const { cells, width } = await layerGrid(doc, fixture.asset, doc.layers[at], frameId)
  return cells.flatMap((color, i): [number, number, string][] => color ? [[i % width, Math.floor(i / width), color]] : [])
}

it('묶음을 서랍에 저장해 자리와 컷을 정해 넣고, 서랍에서 지워도 넣은 그림은 그대로다', async () => {
  const fixture = await scarf()
  const lib = await openLibrary(fixture.session.root)
  await fixture.session.savePart(['cloth', 'trim'], ' 목도리 ')
  expect(await fixture.session.document()).toEqual(fixture.doc)
  const { parts: [part] } = await listParts(lib)
  // One box for both cuts it is painted in; the third cut has nothing and is left out.
  expect(part).toMatchObject({ name: '목도리', width: 2, height: 2, aboveGround: 4 })
  expect(part.layers.map(({ name, cuts }) => [name, cuts.length])).toEqual([['cloth', 2], ['trim', 2]])
  expect(partPicture(part, 0)).toEqual([RED, GREEN, null, null])
  expect(partPicture(part, 1)).toEqual([null, null, null, RED])

  const after = await step(fixture, { type: 'insertPart', partId: part.id, x: 0, y: 0, cuts: [{ frameId: 'f2', picture: 0 }, { frameId: 'f3', picture: 1 }], colors: 'match' })
  expect(after.groups).toEqual([{ id: after.layers[3].groupId, name: '목도리' }])
  expect(after.layers.slice(3).map(({ name }) => name)).toEqual(['cloth', 'trim'])
  expect(await painted(fixture, after, 3, 'f2')).toEqual([[0, 0, RED], [1, 0, RED]])
  expect(await painted(fixture, after, 3, 'f3')).toEqual([[1, 1, RED]])
  expect(await painted(fixture, after, 3, 'f1')).toEqual([])
  const shown = await pictures(fixture, after)
  await removePart(lib, part.id)
  expect((await listParts(lib)).parts).toEqual([])
  expect(await pictures(fixture, after)).toEqual(shown)
})

it('팔레트에 없는 색은 더하거나 가까운 색으로 바꾸고, 되돌리면 팔레트도 돌아온다', async () => {
  const from = await scarf()
  await from.session.act({ type: 'editColor', from: RED, to: '#fe0102' })
  await from.session.savePart(['cloth'], '목도리')
  const [part] = (await listParts(await openLibrary(from.session.root))).parts
  await from.session.undo()
  const put = (colors: 'add' | 'match') => step(from, { type: 'insertPart', partId: part.id, x: 1, y: 1, cuts: [{ frameId: 'f1', picture: 0 }], colors })
  const added = await put('add')
  expect(added.palette).toEqual([...from.doc.palette, '#fe0102'])
  expect(await painted(from, added, 3, 'f1')).toContainEqual([1, 1, '#fe0102'])
  await from.session.undo()
  expect(await from.session.document()).toEqual(from.doc)
  const matched = await put('match')
  expect(matched.palette).toEqual(from.doc.palette)
  expect((await painted(from, matched, 3, 'f1')).every(([, , color]) => from.doc.palette.includes(color))).toBe(true)
  // One layer needs no group and takes the part's name.
  expect([matched.groups, matched.layers[3].name]).toEqual([undefined, '목도리'])
})

it('캔버스 밖이면 전부 막고, 망가진 부품은 세어 알리며, 라이브러리 밖 이름은 받지 않는다', async () => {
  const fixture = await scarf()
  const lib = await openLibrary(fixture.session.root)
  await fixture.session.savePart(['cloth'], '목도리')
  const [part] = (await listParts(lib)).parts
  await expect(fixture.session.act({ type: 'insertPart', partId: part.id, x: -1, y: 0, cuts: [{ frameId: 'f1', picture: 1 }, { frameId: 'f2', picture: 0 }], colors: 'match' })).rejects.toThrow('2번 컷 · 부품이 캔버스 밖')
  expect(await fixture.session.document()).toEqual(fixture.doc)
  await expect(fixture.session.savePart(['cloth'], '  ')).rejects.toThrow('이름이 비어')
  const dir = join(lib.root, 'parts', part.id)
  await rm(join(dir, (await readdir(dir)).find((name) => name.endsWith('.png'))!))
  expect(await listParts(lib)).toEqual({ parts: [], unreadable: 1 })
  await expect(readPart(lib, '../assets')).rejects.toThrow('없는 부품')
  await expect(removePart(lib, '..')).rejects.toThrow('없는 부품')
})
