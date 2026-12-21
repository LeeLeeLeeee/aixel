import type { EditorStart } from '../../editor/editorEntry'
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { POSE_CUT_CANCELLED, type CharacterTaskTarget, type CharacterTaskView, type CharacterTasksView, type PosePrepareRequest, type PoseHiddenPart, type PoseRecutAsk, type PoseRecutDecision, type PoseTaskView } from '../../../shared/characterTasks'
import { MANNEQUIN_STAGE } from '../../../shared/mannequin'
import { type RunRigSnapshot, type RunView } from '../../../shared/runs'
import type { PartEditCounts, PartGuide, StageBody, StageView } from '../../../shared/stages'
import { fitScale, useImageSize } from '../../common/images'
import { useRunChoice } from '../../common/RunChoice'
import { GuideProblemPixels } from '../../common/GuideProblemPixels'
import { JointOverlay } from '../JointOverlay'
import { MarkBox, type Backdrop, type Mark } from '../Picture'
import { HiddenCells, hiddenLine, JointNames, partAt, PartHighlight, partNameShift, pointerPick, PoseParts, posePointerGuides } from './PoseParts'
import { AiFitCard, calculateWithInitialModel, PoseFirst, PoseViews, prepareModelDraft, sendAiFit, type PoseRecutKind, type PoseUpstreamChoice, type PoseView } from './PoseFirst'
export type { PoseRecutKind, PoseUpstreamChoice } from './PoseFirst'
import { TaskCompareBar, TaskPicture, useTaskDiff, type useTaskCompare } from './TaskCompare'
import { runLockWhy } from '../words'
import { partLabel } from '../../../core/methods/pixel/rigNames'
import { bodyPartNames } from '../../../shared/bodyWords'
import { chainLabel } from '../../../shared/partNames'
import type { GuideGroup, GuideProblem, GuideShape, PartGuides } from '../../../shared/partGuides'
import './pose.css'
import { BROKEN_PARTS_CHECK, PART_REACH_CHECK } from '../../../shared/rig'

const TOUCH = '04-touch'
const JOINTS = '05-joints'
const PARTS = '06-parts'
/** The picture box the layers are fitted into (시안 Pose: 448px of a 520px stage). */
const BOX = { width: 480, height: 480 }

export interface PoseGuideReturn {
  root: string
  assetId: string
  consume: () => boolean
}

export const PoseGuideReturnContext = createContext<PoseGuideReturn | null>(null)

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export interface PoseStages {
  touch?: StageView
  model?: StageView
  joints?: StageView
  parts?: StageView
}

export function poseStages(stages: readonly StageView[]): PoseStages {
  const find = (id: string): StageView | undefined => stages.find(({ def }) => def.id === id)
  return { touch: find(TOUCH), model: find(MANNEQUIN_STAGE), joints: find(JOINTS), parts: find(PARTS) }
}

const made = (stage: StageView | undefined): boolean => !!stage && (stage.draft !== null || stage.versions.length > 0)

/**
 * 앞 판 변경 (시안 PoseStale, 계획 2.4), from view.pose.upstream: the 손질 version 자세 확인 used and the newest one, and
 * whether the three choices are still asked (「이전 판 그대로」 answered keeps 최신 아님 without asking again).
 */
export interface PoseStale {
  used: number | null
  now: number | null
  asking: boolean
  /** The answer goes back with this (preparePose upstream). */
  sourceHash: string
}

/** The answer to 앞 판 바뀜 (preparePose upstream), or null when the pose is not behind. */
export function upstreamRequest(stale: PoseStale | null, choice: PoseUpstreamChoice): PosePrepareRequest | null {
  return stale ? { kind: 'upstream', choice, sourceHash: stale.sourceHash } : null
}

type PoseStepsAt = 'fit' | 'fitting' | 'joints' | 'parts' | 'look' | 'done'

/** Where the screen stands, from view.pose (A6b). `fitting`: an AI fit of the 모형 is running. */
export function poseNow(s: PoseStages, pose: PoseTaskView, fitting: boolean): {
  first: boolean
  at: PoseStepsAt
  stale: PoseStale | null
  recut: PoseRecutAsk | null
  confirmReason: PoseTaskView['confirmReason']
} {
  const up = pose.upstream
  const stale: PoseStale | null = up ? { used: up.used.version, now: up.latest.version, sourceHash: up.sourceHash, asking: up.asking } : null
  const at: PoseStepsAt = pose.status === 'fit' ? fitting ? 'fitting' : 'fit'
    : pose.status === 'calculate' ? made(s.joints) ? 'parts' : 'joints'
      : pose.status === 'review' ? 'look' : 'done'
  return { first: pose.status === 'fit' && !up?.asking, at, stale, recut: pose.recut, confirmReason: pose.confirmReason }
}

/**
 * A new cut opens a draft and preserves any confirmed pose.
 */
export function cutRuleText(edited: boolean, partsBlock: boolean, confirmed = false): string {
  if (confirmed) {
    return edited
      ? '확정한 판 유지 · 「새로 자르기」는 가려진 칠이나 못 옮긴 편집을 버림'
      : '확정한 판 유지 · 새 작업본에서 자름'
  }
  const lost = edited
    ? ' · 옮길 수 있는 경계·관절 점 유지 · 가려진 칠과 옮기지 못한 편집은 버리기 전 확인'
    : ''
  const why = partsBlock ? ' · 부위 검사에 걸림' : ''
  return `옛 규칙으로 자름${why}${lost}`
}

/** W75real2-03: under the 다시 자르기 line, the reason line is for what is left after cutting again. */
export function poseReasonLine(reason: { text: string }, cutRule: boolean): string {
  return cutRule ? `다시 잘라도 남으면: ${poseReasonText(reason)}` : poseReasonText(reason)
}

/** No pose view only on an asset without 자세 확인; the screen then shows its first step. */
const NO_POSE: PoseTaskView = { status: 'fit', recut: null, upstream: null, confirmReason: null }

/** A stage's blocking checks that fail on its draft (the task screen lists only the 부위 checks). */
function blockingRows(stage: StageView | undefined) {
  if (!stage?.draft || stage.state === 'confirmed') return []
  return (stage.checks?.checks ?? []).filter(({ ok, level }) => !ok && level === 'block')
}

function blockingChecks(stage: StageView | undefined): string[] {
  return blockingRows(stage).map(({ text, label }) => text.replace(/\.$/, '') || label)
}

/** What keeps 자세 확인 from being confirmed, by stage (모형, 관절, 부위), or null: said in 「지금 할 일」. */
export function poseBlocks(s: PoseStages): string | null {
  const named = ([['모형', s.model], ['관절', s.joints], ['부위', s.parts]] as const)
    .flatMap(([name, stage]) => blockingChecks(stage).map((text) => `${name} 검사 · ${text}`))
  return named.length ? named.join(' / ') : null
}

