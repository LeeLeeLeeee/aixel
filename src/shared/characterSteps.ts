import type { CharacterTasksView } from './characterTasks'
import { MANNEQUIN_STAGE } from './mannequin'
import type { MotionSummary } from './motions'
import { DIRECTIONS_STAGE, RIG_STAGES } from './rig'
import { PIXEL_CHARACTER_BASE } from './stages'

export type StepStatus = '끝' | '지금' | '필요' | '추천' | '선택' | '해당 없음'
export type StepGroup = 'drawing' | 'body' | 'motions' | 'other' | 'game'
export type StepKind = 'design' | 'features' | 'improve' | 'pixelize' | 'touch' | 'blocks' | 'joints' | 'pose'
  | 'stand' | 'motion' | 'new' | 'directions' | 'send' | 'import'

export interface CharacterStep {
  id: string
  kind: StepKind
  group: StepGroup
  name?: string
  status: StepStatus | null // ＋ 동작 is a command.
  version?: number
  stale?: boolean
  add?: boolean
  running?: boolean
  lockedWhy?: string | null
}

const [design, pixel, clean, touch] = PIXEL_CHARACTER_BASE
const [joints, parts] = RIG_STAGES

/** Same exception as startedAtTouch, including imports that later got a pose task. */
export function usesCharacterMap({ graph, stages }: CharacterTasksView): boolean {
  if (graph.kind !== 'character' || graph.method !== 'pixel' || !stages.length) return false
  const started = (id: string) => stages.some((s) => s.def.id === id && (s.draft || s.versions.length))
  return started(pixel) || !started(touch)
}

/** Graph and base motions are the renderer views of meta. Use confirmed inputs even when the draft was restarted. */
export function characterSteps(view: CharacterTasksView, motions: MotionSummary[], running: ReadonlySet<string> = new Set()): CharacterStep[] {
  const stages = new Map(view.stages.map((stage) => [stage.def.id, stage]))
  const last = (id: string) => stages.get(id)?.versions.at(-1)
  const changed = new Set<string>()
  for (const task of view.tasks) {
    if (task.versions.at(-1)?.stale) changed.add(task.representativeStageId)
  }
  for (const { def, state, versions } of view.stages) {
    const stale = versions.at(-1)?.inputs.some((ref) => changed.has(ref.stageId) || (last(ref.stageId)?.version ?? 0) > ref.version)
    if (state === 'upstream-changed' || stale) changed.add(def.id)
  }
  const steps: CharacterStep[] = []
  function stage(group: StepGroup, kind: StepKind, id: string, initial: StepStatus, numbered = true): void {
    const row = stages.get(id)
    const version = last(id)?.version
    const add = (group === 'body' || (kind === 'directions' && !!view.graph.directionSetsToAdd?.length))
      && !view.graph.stages.some((s) => s.id === id)
    const active = row?.state === 'working' || row?.state === 'review' || running.has(id) || (kind === 'blocks' && view.blocks === 'draft')
    const status = add ? '선택' : active ? '지금' : version ? '끝' : initial
    steps.push({ id: kind, kind, group, status, add, running: running.has(id), lockedWhy: row?.heldWhy ?? view.tasks.find((t) => t.representativeStageId === id)?.lockedWhy,
      version: numbered && status === '끝' ? version : undefined, stale: changed.has(id) })
  }
  stage('drawing', 'design', design, '필요', false)
  // These two steps share the design task and have no independently confirmed version.
  for (const kind of ['features', 'improve'] as const) {
    steps.push({ id: kind, kind, group: 'drawing', status: last(design) ? '끝' : '추천' })
  }
  stage('drawing', 'pixelize', pixel, '필요', false)
  stage('drawing', 'touch', touch, '필요')
  const hand = steps.at(-1)!
  hand.stale ||= changed.has(clean) || !!view.pixelUpstream
  if (running.has(clean)) {
    hand.running = true
    hand.status = '지금'
    hand.version = undefined
  }
  stage('body', 'blocks', MANNEQUIN_STAGE, '추천')
  stage('body', 'joints', joints, '추천')
  stage('body', 'pose', parts, '선택')
  const standing = motions.find((m) => m.name === '서 있기')
  if (!standing) steps.push({ id: 'stand', kind: 'stand', group: 'motions', status: '해당 없음' })
  for (const m of standing ? [standing, ...motions.filter((item) => item !== standing)] : motions) {
    const busy = running.has(m.stageId)
    const state = stages.get(m.stageId)?.state
    const status = m.version && !busy && state !== 'review' && state !== 'working' ? '끝' : '지금'
    steps.push({ id: m.stageId, group: 'motions', kind: m === standing ? 'stand' : 'motion', name: m.name,
      status, version: status === '끝' ? m.version ?? undefined : undefined, running: busy,
      stale: m.upstreamChanged || m.confirmedOnOld || changed.has(parts) })
  }
  steps.push({ id: 'new', group: 'motions', kind: 'new', status: null, running: running.has('new') })
  stage('other', 'directions', DIRECTIONS_STAGE, '선택')
  const sent = last(view.graph.exportStage ?? touch)
  steps.push({ id: 'send', group: 'game', kind: 'send', status: sent?.exported ? '끝' : '필요', version: sent?.exportVersion ?? undefined })
  steps.push({ id: 'import', group: 'game', kind: 'import', status: '필요' })
  return steps
}
