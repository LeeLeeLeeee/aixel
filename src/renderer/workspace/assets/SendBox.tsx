import { useCallback, useEffect, useState } from 'react'
import { EXPORT_PLAN_CHANGED, type ExportPreview } from '../../../shared/exportPreview'
import { UNKNOWN_HAND_SIDE_NOTE } from '../../../shared/heldArm'
import { DIRECTION_WORDS } from '../../../shared/rig'
import { gameLabel } from '../../../shared/stages'
import { OldMotionsAsk, oldMotionsWords } from '../../stage/OldMotionsAsk'

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)
const sentBlocker = /^\d+판은 이미 게임에 보냈습니다 \((\d+)번째 보냄\)\.$/

/**
 * W81 F 게임에 보내기 확인: the same plan and send as the old 「게임에 보내기」 task (inspectCharacterSend, then
 * sendToGame with the versions it read), in the box at the canvas's right. With no motion it sends the pose alone.
 */
export function SendBox({ root, assetId, onClose, onSent, onFixMotions }: {
  root: string
  assetId: string
  onClose: () => void
  /** 「동작 먼저 고치기」 when motions are on an older 기준 그림: those motions' names. */
  onFixMotions: (names: string[]) => void
  onSent: (exportVersion: number) => void
}): React.JSX.Element {
  const [preview, setPreview] = useState<ExportPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState<number | null>(null)
  /** 리뷰 5: as the old send, motions on an older 기준 그림 are asked about before sending. */
  const [ask, setAsk] = useState(false)
  /**
   * W81 F2b: the game it goes to. A character's bundle carries the game it was made for (its profile), so with several
   * connected games the box names that one rather than offering a choice the bundle would not follow.
   */
  const [gameName, setGameName] = useState('game-workbench')
  useEffect(() => {
    let live = true
    void Promise.all([window.aixelStageSetup.listProfiles(root), window.aixelExport.gameInfo({ root, assetId })]).then(([profiles, info]) => {
      const own = info.ok ? info.info.gameId ?? null : null
      const profile = profiles.ok ? profiles.profiles.find((p) => p.gameId === own) : undefined
      if (live) setGameName(profile ? gameLabel(profile) : 'game-workbench')
    }, () => undefined)
    return () => { live = false }
  }, [root, assetId])
  const read = useCallback(async () => {
    const result = await window.aixelExport.inspectCharacterSend({ root, assetId }).catch((reason: unknown) => ({ ok: false as const, error: messageOf(reason) }))
    if (result.ok) setPreview(result.preview)
    else setError(result.error)
  }, [root, assetId])
  useEffect(() => { void read() }, [read])

  const rows = preview?.rows ?? []
  const base = rows.find(({ kind }) => kind === 'base')
  const baseMotions = rows.filter(({ kind, direction }) => kind === 'motion' && !direction)
  const directions = rows.filter(({ kind, direction }) => kind === 'direction' || (kind === 'motion' && direction))
  const loading = !preview && !error
  const baseDirection = base?.direction ? `${DIRECTION_WORDS[base.direction]} 1장` : '기준 방향 1장'
  const directionHint = preview?.sideView ? '옆모습 1장 · 게임에서 왼쪽을 볼 때 좌우 반전' : baseDirection
  const already = preview?.blockers.length === 1 ? sentBlocker.exec(preview.blockers[0]) : null
  const blocked = !preview || preview.baseVersion === null || preview.blockers.length > 0
  const oldNames = [...new Set(preview?.olderSourceMotions ?? [])]
  const oldLabels = oldNames.map((name) => rows.find((row) => row.kind === 'motion' && row.name === name && row.olderSource)?.label ?? name)
  const why = !preview ? (error ?? '보낼 판 읽는 중') : already ? `같은 판으로 이미 ${already[1]}번째 묶음을 보냄` : preview.blockers[0] ?? null
  const send = async (): Promise<void> => {
    if (blocked || sending || !preview || preview.baseVersion === null) return
    if (oldNames.length && !ask) return setAsk(true)
    setAsk(false)
    setSending(true)
    setError(null)
    try {
      const result = await window.aixelExport.sendToGame({ root, assetId }, preview.baseVersion, undefined, preview.expectedVersions)
        .catch((reason: unknown) => ({ ok: false as const, error: messageOf(reason) }))
      if (result.ok) {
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
      <div className="wa-side-head"><h2>게임에 보내기</h2><span className="wa-bar-text">{baseMotions.length ? `동작 ${baseMotions.length}` : '자세만'}</span></div>
      <dl>
        <dt>받는 곳</dt><dd><span className="wa-chip wa-chip-off">aixel 보관함 → {gameName}</span></dd>
        <dt>보낼 판</dt><dd><span className="wa-chip">{base ? `${base.label} ${base.version ?? '-'}판` : loading ? '읽는 중' : '보낼 판 없음'}</span></dd>
        <dt>동작</dt><dd>{baseMotions.length ? baseMotions.map((row) => (
          <span key={row.id} className={row.exclusion ? 'wa-chip wa-chip-off' : 'wa-chip'} title={row.exclusion?.reason}>
            {row.exclusion ? '' : '✓'}{row.name} {row.version === null ? '확정 판 없음' : `${row.version}판 · ${row.frameCount}컷`}{row.olderSource ? ' · 옛 기준' : ''}
          </span>
        )) : <span className="wa-chip wa-chip-off">동작 없음 · 자세만</span>}</dd>
        <dt>방향</dt><dd>{directions.length ? directions.map((row) => (
          <span key={row.id} className={row.exclusion ? 'wa-chip wa-chip-off' : 'wa-chip'} title={row.exclusion?.reason}>
            {row.exclusion ? '' : '✓'}{row.direction ? DIRECTION_WORDS[row.direction] : row.label}{row.kind === 'motion' ? ` · ${row.name}` : ''}
          </span>
        )) : <span className={base ? 'wa-chip' : 'wa-chip wa-chip-off'}>{base ? directionHint : loading ? '읽는 중' : '보낼 그림 없음'}</span>}</dd>
      </dl>
      {sent !== null ? <p className="wa-bar-text" role="status">{sent}번째 묶음 · aixel 보관함 · {gameName} 「aixel에서 가져오기」</p>
        : why && !loading ? <p className="wa-side-why" role="status">{why}</p> : null}
      {error && preview ? <p className="wa-side-why">{error}</p> : null}
      {rows.some(row => row.sideUnknown) && <p className="wa-side-why">{UNKNOWN_HAND_SIDE_NOTE}</p>}
      {oldLabels.length && !ask ? <p className="wa-side-why">{oldMotionsWords(oldLabels)} 게임에서 동작마다 기준 그림이 다르게 보입니다.</p> : null}
      {ask ? <OldMotionsAsk names={oldLabels} className="wa-side-foot" sendDisabled={blocked || sending}
        onSend={() => void send()} onFix={() => { setAsk(false); onFixMotions(oldNames) }} />
        : <div className="wa-side-foot">
          <button type="button" className="ws-btn" onClick={onClose}>닫기</button>
          <button type="button" className="ws-btn wa-next-orange" disabled={blocked || sending} title={why ?? undefined} onClick={() => void send()}>
            {sending ? '보내는 중' : '보내기'}
          </button>
        </div>}
    </div>
  )
}