/**
 * 「지금 할 일」's line when checks block 확정, and whether its 「다시 검사」 is offered. W75real-10: a row only waiting for
 * 다시 검사 (a result just taken) is cleared by the check card's 「다시 검사」, run on `recheckStageId`, not by the editor.
 */
export function poseBlockText(s: PoseStages, recheckStageId: string | null): { text: string; recheck: boolean } {
  const blocks = poseBlocks(s) ?? ''
  const rows = ([s.model, s.joints, s.parts] as const).map((stage) => ({ stage, rows: blockingRows(stage) }))
  const waits = (row: { amount?: string }) => row.amount === '다시 검사 필요'
  const recheck = rows.some(({ stage, rows }) => stage?.def.id === recheckStageId && rows.some(waits))
  const fixes = rows.some(({ rows }) => rows.some((row) => !waits(row)))
  const fix = blockingRows(s.model).length ? '모형 다시 맞추기' : '편집기에서 관절·부위 고치기'
  const again = '작업본이 바뀜'
  return { text: [blocks, recheck ? again : null, fixes || !recheck ? fix : null].filter(Boolean).join(' · '), recheck }
}

/**
 * 2차 화면 리뷰 9: 자세 확인 calls the manual fit 「모형 다시 맞추기」.
 */
export function poseReasonText(reason: { text: string }): string {
  return reason.text.replace('「모형 맞추기」로', '「모형 다시 맞추기」로')
}

/** 리뷰 4: a comparison replaces the layered picture, so the views over it are off while it is on. */
const COMPARING_WHY = '비교 중'

/** What 「처음부터 다시」 loses, said before it starts again (계획 2.4). */
export function freshLoses(s: PoseStages, guideLoss?: string | null): string[] {
  const lost: string[] = []
  if (s.model?.model?.lastEdit) lost.push(`모형 맞춤(${s.model.model.lastEdit})`)
  const counts = partCounts(s.parts)
  if (counts?.points) lost.push(`옮긴 관절 점 ${counts.points}개`)
  if (counts?.moved) lost.push(`옮긴 부위 경계 ${counts.moved}픽셀`)
  if (counts?.hidden) lost.push(`칠한 가려진 픽셀 ${counts.hidden}픽셀`)
  if (guideLoss) lost.push(guideLoss)
  return lost
}

function partCounts(parts: StageView | undefined): PartEditCounts | null {
  if (!parts?.partEdits) return null
  const latest = parts.versions.at(-1)?.version
  return parts.partEdits.draft ?? (latest ? parts.partEdits.versions[latest] ?? null : null)
}

/** 「그림에 안 보이는 변경」: edits a 0-cell picture difference does not show (계획 3.4 3). */
export function unseenEdits(counts: PartEditCounts | null): string {
  if (!counts) return '그림에 안 보이는 변경 · 부위 준비 전'
  const rows = [
    counts.hidden ? `가려진 픽셀 ${counts.hidden}픽셀 칠함` : null,
    counts.points ? `관절 점 ${counts.points}개 옮김` : null,
    counts.moved ? `부위 경계 ${counts.moved}픽셀 옮김` : null
  ].filter(Boolean)
  return `그림에 안 보이는 변경: ${rows.length ? rows.join(', ') : '없음'}`
}

/**
 * The line under the picture (시안 Pose): the picture difference even with the comparison off (「다른 픽셀 0개」), and
 * beside it the edits it cannot show. `before` null: no pair to compare yet.
 */
export function poseCompareLine(mode: ReturnType<typeof useTaskCompare>['mode'], before: string | null, after: string, diff: number | null, counts: PartEditCounts | null): string {
  if (before === null) return unseenEdits(counts)
  const amount = diff === null ? '그림 차이 세는 중' : `그림 차이: 다른 픽셀 ${diff.toLocaleString()}개`
  const line = `비교: ${before} ↔ ${after}${mode === null ? ' · 지금 꺼짐' : ''} · ${amount}`
  return `${line} · ${unseenEdits(counts)}`
}

/**
 * C1 다시 자르기 전 물음 (view.pose.recut): `choice` — painted hidden cells would change, so keep, cut afresh or
 * cancel; `conflict` — some edits could not be moved, so the previous parts and the new cut are compared.
 */
function conflictLosses(ask: Extract<PoseRecutAsk, { kind: 'conflict' }>) {
  return {
    hidden: ask.unkept === null ? '칠한 가려진 픽셀을 견주지 못함' : ask.unkept ? `가려진 픽셀 ${ask.unkept}개` : null,
    points: ask.unkeptPoints ? `관절 점 ${ask.unkeptPoints}개` : null,
    boundary: ask.unkeptMoves ? `경계 ${ask.unkeptMoves}픽셀` : null,
    fx: ask.unkeptFx ? `이펙트 부위 ${ask.unkeptFx}개` : null
  }
}

const RECUT_DIFF_LEGEND = '다른 픽셀 = 새로 자르면 부위가 바뀌는 곳'
const HIDDEN_PAINT_DISCARDED = '앞서 고른 가려진 칠 버리기 적용 · 옮길 수 있는 나머지 편집 유지'

export function recutWords(ask: PoseRecutAsk): { title: string; text: string; buttons: { kind: PoseRecutKind; label: string }[] } {
  if (ask.kind === 'choice' && ask.hidden === null) {
    return {
      title: '처음 자른 부위를 찾지 못함',
      text: '잃을 수 있는 편집 · 부위 경계, 붙는 점과 도는 점, 가려진 칠',
      buttons: [{ kind: 'cancel', label: '취소' }, { kind: 'fresh', label: '새로 자르기' }]
    }
  }
  if (ask.kind === 'choice') {
    return {
      title: `칠한 가려진 픽셀 ${ask.hidden}개`,
      text: '같은 부위에서 계속 가려진 칠 유지 · 옮기지 못한 픽셀은 멈춰서 비교',
      buttons: [{ kind: 'keep', label: '유지하며 자르기' }, { kind: 'fresh', label: '새로 자르기 · 가려진 칠 버림' }, { kind: 'cancel', label: '취소' }]
    }
  }
  const { hidden, points, boundary, fx } = conflictLosses(ask)
  const rows = [hidden, points, boundary && `부위 ${boundary}`, fx && `${fx}(새 팔레트에 없는 색)`].filter(Boolean)
  const onlyLoss = [hidden, points, boundary, fx].filter(Boolean)
  const discarded = ask.unkept !== null && onlyLoss.length === 1 ? onlyLoss[0] : '옮기지 못한 편집'
  const carry = ask.discardHidden ? HIDDEN_PAINT_DISCARDED : '옮길 수 있는 편집 유지'
  return {
    title: '옮기지 못한 편집',
    text: `${rows.join(', ')} · ${RECUT_DIFF_LEGEND} · ${carry}`,
    buttons: [{ kind: 'cancel', label: '취소 · 직전 결과 유지' }, { kind: 'fresh', label: `새로 자르기 · ${discarded} 버림` }]
  }
}

