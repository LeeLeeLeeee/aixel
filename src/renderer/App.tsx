import { useEffect, useState } from 'react'
import type { AssetRow, LibraryResult } from '../shared/api'
import type { EditorTarget } from '../shared/editor'
import icon from './assets/icon-64.png'
import { Editor } from './editor/Editor'

const THUMB = { width: 112, height: 72 }

export function App(): React.JSX.Element {
  const [result, setResult] = useState<LibraryResult | null>(null)
  const [opening, setOpening] = useState(false)
  const [editing, setEditing] = useState<EditorTarget | null>(null)

  useEffect(() => {
    void window.aixel.currentLibrary().then(setResult)
  }, [])

  const open = async (): Promise<void> => {
    setOpening(true)
    try {
      setResult(await window.aixel.openLibrary())
    } finally {
      setOpening(false)
    }
  }

  const library = result?.ok ? result.library : null
  if (editing) {
    return (
      <Editor
        target={editing}
        onBack={() => {
          setEditing(null)
          void window.aixel.currentLibrary().then(setResult)
        }}
      />
    )
  }
  return (
    <div className="app">
      <header className="top">
        <img src={icon} alt="" width={24} height={24} />
        <span className="brand">aixel</span>
        <span className="crumb-sep">/</span>
        <span className="crumb">라이브러리</span>
      </header>
      <main className="page">
        <div className="page-head">
          <div>
            <h1>{library ? `${library.name} 라이브러리` : '라이브러리'}</h1>
            <p className="sub">{library ? `${library.root} · 에셋 ${library.assets.length}개` : ' '}</p>
          </div>
          <button type="button" className="btn" onClick={() => void open()} disabled={opening}>
            {library ? '다른 라이브러리 열기' : '라이브러리 열기'}
          </button>
        </div>
        {result === null ? <p className="note">라이브러리를 읽는 중입니다…</p> : null}
        {result && !result.ok ? <p className="note">{result.error ? `라이브러리를 열지 못했습니다: ${result.error}` : '아직 연 라이브러리가 없습니다. 에셋을 모아 둘 폴더를 열어 주세요.'}</p> : null}
        {library && library.assets.length === 0 ? <p className="note">에셋이 없습니다. 지금은 명령 aixel import-picture로 그림 한 장을 들여올 수 있습니다.</p> : null}
        {library && library.assets.length > 0 ? <AssetTable rows={library.assets} onOpen={(assetId) => setEditing({ root: library.root, assetId })} /> : null}
      </main>
    </div>
  )
}

function AssetTable({ rows, onOpen }: { rows: AssetRow[]; onOpen: (assetId: string) => void }): React.JSX.Element {
  return (
    <table className="assets">
      <thead>
        <tr>
          <th>그림</th>
          <th>이름</th>
          <th>종류</th>
          <th>그림 방식</th>
          <th>지금 단계</th>
          <th>상태</th>
          <th>내보내기</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.assetId} className="asset-row" onDoubleClick={() => row.problem === null && onOpen(row.assetId)}>
            <td>
              <Thumb row={row} />
            </td>
            <td>
              <button type="button" className="name name-link" disabled={row.problem !== null} onClick={() => onOpen(row.assetId)}>
                {row.name}
              </button>
              <div className="dim mono">{row.assetId.slice(0, 8)}</div>
            </td>
            <td>{row.kindLabel}</td>
            <td>{row.methodLabel}</td>
            <td className="strong">{row.stageLabel}</td>
            <td>
              <div>{row.stateText}</div>
              {row.problem ? <div className="dim">{row.problem}</div> : null}
            </td>
            <td>
              <div>{row.exportText}</div>
              {row.exportDate ? <div className="dim">{formatDate(row.exportDate)}</div> : null}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** Whole-number zoom so pixels stay square; pictures larger than the box are shrunk to fit. */
function Thumb({ row }: { row: AssetRow }): React.JSX.Element {
  if (!row.preview || !row.previewSize) return <div className="thumb">그림 없음</div>
  const fit = Math.min(THUMB.width / row.previewSize.width, THUMB.height / row.previewSize.height)
  const scale = fit >= 1 ? Math.floor(fit) : fit
  return (
    <div className="thumb">
      <img src={row.preview} alt="" width={row.previewSize.width * scale} height={row.previewSize.height * scale} />
    </div>
  )
}

function formatDate(iso: string): string {
  const d = new Date(iso)
  return `${d.getMonth() + 1}월 ${d.getDate()}일`
}
