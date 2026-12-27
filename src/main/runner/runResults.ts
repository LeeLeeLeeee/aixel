import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readMotion } from '../../core/stages/motions'
import { polishView } from '../../core/stages/motionPolishView'
import type { PolishState } from '../../core/stages/motionPolishState'
import { isEffectFrameRun, readCleanFields, type AnyRunView, type RunAcceptRequest, type RunActResult, type RunResult, type RunRigSnapshot, type RunStartRequest, type RunTileRepairRequest, type RunTarget, type RunView } from '../../shared/runs'
import type { StageCheck } from '../../shared/stages'
import { isMotionStage } from '../../shared/motions'
import { DIRECTIONS_STAGE, RIG_STAGES, partsStageDirection } from '../../shared/rig'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { EFFECT_FRAMES_STAGE, PROP_STATES_STAGE } from '../../shared/kinds'
import { readTiming } from '../../core/kinds/effectTiming'
import { betweenRedo, effectBetweenChanges, effectCutChanges, effectCutCountChanges, effectCutRedo, effectCutMark, extendEffectCuts, protectEffectCuts } from '../../core/kinds/effectBetween'
import { framePng } from '../../core/kinds/run'
import { isTileKind } from '../../core/kinds/tileStages'
import { rejectedTileCells, tileProtectionChecks } from '../../core/kinds/tileProtection'
import { compareRun, openAiDraft, outsidePainted, previewDataUrl, readAiBase, takeRun } from '../../core/aiDraft'
import { withMethodRunLock } from '../../core/ai/methodAccess'
import type { AssetHandle } from '../../core/asset'
import type { EditChange } from '../../core/edits'
import { parsePixelDocument, type PixelDocument } from '../../core/methods/pixel/document'
import { applyCellsChange, type CellEdit, type CellsChange } from '../../core/methods/pixel/cells'
import { stageContext } from '../../core/stages/character'
import { effectFramesView, poseCutsView, readKindRequest, readTileRequest } from '../../core/stages/kinds'
import { isBoxWall, takenPastCheck } from '../../shared/tileKinds'
import { tileMotionPictures } from '../../core/stages/tileMotion'
import { tileWorkspaceFillHoles, tileWorkspacePaint, tileWorkspaceView } from '../../core/stages/tileWorkspace'
import { findRigLayer } from '../../core/methods/pixel/rigChanges'
import { rigOnlyProblem } from '../../core/methods/pixel/rigScope'
import { PREVIEW_KINDS, renderFrame } from '../../core/methods/pixel/render'
import type { MethodContext } from '../../core/method'
import { encodePng, pixelAt, type Rgba } from '../../core/png'
import { documentHash, StageStore, type DraftFile } from '../../core/stage'
import { directionPictures, FRAME_SHEET_STAGES, frameSheet, pngUrl, sheetPreview, sheetSize } from '../../core/stages/pictures'
import { assertCleanupPlan, scriptCleanupReview } from '../../core/stages/cleanupReview'
import { drawnBeforeDocument, drawnJob } from '../../core/stages/drawnCuts'
import { runRecordPath, type RunRecord } from '../../core/stages/planRecord'
import { readPoseSheet } from '../../core/stages/plannedRuns'
import { exists, readJson, writeJsonAtomic } from '../../core/fsx'
import { hashJson, sha256 } from '../../core/hash'
import { redrawnLayerChanges } from '../../core/stages/layerSplit'
import { compareRigRedraw, takeRigRedraw } from '../../core/stages/rigRedraw'
import { takeUnderlay } from '../../core/underlay'
import { oneLine } from './activity'
import { acceptMethod, assertWaiting, methodResult, type MethodRecord } from './methodRun'
import type { PreparedRun, ScriptResult, StageBridge } from './stageBridge'

/** `RunResultRecord<AnyRunView>`: the runner's records, a body sketch run's too; results are read for asset runs only. */
export interface RunResultRecord<V extends AnyRunView = RunView> {
  view: V
  request: RunStartRequest<V['target']>
  /** The AI draft's stage store id, while it exists. */
  aiDraft: string | null
  /** The AI draft started from a given document (처음부터 다시): the result replaces the draft, no cell merge. */
  fresh: boolean
  method?: MethodRecord
  candidateIds: string[]
}

export interface RunResultSource<S> {
  record: RunResultRecord
  folder: string
  workDir: string
  scriptResult: S | null
}

interface ResultRead {
  runId: string
  view: RunView
  asset: AssetHandle
  cleanupHistory?: boolean
}

interface StageAcceptance<P> {
  view: RunView
  request: RunAcceptRequest
  prepared: P
  asset: AssetHandle
  guard(): void
}

interface ResultHandlers<L> {
  read(run: L, input: ResultRead): Promise<RunResult>
  accept(run: L, view: RunView, request: RunAcceptRequest): Promise<RunActResult>
}

interface ResultDependencies<P, L> {
  openTarget(target: RunTarget): Promise<AssetHandle>
  savedPreparation(run: L): Promise<P | null>
  preparedOf(run: L): Promise<P>
  assertCurrentEffectFrameRun(view: RunView): void
  decide(run: L, decision: 'accepted' | 'discarded', message: string): Promise<RunActResult>
  refuse(message: string, view: RunView): RunActResult
}

function tileRunSelection(record: RunResultRecord) {
  const { view, request } = record
  const painted = view.task.kind === 'redo' && view.task.redo.kind === 'painted' ? view.task.redo.cells : undefined
  const cut = request.editorSelection?.frameId ?? (view.task.kind === 'redo' ? view.task.tileCut : undefined)
  return { painted, layerId: request.editorSelection?.layerId, cuts: cut ? [cut] : undefined }
}

function comparesJoints(stageId: string): boolean {
  return RIG_STAGES.some((id) => id === stageId) || partsStageDirection(stageId) !== null
}

function rigSnapshot(doc: PixelDocument): RunRigSnapshot {
  const layer = findRigLayer(doc)
  const skeleton = layer?.skeleton
  return {
    width: doc.width,
    height: doc.height,
    bones: skeleton?.bones.map(({ id, parent, pivot }) => ({ id, parent, pivot })) ?? [],
    ikEnds: Object.entries(skeleton?.ik ?? {}).map(([id, { bones, end }]) => ({ id, boneId: bones[1], point: end })),
    tips: skeleton?.tips ?? {},
    partCount: layer?.parts.length ?? 0
  }
}

