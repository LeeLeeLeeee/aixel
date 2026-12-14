import { RESTART_RUN_STAGES, type RigChainStage } from '../../shared/rigChain'
export { missingRequestedWeapon } from '../../shared/rigChain'
import { settingByKey } from '../../shared/checkSettings'
import type { CharacterTaskId, CharacterTasksView, CharacterTaskVersion, CharacterTaskView } from '../../shared/characterTasks'
import type { InputVersionRef, StageGraph, StageVersionRow, StageView, UpstreamChange } from '../../shared/stages'
import { cleanCellSpans, type CleanCellPositions, type CleanCellSpan, type CleanCells, type CleanCounts, type CleanupOption, type CleanupPlan, type RunResult, type RunRigSnapshot, type RunView } from '../../shared/runs'
import { DIRECTIONS_STAGE, RIG_STAGES } from '../../shared/rig'
import { MANNEQUIN_REASON_CHECKS, MANNEQUIN_STAGE } from '../../shared/mannequin'
import { PAINT_EDITOR_STAGE } from '../../shared/paintEditor'
import { SCENE_METHOD, SCENE_STAGES } from '../../shared/scene'
import { wordJosa, wordRo } from '../../shared/korean'
import { cleanAiNote } from './AiNote'
import { designBatch, elapsedText, frameTimeChange, isEnded, josa, lastStoppedRun, nextVersion, queueWaitText, stageRun, workerLabel } from './words'

// The stage screen's judgement without React: what kind of stage this is, where its runs stand, and the words and
// next step that follow. StageScreen gathers the values with hooks and draws; the order of every `if` here is the
// order the screen has always used, so the first case that holds still wins.

/** What kind of stage the screen shows, read once from the asset's graph and the stage's id. */
export interface StageTraits {
  character: boolean
  paint: boolean
  scene: boolean
  pictureSet: boolean
  /** A paint asset's 01: 시안 from the method's own request. */
  paintDesign: boolean
  /** A paint asset's 02 다듬기, opened in the 2D editor. */
  paintRefine: boolean
  pixel02: boolean
  /** A pixel character's 02, where the design's grid is probed and the picture size chosen; W58: a material's 02 (size only). */
  pixelGridStage: boolean
  touch: boolean
  directions: boolean
  joints: boolean
  /** A 직접 구성 05 the AI joints. */
  aiJoints: boolean
  /** A 05 started from the 모형: the 모형 version fitted to the picked 04 goes with the run. */
  jointsFromModel: boolean
  parts: boolean
  /** A direction's 08, cut and checked like 06. */
  directionParts: boolean
  mannequin: boolean
  sceneModel: boolean
  sceneRender: boolean
  sceneMotion: boolean
  /** 3D 04 and 05: the scene's render script runs as the app's off-screen render job. */
  sceneRenderStage: boolean
  /** The stage the game bundle is made from. */
  exportStage: boolean
}

export function stageTraits(graph: StageGraph, def: StageView['def']): StageTraits {
  const id = def.id
  const character = graph.kind === 'character'
  const paint = graph.method === 'paint'
  const scene = graph.method === SCENE_METHOD
  const pixel02 = graph.method === 'pixel' && id === '02-pixel'
  const joints = id === RIG_STAGES[0]
  return {
    character, paint, scene,
    pictureSet: graph.method === 'picture-set',
    paintDesign: paint && !!def.candidates,
    paintRefine: paint && id === PAINT_EDITOR_STAGE,
    pixel02,
    pixelGridStage: pixel02 && (character || !!graph.materialSwatch),
    touch: id === '04-touch',
    directions: id === DIRECTIONS_STAGE,
    joints,
    aiJoints: joints && !!graph.aiJoints,
    jointsFromModel: id === '05-joints' && def.inputs.includes(MANNEQUIN_STAGE),
    parts: id === RIG_STAGES[1],
    directionParts: id.startsWith('08-parts-'),
    mannequin: id === MANNEQUIN_STAGE,
    sceneModel: id === SCENE_STAGES.model,
    sceneRender: id === SCENE_STAGES.render,
    sceneMotion: id === SCENE_STAGES.motion,
    sceneRenderStage: scene && (id === SCENE_STAGES.render || id === SCENE_STAGES.motion),
    exportStage: id === (graph.exportStage ?? '04-touch')
  }
}

export function refText(ref: Pick<InputVersionRef, 'stageId' | 'version'> | null | undefined, labels: Map<string, string>): string | null {
  if (!ref) return null
  return `${labels.get(ref.stageId) ?? ref.stageId} ${ref.version}판`
}

export function isLatestDraft(stage: StageView, latest: StageVersionRow): boolean {
  return stage.draft?.matchesLatest ?? (latest.documentHash === stage.draft?.documentHash)
}

/**
 * Where the stage and its runs stand. These hold together: a check or 몸 틀 run can go (`sideRun`) while the draft is
 * confirmable, so they stay separate values, not one phase.
 */
export interface StageSituation {
  stage: StageView
  traits: StageTraits
  labels: Map<string, string>
  /** M12e: a 시안 request to Codex and agy shows both runs. */
  batch: RunView[]
  /** The run the screen follows: the first of the batch still going, else the stage's going or waiting run. */
  run: RunView | null
  going: boolean
  waiting: boolean
  scriptWaiting: boolean
  /** The newest run, when it failed or was canceled and nothing newer is going. */
  stopped: RunView | null
  /** A check or 몸 틀 run going beside the draft, not instead of it. */
  sideRun: boolean
  /** A kind stage opens with a copy of its input as the draft; the core says whether it still needs its first run. */
  firstRun: boolean
  latest: StageVersionRow | null
  next: number
  /** The draft or the picked candidate is exactly the latest version: then it is 확정, not 확정 전. */
  isLatest: boolean
  sameAsLatest: boolean
  upstream: UpstreamChange | undefined
  /** The two input versions are on screen (side by side) only while no run is going or waiting. */
  upstreamShown: boolean
  /** 게임에 보내기: the confirmed version the draft is, or the latest. */
  sendable: StageVersionRow | null
  confirmable: boolean
  /** The next stage with work left after this one (else the last), which 「다음 단계로」 opens. */
  following: StageView | null
  /** W65: names of the later stages that already have a confirmed version (a new 디자인 sends them back to be checked). */
  laterConfirmed: string[]
}

