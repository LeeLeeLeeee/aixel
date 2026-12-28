import { useCallback, useEffect, useState } from 'react'
import { missingBackMotions, characterPartChanged, EXPORT_PLAN_CHANGED, PALETTE_OUTSIDE, type ExportPreview } from '../../../shared/exportPreview'
import { UNKNOWN_HAND_SIDE_NOTE } from '../../../shared/heldArm'
import { DIRECTION_WORDS, type Direction } from '../../../shared/rig'
import { rememberSentGame, useSendGame } from '../../stage/useSendGameName'

import { SendPaletteIssues } from './CharacterPaletteFix'
import { TrailSend } from './trail/TrailSend'

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)
const sentBlocker = /^\d+판은 이미 게임에 보냈습니다 \((\d+)번째 보냄\)\.$/

export function BackMotionWarning({ preview, onStage }: {
  preview: ExportPreview
  onStage: (stageId: string, direction?: Direction) => void
}) {
  const missing = missingBackMotions(preview)
  if (!missing.length) return null
  return <div className="hint hint-warn">뒤쪽 동작이 없어 게임에서 앞모습이 나올 수 있습니다.
    {missing.map(({ stageId, name, direction }) => <button key={stageId} className="ws-btn" type="button"
      onClick={() => onStage(stageId, direction)}>{name} · {DIRECTION_WORDS[direction]} 열기</button>)}
  </div>
}

/**
 * W81 F 게임에 보내기 확인: the same plan and send as the old 「게임에 보내기」 task (inspectCharacterSend, then
 * sendToGame with the versions it read), in the box at the canvas's right. With no motion it sends the pose alone.
 */