/**
 * M29: a 06 part run (가려진 곳 그리기, 이 부위만 다시) in the setup cut, each chosen part drawn alone, so the cells the
 * whole picture hides show, even where one chosen part covers another (리뷰 1), and the cells that differ.
 */
async function partPictures(before: PixelDocument, after: PixelDocument, parts: string[], ctx: MethodContext): Promise<NonNullable<RunResult['partPictures']>> {
  const only = (doc: PixelDocument, part: string): PixelDocument => ({
    ...doc,
    layers: doc.layers.flatMap((layer) => layer.kind !== 'rig-part' ? [] : [{
      ...layer,
      parts: layer.parts.filter(({ id }) => id === part),
      frames: Object.fromEntries(Object.entries(layer.frames).map(([id, list]) => [id, list.filter(({ partId }) => partId === part)]))
    }])
  })
  const frameId = before.frames[0].id
  const url = (image: Rgba): string => `data:image/png;base64,${encodePng(image).toString('base64')}`
  const pictures = await Promise.all(parts.map(async (part) => {
    const [a, b] = await Promise.all([before, after].map((doc) => renderFrame(only(doc, part), ctx, frameId, PREVIEW_KINDS)))
    const cells = []
    for (let y = 0; y < a.height; y++) {
      for (let x = 0; x < a.width; x++) if (pixelAt(a, x, y) !== pixelAt(b, x, y)) cells.push({ x, y })
    }
    return { part, before: url(a), after: url(b), cells }
  }))
  return { parts, pictures }
}

/** Cells in one recorded change (pixel `cells` changes; other kinds count none). */
function changedCells(change: EditChange): number {
  if (change.type !== 'cells' || !('cells' in change) || !Array.isArray(change.cells)) return 0
  return change.cells.length
}

function canTakeUnderlay(record: RunResultRecord): boolean {
  const { view } = record
  if (record.method || !record.aiDraft || record.fresh || view.worker.type !== 'cli') return false
  if (view.target.stageId === DIRECTIONS_STAGE || view.target.stageId === MANNEQUIN_STAGE) return false
  if (isMotionStage(view.target.stageId) && !record.request.editorSelection) return false
  return view.task.kind === 'redo' && (view.task.redo.kind === 'reason' || view.task.redo.kind === 'painted')
}

/** The one cut a motion run drew again, or null when it drew more (W74f). */
function soleCut(task: RunView['task']): string | null {
  const cuts = task.kind === 'redo' && task.redo.kind === 'cuts' ? task.redo.frameIds : task.kind === 'stage' ? task.drawCuts?.cuts ?? [] : []
  return cuts.length === 1 ? cuts[0] : null
}

/**
 * W74f: the result of drawing one cut again compares that cut alone, as large as the comparison box allows, not as one
 * small cell of the whole sheet. A document without the cut (it was taken out meanwhile) shows the whole sheet.
 */
function cutPreview(cutId: string, whole: (doc: PixelDocument, ctx: MethodContext) => Promise<string>) {
  return async (doc: PixelDocument, ctx: MethodContext): Promise<string> => doc.frames.some(({ id }) => id === cutId)
    ? `data:image/png;base64,${encodePng(await renderFrame(doc, ctx, cutId, PREVIEW_KINDS)).toString('base64')}`
    : whole(doc, ctx)
}

/** The 06 (or 04) version a 07 run drew its directions from, or null for records from before pinned inputs. */
async function runSetup(asset: AssetHandle, view: RunView): Promise<PixelDocument | null> {
  const pinned = view.inputs?.[0]
  if (!pinned) return null
  return (await new StageStore<PixelDocument>(asset, pinned.stageId).readVersion(pinned.version)).document
}