export function stageSituation(stage: StageView, graph: StageGraph, stages: StageView[], runs: RunView[], labels: Map<string, string>): StageSituation {
  const traits = stageTraits(graph, stage.def)
  const batch = stage.def.candidates ? designBatch(stage, runs) : []
  const run = batch.find((item) => !isEnded(item)) ?? stageRun(stage, runs)
  const going = run !== null && !isEnded(run)
  const waiting = run !== null && run.state === 'done' && run.decision === 'waiting'
  const latest = stage.versions.at(-1) ?? null
  const isLatest = latest !== null &&
    (stage.def.candidates ? latest.candidateId === stage.design?.pickedId : isLatestDraft(stage, latest))
  const upstream = stage.upstream.find((item) => !item.asset)
  const sendable = !traits.pictureSet && !traits.scene && latest && traits.exportStage && (isLatestDraft(stage, latest) || !stage.draft) ? latest : null
  const sideRun = going && !!run && (run.task.kind === 'body' || run.task.kind === 'check')
  const at = stages.findIndex((s) => s.def.id === stage.def.id)
  return {
    stage, traits, labels, batch, run, going, waiting,
    scriptWaiting: waiting && run.worker.type === 'app',
    stopped: run || batch.length ? null : lastStoppedRun(stage, runs),
    sideRun,
    firstRun: !!stage.kindPanel?.firstRun || (!stage.draft && stage.versions.length === 0 && !(stage.design && stage.design.candidates.length > 0)),
    latest,
    next: nextVersion(stage),
    isLatest,
    sameAsLatest: stage.state === 'confirmed' && isLatest,
    upstream,
    upstreamShown: stage.state === 'upstream-changed' && !!upstream && !going && !waiting,
    sendable,
    confirmable: !!stage.draft && !isLatest && stage.confirmWhy === null && !stage.confirmReason && !sendable && !stage.heldWhy &&
      (!going || sideRun) && !waiting && stage.state !== 'upstream-changed',
    // p2b 3: skip later stages already confirmed (손질 opened again after 모형 v1 no longer says 「다음 단계로 · 모형」).
    following: laterToDo(stages.slice(at + 1)),
    laterConfirmed: stages.slice(at + 1).filter(({ versions }) => versions.length > 0).map(({ def }) => def.label)
  }
}

/** The first later stage with work left; with every later stage confirmed, the last one (where the asset is sent). */
function laterToDo(later: StageView[]): StageView | null {
  return later.find((stage) => stage.state !== 'confirmed') ?? later.at(-1) ?? null
}

export function titleLine(s: StageSituation): string {
  const { stage, latest, next } = s
  if (stage.def.candidates) {
    const n = stage.design?.candidates.length ?? 0
    if (s.sameAsLatest && latest) return `시안 ${n}장 · 고른 시안이 ${latest.version}판으로 확정됐습니다`
    return n > 0 ? `시안 ${n}장 · 하나를 골라 확정하면 ${stage.def.label} ${next}판이 됩니다` : '아직 시안이 없습니다'
  }
  if (s.scriptWaiting) return '스크립트 결과 · 확인하고 받아들이거나 버려 주세요'
  if (s.sameAsLatest && latest) return `${latest.version}판 확정 · 작업본이 확정 판과 같습니다`
  if (stage.draft) {
    const startedFrom = stage.draft.startedFrom ?? null
    const source = refText(startedFrom, s.labels)
    // W74 wfix 6: a picture set's draft is the pictures brought in, as its version card says.
    const from = startedFrom && startedFrom.stageId === stage.def.id ? `${startedFrom.version}판에서 이어 고치는 중`
      : source ? `${source}에서 시작` : s.traits.pictureSet ? pictureSetWords(stage) : '빈 그림에서 시작'
    return `작업본 · ${from} · 확정하면 ${next}판이 됩니다`
  }
  return latest ? `${latest.version}판 확정` : '아직 결과 없음'
}

/** The line under the title: a message the screen was given, else what the runs and the input say. */
export function messageLine(s: StageSituation, message: string | null, runs: RunView[]): string {
  const { stage, run, stopped } = s
  if (message) return message
  if (run && run.state === 'queued') return `실행 ${run.number} · ${workerLabel(run.worker)} · ${queueWaitText(run.ahead)}`
  if (run && s.going) {
    if (stage.def.candidates && run.task.kind !== 'check') {
      return `실행 ${run.number} · ${workerLabel(run.worker)} · 시안을 만들고 있습니다. 끝나면 시안을 골라 확정할 수 있습니다.`
    }
    return run.worker.type === 'app'
      ? `실행 ${run.number} · ${stage.def.label} 스크립트가 돌고 있습니다. 끝나면 결과를 보고 받아들이거나 버립니다.`
      : `실행 ${run.number} · ${workerLabel(run.worker)}가 작업본의 사본(AI 작업본)에서 고치는 중입니다. AI는 이 작업본을 건드리지 않습니다. 기다리는 동안 직접 고쳐도 됩니다.`
  }
  if (run && s.waiting) {
    const note = run.message && (run.worker.type === 'app' ? run.message : cleanAiNote(run.message, s.labels))
    const multiline = note?.includes('\n')
    const noteStart = multiline ? '\n' : ' '
    const gap = multiline ? '\n\n' : ' · '
    return `실행 ${run.number} · ${workerLabel(run.worker)} · ${elapsedText(run.startedAt, 0, run.endedAt)}${note ? ` · 남긴 말:${noteStart}${note}` : ''}${gap}받아들이기 전에는 작업본이 바뀌지 않습니다.`
  }
  if (s.upstreamShown && s.upstream) {
    const c = s.upstream
    const name = s.labels.get(c.stageId) ?? c.stageId
    return `${name}에 새 ${c.latest.version}판이 생겼습니다. ${frameTimeChange(c) ? `${frameTimeChange(c)}. ` : ''}지금 ${stage.def.label}${wordJosa(stage.def.label, '은', '는')} ${name} ${c.used.version}판으로 만든 것입니다. 그대로 쓸지, ${c.latest.version}판에서 다시 시작할지 고르세요.`
  }
  if (stopped?.state === 'canceled') {
    // W66 At2-3: a script run (the app's 픽셀, 정리, 관절 …) made no AI 작업본 to throw away.
    if (stage.methodScript || stopped.worker.type === 'app') return `실행 ${stopped.number}${josa(stopped.number, '을', '를')} 취소했습니다. 작업본은 그대로입니다.`
    return `실행 ${stopped.number}${josa(stopped.number, '을', '를')} 취소했습니다 · 작업본은 그대로입니다. AI가 만들던 결과는 버리고 기록만 남겼습니다.${stopped.lateResultRefused ? ' 취소 뒤에 온 결과는 받지 않았습니다.' : ''}`
  }
  if (stopped?.state === 'failed') {
    // 3D renders fail with a fixed headline; what to do next (e.g. 「전체 렌더를 다시 실행해 주세요」) is in the detail.
    const detail = s.traits.scene && stopped.failure?.detail ? ` · ${stopped.failure.detail}` : ''
    return `실행 ${stopped.number} 실패 · ${stopped.failure?.reason ?? '까닭을 남기지 않았습니다.'}${detail}`
  }
  const lastRun = runs.find((r) => r.runId === s.latest?.runId)
  const note = lastRun?.message && (lastRun.worker.type === 'app' ? lastRun.message : cleanAiNote(lastRun.message, s.labels))
  if (lastRun && note) return `실행 ${lastRun.number} · ${workerLabel(lastRun.worker)}가 남긴 말:${note.includes('\n') ? '\n' : ' '}${note}`
  // A 3D stage has no 「다시 요청」 card, so the pixel redo reason (「새 그림을 가져와…」) is not its message.
  return stage.inputCopyWarnings?.join(' ') || (s.traits.scene ? '' : stage.redoWhy ?? '')
}

