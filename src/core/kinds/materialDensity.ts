import materialPattern from '../../../resources/rules/materialPattern.json'
import type { StageCheck } from '../../shared/stages'
import type { Rgba } from '../png'

function differs(data: Rgba['data'], a: number, b: number): boolean {
  return data[a] !== data[b] || data[a + 1] !== data[b + 1] || data[a + 2] !== data[b + 2]
}

export function minMaterialMotifPixels(tileSize: number): number {
  return Math.ceil(tileSize * materialPattern.minMotifTileFraction)
}

function edgeDensity({ width, height, data }: Rgba): number {
  const pairs = height * (width - 1) + width * (height - 1)
  if (pairs === 0) return 0
  let edges = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4
      if (x + 1 < width && differs(data, at, at + 4)) edges++
      if (y + 1 < height && differs(data, at, at + width * 4)) edges++
    }
  }
  return edges / pairs
}

/** Measure each variant separately so the joins between variants do not count as texture. */
export function materialDensity(tiles: readonly Rgba[]): { ratio: number; index: number } {
  return highestShare(tiles, edgeDensity)
}

function highestShare(tiles: readonly Rgba[], measure: (tile: Rgba) => number): { ratio: number; index: number } {
  let highest = { ratio: 0, index: 0 }
  for (const [index, tile] of tiles.entries()) {
    const ratio = measure(tile)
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

/** Count each pixel once if a short run is bounded by different colors along either axis. */
function smallMotifShare({ width, height, data }: Rgba, minPixels: number): number {
  const marked = new Uint8Array(width * height)
  const scan = (lines: number, length: number, lineStep: number, pixelStep: number): void => {
    for (let line = 0; line < lines; line++) {
      const origin = line * lineStep
      let start = 0
      for (let at = 1; at < length; at++) {
        const pixel = origin + at * pixelStep
        if (!differs(data, (pixel - pixelStep) * 4, pixel * 4)) continue
        // Runs cut by the window's ends have unknown lengths.
        if (start > 0 && at - start < minPixels) {
          for (let end = start; end < at; end++) marked[origin + end * pixelStep] = 1
        }
        start = at
      }
    }
  }
  scan(height, width, width, 1)
  scan(width, height, 1, width)
  return marked.reduce((sum, pixel) => sum + pixel, 0) / marked.length
}

export function materialPatternChecks(tiles: readonly Rgba[], tileSize: number): StageCheck[] {
  const minPixels = minMaterialMotifPixels(tileSize)
  const { ratio, index } = highestShare(tiles, (tile) => smallMotifShare(tile, minPixels))
  const limit = materialPattern.maxSmallMotifShare
  const rule = materialPattern.motifCheck
  const share = (ratio * 100).toFixed(1)
  return [materialDensityCheck(tiles), {
    id: rule.id, label: rule.label, level: 'notice', ok: ratio <= limit,
    text: rule.details.replace('{variant}', String(index + 1)).replace('{pixels}', String(minPixels))
      .replace('{share}', share).replace('{limit}', String(limit * 100)),
    amount: share + '%', cells: [], cellCount: 0, frameId: null, candidateId: null, proposalId: null
  }]
}
