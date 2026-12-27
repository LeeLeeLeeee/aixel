import { z } from 'zod'
import type { PaintSize, PaintWriteScope } from '../../../shared/paint'
import { rectArg } from '../../ai/toolBase'
import { PAINT_MAX_CANVAS, parseTiles } from './document'

const point = { x: z.number().int().min(0), y: z.number().int().min(0) }
const png = z.object({ hash: z.string().regex(/^[a-f0-9]{64}$/), ext: z.literal('png') }).strict()
export const tilePrecondition = z.object({ ...point, png: png.nullable() }).strict()
const dimension = z.number().int().min(1).max(PAINT_MAX_CANVAS)
export const feather = z.number().int().min(0).max(32)
export const designCount = z.number().int().min(1).max(8)

export const depthTask = z.object({
  kind: z.literal('paint-depth'), action: z.enum(['draw', 'split', 'redraw', 'fill', 'dots']),
  id: z.string().min(1).optional(), reason: z.string().trim().max(300).optional()
}).strict()

const scope = z.discriminatedUnion('kind', [
  depthTask,
  z.object({ kind: z.literal('paint-design'), count: designCount, fromCandidate: z.string().nullable(), reason: z.string().nullable(), pixel: z.literal(true).optional() }),
  z.object({ kind: z.literal('paint-review') }),
  z.object({
    kind: z.literal('paint-masked'),
    reason: z.string().min(1),
    canvas: z.object({ width: dimension, height: dimension }),
    write: z.object({
      mask: z.object({ layerId: z.string().min(1), tiles: z.array(z.object({ ...point, png })) }),
      bounds: rectArg, sourceBounds: rectArg, generatorBox: rectArg, featherPx: feather
    })
  })
])

export type PaintRunScope = z.infer<typeof scope>
export type MaskedScope = Extract<PaintRunScope, { kind: 'paint-masked' }>

export function readScope(value: unknown): PaintRunScope {
  const result = scope.safeParse(value)
  if (!result.success) throw new Error('2D 그림 실행의 범위를 읽을 수 없습니다.')
  const saved = result.data
  if (saved.kind === 'paint-masked') {
    const { write, canvas } = saved
    const tiles = parseTiles(write.mask.tiles, canvas)
    if (!tiles.length || !contains({ x: 0, y: 0, ...canvas }, write.sourceBounds) ||
        !contains(write.sourceBounds, write.bounds) || !contains({ x: 0, y: 0, width: 1024, height: 1024 }, write.generatorBox)) {
      throw new Error('2D 그림 실행의 마스크 범위를 읽을 수 없습니다.')
    }
  }
  return saved
}

function contains(area: { x: number; y: number } & PaintSize, box: PaintWriteScope['bounds']): boolean {
  return box.x >= area.x && box.y >= area.y && box.x + box.width <= area.x + area.width && box.y + box.height <= area.y + area.height
}
