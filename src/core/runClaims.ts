import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { exists, writeJsonAtomic } from './fsx'
import { withStageLock } from './stageLock'

// issues-final 34: a run start claims its stage before it prepares and lets go once its run record is saved (or the
// start gave up). Removing a stage looks at the claims under the same lock, so it never deletes a stage a start that
// is not listed yet is about to use, and a start made after the removal finds no stage. A start also writes into the
// stage (its AI draft) and lists its run under the same lock, after checking the stage is still there, so a start
// whose claim was taken as left behind stops instead of making the removed stage again.

export interface RunClaim {
  runId: string
  stageId: string
  /** The runner that started it (`RunOwner`), judged by the runner side. */
  owner: unknown
  at: string
}

const claimsDir = (assetDir: string): string => join(assetDir, '.run-claims')

export function withRunClaims<T>(assetDir: string, work: () => Promise<T>): Promise<T> {
  return withStageLock(join(assetDir, '.run-claims.lock'), work)
}

export async function claimRun(assetDir: string, claim: RunClaim): Promise<void> {
  if (!await exists(assetDir)) throw new Error('에셋을 찾을 수 없습니다')
  await withRunClaims(assetDir, async () => {
    await mkdir(claimsDir(assetDir), { recursive: true })
    await writeJsonAtomic(join(claimsDir(assetDir), `${claim.runId}.json`), claim)
  })
}

/**
 * The holder's renewal of its claim (a lease: a claim not renewed for a while is taken as left behind). Under the
 * claims lock, as the release is (review-runrace2 12): a renewal still on its way never brings back a released claim.
 */
export async function renewClaim(assetDir: string, claim: RunClaim): Promise<void> {
  const path = join(claimsDir(assetDir), `${claim.runId}.json`)
  await withRunClaims(assetDir, async () => {
    if (await exists(path)) await writeJsonAtomic(path, claim)
  })
}

export async function releaseRun(assetDir: string, runId: string): Promise<void> {
  await withRunClaims(assetDir, () => dropClaim(assetDir, runId))
}

/** `releaseRun` for a caller that holds `withRunClaims` already. */
export async function dropClaim(assetDir: string, runId: string): Promise<void> {
  await rm(join(claimsDir(assetDir), `${runId}.json`), { force: true })
}

/** The claims on these stages. Read under `withRunClaims` to decide on a removal. Unreadable files are left out. */
export async function stageClaims(assetDir: string, stageIds?: readonly string[]): Promise<RunClaim[]> {
  const dir = claimsDir(assetDir)
  if (!await exists(dir)) return []
  const claims = await Promise.all((await readdir(dir)).filter((name) => name.endsWith('.json')).map(async (name) => {
    try {
      const claim = JSON.parse(await readFile(join(dir, name), 'utf8')) as Partial<RunClaim>
      return typeof claim.runId === 'string' && typeof claim.stageId === 'string' && typeof claim.at === 'string' ? [claim as RunClaim] : []
    } catch {
      return []
    }
  }))
  return claims.flat().filter(({ stageId }) => !stageIds || stageIds.includes(stageId))
}
