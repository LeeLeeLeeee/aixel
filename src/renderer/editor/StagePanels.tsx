import { useEffect, useId, useMemo, useState } from 'react'
import type { AssetRow } from '../../shared/api'
import type { EditorTarget } from '../../shared/editor'
import type { Proposal, StageCheck, StageView } from '../../shared/stages'
import { rowOffKey, settingByKey } from '../../shared/checkSettings'
import { CompareView, type CompareMode } from '../stage/Picture'
import { isEnded } from '../stage/words'
import { checksStale } from '../stage/useStageChecks'
import type { RunView } from '../../shared/runs'
import { KIND_JUDGED_STAGES } from '../../shared/kinds'
import { DIRECTIONS_STAGE } from '../../shared/rig'
import { cellsCanvas } from './paint'

const TOUCH = '04-touch'

/**
 * The stage the editor opened (04 손질 when none), with its checks, proposals and run, read again after every saved edit
 * (docHash) and after a check is turned off or on (`revision`, M19).
 */
export function useTouchStage(target: EditorTarget, docHash: string | null, revision = 0): StageView | null {
  const [stage, setStage] = useState<StageView | null>(null)
  useEffect(() => {
    let live = true
    void window.aixelStages.openStage({ root: target.root, assetId: target.assetId, stageId: target.stageId ?? TOUCH }).then((r) => live && r.stage && setStage(r.stage))
    return () => {
      live = false
    }
  }, [target, docHash, revision])
  useEffect(() => {
    let live = true
    const off = window.aixelStages.onStageChanged((s) => {
      // Only the stage this editor opened: a 04 change must not replace the 05 or 06 checks (흠 17).
      if (live && s.assetId === target.assetId && s.def.id === (target.stageId ?? TOUCH)) setStage(s)
    })
    return () => {
      live = false
      off()
    }
  }, [target])
  return stage
}

/** 「다시 검사」 in the check drawer: why it is off (or null), the last failed check run, and the press. */
export interface EditorRecheck { why: string | null; note: string | null; onRun: () => void }

/**
 * W70b 17번: 「다시 검사」 in the editor, as under the stage screen's checks (useStageChecks): the app's checks on the draft
 * now, queued like any run. The drawer reads the new rows when the run ends (onStageChanged).
 */
export function useEditorRecheck(stage: StageView | null, runs: RunView[], target: EditorTarget, draftHash: string | undefined): EditorRecheck | null {
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!stage?.checks || stage.def.id === DIRECTIONS_STAGE || !(stage.def.editable || KIND_JUDGED_STAGES.includes(stage.def.id))) return null
  const checkRun = runs.filter((r) => r.target.stageId === stage.def.id && r.task.kind === 'check' && r.worker.type === 'app').sort((a, b) => b.number - a.number)[0] ?? null
  const checking = checkRun !== null && !isEnded(checkRun)
  // W70b 리뷰 4: the stage screen's own condition (a tileset without its 「이어 붙인 섬」 picture included).
  const stale = checksStale(stage) || draftHash !== stage.draft?.documentHash
  return {
    why: checking ? '검사 중…' : sending ? '보내는 중…' : !draftHash ? '검사할 작업본 없음' : !stale ? '검사 값 모두 지금 작업본 것' : null,
    note: error ?? (!checking && checkRun?.state === 'failed' ? `실행 ${checkRun.number} 검사 실패 · ${checkRun.failure?.reason ?? '까닭 없음'}` : null),
    onRun: () => {
      if (!draftHash || sending) return
      setSending(true)
      setError(null)
      void window.aixelRuns.startRun({
        target: { root: target.root, assetId: target.assetId, stageId: stage.def.id },
        task: { kind: 'check', question: '알림 검사를 지금 작업본으로 다시 합니다' },
        worker: { type: 'app', job: 'script', name: `${stage.def.label} 검사` },
        seenDraftHash: draftHash
      }).then((started) => { if (!started.ok) setError(started.error) }, (err: unknown) => setError(err instanceof Error ? err.message : String(err)))
        .finally(() => setSending(false))
    }
  }
}

/** Other characters of the library, to see the size side by side at 1×. */
export function useOtherCharacters(target: EditorTarget, allKinds = false): AssetRow[] {
  const [rows, setRows] = useState<AssetRow[]>([])
  useEffect(() => {
    let current = true
    void window.aixel.currentLibrary().then((r) => {
      if (!current || !r.ok || r.library.root !== target.root) return
      const assets = r.library.assets.filter((a) => a.assetId !== target.assetId && a.preview && a.previewSize &&
        (allKinds || a.kindLabel === '캐릭터'))
      setRows(allKinds ? assets : assets.slice(0, 3))
    }, () => undefined)
    return () => { current = false }
  }, [target, allKinds])
  return rows
}

