import type { CharacterGoal, CharacterTasksView } from './characterTasks'
import { LAYERS_STAGE } from './characterLayers'
import { MANNEQUIN_STAGE } from './mannequin'
import type { MotionSummary } from './motions'
import { DIRECTIONS_STAGE, directionPartsStage, mirroredMotionFrom, partsStageDirection, RIG_STAGES, type Direction } from './rig'
import { isGameMotionName } from './gameMotionNames'
import { PIXEL_CHARACTER_BASE, type DesignCandidateRedraw, type StageCheck } from './stages'

export type StepStatus = '끝' | '지금' | '필요' | '추천' | '선택' | '해당 없음'
export type StepGroup = 'drawing' | 'body' | 'motions' | 'other' | 'game'
export type StepKind = 'design' | 'features' | 'improve' | 'pixelize' | 'touch' | 'layers' | 'blocks' | 'joints' | 'pose'
  | 'stand' | 'motion' | 'new' | 'directions' | 'send' | 'import' | 'trail'

export interface CharacterStep {
  id: string
  kind: StepKind
  group: StepGroup
  name?: string
  status: StepStatus | null // ＋ 동작 is a command.
  version?: number
  stale?: boolean
  needsChoice?: boolean
  blocked?: boolean
  add?: boolean
  running?: boolean
  lockedWhy?: string | null
  /** A motion with no confirmed picture: what it still needs, said on the map in place of the status. */
  need?: '그림 받기' | '그림 필요' | '확정 필요'
  /** W148: a motion drawn whole from a pose. */
  whole?: true
}

const [design, pixel, clean, touch] = PIXEL_CHARACTER_BASE
const [joints, parts] = RIG_STAGES

export function isJointModelCheck({ id }: Pick<StageCheck, 'id'>): boolean {
  return id === 'modelJoints' || id === 'modelOverlap'
}

/** The body stages whose confirmed version makes a character without a saved goal 「움직임까지」. */
export const GOAL_BODY_STAGES: readonly string[] = [MANNEQUIN_STAGE, joints, parts]

// 대기 이름(game-workbench 목록)과 기준 그림은 서 있기만 하는 캐릭터도 가진다. 방향별 동작은 원래 이름도 확인한다.
const standingName = (name: string): boolean => name.normalize('NFC').trim() === '기준그림' || isGameMotionName(name, 'idle')

/** What the goal of a character without a saved one is read from. The screen and the bundle both read it this way. */
export interface GoalFacts {
  goal?: CharacterGoal
  bodyConfirmed: boolean
  motions: readonly { name: string; confirmed: boolean; of?: string }[]
}

/** 목표가 없는 옛 캐릭터는 몸 확정 판 또는 대기 외 동작의 확정 판이 있을 때만 움직임까지로 본다. */
export function goalOf({ goal, bodyConfirmed, motions }: GoalFacts): CharacterGoal {
  if (goal) return goal
  if (bodyConfirmed) return 'move'
  return motions.some(({ name, confirmed, of }) => confirmed && !standingName(name) && !(of !== undefined && standingName(of))) ? 'move' : 'stand'
}

export function characterGoal(view: CharacterTasksView, motions: MotionSummary[]): CharacterGoal {
  return goalOf({
    goal: view.goal,
    bodyConfirmed: view.stages.some(({ def, versions }) => versions.length && GOAL_BODY_STAGES.includes(def.id)),
    motions: [
      ...motions.map(({ name, version, direction }) => ({ name, confirmed: !!version, ...(direction && { of: direction.of }) })),
      ...(view.baseMotions ?? []).map((name) => ({ name, confirmed: true }))
    ]
  })
}

/**
 * B9: the base-direction motion the 서 있기 step reads, among those named for 대기 in the game: a confirmed one first,
 * then the first in `meta.motions` order (the order the list and the bundle keep). Direction motions are its chips.
 */
export function standingMotion<T extends { name: string; version: number | null; direction?: unknown }>(motions: readonly T[]): T | undefined {
  const named = motions.filter(({ name, direction }) => !direction && isGameMotionName(name, 'idle'))
  return named.find(({ version }) => version) ?? named[0]
}

/**
 * B9·B13: a character stands in the game once a base-direction 대기 is confirmed, or when its 기준 그림 already carries
 * one (an old motion named on it). The 지도's 서 있기 and the bundle's 「서 있기 없음」 read it alike.
 */
