/**
 * Words and requests the stage and library screens build from the M2 contract values. Pure functions: no DOM,
 * no window bridges, so the unit tests read them directly.
 */
import { calculatesItemPoses, RUN_TOOL_LABELS, type OverlapCell, type OverlapPick, type RunChoice, type RunTask, type RunView, type RunWorker } from '../../shared/runs'
import type { CellPoint, FrameSheet, LimbDepthWarning, RedoRequest, StageDef, StageView, UpstreamChange } from '../../shared/stages'
import { LAYERS_STAGE } from '../../shared/characterLayers'
import { josa, wordJosa, wordRo } from '../../shared/korean'
import { PROP_STATES, PROP_STATE_LABELS, WEAPON_POSES, WEAPON_POSE_LABELS } from '../../shared/kinds'
import { DIRECTION_WORDS, partsStageDirection, RIG_STAGES } from '../../shared/rig'
import { bodyPartNames } from '../../shared/bodyWords'
import { partLabel } from '../../shared/partNames'
import { isMotionStage } from '../../shared/motions'
import { SCENE_STAGES } from '../../shared/scene'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import type { CharacterTaskId, CharacterTaskVersion, CharacterTaskView } from '../../shared/characterTasks'
import type { TaskActionKind } from './stageModel'
import { resolvedCodexFailure } from '../workspace/runEndWords'

/** State word on a colour chip. The word carries the meaning; the colour only helps find it. */
export type ChipTone = 'mine' | 'work' | 'wait' | 'changed' | 'blocked'
export interface Chip {
  text: string
  tone: ChipTone
}

export const CHIP_WORDS: Record<ChipTone, string> = {
  mine: '내 차례',
  work: '작업 중',
  wait: '실행 기다림',
  changed: '앞 판 바뀜',
  blocked: '막힘'
}

const chip = (tone: ChipTone): Chip => ({ text: CHIP_WORDS[tone], tone })

export const isEnded = (run: RunView): boolean => run.state === 'done' || run.state === 'failed' || run.state === 'canceled'

export function stageRuns(stage: StageView, runs: RunView[]): RunView[] {
  return runs.filter((run) => run.target.stageId === stage.def.id && run.task.kind !== 'check' && run.task.kind !== 'motionDraft' && run.task.kind !== 'motionSketch')
    .sort((a, b) => b.number - a.number)
}

export function soleDesignCandidate(stage: StageView, locked: boolean): string | null {
  const design = stage.design
  if (locked || stage.activeRunId || stage.versions.length || design?.pickedId || design?.candidates.length !== 1) return null
  return design.candidates[0].id
}

/** The run that belongs on a stage now: going, or done with a result that waits. Newest first. */
export function stageRun(stage: StageView, runs: RunView[]): RunView | null {
  if (stage.activeRunId) {
    const active = runs.find((run) => run.runId === stage.activeRunId)
    if (active) return active
  }
  // W55b: an AI 초안 on the 모형 belongs to the motion screen, not to the 모형 stage.
  const mine = stageRuns(stage, runs)
  return mine.find((run) => !isEnded(run) || (run.state === 'done' && run.decision === 'waiting')) ?? null
}

/**
 * M12e: the newest 01 시안 request that asked two AIs (Codex and agy 둘 다): its first run, then the agy run started
 * with it. Empty when the newest request asked one AI.
 */
export function designBatch(stage: StageView, runs: RunView[]): RunView[] {
  const newest = stageRuns(stage, runs)[0]
  if (!newest) return []
  // A 둘 다 request: the first run and every run started with it or retried from it; a retried AI shows its newest run.
  const root = newest.companionOf ?? newest.runId
  const newestByTool = new Map<string, RunView>()
  for (const run of runs) {
    if (run.runId !== root && run.companionOf !== root) continue
    const tool = run.worker.type === 'cli' ? run.worker.choice.tool : run.worker.type
    const seen = newestByTool.get(tool)
    if (!seen || run.number > seen.number) newestByTool.set(tool, run)
  }
  const batch = [...newestByTool.values()].sort((a, b) => a.number - b.number)
  return batch.length > 1 ? batch : []
}

/** A later error (for instance, receiving the result) comes before the earlier cost warning. */
export function withGenerationNotice(message: string | null | undefined, notice?: string): string | undefined {
  return [message, notice].filter(Boolean).join(' / ') || undefined
}

/** Keep the stop notice independent of the failure reason, including moderation and file errors. */
export function generationMessage(run?: RunView | null): string | undefined {
  // Issue 73: a count the app could not save yet is said beside the stop notice.
  const notice = withGenerationNotice(run?.progress.generationNotice, run?.progress.generationUnsaved)
  if (!notice || !run?.failure) return notice
  return `${run.failure.reason} ${notice}`
}

/** A result-missing failure can repeat the stop message as its only detail. */
export function runFailureDetail(run: RunView): string | undefined {
  const detail = run.failure?.detail
  return detail && !run.progress.generationNotice?.endsWith(detail) ? detail : undefined
}

export function designNotice(stage: StageView, runs: RunView[]): string | undefined {
  if (!stage.def.candidates) return
  const batch = designBatch(stage, runs)
  const results = batch.length ? batch : stageRuns(stage, runs).slice(0, 1)
  return results.flatMap(run => {
    const notice = withGenerationNotice(run.progress.designNotice ?? run.progress.generationNotice, run.progress.generationUnsaved)
    if (!notice) return []
    return batch.length ? [`${workerLabel(run.worker)} · ${notice}`] : [notice]
  }).join(' / ') || undefined
}

/** The newest ended run of a stage when it ended without a result (failed or canceled), for the message line. */
export function lastStoppedRun(stage: StageView, runs: RunView[]): RunView | null {
  const newest = stageRuns(stage, runs)[0]
  if (!newest || (newest.state !== 'failed' && newest.state !== 'canceled')) return null
  if (resolvedCodexFailure(newest, stage.versions.at(-1)?.committedAt)) return null
  return newest
}

/**
 * W82: a failed run's own words. A pixel stage's failure detail reads 「결과 … · 원인 [cause] reason · 판단 … · 다음 작업 …」
 * (core/stages/runs.ts pixelFailure): its cause and reason; other failures give their reason and detail as they are.
 */
export function runFailureWords(run: RunView): { cause: string | null; reason: string } {
  const detail = run.failure?.detail ?? ''
  const parts = /원인 \[(\w+)\] (.+?) · 판단 /.exec(detail)
  if (parts) return { cause: parts[1], reason: parts[2] }
  const reason = run.failure?.reason ?? '까닭을 남기지 않았습니다.'
  return { cause: null, reason: detail ? `${reason} (${detail})` : reason }
}

