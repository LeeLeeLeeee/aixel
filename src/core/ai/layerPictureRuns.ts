import { randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { LayerPictureRequest, LayerPictureRun, LayerPictureSelection } from '../../shared/layered/pictureRequests'
import type { AssetHandle } from '../asset'
import { readJson, writeJsonAtomic } from '../fsx'

export type LayerPictureBasis = Pick<LayerPictureRun, 'assetId' | 'stageId' | 'documentHash' | 'revision'>

const directory = (asset: AssetHandle) => join(asset.dir, 'layer-picture-runs')
export const layerPictureRunIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

export const newLayerPictureRunId = () => randomUUID()

export async function saveLayerPictureRun(asset: AssetHandle, basis: LayerPictureBasis, request: LayerPictureRequest,
  id: string, startedAt: string, result: Pick<LayerPictureRun, 'candidates' | 'problems' | 'status'>): Promise<LayerPictureRun> {
  const { layerId, part, cutId, prompt } = request
  const run = {
    ...basis, id, layerId, part, cutId, prompt: prompt.trim(), startedAt, finishedAt: new Date().toISOString(),
    status: result.status ?? (result.candidates.length ? 'success' as const : 'failed' as const), problems: result.problems,
    candidates: result.candidates.map(({ number, cuts }) => ({
      number, cuts: cuts.map((url) => `${url}#${id}`)
    }))
  }
  await writeJsonAtomic(join(directory(asset), `${id}.json`), run)
  return run
}

export function currentLayerPictureRun(run: LayerPictureRun, basis: LayerPictureBasis): boolean {
  return run.assetId === basis.assetId && run.stageId === basis.stageId &&
    run.documentHash === basis.documentHash && run.revision === basis.revision
}

export async function readLayerPictureRuns(asset: AssetHandle, basis: LayerPictureBasis) {
  const files = await readdir(directory(asset)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const runs = await Promise.all(files.filter((file) => file.endsWith('.json') && layerPictureRunIdPattern.test(file.slice(0, -5)))
    .map((file) => readJson(join(directory(asset), file)) as Promise<LayerPictureRun>))
  return runs.filter(({ assetId, stageId }) => assetId === basis.assetId && stageId === basis.stageId)
    .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt))
    .map((run) => ({ ...run, current: currentLayerPictureRun(run, basis) }))
}

export async function verifyLayerPictureSelection(asset: AssetHandle, basis: LayerPictureBasis,
  layerId: string, selection: LayerPictureSelection): Promise<void> {
  const first = Array.isArray(selection?.cuts) ? selection.cuts[0] : undefined
  const id = typeof first === 'string' ? first.split('#')[1] : undefined
  const run = id && layerPictureRunIdPattern.test(id) ? await readJson(join(directory(asset), `${id}.json`)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  }) as LayerPictureRun | null : null
  if (!run || run.layerId !== layerId || run.part !== selection.part || run.cutId !== selection.cutId ||
    run.prompt !== selection.prompt || !run.candidates.some(({ cuts }) =>
      cuts.length === selection.cuts.length && cuts.every((url, i) => url === selection.cuts[i]))) {
    throw new Error('이 레이어의 실행 기록에서 그림 후보를 골라 주세요.')
  }
  if (!currentLayerPictureRun(run, basis)) throw new Error('그림을 요청한 뒤 작업본이 바뀌었습니다. 후보는 실행 기록에 남았습니다.')
}