/** W74 wfix 13: the answers to the 다시 자르기 물음 stand in 「지금 할 일」, the first one orange. */
export function RecutButtons({ ask, busy, onDecide }: { ask: PoseRecutAsk; busy: boolean; onDecide: (kind: PoseRecutKind) => void }): React.JSX.Element {
  return (
    <>
      {recutWords(ask).buttons.map(({ kind, label }, i) => (
        <button key={kind} type="button" className={i === 0 ? 'btn btn-primary' : 'btn'} disabled={busy} onClick={() => onDecide(kind)}>{label}</button>
      ))}
    </>
  )
}

/** The question explained under 「지금 할 일」; its answers are the buttons there (RecutButtons). */
export function PoseRecutCard({ ask }: { ask: PoseRecutAsk }): React.JSX.Element {
  const words = recutWords(ask)
  return (
    <section className="card pose-recut" aria-label="다시 자르기 전 물음">
      <h2>{words.title}</h2>
      <p className="hint">{words.text}</p>
    </section>
  )
}

/**
 * W76hover: the mouse over the picture. The part whose seen cell is under it (partAt) is lit as its chip lights it,
 * and its name sits beside the mouse over the picture, so nothing moves when it comes and goes. A click picks it, as its
 * chip does; the picture has no other click. Over a joint dot the dot's own name shows instead, and a click there picks
 * nothing. A new picture (parts cut again) drops what was found on the old one.
 */
export interface PosePartPointer {
  picture: string
  guides: readonly PartGuide[]
  name: (id: string) => string
  onHover: (id: string | null) => void
  onPick: (id: string) => void
}

function guideName(group: GuideGroup, body: StageBody | null | undefined): string {
  const names = bodyPartNames(body)
  return names?.[group.id] ?? chainLabel(group.id, group.parts.map((id) => partLabel(id, names)))
}

function guideShape(shape: GuideShape, key: number): React.JSX.Element {
  if (shape.kind === 'circle') return <circle key={key} cx={shape.center.x} cy={shape.center.y} r={shape.radius} />
  if (shape.kind === 'rect') return <rect key={key} x={shape.center.x - shape.width / 2} y={shape.center.y - shape.height / 2}
    width={shape.width} height={shape.height} />
  const dx = shape.to.x - shape.from.x
  const dy = shape.to.y - shape.from.y
  const radius = shape.thickness / 2
  return <rect key={key} x={shape.from.x - radius} y={shape.from.y - radius} width={Math.hypot(dx, dy) + shape.thickness}
    height={shape.thickness} rx={radius} transform={`rotate(${Math.atan2(dy, dx) * 180 / Math.PI} ${shape.from.x} ${shape.from.y})`} />
}

function PoseGuideOverlay({ guides, on, problems, part, width, height }: {
  guides?: PartGuides
  on: boolean
  problems: readonly GuideProblem[]
  part: string | null
  width: number
  height: number
}): React.JSX.Element {
  const empty = new Set(problems.filter(({ kind }) => kind === 'empty-group').map(({ group }) => group))
  const cells = problems.flatMap(({ cells }) => cells)
  return (
    <svg className="pose-guide-overlay" viewBox={`-0.5 -0.5 ${width} ${height}`} aria-hidden="true">
      {guides?.groups.filter(({ id }) => on || empty.has(id)).map(({ id, parts, shapes }) => (
        <g key={id} className={empty.has(id) ? 'pose-guide-problem' : part && parts.includes(part) ? 'pose-guide-focus' : undefined}>
          <g className="pose-guide-outline">{shapes.map(guideShape)}</g>
          <g className="pose-guide-line">{shapes.map(guideShape)}</g>
        </g>
      ))}
      <GuideProblemPixels cells={cells} />
    </svg>
  )
}

export function guideCutPicture(parts: StageView | undefined) {
  return parts?.draft ?? parts?.versions.at(-1)
}

interface GuideInk {
  visible: number
  hidden: number
}

export function guideInk(parts: StageView | undefined, pose: PoseTaskView | null, groups: readonly GuideGroup[]): Map<string, GuideInk> {
  return new Map(groups.map(({ id, parts: members }) => {
    const visible = parts?.partGuide?.filter((part) => members.includes(part.id)).flatMap(({ spans }) => spans) ?? []
    const hidden = pose?.hiddenParts?.filter((part) => members.includes(part.id)).flatMap(({ spans }) => spans.filter((span) => span.painted)) ?? []
    return [id, {
      visible: visible.reduce((sum, { width }) => sum + width, 0),
      hidden: hidden.reduce((sum, { width }) => sum + width, 0)
    }]
  }))
}

export interface GuideComparison {
  hash: string
  previous: string | null
  counts: Map<string, GuideInk>
}

export function guideResult(source: CharacterTasksView, result: CharacterTasksView): GuideComparison | null {
  const pose = result.pose
  if (!pose || pose.recut || pose.guidesChanged || pose.guideStatus === '멈춤' || pose.guideStatus === '자르지 못함') return null
  const before = poseStages(source.stages).parts
  const after = guideCutPicture(poseStages(result.stages).parts)
  if (!after?.documentHash) return null
  return { hash: after.documentHash, previous: guideCutPicture(before)?.preview ?? null,
    counts: guideInk(before, source.pose, source.pose?.guides?.groups ?? []) }
}

export function guidePair(conflict: Extract<PoseRecutAsk, { kind: 'conflict' }> | null, applied: GuideComparison | null,
  touchPreview: string | null, pose: PoseTaskView | null, partPicture: ReturnType<typeof guideCutPicture>) {
  const before = conflict ? { name: '지금 부위 색', src: conflict.previousPreview }
    : applied?.previous ? { name: '자르기 전 부위 색', src: applied.previous } : { name: '손질 그림', src: touchPreview }
  // 리뷰 10: the 부위 stage's previews (draft and versions) are the part-colour picture, not the parts put together, so
  // the 손질 그림 is compared with view.pose.partsPreview (the draft's merged picture, else the confirmed version's). A
  // recut conflict compares the two cuts in their part colours (W75real2-02), where a cell changing part shows.
  const after = conflict ? { name: '새로 자른 부위 색', src: conflict.cutPreview }
    : applied?.previous ? { name: '자른 뒤 부위 색', src: partPicture?.preview ?? null } : { name: '부위를 합친 그림', src: pose?.partsPreview ?? null }
  return { before, after }
}

export function guideStopLines(pose: PoseTaskView, body?: StageBody | null): string[] {
  if (!pose.guideProblems?.length) return ['멈춤']
  return pose.guideProblems.map(problem => {
    if (problem.kind === 'no-owner') return `멈춤 · 받을 부위 없는 픽셀 ${problem.cells.length}`
    const group = pose.guides?.groups.find(({ id }) => id === problem.group)
    return `멈춤 · ${group ? guideName(group, body) : '부위'} 울타리 · 비어 있음`
  })
}

