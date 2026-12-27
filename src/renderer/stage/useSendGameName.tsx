import { useEffect, useState } from 'react'
import { gameLabel, type StageDefaults } from '../../shared/stages'

const lastKey = (root: string, assetId: string) => `aixel.send.game:${root}|${assetId}`

/** The game the asset last went to, kept beside the app and never in the library; absent for its own game. */
function lastGame(root: string, assetId: string): string | null {
  try {
    return localStorage.getItem(lastKey(root, assetId))
  } catch {
    return null
  }
}

export function rememberSentGame(root: string, assetId: string, gameId: string | null): void {
  try {
    if (gameId) localStorage.setItem(lastKey(root, assetId), gameId)
    else localStorage.removeItem(lastKey(root, assetId))
  } catch {
    // A full or refused store only loses the choice after a restart.
  }
}

export function useSendGame(root: string, assetId: string, allowUnprofiled = false) {
  const [games, setGames] = useState<StageDefaults[]>([])
  const [own, setOwn] = useState<string | null>(null)
  const [gameId, setGameId] = useState(() => lastGame(root, assetId))
  useEffect(() => {
    let live = true
    setGameId(lastGame(root, assetId))
    void Promise.all([window.aixelStageSetup.listProfiles(root), window.aixelExport.gameInfo({ root, assetId })]).then(([profiles, info]) => {
      if (!live) return
      setOwn(info.ok ? info.info.gameId ?? null : null)
      const listed = profiles.ok ? profiles.profiles.filter(p => !!p.gameId) : []
      setGames(listed)
      // The game went away since the last send: back to the asset's own.
      setGameId(id => listed.some(p => p.gameId === id) ? id : null)
    }, () => undefined)
    return () => { live = false }
  }, [root, assetId])
  const label = (id: string | null) => {
    const profile = games.find(p => p.gameId === id)
    return profile ? gameLabel(profile) : 'game-workbench'
  }
  const picker = (disabled: boolean, reset: () => void) => !games.length ? null : (
    <label>받는 게임 <select value={gameId ?? ''} disabled={disabled} onChange={event => {
      reset()
      setGameId(event.target.value || null)
    }}>
      <option value="">기본 · {label(own)}</option>
      {games.map(game => <option key={game.gameId} value={game.gameId ?? ''}>{gameLabel(game)}</option>)}
    </select></label>
  )
  const screenHeight = games.find(game => game.gameId === (gameId ?? own))?.screenHeight
  return { gameId, own, screenHeight, gameName: label(gameId ?? own), picker, others: (!!own || allowUnprofiled) && games.some(p => p.gameId !== own) }
}
