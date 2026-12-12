import type { MANNEQUIN_STAGE } from './mannequin'
import type { StageView } from './stages'

/** W60l 「뒤 단계 이어서 다시 만들기」: the stages it makes again after a new 손질, in order. */
export type RigChainStage = typeof MANNEQUIN_STAGE | '05-joints' | '06-parts'

/** For a stage the person changed by hand: keep those changes on the new picture, or make it anew. */
export type RigChainChoice = 'keep' | 'fresh'

export interface RigChainRequest {
  root: string
  assetId: string
  /** The answers to the questions the chain asked before (`kind: 'ask'`). */
  choices?: Partial<Record<'05-joints' | '06-parts', RigChainChoice>>
  /** The person chose to go on with 관절 that have no weapon though the request names one (끝 확인 1). */
  withoutWeapon?: boolean
}

export type RigChainResult =
  /** 부위 has a new draft to look at and confirm. */
  | { kind: 'done'; stageId: '06-parts'; message: string }
  /** A hand-edited stage: ask, then call again with the answer in `choices`. */
  | {
    kind: 'ask'; stageId: '05-joints' | '06-parts'; text: string; keep: string; fresh: string | null
    /** The request's item 관절 did not find: 「무기 더하기」 on this draft, or `keep` goes on without it (`withoutWeapon`). */
    weapon?: { name: string; draftHash: string }
  }
  /** A stage that cannot be confirmed as it is: the chain stops there and says why. */
  | { kind: 'stopped'; stageId: RigChainStage; message: string }

/**
 * The stages whose 「다시 시작」 the app's script runs at once (and 「할 일」 offers 「실행」 for when it could not).
 * Others (방향 그림: it needs the directions to draw) are run from the 다시 요청 칸 as before.
 */
export const RESTART_RUN_STAGES: ReadonlySet<string> = new Set(['05-joints', '06-parts'])

/**
 * W60l (audit-w60k 중 3): the item the request names that 관절 did not find in the picture (the 「무기」 row's words,
 * rigWeapon.ts), or null.
 */
export function missingRequestedWeapon(stage: Pick<StageView, 'checks'>): string | null {
  const row = stage.checks?.checks.find(({ id, ok }) => id === 'weapon' && !ok)
  return row?.text.match(/^요청 글에는 든 물건\((.+?)\)이 있지만 그림에서 찾지 못했습니다/)?.[1] ?? null
}

export const RIG_CHAIN_IPC = { behind: 'aixel:rig-chain:behind', run: 'aixel:rig-chain:run' } as const

export type RigChainRunResult = { ok: true; result: RigChainResult } | { ok: false; error: string }