/** What 확정 does, said on the confirm card and in 「할 일」. `offWords` names the checks left off (confirmOffWords). */
export function confirmText(s: StageSituation, offWords: string): string {
  const { stage, next, traits } = s
  if (stage.def.candidates) {
    const picked = stage.design?.candidates.find((c) => c.id === stage.design?.pickedId)
    if (!picked) return '시안을 하나 고르면 확정할 수 있습니다.'
    const pickedText = `시안 ${picked.number}${josa(picked.number, '을', '를')} 확정하면 ${stage.def.label} ${next}판이 되고`
    // W66 T3-a: only another 시안 picked than the confirmed one: say that picking the confirmed one again undoes it.
    const confirmedNumber = stage.design?.candidates.find((c) => c.id === stage.versions.at(-1)?.candidateId)?.number ?? null
    const onlyPicked = designPickWords(picked.number, confirmedNumber)
    // W65: later stages already confirmed are not started again; they go back to being checked against the new 디자인.
    if (s.laterConfirmed.length > 0) {
      const later = s.laterConfirmed.join('·')
      return `${onlyPicked ? `${onlyPicked}. ` : ''}${pickedText} ${later}${wordJosa(s.laterConfirmed.at(-1)!, '은', '는')} 새 ${stage.def.label}${wordRo(stage.def.label)} 다시 확인할 차례가 됩니다. 지금 확정 판은 지우지 않습니다.`
    }
    if (onlyPicked) return `${onlyPicked}. 다른 시안은 지우지 않습니다.`
    return `${pickedText} ${traits.paint ? '다듬기를' : '픽셀 단계를'} 시작할 수 있습니다. 다른 시안은 지우지 않습니다.`
  }
  if (traits.scene) {
    const after = traits.sceneRender ? '다른 에셋을 만들 때 시작할 그림으로 고를 수 있습니다.'
      : traits.sceneMotion ? '라이브러리에 보관하며, 게임에는 보내지 않습니다.' : '다음 단계가 이 판을 이어서 씁니다.'
    return `확정하면 ${stage.def.label} ${next}판이 됩니다. ${after} AI와 스크립트는 판을 스스로 확정하지 않습니다.${offWords}`
  }
  const nextLabel = stage.def.autoNext ? s.labels.get(stage.def.autoNext) ?? stage.def.autoNext : ''
  if (stage.def.autoNext) return `확정하면 ${stage.def.label} ${next}판이 되고 ${nextLabel}${wordJosa(nextLabel, '이', '가')} 대기열에 들어갑니다.${offWords}`
  return `확정하면 ${stage.def.label} ${next}판이 됩니다. AI와 스크립트는 판을 스스로 확정하지 않습니다.${offWords}`
}

/**
 * The one thing to press now, at the top of 「할 일」 (U2: 3, 27, 30). Only a character's side shows it.
 * `primary`: the button is orange. `edit`: 「할 일」 holds 직접 고치기 (or 직접 놓기, 편집기에서 따라 칠하기).
 */
export type NextStep = { primary: boolean; edit: boolean } & (
  | { kind: 'running'; run: RunView }
  /** `plain`: the result can be taken here; blocked rig or finishing values take 「칸만 받기」 on the result card. */
  | { kind: 'review'; run: RunView; plain: boolean }
  | { kind: 'upstream' }
  /** W60l: the person chose 「다시 시작」 from a new input and nothing runs it yet. */
  | { kind: 'restart-run' }
  /** W60l: 모형, 관절 or 부위 are behind a new 손질: 「뒤 단계 이어서 다시 만들기」. */
  | { kind: 'rig-chain'; behind: RigChainStage[] }
  | { kind: 'pick-candidate' }
  | { kind: 'place-joints' }
  | { kind: 'first-run' }
  | { kind: 'render' }
  | { kind: 'underlay'; run: RunView }
  /** M50: the 모형's legs are hidden or off the picture: 「AI로 모형 맞추기」 (`problems`: the failed checks' words). */
  | { kind: 'fit-model'; problems: string[] }
  /** `justTaken`: right after 받아들이기, the to-do says where the result went (U2 6). */
  | { kind: 'confirm'; justTaken: RunView | null }
  /** `motionFirst`: 2판 2-3, the character's last stage with no confirmed motion: 「동작 만들기」 is the orange button. */
  | { kind: 'send'; version: StageVersionRow; sent: StageVersionRow['exportVersion']; motionFirst: boolean; oldMotions: readonly string[] }
  | { kind: 'confirmed'; latest: StageVersionRow; renderDone: boolean }
)

