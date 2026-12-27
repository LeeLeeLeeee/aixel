import { completeQuarterPack, prepareQuarterPack } from '../../core/stages/quarterTileRun'
import { completeTilePackCli, prepareTilePackCli } from '../../core/stages/tilePackRun'
// The app's one run queue: the runner wired to the AI tool server's key ring and the stage functions.
// No Electron here (ipc.ts registers it with the window).
import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { AnyRunView, RunTarget } from '../../shared/runs'
import { completeKindStageCli, prepareKindStageCli } from '../../core/kinds/draw'
import * as stages from '../../core/stages'
import type { PixelStageResult, PreparedStageRun, PrepareStageOptions } from '../../core/stages'
import { isMotionStage } from '../../shared/motions'
import {
  acceptMotion, completeMotionCli, motionPreview, prepareMotionCli, prepareMotionRun,
  polishMotion, restoreMotionRun, runHoldMotion, serializeMotionRun, withMotionAcceptance, type PreparedMotionRun
} from '../../core/stages/motionRuns'
import {
  acceptMethodScript, methodScriptPreviews, prepareMethodScript, restoreMethodScript, runMethodScript,
  serializeMethodScript, type MethodScriptResult, type PreparedMethodScript
} from '../../core/stages/methodScript'
import { completeLayerSplit, prepareLayerSplit } from '../../core/stages/layerSplit'
import { completeFaceRun, prepareFaceCli } from '../../core/stages/faceRun'
import { completeRigStageCli, prepareRigStageCli } from '../../core/stages/rigStageCli'
import { writeRegionReferences } from '../../core/stages/regionReference'
import { DESIGN } from '../../core/stages/character'
import { actLibraryDocAs } from '../../core/mannequinLibrary'
import { saveMotionDraft } from '../../core/stages/motionDraft'
import { poseContext } from '../../core/stages/motionPose'
import { sentMiddles } from '../../core/stages/poseMotion'
import { prepareSketchDraw, prepareSketchRead, saveDrawnSketch } from '../../core/stages/motionSketch'
import { finishedPose, movingRight, poseBody } from '../../core/ai/motionPoseRun'
import { drawnAfterDocument, drawnFitWarnings } from '../../core/stages/drawnCuts'
import { aiKeys, onAiToolError, startAiServer } from '../aiServer'
import { stopStyleRuns } from '../styleRunJobs'
import { createRunner, type Runner } from './runner'
import { defaultBridge, type PreparedRun, type ScriptResult, type StageBridge } from './stageBridge'

export interface RunService extends Runner {
  /** Every run change (state, progress line, decision). Returns an unsubscribe function. */
  onChanged(listener: (run: AnyRunView) => void): () => void
}

let bridge: StageBridge<PreparedRun> = defaultBridge
let service: RunService | null = null

/**
 * Sets the stage functions before the first run (the stages module, M2-stages). Until then the runner uses
 * `defaultBridge`, which only copies stages that already have a draft.
 */
export function configureRunBridge<P extends PreparedRun, S extends ScriptResult>(stages: StageBridge<P, S>): void {
  if (service) throw new Error('실행기가 이미 시작되어 단계 연결을 바꿀 수 없습니다')
  // unknown: P and S only narrow what the stages hand back to themselves; the runner passes them through untouched.
  bridge = stages as unknown as StageBridge<PreparedRun>
}

type StagePrepared = PreparedStageRun | PreparedMotionRun | PreparedMethodScript
type StageResult = PixelStageResult | MethodScriptResult

/** What depends on the kind of prepared run. A new kind has to answer all of it. */
type RunKind<P extends StagePrepared> = Required<Pick<StageBridge<P, StageResult>,
  'serializePreparedRun' | 'regionReferenceImages' | 'prepareStageCli' | 'completeStageCli' | 'prepareDesignRun' | 'readDesignOutputs' |
  'verifyStageInputs' | 'polishMotion' | 'runPixelStage' | 'scriptPreview' | 'acceptPixelStage' | 'acceptFreshDocument' | 'withStageAcceptance'>>

const WRONG_RESULT = '스크립트 결과가 실행과 맞지 않습니다.'
const ONLY_CLEANUP = '캐릭터 정리 결과만 손질로 받을 수 있습니다.'
const TAKE_SCRIPT = '스크립트의 결과를 받아들여 주세요.'

