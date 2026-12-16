/** M33b: 이펙트 04 프레임 화면의 시간 막대에서 컷 시간을 고칩니다. 편집기 타임라인의 시간 칸과 같은 편집(되돌리기 가능). */
import { EFFECT_MAX_CUTS, type EffectCutMarks } from '../shared/effectStage'
import { prepareKindDraft } from './kinds/draw'
import { effectCutMark, effectCutMarks, effectCutSettingsChanges, hasPixels } from './kinds/effectBetween'
import { readKindRequest } from './stages/kinds'
import { EFFECT_FRAMES_STAGE } from '../shared/kinds'
import { deleteFrame, setFrameDurations } from './methods/pixel/frameChanges'
import { applyValueChange, type EditChange } from './edits'
import { decodePng } from './png'
import { documentHash } from './stage'
import { stageContext } from './stages/character'
import { graphLock, inputDraft, newestInputs, readDraft, store, viewStage } from './stages/state'
import type { StageTarget, StageView } from '../shared/stages'

export async function prepareEffectWorkspace(target: StageTarget): Promise<StageView> {
  const ctx = await stageContext(target)
  const settings = (await readKindRequest(ctx.asset))?.settings
  if (ctx.id !== EFFECT_FRAMES_STAGE || settings?.kind !== 'effect') throw new Error('그림 이펙트의 프레임 단계에서 작업본을 엽니다.')
  return graphLock(ctx.asset, async () => {
    const stage = store(ctx)
    if (await readDraft(ctx) || await stage.latestVersion()) return viewStage(ctx)
    const inputs = await newestInputs(ctx)
    if (!inputs.length) throw new Error('첫 컷을 먼저 받아 주세요.')
    const base = await inputDraft(ctx, inputs)
    const document = prepareKindDraft(ctx.id, settings, base, null, { kind: 'stage' })
    if (!document) throw new Error('프레임 작업본을 만들 수 없습니다.')
    document.effectCuts = effectCutMarks(document)
    await stage.createDraft(document, 'human', { inputs, startedFrom: inputs[0] })
    return viewStage(ctx)
  })
}

export async function setEffectCutMark(target: StageTarget, frameId: string, mark: keyof EffectCutMarks, on: boolean, draftHash: string): Promise<StageView> {
  const ctx = await stageContext(target)
  if (ctx.id !== EFFECT_FRAMES_STAGE || (mark !== 'key' && mark !== 'locked') || typeof on !== 'boolean') {
    throw new Error('그림 이펙트의 컷에서 키컷과 잠금을 표시합니다.')
  }
  await store(ctx).saveEdit({
    author: 'human', reason: mark === 'key' ? (on ? '키컷 표시' : '키컷 해제') : (on ? '컷 잠금' : '컷 잠금 해제'),
    baseHash: draftHash,
    async prepare({ document }) {
      if (!document.frames.some(({ id }) => id === frameId)) throw new Error('고른 컷이 없습니다.')
      const before = document.effectCuts ?? null
      const marks = before ?? effectCutMarks(document)
      const after = { ...marks, [frameId]: { ...effectCutMark(document, frameId), [mark]: on } }
      return [{ type: 'value', path: ['effectCuts'], before, after }]
    }
  })
  return viewStage(ctx)
}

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

export async function shrinkEffectCuts(target: StageTarget, count: number, draftHash: string): Promise<StageView> {
  const ctx = await stageContext(target)
  if (ctx.id !== EFFECT_FRAMES_STAGE || ctx.asset.meta.kind !== 'effect') throw new Error('그림 이펙트에서 컷 수를 바꿉니다.')
  if (!Number.isInteger(count) || count < 1 || count > EFFECT_MAX_CUTS) throw new Error(`컷 수는 1–${EFFECT_MAX_CUTS}장이어야 합니다.`)
  await store(ctx).saveEdit({
    author: 'human', reason: '끝의 빈 컷 줄이기', baseHash: draftHash,
    async prepare({ document }) {
      if (count >= document.frames.length) throw new Error('현재보다 적은 컷 수를 골라 주세요.')
      const removed = document.frames.slice(count)
      if (removed.some(({ id }) => effectCutMark(document, id).locked)) throw new Error('잠긴 컷은 지울 수 없습니다.')
      for (const { id } of removed) {
        for (const layer of document.layers) {
          if (layer.kind !== 'pixel' && layer.kind !== 'fx') continue
          const cel = layer.cels[id]
          if (cel && hasPixels(decodePng(await ctx.asset.blobs.get(cel.image)))) throw new Error('그림이 있는 컷은 지울 수 없습니다.')
        }
      }
      const edits: EditChange[] = []
      let next = document
      for (const { id } of removed) {
        for (const change of deleteFrame(next, id)) {
          next = applyValueChange(next, change, 'forward')
          edits.push(change)
        }
      }
      const marks = { ...(document.effectCuts ?? effectCutMarks(document)) }
      for (const { id } of removed) delete marks[id]
      return [...edits, ...effectCutSettingsChanges(document, { ...next, effectCuts: marks, effectCutCount: count })]
    }
  })
  return viewStage(ctx)
}
