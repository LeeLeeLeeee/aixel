/** M33b: 이펙트 04 프레임 화면의 시간 막대에서 컷 시간을 고칩니다. 편집기 타임라인의 시간 칸과 같은 편집(되돌리기 가능). */
import { EFFECT_FRAMES_STAGE } from '../shared/kinds'
import { setFrameDurations } from './methods/pixel/frameChanges'
import { documentHash } from './stage'
import { stageContext } from './stages/character'
import { readDraft, store, viewStage } from './stages/state'
import type { StageTarget, StageView } from '../shared/stages'

export async function setCutDurations(target: StageTarget, durations: Record<string, number>, draftHash: string): Promise<StageView> {
  const ctx = await stageContext(target)
  if (ctx.id !== EFFECT_FRAMES_STAGE) throw new Error('컷 시간은 이펙트의 프레임 단계에서만 여기서 고칩니다')
  const draft = await readDraft(ctx)
  if (!draft) throw new Error('시간을 고칠 작업본이 없습니다. 먼저 단계를 실행해 주세요')
  if (documentHash(draft.document) !== draftHash) throw new Error('화면을 연 뒤 작업본이 바뀌었습니다. 다시 열어 주세요')
  for (const ms of Object.values(durations)) {
    if (!Number.isInteger(ms) || ms < 20 || ms > 60000) throw new Error('컷 시간은 20부터 60000ms까지 정수로 적어 주세요')
  }
  const changes = setFrameDurations(draft.document, durations)
  if (changes.length) await store(ctx).saveEdit({ author: 'human', reason: '컷 시간 고침', baseHash: draftHash, changes })
  return viewStage(ctx)
}
