import { useEffect, useState } from 'react'
import { gameLabel } from '../../shared/stages'

export function useSendGameName(root: string, assetId: string): string {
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
  return gameName
}