export function stageWasSkipped(stage: StageView, stages: StageView[]): boolean {
  const index = stages.findIndex(({ def }) => def.id === stage.def.id)
  return stage.state === 'empty' && index >= 0 && stages.slice(index + 1).some(({ state }) => state !== 'empty')
}

export function stageChip(stage: StageView, run: RunView | null, stages: StageView[] = [], runs: RunView[] = []): Chip | null {
  if (stage.state === 'upstream-changed') return chip('changed')
  if (run?.state === 'queued') return chip('wait')
  if (run && !isEnded(run)) return chip('work')
  if (run?.state === 'done' && run.decision === 'waiting') return chip('mine')
  if (stage.state === 'working') return chip('work')
  // A kind stage before its first run fails its checks only because nothing ran yet: that is the person's turn, not 막힘.
  if (stage.state === 'review') return stage.blocked > 0 && !stage.kindPanel?.firstRun ? chip('blocked') : chip('mine')
  if (stage.state !== 'empty' || stageWasSkipped(stage, stages)) return null
  const state = (run ?? lastStoppedRun(stage, runs))?.state
  if (state === 'failed' || state === 'canceled') return chip('blocked')
  if (stage.redoWhy === null) return chip('mine')
  return null
}

export const latestVersion = (stage: StageView): number | null => stage.versions.at(-1)?.version ?? null
export const nextVersion = (stage: StageView): number => (latestVersion(stage) ?? 0) + 1

/** 로 or 으로 after a number read in Korean (삼, 육, 십/영 take 으로). */
export function ro(n: number): string {
  return [3, 6, 0].includes(Math.abs(n) % 10) ? '으로' : '로'
}

/** Second line of a stage box and of the library's stage column. */
export function stageSub(stage: StageView): string {
  const version = latestVersion(stage)
  if (stage.def.candidates && stage.design && stage.design.candidates.length > 0 && stage.state !== 'confirmed') {
    return `시안 ${stage.design.candidates.length}장`
  }
  if (stage.state === 'confirmed' && version !== null) return `${version}판 확정`
  if (stage.draft) return version === null ? '작업본 · 확정 전' : `작업본 · ${version}판 다음`
  if (version !== null) return `${version}판 확정`
  return '아직 안 함'
}

export function workerLabel(worker: RunWorker, showEffort = false): string {
  if (worker.type === 'app') return '스크립트'
  const { tool, effort } = worker.choice
  const label = RUN_TOOL_LABELS[tool]
  return showEffort && effort ? `${label} · 깊이 ${effort}` : label
}

export function workerScope(worker: RunWorker): string {
  const label = workerLabel(worker)
  if (worker.type === 'app' || worker.choice.tool === 'agy') return label
  const { account, model } = worker.choice
  // The same words as the 실행 칸: 기본 계정 and CLI 기본 모델 when nothing is picked.
  return `${label} · ${account ? `계정 ${account}` : '기본 계정'} · ${model ? `모델 ${model}` : 'CLI 기본 모델'}`
}

/** One sentence: what the person should do next on this stage, or what is going on. */
export function stageTodo(stage: StageView, run: RunView | null, labels: Map<string, string>, now?: number): string {
  const label = stage.def.label
  if (stage.state === 'upstream-changed' && stage.upstream[0]) {
    const change = stage.upstream[0]
    const input = labels.get(change.stageId) ?? change.stageId
    return `앞 판 바뀜 · ${input} ${change.used.version}판 → ${change.latest.version}판`
  }
  if (run?.state === 'queued') return run.ahead ? `실행 순서 기다림 · 앞에 ${run.ahead}개` : '실행 순서 기다림'
  if (run?.state === 'running') {
    const elapsed = now === undefined ? '' : elapsedText(run.startedAt, now)
    return [runAction(label, run), elapsed].filter(Boolean).join(' · ')
  }
  if (run?.state === 'failed' || run?.state === 'canceled') {
    const reason = run.failure?.reason ?? run.cancelReason
    return reason ? `멈춤 · ${reason}` : '멈춤'
  }
  if (run?.state === 'done' && run.decision === 'waiting') return `실행 ${run.number} 결과 확인`
  if (stage.state === 'review' && stage.kindPanel?.firstRun) return `${label}${wordJosa(label, '을', '를')} 실행하세요`
  if (stage.state === 'review' && stage.blocked > 0) return stage.confirmWhy ?? `막는 검사 ${stage.blocked}개를 고쳐 주세요`
  if (stage.state === 'review' && stage.design && stage.design.candidates.length > 0) {
    return stage.design.pickedId ? '고른 시안 확정' : '시안 선택 필요'
  }
  if (stage.state === 'review') return `${label} 결과 확인`
  if (stage.state === 'working') return '작업 중'
  if (stage.state === 'empty') return stage.redoWhy ?? (stage.def.candidates ? '시안을 요청하세요' : `${label}${wordJosa(label, '을', '를')} 실행하세요`)
  return '할 일 없음'
}

function runAction(label: string, run: RunView): string {
  if (run.stopping) return '멈추는 중'
  if (run.task.kind === 'check' || run.task.kind === 'poseNote') return '검토 중'
  if (run.task.kind === 'body') return '몸 틀 만드는 중'
  if (run.task.kind === 'motionDraft') return '동작 초안 만드는 중'
  if (run.task.kind === 'motionSketch') return '8컷 시안 그리는 중'
  if (run.task.kind === 'motionPlan') return '계획 중'
  if (run.task.kind === 'valueCandidates') return '값 후보 만드는 중'
  if (run.worker.type === 'app' && run.worker.job === 'script') return `${label} 계산 중`
  if (label === '관절') return '관절 잡는 중'
  if (label === '손질') return '그림 손질 중'
  return `${label} 그리는 중`
}

export type FilterKey = 'all' | ChipTone

export interface AssetStatus {
  /** `04 손질`, or `모두 확정`. */
  stageLabel: string
  stageSub: string
  chip: Chip | null
  text: string
  detail?: string
  /** The stage the row opens. */
  openStageId: string
}

/**
 * 3D 05 동작 stays in the library only: with the render confirmed and no motion work, the asset has nothing left to do.
 * Any motion run counts as work, a failed or canceled one too: the person goes back to 05 동작 to see why.
 */
