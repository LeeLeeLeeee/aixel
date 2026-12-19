import materialPattern from '../../../resources/rules/materialPattern.json'
import type { StageCheck } from '../../shared/stages'
import type { Rgba } from '../png'

function edgeDensity({ width, height, data }: Rgba): number {
  const pairs = height * (width - 1) + width * (height - 1)
  if (pairs === 0) return 0
  const differs = (a: number, b: number) =>
    data[a] !== data[b] || data[a + 1] !== data[b + 1] || data[a + 2] !== data[b + 2]
  let edges = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4
      if (x + 1 < width && differs(at, at + 4)) edges++
      if (y + 1 < height && differs(at, at + width * 4)) edges++
    }
  }
  return edges / pairs
}

/** Measure each variant separately so the joins between variants do not count as texture. */
export function materialDensity(tiles: readonly Rgba[]): { ratio: number; index: number } {
  let highest = { ratio: 0, index: 0 }
  for (const [index, tile] of tiles.entries()) {
    const ratio = edgeDensity(tile)
    if (ratio > highest.ratio) highest = { ratio, index }
  }
  return highest
}

export function materialDensityCheck(tiles: readonly Rgba[]): StageCheck {
  const { ratio, index } = materialDensity(tiles)
  const rule = materialPattern.densityCheck
  const amount = (ratio * 100).toFixed(1)
  return {
    id: rule.id, label: rule.label, level: 'notice', ok: ratio <= materialPattern.maxEdgeDensity,
    text: rule.details.replace('{variant}', String(index + 1)).replace('{density}', amount)
      .replace('{limit}', String(materialPattern.maxEdgeDensity * 100)),
    amount: amount + '%', cells: [], cellCount: 0, frameId: null, candidateId: null, proposalId: null
  }
}
