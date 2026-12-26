import { describe, expect, it } from 'vitest'
import { pixelMethod } from '../../src/core/methods/pixel'
import { refuseWholeCuts } from '../../src/core/methods/pixel/layerChanges'
import { parsePixelDocument, type PixelDocument } from '../../src/core/methods/pixel/document'
import { drawOrder } from '../../src/core/methods/pixel/grid'
import { colorsArea, areaCells, findShape, type Grid } from '../../src/core/methods/pixel/tools'
import { documentHash } from '../../src/core/stage'
import { editorError } from '../../src/main/editorErrors'
import { DARK, RED } from './helpers'
import { GREEN, pictures, setup, step, type Paint } from './layerFixture'

const at = (color: string): Paint => [[2, 2, color]]
const grid = (rows: string[], colors: Record<string, string>): Grid =>
  ({ width: rows[0].length, height: rows.length, cells: rows.flatMap((row) => [...row].map((c) => colors[c] ?? null)) })

/** Bottom first: body, a, b, top — all on one cell, so any change of order shows. */
const four = () => setup([
  { id: 'body', cels: { f1: at(DARK), f2: at(DARK), f3: at(DARK) } }, { id: 'a', cels: { f1: at(RED), f2: at(RED) } },
  { id: 'b', cels: { f1: at(GREEN), f2: at(GREEN) } }, { id: 'top', cels: { f1: at(DARK), f3: at(RED) } }
])
const ids = (doc: PixelDocument): string[] => doc.layers.map(({ id }) => id)
const groupIn = (doc: PixelDocument): string => doc.groups![0].id

describe('W231 묶기', () => {
  it('묶고 풀어도 모든 컷이 같고, 묶음이 있을 때만 판 11이며, 다시 읽어도 같다', async () => {
    const fixture = await four()
    const before = await pictures(fixture, fixture.doc)
    const made = await step(fixture, { type: 'groupDown', layerId: 'b' })
    expect(made.layers.map(({ groupId }) => !!groupId)).toEqual([false, true, true, false])
    expect(made.schemaVersion).toBe(11)
    expect(documentHash(parsePixelDocument(JSON.parse(JSON.stringify(made))))).toBe(documentHash(made))
    expect(await pictures(fixture, made)).toEqual(before)
    const loose = await step(fixture, { type: 'ungroup', groupId: groupIn(made) })
    expect(loose).toEqual(fixture.doc)
    expect(loose.schemaVersion).toBe(3)
  })

  it('묶음째 앞뒤로 옮기면 안의 순서는 그대로고, 묶음 밖 레이어는 묶음을 통째로 넘는다', async () => {
    const fixture = await four()
    const made = await step(fixture, { type: 'groupDown', layerId: 'b' })
    const up = await step(fixture, { type: 'moveGroup', groupId: groupIn(made), delta: 1 })
    expect(ids(up)).toEqual(['body', 'top', 'a', 'b'])
    for (const { id } of up.frames) expect(drawOrder(up, id)).toEqual(ids(up))
    const down = await step(fixture, { type: 'moveLayer', layerId: 'body', delta: 1 })
    expect(ids(down)).toEqual(['top', 'body', 'a', 'b'])
    const over = await step(fixture, { type: 'moveLayer', layerId: 'body', delta: 1 })
    expect(ids(over)).toEqual(['top', 'a', 'b', 'body'])
    await expect(fixture.session.act({ type: 'moveLayer', layerId: 'b', delta: 1 })).rejects.toThrow('묶음 안에서 맨 앞')
  })

  it('컷별 앞뒤 값으로 바깥 레이어가 묶음 사이에 낀 컷이 있으면 컷과 레이어 이름을 보이고 막는다', async () => {
    const fixture = await setup([
      { id: 'body', cels: { f1: at(DARK) } }, { id: 'a', cels: { f1: at(RED), f2: at(RED) } },
      { id: 'b', cels: { f1: at(GREEN), f2: { paint: at(GREEN), cel: { z: 2 } } } }, { id: 'top', cels: { f2: at(DARK) } }
    ])
    const made = await step(fixture, { type: 'groupDown', layerId: 'b' })
    await expect(fixture.session.act({ type: 'moveGroup', groupId: groupIn(made), delta: 1 })).rejects.toThrow('2번 컷에서 「top」 레이어가 묶음 사이에')
    expect(await fixture.session.document()).toEqual(made)
  })

  it('떼어 낸 레이어와 원래 레이어처럼 같은 자리를 쓰는 묶음도 안의 순서를 지키며 옮긴다', async () => {
    const fixture = await setup([{ id: 'body', cels: { f1: [...at(DARK), [3, 3, RED]] } }, { id: 'top', cels: { f1: at(GREEN) } }])
    const split = await step(fixture, { type: 'cellsToLayer', layerId: 'body', cuts: [{ frameId: 'f1', cells: [{ x: 3, y: 3 }] }], keep: false })
    const piece = split.layers[1].id
    const made = await step(fixture, { type: 'groupDown', layerId: piece })
    const up = await step(fixture, { type: 'moveGroup', groupId: groupIn(made), delta: 1 })
    expect(drawOrder(up, 'f1')).toEqual(['top', 'body', piece])
  })

  it('보임과 잠금은 안의 레이어에 한꺼번에 가고, 잠긴 묶음은 합치기와 칠하기를 막는다', async () => {
    const fixture = await four()
    const groupId = groupIn(await step(fixture, { type: 'groupDown', layerId: 'b' }))
    const hidden = await step(fixture, { type: 'setGroupVisible', groupId, visible: false })
    expect(hidden.layers.map(({ visible }) => visible)).toEqual([true, false, false, true])
    await fixture.session.undo()
    const locked = await step(fixture, { type: 'setGroupLocked', groupId, locked: true })
    expect(locked.layers.map((layer) => !!layer.locked)).toEqual([false, true, true, false])
    await expect(fixture.session.act({ type: 'mergeGroup', groupId })).rejects.toThrow('레이어 잠김')
    await expect(fixture.session.act({ type: 'cells', layerId: 'a', cells: [{ x: 2, y: 2, before: RED, after: DARK }] })).rejects.toThrow('레이어 잠김')
  })

  it('묶음을 합치거나 안의 레이어를 지워 비면 묶음도 사라지고, 되돌리면 돌아온다', async () => {
    const fixture = await four()
    const before = await pictures(fixture, fixture.doc)
    const groupId = groupIn(await step(fixture, { type: 'groupDown', layerId: 'b' }))
    const merged = await step(fixture, { type: 'mergeGroup', groupId })
    expect(ids(merged)).toEqual(['body', 'a', 'top'])
    expect(await pictures(fixture, merged)).toEqual(before)
    expect(merged.groups).toBeUndefined()
    expect(merged.schemaVersion).toBeLessThan(11)
    await fixture.session.undo()
    await step(fixture, { type: 'deleteLayer', layerId: 'a' })
    expect((await step(fixture, { type: 'deleteLayer', layerId: 'b' })).groups).toBeUndefined()
  })
})

