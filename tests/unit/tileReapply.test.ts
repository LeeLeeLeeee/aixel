import { expect, it } from 'vitest'
import { cellKey, pixelChanges } from '../../src/renderer/workspace/tiles/pixelChanges'
import { reapplyBaseMap, reapplyShape, reapplyTestMap, type ShapeSave } from '../../src/renderer/workspace/tiles/mapReapply'
import { baseChanged, baseUndo, emptyBaseMap } from '../../src/shared/tileBaseMap'
import { proposedEdge } from '../../src/shared/tileEdgeShape'
import { emptyTestMap, testMapChanged, testMapUndo, testMapWith } from '../../src/shared/tileTestMap'

it('시험 맵에서 고친 칸만 다시 적용하고 되돌리면 상대의 판이 남는다', () => {
  const base = emptyTestMap()
  const mine = testMapChanged(base, testMapWith(base, [0], 1))
  const fresh = { ...testMapChanged(base, testMapWith(base, [1], 1)), revision: 1 }
  const next = reapplyTestMap(base, mine, fresh)
  expect(next.cells.slice(0, 3)).toBe('110')
  expect(testMapUndo(next)?.cells).toBe(fresh.cells)
  expect(() => reapplyTestMap(base, mine, emptyTestMap(8, 8))).toThrow('대상이 바뀌어')
})

it('바탕 맵의 지운 고정 칸은 반영하고 최신 판의 비율과 다른 고정 칸을 보존한다', () => {
  const base = { ...emptyBaseMap(2), pins: { 0: 1 } }
  const mine = baseChanged(base, { pins: { 2: 0 } })
  const fresh = { ...baseChanged(base, { weights: [42, 58], pins: { 0: 1, 1: 1 } }), revision: 1 }
  const next = reapplyBaseMap(base, mine, fresh)
  expect(next.pins).toEqual({ 1: 1, 2: 0 })
  expect(next.weights).toEqual(fresh.weights)
  expect(baseUndo(next)?.pins).toEqual(fresh.pins)
  expect(() => reapplyBaseMap(base, mine, emptyBaseMap(3))).toThrow('대상이 바뀌어')
})

it('같은 경계 조각에서도 고친 픽셀만 합치고 고정점이 달라졌으면 멈춘다', () => {
  const base: ShapeSave = { schemaVersion: 1, revision: 1, values: proposedEdge(32), stored: true, brush: { 1: '.1..' } }
  const mine = { ...base, brush: { 1: '..1.' } }
  const fresh = { ...base, revision: 2, brush: { 1: '.1.0' } }
  expect(reapplyShape(base, mine, fresh).brush).toEqual({ 1: '..10' })
  expect(() => reapplyShape(base, mine, { ...fresh, values: { ...base.values, anchor: 15 } })).toThrow('대상이 바뀌어')
})

it('마지막 색이 처음과 다른 조각·칸만 다시 적용하고 되돌리기는 다른 판에 보내지 않는다', () => {
  const dark = { x: 1, y: 1, color: '#222222' }
  const light = { ...dark, color: '#eeeeee' }
  const last = { kind: 'paint' as const, cut: 'p2', cells: [light] }
  const before = { [cellKey('p1', dark)]: dark.color, [cellKey('p2', dark)]: dark.color }
  expect(pixelChanges([
    { kind: 'paint', cut: 'p1', cells: [light] },
    { kind: 'paint', cut: 'p2', cells: [{ ...light, color: '#555555' }] },
    { kind: 'paint', cut: 'p1', cells: [dark] }, last
  ], before)).toEqual([last])
  expect(() => pixelChanges([{ kind: 'undo' }], before)).toThrow('칠하기만')
  expect(() => pixelChanges([last], {})).toThrow('처음 칠한 판')
})