export interface NextStepInput {
  result: RunResult | null
  resultError: string | null
  /** The newest AI joints run of a 직접 구성 05. */
  jointsRun: RunView | null
  /** The render stage's set has no render yet. */
  renderEmpty: boolean
  /** The run taken as an underlay this visit. */
  underlaid: RunView | null
  /** The stage opens in the editor (직접 고치기). */
  canEdit: boolean
  /** The character has a confirmed motion; null while the motion list is read (or for other assets). */
  hasMotion?: boolean | null
  /** W60l: the rig stages behind the newest 손질 (RigChainCard.useRigChainBehind). */
  rigChain?: RigChainStage[]
  /** W60l 리뷰 5: the stage the chain is waiting on an answer for (RigChainCard.rigChainAsked). */
  rigChainAsked?: string | null
  /** W60m: confirmed motions built on an older 기준 그림 (names), read with `hasMotion`. */
  oldMotions?: readonly string[]
}

/** M50: the 모형 checks that stop confirming because the legs do not lie on the picture (the draft's, or the confirmed one's). */
export function modelLegProblems(stage: StageView): string[] {
  // M50 리뷰 2: checks the confirmed version was confirmed past with a reason are settled while the draft is that version.
  const latest = stage.versions.at(-1)
  const noted = latest && (!stage.draft || stage.draft.matchesLatest) ? latest.confirmNote?.checks ?? [] : []
  return (stage.checks?.checks ?? []).filter((c) => !c.ok && c.level === 'block' && (MANNEQUIN_REASON_CHECKS as readonly string[]).includes(c.id) && !noted.includes(c.id)).map((c) => c.text)
}

export function nextStep(s: StageSituation, input: NextStepInput): NextStep | null {
  const { stage, run, traits } = s
  if (!traits.character || stage.heldWhy || traits.pictureSet) return null
  if (run && s.going && !s.sideRun) return { kind: 'running', run, primary: false, edit: false }
  if (run && s.waiting && !stage.def.candidates) {
    const { result } = input
    const plain = !traits.scene && !traits.paintRefine && !!result && !input.resultError && !result.rig?.blocked && (result.finish?.takeable ?? true)
    return { kind: 'review', run, plain, primary: plain, edit: false }
  }
  // W60l: 손질 confirmed, or a later rig stage asking about its new input: the chain makes 모형, 관절 and 부위 again.
  const behind = input.rigChain ?? []
  // 부위 still confirmed on the old 관절 is behind too: the asset opens there, so its 「게임에 보냈습니다」 gives way to the chain.
  const behindHere = behind.includes(stage.def.id as RigChainStage)
  const chainHere = behind.length > 0 && !s.going && !s.waiting && (stage.def.id === '04-touch' ? s.sameAsLatest
    : behindHere && (stage.state === 'upstream-changed' || stage.state === 'confirmed' || (stage.def.id !== '06-parts' && !!stage.restartPending)))
  // The chain asked here and the answer is not in: the card stays, whatever the stage's state is now.
  const askedHere = behindHere && input.rigChainAsked === stage.def.id && !s.going && !s.waiting
  if (chainHere || askedHere) return { kind: 'rig-chain', behind, primary: true, edit: false }
  if (stage.state === 'upstream-changed') return { kind: 'upstream', primary: false, edit: false }
  // W60l (중 2): 「다시 시작」 chosen and its run not going (the app starts it right away on 관절 and 부위; this is the way
  // back when it could not): the to-do runs it, under the same 「실행」 as a first run.
  if (stage.restartPending && RESTART_RUN_STAGES.has(stage.def.id) && !s.going && !s.waiting) return { kind: 'restart-run', primary: true, edit: false }
  if (stage.def.candidates && stage.design?.candidates.length && !stage.design.pickedId) return { kind: 'pick-candidate', primary: false, edit: false }
  const { jointsRun } = input
  if (traits.aiJoints && stage.draft && !s.isLatest && !(jointsRun?.state === 'done' && jointsRun.decision === 'accepted')) {
    return { kind: 'place-joints', primary: true, edit: true }
  }
  if (s.firstRun && !s.going && !s.waiting && !(traits.sceneRenderStage || traits.scene || traits.paintRefine || stage.methodScript)) {
    return { kind: 'first-run', primary: true, edit: false }
  }
  if (traits.sceneRenderStage && input.renderEmpty && !s.going && !s.waiting) return { kind: 'render', primary: true, edit: false }
  if (input.underlaid && input.canEdit) return { kind: 'underlay', run: input.underlaid, primary: true, edit: true }
  const taken = traits.aiJoints ? jointsRun : run
  const legs = traits.mannequin && !s.going && !s.waiting ? modelLegProblems(stage) : []
  if (legs.length) return { kind: 'fit-model', problems: legs, primary: true, edit: input.canEdit }
  if (s.confirmable) {
    return { kind: 'confirm', justTaken: taken?.state === 'done' && taken.decision === 'accepted' ? taken : null, primary: true, edit: input.canEdit }
  }
  if (s.sendable) {
    const sent = s.sendable.exportVersion
    const motionFirst = !s.following && input.hasMotion === false
    const oldMotions = s.following ? [] : input.oldMotions ?? []
    return { kind: 'send', version: s.sendable, sent, motionFirst, oldMotions, primary: !sent || !!s.following || motionFirst || oldMotions.length > 0, edit: false }
  }
  // 끝 확인 1: a run whose result is the newest version as it is (the draft matches it, though it is 「검토」): the
  // same card as a confirmed stage, so 「할 일」 is not empty.
  if ((s.sameAsLatest || (s.isLatest && stage.state === 'review' && !s.going && !s.waiting)) && s.latest) {
    // 04 렌더: the screen's orange button is 「이 그림으로 픽셀 캐릭터 만들기」 under the picture.
    const renderDone = traits.sceneRender
    return { kind: 'confirmed', latest: s.latest, renderDone, primary: !!s.following && !renderDone, edit: false }
  }
  return null
}

/**
 * M51 (2판 리뷰): the send card's title. With no confirmed motion the orange button is 「동작 만들기」, so the title says
 * that comes first; sending stays on the card as the other button.
 */
