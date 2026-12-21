import { useState } from 'react'
import type { EditorStart } from '../../editor/editorEntry'
import { partLabel } from '../../../core/methods/pixel/rigNames'
import { bodyJointLabel, bodyPartNames, lookCheckText } from '../../../shared/bodyWords'
import type { PoseHiddenPart } from '../../../shared/characterTasks'
import { MANNEQUIN_STAGE } from '../../../shared/mannequin'
import { type RunChoice, type RunRigSnapshot, type RunStartRequest } from '../../../shared/runs'
import type { CellPoint, PartGuide, StageBody, StageGraph, StageResult, StageTarget, StageView } from '../../../shared/stages'
import { RunChoiceFields, saveTool, useRunChoice } from '../../common/RunChoice'
import { useAssetRuns } from '../../common/TopBar'
import { checkKey } from '../Cards'
import { useCheckSettings } from '../CheckSettings'
import { useRigActions } from '../RigActions'
import { stageTraits } from '../stageModel'
import { useStageChecks } from '../useStageChecks'
import { isEnded } from '../words'

const JOINTS = '05-joints'
const PARTS = '06-parts'

/** A part of the 06 draft (else its latest version), in the stage's order, with its colour on the picture. */
export interface PosePart {
  id: string
  label: string
  color: string | null
  /** Whether any of its cells shows in the picture (a part covered all over by others does not). */
  seen: boolean
  hidden: boolean
  /** Its joint in the 관절 작업본, when that part has one. */
  point: CellPoint | null
}

export function posePartList(parts: StageView | undefined, rig: Pick<RunRigSnapshot, 'bones'> | null, hiddenParts: readonly PoseHiddenPart[] = []): PosePart[] {
  const names = bodyPartNames(parts?.body)
  const painted = new Set(hiddenParts.filter(({ spans }) => spans.some((span) => span.painted && span.width > 0)).map(({ id }) => id))
  return (parts?.partIds ?? []).map((id) => {
    const guide = parts?.partGuide?.find((part) => part.id === id)
    return {
      id, label: partLabel(id, names), color: guide?.color ?? null, seen: !!guide?.spans.length, hidden: painted.has(id),
      point: rig?.bones.find((bone) => bone.id === id)?.pivot ?? null
    }
  })
}

export type PartEditorKey = 'joint' | 'pivot' | 'hidden' | 'move'

export function partEditorShortcuts(part: PosePart | null): { key: PartEditorKey; label: string; stageId: string; start: EditorStart; why: string | null }[] {
  const partId = part?.id
  return [
    { key: 'joint', label: '편집기로 · 점 옮기기', stageId: JOINTS, start: { partId, tool: 'joint' }, why: part?.point ? null : '관절 점 없음' },
    { key: 'pivot', label: '편집기로 · 도는 점 나누기', stageId: PARTS, start: { partId, tool: 'pivot' }, why: null },
    { key: 'hidden', label: '편집기로 · 가려진 픽셀 칠하기', stageId: PARTS, start: { partId, tool: 'pencil', showHidden: true }, why: null },
    { key: 'move', label: '편집기로 · 부위 경계 고치기', stageId: PARTS, start: { partId, tool: 'move' }, why: null }
  ]
}

/**
 * A7 「가려진 픽셀 다시 받기」 (리드 전달 계약; W75real-09: was 「이 부위만 다시 받기」): a stage run on 부위 with `redraw-part` and the one part. The result comes
 * back as the run's partPictures and overlaps and is taken on the result screen; only that part's hidden cells change.
 */
export function redrawPartRequest(target: StageTarget, partId: string, choice: RunChoice, seenDraftHash: string): RunStartRequest {
  return { target, task: { kind: 'stage', rig: { job: 'redraw-part', parts: [partId] } }, worker: { type: 'cli', choice }, seenDraftHash }
}

/** A 부위 검토 지적 reads 「<part id> · what」: the part is named for the screen (W75: by the plan's own name). */
export const lookText = lookCheckText

