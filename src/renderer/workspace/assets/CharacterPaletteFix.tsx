import { useEffect, useRef, useState } from 'react'
import { nearestColor } from '../../../core/methods/pixel/tools/color'
import type { ExportPreview, PaletteFixAction, PaletteFixBlock, PaletteFixResult, PaletteFixTarget, PaletteFixView, PaletteIssue } from '../../../shared/exportPreview'
import { isMotionStage } from '../../../shared/motions'
import { DIRECTIONS_STAGE } from '../../../shared/rig'

import { useRunChoice } from '../../common/RunChoice'
import { useAssetRuns } from '../../common/TopBar'
import './characterPaletteFix.css'

export function SendPaletteIssues({ root, assetId, preview, onConfirmed, onStage }: {
  root: string
  assetId: string
  preview: ExportPreview
  onConfirmed: () => void
  onStage: (stageId: string) => void
}) {
  const gameId = preview.expectedVersions.targetProfile?.gameId
  const [session, setSession] = useState<{ issue: PaletteIssue; following: PaletteIssue[]; preferred?: string } | null>(null)
  const saved = useRef(false)
  const issues = preview.paletteIssues ?? []
  const close = () => {
    setSession(null)
    if (saved.current) {
      saved.current = false
      onConfirmed()
    }
  }
  return <>
    {!!issues.length && <div className="palette-fix-issues">{issues.map((row, i) => {
      const contents = <>
        <i className="palette-fix-swatch" style={{ background: row.color }} />
        <span><strong>{row.label} · {row.color}</strong>
          <small>컷 {row.cuts.map(cut => cut.number).join(', ')} · 모두 {row.pixels}칸</small>
        </span>
      </>
      return row.canEdit && gameId
        ? <button key={row.path + row.color} type="button" className="palette-fix-issue" onClick={() => setSession({
          issue: row,
          following: issues.slice(i + 1).filter(next => next.canEdit && next.color === row.color && next.path !== row.path)
        })}>{contents}<span className="palette-fix-link">고치러 가기 ›</span></button>
        : <div key={row.path + row.color} className="palette-fix-issue">{contents}
          <small>원본 그림에서 고쳐 주세요</small></div>
    })}</div>}
    {session && gameId && <CharacterPaletteFix key={session.issue.path + session.issue.color}
      issue={session.issue} preferred={session.preferred} nextLabel={session.following[0]?.label}
      target={{ root, assetId, gameId, path: session.issue.path, color: session.issue.color }}
      onClose={close} onStage={onStage} onConfirmed={() => {
        saved.current = true
        if (!session.following.length) close()
      }} onNext={async preferred => {
        const result = await window.aixelExport.inspectCharacterSend({ root, assetId, gameId })
        if (!result.ok) throw new Error(result.error)
        const following = session.following.flatMap(row => {
          const match = result.preview.paletteIssues?.find(item => item.canEdit && item.path === row.path && item.color === row.color)
          return match ? [match] : []
        })
        const [issue, ...rest] = following
        if (issue) setSession({ issue, following: rest, preferred })
        else close()
      }} />}
  </>
}

type ReviewNeeded = Extract<PaletteFixResult, { reviewNeeded: unknown }>['reviewNeeded']

const errorResult = (reason: unknown) => ({ ok: false as const, error: reason instanceof Error ? reason.message : String(reason) })

function problemViewBox(cells: number[], width: number, height: number) {
  if (!cells.length) return `0 0 ${width} ${height}`
  let left = width, top = height, right = 0, bottom = 0
  for (const cell of cells) {
    const x = cell % width, y = Math.floor(cell / width)
    left = Math.min(left, x)
    right = Math.max(right, x + 1)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y + 1)
  }
  const w = Math.min(width, Math.max(24, right - left + 8))
  const h = Math.min(height, Math.max(24, bottom - top + 8))
  const x = Math.max(0, Math.min(width - w, Math.floor((left + right - w) / 2)))
  const y = Math.max(0, Math.min(height - h, Math.floor((top + bottom - h) / 2)))
  return `${x} ${y} ${w} ${h}`
}

