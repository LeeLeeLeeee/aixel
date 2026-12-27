/** M33b: 이펙트 04 프레임 화면의 시간 막대에서 컷 시간을 고칩니다. 편집기 타임라인의 시간 칸과 같은 편집(되돌리기 가능). */
import { EFFECT_MAX_CUTS, type EffectCutMarks } from '../shared/effectStage'
import { prepareKindDraft } from './kinds/draw'
import { effectCutHasDrawing, effectCutMark, effectCutMarks, effectCutSettingsChanges, effectTimeLocked } from './kinds/effectBetween'
import { readKindRequest } from './stages/kinds'
import { EFFECT_FRAMES_STAGE } from '../shared/kinds'
import { deleteFrame, setFrameDurations } from './methods/pixel/frameChanges'
import { applyValueChange, type EditChange } from './edits'
import { documentHash } from './stage'
import { stageContext } from './stages/character'
import { graphLock, inputDraft, newestInputs, readDraft, store, viewStage } from './stages/state'
import type { StageTarget, StageView } from '../shared/stages'
import type { Cel } from './methods/pixel/document'
import type { Point } from './methods/pixel/tools/grid'
import { blankImage, decodePng, encodePng } from './png'
import type { AssetHandle } from './asset'
import type { JsonValue } from '../shared/json'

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
    if (settings.effect.suggestTiming && !settings.effect.loop) document.effectCuts[document.frames[0].id].pictureOnly = true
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
      const current = effectCutMark(document, frameId)
      const after = { ...marks, [frameId]: mark === 'locked' ? { key: current.key, locked: on } : { ...current, key: on } }
      return [{ type: 'value', path: ['effectCuts'], before, after }]
    }
  })
  return viewStage(ctx)
}

/** `cel` a quarter turn clockwise on a `size` × `size` frame: every pixel moves whole, so colours and alpha stay. */
async function quarterTurn(asset: AssetHandle, cel: Cel, size: number): Promise<Cel> {
  const from = decodePng(await asset.blobs.get(cel.image))
  const to = blankImage(from.height, from.width)
  const turned = ({ x, y }: Point): Point => ({ x: from.height - 1 - y, y: x })
  for (let y = 0; y < from.height; y++) for (let x = 0; x < from.width; x++) {
    const at = (y * from.width + x) * 4
    const next = turned({ x, y })
    to.data.set(from.data.subarray(at, at + 4), (next.y * to.width + next.x) * 4)
  }
  return {
    ...cel, image: await asset.blobs.put(encodePng(to), 'png'), x: size - cel.y - from.height, y: cel.x,
    ...(cel.dither && { dither: cel.dither.map(turned) }),
    ...(cel.overdraw && { overdraw: cel.overdraw.map(({ layerId, cells }) => ({ layerId, cells: cells.map(turned) })) })
  }
}

/** W107: an exact 90° turn is computed, not drawn by the AI. The cut becomes the cut before it, turned clockwise. */
export async function turnEffectCut(target: StageTarget, frameId: string, draftHash: string): Promise<StageView> {
  const ctx = await stageContext(target)
  if (ctx.id !== EFFECT_FRAMES_STAGE || ctx.asset.meta.kind !== 'effect') throw new Error('그림 이펙트의 컷을 돌립니다.')
  await store(ctx).saveEdit({
    author: 'human', reason: '앞 컷을 90° 돌려 넣기', baseHash: draftHash,
    async prepare({ document }) {
      const index = document.frames.findIndex(({ id }) => id === frameId)
      if (index < 1) throw new Error('두 번째 이후 컷을 골라 주세요.')
      if (document.width !== document.height) throw new Error('가로와 세로가 같은 그림만 90° 돌릴 수 있습니다.')
      if (effectCutMark(document, frameId).locked) throw new Error('잠긴 컷은 바꿀 수 없습니다.')
      const previous = document.frames[index - 1].id
      if (!await effectCutHasDrawing(ctx.asset, document, previous)) throw new Error('앞 컷에 그림이 없습니다.')
      const changes: EditChange[] = []
      for (const [at, layer] of document.layers.entries()) {
        if (!layer.visible || (layer.kind !== 'pixel' && layer.kind !== 'fx')) continue
        const { [frameId]: _old, ...cels } = layer.cels
        const source = layer.cels[previous]
        if (source) cels[frameId] = await quarterTurn(ctx.asset, source, document.width)
        changes.push({ type: 'value', path: ['layers', at, 'cels'],
          before: layer.cels as unknown as JsonValue, after: cels as unknown as JsonValue })
      }
      return changes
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
  for (const [id, ms] of Object.entries(durations)) {
    if (effectTimeLocked(draft.document, id)) throw new Error('잠긴 컷의 시간은 바꿀 수 없습니다.')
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
        if (await effectCutHasDrawing(ctx.asset, document, id)) throw new Error('그림이 있는 컷은 지울 수 없습니다.')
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
