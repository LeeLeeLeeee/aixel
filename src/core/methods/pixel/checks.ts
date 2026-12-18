import type { CheckMark, MethodContext } from '../../method'
import { isHexColor, pixelAt } from '../../png'
import type { PixelDocument } from './document'
import { BODY_KINDS, renderFrame } from './render'

/** One problem found in a frame. `blocking` checks stop a version from being confirmed; the rest only tell. */
export interface CheckFinding extends CheckMark {
  check: 'palette' | 'stray'
  frameId: string
  blocking: boolean
  label: string
}

/**
 * The checks the editor and the AI tools can read now, on the body picture (no fx, no reference):
 * colours outside the palette (blocking) and lone cells with no opaque neighbour (tell only).
 * The stage checks still in Python move here one by one later (plan 4-7).
 */
export async function checkPixelDocument(doc: PixelDocument, ctx: MethodContext, frameIds?: string[], options: { stray?: boolean } = {}): Promise<CheckFinding[]> {
  // M19: `stray` is off when the asset turned 떨어진 점 off, or the caller wants the blocking checks only.
  const stray = options.stray !== false
  const findings: CheckFinding[] = []
  const palette = new Set(doc.palette)
  // W61b: opaque palette colours as numbers, so an opaque cell is looked up without building its colour words.
  const opaqueColors = new Set(doc.palette.filter(isHexColor).map((hex) => parseInt(hex.slice(1), 16)))
  for (const frameId of frameIds ?? doc.frames.map((f) => f.id)) {
    if (!doc.frames.some((f) => f.id === frameId)) throw new Error(`없는 프레임: ${frameId}`)
    const dither = new Set<number>()
    const image = await renderFrame(doc, ctx, frameId, BODY_KINDS, false, dither)
    const data = image.data
    const opaque = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < image.width && y < image.height && data[(y * image.width + x) * 4 + 3] !== 0
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        const i = (y * image.width + x) * 4
        const alpha = data[i + 3]
        if (alpha === 0) continue
        const known = alpha === 255 ? opaqueColors.has((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]) : palette.has(pixelAt(image, x, y)!)
        if (!known && !doc.paletteLater) findings.push({ check: 'palette', frameId, blocking: true, x, y, width: 1, height: 1, label: `팔레트 밖 색 ${pixelAt(image, x, y)}` })
        if (!stray || dither.has(y * image.width + x)) continue
        let neighbours = 0
        for (const [dx, dy] of NEIGHBOURS) if (opaque(x + dx, y + dy)) neighbours++
        if (neighbours === 0) findings.push({ check: 'stray', frameId, blocking: false, x, y, width: 1, height: 1, label: '외톨이 점(둘레 8칸이 모두 투명)' })
      }
    }
  }
  return findings
}

const NEIGHBOURS: [number, number][] = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]
