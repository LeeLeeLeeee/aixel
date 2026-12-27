import type { WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import type { StageTarget } from '../shared/stages'
import { STYLE_IPC, type DesignJob } from '../shared/styles'

// These requests run outside the stage queue. Only live work survives renderer navigation.
const jobs = new Set<DesignJob>()
export const designJobs = (): DesignJob[] => [...jobs]

export async function trackDesignJob<T>(
  sender: WebContents, scope: StageTarget | string, progress: string,
  work: (update: (text: string) => void) => T
): Promise<Awaited<T>> {
  const target = typeof scope === 'string' ? undefined : {
    root: scope.root, assetId: scope.assetId, stageId: scope.stageId
  }
  const root = typeof scope === 'string' ? scope : scope.root
  const job = { root, target, runId: randomUUID(), progress, startedAt: new Date().toISOString() }
  const publish = (): void => {
    if (!sender.isDestroyed()) sender.send(STYLE_IPC.onDesignJobs, designJobs())
  }
  jobs.add(job)
  try {
    publish()
    return await work((text) => {
      if (job.progress === text || !jobs.has(job)) return
      job.progress = text
      publish()
    })
  } finally {
    jobs.delete(job)
    publish()
  }
}
