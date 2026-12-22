import { join } from 'node:path'
import type { PixelDocument } from '../methods/pixel/document'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import type { StageStore } from '../stage'
import { copyMotionCut, motionParts } from './motionLayers'
import { adjacentKeys, type PolishPlan } from './motionPolish'
import { motionResultChecks } from './motionResultChecks'

export interface PolishState {
  plan: PolishPlan
  raw: PixelDocument
  shaded: PixelDocument
  received: Record<string, string>
  shadeSkipped?: Record<string, number>
  producers?: Record<string, 'claude' | 'codex'>
  tool?: 'claude' | 'codex'
}

/** W117: the edit that starts a walk's draft over from its new poses. Hand edits before it are no longer in the draft. */
export const REWALK_REASON = '새 걷기로 다시 만들기'

const path = (stage: StageStore<PixelDocument>) => join(stage.dir, 'polish.json')
export async function readPolish(stage: StageStore<PixelDocument>): Promise<PolishState | null> {
  return await exists(path(stage)) ? await readJson(path(stage)) as PolishState : null
}

export const savePolish = (stage: StageStore<PixelDocument>, state: PolishState) => writeJsonAtomic(path(stage), state)

function pixels(doc: PixelDocument, id: string) {
  return doc.layers.flatMap(l => l.kind === 'pixel' && l.cels[id] ? [[l.id, l.visible, l.orderOffset, l.cels[id]]] : [])
}

/** Include the two reference keys. A new key between them also changes that interval. */
function sourceHash(plan: PolishPlan, i: number, current: PixelDocument) {
  const cut = plan.cuts[i]
  return hashJson([[cut, pixels(plan.raw, cut.id)], ...adjacentKeys(plan, i).map(c => [c, pixels(plan.raw, c.id), pixels(current, c.id)])])
}

export function polishProducers(state: PolishState) {
  return [...new Set(Object.keys(state.received).flatMap(id => state.producers?.[id] ?? state.tool ?? []))]
}

export function poseStamp(plan: PolishPlan) {
  return hashJson(plan.cuts.map(({ id, key, poseHash }) => [id, key, poseHash]))
}

export function keepCut(state: PolishState, plan: PolishPlan, id: string, current = state.shaded): PolishState {
  if (!outdatedCuts(state, plan, current).includes(id)) throw new Error('자세가 바뀐 컷을 다시 골라 주세요.')
  const i = plan.cuts.findIndex(c => c.id === id)
  return { ...state, plan, received: { ...state.received, [id]: sourceHash(plan, i, current) } }
}

export function outdatedCuts(state: PolishState, plan = state.plan, current = state.shaded) {
  return plan.cuts.filter((cut, i) => state.received[cut.id] && state.received[cut.id] !== sourceHash(plan, i, current)).map(c => c.id)
}

// Keep accepted images by cut ID. A new cut starts from its projected pose, never from its old slot.
export function reframePolish(previous: PolishState | null, plan: PolishPlan): PolishState {
  const raw = structuredClone(plan.raw)
  const shaded = structuredClone(plan.shaded)
  const producers: NonNullable<PolishState['producers']> = {}
  const received: PolishState['received'] = {}
  const shadeSkipped: Record<string, number> = {}
  for (const { id } of plan.cuts) {
    if (!previous?.received[id]) continue
    copyMotionCut(raw, previous.raw, id)
    copyMotionCut(shaded, previous.shaded, id)
    received[id] = previous.received[id]
    const producer = previous.producers?.[id] ?? previous.tool
    if (producer) producers[id] = producer
    if (previous.shadeSkipped?.[id] !== undefined) shadeSkipped[id] = previous.shadeSkipped[id]
  }
  return { plan, raw, shaded, received, shadeSkipped, producers }
}

// Fill only the new cels in the pose edit. The caller commits the returned receipt with the frames.
export function syncPolishCuts(layers: PixelDocument['layers'], previous: PolishState, plan: PolishPlan) {
  const state = reframePolish(previous, plan)
  const added = plan.cuts.filter(c => !previous.plan.cuts.some(old => old.id === c.id))
  for (const layer of layers) {
    if (layer.kind !== 'pixel' && layer.kind !== 'fx') continue
    const base = plan.shaded.layers.find(l => l.id === layer.id)
    if (base?.kind !== layer.kind) continue
    for (const { id } of added) {
      if (base.cels[id] && !layer.cels[id]) layer.cels[id] = base.cels[id]
    }
  }
  return state
}

export function recordPolish(previous: PolishState | null, plan: PolishPlan, selected: string[], raw: PixelDocument, shaded: PixelDocument, tool: PolishState['tool'], shadeSkipped: Record<string, number> = {}, producers: PolishState['producers'] = {}): PolishState {
  const state = reframePolish(previous, plan)
  state.producers ??= {}
  state.shadeSkipped = { ...state.shadeSkipped, ...shadeSkipped }
  for (const [i, cut] of plan.cuts.entries()) {
    if (!selected.includes(cut.id)) continue
    copyMotionCut(state.raw, raw, cut.id)
    copyMotionCut(state.shaded, shaded, cut.id)
    const producer = producers[cut.id] ?? tool
    if (producer) state.producers[cut.id] = producer
    state.received[cut.id] = sourceHash(plan, i, shaded)
  }
  return state
}

type Measurement = ReturnType<typeof motionResultChecks>
interface StoredCheck { hash: string; result: Measurement }

/** Cache the per-cut measurements, never the comparisons to neighbours. */
export async function measurePolish(stage: StageStore<PixelDocument>, plan: PolishPlan, doc: PixelDocument) {
  const file = join(stage.dir, 'polish-checks.json')
  const cached = await exists(file) ? await readJson(file) as StoredCheck[] : []
  let changed = false
  const checks = await Promise.all(plan.cuts.map(async (cut, i) => {
    const hash = hashJson([3, cut, plan.info, doc.width, doc.height, doc.palette, pixels(plan.raw, cut.id), pixels(doc, cut.id)])
    if (cached[i]?.hash === hash) return cached[i]
    changed = true
    const parts = await motionParts(stage.asset, doc, cut.id, plan.info)
    const base = await motionParts(stage.asset, plan.raw, cut.id, plan.info)
    const center = base.find(p => p.center || p.bone === 'pelvis')
    if (!center) throw new Error('중심을 검사할 몸통 층이 없습니다.')
    return { hash, result: motionResultChecks(parts, cut, center.image, doc.palette) }
  }))
  if (changed) await writeJsonAtomic(file, checks)
  return checks.map(c => c.result)
}
