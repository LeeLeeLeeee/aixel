import { useState } from 'react'
import { partLabel } from '../../../core/methods/pixel/rigNames'
import type { PoseHiddenPart } from '../../../shared/characterTasks'
import { MANNEQUIN_STAGE } from '../../../shared/mannequin'
import { RUN_TOOL_LABELS, type RunChoice, type RunRigSnapshot, type RunStartRequest } from '../../../shared/runs'
import type { CellPoint, PartGuide, StageGraph, StageResult, StageTarget, StageView } from '../../../shared/stages'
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
  /** Its joint in the 관절 작업본, when that part has one. */
  point: CellPoint | null
}

export function posePartList(parts: StageView | undefined, rig: RunRigSnapshot | null): PosePart[] {
  return (parts?.partIds ?? []).map((id) => {
    const guide = parts?.partGuide?.find((part) => part.id === id)
    return {
      id, label: partLabel(id), color: guide?.color ?? null, seen: !!guide?.spans.length,
      point: rig?.bones.find((bone) => bone.id === id)?.pivot ?? null
    }
  })
}

export type PartEditorKey = 'joint' | 'pivot' | 'hidden' | 'move'

/**
 * 「편집기로 · …」 (시안 Pose, 계획 3.4 4): each opens the editor on the stage whose tool does it. Only 가려진 칸 goes
 * with the part (`hiddenPartId` turns 가려진 곳 보기 on); the other tools are picked in the editor until 3차 sends them.
 */
export function partEditorShortcuts(part: PosePart): { key: PartEditorKey; label: string; stageId: string; hiddenPartId: string | null; tool: string; why: string | null }[] {
  return [
    { key: 'joint', label: '편집기로 · 점 옮기기', stageId: JOINTS, hiddenPartId: null, tool: '관절', why: part.point ? null : '이 부위에는 관절 점이 없습니다.' },
    { key: 'pivot', label: '편집기로 · 도는 점 나누기', stageId: PARTS, hiddenPartId: null, tool: '도는 점', why: null },
    { key: 'hidden', label: '편집기로 · 가려진 칸 칠하기', stageId: PARTS, hiddenPartId: part.id, tool: '가려진 곳 보기', why: null },
    { key: 'move', label: '편집기로 · 부위 경계 고치기', stageId: PARTS, hiddenPartId: null, tool: '칸 옮기기', why: null }
  ]
}

/**
 * A7 「이 부위만 다시 받기」 (리드 전달 계약): a stage run on 부위 with `redraw-part` and the one part. The result comes
 * back as the run's partPictures and overlaps and is taken on the result screen; only that part's hidden cells change.
 */
export function redrawPartRequest(target: StageTarget, partId: string, choice: RunChoice, seenDraftHash: string): RunStartRequest {
  return { target, task: { kind: 'stage', rig: { job: 'redraw-part', parts: [partId] } }, worker: { type: 'cli', choice }, seenDraftHash }
}

/** A 부위 검토 지적 reads 「<part id> · what」: the part is named for the screen. */
export function lookText(text: string): string {
  const [part, ...rest] = text.split(' · ')
  return rest.length ? [partLabel(part), ...rest].join(' · ') : text
}

