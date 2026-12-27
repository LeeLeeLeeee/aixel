/**
 * W74 B0: the stage screen's pieces the character task screens use too (지난 실행, 비교 방식, 판 줄, 시안).
 * Moved out of StageScreen.tsx unchanged; both screens import them from here.
 */
import { useCallback, useRef, useState } from 'react'
import { RUN_TOOL_LABELS, type RunTool, type RunView } from '../../../shared/runs'
import type { StageView } from '../../../shared/stages'
import { usePopClose } from '../usePopClose'
import { Mini, type Backdrop, type CompareMode } from '../Picture'
import { refText } from '../stageModel'
import { canvasWords, josa, workerLabel } from '../words'

export type CompareWith = { kind: 'version'; version: number } | { kind: 'input' }

export function PastRuns({ runs, inCanvasBar = false }: { runs: RunView[]; inCanvasBar?: boolean }): React.JSX.Element | null {
  if (!runs.length && !inCanvasBar) return null
  return (
    <details className="card stage-history">
      <summary>{!inCanvasBar && '더 보기 '}<span className="hint">{canvasWords.pastRuns} {runs.length}개</span></summary>
      {runs.length === 0 && <p className="hint">실행 기록 없음</p>}
      <ul>
        {runs.map((entry) => (
          <li key={entry.runId}>
            실행 {entry.number} · {workerLabel(entry.worker, true)} · {entry.state === 'failed' ? '실패' : entry.state === 'canceled' ? '취소함' : '끝남'}
            {entry.failure ? <p className="hint">{entry.failure.reason}{entry.failure.detail ? ` · ${entry.failure.detail}` : ''}</p> : null}
          </li>
        ))}
      </ul>
    </details>
  )
}