function sceneMotionLeft(stage: StageView, stages: StageView[], runs: RunView[]): boolean {
  if (stage.def.id !== SCENE_STAGES.motion || stage.state !== 'empty') return false
  if (runs.some((run) => run.target.stageId === stage.def.id && run.task.kind !== 'check')) return false
  return stages.some(({ def, state }) => def.id === SCENE_STAGES.render && state === 'confirmed')
}

/** The library row of a staged asset: the first stage not confirmed yet is the one to work on. */
/** W60m: 「동작 2개(걷기, 공격)가 옛 기준 그림입니다」, the words for confirmed motions on an older 기준 그림. */
export function oldMotionsText(names: readonly string[]): string {
  return `동작 ${names.length}개(${names.join(', ')})가 옛 기준 그림입니다`
}

const isPartsStage = (id: string): boolean => (RIG_STAGES as readonly string[]).includes(id) || partsStageDirection(id) !== null

/**
 * `oldMotions` (W60m): confirmed motions built on an older 기준 그림; with nothing else to do they are the row's 할 일.
 * `wholeMotions` (W148): every motion is drawn whole, so 관절 and 부위 not begun are optional, as on the 단계 지도.
 */
export function assetStatus(stages: StageView[], runs: RunView[], oldMotions: readonly string[] = [], now?: number, pendingMotions: readonly string[] = [], wholeMotions = false): AssetStatus | null {
  if (stages.length === 0) return null
  const labels = new Map(stages.map((stage) => [stage.def.id, stage.def.label]))
  // The first stage not confirmed. An empty stage before one that already has work is skipped: a picture
  // brought in straight to 04 손질 has nothing in 01–03.
  const lastWorked = stages.map((stage) => stage.state !== 'empty').lastIndexOf(true)
  // W233: 레이어 not begun is a choice, never the row's 할 일.
  const open = (stage: StageView) => !stageWasSkipped(stage, stages) && !(stage.def.id === LAYERS_STAGE && stage.state === 'empty') && !(wholeMotions && stage.state === 'empty' && isPartsStage(stage.def.id)) && !sceneMotionLeft(stage, stages, runs)
  const liveRun = (stage: StageView): RunView | undefined => runs.find((run) => !isEnded(run) && run.target.stageId === stage.def.id)
  const current = stages.find((stage) => stage.state !== 'confirmed' && open(stage))
    ?? stages.find((stage) => liveRun(stage))
  if (!current) {
    const last = stages[Math.max(0, lastWorked)]
    const old = oldMotions.length > 0
    const pending = pendingMotions.map((name) => `${name} 확정 전`)
    const todo = [...pending, ...(old ? [oldMotionsText(oldMotions)] : [])]
    return { stageLabel: '모두 확정', stageSub: `${last.def.label} ${latestVersion(last) ?? 0}판`, chip: pending.length ? chip('mine') : old ? chip('changed') : null,
      text: todo.join(' · ') || '할 일 없음', openStageId: last.def.id }
  }
  const staged = stageRun(current, runs)
  const run = staged && !isEnded(staged) ? staged : liveRun(current) ?? staged ?? lastStoppedRun(current, runs)
  const opened = openStageAfter(stages, current, open)
  const todo = stageTodo(current, run, labels, now)
  return {
    stageLabel: opened.def.label, stageSub: stageSub(opened), chip: stageChip(current, run),
    text: opened === current ? todo : `${current.def.label} · ${stageSub(current)} · ${todo}`, detail: run?.progress.lastLine || undefined,
    openStageId: opened.def.id
  }
}

/**
 * M42: an earlier stage open again (a new draft in 04 손질 after 06 부위 was confirmed) does not pull a reopened asset
 * back to it. The asset opens on the stage after the last one with a confirmed 판 that still has work, else that stage;
 * the stage strip still shows the earlier stage's state.
 */
function openStageAfter(stages: StageView[], current: StageView, open: (stage: StageView) => boolean): StageView {
  const lastDone = stages.map((stage) => stage.versions.length > 0).lastIndexOf(true)
  if (lastDone <= stages.indexOf(current)) return current
  const next = stages.slice(lastDone + 1).find((stage) => stage.state !== 'confirmed' && open(stage))
  return next ?? stages[lastDone]
}

/** Counts per filter chip (모두 N · 내 차례 N …). */
export function filterCounts(rows: { status: AssetStatus | null }[]): Record<FilterKey, number> {
  const counts: Record<FilterKey, number> = { all: rows.length, mine: 0, work: 0, wait: 0, changed: 0, blocked: 0 }
  for (const row of rows) if (row.status?.chip) counts[row.status.chip.tone] += 1
  return counts
}

/** 할 일이 있는 것부터: my turn and blocked first, then changed, running, waiting, then the rest by name. */
const ORDER: Record<ChipTone, number> = { mine: 0, blocked: 1, changed: 2, work: 3, wait: 4 }
export function todoOrder(a: { name: string; status: AssetStatus | null }, b: { name: string; status: AssetStatus | null }): number {
  const ra = a.status?.chip ? ORDER[a.status.chip.tone] : 9
  const rb = b.status?.chip ? ORDER[b.status.chip.tone] : 9
  return ra - rb || a.name.localeCompare(b.name, 'ko')
}

// ── 다시 요청 ──────────────────────────────────────────────

export type RedoKind = 'reason' | 'painted' | 'cuts' | 'restart'

export interface RedoForm {
  kind: RedoKind
  reason: string
  painted: CellPoint[]
  omitReference?: boolean
  /** Edits before the first candidate are separate from a redo reason. */
  designRequest?: string
  /** 01: how many new candidates. */
  count: number
  /** Restart / first run of 02·03·04: the input stage's confirmed version, or null for the newest. */
  inputVersion: number | null
  /** 정한 컷만 다시 (06 자세, 04 프레임): the cuts to draw again, picked here or in the editor's timeline. */
  cuts: string[]
}

/** Stages whose redo can name cuts: 06 자세 (a cut per pose) and an effect's 04 프레임. */
export function takesCuts(stage: StageView): boolean {
  return stage.kindPanel?.panel === 'poses' || stage.kindPanel?.panel === 'effect-frames' || stage.kindPanel?.panel === 'states'
}

/** 06 자세 with points still empty: the plain redo marks them, and needs no reason. */
export function marksPoints(stage: StageView, form: RedoForm): boolean {
  const finish = stage.kindPanel?.finish
  return form.kind === 'reason' && finish?.kind === 'poses' && WEAPON_POSES.some((pose) => !finish.poses[pose].grip || !finish.poses[pose].tip)
}