/** 「이 부위만 다시 받기…」 opened: what goes and to which AI, then 보내기 (공통 규칙: AI 실행은 고른 뒤 보내기). */
export function PartRedrawConfirm({ part, pick, why, busy, onSend, onClose }: {
  part: PosePart
  pick: ReturnType<typeof useRunChoice>
  why: string | null
  busy: boolean
  onSend: () => void
  onClose: () => void
}): React.JSX.Element {
  return (
    <fieldset className="pose-send" aria-label="이 부위만 다시 받기 확인">
      <legend>이 부위만 다시 받기 · 보내기 전 확인</legend>
      <p className="hint">보내는 것: 「{part.label}」 부위와 그 둘레 그림. 고른 부위의 가려진 칸만 바뀌고, 손질 그림과 같은 합친 그림은 그대로 둡니다. 직접 칠한 칸과 겹치면 받기 전에 칸마다 고릅니다.</p>
      <RunChoiceFields pick={pick} toolLabel="그릴 AI" />
      <div className="task-action-buttons">
        <button type="button" className="btn btn-primary" disabled={busy || why !== null} onClick={onSend}>보내기</button>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>그만두기</button>
      </div>
      <p className="hint" role="status">{why ?? `${RUN_TOOL_LABELS[pick.choice.tool]}에 보냅니다. 결과는 견주어 본 뒤 받거나 버립니다.`}</p>
    </fieldset>
  )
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

/** How many cells are hidden and how many of them are painted, said under the picture while the view is on. */
export function hiddenLine(parts: PoseHiddenPart[]): string {
  const spans = parts.flatMap(({ spans }) => spans)
  const all = spans.reduce((n, { width }) => n + width, 0)
  if (!all) return '가려진 칸 없음'
  const painted = spans.reduce((n, { width, painted }) => n + (painted ? width : 0), 0)
  return `가려진 칸 ${all}칸 · 칠한 칸 ${painted}칸, 빈 칸 ${all - painted}칸`
}

/** 부위 칩 (시안 Pose): colour dot, name, picked; hover and keyboard focus light the part up on the picture. */
export function PosePartChips({ parts, picked, onPick, onHover }: {
  parts: PosePart[]
  picked: string | null
  onPick: (id: string | null) => void
  onHover: (id: string | null) => void
}): React.JSX.Element {
  const unseen = parts.filter(({ seen }) => !seen).map(({ label }) => label)
  const pickedPart = parts.find(({ id }) => id === picked)
  return (
    <section className="card pose-part-list" aria-label="부위">
      <h2>부위 <span className="hint">· {parts.length}개</span></h2>
      <p className="hint" role="status">{pickedPart ? `고른 부위 · ${pickedPart.label}` : '고른 부위 없음'}</p>
      <div className="pill-row" role="group" aria-label="부위 고르기">
        {parts.map(({ id, label, color }) => (
          <button key={id} type="button" className="pill" aria-pressed={picked === id}
            onPointerEnter={() => onHover(id)} onPointerLeave={() => onHover(null)} onFocus={() => onHover(id)} onBlur={() => onHover(null)}
            onClick={() => onPick(picked === id ? null : id)}>
            {color ? <span aria-hidden="true" className="part-guide-dot" style={{ backgroundColor: color }} /> : null}
            {label}
          </button>
        ))}
      </div>
      <p className="hint">
        점의 색이 그림 위 부위 색입니다. 이름에 마우스를 올리면 그림에서 그 부위만 밝아지고, 누르면 고른 부위가 됩니다.
        {unseen.length ? ` ${unseen.join(', ')}${unseen.length > 1 ? '는' : '은'} 다른 부위에 모두 가려져 그림에 보이지 않습니다.` : ''}
      </p>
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
 * 「이 부위만 다시 받기…」, then 관절·부위 편집기, 무기 뼈 and 부위 검토. The review, 지적 고치기, 넘기기, 가려진 곳 그리기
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
  rig: RunRigSnapshot | null
  picked: string | null
  onPick: (id: string | null) => void
  onHover: (id: string | null) => void
  busy: boolean
  setBusy: (busy: boolean) => void
  setMessage: (text: string | null) => void
  reload: () => void
  onEditor: (stageId: string, method: string, note?: string, hiddenPartId?: string | null) => void
  onClassic?: (stageId: string) => void
  onOpenBody: (id: string, stageId: string) => void
}): React.JSX.Element {
  const { root, assetId, parts, busy, setBusy, setMessage } = p
  const target: StageTarget = { root, assetId, stageId: PARTS }
  const runs = useAssetRuns(root, assetId)
  const pick = useRunChoice()
  const checkSettings = useCheckSettings(target, 0)
  const [redrawOpen, setRedrawOpen] = useState<string | null>(null)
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
    stage: parts, traits, firstRun: false, sameAsLatest: !!parts.draft?.matchesLatest, runs, target, busy, once, setMessage, overlaps: [], cleanup: []
  })
  const applyStage = (result: StageResult): void => {
    if (!result.ok) setError(result.error)
    else setMessage(result.message)
    p.reload()
  }
  const rigActions = useRigActions({
    stage: parts, graph: p.graph, traits, stages: p.stages, runs, target, pickedWorker: pick, once, busy, going, waiting, checks, checkSettings,
    setMessage, applyStage, onGraphChanged: p.reload, onPartHover: p.onHover, ...poseRigLinks(p),
    onEditor: parts.def.editable ? (hiddenPartId) => p.onEditor(PARTS, p.method, undefined, hiddenPartId) : null
  })
  const busyWhy = rigActions.busyWhy

  const list = posePartList(parts, p.rig)
  const part = list.find(({ id }) => id === p.picked) ?? null
  const editable = parts.def.editable
  const editWhy = !editable ? '이 부위는 편집기에서 열 수 없습니다.' : busyWhy

  // 이 부위만 다시 받기: picked part and AI first, then 보내기 (공통 규칙: AI 실행 단추는 바로 보내지 않음).
  const redrawPart = redrawOpen && redrawOpen === part?.id ? part : null
  const redrawWhy = busyWhy ?? (!parts.draft ? '부위 작업본이 있을 때 보낼 수 있습니다.' : pick.why)
  const sendRedraw = (): Promise<void> => once(async () => {
    if (!redrawPart || !parts.draft || redrawWhy) return
    saveTool(pick.choice.tool)
    const started = await window.aixelRuns.startRun(redrawPartRequest(target, redrawPart.id, pick.choice, parts.draft.documentHash))
    if (!started.ok) return setError(started.error)
    setRedrawOpen(null)
    setMessage(started.message ?? `「${redrawPart.label}」 부위만 다시 받도록 보냈습니다.`)
    p.reload()
  })

  // 무기 뼈 (W56b): the 관절 draft's 「무기」 row and its one button.
  const weaponRow = p.joints?.checks?.checks.find(({ id }) => id === 'weapon') ?? null
  const weaponWhy = busyWhy ?? (!p.joints?.draft ? '관절 작업본이 있을 때 바꿀 수 있습니다.' : null)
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
      <PosePartChips parts={list} picked={p.picked} onPick={(id) => { p.onPick(id); setRedrawOpen(null) }} onHover={p.onHover} />
      <section className="card pose-picked" aria-label="고른 부위">
        <h2>고른 부위 <span className="hint">· {part ? part.label : '없음'}</span></h2>
        {part ? (
          <>
            <p className="hint">관절 점 · {part.point ? `(${part.point.x}, ${part.point.y})` : '없음'}{part.seen ? '' : ' · 그림에 보이지 않는 부위'}</p>
            <div className="task-action-buttons">
              {partEditorShortcuts(part).map(({ key, label, stageId, hiddenPartId, tool, why }) => (
                <button key={key} type="button" className="btn" disabled={editWhy !== null || why !== null} title={why ?? `편집기에서 「${tool}」 도구를 고릅니다`}
                  onClick={() => p.onEditor(stageId, p.method, `${part.label} · ${tool}`, hiddenPartId)}>{label}</button>
              ))}
            </div>
            <p className="hint">{editWhy ?? '편집기를 그 단계로 엽니다. 가려진 칸은 이 부위의 가려진 곳 보기를 켜고 열고, 나머지는 편집기에서 단추 이름의 도구를 고릅니다.'}</p>
            {redrawPart ? (
              <PartRedrawConfirm part={redrawPart} pick={pick} why={redrawWhy} busy={busy} onSend={() => void sendRedraw()} onClose={() => setRedrawOpen(null)} />
            ) : (
              <>
                <button type="button" className="btn" disabled={busyWhy !== null} onClick={() => setRedrawOpen(part.id)}>이 부위만 다시 받기…</button>
                <p className="hint">누르면 바로 보내지 않습니다. 부위와 쓸 AI를 확인한 뒤 「보내기」를 눌러야 요청합니다.</p>
              </>
            )}
          </>
        ) : <p className="hint">위에서 부위를 고르면 그 부위의 관절 점과 편집기 단추가 나옵니다.</p>}
      </section>
      <section className="card pose-review" aria-label="관절, 무기, 부위 검토">
        <h2>관절, 무기, 부위 검토</h2>
        <div className="task-action-buttons">
          <button type="button" className="btn" disabled={editWhy !== null} onClick={() => p.onEditor(PARTS, p.method)}>편집기에서 관절·부위 고치기</button>
        </div>
        <p className="hint">부위 편집기에서 붙는 점, 도는 점, 경계, 가려진 칸을 모두 고칩니다. 점을 옮기면 앱이 부위를 다시 자르고, 칠해 둔 가려진 칸이 걸리면 멈추고 묻습니다.</p>
        {weaponRow ? (
          <>
            <p className="hint">무기 뼈 · {weaponRow.text}</p>
            <button type="button" className="btn" disabled={weaponWhy !== null} onClick={() => void setWeapon(!weaponRow.ok)}>{weaponRow.ok ? '무기 뼈 빼기' : '무기 뼈 더하기'}</button>
            <p className="hint">{weaponWhy ?? (weaponRow.ok ? '무기 뼈와 무기 끝을 지우고 손 끝 칸을 되살립니다.' : '손 끝에 무기 뼈를 만듭니다.')}</p>
          </>
        ) : null}
        <p className="hint">부위 검토 · {!reviewed ? '아직 안 받음' : looks.length ? `지적 ${looks.length}개` : '지적 없음'}</p>
        {looks.length ? (
          <div className="pill-row" role="group" aria-label="검토 지적 고르기">
            {looks.map((check) => (
              <button key={checkKey(check)} type="button" className="pill" aria-pressed={checks.selected === checkKey(check)}
                onClick={() => { rigActions.clearPass(); checks.select(checks.selected === checkKey(check) ? null : checkKey(check)) }}>{lookText(check.text)}</button>
            ))}
          </div>
        ) : null}
        <p className="hint">검토는 누를 때만 다른 모델에 요청합니다. 지적을 고르면 그 부위만 다시 받거나, 까닭을 적고 넘길 수 있습니다.</p>
        {rigActions.cards}
      </section>
      {error ? <p className="hint hint-warn" role="alert">{error}</p> : null}
    </>
  )
}