const pixelRuns = (notify: (target: RunTarget) => void): RunKind<PreparedStageRun> => ({
  serializePreparedRun: stages.serializePreparedRun,
  async regionReferenceImages(prepared, runDir) {
    const { task } = prepared
    if (!prepared.draft || prepared.aiDraft?.from !== 'draft') return []
    if (task.kind !== 'redo' || task.redo.kind !== 'painted' || task.redo.omitReference) return []
    return writeRegionReferences(prepared.asset, prepared.ctx.id, prepared.draft, task.redo.cells, runDir)
  },
  async prepareStageCli(prepared, runDir) {
    if (prepared.task.kind === 'stage' && prepared.task.tilePack) return prepared.tilePackQuarter ?
      prepareQuarterPack(prepared, runDir, prepared.tilePackQuarter) : prepareTilePackCli(prepared, runDir)
    if (prepared.task.kind === 'face') return prepareFaceCli(prepared, runDir)
    if (prepared.task.kind === 'motionSketch') return prepareSketchDraw((await poseContext(prepared.asset)).fit, prepared.task, prepared.resourceRoot, runDir)
    if (prepared.task.kind === 'motionDraft') {
      const { poseRun } = prepared
      if (!poseRun) return { prompt: prepared.prompt, textOnly: true }
      const read = poseRun.sketch && poseRun.base.document.kind === 'motion'
        ? await prepareSketchRead(prepared.asset, poseRun.sketch, poseRun.base.document, prepared.task.request, prepared.resourceRoot, runDir, poseBody(poseRun, poseRun.base.document)) : null
      return { prompt: prepared.prompt, ...read, withMcp: true }
    }
    if (prepared.ctx.id === DESIGN && prepared.task.kind === 'check') {
      const selected = prepared.baseDocument?.layers[0]
      if (selected?.kind !== 'reference') throw new Error('확인할 시안 그림을 찾을 수 없습니다.')
      const image = join(runDir, 'selected-design.png')
      await writeFile(image, await prepared.asset.blobs.get(selected.image))
      return {
        prompt: `선택한 시안 그림을 보고 질문에 답하세요.\n\n제작 요청\n${prepared.spec.request}\n\n질문\n${prepared.task.question}`,
        imagesOnly: true,
        images: [image]
      }
    }
    return await prepareLayerSplit(prepared, runDir) ?? await prepareRigStageCli(prepared, runDir) ?? await prepareKindStageCli(prepared, runDir)
  },
  async completeStageCli(prepared, runDir, message, guard, first, runId, note) {
    if (prepared.task.kind === 'stage' && prepared.task.tilePack) {
      const result = prepared.tilePackQuarter ? await completeQuarterPack(prepared, runDir, prepared.tilePackQuarter) :
        await completeTilePackCli(prepared, runDir)
      await stages.saveTilePack(prepared, result, runId ?? '', guard)
      for (const { text } of result.checks) note?.(text)
      notify(prepared.target)
      return null
    }
    if (prepared.task.kind === 'face') {
      await completeFaceRun(prepared, runDir, runId ?? '', guard, note)
      return null
    }
    if (prepared.task.kind === 'motionSketch') {
      await saveDrawnSketch(prepared.asset, prepared.task, runDir, runId ?? '', guard)
      return null
    }
    if (prepared.task.kind === 'motionDraft') {
      guard()
      if (prepared.poseRun) {
        const { base, sketch } = prepared.poseRun
        const middlesOf = sketch ? await sentMiddles(prepared.asset, await poseContext(prepared.asset, base.id)) : undefined
        const result = finishedPose(prepared.poseRun, middlesOf)
        if (result?.notice) note?.(result.notice)
        const right = result && movingRight(prepared.poseRun, result.document)
        for (const line of right?.notices ?? []) note?.(line)
        if (right) await actLibraryDocAs(prepared.asset.lib, 'motion', base.id, runId ?? 'motion-pose',
          { type: 'edit', hash: base.hash, reason: 'AI 편집', document: right.document }, guard)
        return null
      }
      const { record, notices } = await saveMotionDraft(prepared.asset, prepared.task, message ?? '', runId ?? '')
      note?.(`초안을 라이브러리 동작 ${record.version}판으로 저장했습니다.`)
      for (const line of notices) note?.(line)
      return null
    }
    return await completeLayerSplit(prepared, runDir, guard, runId, note) ??
      await completeRigStageCli(prepared, runDir, message, guard, first, note) ??
      await completeKindStageCli(prepared, runDir, guard, runId, note)
  },
  async prepareDesignRun(prepared, runDir) {
    const run = await stages.prepareDesignRun(prepared, runDir)
    const { worker } = prepared
    if (run.command || worker.type !== 'cli' || worker.choice.tool !== 'claude') return run
    return { ...run, command: [join(prepared.resourceRoot, 'resources', 'stages', 'gen.sh'), resolve(runDir), String(run.draws ?? run.count)] }
  },
  readDesignOutputs: stages.readDesignOutputs,
  async verifyStageInputs(prepared) {
    await stages.assertStageInputs(prepared)
  },
  polishMotion() {
    throw new Error('동작만 다듬을 수 있습니다.')
  },
  runPixelStage: stages.runPixelStage,
  scriptPreview() {
    throw new Error(WRONG_RESULT)
  },
  async acceptPixelStage(prepared, result, runId, guard, cleanupToTouch) {
    if (result.methodScript) throw new Error(WRONG_RESULT)
    return stages.acceptPixelStage(prepared, result, runId, guard, cleanupToTouch)
  },
  acceptFreshDocument: stages.acceptFreshDocument,
  withStageAcceptance: stages.withStageAcceptance
})