/** 06 자세 and 06 상태: what each cut shows, in order. Empty before the poses are drawn. */
export function poseCuts(stage: StageView): { frameId: string; label: string }[] {
  const finish = stage.kindPanel?.finish
  if (finish?.kind === 'states') return PROP_STATES.flatMap((state) => finish.states[state] ? [{ frameId: finish.states[state], label: PROP_STATE_LABELS[state] }] : [])
  if (finish?.kind !== 'poses') return []
  return WEAPON_POSES.map((pose) => ({ frameId: finish.poses[pose].frameId, label: WEAPON_POSE_LABELS[pose] }))
}

/** Why the redo cannot be sent yet (shown beside the button), or null. */
/**
 * W74 fix9 리뷰 2: 처음부터 다시 replaces the draft with a new picture, and cells painted while it works cannot go into
 * it; painting (직접 칠하기, 직접 고치기) waits until its result is taken or thrown away. Other runs leave painting open:
 * what the person paints meanwhile comes back as 겹친 칸.
 */
export function paintWaitsFor(run: RunView | null): string | null {
  if (!run || run.worker.type !== 'cli' || run.task.kind !== 'redo' || run.task.redo.kind !== 'restart') return null
  if (isEnded(run) && !(run.state === 'done' && run.decision === 'waiting')) return null
  return '처음부터 다시 그리는 동안에는 직접 칠할 수 없습니다. 칠한 칸을 새 그림에 합칠 수 없어서, 결과를 받거나 버린 뒤에 칠합니다.'
}

export function redoBlock(stage: StageView, form: RedoForm, run: RunView | null): string | null {
  if (run && !isEnded(run)) return '이 단계의 실행이 끝난 뒤 다시 요청할 수 있습니다.'
  if (run?.state === 'done' && run.decision === 'waiting') return '실행 결과를 받아들이거나 버린 뒤 다시 요청할 수 있습니다.'
  if (stage.redoWhy) return stage.redoWhy
  if (form.kind === 'restart' && stage.designRequest === '' && stage.hasDesignReferences === false && !form.reason.trim()) return '요청 글을 적거나 참고할 그림을 골라 주세요.'
  if (form.kind !== 'restart' && !marksPoints(stage, form) && stage.kindPanel?.panel !== 'states' && !form.reason.trim()) return '무엇이 아쉬운지 적어야 보낼 수 있습니다.'
  if (form.kind === 'painted' && form.painted.length === 0) return '그림 위에 고칠 곳을 한 칸 이상 칠해 주세요.'
  // W74 t-dp 흠 4: a redo that goes on from the draft (not 처음부터 다시, not 시안) waits until the screen has read it.
  if (!stage.def.candidates && form.kind !== 'restart' && !stage.draft && redoTask(stage, form).kind === 'redo') return '작업본을 읽은 뒤에 보낼 수 있습니다.'
  if (form.kind === 'cuts' && form.cuts.length === 0) {
    return stage.kindPanel?.panel === 'states' ? '그릴 상태를 골라 주세요.' : stage.kindPanel?.panel === 'poses' ? '다시 그릴 자세를 하나 이상 골라 주세요.' : '편집기 타임라인에서 다시 그릴 컷을 고른 뒤 「고른 컷만 다시」를 눌러 주세요.'
  }
  const firstCut = stage.kindPanel?.firstCut
  if (form.kind === 'cuts' && firstCut && form.cuts.includes(firstCut)) return '첫 컷은 픽셀 단계에서 확정한 그림이라 다시 그리지 않습니다. 두 번째 이후 컷만 골라 주세요.'
  return null
}

/** The picked candidate is a pixel background already painted (W175): a reason mends it, one picture at a time. */
export const pickedDots = (stage: StageView): boolean => stage.design?.candidates.find(({ id }) => id === stage.design?.pickedId)?.pixel === 'drawn'

export function redoTask(stage: StageView, form: RedoForm): RunTask {
  const reason = form.reason.trim()
  // 06's point run on the drawn poses is a stage run (m6a-kinds.md 2-1); with a reason it goes as a redo, which marks
  // the points again with that reason (it never draws).
  if (marksPoints(stage, form) && !reason) return { kind: 'stage', drawPoses: true }
  const redo: RedoRequest =
    form.kind === 'reason' ? { kind: 'reason', reason }
      : form.kind === 'painted' ? { kind: 'painted', reason, cells: form.painted, ...(form.omitReference ? { omitReference: true } : {}) }
        : form.kind === 'cuts' ? { kind: 'cuts', reason, frameIds: form.cuts }
          : { kind: 'restart', reason: reason || null }
  if (stage.def.kindPanel === 'poses' && redo.kind === 'restart') return { kind: 'redo', redo, drawPoses: true }
  if (!stage.def.candidates) return { kind: 'redo', redo }
  return { kind: 'redo', redo, design: { count: form.count, fromCandidate: form.kind === 'restart' ? null : stage.design?.pickedId ?? null } }
}

/** The first run of a stage (01 candidates from the request, 02·03 from the input version). */
export function firstTask(stage: StageView, count: number, request?: string): RunTask {
  // W174: the AI draws the four poses; a restart, so an older icon version can still be picked.
  if (stage.def.kindPanel === 'poses') return { kind: 'redo', redo: { kind: 'restart', reason: null }, drawPoses: true }
  if (!stage.def.candidates) return { kind: 'stage' }
  const changed = request !== undefined && request !== stage.designRequest
  return { kind: 'stage', design: { count, ...(changed && { request }) } }
}

/** 02 and 03 run as the app's Python job; the others as a CLI. */
export function workerFor(def: StageDef, choice: RunChoice): RunWorker {
  if (def.runner === 'script') return { type: 'app', job: 'script', name: def.label }
  return { type: 'cli', choice }
}

/** Only a fresh start takes an input version: the first run of 02·03, or 처음부터 다시. */
export function takesInputVersion(stage: StageView, task: RunTask): boolean {
  if (stage.def.inputs.length === 0) return false
  if (task.kind === 'redo') return task.redo.kind === 'restart'
  return task.kind === 'stage' && (stage.def.runner === 'script' || stage.kindPanel?.panel === 'poses' && calculatesItemPoses(task))
}

/**
 * What an AI run on a kind stage changes (m6a-kinds.md 4절), or null for a picture run. 06's first run draws the four
 * poses with their points; once the draft has them, a run marks the points and leaves the picture.
 */