export function CompareControls({ available, active, splitOnly, hideWipe, pixel, onPick }: {
  available: boolean
  active: CompareMode | null
  splitOnly: boolean
  hideWipe: boolean
  pixel: boolean
  onPick: (mode: CompareMode) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDetailsElement>(null)
  const close = useCallback(() => setOpen(false), [])
  usePopClose(available && open, menu, close)
  const moreMode = active === 'split' ? '나란히' : active === '1x' ? '1배 나란히' : null
  return (
    <div className="seg" role="group" aria-label="비교 방식" style={{ visibility: available ? 'visible' : 'hidden' }}>
      <button type="button" hidden={hideWipe} aria-pressed={active === 'wipe'} disabled={!available || splitOnly} onClick={() => onPick('wipe')}>
        밀어 보기
      </button>
      <button type="button" aria-pressed={active === 'overlay'} disabled={!available} onClick={() => onPick('overlay')}>
        겹쳐 보기
      </button>
      <details className="compare-more" ref={menu} open={available && open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className="btn btn-sm" data-active={moreMode !== null}>더 보기{moreMode ? ` · ${moreMode}` : ''}</summary>
        <div className="stage-list-pop" role="group" aria-label="나란히 보기 방식">
          <button type="button" aria-pressed={active === 'split'} disabled={!available} onClick={() => onPick('split')}>나란히</button>
          {pixel ? <button type="button" aria-pressed={active === '1x'} disabled={!available || splitOnly} onClick={() => onPick('1x')}>1배 나란히</button> : null}
        </div>
      </details>
    </div>
  )
}

/** Where a version came from. W74 wfix 23: without an input only 1판 is 「처음 판」; a later one was painted from the one before. */
export function versionSource(v: Pick<StageView['versions'][number], 'version' | 'inputs'>, labels: Map<string, string>): string {
  if (v.inputs[0]) return `${refText(v.inputs[0], labels)}에서 만듦`
  return v.version === 1 ? '처음 판' : '앞 판을 직접 고침'
}

export function VersionStrip({ stage, labels, startedPreview, activeCompare, onCompare, locked, confirmedAs, countCells = true, draftWords = null, draftChanges = '' }: {
  stage: StageView
  labels: Map<string, string>
  startedPreview: string | null
  activeCompare: CompareWith | null
  onCompare: (c: CompareWith) => void
  /** Why the version buttons are off now (another comparison is on screen), or null. */
  locked: string | null
  /** The version the draft or picked candidate is (확정 직후), or null while there is something to confirm. */
  confirmedAs: number | null
  /** 3D drafts are scenes, not cells: their card leaves the cell count out. */
  countCells?: boolean
  /** W66 At1-8: what the draft is in place of 「…에서 시작 · 고친 칸」 (가져온 그림 · 방향 1 · 컷 2장); the state stays. */
  draftWords?: string | null
  draftChanges?: string
}): React.JSX.Element {
  const state = confirmedAs ? `${confirmedAs}판으로 확정함` : '확정 전'
  const startedFrom = stage.draft?.startedFrom ?? null
  const fromOther = startedFrom && startedFrom.stageId !== stage.def.id ? startedFrom : null
  const versions = [...stage.versions].reverse()
  const [moreOpen, setMoreOpen] = useState(false)
  const menu = useRef<HTMLDetailsElement>(null)
  const close = useCallback(() => setMoreOpen(false), [])
  usePopClose(moreOpen, menu, close)
  const moreVersions = (cards: React.ReactNode, count: number): React.JSX.Element => (
    <details className="versions-more" ref={menu} open={moreOpen} onToggle={(e) => setMoreOpen(e.currentTarget.open)}>
      <summary className="btn btn-sm" aria-label={`더 보기: 확정한 판 ${count}개`}>더 보기</summary>
      <div className="stage-list-pop" role="group" aria-label="지난 판">{cards}</div>
    </details>
  )
  if (stage.def.candidates) {
    const picked = stage.design?.candidates.find((c) => c.id === stage.design?.pickedId) ?? null
    return (
      <div className="versions">
        <div className="ver-card ver-static">
          <Mini src={picked?.preview ?? null} width={112} height={60} />
          <span>
            <span className="strong">고른 시안</span>
            <span className="ver-line">{picked ? `시안 ${picked.number}` : '아직 고르지 않음'}</span>
            <span className="ver-line">{picked ? state : ' '}</span>
          </span>
        </div>
        <p className="hint">
          {stage.versions.length === 0
            ? '확정한 판 없음'
            : `확정한 판 ${stage.versions.length}개 · 최신 ${stage.versions.at(-1)?.version}판`}
        </p>
        {versions.length ? moreVersions(versions.map((v) => (
          <div className="ver-card ver-static" key={v.version}>
            <Mini src={v.preview} width={56} height={60} />
            <span><strong>{v.version}판</strong><span className="ver-line">{formatDay(v.committedAt)} 확정</span></span>
          </div>
        )), versions.length) : null}
      </div>
    )
  }
  const versionButton = (v: StageView['versions'][number]): React.JSX.Element => {
    const on = activeCompare?.kind === 'version' && activeCompare.version === v.version
    return (
      <button key={v.version} type="button" className="ver-card" aria-pressed={on} disabled={locked !== null} title={locked ?? undefined} onClick={() => onCompare({ kind: 'version', version: v.version })}>
        <Mini src={v.preview} width={56} height={60} />
        <span>
          <span className="strong">
            {v.version}판
            {on ? ' · 비교 중' : ''}
          </span>
          <span className="ver-line">{versionSource(v, labels)}</span>
          {v.confirmNote ? <span className="ver-line">확정 까닭 「{v.confirmNote.reason}」</span> : null}
          <span className="ver-line" title={v.checksOff?.length ? `확정할 때 꺼 둔 검사: ${v.checksOff.map(({ label }) => label).join(', ')}` : undefined}>
            {v.exported ? '게임에 보냄' : `${formatDay(v.committedAt)} 확정`}{v.outputChange === 'same-settings-rerender' ? ' · 설정 같음, 다시 렌더함' : ''}
            {/* M19: the checks turned off when it was confirmed; the card keeps its height, so on the same line. */}
            {v.checksOff?.length ? ` · 꺼 둔 검사 ${v.checksOff.slice(0, 2).map(({ label }) => label).join(', ')}${v.checksOff.length > 2 ? ` 외 ${v.checksOff.length - 2}개` : ''}` : ''}
          </span>
        </span>
      </button>
    )
  }
  return (
    <div className="versions">
      {stage.draft ? (
        <div className="ver-card ver-static">
          <Mini src={stage.draft.preview} width={112} height={60} />
          <span>
            <span className="strong">작업본{stage.draft.changedFrames && stage.frameSheet
              ? ` · ${stage.frameSheet.frameIds.length}컷 중 ${stage.draft.changedFrames}컷` : ''}</span>
            <span className="ver-line">{draftWords ?? (refText(startedFrom, labels) ? `${refText(startedFrom, labels)}에서 시작` : '빈 그림에서 시작')}</span>
            {stage.model ? <span className="ver-line">마지막 편집 · {stage.model.lastEdit ?? '없음'}</span> : null}
            <span className="ver-line">{countCells && !draftWords ? `${draftChanges || (stage.draft.changedCells ? `고친 칸 ${stage.draft.changedCells}개` : '고친 칸 없음')} · ` : ''}{state}</span>
          </span>
        </div>
      ) : null}
      {versions.slice(0, 3).map(versionButton)}
      {fromOther ? (
        <button type="button" className="ver-card" aria-pressed={activeCompare?.kind === 'input'} disabled={locked !== null} title={locked ?? undefined} onClick={() => onCompare({ kind: 'input' })}>
          <Mini src={startedPreview} width={56} height={60} />
          <span>
            <span className="strong">
              {refText(fromOther, labels)}
              {activeCompare?.kind === 'input' ? ' · 비교 중' : ''}
            </span>
            <span className="ver-line">앞 단계의 판</span>
            <span className="ver-line">이 작업본이 시작한 판</span>
          </span>
        </button>
      ) : null}
      {versions.length > 3 ? moreVersions(versions.slice(3).map(versionButton), versions.length - 3) : null}
      {stage.versions.length === 0 && !stage.draft ? <p className="hint">확정한 판 없음</p> : null}
      {locked ? <p className="hint">{locked}</p> : null}
    </div>
  )
}

export function formatDay(iso: string): string {
  const d = new Date(iso)
  return `${d.getMonth() + 1}월 ${d.getDate()}일`
}

export function Candidates({ stage, redos, backdrop, onPick, disabled }: {
  stage: StageView
  redos: Map<string, string | null>
  backdrop: Backdrop
  onPick: (id: string) => void
  disabled: boolean
}): React.JSX.Element {
  const list = stage.design?.candidates ?? []
  const byId = new Map(list.map((c) => [c.id, c]))
  const confirmed = new Map((stage.design?.confirmed ?? []).map((c) => [c.candidateId, c.version]))
  if (list.length === 0) {
    return (
      <div className={`pic pic-${backdrop}`}>
        <p className="pic-empty">시안 없음</p>
      </div>
    )
  }
  return (
    <div className={`pic pic-${backdrop} cand-grid`}>
      {list.map((c) => {
        const picked = stage.design?.pickedId === c.id
        const checks = (stage.checks?.checks ?? []).filter((k) => k.candidateId === c.id).map((k) => `${k.label} ${k.amount}`)
        const from = c.fromCandidate ? byId.get(c.fromCandidate) : null
        const redo = c.fromCandidate || (c.runId && redos.has(c.runId))
        const reason = c.runId ? redos.get(c.runId) : null
        const version = confirmed.get(c.id)
        return (
          <button key={c.id} type="button" className="cand" aria-pressed={picked} disabled={disabled} onClick={() => onPick(c.id)}>
            <span className="cand-pic">
              <Mini src={c.preview} width={240} height={180} />
            </span>
            <span className="cand-title">
              시안 {c.number}
              {/* W74 wfix-d review 2: the tag keeps its place on every card, so picking one on a narrow screen moves nothing. */}
              <span className="tag-picked" style={picked ? undefined : { visibility: 'hidden' }} aria-hidden={!picked}>고른 시안</span>
              {version ? <span className="tag-done">{version}판으로 확정</span> : null}
            </span>
            <span className="ver-line">
              {from ? `시안 ${from.number}${josa(from.number, '을', '를')} 다시 요청` : redo ? '다시 요청' : '첫 요청'} · {c.tool === 'human' ? '사람' : c.tool === 'asset' ? '시작할 그림' : c.tool === 'compose' ? '재질 합침' : RUN_TOOL_LABELS[c.tool as RunTool] ?? c.tool} · {formatDay(c.createdAt)}
            </span>
            {c.assetInputs?.map(({ slot, label, source, version }) => <span className="ver-line" key={slot}>{label} · {source.name} {version}판</span>)}
            {reason ? <span className="ver-line">요청 이유 「{reason}」</span> : null}
            {(c.note || checks.length > 0 || !c.fitNotice) && <span className={c.note ? 'ver-line cand-note' : 'ver-line'}>{c.note ? `「${c.note}」` : checks.join(' · ') || `${c.width}×${c.height}`}</span>}
            {c.fitNotice && <span className="ver-line">{c.fitNotice}</span>}
            {c.pixel === 'design' && <span className="ver-line">참고 시안</span>}
          </button>
        )
      })}
    </div>
  )
}