/** 「가려진 픽셀 다시 받기…」 opened: what goes and to which AI, then 보내기 (공통 규칙: AI 실행은 고른 뒤 보내기). */
export function PartRedrawConfirm({ part, pick, why, busy, onSend, onClose }: {
  part: PosePart
  pick: ReturnType<typeof useRunChoice>
  why: string | null
  busy: boolean
  onSend: () => void
  onClose: () => void
}): React.JSX.Element {
  return (
    <fieldset className="pose-send" aria-label="가려진 픽셀 다시 받기 확인">
      <legend>가려진 픽셀 다시 받기</legend>
      <p className="hint">보낼 내용 · 「{part.label}」 부위와 둘레 그림</p>
      <p className="hint">결과 · 견준 뒤 받기 또는 버리기</p>
      <RunChoiceFields pick={pick} toolLabel="그릴 AI" />
      <div className="task-action-buttons">
        <button type="button" className="btn btn-primary" disabled={busy || why !== null} onClick={onSend}>보내기</button>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>그만두기</button>
      </div>
      {why ? <p className="hint" role="status">{why}</p> : null}
    </fieldset>
  )
}

/**
 * W76hover: the part whose seen cells take cell (x, y) of the picture (its partGuide spans), or null on an empty cell
 * and outside the picture. A part covered all over by others has no spans, so it is never found here.
 */
export function partAt(guides: readonly PartGuide[] | undefined, x: number, y: number): string | null {
  const found = guides?.find(({ spans }) => spans.some((s) => s.y === y && x >= s.x && x < s.x + s.width))
  return found?.id ?? null
}

/** W76hover 리뷰: the parts the picture finds under the mouse, those with a chip (an 이펙트 part has none). */
export function posePointerGuides(parts: StageView | undefined): PartGuide[] {
  const ids = new Set(parts?.partIds ?? [])
  return (parts?.partGuide ?? []).filter(({ id }) => ids.has(id))
}

/**
 * W76hover 리뷰: the part a click on the picture picks. The part named under the mouse, while it was found on this
 * picture (a click's whole-pixel position can fall in the next cell on a cell's edge); else the clicked cell's part on
 * the picture now. A click on a joint dot is the dot's own and picks nothing.
 */
export function pointerPick(
  under: { id: string; picture: string } | null, pointer: { picture: string; guides: readonly PartGuide[] }, cell: CellPoint, onDot: boolean
): string | null {
  if (onDot) return null
  if (under && under.picture === pointer.picture) return under.id
  return partAt(pointer.guides, cell.x, cell.y)
}

/** W76hover 리뷰: where the name sits by the mouse: left of it on the picture's right half, above it on its lower half. */
export function partNameShift(left: number, top: number, width: number, height: number): string {
  const x = left * 2 >= width ? 'calc(-100% - 10px)' : '14px'
  const y = top * 2 >= height ? 'calc(-100% - 8px)' : '8px'
  return `translate(${x}, ${y})`
}

/** The hovered or picked part's cells over the picture, `scale` px a cell. */
export function PartHighlight({ guide, width, height, scale }: { guide: PartGuide; width: number; height: number; scale: number }): React.JSX.Element {
  return (
    <svg className="pose-part-mark" width={width * scale} height={height * scale} aria-hidden="true">
      {guide.spans.map(({ x, y, width: w }, i) => <rect key={i} x={x * scale} y={y * scale} width={w * scale} height={scale} />)}
    </svg>
  )
}

/** 리뷰 11: cells a part in front covers (view.pose.hiddenParts); painted ones in the part's colour, empty ones grey. */
export function HiddenCells({ parts, colors, width, height, scale }: {
  parts: PoseHiddenPart[]
  colors: Record<string, string>
  width: number
  height: number
  scale: number
}): React.JSX.Element {
  return (
    <svg className="pose-hidden-cells" width={width * scale} height={height * scale} aria-hidden="true">
      {parts.flatMap(({ id, spans }) => spans.map(({ x, y, width: w, painted }, i) => (
        <rect key={`${id}-${i}`} x={x * scale} y={y * scale} width={w * scale} height={scale}
          fill={painted ? colors[id] : undefined} className={painted ? undefined : 'pose-hidden-empty'} />
      )))}
    </svg>
  )
}

