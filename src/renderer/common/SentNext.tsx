import { useState } from 'react'
import { SENT_NEXT } from '../../shared/api'

/**
 * 사용성 16: after a send, what puts it in the game (game-workbench's 「aixel에서 가져오기」) and 「폴더 열기」 for the
 * folder it went to: the asset's, or the library's `exports/` for 「모두 보내기」. M47: `lead` (the screen's own buttons,
 * such as 「보냄」) shares one row with 「폴더 열기」, so the send's result and what is next read as one line.
 */
export function SentNext({ root, assetId, lead }: { root: string; assetId?: string; lead?: React.ReactNode }): React.JSX.Element {
  const [error, setError] = useState<string | null>(null)
  const open = (
    <button type="button" className="btn btn-sm" onClick={() => void window.aixelExport.openFolder({ root, ...(assetId ? { assetId } : {}) })
      .then((r) => setError(r.ok ? null : `폴더를 열지 못했습니다: ${r.error}`))}>폴더 열기</button>
  )
  return (
    <div className="sent-next">
      {lead ? <div className="todo-next-buttons">{lead}{open}</div> : null}
      <p className="hint">{SENT_NEXT}</p>
      {lead ? null : open}
      {error ? <p className="hint hint-warn">{error}</p> : null}
    </div>
  )
}
