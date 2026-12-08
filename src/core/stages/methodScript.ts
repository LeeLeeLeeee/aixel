import type { RunStartRequest } from '../../shared/runs'
import { openAsset, type AssetHandle } from '../asset'
import { openLibrary } from '../library'
import { getMethod, type MethodStageScriptContext } from '../method'
import { documentHash, StageStore, type DraftFile, type InputRef, type VersionFile } from '../stage'
import { pngUrl } from './pictures'
import type { PrepareStageOptions } from './runs'
import { graphLock } from './state'

interface StoredMethodScript {
  methodScript: true
  method: string
  target: RunStartRequest['target']
  task: RunStartRequest['task']
  stageDraft: DraftFile<unknown> | null
  inputs: [InputRef]
  latestAtStart: InputRef
  payload: unknown
  inputVersion?: number
  resourceRoot: string
  pythonPath?: string
}

export interface PreparedMethodScript extends StoredMethodScript {
  asset: AssetHandle
  prompt: ''
  draft: null
  aiDraft: null
}

export interface MethodScriptResult {
  methodScript: true
  document: unknown
}

function pin(asset: AssetHandle, version: VersionFile<unknown>): InputRef {
  return { assetId: asset.meta.assetId, stageId: version.stageId, version: version.version, hash: version.documentHash }
}

export async function prepareMethodScript(request: RunStartRequest, options: PrepareStageOptions): Promise<PreparedMethodScript | null> {
  if (request.worker.type !== 'app') return null
  const { target, task } = request
  const asset = await openAsset(await openLibrary(target.root), target.assetId)
  const method = getMethod(asset.meta.method)
  if (!method.stageScript) return null
  const def = method.graph?.(asset).stages.find(({ id }) => id === target.stageId)
  if (request.worker.job !== (method.stageScript.job ?? 'script') || def?.runner !== 'script' || def.inputs.length !== 1) throw new Error('이 단계에는 그림 스크립트를 실행할 수 없습니다.')
  if (task.kind !== 'method' && task.kind !== 'stage' && (task.kind !== 'redo' || task.redo.kind !== 'restart')) {
    throw new Error('쓸 앞 판을 골라 그림을 다시 만들어 주세요.')
  }
  return graphLock(asset, async () => {
    const store = new StageStore(asset, target.stageId)
    const inputStore = new StageStore(asset, def.inputs[0])
    const latest = await inputStore.latestVersion()
    if (!latest) throw new Error('앞 단계의 판을 먼저 확정해 주세요.')
    const source = request.inputVersion === undefined ? latest : await inputStore.readVersion(request.inputVersion)
    const stageDraft = await store.hasDraft() ? await store.readDraft() : null
    if ((stageDraft ? documentHash(stageDraft.document) : null) !== request.seenDraftHash) {
      throw new Error('작업본이 바뀌었습니다. 화면을 새로 보고 다시 실행해 주세요.')
    }
    const input = pin(asset, source)
    const inputVersion = request.inputVersion
    return {
      methodScript: true, method: method.id, target, task, stageDraft, inputs: [input], latestAtStart: pin(asset, latest),
      payload: method.stageScript!.prepare(def.id, task.kind === 'method' ? task.payload : undefined, {
        input, stageDraft, inputVersion, explicitTask: task.kind === 'method'
      }),
      inputVersion,
      resourceRoot: options.resourceRoot ?? process.cwd(), pythonPath: options.pythonPath,
      asset, draft: null, aiDraft: null, prompt: ''
    }
  })
}

export function serializeMethodScript(prepared: PreparedMethodScript): StoredMethodScript {
  const { asset: _asset, draft: _draft, aiDraft: _aiDraft, prompt: _prompt, ...stored } = prepared
  return stored
}

export async function restoreMethodScript(raw: StoredMethodScript): Promise<PreparedMethodScript> {
  const asset = await openAsset(await openLibrary(raw.target.root), raw.target.assetId)
  const method = getMethod(asset.meta.method)
  const def = method.graph?.(asset).stages.find(({ id }) => id === raw.target.stageId)
  const [source] = raw.inputs
  if (raw.method !== method.id || !method.stageScript || def?.runner !== 'script' ||
      def.inputs.length !== 1 || !(source && source.assetId === raw.target.assetId && def.inputs[0] === source.stageId)) {
    throw new Error('이 실행에 저장된 그림 방식이나 입력 판이 다릅니다.')
  }
  const stageDraft = raw.stageDraft && { ...raw.stageDraft, document: method.parseDocument(raw.stageDraft.document) }
  const payload = method.stageScript.prepare(raw.target.stageId, raw.payload, {
    input: source, stageDraft, inputVersion: raw.inputVersion, explicitTask: raw.task.kind === 'method'
  })
  return { ...raw, payload, stageDraft, asset, prompt: '', aiDraft: null, draft: null }
}

async function inputDocument(p: PreparedMethodScript, checkNewest: boolean): Promise<unknown> {
  const [ref] = p.inputs
  const store = new StageStore(p.asset, ref.stageId)
  const source = await store.readVersion(ref.version)
  if (source.documentHash !== ref.hash || documentHash(source.document) !== ref.hash) throw new Error('저장된 입력 판의 그림이 바뀌었습니다.')
  if (checkNewest) {
    const latest = await store.latestVersion()
    if (!latest || (latest.version !== p.latestAtStart.version || latest.documentHash !== p.latestAtStart.hash)) {
      throw new Error('실행하는 사이 앞 판이 바뀌었습니다. 사용할 앞 판을 확인하고 다시 실행해 주세요.')
    }
  }
  return source.document
}

export async function runMethodScript(p: PreparedMethodScript, directory: string, options: Pick<MethodStageScriptContext, 'signal' | 'progress'>): Promise<MethodScriptResult> {
  const method = getMethod(p.method)
  const document = await method.stageScript!.run(await inputDocument(p, true), p.payload, {
    ...options, blobs: p.asset.blobs, stage: { asset: p.asset, id: p.target.stageId },
    directory, resourceRoot: p.resourceRoot, pythonPath: p.pythonPath,
    input: p.inputs[0], stageDraft: p.stageDraft, inputVersion: p.inputVersion, explicitTask: p.task.kind === 'method'
  })
  options.signal.throwIfAborted()
  await inputDocument(p, true)
  options.signal.throwIfAborted()
  return { methodScript: true, document }
}

export async function methodScriptPreviews(p: PreparedMethodScript, result: MethodScriptResult) {
  const method = getMethod(p.method)
  const ctx = { blobs: p.asset.blobs, stage: { asset: p.asset, id: p.target.stageId } }
  const before = p.stageDraft?.document ?? await inputDocument(p, false)
  const after = method.parseDocument(result.document)
  return { beforePreview: pngUrl(await method.renderPreview(before, ctx)), afterPreview: pngUrl(await method.renderPreview(after, ctx)) }
}

export async function acceptMethodScript(p: PreparedMethodScript, result: MethodScriptResult, runId: string, guard?: () => void) {
  return graphLock(p.asset, async () => {
    guard?.()
    await inputDocument(p, true)
    const [ref] = p.inputs
    const stage = new StageStore(p.asset, p.target.stageId)
    await stage.replaceDraft(getMethod(p.method).parseDocument(result.document), `run:${runId}`, {
      inputs: p.inputs, startedFrom: ref, runId,
      ...(ref.version < p.latestAtStart.version ? { kept: [p.latestAtStart] } : {})
    }, p.stageDraft, guard)
  })
}
