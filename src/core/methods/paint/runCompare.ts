import { z } from 'zod'
import type { PaintChange, PaintDocument, PaintRunDetail, PaintTileChange } from '../../../shared/paint'
import type { EditChange } from '../../edits'
import type { MethodRunComparisonContext } from '../../method'
import { encodePng } from '../../png'
import { compositePaint } from './composite'
import { PAINT_TILE_SIZE, tileKey } from './document'
import { maskTouches } from './runMask'
import { loadTile, samePixel, tileMap } from './runPixels'
import { readScope, type MaskedScope } from './runScope'
import { pngUrl } from './runTools'
import { storePaintTile } from './tiles'

const acceptDetail = z.object({
  picks: z.array(z.object({ x: z.number().int().nonnegative(), y: z.number().int().nonnegative(), keep: z.enum(['mine', 'ai']) }).strict()).max(256)
}).strict()

async function blocked(base: PaintDocument, ai: PaintDocument, mine: PaintDocument, scope: MaskedScope, ctx: MethodRunComparisonContext) {
  if ([base, ai, mine].some(({ canvas }) => canvas.width !== scope.canvas.width || canvas.height !== scope.canvas.height)) {
    return '캔버스 크기가 바뀌었습니다. 다시 요청해 주세요.'
  }
  if ([base, ai, mine].some(({ layers }) => !layers.some(({ id }) => id === scope.write.mask.layerId))) {
    return '고칠 레이어가 없어졌습니다. 다시 요청해 주세요.'
  }
  if (!ctx.mineEdits) return '실행 뒤 편집 기록을 확인할 수 없습니다. 다시 요청해 주세요.'
  for (const { bundle } of ctx.mineEdits) {
    for (const recorded of bundle.changes) {
      const change = recorded as PaintChange
      if (change.type !== 'paint-tiles' || change.layerId !== scope.write.mask.layerId || change.operation !== 'transform') continue
      if (await maskTouches(base, scope.write, change.source, ctx.blobs) ||
          await maskTouches(base, scope.write, change.destination, ctx.blobs)) return '고칠 곳의 그림을 옮겼습니다. 다시 요청해 주세요.'
    }
  }
  return null
}

async function compare(base: PaintDocument, ai: PaintDocument, mine: PaintDocument, ctx: MethodRunComparisonContext, accepted?: z.infer<typeof acceptDetail>) {
  const scope = readScope(ctx.scope)
  if (scope.kind !== 'paint-masked') throw new Error('겹친 픽셀을 견줄 다시 그리기 실행이 아닙니다.')
  const alignmentWarning = typeof ctx.completion === 'string' ? ctx.completion : null
  const detail: PaintRunDetail = { overlapPreview: null, aiPixels: 0, minePixels: 0, overlaps: [], blockedWhy: await blocked(base, ai, mine, scope, ctx), alignmentWarning }
  const changes: PaintTileChange[] = []
  if (detail.blockedWhy) return { detail, changes }

  const choices = accepted?.picks ?? null
  const picks = new Map(choices?.map((pick) => [tileKey(pick), pick.keep]))
  if (choices && picks.size !== choices.length) throw new Error('같은 타일을 두 번 골랐습니다. 결과를 다시 열어 주세요.')
  const layer = (doc: PaintDocument) => doc.layers.find(({ id }) => id === scope.write.mask.layerId)!
  const [before, after, current, masks] = [layer(base).tiles, layer(ai).tiles, layer(mine).tiles, scope.write.mask.tiles].map(tileMap)
  const keys = new Set([...before.keys(), ...after.keys(), ...current.keys()])
  let overlapPreview: Awaited<ReturnType<typeof compositePaint>> | undefined
  for (const key of [...keys].sort((a, b) => a - b)) {
    const start = before.get(key)
    const result = after.get(key)
    const ours = current.get(key)
    if (start?.png.hash === result?.png.hash && start?.png.hash === ours?.png.hash) continue
    const tile = start ?? result ?? ours!
    const { x, y } = tile
    const at = { x, y }
    const [s, a, m, mask] = await Promise.all([start, result, ours, masks.get(key)].map((value) =>
      loadTile(ctx.blobs, base.canvas, at, value)))
    let overlaps = 0
    let changed = false
    for (let i = 0; i < s.data.length; i += 4) {
      const human = !samePixel(s.data, m.data, i)
      if (human) detail.minePixels++
      if (samePixel(s.data, a.data, i)) continue
      if (!mask.data[i + 3]) throw new Error('AI 그림이 다시 그릴 마스크 밖을 바꿨습니다.')
      detail.aiPixels++
      const same = samePixel(a.data, m.data, i)
      if (same) continue
      if (human) {
        overlaps++
        if (!choices) {
          overlapPreview ??= await compositePaint(mine, ctx.blobs)
          const px = x * PAINT_TILE_SIZE + (i / 4) % s.width
          const py = y * PAINT_TILE_SIZE + Math.floor(i / 4 / s.width)
          overlapPreview.data.set([255, 71, 91, 255], (py * overlapPreview.width + px) * 4)
        }
      }
      if (choices && (!human || picks.get(key) === 'ai')) {
        m.data.set(a.data.subarray(i, i + 4), i)
        changed = true
      }
    }
    if (overlaps) detail.overlaps.push({ x, y, pixels: overlaps })
    if (changed) changes.push({ x, y, before: ours?.png ?? null, after: await storePaintTile(ctx.blobs, mine.canvas, at, m) })
  }
  if (choices && (detail.overlaps.length !== picks.size || !detail.overlaps.every((overlap) => picks.has(tileKey(overlap))))) {
    throw new Error('겹친 타일이 달라졌습니다. 결과를 다시 열어 주세요.')
  }
  if (overlapPreview) detail.overlapPreview = pngUrl(encodePng(overlapPreview))
  return { detail, changes }
}

export async function comparePaintRun(base: PaintDocument, ai: PaintDocument, mine: PaintDocument, ctx: MethodRunComparisonContext) {
  const { detail } = await compare(base, ai, mine, ctx)
  const [beforePreview, afterPreview] = await Promise.all([base, ai].map(async (doc) => pngUrl(encodePng(await compositePaint(doc, ctx.blobs)))))
  return { summary: { beforePreview, afterPreview }, detail }
}

export async function takePaintRun(base: PaintDocument, ai: PaintDocument, mine: PaintDocument, value: unknown, ctx: MethodRunComparisonContext): Promise<EditChange[]> {
  const { detail, changes } = await compare(base, ai, mine, ctx, acceptDetail.parse(value))
  if (detail.blockedWhy) throw new Error(detail.blockedWhy)
  const scope = readScope(ctx.scope) as MaskedScope
  const change: PaintChange = { type: 'paint-tiles', layerId: scope.write.mask.layerId, operation: 'masked-redraw', tiles: changes }
  return changes.length ? [change] : []
}