export function standsInGame(motions: readonly { name: string; confirmed: boolean; direction?: boolean }[], baseMotions: readonly string[]): boolean {
  return baseMotions.some((name) => isGameMotionName(name, 'idle')) ||
    motions.some(({ name, confirmed, direction }) => confirmed && !direction && isGameMotionName(name, 'idle'))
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

/** A current design handed over as the 픽셀 손질 draft, including an app conversion with no AI result. */
export function hasDesignPixelDraft(stages: CharacterTasksView['stages']): boolean {
  const designStage = stages.find(({ def }) => def.id === design)
  const picked = designStage?.design?.pickedId
  const saved = designStage?.versions.at(-1)
  const from = stages.find(({ def }) => def.id === pixel)?.draft?.startedFrom
  return !!picked && !!saved && saved.candidateId === picked && !!from && from.stageId === design && from.assetId === designStage.assetId &&
    from.version === saved.version && from.hash === saved.documentHash
}

/** Graph and base motions are the renderer views of meta. Use confirmed inputs even when the draft was restarted. */
export function characterSteps(view: CharacterTasksView, motions: MotionSummary[], running: ReadonlySet<string> = new Set(),
  improvement: { record?: DesignCandidateRedraw; skipped?: boolean; initialStandRequired?: boolean; directionStageId?: string
    resting?: boolean; receiving?: ReadonlySet<string> } = {}): CharacterStep[] {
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
    // W132: the first 모형 the app put down by itself is not work begun until the person changes or confirms it.
    const untouched = kind === 'blocks' && view.pose?.status === 'fit' && view.blocks !== 'draft' && !needsChoice && !running.has(id)
    const active = !ready && !confirmed && !untouched && ((needsChoice && changedDraft && !(group === 'body' && version)) || row?.state === 'working' || row?.state === 'review' || running.has(id) || (kind === 'blocks' && view.blocks === 'draft'))
    const status = add ? '선택' : active ? '지금' : version || ready ? '끝' : initial
    steps.push({ id: kind, kind, group, status, add, ...(row?.blocked ? { blocked: true } : {}), running: running.has(id), lockedWhy: row?.heldWhy ?? view.tasks.find((t) => t.representativeStageId === id)?.lockedWhy,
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
  const picked = stages.get(design)?.design?.pickedId
  const saved = last(design)
  if (px?.running || px?.last?.state === 'ready') pixelStep.status = '지금'
  else if ((px?.received || hasDesignPixelDraft(view.stages)) && !pixelStep.running) pixelStep.status = '끝'
  else if (pixelStep.status === '끝' && picked && saved && picked !== saved.candidateId) pixelStep.status = '필요'
  stage('drawing', 'touch', touch, '필요')
  const hand = steps.at(-1)!
  hand.needsChoice ||= stages.get(clean)?.state === 'upstream-changed' || !!view.pixelUpstream
  hand.stale ||= changed.has(clean) || hand.needsChoice
  if (running.has(clean)) {
    hand.running = true
    hand.status = '지금'
    hand.version = undefined
  }
  // W233: a choice after 손질; nothing waits for it.
  if (stages.has(LAYERS_STAGE)) stage('drawing', 'layers', LAYERS_STAGE, '선택')
  const directionModel = stages.has(DIRECTIONS_STAGE) && stages.has(MANNEQUIN_STAGE)
  const recommend = directionModel || characterGoal(view, motions) === 'move'
  stage('body', 'blocks', MANNEQUIN_STAGE, recommend ? '추천' : '선택')
  stage('body', 'joints', joints, '선택')
  stage('body', 'pose', parts, '선택')
  const standing = standingMotion(motions)
  const stands = standsInGame(motions.map(({ name, version, direction }) => ({ name, confirmed: !!version, direction: !!direction })), view.baseMotions ?? [])
  const standRequired = !!improvement.initialStandRequired && !stands
  if (!standing) steps.push({ id: 'stand', kind: 'stand', group: 'motions', ...(improvement.resting && { name: '쉬기' }),
    status: standRequired ? '필요' : stands ? '끝' : improvement.resting ? '선택' : '해당 없음' })
  for (const m of standing ? [standing, ...motions.filter((item) => item !== standing)] : motions) {
    const busy = running.has(m.stageId)
    const state = stages.get(m.stageId)?.state
    const needsChoice = m.upstreamChanged || state === 'upstream-changed'
    const receiving = !busy && improvement.receiving?.has(m.stageId)
    const active = busy || receiving || state === 'review' || state === 'working' || (m.draftChanged ?? (needsChoice && m.hasDraft))
    const status = m.version && !active ? '끝' : m === standing && standRequired && !m.version ? '필요'
      // The game plays the confirmed other side mirrored, so this side is there to draw apart, not left to do.
      : m.mirroredFrom && !busy ? '선택' : '지금'
    steps.push({ id: m.stageId, group: 'motions', kind: m === standing ? 'stand' : 'motion',
      name: improvement.resting && m === standing && m.name === '서 있기' ? '쉬기' : m.name,
      status, version: status === '끝' ? m.version ?? undefined : undefined, running: busy,
      ...(receiving ? { need: '그림 받기' as const } : m.version === null && !busy && !(m.mirroredFrom && !m.hasDraft) && { need: m.hasDraft ? '확정 필요' as const : '그림 필요' as const }),
      ...(m.whole && { whole: true as const }), needsChoice, stale: staleConfirmed.has(m.stageId) })
  }
  // B9·W132: 서 있기 is drawn from the 모형's pose, so a needed one needs the 모형. 관절 and 부위 stay optional.
  const needsModel = directionModel ? !!last(touch) : steps.some(({ kind, status }) => kind === 'stand' && status === '필요')
  if (needsModel) {
    const model = steps.find(({ kind }) => kind === 'blocks')!
    if (model.status === '추천' || model.status === '선택') model.status = '필요'
  }
  steps.push({ id: 'new', group: 'motions', kind: 'new', status: null, running: running.has('new') })
  const directionStageId = improvement.directionStageId
  const directionParts = directionStageId && partsStageDirection(directionStageId) && stages.has(directionStageId)
  stage('other', 'directions', directionParts ? directionStageId : DIRECTIONS_STAGE, directionParts && partsWanted(view, motions) ? '필요' : '선택')
  const sent = last(view.graph.exportStage ?? touch)
  steps.push({ id: 'send', group: 'game', kind: 'send', status: sent?.exported ? '끝' : '필요', version: sent?.exportVersion ?? undefined })
  steps.push({ id: 'import', group: 'game', kind: 'import', status: '필요' })
  return steps
}

/**
 * Whether a direction's 부위 are still something to make: only for a character with 부위 of its own (W132), and not once
 * it has motions that are all drawn whole from a pose (W148).
 */
export function partsWanted(view: Pick<CharacterTasksView, 'stages'>, motions: readonly MotionSummary[]): boolean {
  return !!view.stages.find(({ def }) => def.id === parts)?.versions.length && !(motions.length > 0 && motions.every(({ whole }) => whole))
}

/** The next explicit action on a confirmed basis. An initial standing picture gates both goals. */
export function nextAfterBasis(goal: CharacterGoal, steps: readonly CharacterStep[]): string {
  if (steps.some((step) => step.kind === 'stand' && step.status === '필요')) return 'stand'
  const active = steps.find((step) => (step.group === 'body' || step.group === 'motions') && step.status === '지금')
  if (active) return active.id
  if (goal === 'stand') return 'send'
  return steps.some((step) => (step.group === 'body' || step.kind === 'motion') && (step.status === '끝' && (step.version !== undefined || step.kind === 'pose') || step.stale)) ? 'new' : 'blocks'
}

/**
 * A direction with no confirmed motion of its own, which the game mirrors from a confirmed motion of the other side: its
 * 부위 are not left to make. A 대기 does not count: the side's other motions are still to make.
 */
export function sideMirrored(base: Direction, direction: Direction, motions: readonly MotionSummary[]): boolean {
  const has = (side: Direction): boolean => motions.some(({ name, version, direction: of }) =>
    version !== null && !standingName(of?.of ?? name) && (of?.dir ?? base) === side)
  return !has(direction) && !!mirroredMotionFrom(direction, has)
}

/**
 * The next action once the direction pictures (or one direction's 부위) are confirmed; `send` only when nothing is left.
 * `motions` includes the direction motions: a side the game mirrors from a confirmed motion needs no 부위 of its own.
 * W132: a character without 부위 is drawn whole in every direction, so none are left to make.
 */
export function nextAfterDirections(goal: CharacterGoal, steps: readonly CharacterStep[], view: CharacterTasksView, motions: readonly MotionSummary[]): string {
  const next = nextAfterBasis(goal, steps)
  if (goal === 'stand' || next === 'stand' || steps.some(({ id, group }) => id === next && group === 'body')) return next
  const stages = new Map(view.stages.map((stage) => [stage.def.id, stage]))
  const drawn = stages.get(DIRECTIONS_STAGE)?.versions.at(-1)?.directionPictures ?? []
  const base = drawn.find(({ kind }) => kind === 'base')?.direction
  const directionParts = !partsWanted(view, motions) ? undefined : drawn.filter(({ kind, direction }) => kind === 'drawn' && !(base && sideMirrored(base, direction, motions))).map(({ direction }) => directionPartsStage(direction))
    .find((id) => stages.get(id)?.versions.length === 0)
  if (directionParts) return directionParts
  const moves = steps.some(({ kind, status }) => kind === 'motion' && status === '끝') || view.baseMotions?.some((name) => !standingName(name))
  return next === 'new' && moves ? 'send' : next
}
