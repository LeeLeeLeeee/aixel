import type { MotionLocks } from '../stages/motionLocks'
import type { RunScope } from '../../shared/kinds'
import { randomBytes } from 'node:crypto'

export const PIXELIZATION_TOOLS = ['pixel_read', 'pixel_set_cells', 'pixel_replace_color', 'pixel_fill', 'pixel_copy_region', 'pixel_undo', 'pixel_checks', 'pixel_preview'] as const

/** The `stageId` of a key on a library 자세 모음 or 모형 동작 (`KeyGrant.mannequinDoc`). */
export const MANNEQUIN_LIBRARY_KEY = 'mannequin-library'

/** `read`: only reading tools. `edit`: may also change the stage draft. Nobody but a person confirms a version. */
export type KeyPermission = 'read' | 'edit'

/** What one AI run may touch (plan 4-6): a library, the assets in it, one stage's draft, and a permission. */
export interface KeyGrant {
  runId: string
  libraryRoot: string
  assets: string[]
  stageId: string
  permission: KeyPermission
  /**
   * The run's own copy of the stage draft (AI draft, plan 4-6), as a stage store id
   * (`<stageId>/ai/<runId>`). Set: every draft tool reads and writes only this copy, never the stage draft.
   * Versions are still read from `stageId`.
   */
  aiDraft?: string
  /**
   * Cut IDs (frame ids) the run may change (정한 컷만 다시, plan 4-5). Set: edit tools refuse every other cut.
   * Left out: every cut.
   */
  cuts?: string[]
  /**
   * M5: part ids the run may change (06 가려진 곳 그리기, 지적 고치기). Set: rig edit tools refuse other parts' shapes,
   * placements and anchors. Left out: every part.
   */
  parts?: string[]
  scope?: RunScope
  allowedTools?: readonly string[]
  motionLocks?: MotionLocks
  /**
   * M10c: a 자세 모음 or 모형 동작 in the library's `mannequin/` folder (design 8-1). Set: the key reaches that one
   * document only, through the library 모형 tools, and no asset (`assets` is empty, `stageId` MANNEQUIN_LIBRARY_KEY).
   */
  mannequinDoc?: { kind: 'poses' | 'motion'; id: string; poseRun?: import('./motionPoseRun').PoseRun }
  /**
   * M12d: a library 몸 틀 drafted from one character's 06 (design-m12d 3-3). Set: the key reaches that plan through the
   * `body_*` tools and reads that character only (`assets` is that one, no AI draft).
   */
  bodyPlan?: { id: string; assetId: string }
  /** Validated by the drawing method at preparation; the caller cannot supply it. */
  methodScope?: unknown
  methodId?: string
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
  /** Cut tokens and the run each belonged to. */
  private readonly revoked = new Map<string, string>()
  private readonly sealed = new Set<string>()
  private readonly busy = new Map<string, Set<Promise<unknown>>>()
  /** Per cut token: the saves it had under way, so every caller of `revoke` waits for the same ones. */
  private readonly cutting = new Map<string, Promise<void>>()

  /** Told when a cut key is used again: a late call of a canceled run (늦은 결과). */
  onLateCall: ((runId: string) => void) | null = null