export function OthersRow({ rows, width, height, cells }: {
  rows: AssetRow[]
  width: number
  height: number
  cells: (string | null)[]
}): React.JSX.Element {
  const [mode, setMode] = useState<CompareMode>('split')
  const [opacity, setOpacity] = useState(50)
  const current = useMemo(() => mode === 'overlay' && rows.length ? cellsCanvas(width, height, cells).toDataURL() : null,
    [mode, rows.length, width, height, cells])
  return (
    <div className="ed-others">
      <div className="ed-preview-compare">
        <span className="dim-text">같은 라이브러리의 다른 캐릭터</span>
        {rows.length > 0 ? <CompareView pair mode={mode} setMode={setMode} opacity={opacity} setOpacity={setOpacity} separate="나란히" /> : null}
      </div>
      {rows.length === 0 ? <span className="dim-text">미리 볼 그림 있는 다른 캐릭터 없음</span> : null}
      {rows.map((row) => (
        <figure key={row.assetId}>
          <span className="ed-preview-box ed-other-box" style={{ background: '#0b0f15' }}>
            {row.preview && row.previewSize ? <img src={row.preview} alt="" width={row.previewSize.width} height={row.previewSize.height} /> : null}
            {current ? <img className="ed-preview-upper" src={current} alt="" width={width} height={height} style={{ opacity: opacity / 100 }} /> : null}
          </span>
          <figcaption>{row.name}</figcaption>
        </figure>
      ))}
    </div>
  )
}

export interface NumberedCheck {
  n: number
  check: StageCheck
}

/** Failing blocking checks first, then notices, numbered in that order (the canvas labels use the numbers). */
export function numbered(stage: StageView | null): NumberedCheck[] {
  const checks = stage?.checks?.checks ?? []
  const failing = checks.filter((c) => c.level === 'block' && !c.ok)
  const notices = checks.filter((c) => c.level === 'notice')
  return [...failing, ...notices].map((check, i) => ({ n: i + 1, check }))
}

/** The check line of the bottom bar and the drawer head: blocking checks, then the notices that found something. */
export function checkWords(stage: StageView | null): { head: string; notices: string | null; bar: string } {
  const checks = stage?.checks?.checks ?? []
  const blocks = checks.filter((c) => c.level === 'block')
  const failing = blocks.filter((c) => !c.ok).length
  const notes = checks.filter((c) => c.level === 'notice')
  const found = notes.filter((c) => !c.ok).length
  if (!stage?.checks) return { head: '아직 검사 없음', notices: null, bar: '아직 검사 없음' }
  const head = failing > 0 ? `확정을 막는 검사 ${failing}개 · 고친 뒤 확정` : `확정을 막는 검사 ${blocks.length}개 · 모두 통과`
  return {
    head,
    notices: notes.length ? `알리기만 하는 검사 ${notes.length}개 가운데 지적 ${found}개` : null,
    bar: `${failing > 0 ? `확정을 막는 검사 ${failing}개 못 넘음` : `확정을 막는 검사 ${blocks.length}개 모두 통과`}${found ? ` · 지적 ${found}개` : ''}`
  }
}

function Swatch({ label, color }: { label: string; color: string | null }): React.JSX.Element {
  const description = label + ' ' + (color ?? '투명')
  return <span role="img" aria-label={description} title={description} className="ed-chip ed-chip-lg" style={{ background: color ?? 'transparent' }} />
}