export function guideQuestionLines(ask: PoseRecutAsk): string[] {
  const words = recutWords(ask)
  if (ask.kind !== 'conflict') return [words.title, words.text]
  const { hidden, points, fx } = conflictLosses(ask)
  const losses = [hidden, points, fx && `${fx}(새 팔레트에 없는 색)`].filter(Boolean)
  return [
    ask.unkeptMoves ? `옮긴 경계 ${ask.unkeptMoves}픽셀을 가져올 수 없습니다` : words.title,
    ...losses.map(loss => `옮기지 못한 편집 · ${loss}`),
    RECUT_DIFF_LEGEND,
    ask.discardHidden ? HIDDEN_PAINT_DISCARDED : '옮길 수 있는 편집 유지'
  ]
}

export function PoseGuideList({ pose, body, locked, previous, ink, selected, onSelect }: {
  selected?: string
  onSelect?: (group: string) => void
  pose: PoseTaskView
  body: StageBody | null | undefined
  locked: boolean
  previous: Map<string, GuideInk> | undefined
  ink: Map<string, GuideInk>
}): React.JSX.Element {
  const groups = pose.guides?.groups ?? []
  return (
    <section className="card pose-guide-list" aria-label="울타리 목록">
      <h2>울타리 <span className="hint">· {groups.length}개</span></h2>
      {groups.length > 0 ? <ul>
        {groups.map((group) => {
          const count = pose.guideCounts?.find(({ id }) => id === group.id)
          const before = previous?.get(group.id)
          const after = ink.get(group.id)
          return (
            <li key={group.id}>
              {onSelect ? <button type="button" className="ws-btn" aria-pressed={selected === group.id}
                onClick={() => onSelect(group.id)}>{guideName(group, body)}</button> : <strong>{guideName(group, body)}</strong>}
              <span>도형 {group.shapes.length}</span>
              {locked && count ? <><span>빠질 픽셀 {count.losingPixels}</span><span>가려진 범위 {count.hiddenArea}</span></> : null}
              {!locked ? <>
                <span>보이는 픽셀 {before ? `${before.visible} → ` : ''}{after?.visible ?? 0}</span>
                <span>가려진 픽셀 {before ? `${before.hidden} → ` : ''}{after?.hidden ?? 0}</span>
              </> : null}
              {pose.guideJoints?.some(({ group: id }) => id === group.id) ? <span className="hint-warn">관절 밖</span> : null}
            </li>
          )
        })}
      </ul> : null}
    </section>
  )
}

/** The picture with its four views on top; the layers keep one place and one size. */
export function PoseLayers({ touch, guide, parts, rig, views, label, mark = null, focus = null, hidden = null, colors = {}, marks = [], backdrop = 'dark', body = null, pointer = null, fences, fenceOn = false, fenceProblems = [] }: {
  touch: string | null
  guide: string | null
  parts: string | null
  rig: RunRigSnapshot | null
  views: Record<PoseView, boolean>
  label: string
  /** W74 C3: the hovered or picked part's cells, lit on the picture. */
  mark?: PartGuide | null
  /** Its joint, drawn big. */
  focus?: string | null
  /** 리뷰 11: the hidden cells to draw (the 「가려진 픽셀」 view on), with the part colours. */
  hidden?: PoseHiddenPart[] | null
  colors?: Record<string, string>
  /** 리뷰 6: the picked check row's cells, as the task picture marks them. */
  marks?: Mark[]
  /** 리뷰 5: the background picked under the picture. */
  backdrop?: Backdrop
  /** W75plans-3: the body plan, for the names of the joint dots. */
  body?: StageBody | null
  /** W76hover: the parts found under the mouse. */
  pointer?: PosePartPointer | null
  fences?: PartGuides
  fenceOn?: boolean
  fenceProblems?: readonly GuideProblem[]
}): React.JSX.Element {
  const size = useImageSize(touch)
  const scale = size ? fitScale(size, BOX) : 1
  const box = size ? { width: size.width * scale, height: size.height * scale } : BOX
  const [under, setUnder] = useState<{ id: string; picture: string; left: number; top: number; width: number; height: number; onDot: boolean } | null>(null)
  // A comparison put in the picture's place while the mouse is on a part: the part is not left lit behind it.
  const lit = useRef<PosePartPointer['onHover'] | null>(null)
  lit.current = under ? pointer?.onHover ?? null : null
  useEffect(() => () => lit.current?.(null), [])
  // A new parts picture drops the old hover. Asset reloads can return fresh guides for the same picture.
  const pictureNow = pointer?.picture
  useEffect(() => {
    if (!under || under.picture === pictureNow) return
    pointer?.onHover(null)
    setUnder(null)
  }, [pictureNow])
  // The cell under the mouse, from the stack's own box on screen, so it holds at any scale the picture is drawn.
  const at = (e: React.PointerEvent<HTMLDivElement> | React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const left = e.clientX - r.left
    const top = e.clientY - r.top
    const cell = size ? { x: Math.floor((left * size.width) / r.width), y: Math.floor((top * size.height) / r.height) } : { x: -1, y: -1 }
    const onDot = e.target instanceof Element && e.target.closest('.pose-joint-hit') !== null
    return { cell, left, top, width: r.width, height: r.height, onDot }
  }
  const move = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!pointer) return
    const { cell, ...place } = at(e)
    const id = partAt(pointer.guides, cell.x, cell.y)
    // 리뷰: said on every move over a part, so a light cleared elsewhere (a chip losing focus) comes back.
    if (id) pointer.onHover(id)
    else if (under) pointer.onHover(null)
    setUnder(id ? { id, picture: pointer.picture, ...place } : null)
  }
  const leave = (): void => {
    if (under) pointer?.onHover(null)
    setUnder(null)
  }
  const click = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (!pointer) return
    const { cell, onDot } = at(e)
    const id = pointerPick(under, pointer, cell, onDot)
    if (!id) return
    pointer.onPick(id)
    // 리뷰: the chip that had focus clears the light as the click takes it; the part under the mouse stays lit.
    pointer.onHover(id)
  }
  const shown = under && under.picture === pictureNow ? under : null
  const hooks = pointer ? { onPointerMove: move, onPointerLeave: leave, onClick: click } : {}
  return (
    <div className={`task-picture pose-picture pose-bg-${backdrop}`}>
      <div className={shown ? 'pose-stack pose-stack-on-part' : 'pose-stack'} style={box} {...hooks}>
        {touch ? <img className="pose-layer" src={touch} alt="손질 그림" /> : null}
        {/* W75real-13: the 모형 is greyed (pose.css) so its own part colours are not read as the 부위 colours of the dots,
            and lies under the 부위 colours, which stay clear; where it leaves the picture it still shows. */}
        {guide ? <img className="pose-layer pose-model" src={guide} alt="그림 위에 겹친 모형" hidden={!views.model} /> : null}
        {parts ? <img className="pose-layer pose-parts" src={parts} alt="부위마다 다른 색으로 칠한 그림" hidden={!views.parts} /> : null}
        {hidden && size ? <HiddenCells parts={hidden} colors={colors} width={size.width} height={size.height} scale={scale} /> : null}
        {mark && size ? <PartHighlight guide={mark} width={size.width} height={size.height} scale={scale} /> : null}
        {size && ((fences && fenceOn) || fenceProblems.length > 0) ? <PoseGuideOverlay guides={fences} on={fenceOn}
          problems={fenceProblems} part={focus} width={size.width} height={size.height} /> : null}
        {rig && views.joints && size ? <JointOverlay rig={rig} moved={new Set()} side="after" scale={scale} focus={focus} /> : null}
        {rig && views.joints && size ? <JointNames rig={rig} body={body} scale={scale} /> : null}
        {size ? marks.map((m) => <MarkBox key={m.key} mark={m} size={size} scale={scale} />) : null}
        {pointer && shown && !shown.onDot ? (
          <span className="pose-part-name" aria-hidden="true"
            style={{ left: shown.left, top: shown.top, transform: partNameShift(shown.left, shown.top, shown.width, shown.height) }}>{pointer.name(shown.id)}</span>
        ) : null}
      </div>
      <span className="pose-label">{label}</span>
    </div>
  )
}

