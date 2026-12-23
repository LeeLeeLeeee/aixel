import { useState } from 'react'
import { SENT_NEXT } from '../../shared/api'

/** 「폴더 열기」 for the folder a send went to: the asset's, or the library's `exports/` for 「모두 보내기」. */
export function OpenFolderButton({ root, assetId, gameId, onError }: { root: string; assetId?: string; gameId?: string | null; onError: (error: string | null) => void }): React.JSX.Element {
  return (
    <button type="button" className="btn btn-sm" onClick={() => void window.aixelExport.openFolder({ root, assetId, gameId })
      .then((r) => onError(r.ok ? null : `폴더를 열지 못했습니다: ${r.error}`))}>폴더 열기</button>
  )
}

/**
 * 사용성 16: after a send, what puts it in the game (game-workbench's 「aixel에서 가져오기」) and 「폴더 열기」. M47: `lead`
 * (the screen's own buttons, such as 「보냄」) shares one row with 「폴더 열기」; `folder: false` leaves the button to a row
 * the caller has (the confirm card's) and says only what is next.
 */
export function SentNext({ root, assetId, gameId, lead, folder = true, hint = true }: { root: string; assetId?: string; gameId?: string | null; lead?: React.ReactNode; folder?: boolean; hint?: boolean }): React.JSX.Element {
  const [error, setError] = useState<string | null>(null)
  const open = folder ? <OpenFolderButton root={root} assetId={assetId} gameId={gameId} onError={setError} /> : null
  return (
    <div className="sent-next">
      {lead ? <div className="todo-next-buttons">{lead}{open}</div> : null}
      {hint ? <p className="hint">{SENT_NEXT}</p> : null}
      {lead ? null : open}
      {error ? <p className="hint hint-warn">{error}</p> : null}
    </div>
  )
}