  issue(grant: KeyGrant): RunKey {
    if (!grant.runId.trim()) throw new Error('열쇠: 실행 ID가 비어 있습니다')
    if (grant.mannequinDoc ? grant.assets.length > 0 || grant.stageId !== MANNEQUIN_LIBRARY_KEY || grant.aiDraft !== undefined : grant.assets.length === 0) {
      throw new Error(grant.mannequinDoc ? '열쇠: 자세 모음과 동작 열쇠에는 에셋과 단계를 묶지 않습니다' : '열쇠: 허용할 에셋이 없습니다')
    }
    if (!grant.stageId.trim()) throw new Error('열쇠: 단계가 비어 있습니다')
    if (grant.aiDraft !== undefined && grant.assets.length !== 1) throw new Error('열쇠: AI 작업본 열쇠는 에셋 하나에만 묶습니다')
    if (grant.bodyPlan && (grant.aiDraft !== undefined || grant.assets.length !== 1 || grant.assets[0] !== grant.bodyPlan.assetId)) {
      throw new Error('열쇠: 몸 틀 열쇠는 그 몸 틀을 시작한 캐릭터 하나에만 묶고 AI 작업본을 두지 않습니다')
    }
    if (grant.cuts !== undefined && grant.cuts.length === 0) throw new Error('열쇠: 고칠 컷이 비어 있습니다')
    const key: RunKey = { ...grant, assets: [...grant.assets], ...(grant.mannequinDoc ? { mannequinDoc: { ...grant.mannequinDoc } } : {}), ...(grant.bodyPlan ? { bodyPlan: { ...grant.bodyPlan } } : {}), ...(grant.cuts ? { cuts: [...grant.cuts] } : {}), ...(grant.scope ? { scope: structuredClone(grant.scope) } : {}), ...(grant.methodId !== undefined ? { methodScope: structuredClone(grant.methodScope) } : {}), token: randomBytes(32).toString('hex'), issuedAt: new Date().toISOString() }
    this.keys.set(key.token, key)
    return key
  }

  /**
   * Cuts a key off at once: every later check refuses it. Resolves when the key's saves already under way have
   * finished, so after it nothing more is written for this key. A second call for the same token waits for the
   * same saves (and returns false: the first call cut it).
   */
  async revoke(token: string): Promise<boolean> {
    const pending = this.cutting.get(token)
    if (pending) {
      await pending
      return false
    }
    const key = this.keys.get(token)
    if (!key) return false
    this.keys.delete(token)
    this.sealed.delete(token)
    this.revoked.set(token, key.runId)
    const done = Promise.allSettled([...(this.busy.get(token) ?? [])]).then(() => undefined)
    this.cutting.set(token, done)
    await done
    return true
  }

  /** Cuts off every key of one run (a cancel or a new request for the same stage). */
  async revokeRun(runId: string): Promise<number> {
    const tokens = [...this.keys.values()].filter((k) => k.runId === runId).map((k) => k.token)
    await Promise.all(tokens.map((t) => this.revoke(t)))
    return tokens.length
  }

  /** Stops new tool calls while already-admitted saves finish. Cancel can still revoke immediately. */
  async seal(token: string): Promise<void> {
    if (this.isLive(token)) this.sealed.add(token)
    await Promise.allSettled([...(this.busy.get(token) ?? [])])
  }

  /** Runs one save for a key and keeps it in view until it ends, so `revoke` can wait for it. */
  async track<T>(token: string, work: () => Promise<T>): Promise<T> {
    if (this.sealed.has(token) || !this.isLive(token)) throw new Error('이 실행 열쇠로는 더 고칠 수 없습니다.')
    const running = work()
    const set = this.busy.get(token) ?? new Set<Promise<unknown>>()
    this.busy.set(token, set)
    set.add(running)
    try {
      return await running
    } finally {
      set.delete(running)
      if (set.size === 0) this.busy.delete(token)
    }
  }

  /** The live key for a token. Throws with a plain reason when it is unknown or cut off. */
  resolve(token: string | null | undefined): RunKey {
    if (!token) throw new Error('열쇠가 없습니다')
    const cut = this.revoked.get(token)
    if (cut !== undefined) {
      this.onLateCall?.(cut)
      throw new Error('끊긴 열쇠입니다. 이 실행은 더 고칠 수 없습니다')
    }
    if (this.sealed.has(token)) throw new Error('실행의 결과를 정리하는 중입니다.')
    const key = this.keys.get(token)
    if (!key) throw new Error('모르는 열쇠입니다')
    return key
  }

  isLive(token: string): boolean {
    return this.keys.has(token)
  }
}