function finishTarget(stage: StageView, first: boolean): string | null {
  if (stage.def.runner !== 'ai') return null
  if (stage.kindPanel?.panel === 'item') return '잡는 점'
  if (stage.kindPanel?.panel !== 'poses') return null
  if (stage.kindPanel.finish?.kind !== 'poses') return '네 자세 그림과 점'
  return first ? '네 자세의 점 · 그림은 그대로' : '네 자세의 점'
}

/** 범위: … line under the redo text box. */
export function designCountText(count: number, both: boolean): string {
  return both ? `각 ${count}장, 최대 ${count * 2}장` : `${count}장`
}

export function scopeText(stage: StageView, task: RunTask, inputText: string | null, tool: string, both = false): string {
  const where = (() => {
    if (task.kind === 'check') return '읽기만 · 고치지 않음'
    if (task.kind === 'method') return inputText ? `${stage.def.label} · ${inputText}에서` : stage.def.label
    if (task.kind === 'body') return '몸 틀 작업본 · 부위 확정 판에서'
    if (task.kind === 'blocks') return '덩어리에서 관절과 부위로'
    if (task.kind === 'bodySketch') return `몸 그림 ${task.count}장 · 몸 설명에서`
    if (task.kind === 'valueCandidates') return `값 후보 ${task.count}개 · 요청 글에서`
    if (task.kind === 'motionDraft') return `동작 「${task.name}」 모형 자세 초안 · 라이브러리에 저장`
    if (task.kind === 'motionSketch') return `동작 「${task.name}」 8컷 시안 한 장`
    if (task.kind === 'face') return '표정 · 손질 확정 판에서'
    if (task.kind === 'poseNote') return '자세 검토 · 알림만 남김'
    if (task.kind === 'motionPlan') return '동작 계획 · 그림 없음'
    if (task.directions?.length) return `선택한 방향 ${task.directions.map((name) => DIRECTION_WORDS[name]).join(', ')}`
    if (stage.def.kindPanel === 'poses' && (calculatesItemPoses(task) || task.kind === 'redo' && task.redo.kind === 'restart')) {
      return `네 자세 그림과 점 · ${inputText ?? '잡는 점 확정 판'}에서`
    }
    if (stage.def.kindPanel === 'tile-motion' && (task.kind === 'stage' || task.redo.kind === 'restart')) {
      return `움직임 · ${inputText ?? '마무리 확정 판'}에서`
    }
    if (task.kind === 'stage') {
      if (stage.def.candidates) return `시안 ${designCountText(task.design?.count ?? 1, both)} · 요청 글에서`
      if (task.rig?.job === 'redraw-part') return '가려진 칸 다시 받기'
      if (task.rig) {
        const names = bodyPartNames(stage.body)
        const parts = task.rig.parts.map((id) => partLabel(id, names)).join(', ')
        const job = task.rig.job === 'draw-hidden' ? '가려진 칸 그리기' : task.rig.job === 'draw-short' ? '꺾여서 다시 그릴 부위 그리기' : '검토 지적 고치기'
        return `${parts} · ${job}`
      }
      const finish = finishTarget(stage, true)
      if (finish) return `${finish} · 지금 작업본(${inputText ?? '앞 단계 확정 판'}에서 시작)`
      return `그림 전체 · ${inputText ?? '앞 단계 확정 판'}에서`
    }
    const { redo } = task
    if (stage.def.candidates) {
      const count = designCountText(task.design?.count ?? 1, both)
      if (redo.kind === 'reason' && pickedDots(stage)) return '고른 도트 그림 고치기 · 한 장'
      return redo.kind === 'restart' ? `새 시안 ${count} · 요청 글에서` : `새 시안 ${count} · 같은 요청과 이유로`
    }
    if (redo.kind === 'painted') return `칠한 곳 ${redo.cells.length}칸 · 지금 작업본에서`
    if (redo.kind === 'cuts') {
      if (stage.kindPanel?.panel === 'states') return `${poseCuts(stage).find(({ frameId }) => frameId === redo.frameIds[0])?.label ?? '고른 상태'} 그림 한 장 · 지금 모습을 기준으로`
      return stage.kindPanel?.panel === 'poses' ? `고른 컷 ${redo.frameIds.length}장의 그림과 점 · 지금 작업본에서` : `고른 컷 ${redo.frameIds.length}장 · 지금 작업본에서`
    }
    if (redo.kind === 'restart') return `그림 전체 · ${inputText ?? '앞 단계 최신 판'}에서 새로`
    return `${finishTarget(stage, false) ?? '그림 전체'} · 지금 작업본에서`
  })()
  return `${where} · ${both ? 'Codex + agy' : tool}`
}

// ── 겹친 칸 고르기 ─────────────────────────────────────────

export const cellKey = (cell: { layerId: string; frameId: string; x: number; y: number }): string => `${cell.layerId}/${cell.frameId}/${cell.x},${cell.y}`

/** One pick per overlap, in overlap order; null while any cell is not picked yet. */
export function overlapPicks(overlaps: OverlapCell[], keep: Map<string, 'mine' | 'ai'>): OverlapPick[] | null {
  const picks: OverlapPick[] = []
  for (const cell of overlaps) {
    const choice = keep.get(cellKey(cell))
    if (!choice) return null
    picks.push({ layerId: cell.layerId, frameId: cell.frameId, x: cell.x, y: cell.y, keep: choice })
  }
  return picks
}

/** Painted area as a set of `x,y` with a square brush. */
export function brushCells(center: CellPoint, size: number, width: number, height: number): CellPoint[] {
  const start = -Math.floor((size - 1) / 2)
  const cells: CellPoint[] = []
  for (let dy = 0; dy < size; dy++) {
    for (let dx = 0; dx < size; dx++) {
      const x = center.x + start + dx
      const y = center.y + start + dy
      if (x >= 0 && y >= 0 && x < width && y < height) cells.push({ x, y })
    }
  }
  return cells
}

export function propCheckText(stage: StageView, waiting: boolean): string {
  const subject = stage.checks?.subject
  if (!subject) return waiting ? '새 결과는 받은 뒤 검사합니다' : ''
  if (subject.kind === 'version') return `검사 대상 · 확정 ${subject.version}판`
  if (subject.kind === 'ai-draft') return '검사 대상 · 실행 결과'
  return waiting ? '검사 대상 · 받기 전 작업본' : '검사 대상 · 현재 작업본'
}

export function canConfirmProp(stage: StageView, preview: string): boolean {
  return !!preview && stage.draft?.preview === preview && !stage.versions.length &&
    (stage.def.id === '02-pixel' || !stage.draft.changedCells) && !stage.upstream.length && !stage.heldWhy &&
    !stage.blocked && !stage.confirmWhy && !stage.confirmReason &&
    stage.checks?.subject.kind === 'draft' && stage.checks.documentHash === stage.draft.documentHash
}

