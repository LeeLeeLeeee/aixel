import { useEffect, useId, useRef, useState } from 'react'
import { gameLabel } from '../../shared/stages'
import type { LayeredSendPreview } from '../../shared/layered/types'
import type { SendResult } from '../../shared/api'
import { useProfileRefresh } from '../useFocus'
import { KIND_LABELS, layerDisplayName } from './layerModel'
import '../effects/effectSend.css'
import './layeredSend.css'

interface Props {
  root: string
  assetId: string
  version: number
  title: string
  defaultGameId?: string
  onClose: () => void
  onSent: (message: string, gameId: string | null) => void
}

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

export function LayeredSendDialog({ root, assetId, version, title, defaultGameId, onClose, onSent }: Props): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const [games, setGames] = useState<string[] | null>(null)
  const [gameNames, setGameNames] = useState<Record<string, string>>({})
  const [gameId, setGameId] = useState<string | null>(null)
  const [preview, setPreview] = useState<LayeredSendPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const profileRefresh = useProfileRefresh(root)

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  useEffect(() => {
    let live = true
    void window.aixelStageSetup.listProfiles(root).then((result) => {
      if (!result.ok) throw new Error(result.error)
      if (!live) return
      const ids = result.profiles.flatMap(({ gameId }) => gameId ? [gameId] : [])
      setGameId(defaultGameId && ids.includes(defaultGameId) ? defaultGameId : ids[0] ?? null)
      setGameNames(Object.fromEntries(result.profiles.flatMap((profile) => profile.gameId ? [[profile.gameId, gameLabel(profile)]] : [])))
      setGames(ids)
    }).catch((reason: unknown) => { if (live) setError(messageOf(reason)) })
    return () => { live = false }
  }, [root, defaultGameId])

  useEffect(() => {
    if (!games) return
    let live = true
    void window.aixelExport.inspectLayeredProp({ root, assetId }, version, gameId).then((result) => {
      if (live) setPreview(result)
    }).catch((reason: unknown) => { if (live) setError(messageOf(reason)) })
    return () => { live = false }
  }, [games, gameId, root, assetId, version, profileRefresh])

  const canSend = !!preview && !preview.issues.length && !busy && !sent
  const send = async () => {
    if (!canSend) return
    setBusy(true)
    setError(null)
    const result = await window.aixelExport.sendToGame({ root, assetId }, version, gameId)
      .catch((reason: unknown): SendResult => ({ ok: false, error: messageOf(reason) }))
    setBusy(false)
    if (!result.ok) {
      setError(result.error)
      return
    }
    setSent(true)
    onSent(result.message, gameId)
  }

  const rows = (preview?.rows ?? []).map((row) => ({ ...row, name: layerDisplayName(row.name, row.kind) }))
  const parts = Object.entries(KIND_LABELS).flatMap(([kind, label]) => {
    const count = rows.filter((row) => row.kind === kind).length
    return count ? [`${label} ${count}`] : []
  })
  const hidden = rows.filter((row) => row.hidden).map(({ name }) => name)
  const emptyLayers = preview?.emptyLayers.map(({ name, kind }) => layerDisplayName(name, kind)) ?? []
  const add = rows.filter((row) => row.blend === 'add').map(({ name }) => name)
  const checked = rows.flatMap((row) => row.kind === 'values' ? [row.name]
    : row.edgeDifferences === 0 ? [`${row.name} (무늬 가장자리 다른 픽셀 0)`] : [])
  const frames = rows.filter(({ kind }) => kind === 'frames').map(({ name }) => name)
  const adjusted = preview?.adjusted.reduce((total, { count }) => total + count, 0) ?? 0
  return <dialog ref={dialog} className="effect-send layered-send" aria-labelledby={heading} onCancel={(event) => {
    event.preventDefault()
    if (!busy) onClose()
  }}>
    <h2 id={heading}>게임에 보내기</h2>
    <div className="layered-send-summary">
      {preview ? <img className="layered-send-first" alt="합친 첫 컷" src={preview.picture} /> : null}
      <div>
        <strong>{title} · {version}판</strong>
        {preview && rows.length ? <>
          <p>레이어 {rows.length}개 · {parts.join(' · ')}</p>
          <p className="hint">합친 첫 컷 {preview.canvas.width} × {preview.canvas.height}px · 옛 애드온 · 정지 소품</p>
          <p className="hint">레이어 시트 {rows.length}장 · 가장 긴 시트 {Math.max(...rows.map(({ frameCount }) => frameCount))}컷</p>
        </> : null}
        <label className="effect-send-game">받는 게임
          <select disabled={!games || busy || sent} value={gameId ?? ''} onChange={(event) => {
            setGameId(event.target.value || null)
            setPreview(null)
            setError(null)
          }}>
            <option value="">에셋 팔레트 사용</option>
            {games?.map((id) => <option key={id} value={id}>{gameNames[id] ?? gameLabel({ gameId: id })}</option>)}
          </select>
        </label>
      </div>
    </div>
    {!preview && !error ? <p role="status">굽기 검사 중…</p> : null}
    {error ? <p className="hint hint-warn" role="alert">{error}</p> : null}
    {preview ? <ul className="effect-send-issues layered-send-checks">
      {preview.issues.length ? preview.issues.map((issue, index) => <li key={index} className="hint hint-warn">{issue}</li>)
        : <li>팔레트 안</li>}
      {adjusted ? <li><details>
        <summary>바뀐 픽셀 {adjusted} · 가장 가까운 팔레트 색</summary>
        <p className="hint">분홍 · 바뀐 픽셀</p>
        {preview.adjusted.map(({ name, count, picture }, index) => <figure key={index}>
          <figcaption>{name} · {count}픽셀</figcaption>
          {picture ? <img src={picture} alt={`${name}에서 색이 바뀐 픽셀`} /> : null}
        </figure>)}
      </details></li> : null}
      {rows.filter(({ outside }) => outside > 0).map(({ id, name, outside }) => <li key={id}>
        「{name}」 · 캔버스 밖 최대 {outside}픽셀 · 첫 컷만 캔버스 크기로 자름
      </li>)}
      {add.length ? <li>더하기 레이어 {add.length}개 ({add.join(', ')})는 게임에서 섞여 팔레트 밖 색으로 보일 수 있습니다.</li> : null}
      {hidden.length ? <li>숨긴 레이어 {hidden.length}개도 보냄 · {hidden.join(', ')}</li> : null}
      {emptyLayers.length ? <li>빈 레이어 {emptyLayers.length}개는 안 보냄 · {emptyLayers.join(', ')}</li> : null}
      {checked.length ? <li>계산으로 이어짐을 확인한 레이어 · {checked.join(', ')}</li> : null}
      {rows.filter(({ edgeDifferences }) => !!edgeDifferences).map(({ id, name, edgeDifferences }) =>
        <li className="hint hint-warn" key={id}>{name} 무늬 가장자리 · 다른 픽셀 {edgeDifferences} · 이음새 가능</li>)}
      {frames.length ? <li>눈으로 확인할 컷 이음새 · {frames.join(', ')}</li> : null}
    </ul> : null}
    {!sent && preview?.roomWarning ? <p className="hint hint-warn">{preview.roomWarning}</p> : null}
    <div className="effect-send-actions">
      <button className="btn btn-sm" type="button" disabled={busy} onClick={onClose}>{sent ? '닫기' : '취소'}</button>
      {!sent ? <button className="btn-primary btn-sm" type="button" disabled={!canSend} onClick={() => void send()}>
        {busy ? '보내는 중…' : '보내기'}
      </button> : null}
    </div>
    {sent ? <>
      <h3>game-workbench에서 할 일</h3>
      <ol className="effect-send-next">
        <li><span className="chip chip-wait">aixel에서 가져오기</span></li>
        <li><span className="chip chip-wait">방에 놓기</span></li>
        <li><span className="chip chip-wait">Godot에서 해 보기</span></li>
      </ol>
    </> : null}
    {sent ? <button type="button" className="btn btn-sm" onClick={() => {
      void window.aixelExport.openFolder({ root, assetId }).then((result) => {
        setError(result.ok ? null : `폴더 열기 실패 · ${result.error}`)
      }).catch((reason: unknown) => setError(messageOf(reason)))
    }}>폴더 열기</button> : null}
  </dialog>
}