describe('W231 묶음과 특수 단계', () => {
  it('컷 전체 옮기기와 팔레트 색 고치기는 묶음에서 되고, 잠긴 묶음에서는 막힌다', async () => {
    const fixture = await four()
    const made = await step(fixture, { type: 'groupDown', layerId: 'b' })
    const move = async () => ({ type: 'translateFrame' as const, frameId: 'f1', dx: 1, dy: 0, expectedHash: documentHash(await fixture.session.document()) })
    const recolor = { type: 'editColor' as const, from: RED, to: '#123456' }
    for (const action of [await move(), recolor]) {
      expect((await step(fixture, action)).groups).toEqual(made.groups)
      await fixture.session.undo()
    }
    const locked = await step(fixture, { type: 'setGroupLocked', groupId: groupIn(made), locked: true })
    for (const action of [await move(), recolor]) await expect(fixture.session.act(action)).rejects.toThrow('레이어 잠김')
    expect(await fixture.session.document()).toEqual(locked)
  })

  it('묶어도 레이어가 여럿인 컷이라 통째로 다시 그리기는 막히고, 합치면 된다', async () => {
    const fixture = await setup([{ id: 'a', cels: { f1: at(RED) } }, { id: 'b', cels: { f1: at(GREEN) } }])
    const made = await step(fixture, { type: 'groupDown', layerId: 'b' })
    expect(() => refuseWholeCuts(made, ['f1'])).toThrow('레이어 2장')
    const merged = await step(fixture, { type: 'mergeGroup', groupId: groupIn(made) })
    expect(() => refuseWholeCuts(merged, ['f1'])).not.toThrow()
  })

  it('내보낸 파일은 묶기와 합치기 앞뒤가 같다', async () => {
    const fixture = await four()
    const exported = (doc: PixelDocument) => pixelMethod.exportFiles({ ...doc, tags: [{ name: '공격', from: 'f1', to: 'f3', direction: 'forward', repeat: 1 }] }, fixture.asset, fixture.asset.meta)
    const files = await exported(fixture.doc)
    const made = await step(fixture, { type: 'groupDown', layerId: 'b' })
    expect(await exported(made)).toEqual(files)
    expect(await exported(await step(fixture, { type: 'mergeGroup', groupId: groupIn(made) }))).toEqual(files)
  })
})