/** What the one-click confirm passed over: a notice stops no confirm, but nobody has seen it yet. */
export function propNoticeText(stage: StageView): string | null {
  const labels = [...new Set((stage.checks?.checks ?? []).filter(({ level, ok }) => level === 'notice' && !ok).map(({ label }) => label))]
  return labels.length ? `마무리까지 확정했습니다. 알림을 확인해 주세요 · ${labels.join(', ')}` : null
}

export function lastResponseText(at: number | undefined, now: number): string {
  return at === undefined ? '' : ` · 마지막 응답 ${Math.max(0, Math.floor((now - at) / 1000))}초 전`
}

export function elapsedText(fromIso: string | null, now: number, toIso: string | null = null): string {
  if (!fromIso) return ''
  const end = toIso ? Date.parse(toIso) : now
  const seconds = Math.max(0, Math.round((end - Date.parse(fromIso)) / 1000))
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return m > 0 ? `${m}분 ${s}초` : `${s}초`
}

export function queueWaitText(ahead: number | null): string {
  return ahead ? `앞에 기다리는 실행 ${ahead}개` : '실행 순서를 기다립니다'
}

/** Top bar line: 실행 1개 도는 중 · 1개 기다림. */
export function queueText(running: number, waiting: number): string {
  if (running === 0 && waiting === 0) return '실행 없음'
  const parts = [`실행 ${running}개 도는 중`]
  if (waiting > 0) parts.push(`${waiting}개 기다림`)
  return parts.join(' · ')
}

/** 이름 (비우면 요청 글에서 지음): the request's first phrase, short. */
export function nameFromRequest(request: string): string {
  const first = request.trim().split(/[.,!?。\n]/)[0]?.trim() ?? ''
  return first.match(/^.{1,16}(?=\s|$)/u)?.[0].trimEnd() || first.split(/\s/, 1)[0]
}

/** The motion screen's line after confirming. */
export function motionConfirmedText(name: string, version: number | null): string {
  return version === null ? `${name}${wordJosa(name, '을', '를')} 확정했습니다.` : `${name} ${version}판을 확정했습니다.`
}

export { josa }

/**
 * Where a cell of cut `frameId` sits on a sheet of every cut (흠 12), or the cell as it is when the picture is one cut.
 * null: the sheet has no such cut.
 */
export function sheetCell(sheet: FrameSheet | null | undefined, frameId: string | null, cell: CellPoint): CellPoint | null {
  if (!sheet || frameId === null) return cell
  const i = sheet.frameIds.indexOf(frameId)
  if (i < 0) return null
  return { x: cell.x + i % sheet.columns * sheet.width, y: cell.y + Math.floor(i / sheet.columns) * sheet.height }
}

export function upstreamCellCount(change: UpstreamChange): string {
  return (change.frameDiff?.changedCells ?? change.changedCells.length).toLocaleString()
}

/**
 * 흠 24: what moved in the input besides cells, so a new version that changed only times does not read as no change:
 * 「프레임 시간 바뀜(컷 3: 120→110ms)」, 「컷 수 바뀜(5→6장)」; as a thing (`noun`), 「바뀐 프레임 시간(컷 3: 120→110ms)」.
 * Null when the times are the same.
 */
export function frameTimeChange(change: Pick<UpstreamChange, 'frameTimes'>, noun = false): string | null {
  const times = change.frameTimes
  if (!times) return null
  const say = (what: string, detail: string): string => noun ? `바뀐 ${what}(${detail})` : `${what} 바뀜(${detail})`
  if (times.before.length !== times.after.length) return say('컷 수', `${times.before.length}→${times.after.length}장`)
  const cuts = times.before.flatMap((ms, i) => ms === times.after[i] ? [] : [`컷 ${i + 1}: ${ms}→${times.after[i]}ms`])
  if (cuts.length === 0) return null
  return say('프레임 시간', `${cuts.slice(0, 3).join(', ')}${cuts.length > 3 ? ` 외 ${cuts.length - 3}컷` : ''}`)
}

/** The motion runs that build cuts (「할 일」 top): not a picture review, not W56a's 자세 검토 알림 run after the build. */
export const motionRuns = (runs: RunView[]): RunView[] =>
  runs.filter(({ target, task }) => isMotionStage(target.stageId) && task.kind !== 'check' && task.kind !== 'poseNote')

// ── W74 캐릭터의 세 가지 일 ────────────────────────────────

/** The task names the screen shows in place of the stage numbers. */
export const TASK_NAMES: Record<CharacterTaskId, string> = { design: '디자인 고르기', pixel: '픽셀 손질', pose: '자세 확인' }

export function taskReturnLabel(task: CharacterTaskId): string {
  const name = TASK_NAMES[task]
  return `${name}${wordRo(name)} 돌아가기`
}

export const taskLatest = (task: CharacterTaskView): CharacterTaskVersion | null => task.versions.at(-1) ?? null

/**
 * The earlier task the latest version was made from, as 「디자인 고르기 2판 기준」; null when it used none. The nearest
 * earlier task counts (자세 확인 says its 손질 판, not the 디자인 behind it: W74 2차 화면 리뷰 2).
 */
export function taskBasis(task: CharacterTaskView, tasks: readonly CharacterTaskView[]): string | null {
  const latest = taskLatest(task)
  if (!latest) return null
  for (const other of [...tasks].reverse()) {
    if (other.id === task.id) continue
    const used = latest.inputs.find(({ stageId }) => stageId === other.representativeStageId)
    if (used) return `${TASK_NAMES[other.id]} ${used.version}판 기준`
  }
  return null
}

/** Second line of a task card: what is saved, or what opens it. */
export function taskSub(task: CharacterTaskView): string {
  if (task.lockedWhy) return task.lockedWhy
  const latest = taskLatest(task)
  if (task.hasDraft) return latest ? `${latest.representative.version}판 · 작업본 있음` : '확정 전 · 작업본 있음'
  return latest ? `확정함 · ${latest.representative.version}판` : '아직 안 함'
}

