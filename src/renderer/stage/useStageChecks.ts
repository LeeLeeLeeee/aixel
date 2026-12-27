import { useEffect, useMemo, useRef, useState } from 'react'
import { bodyPartNames, lookCheckText } from '../../shared/bodyWords'
import { TILESET_FINISH_STAGE } from '../../shared/tileKinds'
import { KIND_JUDGED_STAGES } from '../../shared/kinds'
import { cleanCellSpans, type OverlapCell, type RunChoice, type RunView } from '../../shared/runs'
import type { CellPoint, StageTarget, StageView } from '../../shared/stages'
import { checkSuperseded, RUN_DRAFT_CHANGED } from '../../shared/checkSuperseded'
import { checkKey, numberChecks, type NumberedCheck } from './Cards'
import type { Mark } from './Picture'
import type { CleanRule, StageTraits } from './stageModel'
import { failureWords } from './todoRows'
import { errorText } from './useRunReview'
import { isEnded, sheetCell } from './words'

/**
 * Whether 다시 검사 has something to do, on the stage screen and in the editor alike. Rows judged on another picture say
 * so in their amount (core: recheck.ts staleChecks). M52-8: a tileset judged before the island picture existed has
 * none; 다시 검사 lays it, so it must not be off.
 */
export function checksStale(stage: StageView): boolean {
  const panel = stage.kindPanel
  const noIsland = panel?.finish?.kind === 'tileset' && stage.def.id === TILESET_FINISH_STAGE && !panel.review.some(({ label }) => label === '이어 붙인 섬')
  return noIsland || (stage.checks?.checks ?? []).some((c) => c.amount === '다시 검사 필요'
    || ((panel?.copiedFrom || panel?.finish?.kind === 'poses' || (panel?.finish?.kind === 'item' && !!panel.finish.grip)) && c.id === 'finish-run' && !c.ok))
}

/**
 * W75real-10: a run result taken on a 관절 or 부위 stage makes a new draft whose script checks (부스러기) are not judged
 * yet, which blocks 확정 until 다시 검사. The draft to check right after accepting, or null.
 */
export function recheckAfterAccept(stage: StageView, rig: boolean): string | null {
  return rig && stage.draft && checksStale(stage) ? stage.draft.documentHash : null
}

/**
 * Why the app's last check could not run, in one line beside 다시 검사: the first sentence of what stopped it (the run's
 * own reason only says that the script failed). Null for a check that an edit replaced: that is no failure.
 */
export function checkFailure(run: RunView | null | undefined): string | null {
  if (run?.state !== 'failed' || checkSuperseded(run.failure?.detail)) return null
  const reason = run.failure?.reason || '까닭을 남기지 않았습니다.'
  const words = failureWords(run.failure?.detail, null, reason).reason
  return `검사 실패 · ${words.split(/(?<=\.)\s|\n/)[0]}`
}

/** 다시 검사 beside the check list: why it is off (or null), the last failed check run, and the press. */
export interface Recheck { why: string | null; note: string | null; onRun: () => void }

/**
 * The stage's check rows as the screen uses them: the row picked (its marks on the picture and 고른 곳 확대), 다시 검사
 * (pressed, or run once by itself where a draft waits for its checks), and a check run's state.
 */
export interface StageChecks {
  selected: string | null
  select: (key: string | null) => void
  chosen: NumberedCheck | null
  chosenCleanup: CleanRule | null
  /** The picked row's cells or areas on the picture; with none picked, every row's areas. */
  marks: Mark[]
  /** 07: the picture of the picked row's direction, to zoom into. */
  preview: string | null
  /** The app's last check run (다시 검사) on this stage, and whether it still goes. */
  checkRun: RunView | null
  checking: boolean
  recheck: Recheck | null
  /** A check run on the draft: the app's checks, or with `review` the other model's review of the picture. */
  runCheck: (review?: RunChoice | null, draftHash?: string) => Promise<void>
  /** Values just saved on this draft are checked at once (as an accepted run is), once per draft. */
  checkSaved: (draftHash: string) => void
  zoom: { title: string | null; text: string; cell: CellPoint | null }
  /** 고른 곳 확대 shows only where something points at a cell. */
  zoomable: boolean
}

