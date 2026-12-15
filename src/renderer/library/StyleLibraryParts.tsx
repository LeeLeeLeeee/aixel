import { useEffect, useState } from 'react'
import type { LibraryPalette, PaletteRef } from '../../shared/palettes'
import type { StyleImageRef, StyleTarget, StyleUsage } from '../../shared/styles'
import { gameName, paletteKey } from './styleLibraryModel'

export function StylePicture({ root, target, image, label, empty, className = '' }: {
  root: string; target: StyleTarget; image?: StyleImageRef; label?: string; empty?: string; className?: string
}) {
  const styleId = 'styleId' in target ? target.styleId : undefined
  const draftId = 'draftId' in target ? target.draftId : undefined
  const request = image && { root, id: draftId ?? styleId, image }
  const requestKey = JSON.stringify(request)
  const [loaded, setLoaded] = useState<{ key: string; src: string | null }>()
  useEffect(() => {
    if (!image) return
    let live = true
    const read = (src: string | null) => { if (live) setLoaded({ key: requestKey, src }) }
    void window.aixelStyles.readImage(root, draftId !== undefined ? { draftId } : { styleId: styleId! }, image)
      .then((result) => read(result.ok ? result.value : null), () => read(null))
    return () => { live = false }
  }, [root, styleId, draftId, image, requestKey])
  const src = loaded?.key === requestKey ? loaded?.src : undefined
  return <div className={`style-picture ${className}`}>
    {src ? <img src={src} alt={label ?? image?.name ?? ''} /> : src === null ? '그림을 읽을 수 없음' : !image ? empty : null}
  </div>
}

export function useStylePalette(root: string, ref: PaletteRef | null, palettes: LibraryPalette[]) {
  const key = paletteKey(ref)
  const paletteId = ref?.paletteId
  const version = ref?.version
  const current = palettes.find((palette) => paletteKey(palette) === key)
  const [read, setRead] = useState<{ key: string; palette: LibraryPalette | null }>()
  useEffect(() => {
    if (current || !paletteId || version === undefined) return
    let live = true
    const take = (palette: LibraryPalette | null) => { if (live) setRead({ key, palette }) }
    void window.aixelPalettes.read(root, paletteId, version)
      .then((result) => take(result.ok ? result.value : null), () => take(null))
    return () => { live = false }
  }, [root, current, key, paletteId, version])
  return current ?? (read?.key === key ? read.palette : undefined)
}

export function paletteLabel(palette: LibraryPalette): string {
  return `${palette.name} ${palette.version}판 · ${palette.colors.length}색`
}

export function StyleError({ error }: { error: string }) {
  return error ? <details className="style-error"><summary>오류 상세</summary><p>{error}</p></details> : null
}

export function StyleUseList({ usage }: { usage: StyleUsage }) {
  return <>
    <ul className="style-uses" aria-label="쓰는 에셋">
      {usage.assets.length ? usage.assets.map((asset) => <li key={asset.assetId}>
        <span>{asset.name}</span><span>{asset.versions.map((version) => `${version}판`).join(', ')}</span>
      </li>) : <li>쓰는 에셋 없음</li>}
    </ul>
    {usage.profiles.length > 0 && <div className="style-games">
      <h3>게임 기본</h3>
      <ul className="style-uses" aria-label="게임 기본">
        {usage.profiles.map((game) => <li key={`${game.gameId}-${game.version}-${Boolean(game.pending)}`}>
          <span>{gameName(game)}</span><span>{game.version}판{game.pending ? ' · 반영 대기' : ''}</span>
        </li>)}
      </ul>
      <span className="style-note">game-workbench › 게임 설정 › 게임 화풍</span>
    </div>}
  </>
}