describe('W231 여러 컷 한꺼번에', () => {
  it('고른 컷의 고른 레이어만 색을 바꾸고 옮기고 지우며, 되돌리기 한 번이다', async () => {
    const fixture = await four()
    const red = await step(fixture, { type: 'editCuts', layerIds: ['a', 'b'], frameIds: ['f1', 'f2'], edit: { kind: 'recolor', from: GREEN, to: RED } })
    expect((await fixture.session.view()).history[0].reason).toContain('2컷 · 2픽셀 색 바꿈')
    expect(red.layers[2]).not.toEqual(fixture.doc.layers[2])
    expect(red.layers[0]).toEqual(fixture.doc.layers[0])
    await step(fixture, { type: 'editCuts', layerIds: ['a', 'b'], frameIds: ['f1', 'f2'], edit: { kind: 'move', dx: 1, dy: 0 } })
    await step(fixture, { type: 'editCuts', layerIds: ['b'], frameIds: ['f1', 'f2'], edit: { kind: 'clear' }, area: { x: 3, y: 2, width: 1, height: 1 } })
  })

  it('한 컷이라도 캔버스 밖으로 나가거나 잠겼으면 컷과 레이어를 알리고 아무것도 바꾸지 않는다', async () => {
    const fixture = await setup([{ id: 'a', cels: { f1: at(RED), f2: [[5, 2, RED]] } }, { id: 'b', locked: true, cels: { f1: at(DARK) } }])
    const move = (layerIds: string[]) => fixture.session.act({ type: 'editCuts', layerIds, frameIds: ['f1', 'f2'], edit: { kind: 'move', dx: 1, dy: 0 } })
    await expect(move(['a'])).rejects.toThrow('2번 컷 「a」')
    await expect(move(['b'])).rejects.toThrow('레이어 잠김')
    // The screen shows the reason itself, not only that the edit failed.
    expect(editorError(await move(['a']).catch((error: unknown) => error), false).error).toContain('2번 컷 「a」')
    expect(await fixture.session.document()).toEqual(fixture.doc)
  })

  it('여러 컷에서 한 레이어로 떼어도 모든 컷이 같고, 픽셀이 없는 컷이 있으면 전부 막는다', async () => {
    const fixture = await four()
    const before = await pictures(fixture, fixture.doc)
    const cells = [{ x: 2, y: 2 }]
    const split = await step(fixture, { type: 'cellsToLayer', layerId: 'a', cuts: [{ frameId: 'f1', cells }, { frameId: 'f2', cells }], keep: false })
    expect(split.layers).toHaveLength(5)
    expect(Object.keys((split.layers[2] as { cels: object }).cels)).toEqual(['f1', 'f2'])
    expect(await pictures(fixture, split)).toEqual(before)
    await expect(fixture.session.act({ type: 'cellsToLayer', layerId: 'b', cuts: [{ frameId: 'f1', cells }, { frameId: 'f3', cells }], keep: false })).rejects.toThrow('3번 컷')
  })
})

describe('W231 고르기와 찾기', () => {
  const colors = { k: DARK, r: RED, g: GREEN }
  const first = grid(['..........', '.krrk.kkkk', '.krrk.kggk', '.kkkk.kkkk', '..........'], colors)

  it('떨어진 같은 색을 모두 고르고, 영역 안의 색만 남긴다', () => {
    const all = colorsArea(first, new Set([RED, GREEN]))!
    expect(areaCells(first, all)).toEqual([12, 13, 22, 23, 27, 28])
    expect(areaCells(first, colorsArea(first, new Set([DARK]), { x: 0, y: 0, width: 5, height: 2 })!)).toEqual([11, 14])
  })

  it('함께 쓰는 외곽선은 찾는 색에서 빼고 맞닿은 것만 붙이며, 없는 컷은 비운다', () => {
    const moved = grid(['..........', '..krrkkkkk', '..krrkkggk', '..kkkkkkkk', '..........'], colors)
    const none = grid(['..........', '......kkkk', '......kggk', '......kkkk', '..........'], colors)
    const [found, missing] = findShape(first, [11, 12, 13, 14, 21, 22, 23, 24, 31, 32, 33, 34], [moved, none])
    expect(found.cells).toEqual([12, 13, 14, 15, 22, 23, 24, 25, 32, 33, 34, 35])
    expect(found.sure).toBe(true)
    expect(missing).toEqual({ cells: [], sure: false })
  })
})
