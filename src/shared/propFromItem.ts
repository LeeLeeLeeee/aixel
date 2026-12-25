// W214 「이 판으로 소품 만들기」: a prop of its own that starts from a confirmed item, cell for cell.
import { propCanvas, propSettingsProblem, type PropSettings, type PropView } from './kinds'
import type { CellPoint } from './stages'

export interface ItemForProp {
  version: number
  name: string
  /** The confirmed picture as it goes to the game (data: URL), `size` cells square. */
  png: string
  size: number
  /** Pixel edges inside the picture. */
  anchor: CellPoint
  view: PropView
  /** One cell of the item's game, or 16 without one. */
  tileSize: number
}

export interface PropFromItemPlan {
  settings: PropSettings
  canvas: { width: number; height: number }
  /** Where the item's picture goes on the canvas: standing on the bottom row, in the middle. */
  shift: CellPoint
  anchor: CellPoint
}

/** The smallest prop canvas that holds the whole item, or why there is none. */
export function propFromItemPlan({ size, anchor, view }: Pick<ItemForProp, 'size' | 'anchor' | 'view'>, tileSize: number): PropFromItemPlan | string {
  const settings = (cells: number, heightAllowance: number): PropSettings => ({
    footprint: { cols: cells, rows: view === 'quarter' ? cells : 1 }, tileSize, heightAllowance, view, light: null, exitFrame: false
  })
  const problem = propSettingsProblem(settings(1, 0))
  if (problem) return problem
  for (let cells = 1; cells <= 8; cells++) {
    if (propCanvas(settings(cells, 0)).width < size) continue
    for (let above = 0; above <= 8; above++) {
      const canvas = propCanvas(settings(cells, above))
      if (canvas.height < size) continue
      const shift = { x: Math.floor((canvas.width - size) / 2), y: canvas.height - size }
      return { settings: settings(cells, above), canvas, shift, anchor: { x: anchor.x + shift.x, y: anchor.y + shift.y } }
    }
  }
  return `한 칸 ${tileSize}px로는 ${size}×${size}px 그림이 들어가지 않습니다.`
}
