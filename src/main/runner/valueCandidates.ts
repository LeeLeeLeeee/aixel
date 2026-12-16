// M33c 값 후보: what `window.aixelValueCandidates` calls, on top of the run queue. No Electron here (ipc.ts registers
// it), so the unit tests drive it with a runner and a fake Codex.
import {
  VALUE_CANDIDATE_COUNT, type ValueRequestChoice, type ValueRequestRerunRequest, type ValueRequestStartRequest,
  type ValueRequestStartResult, type ValueRequestView
} from '../../shared/valueCandidates'
import { createValueRequest, latestValueRequest, readValueCandidates, readValueRequest } from '../../core/valueRequestStore'
import type { Runner } from './runner'

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

async function startRun(
  runner: Runner, root: string, requestId: string, assetId: string, request: string, extra: { reason?: string; from?: string }, choice?: ValueRequestChoice
): Promise<ValueRequestStartResult> {
  const started = await runner.startValueRequest(
    { root, valueRequest: { requestId, assetId } },
    { kind: 'valueCandidates', count: VALUE_CANDIDATE_COUNT, request, ...extra }, choice
  )
  if (!started.ok) return { ok: false, error: started.error }
  return { ok: true, requestId, run: started.run }
}

export function valueCandidatesService(runner: Runner) {
  return {
    async start({ root, assetId, request, base, choice }: ValueRequestStartRequest): Promise<ValueRequestStartResult> {
      try {
        const meta = await createValueRequest(root, { assetId, request, base })
        return await startRun(runner, root, meta.requestId, assetId, meta.request, {}, choice)
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },

    async rerun({ root, requestId, reason, from, choice }: ValueRequestRerunRequest): Promise<ValueRequestStartResult> {
      const why = reason.trim()
      if (!why) return { ok: false, error: '다시 요청할 말을 적어 주세요' }
      const meta = await readValueRequest(root, requestId)
      if (!meta) return { ok: false, error: '값 요청을 찾지 못했습니다' }
      const runs = choice?.effort == null ? await runner.valueRuns(root, requestId) : []
      const previous = (from ? runs.find(({ runId }) => from.startsWith(`${runId}-`)) : runs[0])?.worker
      return startRun(runner, root, requestId, meta.assetId, meta.request, { reason: why, ...(from ? { from } : {}) }, {
        account: choice?.account ?? null, model: choice?.model ?? null,
        effort: choice?.effort ?? (previous?.type === 'cli' ? previous.choice.effort : null)
      })
    },

    async latest(root: string, assetId: string): Promise<ValueRequestView | null> {
      const meta = await latestValueRequest(root, assetId)
      if (!meta) return null
      const runs = await runner.valueRuns(root, meta.requestId)
      return {
        requestId: meta.requestId, assetId, request: meta.request, createdAt: meta.createdAt,
        runs, candidates: await readValueCandidates(root, meta, runs)
      }
    }
  }
}
