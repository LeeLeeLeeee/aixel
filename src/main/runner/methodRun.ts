import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { RunAcceptRequest, RunResult, RunStartRequest, RunView } from '../../shared/runs'
import { aiDraftStageId } from '../../core/aiDraft'
import { assertCurrentMethodRun } from '../../core/ai/methodAccess'
import { openAsset, type AssetHandle } from '../../core/asset'
import { readJson, writeJsonAtomic } from '../../core/fsx'
import { hashJson } from '../../core/hash'
import { openLibrary } from '../../core/library'
import { getMethod, type MethodRunComparisonContext, type MethodRunContext, type MethodRunPreparation } from '../../core/method'
import { documentHash, StageStore, type DraftFile, type InputRef } from '../../core/stage'
import { choiceRef, readAssetInputs } from '../../core/stages/assetInputs'

interface Snapshot {
  createdAt: string
  count: number
  hash: string
  origin: string
}

export interface MethodRecord extends MethodRunPreparation {
  id: string
  inputs: InputRef[]
  selected: InputRef[]
  latest: InputRef[]
  resourceRoot: string
  snapshot: Snapshot | null
  completion?: unknown
}

export function methodContext(asset: AssetHandle, view: MethodRunContext['run'], directory: string, record: Pick<MethodRecord, 'inputs' | 'resourceRoot'>): MethodRunContext {
  return { blobs: asset.blobs, stage: { asset, id: view.target.stageId }, run: view, directory, resourceRoot: record.resourceRoot, inputs: record.inputs }
}

export function registeredRuns(asset: AssetHandle, id: string = asset.meta.method) {
  if (asset.meta.method !== id) throw new Error('실행할 때의 그림 방식과 지금 방식이 다릅니다.')
  const method = getMethod(id)
  if (!method.runs) throw new Error('이 그림 방식에 등록된 AI 실행이 없습니다.')
  return { method, runs: method.runs }
}

async function latestInputs(asset: AssetHandle, stageId: string, selected: InputRef[]): Promise<InputRef[]> {
  const def = (await getMethod(asset.meta.method).graph?.(asset))?.stages.find(({ id }) => id === stageId)
  if (!def) throw new Error('이 그림 방식에 없는 단계입니다.')
  const heads = [
    ...def.inputs.map((id) => ({ assetId: asset.meta.assetId, stageId: id })),
    ...selected.map(({ assetId, stageId }) => ({ assetId, stageId }))
  ]
  return (await Promise.all(heads.map(async ({ assetId, stageId }) => {
    const owner = assetId === asset.meta.assetId ? asset : await openAsset(asset.lib, assetId)
    const version = await new StageStore(owner, stageId).latestVersion()
    return version ? { assetId, stageId, version: version.version, hash: version.documentHash } : null
  }))).filter((version) => version !== null)
}

export async function verifyMethodInputs(asset: AssetHandle, stageId: string, record: MethodRecord): Promise<void> {
  const selected = (await readAssetInputs(asset)).map(choiceRef)
  if (hashJson(selected) !== hashJson(record.selected) || hashJson(await latestInputs(asset, stageId, selected)) !== hashJson(record.latest)) {
    throw new Error('실행 뒤 입력 판이 바뀌었습니다. 다시 요청해 주세요.')
  }
  for (const ref of record.inputs) {
    const owner = ref.assetId === asset.meta.assetId ? asset : await openAsset(asset.lib, ref.assetId)
    if ((await new StageStore(owner, ref.stageId).readVersion(ref.version)).documentHash !== ref.hash) {
      throw new Error('실행에 쓴 입력 판의 그림이 다릅니다. 다시 요청해 주세요.')
    }
  }
}

export async function prepareMethod(asset: AssetHandle, request: RunStartRequest, runId: string, directory: string, resourceRoot: string) {
  if (request.task.kind !== 'method') throw new Error('그림 방식의 실행 요청이 아닙니다.')
  const { method, runs } = registeredRuns(asset)
  const { target, worker } = request
  const stage = new StageStore(asset, target.stageId)
  const draft = await stage.hasDraft() ? await stage.readDraft() : null
  const baseHash = draft ? documentHash(draft.document) : null
  if (baseHash !== request.seenDraftHash) throw new Error('보고 있던 작업본과 지금 작업본이 다릅니다. 다시 보고 실행해 주세요.')
  const selected = (await readAssetInputs(asset)).map(choiceRef)
  const latest = await latestInputs(asset, target.stageId, selected)
  const inputs = draft?.origin?.inputs ?? (selected.length ? selected : latest)
  const view = { runId, target, worker, baseHash }
  await mkdir(join(directory, 'out'), { recursive: true })
  const prepared = await runs.prepare(request.task, draft?.document ?? null, methodContext(asset, view, directory, { inputs, resourceRoot }))
  // Reject scopes that cannot be restored from JSON before issuing an execution key.
  const scope = JSON.parse(JSON.stringify(prepared.scope)) as unknown
  runs.tools(scope)
  const trace = draft?.history.trace ?? []
  const snapshot = draft ? { createdAt: draft.createdAt, count: trace.length, hash: hashJson(trace), origin: hashJson(draft.origin ?? null) } : null
  const record: MethodRecord = { ...prepared, scope, id: method.id, inputs, selected, latest, resourceRoot, snapshot }
  await verifyMethodInputs(asset, target.stageId, record)
  const aiDraft = draft && (!prepared.review || !prepared.generation) ? aiDraftStageId(target.stageId, runId) : null
  if (aiDraft && draft) {
    const copy = new StageStore(asset, aiDraft)
    await copy.createDraft(draft.document, `run:${runId}`)
    await writeJsonAtomic(join(copy.dir, 'base.json'), { document: draft.document })
  }
  return { record, aiDraft, baseHash }
}

