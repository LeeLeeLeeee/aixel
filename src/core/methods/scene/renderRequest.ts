import { z } from 'zod'
import type { SceneCutKey, SceneDocument, SceneRenderRequest, SceneTake } from '../../../shared/scene'
import { canonicalJson } from '../../hash'

export const directionId = z.enum(['e', 's', 'n', 'w', 'se', 'ne', 'sw', 'nw', 'single'])
export const cutKey = z.object({ direction: directionId, frame: z.number().int().min(0).max(119) }).strict()
export const contentHash = z.string().regex(/^[a-f0-9]{64}$/)
export const sceneCutId = ({ direction, frame }: SceneCutKey) => `${direction}/${frame}`

const requestSchema = z.object({
  schemaVersion: z.literal(1), take: z.unknown(),
  directions: z.array(directionId).min(1).max(8),
  cuts: z.array(cutKey.extend({
    path: z.string(), takenAtMs: z.number().int().nonnegative().nullable(), durationMs: z.number().int().min(20).max(60000)
  })).min(1).max(960)
}).strict()

export function sceneRenderRequest(doc: SceneDocument, take: SceneTake, selected?: SceneCutKey[]): SceneRenderRequest {
  const directions = doc.camera.directions.map(({ id }) => id)
  const choices = selected && new Set(selected.map(sceneCutId))
  const cuts = directions.flatMap((direction) => take.frames.flatMap((timing, frame) => {
    const cut = { direction, frame }
    const key = sceneCutId(cut)
    return !choices || choices.has(key) ? [{ ...cut, ...timing, path: `out/${key}.png` }] : []
  }))
  if (!cuts.length || selected && cuts.length !== selected.length) throw new Error('없는 컷을 골랐거나 같은 컷을 두 번 골랐습니다.')
  return { schemaVersion: 1, take, directions, cuts }
}

/** Rebuild the expected paths, order and timings from the document, even for a renderer launched on its own. */
export function parseSceneRenderRequest(doc: SceneDocument, value: unknown): SceneRenderRequest {
  const request = requestSchema.parse(value)
  const take = doc.takes.find((entry) => canonicalJson(entry) === canonicalJson(request.take))
  if (!take) throw new Error('렌더 요청의 계획이 장면 문서와 다릅니다.')
  const expected = sceneRenderRequest(doc, take, request.cuts)
  if (canonicalJson(request) !== canonicalJson(expected)) throw new Error('렌더 요청의 방향, 컷 순서, 시각 또는 PNG 경로가 장면과 다릅니다.')
  return expected
}