export function sendCardTitle(sent: boolean, motionFirst: boolean): string {
  return sent ? '게임에 보냈습니다' : motionFirst ? '동작을 만들 차례입니다' : '게임에 보낼 차례입니다'
}

/**
 * W66 (U17, U19, U20, U23): what a drawn character's stage is for, what to look at before going on and where to fix
 * it, said once at the top of 「할 일」. Stages without a line here say what their next step says.
 */
const STAGE_PURPOSE: Record<string, string> = {
  '02-pixel': '앱이 디자인을 게임 크기와 게임 팔레트 색으로 줄입니다. 키와 색만 보고 넘어가면 됩니다. 칸을 직접 고치는 곳은 손질 단계입니다.',
  '03-clean': '앱이 떨어진 점과 두 겹 외곽선처럼 손볼 후보를 찾습니다. 바꿀 곳을 골라 그림을 비교한 뒤 받아들입니다. 「정리 없이 넘기기」를 누르면 최신 픽셀 판을 씁니다. 빈 틈은 다음 손질 단계에서 직접 칠할 수 있습니다.',
  '04-touch': '사람이 칸을 직접 고치는 단계입니다. 「직접 고치기」를 누릅니다.',
  [MANNEQUIN_STAGE]: '3D 모형을 그림에 겹쳐 키와 팔다리 자리를 맞춥니다. 모형의 팔다리가 그림의 팔다리 위에 있으면 확정합니다. 어긋나면 「모형 맞추기」에서 그 부위를 돌립니다.',
  [RIG_STAGES[0]]: '모형의 관절을 그림 위에 점으로 옮깁니다. 점이 어깨, 팔꿈치, 무릎처럼 굽는 곳에 있으면 확정합니다. 어긋난 점은 편집기에서 끌어 옮깁니다.',
  [RIG_STAGES[1]]: '관절을 따라 그림을 부위로 자릅니다. 색으로 칠한 조각이 제 몸 부분이면 확정합니다. 경계가 틀리면 편집기의 「칸 옮기기」로 칸을 넘깁니다.'
}

const JOINTS_CHECK = '점이 어깨, 팔꿈치, 무릎처럼 굽는 곳에 있으면 확정합니다. 어긋난 점은 편집기에서 끌어 옮깁니다.'

/** W67a 리뷰 4: with an underlay taken, 할 일 holds 「편집기에서 따라 칠하기」, not 「직접 고치기」. */
const TOUCH_UNDERLAY = '사람이 칸을 직접 고치는 단계입니다. 「편집기에서 따라 칠하기」를 눌러 밑바탕을 보며 칠합니다.'

export function stagePurpose(traits: StageTraits, stageId: string, underlay = false): string | null {
  if (!traits.character || traits.paint || traits.scene || traits.pictureSet) return null
  if (stageId === '04-touch' && underlay) return TOUCH_UNDERLAY
  // 리뷰 11: without a 모형 the joints are placed on the 손질 picture, by the app or (직접 구성 몸) by an AI or a person.
  if (stageId === RIG_STAGES[0] && !traits.jointsFromModel) {
    return `${traits.aiJoints ? 'AI나 사람이' : '앱이'} 손질 그림 위에 관절을 점으로 놓습니다. ${JOINTS_CHECK}`
  }
  return STAGE_PURPOSE[stageId] ?? null
}

function countsInCore(stageId: string): boolean {
  return (RIG_STAGES as readonly string[]).includes(stageId) || stageId.startsWith('08-parts-')
}

/** Against the input, count only the base pixels for joints and parts. The model compares the composited pictures. */
export function changedCellCount(stageId: string, compareKind: 'version' | 'input' | null, draftChanged: number | undefined, diffLength: number | undefined): number | undefined {
  if (compareKind === 'input' && draftChanged !== undefined && countsInCore(stageId)) return draftChanged
  return diffLength
}

/** W66 U20: a 관절 run's result shows the joints on both pictures, the app's script run as well as the AI's. */
export function showsJointComparison(waiting: boolean, result: Pick<RunResult, 'jointComparison'> | null, partResult: boolean): boolean {
  return waiting && !!result?.jointComparison && !partResult
}

/**
 * W66 U22: 「동작」 on a drawn character's stage line. It is always there (nothing moves when 부위 is confirmed) and on
 * once the stage the game gets has a confirmed version; before that it says which stage to confirm.
 */
export function motionButton(exportLabel: string, exportConfirmed: boolean): { label: string; why: string | null } {
  if (exportConfirmed) return { label: '동작', why: null }
  return { label: `동작 · ${exportLabel} 확정 뒤`, why: `동작은 ${exportLabel}${wordJosa(exportLabel, '을', '를')} 확정한 그림으로 만듭니다. ${exportLabel}${wordJosa(exportLabel, '을', '를')} 먼저 확정해 주세요.` }
}

type ShownJoints = Pick<RunRigSnapshot, 'bones' | 'ikEnds' | 'tips'>

/** The joints drawn over two 05 pictures look the same: no joints on either, or the same bones, ends and tips. */
function sameJoints(a: ShownJoints | null | undefined, b: ShownJoints | null | undefined): boolean {
  if (!a || !b) return !a && !b
  const key = (rig: ShownJoints): string => JSON.stringify([
    [...rig.bones].sort((x, y) => x.id.localeCompare(y.id)),
    [...rig.ikEnds].sort((x, y) => x.id.localeCompare(y.id)),
    Object.entries(rig.tips).sort(([x], [y]) => x.localeCompare(y))
  ])
  return key(a) === key(b)
}

/**
 * W66 U18: a drawn character's picture the same as the one it is compared with leaves nothing for 밀어 보기 and the rest.
 * W67a 리뷰 1: on 05 관절 the joints drawn over each picture count too, so moving a joint alone is still a difference.
 */
export function nothingToCompare(character: boolean, count: number | undefined, shownJoints: ShownJoints | null = null, comparedJoints: ShownJoints | null = null): boolean {
  return character && count === 0 && sameJoints(shownJoints, comparedJoints)
}

/**
 * W66 T2-a: 「방향 그림 더하기」 is drawn when a set can be added or a block can be lifted at the asset (a 모형 for a
 * quarter-view part character). Blocks from the game's view (옆모습 게임, a game that uses one set) are not lifted
 * here, so the row is not drawn for them.
 */