/** W75plans-3: every joint point of the 관절 작업본 with its name, as the 관절 편집기 names it (editorService.rigView). */
export function poseJointPoints(rig: RunRigSnapshot, body: StageBody | null | undefined): { key: string; label: string; point: CellPoint }[] {
  return [
    ...rig.bones.map(({ id, pivot }) => ({ key: id, label: bodyJointLabel('pivot', id, id, body), point: pivot })),
    ...(rig.ikEnds ?? []).map(({ id, boneId, point }) => ({ key: `ik:${id}`, label: bodyJointLabel('end', id, boneId, body), point })),
    ...Object.entries(rig.tips ?? {}).map(([id, point]) => ({ key: `tip:${id}`, label: bodyJointLabel('tip', id, id, body), point }))
  ]
}

/** Px apart on screen under which two joint dots share one place to point at (the 14px spot each one takes). */
const JOINT_SPOT = 14

/**
 * Joint points that lie on one spot at this scale, as one spot naming them all (물고기 기본 모형: 몸 앞 뿌리와 머리 뿌리
 * on the same cell), so no joint's name hides under another dot.
 */
export function jointSpots(points: { key: string; label: string; point: CellPoint }[], scale: number): { key: string; label: string; point: CellPoint }[] {
  const spots: { key: string; labels: string[]; point: CellPoint }[] = []
  for (const { key, label, point } of points) {
    const near = spots.find((s) => Math.hypot(s.point.x - point.x, s.point.y - point.y) * scale < JOINT_SPOT)
    if (near) near.labels.push(label)
    else spots.push({ key, labels: [label], point })
  }
  return spots.map(({ key, labels, point }) => ({ key, label: labels.join(', '), point }))
}

/**
 * W75plans-3: the joint dots (JointOverlay) take the mouse and keyboard focus here and show their name beside the dot.
 * The name is laid over the picture, so neither the picture nor the buttons under it move when it comes and goes; a dot
 * on the picture's right half has its name on its left, so the picture's edge does not cut it.
 */
export function JointNames({ rig, body, scale }: { rig: RunRigSnapshot; body: StageBody | null | undefined; scale: number }): React.JSX.Element {
  const [at, setAt] = useState<string | null>(null)
  const points = jointSpots(poseJointPoints(rig, body), scale)
  const shown = points.find(({ key }) => key === at) ?? null
  const c = (v: number): number => (v + 0.5) * scale
  const leave = (key: string) => (): void => setAt((now) => (now === key ? null : now))
  return (
    <div className="pose-joint-names" role="group" aria-label="관절 점 이름">
      {points.map(({ key, label, point }) => (
        <span key={key} className="pose-joint-hit" tabIndex={0} role="img" aria-label={label} style={{ left: c(point.x), top: c(point.y) }}
          onPointerEnter={() => setAt(key)} onPointerLeave={leave(key)} onFocus={() => setAt(key)} onBlur={leave(key)} />
      ))}
      {shown ? (
        <span className={shown.point.x * 2 >= rig.width ? 'pose-joint-name pose-joint-name-left' : 'pose-joint-name'} aria-hidden="true"
          style={{ left: c(shown.point.x), top: c(shown.point.y) }}>{shown.label}</span>
      ) : null}
    </div>
  )
}

/** How many cells are hidden and how many of them are painted, said under the picture while the view is on. */
export function hiddenLine(parts: PoseHiddenPart[]): string {
  const spans = parts.flatMap(({ spans }) => spans)
  const all = spans.reduce((n, { width }) => n + width, 0)
  if (!all) return '가려진 픽셀 없음'
  const painted = spans.reduce((n, { width, painted }) => n + (painted ? width : 0), 0)
  return `가려진 픽셀 ${all} · 칠한 픽셀 ${painted}, 빈 픽셀 ${all - painted}`
}

/**
 * 부위 칩 (시안 Pose): colour dot, name, picked; hover and keyboard focus light the part up on the picture.
 * W76hover: `hovered` (a chip or the picture under the mouse) gives its chip the hover look too. A part covered all
 * over by others says 「가려짐」 in its chip (설명보다 흐름과 이름: no lines under the chips).
 */
