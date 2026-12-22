// M28 S2 그림으로 새 몸 틀: what `window.aixelBodySketch` calls, on top of the run queue. No Electron here (ipc.ts
// registers it), so the unit tests drive it with a runner and a fake Codex.
import type {
  BodySketchChoice, BodySketchRerunRequest, BodySketchStartRequest, BodySketchStartResult, BodySketchSummary, BodySketchView
} from '../../shared/bodySketchRuns'
import { BODY_SKETCH_COUNT } from '../../shared/bodySketchRuns'
import { openLibrary, type Library } from '../../core/library'
import {
  createBodySketch, listBodySketches, readBodySketch, readBodySketchCandidate, readSketchCandidates
} from '../../core/bodySketchStore'
import type { Runner } from './runner'

/** S1 `startBodyPlanFromSketch`: builds (or rebuilds) the plan draft from one candidate and returns the plan id. */
export type StartPlanFromSketch = (
  lib: Library, label: string, sketch: { sketchId: string; candidateId: string }, png: Uint8Array, structure: unknown,
  volume?: Uint8Array | null
) => Promise<string>

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const countOf = (count: number | undefined): number => count ?? BODY_SKETCH_COUNT.default

async function startRun(runner: Runner, root: string, sketchId: string, request: string, count: number, reason?: string, choice?: BodySketchChoice): Promise<BodySketchStartResult> {
  const started = await runner.startBodySketch({ root, bodySketch: { sketchId } }, { kind: 'bodySketch', count, request, ...(reason ? { reason } : {}) }, choice)
  if (!started.ok) return { ok: false, error: started.error }
  return { ok: true, sketchId, run: started.run, message: started.message }
}

export function bodySketchService(runner: Runner, startPlan: StartPlanFromSketch) {
  return {
    async start({ root, label, request, count, choice, view }: BodySketchStartRequest): Promise<BodySketchStartResult> {
      const n = countOf(count)
      if (!Number.isInteger(n) || n < BODY_SKETCH_COUNT.min || n > BODY_SKETCH_COUNT.max) return { ok: false, error: `후보 수는 ${BODY_SKETCH_COUNT.min}–${BODY_SKETCH_COUNT.max}장입니다` }
      try {
        const meta = await createBodySketch(root, label, request, view)
        return await startRun(runner, root, meta.sketchId, meta.request, n, undefined, choice)
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    },

    async rerun({ root, sketchId, reason, count, choice }: BodySketchRerunRequest): Promise<BodySketchStartResult> {
      const why = reason.trim()
      if (!why) return { ok: false, error: '다시 요청할 이유를 적어 주세요' }
      const meta = await readBodySketch(root, sketchId)
      if (!meta) return { ok: false, error: '몸 그림 요청을 찾지 못했습니다' }
      const previous = choice?.effort == null ? (await runner.sketchRuns(root, sketchId))[0]?.worker : null
      return startRun(runner, root, sketchId, meta.request, countOf(count), why, {
        account: choice?.account ?? null, model: choice?.model ?? null,
        effort: choice?.effort ?? (previous?.type === 'cli' ? previous.choice.effort : null)
      })
    },

    async candidates(root: string, sketchId: string): Promise<BodySketchView | null> {
      const meta = await readBodySketch(root, sketchId)
      if (!meta) return null
      const runs = await runner.sketchRuns(root, sketchId)
      return { sketchId, label: meta.label, request: meta.request, createdAt: meta.createdAt, runs, candidates: await readSketchCandidates(root, sketchId, runs) }
    },

    async list(root: string): Promise<BodySketchSummary[]> {
      const out: BodySketchSummary[] = []
      for (const meta of await listBodySketches(root)) {
        const runs = await runner.sketchRuns(root, meta.sketchId)
        out.push({
          sketchId: meta.sketchId, label: meta.label, request: meta.request, createdAt: meta.createdAt,
          candidateCount: runs.reduce((sum, run) => sum + (run.state === 'done' && run.task.kind === 'bodySketch' ? run.progress.done ?? 0 : 0), 0),
          going: runs.some((run) => run.state === 'queued' || run.state === 'running'),
          latestRun: runs[0] ?? null
        })
      }
      return out
    },

    async draft(root: string, sketchId: string, candidateId: string): Promise<{ ok: true; planId: string } | { ok: false; error: string }> {
      try {
        const meta = await readBodySketch(root, sketchId)
        if (!meta) return { ok: false, error: '몸 그림 요청을 찾지 못했습니다' }
        const { png, structure, volume } = await readBodySketchCandidate(root, sketchId, candidateId)
        return { ok: true, planId: await startPlan(await openLibrary(root), meta.label, { sketchId, candidateId }, png, structure, volume) }
      } catch (error) {
        return { ok: false, error: errorText(error) }
      }
    }
  }
}
