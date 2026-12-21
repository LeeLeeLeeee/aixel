import type { Cel, PixelDocument } from './document'

export interface DrawnOver {
  source: string
  /** Indexes in the composed frame. */
  cells: number[]
}

/** Interpret local positions using the current order. A relative move invalidates the old overlap. */
export function celOverdraw(doc: PixelDocument, frameId: string, order: string[]): Map<string, DrawnOver[]> {
  const { width, height } = doc
  const cels = new Map<string, Cel>()
  for (const layer of doc.layers) {
    if (layer.kind === 'pixel' && layer.visible && layer.cels[frameId]) cels.set(layer.id, layer.cels[frameId])
  }
  const rules = new Map<string, DrawnOver[]>()
  if (![...cels.values()].some(cel => cel.overdraw?.length)) return rules
  const ranks = new Map(order.map((id, i) => [id, i]))
  for (const [source, cel] of cels) {
    const rank = ranks.get(source)
    if (rank === undefined) continue
    for (const { layerId, cells } of cel.overdraw ?? []) {
      const cover = cels.get(layerId)
      const above = ranks.get(layerId)
      if (!cover || above === undefined || above <= rank || cover.x !== cel.x || cover.y !== cel.y) continue
      const inFrame = cells.flatMap(({ x, y }) => {
        const col = x + cel.x
        const row = y + cel.y
        return col >= 0 && col < width && row >= 0 && row < height ? [row * width + col] : []
      })
      const entries = rules.get(layerId) ?? []
      entries.push({ source, cells: inFrame })
      rules.set(layerId, entries)
    }
  }
  return rules
}