export function PosePartChips({ parts, picked, hovered = null, onPick, onHover, guideButton }: {
  parts: PosePart[]
  picked: string | null
  hovered?: string | null
  onPick: (id: string | null) => void
  onHover: (id: string | null) => void
  guideButton?: React.ReactNode
}): React.JSX.Element {
  const pickedPart = parts.find(({ id }) => id === picked)
  return (
    <section className="card pose-part-list" aria-label="부위">
      <div className="pose-card-heading">
        <h2>부위 <span className="hint">· {parts.length}개</span></h2>
        {guideButton}
      </div>
      <p className="hint" role="status">{pickedPart ? `고른 부위 · ${pickedPart.label}` : '고른 부위 없음'}</p>
      <div className="pill-row" role="group" aria-label="부위 고르기">
        {parts.map(({ id, label, color, seen, hidden }) => (
          <button key={id} type="button" className={hovered === id ? 'pill pose-part-hover' : 'pill'} aria-pressed={picked === id}
            onPointerEnter={() => onHover(id)} onPointerLeave={() => onHover(null)} onFocus={() => onHover(id)} onBlur={() => onHover(null)}
            onClick={() => onPick(picked === id ? null : id)}>
            {color ? <span aria-hidden="true" className="part-guide-dot" style={{ backgroundColor: color }} /> : null}
            {label}
            {seen ? null : <span className="pose-part-state"> · {hidden ? '가려짐' : '비어 있음'}</span>}
          </button>
        ))}
      </div>
    </section>
  )
}

/**
 * Where the parts stage's own actions (useRigActions) go from 자세 확인: 모형 opens its editor, which comes back here,
 * another stage its stage screen, and 「몸 틀 열기」 the 몸 틀 editor (2차 화면 리뷰 7), which comes back to 부위.
 */
export function poseRigLinks(p: {
  method: string
  onEditor: (stageId: string, method: string) => void
  onClassic?: (stageId: string) => void
  onOpenBody: (id: string, stageId: string) => void
}): { onStage: (stageId: string) => void; onOpenBody: (id: string, stageId: string) => void } {
  return {
    onStage: (stageId) => stageId === MANNEQUIN_STAGE ? p.onEditor(MANNEQUIN_STAGE, p.method) : p.onClassic?.(stageId),
    onOpenBody: (id, stageId) => p.onOpenBody(id, stageId)
  }
}

/**
 * The rest of 자세 확인 after the parts are cut (시안 Pose 오른쪽): 부위 칩, 고른 부위 with its editor shortcuts and
 * 「가려진 픽셀 다시 받기…」, then 관절·부위 편집기, 무기 관절 and 부위 검토. The review, 지적 고치기, 넘기기, 가려진 곳 그리기
 * and 부위로 몸 틀 come from the parts stage's own `useRigActions`, as on its stage screen.
 */
