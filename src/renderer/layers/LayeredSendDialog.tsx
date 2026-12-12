import { useEffect, useId, useRef, useState } from 'react'
import { gameLabel } from '../../shared/stages'
import type { LayeredSendPreview, LoopLayerKind } from '../../shared/layered/types'
import type { SendResult } from '../../shared/api'
import { useProfileRefresh } from '../useFocus'
import '../effects/effectSend.css'
import './layeredSend.css'

interface Props {
  root: string
  assetId: string
  version: number
  title: string
  defaultGameId?: string
  onClose: () => void
  onSent: (message: string) => void
}

const labels: Record<LoopLayerKind, string> = { still: '정지', scroll: '흐르는 그림', frames: '프레임', values: '값' }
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
    onSent(result.message)
  }

  const rows = preview?.rows ?? []
  const parts = Object.entries(labels).flatMap(([kind, label]) => {
    const count = rows.filter((row) => row.kind === kind).length
    return count ? [`${label} ${count}`] : []
  })
  const hidden = rows.filter((row) => row.hidden).map(({ name }) => name)
  const emptyLayers = preview?.emptyLayers ?? []
  const add = rows.filter((row) => row.blend === 'add').map(({ name }) => name)
  const checked = rows.flatMap((row) => row.kind === 'values' ? [row.name]
    : row.edgeDifferences === 0 ? [`${row.name} (무늬 가장자리 다른 칸 0)`] : [])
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
          <p className="hint">합친 첫 컷 {preview.canvas.width} × {preview.canvas.height}px · 옛 게임 애드온에서는 이 그림을 정지 소품으로 봅니다.</p>
          <p className="hint">레이어 시트 {rows.length}장 · 가장 긴 시트 {Math.max(...rows.map(({ frameCount }) => frameCount))}컷</p>
        </> : null}
        <label className="effect-send-game">검사 기준 게임
          <select disabled={!games || busy || sent} value={gameId ?? ''} onChange={(event) => {
            setGameId(event.target.value || null)
            setPreview(null)
            setError(null)
          }}>
            <option value="">에셋 팔레트 사용</option>
            {games?.map((id) => <option key={id} value={id}>{gameNames[id] ?? id}</option>)}
          </select>
        </label>
      </div>
    </div>
    {!preview && !error ? <p role="status">굽기 검사 중…</p> : null}
    {error ? <p className="hint hint-warn" role="alert">{error}</p> : null}
    {preview ? <ul className="effect-send-issues layered-send-checks">
      {preview.issues.length ? preview.issues.map((issue, index) => <li key={index} className="hint hint-warn">{issue}</li>)
        : <li>칠한 칸과 입력 색이 팔레트 안에 있습니다.</li>}
      {adjusted ? <li><details>
        <summary>섞인 색 {adjusted}칸을 가장 가까운 팔레트 색으로 바꿈 · 바뀐 칸 보기</summary>
        <p className="hint">분홍색으로 바뀐 칸을 표시합니다.</p>
        {preview.adjusted.map(({ name, count, picture }, index) => <figure key={index}>
          <figcaption>{name} · {count}칸</figcaption>
          {picture ? <img src={picture} alt={`${name}에서 색이 바뀐 칸`} /> : null}
        </figure>)}
      </details></li> : null}
      {rows.filter(({ outside }) => outside > 0).map(({ id, name, outside }) => <li key={id}>
        {name} 레이어가 캔버스 밖으로 최대 {outside}px 나갑니다. 레이어는 그대로 보내고 첫 컷은 캔버스 크기로 자릅니다.
      </li>)}
      {add.length ? <li>더하기 레이어 {add.length}개 ({add.join(', ')})는 게임에서 섞여 팔레트 밖 색으로 보일 수 있습니다.</li> : null}
      {hidden.length ? <li>숨긴 레이어 {hidden.length}개 ({hidden.join(', ')})도 보냅니다.</li> : null}
      {emptyLayers.length ? <li>빈 레이어 {emptyLayers.length}개({emptyLayers.join(', ')})는 보내지 않습니다.</li> : null}
      {checked.length ? <li>계산으로 이어짐을 확인한 레이어 · {checked.join(', ')}</li> : null}
      {rows.filter(({ edgeDifferences }) => !!edgeDifferences).map(({ id, name, edgeDifferences }) =>
        <li className="hint hint-warn" key={id}>{name} 무늬 가장자리 {edgeDifferences}칸이 달라 이음새가 보일 수 있습니다.</li>)}
      {frames.length ? <li>눈으로 확인할 프레임 이음새 · {frames.join(', ')}</li> : null}
    </ul> : null}
    {!sent && preview?.roomWarning ? <p className="hint hint-warn">{preview.roomWarning}</p> : null}
    <div className="effect-send-actions">
      <button className="btn" type="button" disabled={busy} onClick={onClose}>{sent ? '닫기' : '취소'}</button>
      {!sent ? <button className="btn-primary" type="button" disabled={!canSend} onClick={() => void send()}>
        {busy ? '보내는 중…' : '보내기'}
      </button> : null}
    </div>
    <h3>보낸 뒤 할 일</h3>
    <ol className="effect-send-next">
      <li>game-workbench에서 「aixel에서 가져오기」로 묶음을 설치합니다.</li>
      <li>방 편집에서 소품을 놓습니다.</li>
      <li>「Godot에서 해 보기」를 눌러 움직임을 확인합니다.</li>
    </ol>
    {sent ? <button type="button" className="btn btn-sm" onClick={() => {
      void window.aixelExport.openFolder({ root, assetId }).then((result) => {
        setError(result.ok ? null : `폴더를 열지 못했습니다. ${result.error}`)
      }).catch((reason: unknown) => setError(messageOf(reason)))
    }}>폴더 열기</button> : null}
  </dialog>
}
