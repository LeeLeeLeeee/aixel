import type { CharacterGoal, CharacterTasksView } from './characterTasks'
import { MANNEQUIN_STAGE } from './mannequin'
import type { MotionSummary } from './motions'
import { DIRECTIONS_STAGE, partsStageDirection, RIG_STAGES } from './rig'
import { PIXEL_CHARACTER_BASE, type DesignCandidateRedraw, type StageCheck } from './stages'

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
  needsChoice?: boolean
  add?: boolean
  running?: boolean
  lockedWhy?: string | null
}

const [design, pixel, clean, touch] = PIXEL_CHARACTER_BASE
const [joints, parts] = RIG_STAGES

export function isJointModelCheck({ id }: Pick<StageCheck, 'id'>): boolean {
  return id === 'modelJoints' || id === 'modelOverlap'
}

// game-workbench/app/src/shared/motionNames.json의 idle. 방향별 동작은 원래 이름도 확인한다.
const idleNames = ['idle', '대기', '서 있기', '서있기', 'stand']
function standingName(name: string): boolean {
  const normalized = name.normalize('NFC').trim().toLowerCase()
  return normalized === '기준그림' || idleNames.includes(normalized)
}

/** 목표가 없는 옛 캐릭터는 몸 확정 판 또는 대기 외 동작의 확정 판이 있을 때만 움직임까지로 본다. */
export function characterGoal(view: CharacterTasksView, motions: MotionSummary[]): CharacterGoal {
  if (view.goal) return view.goal
  if (view.stages.some(({ def, versions }) => versions.length && [MANNEQUIN_STAGE, joints, parts].includes(def.id))) return 'move'
  const moving = motions.some(({ version, direction, name }) =>
    version && !standingName(name) && !(direction && standingName(direction.of)))
  return moving ? 'move' : 'stand'
}

/** Same exception as startedAtTouch, including imports that later got a pose task. */
export function usesCharacterMap({ graph, stages }: CharacterTasksView): boolean {
  if (graph.kind !== 'character' || graph.method !== 'pixel' || !stages.length) return false
  const started = (id: string) => stages.some((s) => s.def.id === id && (s.draft || s.versions.length))
  return started(pixel) || !started(touch)
}

export function improveStatus(record: DesignCandidateRedraw | null | undefined, skipped = false): StepStatus {
  const px = record?.pixelization
  const pixelizing = px?.running || px?.last?.state === 'ready' || px?.received
  const improving = record?.running || record?.last?.state === 'improved' || record?.last?.state === 'ready'
  return improving ? '지금' : skipped ? '선택' : record?.improved ? '끝' : pixelizing ? '선택' : '추천'
}