export function PoseParts(p: {
  root: string
  assetId: string
  method: string
  graph: StageGraph
  stages: StageView[]
  parts: StageView
  joints: StageView | undefined
  rig: Pick<RunRigSnapshot, 'bones'> | null
  hiddenParts?: readonly PoseHiddenPart[]
  guideLocked?: boolean
  display?: 'review' | 'tools'
  initialFinding?: string
  picked: string | null
  /** W76hover: the part under the mouse (a chip or the picture). */
  hovered?: string | null
  onPick: (id: string | null) => void
  onHover: (id: string | null) => void
  busy: boolean
  setBusy: (busy: boolean) => void
  setMessage: (text: string | null) => void
  reload: () => void | Promise<void>
  onEditor: (stageId: string, method: string, note?: string, start?: EditorStart) => void
  onClassic?: (stageId: string) => void
  onOpenBody: (id: string, stageId: string) => void
}): React.JSX.Element {
  const { root, assetId, parts, busy, setBusy, setMessage } = p
  const target: StageTarget = { root, assetId, stageId: PARTS }
  const runs = useAssetRuns(root, assetId)
  const pick = useRunChoice()
  const checkSettings = useCheckSettings(target, 0)
  const [redrawOpen, setRedrawOpen] = useState<string | null>(null)
  // W76hover: a part picked on the picture closes 「가려진 픽셀 다시 받기」 as a chip does.
  const [pickSeen, setPickSeen] = useState(p.picked)
  if (pickSeen !== p.picked) {
    setPickSeen(p.picked)
    setRedrawOpen(null)
  }
  const [error, setError] = useState<string | null>(null)
  const once = async (job: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await job()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  const traits = stageTraits(p.graph, parts.def)
  const partRun = runs.filter((run) => run.target.stageId === PARTS && run.task.kind !== 'check').sort((a, b) => b.number - a.number)[0] ?? null
  const going = partRun !== null && !isEnded(partRun)
  const waiting = partRun?.state === 'done' && partRun.decision === 'waiting'
  const checks = useStageChecks({
    stage: parts, traits, firstRun: false, sameAsLatest: !!parts.draft?.matchesLatest, runs, target, busy, once, setMessage, overlaps: [], cleanup: [], initialSelected: p.initialFinding
  })
  const applyStage = async (result: StageResult): Promise<void> => {
    if (!result.ok) setError(result.error)
    else setMessage(result.message)
    await p.reload()
  }
  const rigActions = useRigActions({
    stage: parts, graph: p.graph, traits, stages: p.stages, runs, target, pickedWorker: pick, once, busy, going, waiting, checks, checkSettings,
    setMessage, applyStage, partDisplay: p.display, onGraphChanged: p.reload, onPartHover: p.onHover, ...poseRigLinks(p),
    onEditor: parts.def.editable ? (hiddenPartId) => p.onEditor(PARTS, p.method, undefined, { partId: hiddenPartId ?? undefined, showHidden: true }) : null
  })
  const busyWhy = rigActions.busyWhy

  const list = posePartList(parts, p.rig, p.hiddenParts)
  const part = list.find(({ id }) => id === p.picked) ?? null
  const pickWhy = part ? null : '부위 선택 필요'
  const editable = parts.def.editable
  const editWhy = !editable ? '편집할 부위 없음' : busyWhy

  // 가려진 픽셀 다시 받기: picked part and AI first, then 보내기 (공통 규칙: AI 실행 단추는 바로 보내지 않음).
  const redrawPart = redrawOpen && redrawOpen === part?.id ? part : null
  const guideWhy = p.guideLocked ? '울타리를 적용한 뒤 고칠 수 있습니다.' : null
  const redrawWhy = guideWhy ?? busyWhy ?? (!parts.draft ? '부위 작업본 필요' : pick.why)
  const sendRedraw = (): Promise<void> => once(async () => {
    if (!redrawPart || !parts.draft || redrawWhy) return
    saveTool(pick.choice.tool)
    const started = await window.aixelRuns.startRun(redrawPartRequest(target, redrawPart.id, pick.choice, parts.draft.documentHash))
    if (!started.ok) return setError(started.error)
    setRedrawOpen(null)
    setMessage(started.message ?? `「${redrawPart.label}」 부위의 가려진 픽셀을 다시 받도록 보냈습니다.`)
    p.reload()
  })

  // 무기 관절 (W56b): the 관절 draft's 「무기」 row and its one button. W75: a body made of parts (물고기, 탈것) without a
  // 무기 row has no 무기 in the card's title either; 사람형 and 네발 keep it, a weapon may be added later.
  const weaponRow = p.joints?.checks?.checks.find(({ id }) => id === 'weapon') ?? null
  const reviewTitle = !weaponRow && parts.body?.limbs === false ? '관절, 부위 검토' : '관절, 무기, 부위 검토'
  const weaponWhy = busyWhy ?? (!p.joints?.draft ? '관절 작업본 필요' : null)
  const setWeapon = (add: boolean): Promise<void> => once(async () => {
    const draft = p.joints?.draft
    if (!draft || weaponWhy) return
    applyStage(await window.aixelStages.setRigWeapon({ root, assetId, stageId: JOINTS }, { documentHash: draft.documentHash, add }))
  })

  // 부위 검토의 지적: picking one here lets useRigActions offer 이 부위만 다시 (fix-look) and 넘기기 for it.
  const looks = (parts.checks?.checks ?? []).filter((check) => check.id.startsWith('look-') && !check.ok && check.amount !== '지난 결과')
  const reviewed = (parts.checks?.checks ?? []).some((check) => check.id.startsWith('look-'))

  return (
    <>
      {!p.display ? <PosePartChips parts={list} picked={p.picked} hovered={p.hovered} onPick={(id) => { p.onPick(id); setRedrawOpen(null) }} onHover={p.onHover}
        guideButton={<button type="button" className="btn" disabled={!editable || busy || !!busyWhy} title={editWhy ?? undefined}
          onClick={() => p.onEditor(PARTS, p.method, undefined, { tool: 'guide', partId: part?.id })}>울타리 그리기</button>} /> : null}
      {p.display !== 'review' ? <section className="card pose-picked" aria-label="고른 부위">
        <h2>고른 부위 <span className="hint">· {part ? part.label : '없음'}</span></h2>
        <p className="hint">관절 점 · {part?.point ? `(${part.point.x}, ${part.point.y})` : '없음'}</p>
        <div className="task-action-buttons">
          {partEditorShortcuts(part).map(({ key, label, stageId, start, why }) => {
            const blocked = pickWhy ?? editWhy ?? why ?? (key === 'move' || key === 'hidden' ? guideWhy : null)
            return (
              <button key={key} type="button" className={key === 'move' && part && !part.seen && !guideWhy ? 'btn btn-primary' : 'btn'} disabled={blocked !== null} title={blocked ?? undefined}
                onClick={() => p.onEditor(stageId, p.method, undefined, start)}>{label}</button>
            )
          })}
        </div>
        {redrawPart ? (
          <PartRedrawConfirm part={redrawPart} pick={pick} why={redrawWhy} busy={busy} onSend={() => void sendRedraw()} onClose={() => setRedrawOpen(null)} />
        ) : (
          <button type="button" className="btn" disabled={pickWhy !== null || guideWhy !== null || busyWhy !== null} title={pickWhy ?? guideWhy ?? busyWhy ?? undefined}
            onClick={() => setRedrawOpen(part?.id ?? null)}>가려진 픽셀 다시 받기…</button>
        )}
      </section> : null}
      <section className="card pose-review" aria-label={reviewTitle}>
        <h2>{reviewTitle}</h2>
        {!p.display ? <div className="task-action-buttons">
          <button type="button" className="btn" disabled={editWhy !== null} onClick={() => p.onEditor(PARTS, p.method, undefined, { partId: part?.id })}>편집기에서 관절·부위 고치기</button>
        </div> : null}
        {p.display !== 'review' && weaponRow ? (
          <>
            <p className="hint">{weaponRow.text}</p>
            <p className="hint">{weaponRow.ok ? '지우면 손 끝 복원 · 부위의 픽셀 배치 유지' : '만든 뒤 관절 편집기에서 쥐는 곳과 끝 맞추기'}</p>
            <button type="button" className="btn" disabled={weaponWhy !== null} title={weaponWhy ?? undefined} onClick={() => void setWeapon(!weaponRow.ok)}>{weaponRow.ok ? '무기 관절 지우기' : '무기 관절 만들기'}</button>
          </>
        ) : null}
        {p.display !== 'tools' ? <p className="hint">부위 검토 · {!reviewed ? '아직 안 받음' : looks.length ? `지적 ${looks.length}개` : '지적 없음'}</p> : null}
        {p.display !== 'tools' && looks.length ? (
          <div className="pill-row" role="group" aria-label="검토 지적 고르기">
            {looks.map((check) => (
              <button key={checkKey(check)} type="button" className="pill" aria-pressed={checks.selected === checkKey(check)}
                onClick={() => { rigActions.clearPass(); checks.select(checks.selected === checkKey(check) ? null : checkKey(check)) }}>{lookText(check.text, bodyPartNames(parts.body))}</button>
            ))}
          </div>
        ) : null}
        {rigActions.cards}
      </section>
      {error ? <p className="hint hint-warn" role="alert">{error}</p> : null}
    </>
  )
}
