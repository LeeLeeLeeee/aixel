import { useEffect, useRef, useState } from 'react'
import { nearestColor } from '../../../core/methods/pixel/tools/color'
import type { ExportPreview, PaletteFixAction, PaletteFixTarget, PaletteFixView, PaletteIssue } from '../../../shared/exportPreview'

import './characterPaletteFix.css'

export function SendPaletteIssues({ root, assetId, preview, onConfirmed }: {
  root: string
  assetId: string
  preview: ExportPreview
  onConfirmed: () => void
}) {
  const gameId = preview.expectedVersions.targetProfile?.gameId
  const [issue, setIssue] = useState<PaletteIssue | null>(null)
  const issues = preview.paletteIssues ?? []
  return <>
    {!!issues.length && <ul>{issues.map(row => <li key={row.path + row.color}>
      {row.canEdit && gameId ? <button type="button" className="ws-btn" onClick={() => setIssue(row)}>
        <i className="palette-fix-swatch" style={{ background: row.color }} /> {row.color} · {row.label} · 컷 {row.cuts.length}개 · {row.pixels}칸
      </button> : <span>{row.color} · {row.label} · 컷 {row.cuts.length}개 · {row.pixels}칸 · 가져온 원본 그림에서 고쳐 주세요</span>}
    </li>)}</ul>}
    {issue && gameId && <CharacterPaletteFix issue={issue} target={{ root, assetId, gameId, path: issue.path, color: issue.color }}
      onClose={() => setIssue(null)} onConfirmed={() => {
        setIssue(null)
        onConfirmed()
      }} />}
  </>
}

