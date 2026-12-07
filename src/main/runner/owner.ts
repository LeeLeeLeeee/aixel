// Who is running a run. The app and `aixel run` share a library's run records (one queue, plan 4-6), so a
// process that finds a run queued or running that it does not hold closes it only after checking its owner is
// gone: another runner in this process, or another process (its id and start time, so a reused id is not taken
// for the owner).
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'

export interface RunOwner {
  pid: number
  /** When the owning process started (ms since epoch), to tell it from a later process given the same id. */
  processStartedAt: number
  /** The runner inside that process. */
  runner: string
}

/** Runners alive in this process, and whether each still has a given run going. */
const runnersHere = new Map<string, (runId: string) => boolean>()

export function newOwner(isGoing: (runId: string) => boolean): RunOwner {
  const owner = { pid: process.pid, processStartedAt: Math.round(Date.now() - process.uptime() * 1000), runner: randomUUID() }
  runnersHere.set(owner.runner, isGoing)
  return owner
}

export function parseOwner(value: unknown): RunOwner | null {
  if (value === null || typeof value !== 'object') return null
  const o = value as Partial<RunOwner>
  if (typeof o.pid !== 'number' || typeof o.processStartedAt !== 'number' || typeof o.runner !== 'string') return null
  return { pid: o.pid, processStartedAt: o.processStartedAt, runner: o.runner }
}

/** The process's start time from `ps`, or null when it cannot be read (Windows, ps missing). */
function processStart(pid: number): Promise<number | null> {
  if (process.platform === 'win32') return Promise.resolve(null)
  return new Promise((done) => {
    execFile('ps', ['-o', 'lstart=', '-p', String(pid)], { env: { ...process.env, LC_ALL: 'C', LANG: 'C' }, timeout: 3000 }, (error, stdout) => {
      const at = error ? NaN : Date.parse(stdout.trim().replace(/\s+/g, ' '))
      done(Number.isFinite(at) ? at : null)
    })
  })
}

const START_SLACK_MS = 5000

/** Whether the owner may still be running the run. Unsure counts as yes: a live run is never closed by mistake. */
export async function ownerAlive(owner: RunOwner, runId: string): Promise<boolean> {
  if (owner.pid === process.pid) return runnersHere.get(owner.runner)?.(runId) ?? false
  try {
    process.kill(owner.pid, 0)
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
  const started = await processStart(owner.pid)
  return started === null || Math.abs(started - owner.processStartedAt) < START_SLACK_MS
}