export function SendBox({ root, assetId, onClose, onSent, onDetails, onStage }: {
  root: string
  assetId: string
  onClose: () => void
  onDetails: (confirmOld: boolean) => void
  onSent: (exportVersion: number) => void
  onStage: (stageId: string, direction?: Direction) => void
}): React.JSX.Element {
  const [preview, setPreview] = useState<ExportPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState<number | null>(null)
  const { gameId, gameName } = useSendGame(root, assetId)
  const read = useCallback(async () => {
    const result = await window.aixelExport.inspectCharacterSend({ root, assetId, gameId }).catch((reason: unknown) => ({ ok: false as const, error: messageOf(reason) }))
    if (result.ok) setPreview(result.preview)
    else setError(result.error)
  }, [root, assetId, gameId])
  useEffect(() => { setPreview(null); setError(null); void read() }, [read])

  const rows = preview?.rows ?? []
  const base = rows.find(({ kind }) => kind === 'base')
  const baseMotions = rows.filter(({ kind, direction }) => kind === 'motion' && !direction)
  const directions = rows.filter(({ kind, direction }) => kind === 'direction' || (kind === 'motion' && direction))
  const loading = !preview && !error
  const baseDirection = base?.direction ? `${DIRECTION_WORDS[base.direction]} 1장` : '기준 방향 1장'
  const directionHint = preview?.sideView ? '옆모습 1장 · 게임에서 왼쪽을 볼 때 좌우 반전' : baseDirection
  const motionCount = baseMotions.filter(({ exclusion }) => !exclusion).length
  const summary = motionCount ? `동작 ${motionCount}` : base ? '기준 그림만 보냄' : loading ? '읽는 중' : '보낼 판 없음'
  const already = preview?.blockers.length === 1 ? sentBlocker.exec(preview.blockers[0]) : null
  const blocked = !preview || preview.baseVersion === null || preview.blockers.length > 0
  const old = !!preview?.olderSourceMotions.length
  const omitted = !!preview?.omittedPriorMotions?.length
  const why = !preview ? (error ?? '보낼 판 읽는 중') : already ? `같은 판으로 이미 ${already[1]}번째 묶음을 보냄` : preview.blockers[0] ?? null
  const send = async (): Promise<void> => {
    if (blocked || sending || !preview || preview.baseVersion === null) return
    if (old || omitted) return onDetails(true)
    setSending(true)
    setError(null)
    try {
      const result = await window.aixelExport.sendToGame({ root, assetId }, preview.baseVersion, gameId, preview.expectedVersions)
        .catch((reason: unknown) => ({ ok: false as const, error: messageOf(reason) }))
      if (result.ok) {
        rememberSentGame(root, assetId, gameId)
        setSent(result.exportVersion)
        onSent(result.exportVersion)
      } else setError(result.error.startsWith(EXPORT_PLAN_CHANGED) ? '보낼 내용이 바뀜 · 다시 읽음' : result.error)
      await read()
    } finally {
      setSending(false)
    }
  }
  return (
    <div className="wa-side" aria-label="게임에 보내기 확인">
      <div className="wa-side-head"><h2>게임에 보내기</h2><span className="wa-bar-text">{summary}</span></div>
      <dl>
        <dt>받는 곳</dt><dd><span className="wa-chip wa-chip-off">aixel 보관함 → {gameName}</span></dd>
        <dt>보낼 판</dt><dd><span className={base && characterPartChanged(base) ? 'wa-chip send-changed' : 'wa-chip'}>{base ? `${base.label} ${base.version ?? '-'}판` : loading ? '읽는 중' : '보낼 판 없음'}</span></dd>
        <dt>동작</dt><dd>{baseMotions.length ? baseMotions.map((row) => (
          <span key={row.id} className={row.exclusion ? 'wa-chip wa-chip-off' : characterPartChanged(row) ? 'wa-chip send-changed' : 'wa-chip'} title={row.exclusion?.reason}>
            {row.exclusion ? `${row.name} 제외` : `✓${row.name} ${row.version}판 · ${row.frameCount}컷${row.olderSource ? ' · 옛 기준' : ''}`}
          </span>
        )) : <span className="wa-chip wa-chip-off">동작 없음 · 자세만</span>}</dd>
        <dt>방향</dt><dd>{directions.length ? directions.map((row) => (
          <span key={row.id} className={row.exclusion ? 'wa-chip wa-chip-off' : characterPartChanged(row) ? 'wa-chip send-changed' : 'wa-chip'} title={row.exclusion?.reason}>
            {row.exclusion ? '' : '✓'}{row.direction ? DIRECTION_WORDS[row.direction] : row.label}{row.kind === 'motion' ? ` · ${row.name}` : ''}{row.exclusion ? row.exclusion.kind === 'mirrored' ? ' 뒤집어 씀' : ' 제외' : ` ${row.version}판`}
          </span>
        )) : <span className={base ? 'wa-chip' : 'wa-chip wa-chip-off'}>{base ? directionHint : loading ? '읽는 중' : '보낼 그림 없음'}</span>}</dd>
      </dl>
      {preview && <BackMotionWarning preview={preview} onStage={onStage} />}
      {preview?.trail && <TrailSend root={root} assetId={assetId} trail={preview.trail} disabled={sending} onChanged={() => void read()} />}
      {sent !== null ? <p className="wa-bar-text" role="status">{sent}번째 묶음 · aixel 보관함 · {gameName} 「aixel에서 가져오기」</p>
        : why && !loading && !(preview?.paletteIssues?.length && why.startsWith(PALETTE_OUTSIDE)) ? <p className="wa-side-why" role="status">{why}</p> : null}
      {preview && <SendPaletteIssues key={preview.expectedVersions.targetProfile?.gameId} root={root} assetId={assetId} preview={preview}
        onConfirmed={() => void read()} onStage={onStage} />}
      {error && preview ? <p className="wa-side-why">{error}</p> : null}
      {rows.some(row => row.sideUnknown) && <p className="wa-side-why">{UNKNOWN_HAND_SIDE_NOTE}</p>}
      {omitted && <p className="wa-side-why">전에 보낸 동작 중 빠진 항목을 상세 화면에서 확인합니다.</p>}
      <p className="wa-side-why" style={old ? undefined : { visibility: 'hidden' }}>옛 기준 동작을 함께 보낼지 상세 화면에서 확인합니다.</p>
      <div className="wa-side-foot">
        <button type="button" className="ws-btn" onClick={onClose}>닫기</button>
        <button type="button" className="ws-btn" disabled={sending} onClick={() => onDetails(false)}>자세히</button>
        <button type="button" className="ws-btn wa-next-orange" disabled={blocked || sending} title={why ?? undefined} onClick={() => void send()}>
          {sending ? '보내는 중' : '보내기'}
        </button>
      </div>
    </div>
  )
}
