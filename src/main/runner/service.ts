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
import { planPictureKey } from '../../shared/motionPlan'
import { sameSource } from '../../core/stages/motions'
import { isMotionStage } from '../../shared/motions'
import {
  acceptMotion, completeMotionCli, motionPreview, prepareMotionCli, prepareMotionRun,
  polishMotion, restoreMotionRun, runHoldMotion, serializeMotionRun, withMotionAcceptance, type PreparedMotionRun
} from '../../core/stages/motionRuns'
import {
  acceptMethodScript, methodScriptPreviews, prepareMethodScript, restoreMethodScript, runMethodScript,
  serializeMethodScript, type MethodScriptResult, type PreparedMethodScript
} from '../../core/stages/methodScript'
import { completeRigStageCli, prepareRigStageCli } from '../../core/stages/rigStageCli'
import { writeRegionReferences } from '../../core/stages/regionReference'
import { DESIGN } from '../../core/stages/character'
import { actLibraryDocAs } from '../../core/mannequinLibrary'
import { saveMotionDraft } from '../../core/stages/motionDraft'
import { drawnAfterDocument, drawnFitWarnings } from '../../core/stages/drawnCuts'
import { aiKeys, onAiToolError, startAiServer } from '../aiServer'
import { stopStyleRuns } from '../styleRunJobs'
import { createRunner, type Runner } from './runner'
import { defaultBridge, type PreparedRun, type ScriptResult, type StageBridge } from './stageBridge'
import { runPicturePixels } from '../picturePixels'
import { DEFAULT_PIXELIZATION_TOOL, pixelizationChoice } from '../../shared/styles'
import type { RunPicturePixels } from '../../core/stages/plannedRuns'

export interface RunService extends Runner {
  /** Every run change (state, progress line, decision). Returns an unsubscribe function. */
  onChanged(listener: (run: AnyRunView) => void): () => void
}

const pixelAi = async (options: () => Promise<PrepareStageOptions>) => pixelizationChoice(DEFAULT_PIXELIZATION_TOOL, (await options()).runDefaults)

/** A motion's pixels are touched up by the AI every pixelization uses, whichever AI drew the sheet. */
export const motionPixels = (options: () => Promise<PrepareStageOptions>): RunPicturePixels =>
  async (asset, stageId, _drawnBy, input, services, signal) =>
    runPicturePixels(asset, stageId, await pixelAi(options), input, services, signal)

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

/**
 * The stages module (`src/core/stages`) as the runner's bridge. `options` gives the stage settings at each start
 * (Python path, agy design, where the app's resources are). A Claude 01 run may call the stage's picture script
 * `resources/stages/gen.sh` once, exactly as the prompt writes it (Codex draws with its own image_gen).
 */