const errorResult = (reason: unknown) => ({ ok: false as const, error: reason instanceof Error ? reason.message : String(reason) })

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
  return <div className="palette-fix-picture" style={{ aspectRatio: `${width} / ${height}` }}>
    <img src={url} alt="" />
    {!!path && <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`}>
      <path d={path} stroke="black" strokeWidth="3" vectorEffect="non-scaling-stroke" />
      <path d={path} stroke="white" strokeWidth="1" vectorEffect="non-scaling-stroke" />
    </svg>}
  </div>
}

function CharacterPaletteFix({ target, issue, onClose, onConfirmed }: {
  target: PaletteFixTarget
  issue: PaletteIssue
  onClose: () => void
  onConfirmed: (version: number) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [view, setView] = useState<PaletteFixView | null>(null)
  const [preview, setPreview] = useState<{ key: string; view: PaletteFixView } | null>(null)
  const [cut, setCut] = useState(issue.cuts[0].number)
  const [cuts, setCuts] = useState(issue.cuts.map(({ number }) => number))
  const [replacement, setReplacement] = useState('')
  const [edit, setEdit] = useState<{ id: string; undone: boolean } | null>(null)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [previewError, setPreviewError] = useState('')
  const [reasonFor, setReasonFor] = useState('')
  const [reason, setReason] = useState('')
  const { root, assetId, gameId, path, color } = target
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  useEffect(() => {
    let active = true
    void window.aixelExport.characterPaletteFix({ root, assetId, gameId, path, color }, { kind: 'open' }).catch(errorResult).then(result => {
      if (!active) return
      if (!result.ok) { setError(result.error); return }
      if (!('view' in result)) return
      const available = result.view.cuts.filter(row => row.cells.length).map(row => row.number)
      setView(result.view)
      setCut(available[0] ?? 1)
      setCuts(available)
      setReplacement(nearestColor(color, result.view.palette) ?? '')
    })
    return () => { active = false }
  }, [root, assetId, gameId, path, color])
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
    if ('version' in result) { onConfirmed(result.version); return }
    if ('reasonFor' in result) { setReasonFor(result.reasonFor); return }
    setReasonFor('')
    setView(result.view)
    setEdit(result.editId ? { id: result.editId, undone: kind === 'undo' } : null)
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

  return <dialog ref={dialog} className="card palette-fix" aria-label="게임 팔레트에 맞춰 색 고치기"
    onCancel={event => { event.preventDefault(); if (!working) onClose() }}>
    <header>
      <h3>{issue.label} · {color} 고치기</h3>
      <button type="button" className="ws-btn" disabled={working} onClick={onClose}>보내기로 돌아가기</button>
    </header>
    {view && current && <div className="palette-fix-body">
      <section aria-label="문제 컷">
        <p>컷 {cut} · {applied ? '작업본에 저장했습니다' : `${current.cells.length}칸이 팔레트 밖 색입니다`}</p>
        <CutPicture url={applied ? current.after ?? current.picture : current.picture} cells={applied ? [] : current.cells} {...dimensions} />
        <div className="palette-fix-cuts">{view.cuts.map(row => <div key={row.number}>
          <button type="button" className="ws-btn" aria-pressed={cut === row.number} onClick={() => setCut(row.number)}>컷 {row.number}</button>
          {!!row.cells.length && <label><input type="checkbox" aria-label={`컷 ${row.number} 바꾸기`} checked={cuts.includes(row.number)}
            disabled={applied || working} onChange={event => setCuts(event.target.checked ? [...cuts, row.number] : cuts.filter(n => n !== row.number))} />{row.cells.length}칸</label>}
        </div>)}</div>
      </section>
      <section aria-label="바꿀 색">
        {!applied && <>
          <h4><i className="palette-fix-swatch" style={{ background: color }} /> {color} 색을 무엇으로 바꿀까요?</h4>
          <div className="palette-fix-options">
            {suggestions.map((item, i) => <button type="button" key={item} className="ws-btn" aria-pressed={item === replacement}
              onClick={() => setReplacement(item)}><i className="palette-fix-swatch" style={{ background: item }} /> {item}{i === 0 && ' · 가장 가까움'}</button>)}
          </div>
          <details><summary>게임 색 전체 보기</summary>
            <div className="palette-fix-options">{view.palette.map(item => <button type="button" key={item} className="ws-btn"
              title={item} aria-label={item} aria-pressed={item === replacement} onClick={() => setReplacement(item)}>
              <i className="palette-fix-swatch" style={{ background: item }} />
            </button>)}</div>
          </details>
          <div className="palette-fix-compare">
            <figure><CutPicture url={current.picture} {...dimensions} /><figcaption>바꾸기 전</figcaption></figure>
            <figure><CutPicture url={proposed ?? current.picture} {...dimensions} /><figcaption>바꾼 뒤</figcaption></figure>
          </div>
          <button type="button" className="ws-btn ws-btn-primary" disabled={!cuts.length || !ready || working}
            onClick={() => void act('apply')}>고른 컷 {cuts.length}개 한 번에 바꾸기</button>
        </>}
        {applied && <>
          <p>바꾼 그림을 새 판으로 확정하면 다시 보낼 수 있습니다.</p>
          {reasonFor && <label>확정하는 까닭 · {reasonFor}<textarea value={reason} onChange={event => setReason(event.target.value)} /></label>}
          <button type="button" className="ws-btn ws-btn-primary" disabled={working || !!reasonFor && !reason.trim()}
            onClick={() => void act('confirm')}>새 판으로 확정</button>
        </>}
        {edit && <button type="button" className="ws-btn" disabled={working}
          onClick={() => void act(edit.undone ? 'redo' : 'undo')}>{edit.undone ? '↷ 다시 하기' : '↶ 되돌리기'}</button>}
      </section>
    </div>}
    {view && !applied && !view.cuts.some(row => row.cells.length) && <p role="status">작업본에는 이 색이 없습니다. 손질에서 작업본을 확인해 주세요.</p>}
    {!view && !error && <p role="status">문제 컷 읽는 중</p>}
    {(error || previewError) && <p role="alert">{error || previewError}</p>}
  </dialog>
}