export function useStageChecks({ stage, traits, firstRun, sameAsLatest, runs, target, busy, once, setMessage, overlaps, cleanup, initialSelected = null }: {
  stage: StageView
  traits: StageTraits
  firstRun: boolean
  sameAsLatest: boolean
  runs: RunView[]
  target: StageTarget
  busy: boolean
  once: (job: () => Promise<void>) => Promise<void>
  setMessage: (message: string | null) => void
  /** The waiting result's 겹친 칸: the first one is zoomed into while no row is picked. */
  overlaps: OverlapCell[]
  cleanup: CleanRule[]
  initialSelected?: string | null
}): StageChecks {
  const [selected, select] = useState<string | null>(initialSelected)

  // ── 검사 표시 ──
  const numbered = numberChecks(stage.checks)
  const allNumbered = [...numbered.failing, ...numbered.notices]
  const chosen = allNumbered.find((n) => checkKey(n.check) === selected) ?? null
  const chosenCleanup = cleanup.find(({ key }) => key === selected) ?? null
  const cleanupSpans = useMemo(() => chosenCleanup?.cells.flatMap(cleanCellSpans) ?? [], [chosenCleanup])
  const firstSpan = cleanupSpans[0]
  const cleanupCell = firstSpan ? { x: firstSpan.x, y: firstSpan.y } : null
  // 07: a check names its direction's frame; zoom into that picture, not the document's first cut.
  const preview = chosen?.check.frameId ? stage.directionPictures?.find((d) => d.frameId === chosen.check.frameId)?.preview ?? null : null
  const areaRows = chosen ? [chosen] : allNumbered.filter(({ check }) => check.areas?.length)
  const areaMarks: Mark[] = areaRows.flatMap(({ check, n }) => (check.areas ?? []).slice(0, 40).map((area, i) => ({
    key: `area-${check.id}-${i}`, cell: area, width: area.width, height: area.height, label: i === 0 ? `${n} ${check.label}` : null, strong: true
  })))
  const marks: Mark[] = chosenCleanup
    ? cleanupCell ? [{ key: chosenCleanup.key, cell: cleanupCell, spans: cleanupSpans, label: chosenCleanup.label, strong: true }] : []
    : areaMarks.length ? areaMarks : chosen
    ? chosen.check.cells.slice(0, 40).flatMap((at, i) => {
      const cell = sheetCell(stage.frameSheet, chosen.check.frameId, at)
      return cell ? [{ key: `c${i}`, cell, label: i === 0 ? `${chosen.n} ${chosen.check.label}` : null, strong: true }] : []
    })
    : []

  // ── 다시 검사 (04): the app's Python checks on the draft now, queued like any run, no version made ──
  const checkRun = runs.filter((r) => r.target.stageId === stage.def.id && r.task.kind === 'check' && r.worker.type === 'app').sort((a, b) => b.number - a.number)[0] ?? null
  const [autoStarting, setAutoStarting] = useState(false)
  const checking = autoStarting || (checkRun !== null && !isEnded(checkRun))
  const checkWasSuperseded = checkRun?.state === 'failed' && checkSuperseded(checkRun.failure?.detail)
  const stale = checksStale(stage)
  // 다시 검사 also on finishing stages (05, 06): their 마무리 검사 row says 「다시 검사 필요」 once the draft changed.
  const recheck = !traits.directions && (stage.def.editable || KIND_JUDGED_STAGES.includes(stage.def.id)) && stage.checks && !firstRun ? {
    why: checking ? '검사 중' : busy ? '보내는 중' : !stage.draft ? '작업본 없음' : !stale ? '검사 최신' : null,
    note: checking ? null : checkFailure(checkRun),
    onRun: () => void runCheck()
  } : null
  const startCheck = async (review: RunChoice | null, draftHash: string, auto = false): Promise<void> => {
    // A start the main process rejected is only in the error log; the screen says why too.
    const started = await window.aixelRuns.startRun({
      target, task: { kind: 'check', question: review ? '지금 작업본의 그림을 검토합니다' : '알림 검사를 지금 작업본으로 다시 합니다' },
      worker: review ? { type: 'cli', choice: review } : { type: 'app', job: 'script', name: `${stage.def.label} 검사` },
      seenDraftHash: draftHash
    }).catch((error: unknown) => ({ ok: false as const, error: errorText(error) }))
    // The person pressed nothing, and the newer draft gets its own automatic check.
    if (!started.ok && !(auto && started.error === RUN_DRAFT_CHANGED)) setMessage(started.error)
  }
  const runCheck = async (review: RunChoice | null = null, draftHash = stage.draft?.documentHash): Promise<void> => {
    if (!draftHash) return
    await once(() => startCheck(review, draftHash))
  }
  // W144: not through `once`. It locks the screen, and a press the person made at that moment was dropped without a word.
  const startAuto = async (draftHash: string): Promise<void> => {
    setAutoStarting(true)
    await startCheck(null, draftHash, true)
    setAutoStarting(false)
  }
  // 흠 23: a finishing stage that opens with 「다시 검사 필요」 (05 started again from a new 04, which keeps its values)
  // checks itself once per draft, as a save does. A failed check stays beside 다시 검사, except that a check
  // superseded by an edit must not stop automatic checking of the new draft (including on older run records).
  const autoChecked = useRef(new Set<string>())
  const autoCheck = KIND_JUDGED_STAGES.includes(stage.def.id) && recheck?.why === null &&
    (checkRun?.state !== 'failed' || checkWasSuperseded) && stage.draft
    ? stage.draft.documentHash : null
  useEffect(() => {
    if (!autoCheck || autoChecked.current.has(autoCheck)) return
    autoChecked.current.add(autoCheck)
    void startAuto(autoCheck)
  }, [autoCheck])
  // A rig stage brought in by migration (or confirmed elsewhere) has no script checks under its draft yet. When the
  // draft is the confirmed version unchanged, 다시 검사 runs once on opening instead of a red 「다시 검사 필요」.
  const rigAutoCheck = (traits.parts || traits.directionParts || traits.joints) && sameAsLatest && !stage.heldWhy && recheck?.why === null &&
    (checkRun?.state !== 'failed' || checkWasSuperseded) && stage.draft ? stage.draft.documentHash : null
  useEffect(() => {
    if (!rigAutoCheck || autoChecked.current.has(rigAutoCheck)) return
    autoChecked.current.add(rigAutoCheck)
    void startAuto(rigAutoCheck)
  }, [rigAutoCheck])
  const checkSaved = (draftHash: string): void => {
    autoChecked.current.add(draftHash)
    void runCheck(null, draftHash)
  }

  // ── 고른 곳 확대 ──
  const zoom = (() => {
    if (chosenCleanup && cleanupCell) {
      return { title: `${chosenCleanup.label} (${cleanupCell.x}, ${cleanupCell.y})`, text: `바뀐 픽셀 ${chosenCleanup.count}`, cell: cleanupCell }
    }
    if (chosen) {
      const cell = chosen.check.cells[0] ?? chosen.check.areas?.[0] ?? null
      const where = cell ? ` (${cell.x}, ${cell.y})` : ''
      // W66 U13: a check measured on the whole picture (키, 원본 격자) points at no cell; the card says so.
      // W75: a 부위 검토 지적 keeps its part id for 「이 부위만 다시」; the card names the part.
      const said = chosen.check.id.startsWith('look-') ? lookCheckText(chosen.check.text, bodyPartNames(stage.body)) : chosen.check.text
      const text = cell ? said : `${said} · 그림 전체`
      return { title: `${chosen.n} ${chosen.check.label}${where}`, text, cell }
    }
    const firstOverlap = overlaps[0]
    if (firstOverlap) {
      return {
        title: `겹친 픽셀 (${firstOverlap.x}, ${firstOverlap.y})`,
        text: `내 것 ${firstOverlap.mine ?? '투명'} · AI 것 ${firstOverlap.ai ?? '투명'}`,
        cell: { x: firstOverlap.x, y: firstOverlap.y }
      }
    }
    const text = traits.mannequin || traits.joints || traits.parts ? '확대할 픽셀 검사 선택' : ''
    return { title: null, text, cell: null }
  })()
  // M20 17: 고른 곳 확대 only where something points at a cell; where it does, it keeps its place so picking moves nothing.
  const zoomable = !!chosen || !!overlaps.length || cleanup.some(({ cells }) => cells.length > 0) ||
    (stage.checks?.checks.some((check) => check.cells.length > 0 || (check.areas?.length ?? 0) > 0) ?? false)

  return { selected, select, chosen, chosenCleanup, marks, preview, checkRun, checking, recheck, runCheck, checkSaved, zoom, zoomable }
}
