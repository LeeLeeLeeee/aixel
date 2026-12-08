import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { aiDraftStageId } from '../aiDraft'
import { openAsset, type AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { openLibrary } from '../library'
import { StageStore } from '../stage'
import { withStageLock } from '../stageLock'
import { assertLive, type ToolContext } from './toolBase'

export async function methodDraftTarget<D>(ctx: ToolContext, methodId: string) {
  assertLive(ctx)
  const { key } = ctx
  if (key.methodId !== methodId || key.assets.length !== 1 || key.aiDraft !== aiDraftStageId(key.stageId, key.runId)) {
    throw new Error('이 열쇠에 실행 전용 작업본이 없습니다.')
  }
  const asset = await openAsset(await openLibrary(key.libraryRoot), key.assets[0])
  if (asset.meta.method !== methodId) throw new Error('열쇠가 가리키는 에셋의 그림 방식이 다릅니다.')
  const stage = new StageStore<D>(asset, key.aiDraft)
  return { stage, asset, directory: join(asset.dir, 'runs', key.runId, 'work') }
}

function methodRunFile(asset: AssetHandle, stageId: string): string {
  return join(new StageStore(asset, stageId).dir, 'method-run.json')
}

export async function withMethodRunLock<T>(asset: AssetHandle, stageId: string, work: () => Promise<T>): Promise<T> {
  const dir = new StageStore(asset, stageId).dir
  await mkdir(dir, { recursive: true })
  return withStageLock(join(dir, '.method-run.lock'), work)
}

export async function setMethodRun(asset: AssetHandle, stageId: string, runId: string): Promise<void> {
  await writeJsonAtomic(methodRunFile(asset, stageId), runId)
}

export async function assertCurrentMethodRun(asset: AssetHandle, stageId: string, runId: string): Promise<void> {
  const path = methodRunFile(asset, stageId)
  if (!await exists(path) || await readJson(path) !== runId) throw new Error('이 단계에서 다시 요청했습니다. 앞 실행 결과는 받지 않습니다.')
}
