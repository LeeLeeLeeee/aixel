import { z } from 'zod'
import { EFFECT_ID_PATTERN, parseEffect } from '../../../shared/effects/validate'
import type { EffectFile } from '../../../shared/effects/types'
import type { ValueLayerSampling } from '../../../shared/effects/touches'

const layerId = z.string().regex(EFFECT_ID_PATTERN)
const cutId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/)
const timeMs = z.number().int().min(0).max(60_000)
const edge = z.number().int().min(1).max(1024)
const coordinate = z.number().int()
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const canvasFields = {
  width: edge, height: edge,
  origin: z.object({ x: coordinate.min(-2048).max(1024), y: coordinate.min(-2048).max(1024) })
}
const cut = z.object({ id: cutId, timeMs })
const touch = z.object({
  layerId, cutId, timeMs,
  basis: z.object({ ...canvasFields, fingerprint: hash }),
  reference: z.object({ hash, ext: z.literal('png') }),
  pixels: z.array(z.object({
    x: coordinate.min(0).max(1023), y: coordinate.min(0).max(1023),
    color: z.string().regex(/^#(?:[\da-f]{6}|[\da-f]{8})$/i).nullable()
  })).min(1).max(1024 ** 2)
})
const sampling = z.object({
  layerId,
  canvas: z.object(canvasFields).optional(),
  cuts: z.array(cut).min(1).max(64).optional()
}).refine(({ cuts }) => !cuts || (cuts[0].timeMs === 0 && cuts.every(({ timeMs }, i) => i === 0 || timeMs - cuts[i - 1].timeMs >= 20) &&
  new Set(cuts.map(({ id }) => id)).size === cuts.length))

function extras(value: unknown) {
  const parsed = z.object({ touches: z.array(touch).optional(), sampling: z.array(sampling).optional() }).safeParse(value)
  if (!parsed.success) throw new Error('값 손질의 컷, 기준 그림 또는 픽셀 기록을 확인해 주세요.')
  return parsed.data
}

export function parseValueSampling(value: unknown): ValueLayerSampling {
  const parsed = sampling.safeParse(value)
  if (!parsed.success) throw new Error('표본은 0ms부터 시간 순서대로 20ms 이상 간격을 두고, 컷 ID는 한 번씩 써 주세요.')
  return parsed.data
}

export function parseValueEffectDocument(value: unknown): EffectFile {
  const parsed = parseEffect(value, { allowEmpty: true })
  if (!parsed.ok) throw new Error(parsed.problems.join('\n'))
  const { touches, sampling } = extras(value)
  const keys = touches?.map(({ layerId, cutId }) => `${layerId}/${cutId}`)
  if (keys && new Set(keys).size !== keys.length) throw new Error('같은 표본 컷에 값 손질을 한 번만 기록해 주세요.')
  if (sampling && new Set(sampling.map(({ layerId }) => layerId)).size !== sampling.length) throw new Error('같은 층에 표본 설정을 한 번만 기록해 주세요.')
  for (const { pixels, basis } of touches ?? []) {
    if (pixels.some(({ x, y }) => x >= basis.width || y >= basis.height) ||
      new Set(pixels.map(({ x, y }) => y * basis.width + x)).size !== pixels.length) {
      throw new Error('값 손질의 픽셀은 기준 그림 안에서 한 번씩 기록해 주세요.')
    }
  }
  return { ...parsed.value, ...(touches?.length ? { touches } : {}), ...(sampling?.length ? { sampling } : {}) }
}
