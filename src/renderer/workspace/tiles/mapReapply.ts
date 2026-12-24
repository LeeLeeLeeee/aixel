import { baseChanged, type BaseMapFile } from '../../../shared/tileBaseMap'
import type { TileEdgeFile } from '../../../shared/tileEdgeShape'
import { testMapChanged, type TestMapFile } from '../../../shared/tileTestMap'

const incompatible = '편집 대상이 바뀌어 다시 적용할 수 없습니다. 최신으로 다시 열어 주세요.'

function checkGrid(base: { cols: number; rows: number }, mine: typeof base, fresh: typeof base): void {
  if ([mine, fresh].some((map) => map.cols !== base.cols || map.rows !== base.rows)) throw new Error(incompatible)
}

function changedCells(base: string, mine: string, fresh: string): string {
  if (base.length !== fresh.length || mine.length !== fresh.length) throw new Error(incompatible)
  return [...fresh].map((cell, i) => base[i] === mine[i] ? cell : mine[i]).join('')
}

/** Explicit reapply takes the local value only where the user edited it, including erased pins. */
function changedKeys<T extends object>(base: T, mine: T, fresh: T): T {
  const next = { ...fresh }
  for (const key of new Set([...Object.keys(base), ...Object.keys(mine)] as (keyof T)[])) {
    if (base[key] === mine[key]) continue
    if (key in mine) next[key] = mine[key]
    else delete next[key]
  }
  return next
}

export function reapplyTestMap(base: TestMapFile, mine: TestMapFile, fresh: TestMapFile): TestMapFile {
  const baseIds = new Set(base.savedAreas?.map(({ id }) => id))
  const mineIds = new Set(mine.savedAreas?.map(({ id }) => id))
  const areas = (fresh.savedAreas ?? []).filter(({ id }) => !baseIds.has(id) || mineIds.has(id))
  const occupied = new Set(areas.map(({ number }) => number))
  for (const area of mine.savedAreas ?? []) {
    if (baseIds.has(area.id) || areas.some(({ id }) => id === area.id)) continue
    const number = occupied.has(area.number) ? Math.max(...occupied) + 1 : area.number
    occupied.add(number)
    areas.push({ ...area, number })
  }
  if (base.cols === mine.cols && base.rows === mine.rows && base.cells === mine.cells) return testMapChanged(fresh, fresh, areas)
  checkGrid(base, mine, fresh)
  return testMapChanged(fresh, { cols: fresh.cols, rows: fresh.rows, cells: changedCells(base.cells, mine.cells, fresh.cells) }, areas)
}

export function reapplyBaseMap(base: BaseMapFile, mine: BaseMapFile, fresh: BaseMapFile): BaseMapFile {
  checkGrid(base, mine, fresh)
  if (mine.confirmed || [mine, fresh].some((file) => file.weights.length !== base.weights.length ||
    file.origin?.x !== base.origin?.x || file.origin?.y !== base.origin?.y)) throw new Error(incompatible)
  // Never replace another window's decoration definitions or ratio table as a side effect of a cell edit.
  const table = <T,>(before: T, local: T, latest: T): T => {
    if (JSON.stringify(before) === JSON.stringify(local)) return latest
    if (JSON.stringify(before) !== JSON.stringify(latest)) throw new Error(incompatible)
    return local
  }
  return baseChanged(fresh, {
    seed: base.seed === mine.seed ? fresh.seed : mine.seed,
    weights: table(base.weights, mine.weights, fresh.weights),
    decos: table(base.decos, mine.decos, fresh.decos),
    pins: changedKeys(base.pins, mine.pins, fresh.pins),
    deco: changedKeys(base.deco, mine.deco, fresh.deco)
  })
}

export type ShapeSave = TileEdgeFile & { stored: boolean }

export function reapplyShape(base: ShapeSave, mine: ShapeSave, fresh: ShapeSave): ShapeSave {
  if ((base.stored && !fresh.stored) || !mine.stored) throw new Error(incompatible)
  if (base.values.anchor !== fresh.values.anchor && JSON.stringify(base.brush) !== JSON.stringify(mine.brush)) throw new Error(incompatible)
  if (base.values.anchor !== mine.values.anchor && JSON.stringify(base.brush) !== JSON.stringify(fresh.brush)) throw new Error(incompatible)
  const values = changedKeys(base.values, mine.values, fresh.values)
  const { side } = base.values
  if (side && mine.values.side && fresh.values.side) values.side = changedKeys(side, mine.values.side, fresh.values.side)
  const brush = { ...fresh.brush }
  for (const id of new Set([...Object.keys(base.brush), ...Object.keys(mine.brush)])) {
    if (base.brush[id] === mine.brush[id]) continue
    const blank = '.'.repeat((base.brush[id] ?? mine.brush[id]).length)
    const pixels = changedCells(base.brush[id] ?? blank, mine.brush[id] ?? blank, fresh.brush[id] ?? blank)
    if (pixels === blank) delete brush[id]
    else brush[id] = pixels
  }
  return { ...fresh, stored: true, values, brush }
}
