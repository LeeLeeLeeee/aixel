/**
 * W99 k4: a stand-in for px-core's `src/main/picturePixels.runPicturePixels` with the same signature and result shape
 * (`src/shared/picturePixels.ts`), until that commit is merged. It does no grid recovery, AI touch-up or careful color
 * choice: each sheet cell is cut by cumulative rounding, shrunk to the canvas by nearest sampling and snapped to the
 * nearest palette color. Used by tests and by the app before the real step lands; replace the import in
 * `runner/service.ts` with the real one then.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PicturePixelsInput, PicturePixelsResult, PicturePixelsServices } from '../shared/picturePixels'
import type { RunChoice } from '../shared/runs'
import type { AssetHandle } from '../core/asset'
import { sha256 } from '../core/hash'
import { blankImage, decodePng, encodePng } from '../core/png'

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]

export async function runPicturePixels(
  _asset: AssetHandle, _stageId: string, _choice: RunChoice, input: PicturePixelsInput, services: PicturePixelsServices, signal: AbortSignal
): Promise<PicturePixelsResult> {
  const path = await services.picture(signal)
  signal.throwIfAborted()
  const bytes = await readFile(path)
  const sheet = decodePng(bytes)
  await mkdir(services.folder, { recursive: true })
  const colors = 'colors' in input.palette ? input.palette.colors : []
  const palette = colors.map(rgb)
  const edge = (i: number, n: number, length: number): number => Math.round((i * length) / n)
  const cellWidth = sheet.width / input.columns
  const step = cellWidth / Math.max(input.width, input.height)
  const cuts: PicturePixelsResult['cuts'] = []
  for (const cut of input.cuts) {
    services.progress?.(`픽셀화 중 ${cuts.length + 1}/${input.cuts.length}`)
    const column = (cut.cell - 1) % input.columns
    const row = Math.floor((cut.cell - 1) / input.columns)
    const x0 = edge(column, input.columns, sheet.width)
    const y0 = edge(row, input.rows, sheet.height)
    const w = edge(column + 1, input.columns, sheet.width) - x0
    const h = edge(row + 1, input.rows, sheet.height) - y0
    const out = blankImage(input.width, input.height)
    let painted = 0
    let touches = false
    for (let y = 0; y < input.height; y++) {
      for (let x = 0; x < input.width; x++) {
        const sx = x0 + Math.min(w - 1, Math.floor(((x + 0.5) * w) / input.width))
        const sy = y0 + Math.min(h - 1, Math.floor(((y + 0.5) * h) / input.height))
        const at = (sy * sheet.width + sx) * 4
        if (sheet.data[at + 3] < 128) continue
        let best = [sheet.data[at], sheet.data[at + 1], sheet.data[at + 2]]
        if (palette.length) {
          best = palette.reduce((a, b) => {
            const d = (c: number[]) => (c[0] - sheet.data[at]) ** 2 + (c[1] - sheet.data[at + 1]) ** 2 + (c[2] - sheet.data[at + 2]) ** 2
            return d(b) < d(a) ? b : a
          })
        }
        const o = (y * input.width + x) * 4
        out.data.set([best[0], best[1], best[2], 255], o)
        painted++
        if (x === 0 || y === 0 || x === input.width - 1 || y === input.height - 1) touches = true
      }
    }
    if (!painted) {
      cuts.push({ cutId: cut.cutId, cell: cut.cell, drawn: false, clipped: 0, touches: false, sizeOff: false, changed: 0, reverted: 0, warnings: ['빈 칸입니다.'] })
      continue
    }
    const result = join(services.folder, `result-${cut.cell}.png`)
    await writeFile(result, encodePng(out))
    cuts.push({ cutId: cut.cutId, cell: cut.cell, drawn: true, draft: result, result, x: 0, y: 0, clipped: 0, touches, sizeOff: false, changed: 0, reverted: 0, warnings: [] })
  }
  return {
    inputHash: sha256(JSON.stringify(input)), picture: { path, hash: sha256(bytes) }, palette: colors, featureColors: {},
    step: input.previousScale?.step ?? step, cellStep: input.previousScale?.cellStep ?? step, cuts
  }
}
