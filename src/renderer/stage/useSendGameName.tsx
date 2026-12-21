import { useEffect, useState } from 'react'
import { gameLabel, type StageDefaults } from '../../shared/stages'

export function useSendGame(root: string, assetId: string) {
  const [games, setGames] = useState<StageDefaults[]>([])
  const [own, setOwn] = useState<string | null>(null)
  const [gameId, setGameId] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void Promise.all([window.aixelStageSetup.listProfiles(root), window.aixelExport.gameInfo({ root, assetId })]).then(([profiles, info]) => {
      if (!live) return
      setOwn(info.ok ? info.info.gameId ?? null : null)
      setGames(profiles.ok ? profiles.profiles.filter(p => !!p.gameId) : [])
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
  return { gameId, gameName: label(gameId ?? own), picker }
}