async function comparisonContext(asset: AssetHandle, view: RunView, dir: string, record: MethodRecord, stage: StageStore, draft: DraftFile<unknown>): Promise<MethodRunComparisonContext> {
  const ctx = methodContext(asset, view, dir, record)
  const trace = draft.history.trace ?? []
  const snapshot = record.snapshot
  const mineEdits = async () => {
    if (!snapshot || !view.baseHash || draft.createdAt !== snapshot.createdAt || trace.length < snapshot.count ||
        hashJson(trace.slice(0, snapshot.count)) !== snapshot.hash) return null
    const edits: NonNullable<MethodRunComparisonContext['mineEdits']>[number][] = []
    let current = view.baseHash
    try {
      for (const { id, direction } of trace.slice(snapshot.count)) {
        const bundle = await stage.readEdit(id)
        const [before, after] = direction === 'forward' ? [bundle.beforeHash, bundle.afterHash] : [bundle.afterHash, bundle.beforeHash]
        if (before !== current) return null
        edits.push({ bundle, direction })
        current = after
      }
    } catch {
      return null
    }
    return current === documentHash(draft.document) ? edits : null
  }
  let blockedWhy: string | undefined
  try {
    await verifyMethodInputs(asset, view.target.stageId, record)
    if (hashJson(draft.origin ?? null) !== snapshot?.origin) throw new Error('작업본에 쓰인 입력 판이 바뀌었습니다. 다시 요청해 주세요.')
  } catch (error) {
    blockedWhy = error instanceof Error ? error.message : String(error)
  }
  return { ...ctx, scope: record.scope, completion: record.completion, mineEdits: await mineEdits(), blockedWhy }
}

async function baseDocument(asset: AssetHandle, view: RunView, record: MethodRecord, aiStage: StageStore) {
  const { method } = registeredRuns(asset, record.id)
  const raw = await readJson(join(aiStage.dir, 'base.json')) as { document?: unknown }
  const doc = method.parseDocument(raw.document)
  if (documentHash(doc) !== view.baseHash) throw new Error('실행 시작본의 그림이 달라졌습니다.')
  return doc
}

export async function methodResult(asset: AssetHandle, view: RunView, record: MethodRecord, dir: string, aiDraft: string | null, candidateIds: string[]): Promise<RunResult> {
  const stage = new StageStore(asset, view.target.stageId)
  const mine = await stage.hasDraft() ? await stage.readDraft() : null
  const result: RunResult = {
    runId: view.runId, canTakeUnderlay: false, aiHash: '', draftHash: mine ? documentHash(mine.document) : '',
    aiCells: [], mineCount: 0, overlaps: [], outsidePainted: [], edits: [], candidateIds: [...candidateIds], beforePreview: null, afterPreview: null
  }
  if (view.decision !== 'waiting' || !aiDraft) return result
  if (!mine) throw new Error('이 단계의 작업본이 없어졌습니다. 다시 요청해 주세요.')
  await assertCurrentMethodRun(asset, view.target.stageId, view.runId)
  const aiStage = new StageStore(asset, aiDraft)
  const [base, ai, ctx] = await Promise.all([
    baseDocument(asset, view, record, aiStage), aiStage.readDraft(), comparisonContext(asset, view, dir, record, stage, mine)
  ])
  const { runs } = registeredRuns(asset, record.id)
  const { summary, detail } = await runs.compare(base, ai.document, mine.document, ctx)
  return { ...result, ...summary, detail, aiHash: documentHash(ai.document) }
}

export async function assertWaiting(recordFile: string) {
  const raw = await readJson(recordFile) as { view?: Pick<RunView, 'state' | 'decision'> }
  if (raw.view?.state !== 'done' || raw.view.decision !== 'waiting') throw new Error('이미 받아들였거나 버린 실행입니다.')
}

/** Call under the method-run lock, which serializes with discard and replacement by a new run. */
export async function acceptMethod(asset: AssetHandle, view: RunView, record: MethodRecord, dir: string, aiDraft: string, request: RunAcceptRequest, recordFile: string) {
  if (request.picks.length) throw new Error('이 그림 방식의 겹침 선택을 다시 골라 주세요.')
  const { runs } = registeredRuns(asset, record.id)
  const stage = new StageStore(asset, view.target.stageId)
  const aiStage = new StageStore(asset, aiDraft)
  const guard = async () => {
    await assertWaiting(recordFile)
    await assertCurrentMethodRun(asset, view.target.stageId, view.runId)
    await verifyMethodInputs(asset, view.target.stageId, record)
    if (documentHash((await aiStage.readDraft()).document) !== request.aiHash) throw new Error('AI 그림이 바뀌었습니다. 결과를 다시 열어 주세요.')
  }
  return stage.saveEdit({
    author: `run:${view.runId}`, baseHash: request.draftHash, reason: `실행 ${view.number}의 결과를 받아들임`, guard,
    async prepare(mine) {
      if (hashJson(mine.origin ?? null) !== record.snapshot?.origin) throw new Error('작업본에 쓰인 입력 판이 바뀌었습니다. 다시 요청해 주세요.')
      const [base, ai, ctx] = await Promise.all([
        baseDocument(asset, view, record, aiStage), aiStage.readDraft(), comparisonContext(asset, view, dir, record, stage, mine)
      ])
      return runs.take(base, ai.document, mine.document, request.detail, ctx)
    }
  })
}