/**
 * 자세 확인 (시안 PoseFirst, Pose, PoseStale): 모형 → 관절 → 부위 in one picture, confirmed once. Before a model is
 * fitted it is PoseFirst; behind a newer 손질 its 「지금 할 일」 offers the three choices of 계획 2.4.
 */
export function PoseTask(p: {
  root: string
  assetId: string
  method: string
  task: CharacterTaskView
  view: CharacterTasksView
  run: RunView | null
  compare: ReturnType<typeof useTaskCompare>
  busy: boolean
  setBusy: (busy: boolean) => void
  setMessage: (text: string | null) => void
  setFailed: (text: string | null) => void
  reload: () => void
  onEditor: (stageId: string, method: string, note?: string, start?: EditorStart) => void
  onClassic?: (stageId: string) => void
  /** 리뷰 7: 「몸 틀 열기」 opens the 몸 틀 editor, which comes back to this stage. */
  onOpenBody: (id: string, stageId: string) => void
  /** 리뷰 6: the marks of the picked check row (useTaskChecks). */
  checkMarks?: Mark[]
  /** W75real-10: the check card's 「다시 검사」 (useTaskChecks), offered in 「지금 할 일」 when a check waits for it. */
  recheck?: { stageId: string; ready: boolean; run: () => void } | null
  head: React.ReactNode
  checks: React.ReactNode
  records: React.ReactNode
  side: React.ReactNode
  /** `doneText`: said instead of the finished task's words (W75real2-01: a confirmed pose offered the new cut). */
  action: (buttons: React.ReactNode, text: string | null, doneText?: string | null,
    top?: { row: React.ReactNode; stopped: boolean }) => React.ReactNode
}): React.JSX.Element {
  const { root, assetId, run, busy, setBusy, setMessage } = p
  const [settled, setSettled] = useState<{ from: CharacterTasksView; result: CharacterTasksView } | null>(null)
  const view = settled?.from === p.view ? settled.result : p.view
  const task = view.tasks.find(({ id }) => id === 'pose') ?? p.task
  const target: CharacterTaskTarget = { root, assetId, taskId: 'pose' }
  const s = poseStages(view.stages)
  const body = view.stages.find((stage) => stage.body)?.body ?? null
  const pick = useRunChoice()
  const [aiOpen, setAiOpen] = useState(false)
  const [freshAsked, setFreshAsked] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [views, setViews] = useState<Record<PoseView, boolean>>({ model: true, joints: true, parts: true, hidden: false })
  const [picked, setPicked] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const [guideOn, setGuideOn] = useState(true)
  const [cutPhase, setCutPhase] = useState<'reading' | 'cutting' | 'stopping' | null>(null)
  const cutInFlight = useRef(false)
  const [guideFailure, setGuideFailure] = useState<{ hash: string | undefined; text: string } | null>(null)
  const [guideComparison, setGuideComparison] = useState<GuideComparison | null>(null)
  const guideReturn = useContext(PoseGuideReturnContext)
  const compareMode = useRef(p.compare.mode)
  compareMode.current = p.compare.mode
  const preparePose = (request: PosePrepareRequest) => window.aixelStages.preparePose(target, request)

  const going = run !== null
  const modelRun = run && run.target.stageId === MANNEQUIN_STAGE ? run : null
  const fitting = modelRun !== null && run?.state !== 'done'
  const waiting = run && run.state === 'done' && run.decision === 'waiting' ? run : null
  const runLock = runLockWhy(going, waiting !== null, '일')
  const runWhy = runLock ? `${runLock}.` : null
  const why = task.lockedWhy ?? runWhy
  const awaitingUpstream = view.pose?.upstream?.asking === true

  const cutGuides = async (freshView = false, decision?: PoseRecutDecision): Promise<void> => {
    if (busy || why || cutInFlight.current) return
    cutInFlight.current = true
    setBusy(true)
    setError(null)
    setMessage(null)
    setGuideFailure(null)
    let source = view
    try {
      if (freshView) {
        setCutPhase('reading')
        const read = await window.aixelStages.readCharacterTasks({ root, assetId })
        if (!read.ok) throw new Error(read.error)
        source = read.view
        if (source.pose?.upstream?.asking) {
          setSettled({ from: p.view, result: source })
          return
        }
        if (!guideReturn?.consume() || !(source.pose?.guidesChanged || source.pose?.guideStatus === '멈춤')) return
      }
      const pose = source.pose
      if (!pose || pose.guideHash === undefined) return
      const cancel = decision?.kind === 'cancel'
      if (!cancel) setCutPhase('cutting')
      const result = await preparePose({ kind: 'calculate', guideHash: pose.guideHash, ...(decision && { decision }) })
      if (!result.ok) throw new Error(result.error)
      setSettled({ from: p.view, result: result.view })
      const cut = !cancel && guideResult(source, result.view)
      if (!cut) return
      setGuideComparison(cut)
      if (cut.previous && guideCutPicture(poseStages(result.view.stages).parts)?.preview && compareMode.current === null) p.compare.pick('wipe')
    } catch (e) {
      if (freshView) guideReturn?.consume()
      const text = errorText(e)
      if (text === POSE_CUT_CANCELLED) setMessage(text)
      else setGuideFailure({ hash: guideCutPicture(poseStages(source.stages).parts)?.documentHash, text })
    } finally {
      cutInFlight.current = false
      setCutPhase(null)
      setBusy(false)
      p.reload()
    }
  }
  const stopGuideCut = async (): Promise<void> => {
    if (cutPhase !== 'cutting') return
    setCutPhase('stopping')
    try {
      const stopped = await window.aixelStages.cancelPoseCut(target)
      if (!stopped) setCutPhase((current) => current === 'stopping' ? 'cutting' : current)
    } catch (e) {
      setError(errorText(e))
      setCutPhase((current) => current === 'stopping' ? 'cutting' : current)
    }
  }
  useEffect(() => {
    if (!guideReturn || guideReturn.root !== root || guideReturn.assetId !== assetId || busy || why || awaitingUpstream || cutInFlight.current) return
    void cutGuides(true)
  }, [guideReturn, root, assetId, busy, why, awaitingUpstream])

  const once = async (job: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await job()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const send = (): Promise<void> => once(async () => {
    const r = await sendAiFit({ root, assetId }, pick.choice)
    if (!r.ok) return setError(r.error)
    setAiOpen(false)
    setMessage(r.message)
    p.reload()
  })
  const direct = (): Promise<void> => once(async () => {
    setAiOpen(false)
    const r = await prepareModelDraft({ root, assetId })
    if (!r.ok) return setError(r.error)
    p.onEditor(MANNEQUIN_STAGE, p.method)
  })
  const asIs = (): Promise<void> => once(async () => {
    setAiOpen(false)
    const r = await calculateWithInitialModel({ root, assetId })
    if (!r.ok) return setError(r.error)
    setMessage(r.message ?? '처음 모형으로 관절과 부위를 준비했습니다.')
    p.reload()
  })
  const aiCard = <AiFitCard pick={pick} open={aiOpen} why={why} busy={busy} onSend={() => void send()} onClose={() => setAiOpen(false)} />
  // W75real-11: a result is taken on its stage screen; this is the one way there, so it comes first and orange.
  const resultButton = waiting && p.onClassic
    ? <button type="button" className="btn btn-primary" onClick={() => p.onClassic?.(waiting.target.stageId)}>결과 보기 · 단계 화면</button> : null

  // The 손질 판 the pose stands on: the one it used while it is behind (asking, or 「이전 판 그대로」), else the newest.
  const usedTouch = view.pose?.upstream?.used.version ?? null
  const touchRow = (usedTouch !== null ? s.touch?.versions.find(({ version }) => version === usedTouch) : null) ?? s.touch?.versions.at(-1) ?? null
  const touchVersion = touchRow?.version ?? null
  const touchName = touchVersion ? `픽셀 손질 ${touchVersion}판` : '픽셀 손질 확정 전'
  const touchPreview = touchRow?.preview ?? null
  const errorLine = error ? <p className="hint hint-warn" role="alert">{error}</p> : null

  // Hooks first: the picture pair (a recut conflict, else 손질 ↔ the confirmed 부위) is worked out on every render.
  const now = poseNow(s, view.pose ?? NO_POSE, fitting)
  const { stale, at } = now
  const recut = now.recut
  const [reason, setReason] = useState('')
  const pose = view.pose
  const fences = pose?.guides
  const problems = pose?.guideProblems ?? []
  const partPicture = guideCutPicture(s.parts)
  const applied = !pose?.guidesChanged && guideComparison?.hash === partPicture?.documentHash ? guideComparison : null
  const cutError = (guideFailure?.hash === partPicture?.documentHash ? guideFailure?.text : null) ?? pose?.guideError
  const guideStatus = cutPhase ? '자르는 중' : cutError ? '자르지 못함' : pose?.guideStatus
  const guideLocked = !!(cutPhase || pose?.guidesChanged || guideStatus === '멈춤' || guideStatus === '자르지 못함')
  const guideQuestion = recut && guideLocked ? recut : null
  const conflict = recut?.kind === 'conflict' ? recut : null
  const guideConflict = guideQuestion?.kind === 'conflict' ? guideQuestion : null
  const { before, after } = guidePair(conflict, applied, touchPreview, pose, partPicture)
  const diff = useTaskDiff(before.src, after.src)
  const missing = guideStatus === '멈춤' ? '울타리 문제 표시 중' : before.src && after.src ? null
    : conflict ? '비교 그림 읽기 실패'
      : after.src ? '비교할 손질 그림 없음' : '부위를 자른 뒤 비교 가능'

  // W76hover 리뷰: the parts the picture finds under the mouse, only those with a chip (not an 이펙트 part); kept as one
  // array while the parts stay, so a name found on it is known to be of this picture.
  const pointerGuides = useMemo(() => posePointerGuides(s.parts), [s.parts])
  const currentInk = useMemo(() => guideInk(s.parts, pose, fences?.groups ?? []), [s.parts, pose, fences])

  // A fresh 모형 (first time, or 처음부터 다시 from a newer 손질) is fitted first; a stage still asking keeps its choices.
  if (now.first) {
    return (
      <PoseFirst body={body} touchName={touchName} touchPreview={touchPreview} aiOpen={aiOpen} busy={busy} why={why}
        head={p.head} checks={p.checks} records={p.records}
        side={<>{errorLine}{p.side}</>} aiCard={aiCard}
        action={(buttons, text) => p.action(<>{resultButton}{buttons}</>, text)}
        onAi={() => setAiOpen(true)} onDirect={() => void direct()} onAsIs={() => void asIs()} />
    )
  }

  // ── 맞춘 뒤 ──
  const counts = partCounts(s.parts)
  // 리뷰 11: cells a part in front covers, from view.pose.hiddenParts.
  const hiddenParts = view.pose?.hiddenParts ?? []
  const partsPicture = partPicture?.preview ?? null
  const rig = s.joints?.draft?.rig ?? null
  const viewWhy: Partial<Record<PoseView, string>> = {
    ...(!s.model?.model?.guide && { model: '모형 그림을 읽지 못했습니다.' }),
    ...(!rig && { joints: made(s.joints) ? '확정한 관절 점은 관절 작업본을 열면 보입니다.' : '관절 점 준비 전' }),
    ...(!partsPicture && { parts: '부위 준비 전' }),
    ...(!hiddenParts.length && { hidden: '가려진 픽셀 없음' })
  }

  const confirm = (): Promise<void> => once(async () => {
    if (!task.confirmHash || guideLocked || awaitingUpstream) return
    const note = now.confirmReason ? { reason: reason.trim(), checks: now.confirmReason.checks } : undefined
    const r = await window.aixelStages.confirmTask(target, { confirmHash: task.confirmHash, ...(note && { note }) })
    if (!r.ok) return p.setFailed(r.error)
    p.setFailed(null)
    setMessage(r.message ?? '자세 확인을 확정했습니다.')
    p.reload()
  })
  const prepare = (): Promise<void> => once(async () => {
    const r = await preparePose({ kind: 'calculate' })
    if (!r.ok) return setError(r.error)
    setMessage(r.message ?? '모형에서 관절과 부위를 준비했습니다.')
    p.reload()
  })
  const newCut = (): Promise<void> => once(async () => {
    const r = await preparePose({ kind: 'calculate', newCut: true })
    if (!r.ok) return setError(r.error)
    setMessage(r.message ?? '새 규칙으로 부위를 다시 잘랐습니다.')
    p.reload()
  })
  const decide = (kind: PoseRecutKind): Promise<void> => once(async () => {
    if (!recut) return
    const r = await preparePose({ kind: 'calculate', decision: { kind, sourceHash: recut.sourceHash } })
    if (!r.ok) return setError(r.error)
    setMessage(r.message ?? (kind === 'cancel' ? '다시 자르지 않고 지금 부위를 그대로 둡니다.' : '부위를 다시 잘랐습니다.'))
    p.reload()
  })
  // 앞 판 바뀜: the three answers go back with the upstream's sourceHash (preparePose upstream).
  const answerUpstream = (choice: PoseUpstreamChoice, done: string): Promise<void> => once(async () => {
    const request = upstreamRequest(stale, choice)
    if (!request) return
    const r = await preparePose(request)
    if (!r.ok) return setError(r.error)
    setFreshAsked(false)
    setMessage(r.message ?? done)
    p.reload()
  })
  const keepEdits = (): Promise<void> => answerUpstream('keep', '새 손질 판 적용 · 편집 유지')
  // 「이전 판 그대로」 answers this change only: the version keeps its 기준 판 and 최신 아님 (계획 2.4).
  const keepOld = (): Promise<void> => answerUpstream('previous', `이전 판 유지 · 픽셀 손질 ${stale?.used ?? '?'}판 기준`)
  // 「처음부터 다시」: what is lost is said first; then the 모형 starts again from the new 손질 and is fitted anew.
  const restart = (): Promise<void> => answerUpstream('fresh', '새 손질 판 적용 · 모형 맞추기 필요')

  const problemGroup = fences?.groups.find(({ id }) => problems.some(({ group }) => group === id))
    ?? fences?.groups.find(({ parts }) => picked !== null && parts.includes(picked)) ?? fences?.groups[0]
  const stopped = guideStatus === '멈춤'
  const openPartEditor: typeof p.onEditor = (stageId, method, note, start) => {
    const problemStart: EditorStart | undefined = stopped && stageId === PARTS ? {
      ...start, retryGuideCut: true,
      guideProblemCells: problems.filter(({ kind }) => kind === 'no-owner').flatMap(({ cells }) => cells)
    } : start
    p.onEditor(stageId, method, note, problemStart)
  }
  const fixGuide = () => openPartEditor(PARTS, p.method, undefined, { tool: 'guide', guideGroupId: problemGroup?.id })
  const reasonWhy = now.confirmReason && !reason.trim() ? '넘어가는 까닭을 적어 주세요.' : null
  const upstreamWhy = awaitingUpstream ? '새 손질 판을 어떻게 쓸지 골라 주세요.' : null
  const confirmButton = (
    <button type="button" className="btn btn-primary" disabled={busy || awaitingUpstream || guideLocked || !!recut || !task.confirmHash || reasonWhy !== null || runWhy !== null}
      title={runWhy ?? upstreamWhy ?? (guideLocked ? '울타리를 적용한 뒤 확정할 수 있습니다.' : task.confirmWhy ?? reasonWhy ?? undefined)}
      onClick={() => void confirm()}>자세 확인 확정</button>
  )
  const guideAction = (
    <button type="button" className="btn btn-primary" disabled={busy || awaitingUpstream || why !== null || (stopped && !s.parts?.def.editable)}
      title={upstreamWhy ?? undefined} onClick={stopped ? fixGuide : () => void cutGuides()}>{stopped ? '울타리 고치기' : '울타리로 다시 자르기'}</button>
  )
  const guideQuestionWords = guideQuestion ? recutWords(guideQuestion) : null
  const statusLines = stopped && pose ? guideStopLines(pose, body) : guideStatus ? [guideStatus] : []
  if (guideStatus === '자르지 못함' && cutError) statusLines.push(cutError)
  if (!cutPhase && guideQuestion) statusLines.push(...guideQuestionLines(guideQuestion))
  const status = statusLines.length > 0 ? (
    <div className="pose-guide-status" role="status">
      {statusLines.map((line, i) => <div key={i} title={line}>{line}</div>)}
    </div>
  ) : null
  const actionRow = (primary: React.ReactNode = null) => <>
    <div className="pose-action-row"><div>{primary}</div><div>{confirmButton}</div></div>
    {stopped ? status : null}
  </>
  const guideDecision = (kind: PoseRecutKind): void => {
    if (guideQuestion) void cutGuides(false, { kind, sourceHash: guideQuestion.sourceHash })
  }

  let buttons: React.ReactNode = null
  let top: React.ReactNode = null
  let text: string | null = null
  let doneText: string | null = null
  if (stale?.asking) {
    const lost = freshLoses(s, pose?.guideLoss)
    const choices = freshAsked ? (
      <>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void restart()}>모형부터 다시 맞추기</button>
        <button type="button" className="btn" disabled={busy} onClick={() => setFreshAsked(false)}>그만두기</button>
      </>
    ) : (
      <>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void keepEdits()}>유지하며 다시 만들기</button>
        <button type="button" className="btn" disabled={busy} onClick={() => setFreshAsked(true)}>모형부터 다시 맞추기…</button>
        <button type="button" className="btn" disabled={busy} onClick={() => void keepOld()}>이전 판 그대로</button>
      </>
    )
    top = actionRow(guideLocked ? guideAction : null)
    buttons = <div className="task-action-buttons pose-upstream-buttons">{choices}</div>
    text = freshAsked
      ? `잃는 편집 · ${lost.length ? lost.join(', ') : '없음'} · 지금 작업본은 기록에 남음`
      : `픽셀 손질 ${stale.used ?? '?'}판 기준 · 최신 ${stale.now ?? '?'}판 · 유지할 편집은 모형 맞춤·관절 점·칠한 픽셀 · 옮기지 못하면 멈춰서 확인`
  } else if (cutPhase) {
    top = actionRow(<button type="button" className="btn" disabled={cutPhase !== 'cutting'} onClick={() => void stopGuideCut()}>그만두기</button>)
    text = ''
  } else if (guideQuestion && guideQuestionWords) {
    const [main, ...secondary] = guideQuestionWords.buttons
    top = actionRow(<button type="button" className="btn btn-primary" disabled={busy || why !== null} onClick={() => guideDecision(main.kind)}>{main.label}</button>)
    buttons = secondary.map(({ kind, label }) => (
      <button key={kind} type="button" className="btn" disabled={busy || why !== null} onClick={() => guideDecision(kind)}>{label}</button>
    ))
    text = ''
  } else if (guideLocked) {
    top = actionRow(guideAction)
    text = ''
  } else if (recut) {
    buttons = <RecutButtons ask={recut} busy={busy} onDecide={(kind) => void decide(kind)} />
    text = '다시 자르기 결정 필요 · 확정 대기'
  } else if (at === 'joints' || at === 'parts') {
    buttons = <button type="button" className="btn btn-primary" disabled={busy || why !== null} onClick={() => void prepare()}>관절과 부위 준비</button>
    text = stale ? `픽셀 손질 ${stale.used ?? '?'}판 기준입니다.` : ''
  } else {
    const cutRule = view.pose?.cutRule
    buttons = now.confirmReason ? (
          <label className="pose-reason">
            <span className="hint">{poseReasonLine(now.confirmReason, !!cutRule)}</span>
            <input className="input" value={reason} placeholder="까닭" onChange={(e) => setReason(e.target.value)} disabled={busy} />
          </label>
    ) : null
    const blocks = task.confirmHash ? null : poseBlocks(s)
    const blockWords = blocks ? poseBlockText(s, p.recheck?.stageId ?? null) : null
    let primary: React.ReactNode = null
    if (blockWords?.recheck && p.recheck) {
      const { ready, run: recheckNow } = p.recheck
      primary = <button type="button" className="btn btn-primary" disabled={busy || !ready}
        title={ready ? undefined : '검사하는 중입니다…'} onClick={recheckNow}>다시 검사</button>
    }
    if (cutRule) {
      const button = <button type="button" className="btn" disabled={busy} onClick={() => void newCut()}>새 규칙으로 다시 자르기</button>
      if (primary) buttons = <>{buttons}{button}</>
      else primary = button
    }
    top = actionRow(primary)
    const partsBlock = !!now.confirmReason?.checks.some((id) => id === PART_REACH_CHECK || id === BROKEN_PARTS_CHECK)
    if (cutRule && at === 'done') doneText = cutRuleText(cutRule.edited, false, true)
    text = cutRule ? `${blockWords ? `${blockWords.text} ` : ''}${cutRuleText(cutRule.edited, partsBlock)}`
      : blockWords ? blockWords.text
      : stale ? `이전 판 · 픽셀 손질 ${stale.used ?? '?'}판 기준 · 최신 아님`
        : ''
  }

  const compare = guideStatus === '멈춤' ? { ...p.compare, mode: null }
    : guideConflict && p.compare.mode === null ? { ...p.compare, mode: 'wipe' as const, pick: (mode: Parameters<typeof p.compare.pick>[0]) => {
        if (mode !== 'wipe') p.compare.pick(mode)
      } } : p.compare
  const comparing = compare.mode !== null && !!before.src && !!after.src
  const shownWhy = comparing || conflict ? Object.fromEntries(Object.keys(views).map((v) => [v, COMPARING_WHY])) as Record<PoseView, string> : viewWhy
  // The hovered part, else the picked one, is lit on the picture with its joint.
  const lit = hovered ?? picked
  const mark = lit ? s.parts?.partGuide?.find(({ id }) => id === lit) ?? null : null
  // With a part lit, only its hidden cells; painted ones take the part's colour.
  const hidden = views.hidden && hiddenParts.length ? hiddenParts.filter(({ id }) => !lit || id === lit) : null
  const colors = Object.fromEntries((s.parts?.partGuide ?? []).map(({ id, color }) => [id, color]))
  // W76hover: the part under the mouse on the picture is hovered and picked as its chip is.
  const partNames = bodyPartNames(s.parts?.body)
  const pointer: PosePartPointer | null = partPicture && pointerGuides.length ? {
    picture: partPicture.documentHash, guides: pointerGuides, name: (id) => partLabel(id, partNames), onHover: setHovered,
    onPick: (id) => setPicked((now) => (now === id ? null : id))
  } : null
  const pictureStatus = hidden ? hiddenLine(hidden) : stale ? '최신 아님' : null

  return (
    <div className="task-body pose-body">
      <main className="task-main">
        {p.head}
        {comparing || conflict
          ? <div className="task-picture"><TaskPicture compare={compare} before={before.src} after={after.src} beforeName={before.name} afterName={after.name} diff={diff} marks={p.checkMarks} /></div>
          : <PoseLayers touch={touchPreview} guide={s.model?.model?.guide ?? null} parts={partsPicture} rig={rig} views={views}
            label={['자세 미리보기', touchName, pictureStatus].filter(Boolean).join(' · ')} mark={mark} focus={lit} hidden={hidden} colors={colors}
            marks={p.checkMarks} backdrop={p.compare.backdrop} body={body} pointer={pointer} fences={fences} fenceOn={guideOn}
            fenceProblems={stopped ? problems : undefined} />}
        <PoseViews views={views} why={shownWhy} onToggle={(v) => setViews((now) => ({ ...now, [v]: !now[v] }))}
          guide={fences?.groups.some(({ shapes }) => shapes.length > 0) ? {
            on: guideOn && !comparing && !conflict, disabled: comparing || !!conflict, toggle: () => setGuideOn((on) => !on)
          } : undefined} />
        <TaskCompareBar compare={compare} missing={missing} diffLabel="바뀐 칸만" />
        <p className="hint task-compare-line">{poseCompareLine(compare.mode, before.src && after.src ? before.name : null, after.name, diff?.length ?? null, counts)}</p>
        {p.checks}
        {p.records}
      </main>
      <aside className="task-side">
        {p.action(<>{!stopped && status}{resultButton}{buttons}</>, text, guideLocked ? text : doneText, top ? { row: top, stopped } : undefined)}
        {errorLine}
        {recut && !guideQuestion ? <PoseRecutCard ask={recut} /> : null}
        <section className="card" aria-label="모형">
          <h2>모형 <span className="hint">· 크기, 바닥, 체형, 방향</span></h2>
          <div className="task-action-buttons">
            <button type="button" className="btn" disabled={busy || why !== null} title={why ?? undefined} onClick={() => void direct()}>모형 다시 맞추기</button>
            <button type="button" className="btn" disabled={busy || why !== null || aiOpen} title={why ?? undefined} onClick={() => setAiOpen(true)}>AI로 모형 맞추기</button>
          </div>
          {/* poseflow 리뷰 2: the locked buttons say why in the card, in the line's own place. */}
          {why ? <p className="hint hint-warn">{why}</p> : null}
        </section>
        {aiOpen ? aiCard : null}
        {s.parts && made(s.parts) ? (
          <PoseParts root={root} assetId={assetId} method={p.method} graph={view.graph} stages={view.stages} parts={s.parts} joints={s.joints}
            rig={rig} picked={picked} hovered={hovered} onPick={setPicked} onHover={setHovered} busy={busy} setBusy={setBusy} setMessage={setMessage}
            guideLocked={guideLocked} hiddenParts={hiddenParts} reload={p.reload} onEditor={openPartEditor} onClassic={p.onClassic} onOpenBody={p.onOpenBody} />
        ) : null}
        {pose && (fences || pose.guidesChanged) ? <PoseGuideList pose={pose} body={s.parts?.body ?? body} locked={guideLocked}
          previous={applied?.counts} ink={currentInk} /> : null}
        {p.side}
      </aside>
    </div>
  )
}
