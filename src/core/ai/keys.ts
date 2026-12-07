import { randomBytes } from 'node:crypto'

/** `read`: only reading tools. `edit`: may also change the stage draft. Nobody but a person confirms a version. */
export type KeyPermission = 'read' | 'edit'

/** What one AI run may touch (plan 4-6): a library, the assets in it, one stage's draft, and a permission. */
export interface KeyGrant {
  runId: string
  libraryRoot: string
  assets: string[]
  stageId: string
  permission: KeyPermission
}

export interface RunKey extends KeyGrant {
  token: string
  issuedAt: string
}

/**
 * The run keys an app (or a headless server) has handed out. A key is made once per run and works until it is
 * revoked; a revoked or unknown token is refused on every call, so a cancelled run's late calls change nothing.
 */
export class KeyRing {
  private readonly keys = new Map<string, RunKey>()
  private readonly revoked = new Set<string>()

  issue(grant: KeyGrant): RunKey {
    if (!grant.runId.trim()) throw new Error('열쇠: 실행 ID가 비어 있습니다')
    if (grant.assets.length === 0) throw new Error('열쇠: 허용할 에셋이 없습니다')
    if (!grant.stageId.trim()) throw new Error('열쇠: 단계가 비어 있습니다')
    const key: RunKey = { ...grant, assets: [...grant.assets], token: randomBytes(32).toString('hex'), issuedAt: new Date().toISOString() }
    this.keys.set(key.token, key)
    return key
  }

  /** Cuts a key off. Calls already past their last check may finish; every later call is refused. */
  revoke(token: string): boolean {
    if (!this.keys.has(token)) return false
    this.keys.delete(token)
    this.revoked.add(token)
    return true
  }

  /** Cuts off every key of one run (a cancel or a new request for the same stage). */
  revokeRun(runId: string): number {
    let count = 0
    for (const key of [...this.keys.values()]) {
      if (key.runId !== runId) continue
      this.revoke(key.token)
      count++
    }
    return count
  }

  /** The live key for a token. Throws with a plain reason when it is unknown or cut off. */
  resolve(token: string | null | undefined): RunKey {
    if (!token) throw new Error('열쇠가 없습니다')
    if (this.revoked.has(token)) throw new Error('끊긴 열쇠입니다. 이 실행은 더 고칠 수 없습니다')
    const key = this.keys.get(token)
    if (!key) throw new Error('모르는 열쇠입니다')
    return key
  }

  isLive(token: string): boolean {
    return this.keys.has(token)
  }
}