const motionRuns = (options: () => Promise<PrepareStageOptions>): RunKind<PreparedMotionRun> => {
  // A motion result is built when it is taken (M10e: new shapes): with the Python set now, so fixing the setting
  // after a failed take lets the same result be taken.
  const nowPython = async (prepared: PreparedMotionRun): Promise<PreparedMotionRun> => ({ ...prepared, pythonPath: (await options()).pythonPath ?? prepared.pythonPath })
  return {
    serializePreparedRun: serializeMotionRun,
    regionReferenceImages: async () => [],
    prepareStageCli: prepareMotionCli,
    completeStageCli: (prepared, runDir, message, guard, first, runId, _note, live) =>
      completeMotionCli(prepared, runDir, message, guard, first, runId, live),
    async prepareDesignRun() {
      throw new Error('동작 단계에는 디자인 시안이 없습니다')
    },
    readDesignOutputs: async () => [],
    verifyStageInputs: async () => undefined,
    polishMotion,
    runPixelStage: runHoldMotion,
    scriptPreview() {
      throw new Error(WRONG_RESULT)
    },
    async acceptPixelStage(prepared, result, runId, guard, cleanupToTouch) {
      if (cleanupToTouch) throw new Error(ONLY_CLEANUP)
      if (result.methodScript) throw new Error(WRONG_RESULT)
      await acceptMotion(await nowPython(prepared), result.document, runId, guard)
    },
    acceptFreshDocument: async (prepared, document, runId, guard) => acceptMotion(await nowPython(prepared), document, runId, guard),
    withStageAcceptance: (prepared, runId, accept, guard) => withMotionAcceptance(prepared, accept, guard, runId)
  }
}

const scriptRuns: RunKind<PreparedMethodScript> = {
  serializePreparedRun: serializeMethodScript,
  regionReferenceImages: async () => [],
  prepareStageCli: async () => null,
  completeStageCli: async () => null,
  async prepareDesignRun() {
    throw new Error('그림 스크립트에는 디자인 시안이 없습니다.')
  },
  readDesignOutputs: async () => [],
  verifyStageInputs: async () => undefined,
  polishMotion() {
    throw new Error('동작만 다듬을 수 있습니다.')
  },
  runPixelStage: runMethodScript,
  scriptPreview: methodScriptPreviews,
  async acceptPixelStage(prepared, result, runId, guard, cleanupToTouch) {
    if (cleanupToTouch) throw new Error(ONLY_CLEANUP)
    if (!result.methodScript) throw new Error(WRONG_RESULT)
    return acceptMethodScript(prepared, result, runId, guard)
  },
  async acceptFreshDocument() {
    throw new Error(TAKE_SCRIPT)
  },
  withStageAcceptance() {
    throw new Error(TAKE_SCRIPT)
  }
}

/**
 * The stages module (`src/core/stages`) as the runner's bridge. `options` gives the stage settings at each start
 * (Python path, agy design, where the app's resources are). A Claude 01 run may call the stage's picture script
 * `resources/stages/gen.sh` once, exactly as the prompt writes it (Codex draws with its own image_gen).
 */