export function directionsRowShown(sets: readonly string[], blocked: readonly { why: string }[]): boolean {
  return sets.length > 0 || blocked.some(({ why }) => !/게임은 /.test(why))
}

const CLEAN_RULES: [string, string, string | null][] = [
  ['dots', '떨어진 점', 'stray'],
  ['outline', '두 겹 외곽선', 'outlineCleanup'],
  ['stairs', '계단 외곽선', 'outlineCleanup'],
  ['closed', '외곽선 틈 메움', 'outlineCleanup'],
  ['specks', '둘레와 색이 다른 칸', 'strayPixels'],
  ['fragments', '색 덩어리', 'clusters'],
  ['accents', '드문 색 되돌림', null]
]

export const CLEANUP_RULE_LABELS: Record<CleanupOption['rule'], string> = {
  dots: '떨어진 점',
  outline: '두 겹 외곽선',
  stairs: '계단 모서리',
  specks: '둘레와 색이 다른 칸',
  fragments: '색 덩어리',
  closedInside: '틈 둘레'
}

export const CLEANUP_SETTINGS = ['stray', 'outlineCleanup', 'strayPixels', 'clusters', 'nearColours']

export type CleanupFocus =
  | { kind: 'rule'; rule: CleanupOption['rule'] }
  | { kind: 'candidate'; id: string }
  | { kind: 'color'; color: string }
  | { kind: 'gap'; index: number }

export function cleanupGroups(plan: CleanupPlan) {
  return Object.entries(CLEANUP_RULE_LABELS).flatMap(([key, label]) => {
    const rule = key as CleanupOption['rule']
    const entries = plan.candidates.flatMap((candidate, i) =>
      candidate.options.some((option) => option.rule === rule) ? [{ candidate, number: i + 1 }] : [])
    return entries.length ? [{ rule, label, entries }] : []
  })
}

/** Keep adjacent horizontal spans together so each transparent gap can be inspected on its own. */
export function cleanupGaps(plan: CleanupPlan): CleanCellSpan[][] {
  const rows = new Map<number, CleanCellSpan[]>()
  const spans = cleanCellSpans(plan.manualGaps)
  for (const span of spans) {
    const row = rows.get(span.y) ?? []
    row.push(span)
    rows.set(span.y, row)
  }
  const seen = new Set<CleanCellSpan>()
  const gaps: CleanCellSpan[][] = []
  for (const span of spans) {
    if (seen.has(span)) continue
    const gap = [span]
    seen.add(span)
    for (const { x, y, width } of gap) {
      for (const row of [rows.get(y - 1) ?? [], rows.get(y + 1) ?? []]) {
        for (const neighbor of row) {
          if (neighbor.x >= x + width) break
          if (neighbor.x + neighbor.width <= x || seen.has(neighbor)) continue
          seen.add(neighbor)
          gap.push(neighbor)
        }
      }
    }
    gaps.push(gap)
  }
  return gaps
}

export interface CleanRule {
  key: string
  label: string
  count: number
  cells: CleanCellPositions[]
  setting: string | null
}

export function cleanRules(counts?: CleanCounts | null, cells?: CleanCells, candidateReview = false): CleanRule[] {
  if (!counts) return []
  return CLEAN_RULES.flatMap(([key, label, settingKey]) => {
    const closesGap = key === 'closed'
    const count = (counts[key] ?? 0) + (closesGap ? counts.closedInside ?? 0 : 0)
    if (count <= 0) return []
    const marks = [cells?.[key], closesGap ? cells?.closedInside : undefined].filter((positions): positions is CleanCellPositions => !!positions?.length)
    return [{
      key: `clean:${key}`, label: candidateReview && closesGap ? '틈 둘레' : label, count, cells: marks,
      setting: settingKey ? settingByKey(settingKey)?.label ?? null : null
    }]
  })
}

export function cleanedWords(counts: CleanCounts | null | undefined, fromDraft = false): string | null {
  if (!counts) return null
  const parts = cleanRules(counts).map(({ label, count }) => `${label} ${count}`)
  if (parts.length) return `정리가 고친 칸: ${parts.join(' · ')}`
  return `정리가 고친 칸이 없습니다. ${fromDraft ? '입력 그림' : '픽셀 판'}과 같습니다.`
}

/** Use the run that made the current cleanup draft. The runner checks its origin and hash before returning marks. */
export function acceptedCleanRun(stage: StageView, runs: RunView[]): RunView | undefined {
  if (stage.def.id !== '03-clean' || !stage.draft) return undefined
  return runs.find((run) => run.target.assetId === stage.assetId && run.target.stageId === stage.def.id &&
    run.worker.type === 'app' && run.state === 'done' && run.decision === 'accepted' &&
    (run.task.kind === 'stage' || run.task.kind === 'redo'))
}

/**
 * The newest run of a task's stages, when it ended without a result (failed or canceled). W74 wfix 11: a version of
 * the run's own stage confirmed after that run ended (made another way) leaves the failure to the records only; 리뷰 2:
 * another stage of the task confirmed meanwhile does not (손질 failed, 픽셀 원본 confirmed: 손질 is still not done).
 * A canceled run goes with a version of any of the task's stages (fix9 리뷰 4).
 */
export function taskStopped(task: Pick<CharacterTaskView, 'stageIds'>, stages: readonly StageView[], runs: RunView[]): RunView | null {
  const mine = runs.filter((run) => task.stageIds.includes(run.target.stageId) && run.task.kind !== 'check' && run.task.kind !== 'motionDraft')
    .sort((a, b) => b.number - a.number)[0]
  const stage = mine && stages.find(({ def }) => def.id === mine.target.stageId)
  const stopped = stage ? lastStoppedRun(stage, runs) : null
  if (!stage || !stopped?.endedAt) return stopped
  const ended = stopped.endedAt
  // W74 fix9 리뷰 4: a canceled run is no failure; a version of any of the task's stages after it (픽셀 손질 confirmed
  // with the 픽셀 and 정리 versions it had) clears it.
  const checked = stopped.state === 'canceled' ? stages.filter(({ def }) => task.stageIds.includes(def.id)) : [stage]
  const madeSince = checked.some(({ versions }) => versions.some(({ committedAt }) => committedAt > ended))
  return madeSince ? null : stopped
}

