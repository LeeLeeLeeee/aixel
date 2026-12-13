import { useEffect, useMemo, useState } from 'react'
import type { AssetRow } from '../../shared/api'
import type { EditorTarget } from '../../shared/editor'
import type { Proposal, StageCheck, StageView } from '../../shared/stages'
import { rowOffKey } from '../../shared/checkSettings'
import { CompareView, type CompareMode } from '../stage/Picture'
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

/** Other characters of the library, to see the size side by side at 1×. */
export function useOtherCharacters(target: EditorTarget): AssetRow[] {
  const [rows, setRows] = useState<AssetRow[]>([])
  useEffect(() => {
    void window.aixel.currentLibrary().then((r) => {
      if (!r.ok) return
      setRows(r.library.assets.filter((a) => a.assetId !== target.assetId && a.kindLabel === '캐릭터' && a.preview && a.previewSize).slice(0, 3))
    })
  }, [target])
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
      {rows.length === 0 ? <span className="dim-text">미리 볼 그림이 있는 다른 캐릭터가 없습니다</span> : null}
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
  if (!stage?.checks) return { head: '아직 검사한 것이 없습니다', notices: null, bar: '아직 검사 없음' }
  const head = failing > 0 ? `확정을 막는 검사 ${failing}개 · 확정 전에 고쳐 주세요` : `확정을 막는 검사 ${blocks.length}개 · 모두 통과`
  return {
    head,
    notices: notes.length ? `알리기만 하는 검사 ${notes.length}개 가운데 지적 ${found}개` : null,
    bar: `${failing > 0 ? `확정을 막는 검사 ${failing}개 못 넘음` : `확정을 막는 검사 ${blocks.length}개 모두 통과`}${found ? ` · 지적 ${found}개` : ''}`
  }
}

function Swatch({ color }: { color: string | null }): React.JSX.Element {
  return <span aria-hidden="true" className="ed-chip ed-chip-lg" style={{ background: color ?? 'transparent' }} />
}

export function CheckPanel({ stage, selected, onSelect, onShow, onCheckSetting, checkBusy, proposal, staleProposal, changedProposalCells, cell, remaining, onProposal, onTake, onSkip }: {
  stage: StageView | null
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
  const rows = numbered(stage)
  const { head, notices } = checkWords(stage)
  // 23번: checks that found nothing fold into one line; the picked one stays in view.
  const passed = rows.filter(({ check }) => check.ok && check.id !== selected)
  const shown = all ? rows : rows.filter((row) => !passed.includes(row))
  const proposals = stage?.proposals.filter(({ cells }) => cells.length > 0) ?? []
  return (
    <section className="ed-checks">
      <div className="ed-history-head">
        <h2>검사</h2>
        <span className="dim-text">{head}</span>
        {notices ? <span className="dim-text ed-check-notices">{notices}</span> : null}
      </div>
      <ol className="ed-check-list">
        {shown.map(({ n, check }) => {
          const offKey = stage ? rowOffKey(stage.def.id, check) : null
          return (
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
                <button type="button" className="ed-btn-sm ed-check-show" aria-label={`${check.label} 그 칸 보기`} onClick={() => onShow(check.id)}>
                  그 칸 보기
                </button>
              ) : null}
              {offKey ? (
                <button type="button" className="ed-btn-sm ed-check-show" disabled={checkBusy} aria-label={`${check.label} 이 검사 끄기`}
                  onClick={() => onCheckSetting(offKey, false)}>
                  이 검사 끄기
                </button>
              ) : null}
            </li>
          )
        })}
      </ol>
      {passed.length ? (
        <div className="ed-check-rest">
          <span className="dim-text">{all ? `통과한 검사 ${passed.length}개를 함께 보는 중` : `나머지 ${passed.length}개 통과`}</span>
          <button type="button" className="ed-btn-sm" aria-expanded={all} onClick={() => setAll(!all)}>{all ? '접기' : '펼치기'}</button>
        </div>
      ) : null}
      {stage?.checksOff?.length ? (
        <p className="dim-text ed-check-off">
          꺼 둔 검사 {stage.checksOff.length}개 ·{' '}
          {stage.checksOff.map(({ key, label }) => (
            <span key={key} className="ed-check-off-item">
              {label}{' '}
              <button type="button" className="ed-btn-sm" disabled={checkBusy} aria-label={`${label} 다시 켜기`} onClick={() => onCheckSetting(key, true)}>
                다시 켜기
              </button>
            </span>
          ))}
        </p>
      ) : null}
      {staleProposal && (proposal || proposals.length || changedProposalCells) ? (
        <p className="dim-text">마지막 검사 때 제안입니다 · 다시 검사하면 새로 계산합니다</p>
      ) : null}
      {changedProposalCells ? <p className="dim-text">이미 바뀐 칸 {changedProposalCells}개는 뺐습니다</p> : null}
      <div className="ed-proposal">
        {proposal && cell ? (
          <>
            <Swatch color={cell.before} />
            <span aria-hidden="true">→</span>
            <Swatch color={cell.after} />
            <span className="ed-proposal-text">
              남은 {remaining}칸 · ({cell.x}, {cell.y})
            </span>
            <button type="button" className="ed-btn-sm" onClick={onTake}>
              이 칸 받기
            </button>
            <button type="button" className="ed-btn-sm" onClick={onSkip}>
              건너뛰기
            </button>
          </>
        ) : proposals.length === 0 ? (
          <span className="dim-text">{proposal ? '이 제안의 칸을 모두 봤습니다' : '정리 제안이 없습니다'}</span>
        ) : (
          <>
            <span className="dim-text">{proposal ? '이 제안의 칸을 모두 봤습니다 ·' : '정리 제안 ·'}</span>
            {proposals.map((p) => (
              <button key={p.id} type="button" className="ed-btn-sm" onClick={() => onProposal(p.id)}>
                {p.label} {p.cells.length}칸
              </button>
            ))}
          </>
        )}
      </div>
    </section>
  )
}