/** The chip of a task card: a run in any of its stages first, then 최신 아님, then 할 일 until it is confirmed once. */
export function taskChip(task: CharacterTaskView, stages: readonly StageView[], runs: RunView[]): Chip | null {
  if (task.lockedWhy && !task.fromDesign) return null
  const run = stages.filter(({ def }) => task.stageIds.includes(def.id)).map((stage) => stageRun(stage, runs)).find((r) => r !== null) ?? null
  if (run?.state === 'queued') return chip('wait')
  if (run && !isEnded(run)) return chip('work')
  if (run?.state === 'done' && run.decision === 'waiting') return { text: '확인 필요', tone: 'mine' }
  const latest = taskLatest(task)
  if (latest?.stale) return { text: '앞의 일 바뀜 · 최신 아님', tone: 'changed' }
  if (!latest) return { text: '할 일', tone: 'mine' }
  return null
}

/** What each stage inside a task does, said before its name in 「안에 남은 기록」. */
export const INNER_STAGE_WORDS: Record<string, string> = {
  '01-design': '시안 고르기', '02-pixel': '게임 크기로 바꾸기', '03-clean': '바꿀 칸 고르기', '04-touch': '직접 칠하기',
  mannequin: '모형 맞추기', '05-joints': '관절 채우기', '06-parts': '부위 자르기'
}

export function innerStageName(stageId: string, label: string): string {
  const words = INNER_STAGE_WORDS[stageId]
  return words ? `${words} (${label})` : label
}

/**
 * W74 t-dp 흠 5: a run the person canceled is not a failure. 「지금 할 일」 keeps the next thing to do; on the person's
 * turn its chip says 「취소함」 (막힘 stays for failing checks) and its line names the run.
 */
export function canceledAction(kind: TaskActionKind, shown: { chip: Chip; text: string | null }, canceled: string | null): { chip: Chip; text: string | null } {
  if (!canceled || !(kind === 'confirm' || kind === 'todo' || kind === 'done' || kind === 'blocked')) return shown
  const line = `실행을 취소했습니다 (${canceled}). 작업본은 그대로입니다.`
  return { chip: kind === 'blocked' ? shown.chip : { text: '취소함', tone: 'wait' }, text: shown.text ? `${line} ${shown.text}` : line }
}

/**
 * Why a button waits on a run of this stage (or task). W75real-12: a run that ended with a result to take or throw away
 * is not running any more; the button waits on that answer.
 */
export function runLockWhy(going: boolean, waiting: boolean, of: '단계' | '일'): string | null {
  if (waiting) return '결과를 받거나 버린 뒤 할 수 있습니다'
  return going ? `이 ${of}의 실행이 끝난 뒤 할 수 있습니다` : null
}

/** W75real2-06: what a task's run does, said in 「지금 할 일」 with its time (like 동작 짓기's 「…중 · 2분 10초」). */
export function taskRunPhase(def: Pick<StageDef, 'id' | 'label' | 'candidates'>, run: Pick<RunView, 'state' | 'worker'>): string {
  if (run.state === 'queued') return '실행 대기 중'
  if (def.candidates) return `${def.label} 시안을 그리는 중`
  if (def.id === MANNEQUIN_STAGE) return '모형 맞추는 중'
  return run.worker.type === 'app' ? `${def.label} 스크립트가 도는 중` : `${def.label} 실행 중`
}

/** The chip, headline and line of 「지금 할 일」 for each kind (taskActionKind). The buttons come from the task body. */
export function taskActionWords(kind: TaskActionKind, c: {
  task: CharacterTaskId
  latest: number | null
  viewing: number | null
  confirmWhy: string | null
  lockedWhy: string | null
  saveError: string | null
  runWhat: string | null
  /** W75real2-06: what the run does (taskRunPhase); the title then, with runWhat moved to the line below. */
  runPhase?: string | null
  /** 리뷰 5: the question the task body asks (`asking`). */
  asking?: string | null
}): { chip: Chip; title: string; text: string | null } {
  const name = TASK_NAMES[c.task]
  switch (kind) {
    case 'old-version': return {
      chip: { text: '옛 판 보는 중', tone: 'wait' }, title: `${name} ${c.viewing}판 보는 중`,
      text: '이 판에서 다시 시작하면 지금 작업본은 기록에 보관'
    }
    case 'queued': return { chip: chip('wait'), title: c.runPhase ?? '실행 대기 중', text: c.runWhat }
    case 'running': return c.runPhase
      ? { chip: chip('work'), title: c.runPhase, text: c.runWhat }
      : { chip: chip('work'), title: c.runWhat ?? '실행 중', text: null }
    case 'clash': return {
      chip: { text: '확인 필요', tone: 'mine' }, title: '겹친 픽셀 선택 필요',
      text: '확정 전 픽셀마다 고르거나 모두 받기·버리기'
    }
    // W75real-11: 자세 확인 shows no result to take; its 「결과 보기 · 단계 화면」 opens the stage screen that does.
    case 'result': return {
      chip: { text: '확인 필요', tone: 'mine' }, title: '결과 확인',
      text: c.task === 'pose' ? '「결과 보기 · 단계 화면」에서 받기·버리기' : null
    }
    case 'asking': return { chip: { text: '확인 필요', tone: 'mine' }, title: c.asking ?? '먼저 골라 주세요', text: null }
    case 'stopped': return { chip: chip('blocked'), title: '실행 멈춤', text: c.runWhat }
    case 'save-failed': return {
      chip: chip('blocked'), title: '확정 실패',
      text: `${[c.saveError, '작업본 보관됨 · 다시 확정 가능'].filter(Boolean).join(' · ')}`
    }
    case 'upstream': return {
      chip: chip('changed'), title: '앞 판 바뀜', text: null
    }
    case 'locked': return { chip: chip('blocked'), title: c.lockedWhy ?? '아직 열 수 없습니다', text: null }
    case 'blocked': return { chip: chip('blocked'), title: '확정 전 검사 필요', text: c.confirmWhy }
    case 'confirm': return { chip: { text: '할 일', tone: 'mine' }, title: `${name} 확정`, text: null }
    case 'todo': return { chip: { text: '할 일', tone: 'mine' }, title: c.confirmWhy ?? `${name} 시작`, text: null }
    case 'done': return { chip: { text: '확정함', tone: 'wait' }, title: `${name} ${c.latest}판 확정`, text: null }
  }
}