/**
 * W74 wfix 12: the stage whose checks a task screen shows. `focus` (a 할 일 opened on a stage's checks, 리뷰 3) when it
 * is one of the task's stages with checks. Else the representative stage when it has checks of a draft; else the first
 * of the task's stages with a draft not yet confirmed that was checked, a blocked one first (픽셀 손질 before 손질 has
 * a draft shows the 픽셀 checks its 할 일 lists, not those of the older 손질 판); else the representative stage.
 */
export function taskCheckStage(task: Pick<CharacterTaskView, 'stageIds' | 'representativeStageId'>, stages: readonly StageView[], focus?: string): StageView | null {
  const inTask = stages.filter(({ def }) => task.stageIds.includes(def.id))
  const focused = focus ? inTask.find(({ def, checks }) => def.id === focus && checks) : undefined
  if (focused) return focused
  const representative = inTask.find(({ def }) => def.id === task.representativeStageId) ?? null
  if (representative?.checks && representative.checks.subject.kind !== 'version') return representative
  const open = inTask.filter(({ draft, state, checks }) => draft && state !== 'confirmed' && checks)
  return open.find(({ blocked }) => blocked > 0) ?? open[0] ?? representative
}

/** W66 At1-8: a picture set's draft is the pictures brought in, not a drawing started blank. */
export function pictureSetWords(stage: Pick<StageView, 'pictureSetSize'>): string {
  const size = stage.pictureSetSize
  if (!size) return '가져온 그림'
  return `가져온 그림 · 방향 ${size.directions} · 컷 ${size.cuts}장`
}

/**
 * W66 T3-a: a design draft that only picked another 시안 than the confirmed one says what to do with it; picking the
 * confirmed 시안 again drops the draft (`pickInLock`). Null when there is nothing confirmed or the pick is the same.
 */
export function designPickWords(picked: number | null, confirmed: number | null): string | null {
  if (picked === null || confirmed === null || picked === confirmed) return null
  return `시안 ${picked}${josa(picked, '을', '를')} 골라 두었습니다 · 확정하거나, 그대로 두려면 확정한 시안 ${confirmed}${josa(confirmed, '을', '를')} 다시 고르세요`
}

/**
 * W66 U22, 리뷰 2: 「동작」 needs a confirmed 판 of the stage motions are made from: 부위 when the character has a part
 * rig (also one added after 손질 was confirmed), else 손질.
 */
/** The stage motions are made from: 부위 on a character with a part rig, else 손질. */
export function motionFromStage(stages: readonly Pick<StageView, 'def'>[]): string {
  return stages.some(({ def }) => def.id === RIG_STAGES[1]) ? RIG_STAGES[1] : '04-touch'
}

export function motionButtonFor(stages: readonly Pick<StageView, 'def' | 'versions'>[], labels: ReadonlyMap<string, string>): { label: string; why: string | null } {
  const from = motionFromStage(stages)
  return motionButton(labels.get(from) ?? (from === '04-touch' ? '손질' : '부위'), stages.some(({ def, versions }) => def.id === from && versions.length > 0))
}

// ── W74 캐릭터의 세 가지 일: 어느 화면으로 여는가 ─────────────────

/** The tasks the task screen shows (자세 확인 from 2차 B6p). */
export const TASK_SCREEN_TASKS: readonly CharacterTaskId[] = ['design', 'pixel', 'pose']

export function taskOfStage(tasks: readonly CharacterTaskView[], stageId: string): CharacterTaskView | null {
  return tasks.find(({ stageIds }) => stageIds.includes(stageId)) ?? null
}

/** The task screen to open for a stage, or null for the stage screen (other kinds, 과도기 graphs, directions and motions). */
export function taskScreenFor(view: Pick<CharacterTasksView, 'tasks'> | null, stageId: string): CharacterTaskId | null {
  const task = view ? taskOfStage(view.tasks, stageId) : null
  return task && TASK_SCREEN_TASKS.includes(task.id) ? task.id : null
}

/** Where a task opens: its first stage not confirmed yet (the one with work left), else the representative stage. */
export function taskEntryStage(task: CharacterTaskView, stages: readonly Pick<StageView, 'def' | 'state'>[]): string {
  const open = task.stageIds.find((id) => {
    const stage = stages.find(({ def }) => def.id === id)
    return stage !== undefined && stage.state !== 'confirmed'
  })
  return open ?? task.representativeStageId
}

/**
 * fix3: a locked 픽셀 손질 with no 픽셀 원본 (the pixel stage has no draft and no version) but a 손질 picture, as in a
 * character made from one picture: the task shows that picture and sends the person to the 손질 stage screen.
 */
export function touchOnlyPicture(
  task: Pick<CharacterTaskView, 'id' | 'lockedWhy'>, stages: readonly Pick<StageView, 'def' | 'draft' | 'versions'>[]
): { name: string; src: string | null } | null {
  if (task.id !== 'pixel' || !task.lockedWhy) return null
  const pixel = stages.find(({ def }) => def.id === '02-pixel')
  if (pixel?.draft || pixel?.versions.length) return null
  const touch = stages.find(({ def }) => def.id === '04-touch')
  if (!touch) return null
  if (touch.draft) return { name: `${touch.def.label} 작업본`, src: touch.draft.preview }
  const latest = touch.versions.at(-1)
  return latest ? { name: `${touch.def.label} ${latest.version}판`, src: latest.preview } : null
}

/** 「지금 할 일」 of a task: one card, the first of these that holds (계획 3.1). */
export type TaskActionKind =
  | 'old-version' | 'queued' | 'running' | 'clash' | 'result' | 'asking' | 'stopped' | 'save-failed' | 'upstream' | 'locked' | 'blocked' | 'confirm' | 'todo' | 'done'

