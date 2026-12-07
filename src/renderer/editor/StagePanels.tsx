import { useEffect, useState } from 'react'
import type { AssetRow } from '../../shared/api'
import type { EditorTarget } from '../../shared/editor'
import type { Proposal, StageCheck, StageView } from '../../shared/stages'

const TOUCH = '04-touch'

/** The stage the editor opened (04 손질 when none), with its checks, proposals and run, read again after every saved edit (docHash). */
export function useTouchStage(target: EditorTarget, docHash: string | null): StageView | null {
  const [stage, setStage] = useState<StageView | null>(null)
  useEffect(() => {
    let live = true
    void window.aixelStages.openStage({ root: target.root, assetId: target.assetId, stageId: target.stageId ?? TOUCH }).then((r) => live && r.stage && setStage(r.stage))
    return () => {
      live = false
    }
  }, [target, docHash])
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

export function OthersRow({ rows }: { rows: AssetRow[] }): React.JSX.Element {
  return (
    <div className="ed-others">
      <span className="dim-text ed-others-label">같은 라이브러리의 다른 캐릭터와 나란히</span>
      {rows.length === 0 ? <span className="dim-text">다른 캐릭터가 없습니다</span> : null}
      {rows.map((row) => (
        <figure key={row.assetId}>
          <span className="ed-preview-box ed-other-box" style={{ background: '#0b0f15' }}>
            {row.preview && row.previewSize ? <img src={row.preview} alt="" width={row.previewSize.width} height={row.previewSize.height} /> : null}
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

function Swatch({ color }: { color: string | null }): React.JSX.Element {
  return <span aria-hidden="true" className="ed-chip ed-chip-lg" style={{ background: color ?? 'transparent' }} />
}

export function CheckPanel({ stage, selected, onSelect, proposal, cell, remaining, onProposal, onTake, onSkip }: {
  stage: StageView | null
  selected: string | null
  onSelect: (id: string) => void
  /** The proposal being walked through, the cell shown now and how many cells of it are left to see. */
  proposal: Proposal | null
  cell: Proposal['cells'][number] | null
  remaining: number
  onProposal: (id: string) => void
  onTake: () => void
  onSkip: () => void
}): React.JSX.Element {
  const rows = numbered(stage)
  const blocks = (stage?.checks?.checks ?? []).filter((c) => c.level === 'block')
  const failing = blocks.filter((c) => !c.ok).length
  const head = !stage?.checks ? '아직 검사한 것이 없습니다' : failing > 0 ? `확정을 막는 검사 ${failing}개 · 확정 전에 고쳐 주세요` : `확정을 막는 검사 ${blocks.length}개 · 모두 통과`
  const proposals = stage?.proposals ?? []
  return (
    <section className="ed-checks">
      <div className="ed-history-head">
        <h2>검사</h2>
        <span className="dim-text">{head}</span>
      </div>
      <ol className="ed-check-list">
        {rows.map(({ n, check }) => (
          <li key={check.id}>
            <button type="button" className="ed-check-row" aria-pressed={selected === check.id} onClick={() => onSelect(check.id)}>
              <span className={check.level === 'block' ? 'ed-num ed-num-block' : 'ed-num'}>{n}</span>
              <span className="ed-check-label">
                {check.label}
                {check.proposalId ? ' · 정리 제안 있음' : ''}
              </span>
              <span className="dim-text">{check.amount}</span>
            </button>
          </li>
        ))}
      </ol>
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