// W100 단계 지도. 옛 단계 화면의 chip·메뉴 문구는 그대로 둔다.
export const stepGroupNames = { drawing: '그림', body: '몸', motions: '동작', other: '다른 방향', game: '게임' }
export const stepWords = {
  design: ['시안', '고른 시안이 남길 특징과 픽셀화의 원본이 된다', '시안 하나를 골라 확정'],
  features: ['남길 특징', '작게 그려도 알아볼 곳을 적는다', '남길 특징 확인'],
  improve: ['이미지 개선', '픽셀화 전에 모양과 색을 다듬는다', '개선한 그림 받기'],
  pixelize: ['픽셀화', '시안을 보고 게임 크기의 도트로 새로 그린다', '픽셀화 결과 받기'],
  touch: ['손질', '게임의 서 있는 모습이자 동작 그림의 참고 그림이 된다', '기준 그림 확정'],
  layers: ['레이어', '한 부위만 고치거나 바꿔 끼우고, 직접 그리기의 견본이 된다', '레이어를 보고 확정'],
  blocks: ['모형', '동작 그림이 몸 비율과 바닥선을 지키도록 그림에 맞춘다', '키·바닥·체형·방향 확인'],
  joints: ['관절', '동작 계획의 자세와 손 위치의 기준이 된다', '꺾이는 점을 그림에 맞추기'],
  pose: ['부위', '조각 동작, 가려진 곳 칠하기, 방향 회전에 쓴다', '몸 확인 · 합친 그림 = 기준 그림'],
  trail: ['이동 방식', '뱀처럼 길을 따라가거나 다리로 걷는 몸을 만든다', '움직임을 보고 확정'],
  stand: ['서 있기', '게임에서 가만히 있을 때 보이는 모습이다', '서 있기 그림 확정'],
  motion: ['동작', '컷마다 자세와 그림이 자연스럽게 이어지는지 본다', '계획 → 그림 → 특징 확인 → 검토 → 확정'],
  new: ['＋ 동작', '이름과 요청 글로 AI가 컷 계획을 짠다', '계획 요청'],
  directions: ['방향', '다른 방향에서 본 몸과 동작의 기준을 만든다', '방향 그림 확정'],
  send: ['보내기', '게임에서 쓸 그림과 동작을 묶는다', '묶음 보내기'],
  import: ['가져오기', '보낸 묶음을 게임에 설치한다', 'game-workbench에서 가져오기']
} as const
/** W148: a motion drawn whole from a pose starts at the pose, not at a plan. */
export const wholeMotionDone = '자세 → 그림 → 특징 확인 → 검토 → 확정'
export const goalWords = {
  title: '이 캐릭터의 목표',
  stand: { label: '서 있기만', hint: '몸 단계 선택' },
  move: { label: '움직임까지', hint: '모형 추천' },
  note: '목표는 「추천」과 「선택」만 바꾼다. 단계와 판은 그대로다.'
} as const

export const mapWords = {
  map: '단계 지도', todo: '지금 할 일', tools: '도구 값과 보기', add: '더하기', done: '끝:', blocked: '막힌 곳 보기',
  info: '캐릭터 정보', addStage: '단계 더하기', internal: '내부 단계', settings: '검사 설정',
  pixelCharacter: '캐릭터 · 픽셀', reloadGame: '게임 정보 다시 읽기', noProfile: '프로필 없음',
  sourceChanged: '프로필 또는 팔레트 변경', outlineChanged: '보낼 때 외곽선이 지난번과 다름',
  finish: '마무리 보기', stage: '단계 화면', library: '라이브러리', close: '닫기',
  undo: '되돌리기', redo: '다시 하기', beforeEdit: '편집 전', loading: '작업본 읽는 중',
  motionError: '동작을 열지 못했습니다', draftError: '작업본을 열지 못했습니다',
  wait: '기다리는 동안 다른 단계를 열어도 된다',
  stale: '앞 단계에 새 판이 있다',
  choose: '앞 단계에 새 판이 있다 · 어느 판을 쓸지 골라 주세요',
  bodyFirst: '모형을 확정하면 열림', modelFirst: '모형을 맞추면 열림', jointsFirst: '모형에서 「관절로」를 누르면 열림', touchFirst: '기준 그림을 확정하면 열림',
  absent: '손질에서 단계를 더하면 열림', stand: '이 캐릭터는 서 있기 한 컷이 필요 없다',
  import: 'game-workbench에서 「aixel에서 가져오기」를 연다', closeSend: '확인 칸 닫기',
  newMotion: (name: string) => '새 동작 · ' + name,
  removeCut: '줄일 컷을 하나 이상 빼 주세요', keepTwoCuts: '남길 컷을 두 개 이상 골라 주세요',
  standFirst: '게임에 보내려면 서 있기 그림까지 확정해야 한다', directionParts: '이 방향의 동작을 만드는 기준이 된다',
  recommend: (name: string) => '다음 추천 · ' + name,
  base: (version?: number) => '기준 그림 · ' + (version ? version + '판' : '작업본'),
  reference: '참고 시안', stop: '멈추기', stopping: '멈추는 중'
}

export const canvasWords = {
  toolbar: '그림 도구', compare: '비교', off: '끔', wipe: '밀어 보기', overlay: '겹쳐 보기',
  target: '견줄 그림', version: '판', draft: '작업본', noTarget: '없음',
  restore: '이 판으로 새 작업본', records: '안에 남은 기록', pastRuns: '지난 실행',
  beforeReview: '고치기 전', base: (version: number) => `기준 그림 ${version}판`,
  features: '특징 상자', review: '검토 표시', boundary: '부위 경계', model: '모형', joints: '관절 점',
  parts: '부위 색', hidden: '가려진 픽셀', preview: '미리 보기', game: '게임 크기',
  design: '시안', basePicture: '기준 그림', jointPreview: '모형과 손질 그림', flex: '꺾어 보기'
} as const

/** 06 부위: the near and far limbs of the 기준 그림 look swapped, or were swapped for the motions. */
export function limbSwapWords({ leg, pair, applied }: LimbDepthWarning, unconfirmed: boolean): { text: string; action: string } {
  const confirm = unconfirmed ? ' · 부위 다시 확정 필요' : ''
  if (pair) return applied ? { text: `동작에 쓸 ${pair}의 가까운 쪽과 먼 쪽을 바꿈${confirm}`, action: `${pair} 되돌리기` }
    : { text: `${pair}의 가까운 쪽과 먼 쪽이 바뀐 것 같음`, action: `${pair} 바꾸기` }
  if (!applied) return { text: leg ? '앞다리와 뒷다리가 바뀐 것 같음' : '앞팔과 뒷팔이 바뀐 것 같음', action: `앞뒤 ${leg ? '다리' : '팔'} 바꾸기` }
  return { text: `동작에 쓸 ${leg ? '앞다리와 뒷다리를' : '앞팔과 뒷팔을'} 바꿈${confirm}`, action: '되돌리기' }
}