export interface TaskActionInput {
  task: Pick<CharacterTaskView, 'versions' | 'lockedWhy' | 'hasDraft' | 'confirmHash' | 'fromDesign'>
  /** The representative version shown in place of the draft (옛 판 열람), or null. */
  viewing: number | null
  /** The run of the task's stages that belongs on screen now (stageRun), or null. */
  run: Pick<RunView, 'state' | 'decision'> | null
  /** The newest run of the task failed and nothing came after it (W74 t-dp 흠 5: a canceled one is not 막힘). */
  stopped: boolean
  /** A proposal (후보 적용, AI 추천, 다시 요청한 결과) overlaps cells the person painted. */
  clash: boolean
  /** The last 확정 failed and the draft stayed. */
  saveError: string | null
  /** A stage of the task asks which changed earlier version to use (앞 판 선택). */
  upstream: boolean
  /** Blocking checks fail on the draft to confirm (막힘). */
  checksBlock: boolean
  /** 리뷰 5: the task body asks a question to answer first (자세 확인's 다시 자르기 물음); it comes before an older failure. */
  asking?: boolean
}

/**
 * The task's own inputs of 「지금 할 일」. 픽셀 손질 reads its clash and 앞 판 from view.pixel; 자세 확인 reads 앞 판 from
 * view.pose.upstream (asking only) and is never 막힘: a 모형 before fitting is its first step, and a failing check is
 * passed with a reason (view.pose.confirmReason). Other tasks read their stages.
 */
export function taskActionFlags(taskId: CharacterTaskId, view: Pick<CharacterTasksView, 'pixel' | 'pixelUpstream' | 'pose'>,
  inTask: readonly Pick<StageView, 'draft' | 'blocked' | 'state'>[]): Pick<TaskActionInput, 'clash' | 'upstream' | 'checksBlock' | 'asking'> {
  if (taskId === 'pose') {
    return { clash: false, upstream: view.pose?.upstream?.asking === true, checksBlock: false, ...view.pose?.recut && !view.pose.upstream?.asking ? { asking: true } : {} }
  }
  return {
    clash: taskId === 'pixel' && !!view.pixel?.clash && !view.pixelUpstream,
    upstream: (taskId === 'pixel' && !!view.pixelUpstream) || inTask.some(({ state }) => state === 'upstream-changed'),
    checksBlock: inTask.some(({ draft, blocked, state }) => draft !== null && blocked > 0 && state !== 'confirmed')
  }
}

export function taskActionKind(i: TaskActionInput): TaskActionKind {
  const latest = i.task.versions.at(-1)?.representative.version ?? null
  if (i.viewing !== null && i.viewing !== latest) return 'old-version'
  if (i.run?.state === 'queued') return 'queued'
  if (i.run && !isEnded(i.run as RunView)) return 'running'
  if (i.clash) return 'clash'
  if (i.run?.state === 'done' && i.run.decision === 'waiting') return 'result'
  if (i.asking) return 'asking'
  if (i.stopped) return 'stopped'
  if (i.saveError) return 'save-failed'
  if (i.upstream) return 'upstream'
  // fix5: 확정한 디자인으로 픽셀 원본 만들기 is the next thing to do, not a dead end.
  if (i.task.lockedWhy) return i.task.fromDesign ? 'todo' : 'locked'
  if (i.checksBlock) return 'blocked'
  if (i.task.confirmHash) return 'confirm'
  return latest === null || i.task.hasDraft ? 'todo' : 'done'
}

/** One row of 「안에 남은 기록」: a stage inside the task as the shown version used it, or its draft. */
export interface TaskRecordRow {
  stageId: string
  /** The stage's version, or null for its draft (작업본). */
  version: number | null
  /** What it was made from: the version it started at or used, as 「정리 2판」; null for the first stage of the line. */
  from: InputVersionRef | null
  /** All saved inputs for a confirmed row, including references outside the stage's dependencies. */
  inputs: StageView['versions'][number]['inputs'] | null
  committedAt: string | null
  runId: string | null
  preview: string | null
  /** Draft only: cells changed since it started. */
  changedCells: number | null
}

/**
 * The rows under a task. `shown` is a confirmed representative version: its own stage and the inner stages it used,
 * at the versions it really used (계획 2.1, not each stage's newest). Without one, each inner stage's newest version
 * (an older asset may have confirmed 픽셀 or 정리 without 손질). `drafts`: also each stage's 작업본 that differs from its
 * newest version, after that stage's version row (리뷰 7); off while an old version is viewed.
 */
export function taskRecordRows(task: Pick<CharacterTaskView, 'stageIds' | 'representativeStageId'>, stages: readonly StageView[], shown: CharacterTaskVersion | null, drafts = true): TaskRecordRow[] {
  const rows: TaskRecordRow[] = []
  for (const stageId of task.stageIds) {
    const stage = stages.find(({ def }) => def.id === stageId)
    if (!stage) continue
    const version = shown
      ? stageId === task.representativeStageId ? shown.representative.version : shown.inputs.find((ref) => ref.stageId === stageId)?.version
      : stage.versions.at(-1)?.version
    if (version !== undefined) {
      const row = stage.versions.find((v) => v.version === version) ?? (shown && stageId === task.representativeStageId ? shown.representative : null)
      rows.push({
        stageId, version, from: row?.inputs.find((ref) => stage.def.inputs.includes(ref.stageId)) ?? null,
        inputs: row?.inputs ?? null,
        committedAt: row?.committedAt ?? null, runId: row?.runId ?? null, preview: row?.preview ?? null, changedCells: null
      })
    }
    if (!drafts || !stage.draft || (stage.versions.length && stage.draft.matchesLatest)) continue
    rows.push({
      stageId, version: null, from: stage.draft.startedFrom, inputs: null, committedAt: null, runId: null, preview: stage.draft.preview,
      changedCells: stage.draft.changedCells
    })
  }
  return rows
}

/** 「누가 · 언제」 of a confirmed row: a person confirms every version; a run says whether an AI or the app made it (리뷰 8). */
export function recordWho(row: Pick<TaskRecordRow, 'runId' | 'committedAt'>, runs: readonly RunView[], day: (iso: string) => string): string {
  const run = row.runId ? runs.find(({ runId }) => runId === row.runId) : undefined
  const made = !row.runId ? '' : !run ? '실행 결과를 받아 '
    : run.worker.type === 'app' ? '앱이 만든 것을 ' : `AI(${workerLabel(run.worker)}) 결과를 받아 `
  return `${made}사람이 확정 · ${row.committedAt ? day(row.committedAt) : '시각 없음'}`
}
