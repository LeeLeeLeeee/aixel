// The app's one run queue: the runner wired to the AI tool server's key ring and the stage functions.
// No Electron here (ipc.ts registers it with the window).
import { join, resolve } from 'node:path'
import type { RunTarget, RunView } from '../../shared/runs'
import * as stages from '../../core/stages'
import type { PixelStageResult, PreparedStageRun, PrepareStageOptions } from '../../core/stages'
import { aiKeys, onAiToolError, startAiServer } from '../aiServer'
import { createRunner, type Runner } from './runner'
import { defaultBridge, type PreparedRun, type ScriptResult, type StageBridge } from './stageBridge'

export interface RunService extends Runner {
  /** Every run change (state, progress line, decision). Returns an unsubscribe function. */
  onChanged(listener: (run: RunView) => void): () => void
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

/**
 * The stages module (`src/core/stages`) as the runner's bridge. `options` gives the stage settings at each start
 * (Python path, agy design, where the app's resources are). A Claude 01 run may call the stage's picture script
 * `resources/stages/gen.sh` once, exactly as the prompt writes it (Codex draws with its own image_gen).
 */
export function stagesBridge(
  options: () => Promise<PrepareStageOptions>,
  notify: (target: RunTarget) => void
): StageBridge<PreparedStageRun, PixelStageResult> {
  return {
    prepare: async (request) => stages.prepareStageRun(request, await options()),
    serializePreparedRun: stages.serializePreparedRun,
    restorePreparedRun: stages.restorePreparedRun,
    async prepareDesignRun(prepared, runDir) {
      const run = await stages.prepareDesignRun(prepared, runDir)
      const { worker } = prepared
      if (worker.type !== 'cli' || worker.choice.tool !== 'claude') return run
      return { ...run, command: [join(prepared.resourceRoot, 'resources', 'stages', 'gen.sh'), resolve(runDir), String(run.count)] }
    },
    readDesignOutputs: stages.readDesignOutputs,
    appendDesignCandidates: stages.appendDesignCandidates,
    runPixelStage: stages.runPixelStage,
    parseScriptResult: stages.parseScriptResult,
    acceptPixelStage: stages.acceptPixelStage,
    acceptFreshDocument: stages.acceptFreshDocument,
    withStageAcceptance: stages.withStageAcceptance,
    notifyStageChanged: notify
  }
}

export function runService(): RunService {
  if (service) return service
  const listeners = new Set<(run: RunView) => void>()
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
    onChanged(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
  return service
}
