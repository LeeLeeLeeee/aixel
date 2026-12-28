import { useState } from 'react'
import type { StageView } from '../../../shared/stages'
import { useGameInfo } from '../../stage/StageScreen'
import { rememberSentGame, useSendGame } from '../../stage/useSendGameName'

/** 게임에 보내기: which game, and the send itself. */
export function UiSend({ extras, root, assetId, versions, onSent, onClose }: {
  extras: boolean; root: string; assetId: string; versions: StageView['versions']; onSent: () => Promise<void>; onClose: () => void
}): React.JSX.Element | null {
  const version = versions.at(-1)
  const { gameId, own, gameName, picker, others } = useSendGame(root, assetId)
  const { info, reload } = useGameInfo(root, assetId, String(version?.exportVersion))
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!version) return null
  const sent = gameId && gameId !== own ? !!info?.sentTo?.includes(gameId) : version.exportVersion !== null
  const send = async (): Promise<void> => {
    setSending(true)
    setError(null)
    try {
      const result = await window.aixelExport.sendToGame({ root, assetId }, version.version, gameId)
      if (!result.ok) return setError(result.error)
      rememberSentGame(root, assetId, gameId)
      reload()
      await onSent()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSending(false)
    }
  }
  return <div className="ui-send">
    <h2>게임에 보내기</h2>
    <p>{version.version}판을 {gameName}에 보냅니다.</p>
    {extras && !gameId && !own ? <p className="hint hint-warn">연결된 게임이 없어 호환성을 확인할 수 없습니다. 말풍선과 고른 단추 표시가 든 한 벌은 최신 게임 앱에서만 열립니다.</p> : null}
    {others ? picker(sending, () => setError(null)) : null}
    {error ? <p className="hint hint-warn" role="alert">{error}</p> : sent ? <p role="status">보냈습니다. Workbench의 「방」에서 「게임 화면」을 열고, 아래의 한 벌 이름을 눌러 이 UI를 고르세요.</p> : null}
    <div className="ui-row">
      <button type="button" className="ws-btn" onClick={onClose}>닫기</button>
      <button type="button" className="ws-btn ui-main" disabled={sending || sent} onClick={() => void send()}>{sending ? '보내는 중' : '보내기'}</button>
    </div>
  </div>
}