export function stagesBridge(
  options: () => Promise<PrepareStageOptions>,
  notify: (target: RunTarget) => void
): StageBridge<StagePrepared, StageResult> {
  const [pixel, motion] = [pixelRuns(notify), motionRuns(options)]
  const kindOf = (prepared: StagePrepared): RunKind<StagePrepared> => {
    if ('methodScript' in prepared) return scriptRuns
    return 'motion' in prepared ? motion : pixel
  }
  return {
    async tileWorkspaceOptions() {
      const { resourceRoot = process.cwd(), pythonPath } = await options()
      return { resourceRoot, pythonPath }
    },
    methodResourceRoot: async () => (await options()).resourceRoot ?? process.cwd(),
    async prepare(request) {
      const settings = await options()
      if (isMotionStage(request.target.stageId)) return prepareMotionRun(request, settings)
      return await prepareMethodScript(request, settings) ?? stages.prepareStageRun(request, settings)
    },
    restorePreparedRun(raw) {
      if (raw && typeof raw === 'object') {
        if ('methodScript' in raw && raw.methodScript === true) return restoreMethodScript(raw as Parameters<typeof restoreMethodScript>[0])
        if ('motion' in raw && raw.motion === true) return restoreMotionRun(raw as Parameters<typeof restoreMotionRun>[0])
      }
      return stages.restorePreparedRun(raw)
    },
    parseScriptResult(raw) {
      if (raw && typeof raw === 'object' && 'methodScript' in raw && raw.methodScript === true && 'document' in raw) {
        return { methodScript: true, document: raw.document }
      }
      return stages.parseScriptResult(raw)
    },
    motionPreview,
    motionAfterDocument: drawnAfterDocument,
    motionFitWarnings: drawnFitWarnings,
    appendDesignCandidates: stages.appendDesignCandidates,
    notifyStageChanged: (target) => { if (!isMotionStage(target.stageId)) notify(target) },
    serializePreparedRun: (prepared) => kindOf(prepared).serializePreparedRun(prepared),
    regionReferenceImages: (prepared, ...rest) => kindOf(prepared).regionReferenceImages(prepared, ...rest),
    prepareStageCli: (prepared, ...rest) => kindOf(prepared).prepareStageCli(prepared, ...rest),
    completeStageCli: (prepared, ...rest) => kindOf(prepared).completeStageCli(prepared, ...rest),
    prepareDesignRun: (prepared, ...rest) => kindOf(prepared).prepareDesignRun(prepared, ...rest),
    readDesignOutputs: (prepared, ...rest) => kindOf(prepared).readDesignOutputs(prepared, ...rest),
    verifyStageInputs: (prepared) => kindOf(prepared).verifyStageInputs(prepared),
    polishMotion: (prepared, ...rest) => kindOf(prepared).polishMotion(prepared, ...rest),
    runPixelStage: (prepared, ...rest) => kindOf(prepared).runPixelStage(prepared, ...rest),
    scriptPreview: (prepared, ...rest) => kindOf(prepared).scriptPreview(prepared, ...rest),
    acceptPixelStage: (prepared, ...rest) => kindOf(prepared).acceptPixelStage(prepared, ...rest),
    acceptFreshDocument: (prepared, ...rest) => kindOf(prepared).acceptFreshDocument(prepared, ...rest),
    withStageAcceptance: (prepared, ...rest) => kindOf(prepared).withStageAcceptance(prepared, ...rest)
  }
}

export function runService(): RunService {
  if (service) return service
  const listeners = new Set<(run: AnyRunView) => void>()
  const keys = aiKeys()
  const runner = createRunner({
    bridge,
    keys,
    mcpUrl: async () => (await startAiServer()).url,
    onChanged: (run) => {
      for (const listener of listeners) listener(run)
    }
  })
  keys.onLateCall = (runId) => runner.noteLateCall(runId)
  onAiToolError((key, tool, message) => runner.noteRefused(key.runId, tool, message))
  service = {
    ...runner,
    stopAll(reason) {
      const runs = runner.stopAll(reason)
      const styles = stopStyleRuns()
      if (!runs) return styles
      if (!styles) return runs
      return Promise.allSettled([runs, styles]).then((results) => {
        for (const result of results) if (result.status === 'rejected') throw result.reason
      })
    },
    onChanged(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
  return service
}