/** Graph and base motions are the renderer views of meta. Use confirmed inputs even when the draft was restarted. */
export function characterSteps(view: CharacterTasksView, motions: MotionSummary[], running: ReadonlySet<string> = new Set(),
  improvement: { record?: DesignCandidateRedraw; skipped?: boolean; initialStandRequired?: boolean; directionStageId?: string } = {}): CharacterStep[] {
  const stages = new Map(view.stages.map((stage) => [stage.def.id, stage]))
  const last = (id: string) => stages.get(id)?.versions.at(-1)
  const changed = new Set<string>()
  for (const task of view.tasks) {
    if (task.versions.at(-1)?.stale) changed.add(task.representativeStageId)
  }
  const staleConfirmed = new Set(view.staleConfirmedStages)
  const steps: CharacterStep[] = []
  function stage(group: StepGroup, kind: StepKind, id: string, initial: StepStatus, numbered = true): void {
    const row = stages.get(id)
    const version = last(id)?.version
    const add = (group === 'body' || (kind === 'directions' && (!!view.graph.directionSetsToAdd?.length || !!view.graph.directionSetsBlocked?.length)))
      && !view.graph.stages.some((s) => s.id === id)
    const needsChoice = row?.state === 'upstream-changed' || (kind === 'pose' && !!view.pose?.upstream?.asking)
    const changedDraft = row?.draft && (group === 'drawing' || !row.draft.matchesLatest)
    const calculated = view.pose?.status === 'review' || view.pose?.status === 'confirmed'
    const ready = !needsChoice && !running.has(id) && !row?.heldWhy && (
      kind === 'blocks' && (view.blocks === 'accepted' || calculated || view.pose?.status === 'calculate') ||
      kind === 'joints' && calculated && !row?.checks?.checks.some(({ id, ok }) => isJointModelCheck({ id }) && !ok)
    )
    const confirmed = group === 'body' && version && view.pose?.status === 'confirmed' && !running.has(id)
    const active = !ready && !confirmed && ((needsChoice && changedDraft && !(group === 'body' && version)) || row?.state === 'working' || row?.state === 'review' || running.has(id) || (kind === 'blocks' && view.blocks === 'draft'))
    const status = add ? '선택' : active ? '지금' : version || ready ? '끝' : initial
    steps.push({ id: kind, kind, group, status, add, running: running.has(id), lockedWhy: row?.heldWhy ?? view.tasks.find((t) => t.representativeStageId === id)?.lockedWhy,
      version: numbered && status === '끝' ? version : undefined, stale: group === 'body' || kind === 'directions' ? staleConfirmed.has(id) : needsChoice || changed.has(id), needsChoice })
  }
  stage('drawing', 'design', design, '필요', false)
  const { record, skipped } = improvement
  const px = record?.pixelization
  steps.push({ id: 'features', kind: 'features', group: 'drawing', status: record?.features ? '끝' : '추천' })
  steps.push({ id: 'improve', kind: 'improve', group: 'drawing', running: !!record?.running,
    status: improveStatus(record, skipped) })
  stage('drawing', 'pixelize', pixel, '필요', false)
  // 받은 시안은 손질 작업본(02-pixel)이 남아 있어도 픽셀화가 끝났다.
  const pixelStep = steps.at(-1)!
  if (px?.running || px?.last?.state === 'ready') pixelStep.status = '지금'
  else if (px?.received && !pixelStep.running) pixelStep.status = '끝'
  stage('drawing', 'touch', touch, '필요')
  const hand = steps.at(-1)!
  hand.needsChoice ||= stages.get(clean)?.state === 'upstream-changed' || !!view.pixelUpstream
  hand.stale ||= changed.has(clean) || hand.needsChoice
  if (running.has(clean)) {
    hand.running = true
    hand.status = '지금'
    hand.version = undefined
  }
  const body = characterGoal(view, motions) === 'move' ? '추천' : '선택'
  stage('body', 'blocks', MANNEQUIN_STAGE, body)
  stage('body', 'joints', joints, body)
  stage('body', 'pose', parts, '선택')
  const standing = motions.find((m) => m.name === '서 있기')
  if (!standing) steps.push({ id: 'stand', kind: 'stand', group: 'motions', status: improvement.initialStandRequired ? '필요' : '해당 없음' })
  for (const m of standing ? [standing, ...motions.filter((item) => item !== standing)] : motions) {
    const busy = running.has(m.stageId)
    const state = stages.get(m.stageId)?.state
    const needsChoice = m.upstreamChanged || state === 'upstream-changed'
    const active = busy || state === 'review' || state === 'working' || (m.draftChanged ?? (needsChoice && m.hasDraft))
    const status = m.version && !active ? '끝' : m === standing && improvement.initialStandRequired && !m.version ? '필요' : '지금'
    steps.push({ id: m.stageId, group: 'motions', kind: m === standing ? 'stand' : 'motion', name: m.name,
      status, version: status === '끝' ? m.version ?? undefined : undefined, running: busy,
      needsChoice, stale: staleConfirmed.has(m.stageId) })
  }
  steps.push({ id: 'new', group: 'motions', kind: 'new', status: null, running: running.has('new') })
  const directionStageId = improvement.directionStageId
  const directionParts = directionStageId && partsStageDirection(directionStageId) && stages.has(directionStageId)
  stage('other', 'directions', directionParts ? directionStageId : DIRECTIONS_STAGE, directionParts ? '필요' : '선택')
  const sent = last(view.graph.exportStage ?? touch)
  steps.push({ id: 'send', group: 'game', kind: 'send', status: sent?.exported ? '끝' : '필요', version: sent?.exportVersion ?? undefined })
  steps.push({ id: 'import', group: 'game', kind: 'import', status: '필요' })
  return steps
}

/** The next explicit action on a confirmed basis. An initial standing picture gates both goals. */
export function nextAfterBasis(goal: CharacterGoal, steps: readonly CharacterStep[]): string {
  if (steps.some((step) => step.kind === 'stand' && step.status === '필요')) return 'stand'
  const active = steps.find((step) => (step.group === 'body' || step.group === 'motions') && step.status === '지금')
  if (active) return active.id
  if (goal === 'stand') return 'send'
  return steps.some((step) => (step.group === 'body' || step.kind === 'motion') && (step.status === '끝' && (step.version !== undefined || step.kind === 'pose') || step.stale)) ? 'new' : 'blocks'
}