function CutPicture({ url, cells = [], width, height }: { url: string; cells?: number[]; width: number; height: number }) {
  const marked = new Set(cells)
  const paths: string[] = []
  for (const cell of cells) {
    const x = cell % width, y = Math.floor(cell / width)
    if (y === 0 || !marked.has(cell - width)) paths.push(`M${x} ${y}h1`)
    if (y === height - 1 || !marked.has(cell + width)) paths.push(`M${x} ${y + 1}h1`)
    if (x === 0 || !marked.has(cell - 1)) paths.push(`M${x} ${y}v1`)
    if (x === width - 1 || !marked.has(cell + 1)) paths.push(`M${x + 1} ${y}v1`)
  }
  const path = paths.join('')
  return <svg className="palette-fix-picture" aria-hidden="true" viewBox={`0 0 ${width} ${height}`}>
    <image href={url} width={width} height={height} />
    {!!path && <>
      <path d={path} stroke="black" strokeWidth="3" vectorEffect="non-scaling-stroke" />
      <path d={path} stroke="white" strokeWidth="1" vectorEffect="non-scaling-stroke" />
    </>}
  </svg>
}

function CharacterPaletteFix({ target, issue, preferred, nextLabel, onClose, onConfirmed, onNext, onStage }: {
  target: PaletteFixTarget
  issue: PaletteIssue
  preferred?: string
  nextLabel?: string
  onClose: () => void
  onConfirmed: () => void
  onNext: (replacement: string) => Promise<void>
  onStage: (stageId: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [view, setView] = useState<PaletteFixView | null>(null)
  const [preview, setPreview] = useState<{ key: string; view: PaletteFixView } | null>(null)
  const [cut, setCut] = useState(issue.cuts[0].number)
  const [cuts, setCuts] = useState(issue.cuts.map(({ number }) => number))
  const [replacement, setReplacement] = useState('')
  const [edit, setEdit] = useState<{
    id: string; undone: boolean; replacement: string; cuts: PaletteFixView['cuts']
  } | null>(null)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [blocked, setBlocked] = useState<PaletteFixBlock | null>(null)
  const [reads, setReads] = useState(0)
  const [previewError, setPreviewError] = useState('')
  const [reasonFor, setReasonFor] = useState('')
  const [reason, setReason] = useState('')
  const [confirmedVersion, setConfirmedVersion] = useState<number | null>(null)
  const [reviewNeeded, setReviewNeeded] = useState<ReviewNeeded | null>(null)
  const [reviewRunId, setReviewRunId] = useState<string | null>(null)
  const { root, assetId, gameId, path, color } = target
  const reviewChoice = useRunChoice('none', null, { root, assetId, exclude: reviewNeeded?.producer })
  const reviewRun = useAssetRuns(root, assetId).find(run => run.runId === reviewRunId)
  const reviewing = !!reviewRunId && (!reviewRun || reviewRun.state === 'queued' || reviewRun.state === 'running')
  const needsReview = !!reviewNeeded && reviewRun?.state !== 'done'
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  useEffect(() => {
    let active = true
    void window.aixelExport.characterPaletteFix({ root, assetId, gameId, path, color }, { kind: 'open' }).catch(errorResult).then(result => {
      if (!active) return
      if (!result.ok) { setError(result.error); return }
      if ('blocked' in result) { setBlocked(result.blocked); return }
      if (!('view' in result)) return
      const available = result.view.cuts.filter(row => row.cells.length).map(row => row.number)
      setView(result.view)
      setCut(available[0] ?? 1)
      setCuts(available)
      setReplacement(preferred && result.view.palette.includes(preferred) ? preferred : nearestColor(color, result.view.palette) ?? '')
    })
    return () => { active = false }
  }, [root, assetId, gameId, path, color, preferred, reads])
  const previewKey = JSON.stringify([view?.draftHash, cuts, replacement])
  useEffect(() => {
    setPreview(null)
    setPreviewError('')
    if (!view || !cuts.length || !replacement || edit && !edit.undone) return
    let active = true
    void window.aixelExport.characterPaletteFix({ root, assetId, gameId, path, color }, {
      kind: 'preview', revision: view.revision, draftHash: view.draftHash, cuts, replacement
    }).catch(errorResult).then(result => {
      if (!active) return
      if (!result.ok) setPreviewError(result.error)
      else if ('view' in result) setPreview({ key: previewKey, view: result.view })
    })
    return () => { active = false }
  }, [root, assetId, gameId, path, color, view, cuts, replacement, edit, previewKey])

  async function act(kind: 'apply' | 'undo' | 'redo' | 'confirm') {
    if (!view || working || (kind !== 'apply' && !edit)) return
    const state = { revision: view.revision, draftHash: view.draftHash }
    const action: PaletteFixAction = kind === 'apply' ? { kind, ...state, cuts, replacement }
      : kind === 'confirm' ? { kind, ...state, editId: edit!.id, reason }
        : { kind, ...state, editId: edit!.id }
    setWorking(true)
    setError('')
    const result = await window.aixelExport.characterPaletteFix(target, action).catch(errorResult)
    setWorking(false)
    if (!result.ok) { setError(result.error); return }
    if ('blocked' in result) { setBlocked(result.blocked); return }
    setBlocked(null)
    if ('version' in result) {
      setConfirmedVersion(result.version)
      if (result.message) setError(result.message)
      onConfirmed()
      return
    }
    if ('reviewNeeded' in result) { setReviewNeeded(result.reviewNeeded); setReviewRunId(null); return }
    if ('reasonFor' in result) { setReasonFor(result.reasonFor); return }
    setReasonFor('')
    setReviewNeeded(null)
    setReviewRunId(null)
    setView(result.view)
    setEdit(result.editId ? {
      id: result.editId,
      undone: kind === 'undo',
      replacement: kind === 'apply' ? replacement : edit!.replacement,
      cuts: kind === 'apply' ? result.view.cuts : edit!.cuts
    } : null)
  }

  async function requestReview() {
    if (!view || !reviewNeeded || reviewing || working || reviewChoice.why) return
    setWorking(true)
    setError('')
    const result = await window.aixelRuns.startRun({
      target: { root, assetId, stageId: reviewNeeded.stageId },
      task: { kind: 'check', question: '그림만 보고 동작 검토' },
      worker: { type: 'cli', choice: reviewChoice.choice },
      seenDraftHash: view.draftHash
    }).catch(errorResult)
    setWorking(false)
    if (!result.ok) { setError(result.error); return }
    setReviewRunId(result.run.runId)
  }

  async function keepSource(stageId: string) {
    setWorking(true)
    setError('')
    try {
      await window.aixelMotions.keep({ root, assetId, stageId })
      setBlocked(null)
      setReads(n => n + 1)
    } catch (reason) {
      setError(errorResult(reason).error)
    } finally {
      setWorking(false)
    }
  }

  async function goNext() {
    setWorking(true)
    setError('')
    try {
      await onNext(edit?.replacement ?? replacement)
    } catch (reason) {
      setError(errorResult(reason).error)
    } finally {
      setWorking(false)
    }
  }

  const current = view?.cuts[cut - 1]
  const ready = preview?.key === previewKey ? preview.view : null
  const proposed = ready?.cuts[cut - 1]?.after
  const applied = !!edit && !edit.undone
  const suggestions: string[] = []
  for (let i = 0; i < 3; i++) {
    const next = nearestColor(color, view?.palette.filter(item => !suggestions.includes(item)) ?? [])
    if (next) suggestions.push(next)
  }
  const dimensions = { width: view?.width ?? 1, height: view?.height ?? 1 }

  const before = (applied ? edit?.cuts[cut - 1] : current) ?? current
  const after = applied ? current?.after ?? current?.picture : proposed ?? current?.picture
  const crop = problemViewBox(before?.cells ?? [], dimensions.width, dimensions.height)
  const comparison = before && after && <div className="palette-fix-compare">
    {[['바꾸기 전', before.picture], ['바꾼 뒤', after]].map(([caption, url]) => <figure key={caption}>
      <svg viewBox={crop} aria-hidden="true"><image href={url} {...dimensions} /></svg>
      <figcaption>{caption}</figcaption>
    </figure>)}
  </div>
  const choices = [...new Set([...(preferred && view?.palette.includes(preferred) ? [preferred] : []), ...suggestions])]

  return <dialog ref={dialog} className="card palette-fix" aria-label="게임 팔레트에 맞춰 색 고치기"
    onCancel={event => { event.preventDefault(); if (!working) onClose() }}>
    <header>
      <h3>{issue.label} · {color} 고치기</h3>
      <div className="palette-fix-actions">
        <button type="button" className="ws-btn" disabled={working} onClick={onClose}>보내기로 돌아가기</button>
        {confirmedVersion !== null && nextLabel && <button type="button" className="ws-btn ws-btn-primary"
          disabled={working} onClick={() => void goNext()}>다음: {nextLabel}</button>}
        {applied && confirmedVersion === null && needsReview && <button type="button" className="ws-btn ws-btn-primary"
          disabled={working || reviewing || !!reviewChoice.why} title={reviewChoice.why ?? undefined}
          onClick={() => void requestReview()}>{reviewing ? '그림 검토 중' : '그림 검토 요청'}</button>}
        {applied && confirmedVersion === null && !needsReview && <button type="button" className="ws-btn ws-btn-primary"
          disabled={working || !!reasonFor && !reason.trim()} onClick={() => void act('confirm')}>새 판으로 확정</button>}
      </div>
    </header>
    {view && current && <>
      <div className="palette-fix-body">
        <section className="palette-fix-problem" aria-label="문제 컷">
          <p>컷 {cut} · {confirmedVersion !== null ? `${confirmedVersion}판으로 확정했습니다`
            : applied ? '작업본에 저장했습니다' : `${current.cells.length}칸이 팔레트 밖 색입니다`}</p>
          <CutPicture url={current.after ?? current.picture} cells={applied ? [] : current.cells} {...dimensions} />
        </section>
        <section className="palette-fix-sidebar" aria-label="바꿀 색">
          {!applied && <>
            <h4><i className="palette-fix-swatch" style={{ background: color }} /> {color} 색을 무엇으로 바꿀까요?</h4>
            <div className="palette-fix-options">
              {choices.map(item => <button type="button" key={item} className="ws-btn" aria-pressed={item === replacement}
                disabled={working} onClick={() => setReplacement(item)}><i className="palette-fix-swatch" style={{ background: item }} /> {item}
                {item === suggestions[0] && ' · 가장 가까움'}</button>)}
            </div>
            <details><summary>팔레트에서 고르기</summary>
              <div className="palette-fix-options">{view.palette.map(item => <button type="button" key={item} className="ws-btn"
                title={item} aria-label={item} aria-pressed={item === replacement} disabled={working} onClick={() => setReplacement(item)}>
                <i className="palette-fix-swatch" style={{ background: item }} />
              </button>)}</div>
            </details>
            {comparison}
            {view.note && <p>{view.note}</p>}
            <button type="button" className="ws-btn ws-btn-primary" disabled={!cuts.length || !ready || working}
              onClick={() => void act('apply')}>고른 컷 {cuts.length}개 한 번에 바꾸기</button>
          </>}
          {applied && comparison}
          {applied && confirmedVersion === null && <>
            <p>바꾼 그림을 새 판으로 확정하면 다시 보낼 수 있습니다.</p>
            {needsReview && <p role="status">{reviewRun?.failure?.reason ?? '이 동작은 바꾼 그림을 검토한 뒤 확정할 수 있습니다.'}</p>}
            {reasonFor && <label>확정하는 까닭 · {reasonFor}<textarea value={reason} onChange={event => setReason(event.target.value)} /></label>}
          </>}
          {edit && confirmedVersion === null && <button type="button" className="ws-btn" disabled={working || reviewing}
            onClick={() => void act(edit.undone ? 'redo' : 'undo')}>{edit.undone ? '↷ 다시 하기' : '↶ 되돌리기'}</button>}
          {!applied && !view.cuts.some(row => row.cells.length) && <p role="status">작업본에는 이 색이 없습니다. 손질에서 작업본을 확인해 주세요.</p>}
        </section>
      </div>
      <section className="palette-fix-cuts" aria-label="컷 줄">{view.cuts.map(row => <div key={row.number}>
        <button type="button" className="ws-btn" aria-pressed={cut === row.number} onClick={() => setCut(row.number)}>
          <img src={row.after ?? row.picture} alt="" />컷 {row.number}
        </button>
        {!!row.cells.length && !applied && <label><input type="checkbox" aria-label={`컷 ${row.number} 바꾸기`} checked={cuts.includes(row.number)}
          disabled={working} onChange={event => setCuts(event.target.checked ? [...cuts, row.number] : cuts.filter(n => n !== row.number))} />{row.cells.length}칸</label>}
      </div>)}</section>
    </>}
    {!view && !error && !blocked && <p role="status">문제 컷 읽는 중</p>}
    {blocked && <section className="palette-fix-blocked" aria-label="확정할 수 없는 까닭">
      <p role="alert">{blocked.text}</p>
      {!!blocked.remaining?.length && <ul>{blocked.remaining.map(item => <li key={item}>{item}</li>)}</ul>}
      {blocked.keepSource && <button type="button" className="ws-btn ws-btn-primary" disabled={working}
        onClick={() => void keepSource(blocked.stageId)}>옛 기준 그대로 쓰기</button>}
      <button type="button" className="ws-btn" disabled={working} onClick={() => onStage(blocked.stageId)}>{
        isMotionStage(blocked.stageId) ? '동작 열기' : blocked.stageId === DIRECTIONS_STAGE ? '방향 그림 열기'
          : blocked.stageId === '04-touch' ? '픽셀 손질 열기' : '단계 열기'}</button>
    </section>}
    {(error || previewError) && <p role="alert">{error || previewError}</p>}
  </dialog>
}