export function CheckPanel({ stage, compact = false, recheck, selected, onSelect, onShow, onCheckSetting, checkBusy, proposal, staleProposal, changedProposalCells, cell, remaining, onProposal, onTake, onSkip }: {
  stage: StageView | null
  compact?: boolean
  /** W70b 17번: 「다시 검사」 beside the head, or null where this stage has none. */
  recheck: EditorRecheck | null
  onCheckSetting: (key: string, on: boolean) => void
  checkBusy: boolean
  selected: string | null
  onSelect: (id: string) => void
  /** M18b 「그 칸 보기」: picks the check and brings its cells up large, out from under this drawer. */
  onShow: (id: string) => void
  /** The proposal being walked through, the cell shown now and how many cells of it are left to see. */
  proposal: Proposal | null
  staleProposal: boolean
  changedProposalCells: number
  cell: Proposal['cells'][number] | null
  remaining: number
  onProposal: (id: string) => void
  onTake: () => void
  onSkip: () => void
}): React.JSX.Element {
  const [all, setAll] = useState(false)
  const settingsId = useId()
  const rows = numbered(stage)
  const { head, notices } = checkWords(stage)
  // 23번: checks that found nothing fold into one line; the picked one stays in view.
  const passed = rows.filter(({ check }) => check.ok && check.id !== selected)
  const shown = all ? rows : rows.filter((row) => !passed.includes(row))
  const proposals = stage?.proposals.filter(({ cells }) => cells.length > 0) ?? []
  const off = stage?.checksOff ?? []
  const settings = stage ? [...new Set([
    ...rows.flatMap(({ check }) => {
      const key = rowOffKey(stage.def.id, check)
      return key === null ? [] : [key]
    }),
    ...off.map(({ key }) => key)
  ])] : []
  return (
    <section className={compact ? 'ed-checks ed-checks-compact' : 'ed-checks'}>
      <div className="ed-history-head">
        <h2>{compact ? `정리 제안 · ${proposal?.label ?? '검사'}` : '검사'}</h2>
        <span className="dim-text">{head}</span>
        {notices ? <span className="dim-text ed-check-notices">{notices}</span> : null}
      </div>
      {recheck ? (
        <div className="ed-check-recheck">
          <button type="button" className="ed-btn-sm" disabled={recheck.why !== null} title={recheck.why ?? undefined} onClick={recheck.onRun}>다시 검사</button>
          <span className="dim-text">{recheck.note ?? recheck.why ?? '다시 검사 필요'}</span>
        </div>
      ) : null}
      <ol className="ed-check-list">
        {shown.map(({ n, check }) => (
          <li key={check.id} className="ed-check-item">
            <button type="button" className="ed-check-row" aria-pressed={selected === check.id} onClick={() => onSelect(check.id)}>
              <span className={check.level === 'block' ? 'ed-num ed-num-block' : 'ed-num'}>{n}</span>
              <span className="ed-check-label">
                {check.label}
                {check.proposalId ? ' · 정리 제안 있음' : ''}
              </span>
              <span className="dim-text">{selected === check.id ? `${check.amount} · 보는 중` : check.amount}</span>
            </button>
            {check.cells.length ? (
              <button type="button" className="ed-btn-sm ed-check-show" aria-label={`${check.label} 그 픽셀 보기`} onClick={() => onShow(check.id)}>
                그 픽셀 보기
              </button>
            ) : null}
          </li>
        ))}
      </ol>
      {passed.length ? (
        <div className="ed-check-rest">
          <span className="dim-text">{all ? `통과한 검사 ${passed.length}개를 함께 보는 중` : `나머지 ${passed.length}개 통과`}</span>
          <button type="button" className="ed-btn-sm" aria-expanded={all} onClick={() => setAll(!all)}>{all ? '접기' : '펼치기'}</button>
        </div>
      ) : null}
      {settings.length ? (
        <div className="ed-check-settings">
          <button type="button" className="ed-btn-sm" popoverTarget={settingsId}>검사 설정</button>
          <div id={settingsId} className="ed-check-settings-pop" popover="auto" role="group" aria-label="검사 설정 · 이 에셋만">
            {settings.map((key) => (
              <label key={key}>
                <input type="checkbox" checked={!off.some((item) => item.key === key)} disabled={checkBusy}
                  onChange={(event) => onCheckSetting(key, event.currentTarget.checked)} />
                {settingByKey(key)?.label ?? key}
              </label>
            ))}
          </div>
        </div>
      ) : null}
      {off.length ? (
        <p className="dim-text ed-check-off">꺼 둔 검사 {off.length}개 · {off.map(({ label }) => label).join(', ')}</p>
      ) : null}
      {staleProposal && (proposal || proposals.length || changedProposalCells) ? (
        <p className="dim-text">지난 검사 제안 · 다시 검사하면 새로 계산</p>
      ) : null}
      {changedProposalCells ? <p className="dim-text">이미 바뀐 픽셀 {changedProposalCells}개 뺌</p> : null}
      <div className="ed-proposal">
        {proposal && cell ? (
          <>
            <Swatch label="원래 색" color={cell.before} />
            <span aria-hidden="true">→</span>
            <Swatch label="제안 색" color={cell.after} />
            <span className="ed-proposal-text">
              남은 {remaining}픽셀 · ({cell.x}, {cell.y})
            </span>
            <button type="button" className="ed-btn-sm" onClick={onTake}>
              이 픽셀 받기
            </button>
            <button type="button" className="ed-btn-sm" onClick={onSkip}>
              건너뛰기
            </button>
          </>
        ) : proposals.length === 0 ? (
          <span className="dim-text">{proposal ? '이 제안 모두 봄' : '정리 제안 없음'}</span>
        ) : (
          <>
            <span className="dim-text">{proposal ? '이 제안 모두 봄 ·' : '정리 제안 ·'}</span>
            {proposals.map((p) => (
              <button key={p.id} type="button" className="ed-btn-sm" onClick={() => onProposal(p.id)}>
                {p.label} {p.cells.length}픽셀
              </button>
            ))}
          </>
        )}
      </div>
    </section>
  )
}