export function stagesBridge(
  options: () => Promise<PrepareStageOptions>,
  notify: (target: RunTarget) => void
): StageBridge<PreparedStageRun | PreparedMotionRun | PreparedMethodScript, PixelStageResult | MethodScriptResult> {
  // A motion result is built when it is taken (M10e: new shapes): with the Python set now, so fixing the setting
  // after a failed take lets the same result be taken.
  const nowPython = async (prepared: PreparedMotionRun): Promise<PreparedMotionRun> => ({ ...prepared, pythonPath: (await options()).pythonPath ?? prepared.pythonPath })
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
    serializePreparedRun(prepared) {
      if ('methodScript' in prepared) return serializeMethodScript(prepared)
      return 'motion' in prepared ? serializeMotionRun(prepared) : stages.serializePreparedRun(prepared)
    },
    restorePreparedRun(raw) {
      if (raw && typeof raw === 'object') {
        if ('methodScript' in raw && raw.methodScript === true) return restoreMethodScript(raw as Parameters<typeof restoreMethodScript>[0])
        if ('motion' in raw && raw.motion === true) return restoreMotionRun(raw as Parameters<typeof restoreMotionRun>[0])
      }
      return stages.restorePreparedRun(raw)
    },
    async regionReferenceImages(prepared, runDir) {
      if ('methodScript' in prepared || 'motion' in prepared || !prepared.draft || prepared.aiDraft?.from !== 'draft') return []
      const { task } = prepared
      if (task.kind !== 'redo' || task.redo.kind !== 'painted' || task.redo.omitReference) return []
      return writeRegionReferences(prepared.asset, prepared.ctx.id, prepared.draft, task.redo.cells, runDir)
    },
    canReuseSheet(before, after) {
      if (!('motion' in before && 'motion' in after && before.planned && after.planned)) return false
      const a = before.settings
      const b = after.settings
      if (!a.aiPlan || !b.aiPlan || !sameSource(a.source, b.source)) return false
      return JSON.stringify(before.planned.send) === JSON.stringify(after.planned.send) &&
        planPictureKey(a.aiPlan.cuts, a.request.loop) === planPictureKey(b.aiPlan.cuts, b.request.loop)
    },
    async prepareStageCli(prepared, runDir) {
      if ('methodScript' in prepared) return null
      if ('motion' in prepared) {
        const cli = await prepareMotionCli(prepared, runDir)
        return cli && prepared.planned && !cli.direct ? { ...cli, alsoNeeds: await pixelAi(options) } : cli
      }
      if (prepared.task.kind === 'stage' && prepared.task.tilePack) return prepared.tilePackQuarter ?
        prepareQuarterPack(prepared, runDir, prepared.tilePackQuarter) : prepareTilePackCli(prepared, runDir)
      if (prepared.task.kind === 'motionDraft') return prepared.poseRun ? { prompt: prepared.prompt, withMcp: true } : { prompt: prepared.prompt, textOnly: true }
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
      return await prepareRigStageCli(prepared, runDir) ?? await prepareKindStageCli(prepared, runDir)
    },
    async completeStageCli(prepared, runDir, message, guard, first, runId, note, live) {
      if ('methodScript' in prepared) return null
      // W99 k4: an AI-planned motion's sheet goes through the shared pixel step (px-core).
      if ('motion' in prepared) return completeMotionCli(prepared, runDir, message, guard, first, runId, motionPixels(options), live)
      if (prepared.task.kind === 'stage' && prepared.task.tilePack) {
        const result = prepared.tilePackQuarter ? await completeQuarterPack(prepared, runDir, prepared.tilePackQuarter) :
          await completeTilePackCli(prepared, runDir)
        await stages.saveTilePack(prepared, result, runId ?? '', guard)
        for (const { text } of result.checks) note?.(text)
        notify(prepared.target)
        return null
      }
      if (prepared.task.kind === 'motionDraft') {
        guard()
        if (prepared.poseRun) {
          const { base, edits } = prepared.poseRun
          const result = edits.at(-1)
          if (result) await actLibraryDocAs(prepared.asset.lib, 'motion', base.id, runId ?? 'motion-pose',
            { type: 'edit', hash: base.hash, reason: 'AI 편집', document: result.document }, guard)
          return null
        }
        const { record, notices } = await saveMotionDraft(prepared.asset, prepared.task, message ?? '', runId ?? '')
        note?.(`초안을 라이브러리 동작 ${record.version}판으로 저장했습니다.`)
        for (const line of notices) note?.(line)
        return null
      }
      return await completeRigStageCli(prepared, runDir, message, guard, first, note) ??
        await completeKindStageCli(prepared, runDir, guard, runId, note)
    },
    motionPreview,
    motionAfterDocument: drawnAfterDocument,
    motionFitWarnings: drawnFitWarnings,
    async prepareDesignRun(prepared, runDir) {
      if ('motion' in prepared) throw new Error('동작 단계에는 디자인 시안이 없습니다')
      if ('methodScript' in prepared) throw new Error('그림 스크립트에는 디자인 시안이 없습니다.')
      const run = await stages.prepareDesignRun(prepared, runDir)
      const { worker } = prepared
      if (run.command || worker.type !== 'cli' || worker.choice.tool !== 'claude') return run
      return { ...run, command: [join(prepared.resourceRoot, 'resources', 'stages', 'gen.sh'), resolve(runDir), String(run.draws ?? run.count)] }
    },
    readDesignOutputs: (prepared, runDir, onUnreadableDesign) =>
      'motion' in prepared || 'methodScript' in prepared ? Promise.resolve([]) : stages.readDesignOutputs(prepared, runDir, onUnreadableDesign),
    appendDesignCandidates: stages.appendDesignCandidates,
    verifyStageInputs: async (prepared) => {
      if (!('motion' in prepared) && !('methodScript' in prepared)) await stages.assertStageInputs(prepared)
    },
    polishMotion(prepared, options) {
      if (!('motion' in prepared)) throw new Error('동작만 다듬을 수 있습니다.')
      return polishMotion(prepared, options)
    },
    runPixelStage(prepared, runDir, options) {
      if ('methodScript' in prepared) return runMethodScript(prepared, runDir, options)
      return 'motion' in prepared ? runHoldMotion(prepared, runDir, options) : stages.runPixelStage(prepared, runDir, options)
    },
    parseScriptResult(raw) {
      if (raw && typeof raw === 'object' && 'methodScript' in raw && raw.methodScript === true && 'document' in raw) {
        return { methodScript: true, document: raw.document }
      }
      return stages.parseScriptResult(raw)
    },
    scriptPreview(prepared, result) {
      if (!('methodScript' in prepared)) throw new Error('스크립트 결과가 실행과 맞지 않습니다.')
      return methodScriptPreviews(prepared, result)
    },
    async acceptPixelStage(prepared, result, runId, guard, cleanupToTouch) {
      if (cleanupToTouch && ('methodScript' in prepared || 'motion' in prepared)) {
        throw new Error('캐릭터 정리 결과만 손질로 받을 수 있습니다.')
      }
      if ('methodScript' in prepared) {
        if (!result.methodScript) throw new Error('스크립트 결과가 실행과 맞지 않습니다.')
        return acceptMethodScript(prepared, result, runId, guard)
      }
      if (result.methodScript) throw new Error('스크립트 결과가 실행과 맞지 않습니다.')
      if (!('motion' in prepared)) return stages.acceptPixelStage(prepared, result, runId, guard, cleanupToTouch)
      await acceptMotion(await nowPython(prepared), result.document, runId, guard)
    },
    async acceptFreshDocument(prepared, document, runId, guard) {
      if ('methodScript' in prepared) throw new Error('스크립트의 결과를 받아들여 주세요.')
      return 'motion' in prepared ? acceptMotion(await nowPython(prepared), document, runId, guard) : stages.acceptFreshDocument(prepared, document, runId, guard)
    },
    withStageAcceptance: (prepared, runId, accept, guard) => {
      if ('motion' in prepared) return withMotionAcceptance(prepared, accept, guard, runId)
      if ('methodScript' in prepared) throw new Error('스크립트의 결과를 받아들여 주세요.')
      return stages.withStageAcceptance(prepared, runId, accept, guard)
    },
    notifyStageChanged: (target) => { if (!isMotionStage(target.stageId)) notify(target) }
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