export function createRunResults<P extends PreparedRun, S extends ScriptResult, L extends RunResultSource<S>>(
  bridge: StageBridge<P, S>,
  { openTarget, savedPreparation, preparedOf, assertCurrentEffectFrameRun, decide, refuse }: ResultDependencies<P, L>
) {
  async function readPixelComparison(l: L, { runId, view, asset }: ResultRead) {
    const ctx = { blobs: asset.blobs }
    const frameId = l.record.request.editorSelection?.frameId
    // W84: a tileset's result is all its pieces on one sheet: its first piece alone is clear over 「빈 곳」 (빈 화면).
    const tilePieces = asset.meta.kind === 'tileset' && !frameId
    const sheet = FRAME_SHEET_STAGES.includes(view.target.stageId) || tilePieces
    const oneCut = isMotionStage(view.target.stageId) ? soleCut(view.task) : null
    const stateCut = view.target.stageId === PROP_STATES_STAGE ? soleCut(view.task) : null
    const preview: typeof previewDataUrl = frameId
      ? (doc, ctx) => previewDataUrl(doc, ctx, frameId)
      : oneCut && bridge.motionPreview ? cutPreview(oneCut, bridge.motionPreview)
      : stateCut ? cutPreview(stateCut, previewDataUrl)
      : (isMotionStage(view.target.stageId) && bridge.motionPreview) || (sheet ? sheetPreview : previewDataUrl)
    const stage = new StageStore<PixelDocument>(asset, view.target.stageId)
    const mineDraft = (await stage.hasDraft()) ? await stage.readDraft() : null
    const empty: RunResult = {
      runId,
      ...(frameId && { frameId }),
      canTakeUnderlay: view.decision === 'waiting' && !isTileKind(asset.meta.kind) && canTakeUnderlay(l.record) &&
        (mineDraft?.document.layers?.some((layer) => layer.kind === 'pixel' || layer.kind === 'rig-part') ?? false),
      aiHash: '',
      draftHash: mineDraft ? documentHash(mineDraft.document) : '',
      aiCells: [],
      mineCount: 0,
      overlaps: [],
      outsidePainted: [],
      candidateIds: [...l.record.candidateIds],
      edits: [],
      beforePreview: null,
      afterPreview: null
    }
    return { empty, ctx, preview, mineDraft, sheet, tilePieces, frameId, stage }
  }

  async function prepareAcceptance(l: L, view: RunView, request: RunAcceptRequest): Promise<StageAcceptance<P>> {
    const prepared = await preparedOf(l)
    const guard = (): void => {
      if (l.record.view.decision !== 'waiting') throw new Error('이미 받아들였거나 버린 실행입니다')
      assertCurrentEffectFrameRun(view)
    }
    const asset = await openTarget(view.target)
    return { view, request, prepared, asset, guard }
  }

  type Repair = { sourceHash: string; document: PixelDocument; checked: boolean; pythonNotice?: string; result?: S; wallProtectedEdits?: CellsChange[] }

  const repairPath = (l: L) => join(l.folder, 'tile-repair.json')
  const isBlock = (stageId: string) => ({ id, level, ok }: NonNullable<RunResult['tileChecks']>[number]) =>
    level === 'block' && !ok && id !== 'motion-pattern' && !takenPastCheck(stageId, id)

  async function readRepair(l: L, source: PixelDocument): Promise<Repair | null> {
    const path = repairPath(l)
    if (!await exists(path)) return null
    const raw = await readJson(path) as Repair
    if (raw.sourceHash !== documentHash(source)) throw new Error('손질할 원래 후보가 바뀌었습니다.')
    return { ...raw, document: parsePixelDocument(raw.document), ...(raw.result && bridge.parseScriptResult
      ? { result: bridge.parseScriptResult(raw.result) } : {}) }
  }

  function repairBase(base: PixelDocument, repair: Repair) {
    const result = repair.result
    return base.finish?.kind !== 'tileset' && result && !result.methodScript && result.document.finish?.kind === 'tileset'
      ? result.document : base
  }

  async function repairView(view: RunView, repair: Repair | null, base: PixelDocument, checks?: readonly StageCheck[]) {
    if (!repair) return {}
    const ctx = await stageContext(view.target)
    const options = ctx.asset.meta.kind === 'wall' ? await bridge.tileWorkspaceOptions?.() : undefined
    return { tileRepair: { work: await tileWorkspaceView(ctx, repair.document, repairBase(base, repair), options, checks), checked: repair.checked, pythonNotice: repair.pythonNotice } }
  }

  async function recoverTileAi(l: L, asset: AssetHandle, base: PixelDocument, source: PixelDocument) {
    const ctx = { blobs: asset.blobs }
    const selection = tileRunSelection(l.record)
    const { aiCells } = await compareRun(base, source, base, ctx)
    let document = base
    for (const layer of base.layers.filter(({ kind }) => kind === 'pixel')) {
      for (const frame of base.frames) {
        const proposed: CellEdit[] = aiCells.filter(({ frameId, layerId }) => frame.id === frameId && layer.id === layerId)
          .map(({ x, y, base: before, ai: after }) => ({ x, y, before, after }))
        if (!proposed.length) continue
        const rejected = new Set(await rejectedTileCells(asset, base, frame.id, layer.id, proposed, selection))
        const cells = proposed.filter((cell) => !rejected.has(cell))
        if (cells.length) document = (await applyCellsChange(document, { type: 'cells', layerId: layer.id, frameId: frame.id, cells }, ctx, 'forward')).doc
      }
    }
    return document
  }

  async function repairTile(l: L, request: RunTileRepairRequest): Promise<RunResult> {
    const { view } = l.record
    const asset = await openTarget(view.target)
    if (!isTileKind(asset.meta.kind) || l.record.method) throw new Error('손질할 타일 후보가 없습니다.')
    const input = { runId: request.runId, view, asset }
    const fromScript = view.worker.type === 'app'
    const stageId = view.target.stageId
    const script = fromScript ? await readScriptResult(l) : null
    if (script?.methodScript) throw new Error('손질할 타일 후보가 없습니다.')
    const source = script?.document ?? (await openAiDraft(asset, stageId, view.runId).readDraft()).document
    const base = fromScript ? source : await readAiBase(asset, stageId, view.runId)
    const ctx = await stageContext(view.target)
    const handlers = handlersFor(l.record.method, view.worker)
    const current = await readRepair(l, source)
    const { action } = request
    if (request.hash !== documentHash(current?.document ?? source)) throw new Error('후보가 바뀌었습니다. 다시 열어 주세요.')
    let next: Repair
    if (action.kind === 'open') {
      // W95: a box wall is touched in 손질 only, so what 마무리 exports is what 손질 confirmed.
      const tile = (await readTileRequest(asset))?.settings
      if (tile?.kind === 'wall' && isBoxWall(tile.wall)) throw new Error('상자 안 벽은 손질 단계에서 고쳐 주세요.')
      if (current) return handlers.read(l, input)
      if (!(await handlers.read(l, input)).pixelClashBlockedWhy) throw new Error('검사에 막힌 후보에서 손질을 시작할 수 있습니다.')
      next = { sourceHash: request.hash, document: fromScript ? source : await recoverTileAi(l, asset, base, source), checked: false }
    } else {
      if (!current) throw new Error('문제 칸 손질을 먼저 열어 주세요.')
      if (action.kind === 'paint' || action.kind === 'fill-holes') {
        if (action.kind === 'fill-holes' && !fromScript) throw new Error('앱이 검사한 벽 후보의 구멍을 골라 주세요.')
        const protectedBase = repairBase(base, current)
        const judgment = current.result ?? script
        const { change, newMortar } = action.kind === 'fill-holes'
          ? { change: await tileWorkspaceFillHoles(ctx, current.document, action.cut, protectedBase), newMortar: undefined }
          : await tileWorkspacePaint(ctx, current.document, action, false, protectedBase, judgment && !judgment.methodScript ? judgment.checks : undefined)
        if (!fromScript && (await rejectedTileCells(asset, base, change.frameId, change.layerId, change.cells, tileRunSelection(l.record))).length) {
          throw new Error('실행에서 칠한 범위 안의 보호되지 않은 칸을 골라 주세요.')
        }
        if (!change.cells.length) return handlers.read(l, input)
        const { doc } = await applyCellsChange(current.document, change, { blobs: asset.blobs }, 'forward')
        const document = fromScript && asset.meta.kind === 'wall' && newMortar
          ? { ...doc, tileMortar: { ...doc.tileMortar, [action.cut]: newMortar } } : doc
        next = { ...current, document, checked: false, pythonNotice: undefined }
        if (action.kind === 'paint' && action.repairProtected) next.wallProtectedEdits = [...current.wallProtectedEdits ?? [], change]
      } else if (action.kind === 'check') {
        if (fromScript) {
          if (!bridge.runPixelStage || !bridge.parseScriptResult) throw new Error('후보의 타일 검사를 실행할 수 없습니다.')
          const prepared = await preparedOf(l)
          const { pythonPath, resourceRoot } = await bridge.tileWorkspaceOptions?.() ?? {}
          const previousPython = prepared.pythonPath ?? 'python3'
          const pythonNotice = [
            pythonPath && pythonPath !== previousPython && `실행 때와 다른 Python으로 다시 검사했습니다. ${previousPython} → ${pythonPath}`,
            resourceRoot && prepared.resourceRoot && resourceRoot !== prepared.resourceRoot && `현재 앱 경로에서 다시 검사했습니다. ${prepared.resourceRoot} → ${resourceRoot}`
          ].filter(Boolean).join(' ') || undefined
          const currentRun = resourceRoot ? { ...prepared, resourceRoot } : prepared
          const result = await bridge.runPixelStage(currentRun, join(l.workDir, 'tile-repair'), {
            pythonPath, tileRepair: current.document, signal: new AbortController().signal, progress: () => undefined
          })
          if (result.methodScript) throw new Error('타일 검사 결과를 읽을 수 없습니다.')
          next = { ...current, document: result.document, result, pythonNotice, checked: !(result.checks ?? []).some(isBlock(stageId)) }
        } else {
          const problems = await tileProtectionChecks(asset, base, current.document, tileRunSelection(l.record))
          next = { ...current, checked: !problems.length }
        }
      } else throw new Error('후보 손질 명령을 확인해 주세요.')
    }
    await writeJsonAtomic(repairPath(l), next)
    return handlers.read(l, input)
  }

  function requestedEffectDraft(prepared: P, draftHash: string): PixelDocument | undefined {
    const draft = prepared.draft?.document
    if (draftHash !== (draft ? documentHash(draft) : '')) {
      throw new Error('요청한 뒤 작업본이 바뀌었습니다. 후보를 버리고 다시 요청해 주세요.')
    }
    return draft
  }

  async function readEffectDrawing(l: L, { view, asset }: ResultRead, draftHash: string, document: PixelDocument,
    aiCells: RunResult['aiCells']): Promise<Partial<Pick<RunResult, 'effectDrawing' | 'effectPreviews' | 'canTakeUnderlay'>>> {
    if (!isEffectFrameRun(view) || asset.meta.kind !== 'effect') return {}
    try {
      const prepared = await preparedOf(l)
      const draft = requestedEffectDraft(prepared, draftHash)
      await bridge.verifyStageInputs?.(prepared)
      if (!l.record.fresh && view.worker.type !== 'app') {
        const candidate = protectEffectCuts(draft, document)
        const underlayCut = l.record.request.editorSelection?.frameId ?? document.frames[0].id
        return {
          effectPreviews: await effectPreviews(asset, document, [...new Set(aiCells.map(({ frameId }) => frameId))]),
          ...(candidate.blockedWhy && { effectDrawing: { blockedWhy: candidate.blockedWhy } }),
          ...((candidate.blockedWhy || (draft && effectCutMark(draft, underlayCut).locked)) && { canTakeUnderlay: false })
        }
      }
      const settings = (await readKindRequest(asset))?.settings
      if (settings?.kind !== 'effect') throw new Error('이펙트 요청을 읽을 수 없습니다.')
      // The first one-cut app run opens its input as the draft before it has a result to take.
      const initial = view.worker.type === 'app' && !l.record.request.seenDraftHash && document.frames.length === 1
      const { loop, suggestTiming, durationMs } = settings.effect
      const suggest = suggestTiming && !loop && document.frames.length > 1 && view.worker.type === 'cli' &&
        !(view.task.kind === 'redo' && view.task.redo.kind === 'cuts')
      const timing = suggest ? await readTiming(l.workDir, document.frames.length, draft) : undefined
      const candidate = protectEffectCuts(draft, document)
      return { effectDrawing: {
        view: await effectFramesView(asset, candidate.document, loop, settings.effect.placement), blockedWhy: candidate.blockedWhy, initial,
        ...(suggest && { timing, uniformMs: durationMs })
      } }
    } catch (error) {
      return { effectDrawing: { blockedWhy: error instanceof Error ? error.message : String(error) } }
    }
  }

  /** 06 자세: all four are shown before 받기, not only the first cut. */
  async function posesResult({ view, asset }: ResultRead, document: PixelDocument): Promise<Pick<RunResult, 'poses'>> {
    const { finish, width, height } = document
    if (finish?.kind !== 'poses') return {}
    return { poses: { ...await poseCutsView(asset, document, await runSetup(asset, view)), finish, size: { width, height } } }
  }

  async function effectPreviews(asset: AssetHandle, document: PixelDocument, ids: string[]): Promise<Record<string, string>> {
    return Object.fromEntries(await Promise.all(ids.map(async (id) => [id, pngUrl(await framePng(asset, document, id, true))])))
  }

  // ---------- app scripts ----------

  async function readScriptResult(l: L): Promise<S> {
    if (l.scriptResult) return l.scriptResult
    if (!bridge.parseScriptResult) throw new Error('앱을 다시 켜서 이 스크립트 결과를 읽을 수 없습니다. 다시 돌려 주세요')
    l.scriptResult = bridge.parseScriptResult(JSON.parse(await readFile(join(l.workDir, 'result.json'), 'utf8')) as unknown)
    return l.scriptResult
  }

  async function readScript(l: L, input: ResultRead): Promise<RunResult> {
    const { empty, ctx, preview, mineDraft, sheet, tilePieces } = await readPixelComparison(l, input)
    const acceptedClean = input.view.decision === 'accepted' && input.view.target.stageId === '03-clean' &&
      mineDraft?.origin?.runId === input.runId
    const characterCleanHistory = input.cleanupHistory && input.view.decision === 'accepted' && input.view.target.stageId === '03-clean' &&
      input.asset.meta.kind === 'character' && input.asset.meta.method === 'pixel'
    if (input.view.decision !== 'waiting' && !acceptedClean && !characterCleanHistory) return empty
    const tile = isTileKind(input.asset.meta.kind)
    const original = await readScriptResult(l)
    const repair = input.view.decision === 'waiting' && !original.methodScript && tile ? await readRepair(l, original.document) : null
    const script = repair?.result ?? original
    const review = scriptCleanupReview(script)
    const cleanup = {
      ...readCleanFields('cleaned' in script ? script.cleaned : null, 'cleanedCells' in script ? script.cleanedCells : null),
      ...(review ? { cleanupReview: review } : {})
    }
    if (acceptedClean && !characterCleanHistory) {
      const aiHash = documentHash(script.document)
      return aiHash === empty.draftHash ? { ...empty, aiHash, ...cleanup } : empty
    }
    if (script.methodScript) {
      if (!bridge.scriptPreview) throw new Error('그림 결과를 표시할 수 없습니다.')
      return { ...empty, aiHash: documentHash(script.document), ...await bridge.scriptPreview(await preparedOf(l), script) }
    }
    const out = repair?.document ?? script.document
    const joints = comparesJoints(l.record.view.target.stageId)
    const usePrepared = joints || review || (tile && input.view.target.stageId === '03-clean')
    const prepared = usePrepared ? await savedPreparation(l) : null
    const before = prepared?.baseDocument ?? prepared?.draft?.document ?? (joints || review ? null : mineDraft?.document ?? null)
    const cmp = before ? await compareRun(before, out, before, ctx) : null
    const tileChecks = tile && script.checks && await Promise.all(script.checks.map(async (row) => {
      if (!row.picture) return row
      const bytes = await input.asset.blobs.get({ hash: row.picture, ext: 'png' }).catch(() => null)
      return bytes ? { ...row, pictureUrl: pngUrl(bytes) } : row
    }))
    const blocks = tileChecks ? tileChecks.filter(isBlock(input.view.target.stageId)) : []
    const tileMotion = script.kind?.tileMotion && await tileMotionPictures(input.asset, out, script.kind)
    return {
      ...empty,
      ...await readEffectDrawing(l, input, empty.draftHash, out, cmp?.aiCells ?? []),
      ...await posesResult(input, out),
      ...(!original.methodScript ? await repairView(input.view, repair, original.document, script.checks) : {}),
      ...(tileMotion && { tileMotion }),
      aiHash: documentHash(out),
      aiCells: cmp && cmp.problems.length === 0 ? cmp.aiCells : [],
      ...(cmp?.finish ? { finish: cmp.finish } : {}),
      beforePreview: repair && !original.methodScript ? await preview(original.document, ctx) : before ? await preview(before, ctx) : null,
      afterPreview: await preview(out, ctx),
      ...(tileChecks ? { tileChecks, tileResultSize: tilePieces ? sheetSize(out) : { width: out.width, height: out.height } } : {}),
      ...(blocks.length ? { pixelClashBlockedWhy: blocks.map(({ text }) => text).join('\n') } : {}),
      ...(joints ? { jointComparison: { before: before ? rigSnapshot(before) : null, after: rigSnapshot(out) } } : {}),
      ...cleanup,
      ...sheet ? { frameSheet: frameSheet(out) } : {}
    }
  }

  async function acceptScript(l: L, view: RunView, request: RunAcceptRequest): Promise<RunActResult> {
    const { prepared, asset, guard } = await prepareAcceptance(l, view, request)
    const original = await readScriptResult(l)
    const repair = !original.methodScript && isTileKind(asset.meta.kind) ? await readRepair(l, original.document) : null
    if (repair && (!repair.checked || !repair.result)) return refuse('손질한 후보의 검사를 통과해 주세요.', view)
    const res = repair?.result ?? original
    if (request.requireTileChecks && !res.methodScript && isTileKind(asset.meta.kind) && res.checks?.some(isBlock(view.target.stageId))) {
      return refuse('막힌 칸을 고치고 다시 검사해 주세요.', view)
    }
    if (documentHash(res.document) !== request.aiHash) return refuse('결과가 바뀌었습니다. 다시 보고 받아들여 주세요', view)
    const review = scriptCleanupReview(res)
    if (review) {
      if ((request.previewRevision ?? 0) !== review.previewRevision) return refuse('정리 미리보기가 바뀌었습니다. 다시 확인해 주세요.', view)
      const stage = new StageStore<PixelDocument>(asset, view.target.stageId)
      const current = await stage.hasDraft() ? documentHash((await stage.readDraft()).document) : ''
      if (current !== request.draftHash) return refuse('작업본이 바뀌었습니다. 다시 보고 받아들여 주세요.', view)
      const [plan, input, spec] = await Promise.all([
        readJson(join(l.workDir, 'cleanup-plan.json')), readFile(join(l.workDir, 'input.png')), readJson(join(l.workDir, 'input.json'))
      ])
      assertCleanupPlan(plan, review)
      if (sha256(input) !== review.plan.source.inputPngHash || hashJson(spec) !== review.plan.source.inputSpecHash) {
        return refuse('정리 원본 또는 설정 기록이 바뀌었습니다. 다시 실행해 주세요.', view)
      }
    }
    if (!bridge.acceptPixelStage) return refuse('단계 스크립트 결과를 넣을 단계 정보가 없습니다', view)
    await bridge.acceptPixelStage(prepared, res, view.runId, guard, request.cleanupToTouch)
    return taken(l, view)
  }

  // ---------- AI drafts ----------

  async function readAi(l: L, input: ResultRead): Promise<RunResult> {
    const { runId, view, asset } = input
    const { empty, ctx, preview, mineDraft, sheet, tilePieces, frameId, stage } = await readPixelComparison(l, input)
    if (view.decision !== 'waiting' || !l.record.aiDraft) return empty
    const aiStore = openAiDraft(asset, view.target.stageId, runId)
    const original = await aiStore.readDraft()
    const repair = isTileKind(asset.meta.kind) ? await readRepair(l, original.document) : null
    const aiDraft = repair ? { ...original, document: repair.document } : original
    const base = await readAiBase(asset, view.target.stageId, runId)
    const cutRedo = effectCutRedo(view.task.kind === 'redo' ? view.task.redo : null)
    if (cutRedo) {
      const changed = empty.draftHash !== l.record.request.seenDraftHash
      return {
        ...empty, effectPreviews: await effectPreviews(asset, aiDraft.document, cutRedo.frameIds), aiHash: documentHash(aiDraft.document),
        ...(changed && { pixelClashBlockedWhy: '요청한 뒤 작업본이 바뀌었습니다. 후보를 버리고 다시 요청해 주세요.' })
      }
    }
    // A fresh start replaces the draft: only the AI's cells against its start are shown, nothing to pick.
    const mine = l.record.fresh ? base : (mineDraft?.document ?? base)
    const redraw = view.task.kind === 'stage' && view.task.rig?.job === 'redraw-part' ? view.task.rig.parts[0] : undefined
    const cmp = redraw
      ? { ...await compareRigRedraw(new StageStore<PixelDocument>(asset, view.target.stageId), redraw, base, aiDraft.document, mineDraft), rig: null, finish: null }
      : await compareRun(base, aiDraft.document, mine, ctx)
    const protection = await tileProtectionChecks(asset, base, aiDraft.document, tileRunSelection(l.record))
    const problems = [...cmp.problems, ...new Set(protection.map(({ text }) => text))]
    const rig = cmp.rig?.changed ? { summary: cmp.rig.summary, blocked: cmp.rig.blocked } : null
    const finish = cmp.finish
    const edits = await Promise.all(
      aiDraft.history.done.map(async (id) => {
        const bundle = await aiStore.readEdit(id)
        return { id, reason: bundle.reason, cells: bundle.changes.reduce((n, c) => n + changedCells(c), 0) }
      })
    )
    const painted = view.task.kind === 'redo' && view.task.redo.kind === 'painted' ? view.task.redo.cells : null
    const motion = isMotionStage(view.target.stageId)
    const drawn = motion && drawnJob(view.task)
    const warnings = motion && await exists(runRecordPath(stage, runId)) ? (await readJson(runRecordPath(stage, runId)) as RunRecord).warnings : undefined
    const fitWarnings = drawn ? await bridge.motionFitWarnings?.(stage, runId) : undefined
    const before = motion && !frameId ? mineDraft?.document ?? base : base
    const after = motion && !frameId && bridge.motionAfterDocument
      ? await bridge.motionAfterDocument(asset, view.target.stageId, runId, aiDraft.document) : aiDraft.document
    const poseSheet = motion && !frameId ? await readPoseSheet(l.workDir) : null
    return {
      ...empty,
      ...(motion && view.task.kind === 'stage' && view.task.polish && {
        polish: await polishView(stage, await readJson(join(l.workDir, 'polish-result.json')) as PolishState, aiDraft.document, await readMotion(stage))
      }),
      ...await readEffectDrawing(l, input, empty.draftHash, aiDraft.document, cmp.aiCells),
      ...await posesResult(input, aiDraft.document),
      ...await repairView(view, repair, base),
      ...(fitWarnings?.length && { drawnFitWarnings: fitWarnings }),
      ...(warnings && { warnings }),
      aiHash: documentHash(aiDraft.document),
      aiCells: cmp.aiCells,
      mineCount: cmp.mineCount,
      overlaps: cmp.overlaps,
      ...(problems.length ? { pixelClashBlockedWhy: problems.join('\n') } : {}),
      // W84 rfcover: the pieces' sheet size goes with every tileset result, not only one with protected cells changed.
      ...(protection.length ? { tileProtection: protection } : {}),
      ...(tilePieces ? { tileResultSize: sheetSize(aiDraft.document) }
        : protection.length ? { tileResultSize: { width: aiDraft.document.width, height: aiDraft.document.height } } : {}),
      // Every cell the AI changed counts, also those the person changed too (overlaps).
      outsidePainted: painted ? outsidePainted([...cmp.aiCells, ...cmp.overlaps], painted) : [],
      edits,
      rig,
      ...(finish ? { finish } : {}),
      beforePreview: await preview(drawn ? drawnBeforeDocument(before) : before, ctx),
      afterPreview: await preview(after, ctx),
      ...(poseSheet && { poseSheet: { ...poseSheet, model: pngUrl(poseSheet.model), picture: poseSheet.picture && pngUrl(poseSheet.picture),
        frameIds: after.frames.map(({ id }) => id), width: after.width, height: after.height } }),
      ...(comparesJoints(view.target.stageId) ? { jointComparison: { before: rigSnapshot(base), after: rigSnapshot(aiDraft.document) } } : {}),
      ...(view.task.kind === 'stage' && view.task.rig ? { partPictures: await partPictures(base, aiDraft.document, view.task.rig.parts, ctx) } : {}),
      directionPictures: view.target.stageId === DIRECTIONS_STAGE ? await directionPictures(asset, aiDraft.document, await runSetup(asset, view)) : null,
      ...sheet ? { frameSheet: frameSheet(aiDraft.document) } : {},
      ...await mergePicture(input, cmp, l.record.fresh ? null : mineDraft?.document ?? null, frameId, ctx)
    }
  }

  /**
   * fix11 리뷰 2: the stage draft's picture of the cut the result picture shows, for the screens to paint the picked
   * merge on. Only where that picture is one cut at its size, and only when the person changed something meanwhile.
   */
  async function mergePicture({ view }: ResultRead, cmp: Pick<RunResult, 'aiCells' | 'mineCount' | 'overlaps'>,
    draft: PixelDocument | null, frameId: string | undefined, ctx: MethodContext): Promise<Pick<RunResult, 'merge'>> {
    if (!draft || (cmp.mineCount === 0 && cmp.overlaps.length === 0 && !cmp.aiCells.some(({ outside }) => outside))) return {}
    const stageId = view.target.stageId
    // 모형: the result picture has the guide drawn over it.
    if (stageId === MANNEQUIN_STAGE) return {}
    const motion = isMotionStage(stageId)
    const cut = motion || stageId === PROP_STATES_STAGE ? soleCut(view.task) : null
    const shown = frameId ?? (cut && draft.frames.some(({ id }) => id === cut) ? cut
      : !motion && !FRAME_SHEET_STAGES.includes(stageId) ? draft.frames[0]?.id : undefined)
    if (!shown) return {}
    return { merge: { picture: `data:image/png;base64,${encodePng(await renderFrame(draft, ctx, shown, PREVIEW_KINDS)).toString('base64')}`, frameId: shown } }
  }

  async function acceptUnderlay(l: L, { asset, prepared, view, request, guard }: StageAcceptance<P>, ai: PixelDocument): Promise<RunActResult> {
    const selection = l.record.request.editorSelection
    const source = selection ? '고른 곳만 다시'
      : view.task.kind === 'redo' && view.task.redo.kind === 'painted' ? '칠한 곳만 다시' : '다시 요청 · AI'
    const ctx = { blobs: asset.blobs }
    const frameId = selection?.frameId ?? ai.frames[0].id
    const png = encodePng(await renderFrame(ai, ctx, frameId, PREVIEW_KINDS, true))
    await bridge.withStageAcceptance(prepared, view.runId, () => takeUnderlay({
      stage: new StageStore<PixelDocument>(asset, view.target.stageId), ctx, png, frameId, draftHash: request.draftHash,
      source: `${source} · ${view.number}번`, runId: view.runId, guard
    }), guard)
    return decide(l, 'accepted', `실행 ${view.number}의 그림을 밑바탕으로 받았습니다`)
  }

  async function acceptFresh(l: L, { asset, prepared, view, request, guard }: StageAcceptance<P>, ai: PixelDocument): Promise<RunActResult> {
    if (!bridge.acceptFreshDocument) return refuse('새로 시작한 결과를 작업본에 넣을 단계 정보가 없습니다', view)
    const stage = new StageStore<PixelDocument>(asset, view.target.stageId)
    const hash = (await stage.hasDraft()) ? documentHash((await stage.readDraft()).document) : ''
    if (hash !== request.draftHash) return refuse('결과를 본 뒤 작업본이 바뀌었습니다. 결과를 다시 보고 받아들여 주세요', view)
    const times = request.effectDurations
    if (times !== undefined) {
      if (!isEffectFrameRun(view) || asset.meta.kind !== 'effect' || !Array.isArray(times) || times.length !== ai.frames.length ||
          times.some(ms => !Number.isInteger(ms) || ms < 20 || ms > 60000)) return refuse('컷 시간을 확인해 주세요.', view)
      ai = { ...ai, frames: ai.frames.map((frame, i) => ({ ...frame, durationMs: times[i] })) }
    }
    const skippedCuts = await bridge.acceptFreshDocument(prepared, ai, view.runId, guard)
    const answer = await decide(l, 'accepted', `실행 ${view.number}의 새 작업본을 받아들였습니다`)
    return answer.ok && skippedCuts ? { ...answer, skippedCuts } : answer
  }

  async function mergeAi(l: L, { asset, prepared, view, request, guard }: StageAcceptance<P>, aiStore: StageStore<PixelDocument>, aiDraft: DraftFile<PixelDocument>): Promise<RunActResult> {
    const ctx = { blobs: asset.blobs }
    const base = await readAiBase(asset, view.target.stageId, view.runId)
    if (view.task.kind === 'stage' && view.task.rig) {
      const problem = await rigOnlyProblem(base, aiDraft.document, view.task.rig.parts, ctx)
      if (problem) throw new Error(problem)
    }
    const reasons = await Promise.all(aiDraft.history.done.map(async (id) => (await aiStore.readEdit(id)).reason))
    const reason = oneLine(`실행 ${view.number} 받아들임: ${[...new Set(reasons)].join(' / ') || '고친 칸'}`, 400)
    const taken = await bridge.withStageAcceptance(
      prepared,
      view.runId,
      linked => takeRun({
        linked,
        stage: new StageStore<PixelDocument>(asset, view.target.stageId),
        base,
        ai: aiDraft.document,
        ctx,
        runId: view.runId,
        draftHash: request.draftHash,
        picks: request.picks,
        reason,
        guard,
        cellsOnly: request.cellsOnly === true
      }),
      guard
    )
    const skipped = taken.skipped > 0 ? ` · 팔레트에 없는 색이라 ${taken.skipped}칸은 넣지 않음` : ''
    // W75real-26: the person knows 관절 and 부위, not 「리그」.
    const values = [taken.rig ? '관절과 부위 편집' : '', taken.finish ? '마무리 값' : ''].filter(Boolean).join(', ')
    const accepted = !taken.bundle ? `실행 ${view.number}: 넣을 편집이 없어 작업본은 그대로입니다${skipped}`
      : taken.taken > 0 && values ? `실행 ${view.number}의 결과를 받아들였습니다(${taken.taken}칸과 ${values})`
        : taken.taken > 0 ? `실행 ${view.number}의 ${request.cellsOnly ? '칸만' : '결과를'} 받아들였습니다(${taken.taken}칸)${skipped}`
          : `실행 ${view.number}의 ${values}을 받아들였습니다` // 「편집」, 「값」 both take 을.
    return decide(l, 'accepted', accepted)
  }

  async function acceptAi(l: L, view: RunView, request: RunAcceptRequest): Promise<RunActResult> {
    const acceptance = await prepareAcceptance(l, view, request)
    const aiStore = openAiDraft(acceptance.asset, view.target.stageId, view.runId)
    const original = await aiStore.readDraft()
    const repair = isTileKind(acceptance.asset.meta.kind) ? await readRepair(l, original.document) : null
    if (repair && !repair.checked) return refuse('손질한 후보의 검사를 통과해 주세요.', view)
    const aiDraft = repair ? { ...original, document: repair.document } : original
    if (documentHash(aiDraft.document) !== request.aiHash) return refuse('AI 작업본이 결과를 본 뒤 바뀌었습니다. 다시 보고 받아들여 주세요', view)
    const redo = view.task.kind === 'redo' ? view.task.redo : null
    const cutRedo = effectCutRedo(redo)
    if (cutRedo) {
      const { asset, prepared, guard } = acceptance
      if (view.target.stageId !== EFFECT_FRAMES_STAGE || asset.meta.kind !== 'effect' || request.destination === 'underlay' || request.picks.length) {
        return refuse('컷 후보는 요청한 작업본에 받습니다.', view)
      }
      if (request.draftHash !== l.record.request.seenDraftHash) {
        return refuse('요청한 뒤 작업본이 바뀌었습니다. 다시 요청해 주세요.', view)
      }
      const between = betweenRedo(redo)
      const label = between ? '사이 컷' : '추가 컷'
      const stage = new StageStore<PixelDocument>(asset, view.target.stageId)
      await bridge.withStageAcceptance(prepared, view.runId, () => stage.saveEdit({
        baseHash: request.draftHash, author: `run:${view.runId}`, reason: `${label} 후보 받기`, guard,
        async prepare({ document }) {
          if (between) return effectBetweenChanges(asset, document, aiDraft.document, between)
          const extended = extendEffectCuts(document, cutRedo.frameIds)
          const drawings = await effectCutChanges(asset, extended, aiDraft.document, cutRedo.frameIds)
          return [...effectCutCountChanges(document, extended), ...drawings]
        }
      }), guard)
      return decide(l, 'accepted', `${label} 후보를 작업본에 넣었습니다.`)
    }
    if (isTileKind(acceptance.asset.meta.kind)) {
      const base = await readAiBase(acceptance.asset, view.target.stageId, view.runId)
      const checks = await tileProtectionChecks(acceptance.asset, base, aiDraft.document, tileRunSelection(l.record))
      if (checks.length) return refuse(checks[0].text, view)
      if (request.destination === 'underlay') return refuse('타일의 AI 결과는 작업본에 받습니다.', view)
    }
    if (view.task.kind === 'stage' && view.task.rig?.job === 'redraw-part') {
      if (request.destination === 'underlay') return refuse('다시 그린 부위는 부위 작업본에 받습니다', view)
      const { asset, prepared, guard } = acceptance
      const [part] = view.task.rig.parts
      const base = await readAiBase(asset, view.target.stageId, view.runId)
      const stage = new StageStore<PixelDocument>(asset, view.target.stageId)
      const reason = `실행 ${view.number}의 다시 그린 부위 받기`
      const saved = await bridge.withStageAcceptance(prepared, view.runId, () => takeRigRedraw(
        stage, part, base, aiDraft.document, request, view.runId, reason, guard
      ), guard)
      return decide(l, 'accepted', saved ? '다시 그린 부위를 작업본에 넣었습니다' : '그대로 둘 칸만 있어 작업본을 유지했습니다')
    }
    if (view.task.kind === 'stage' && view.task.layerRedraw) {
      if (request.destination === 'underlay') return refuse('다시 그린 레이어는 레이어 작업본에 받습니다', view)
      const { asset, prepared, guard } = acceptance
      const { layerId } = view.task.layerRedraw
      const base = await readAiBase(asset, view.target.stageId, view.runId)
      const stage = new StageStore<PixelDocument>(asset, view.target.stageId)
      await bridge.withStageAcceptance(prepared, view.runId, () => stage.saveEdit({
        baseHash: request.draftHash, author: `run:${view.runId}`, reason: `실행 ${view.number}의 다시 그린 레이어 받기`, guard,
        async prepare({ document }) { return redrawnLayerChanges(document, base, aiDraft.document, layerId) }
      }), guard)
      return decide(l, 'accepted', '다시 그린 레이어를 작업본에 넣었습니다')
    }
    if (!l.record.fresh && isEffectFrameRun(view) && acceptance.asset.meta.kind === 'effect') {
      const draft = requestedEffectDraft(acceptance.prepared, request.draftHash)
      const { blockedWhy } = protectEffectCuts(draft, aiDraft.document)
      if (blockedWhy) return refuse(blockedWhy, view)
      const underlayCut = l.record.request.editorSelection?.frameId ?? aiDraft.document.frames[0].id
      if (request.destination === 'underlay' && draft && effectCutMark(draft, underlayCut).locked) {
        return refuse('잠긴 컷에 밑바탕을 넣을 수 없습니다.', view)
      }
    }
    if (request.destination === 'underlay') return acceptUnderlay(l, acceptance, aiDraft.document)
    if (l.record.fresh) return acceptFresh(l, acceptance, aiDraft.document)
    return mergeAi(l, acceptance, aiStore, aiDraft)
  }

  // ---------- dispatch and method runs ----------

  const script = { read: readScript, accept: acceptScript }
  const ai = { read: readAi, accept: acceptAi }

  function handlersFor(method: MethodRecord | undefined, worker: RunView['worker']): ResultHandlers<L> {
    if (!method) return worker.type === 'app' ? script : ai
    return {
      read: (l, { asset, view }) => methodResult(asset, view, method, l.workDir, l.record.aiDraft, l.record.candidateIds),
      async accept(l, view, request) {
        const { aiDraft } = l.record
        if (!aiDraft) return refuse('받아들일 AI 작업본이 없습니다.', view)
        const asset = await openTarget(view.target)
        return withMethodRunLock(asset, view.target.stageId, async () => {
          const taken = await acceptMethod(asset, view, method, l.workDir, aiDraft, request, join(l.folder, 'run.json'))
          return decide(l, 'accepted', taken?.bundle ? `실행 ${view.number}의 결과를 작업본에 넣었습니다` : `실행 ${view.number}: 넣을 편집이 없어 작업본은 그대로입니다`)
        })
      }
    }
  }

  const taken = (l: L, view: RunView): Promise<RunActResult> => decide(l, 'accepted', `실행 ${view.number}의 결과를 작업본에 넣었습니다`)

  return {
    readScriptResult,
    taken,
    repairTile,
    async read(l: L, runId: string, cleanupHistory = false): Promise<RunResult> {
      const { view } = l.record
      const asset = await openTarget(view.target)
      return handlersFor(l.record.method, view.worker).read(l, { runId, view, asset, cleanupHistory })
    },
    async accept(l: L, view: RunView, request: RunAcceptRequest): Promise<RunActResult> {
      assertCurrentEffectFrameRun(view)
      if (request.destination === 'underlay' && !canTakeUnderlay(l.record)) return refuse('이 실행의 결과는 밑바탕으로 받을 수 없습니다', view)
      if (request.cleanupToTouch && (view.worker.type !== 'app' || view.worker.job !== 'script')) {
        return refuse('캐릭터 정리 결과만 손질로 받을 수 있습니다.', view)
      }
      return handlersFor(l.record.method, view.worker).accept(l, view, request)
    },
    async discard(l: L, view: RunView): Promise<RunActResult> {
      const message = `실행 ${view.number}의 결과를 버렸습니다 · 작업본은 그대로입니다`
      if (!l.record.method) return decide(l, 'discarded', message)
      const asset = await openTarget(view.target)
      return withMethodRunLock(asset, view.target.stageId, async () => {
        await assertWaiting(join(l.folder, 'run.json'))
        return decide(l, 'discarded', message)
      })
    }
  }
}
