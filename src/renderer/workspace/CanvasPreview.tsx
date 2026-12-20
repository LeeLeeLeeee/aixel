import { useState, type ReactNode } from 'react'
import { PictureAtGameSize, usePictureSize } from '../editor/EditorPreview'
import { canvasWords } from '../stage/words'

export function useCanvasStillPreview(game: string | null, design: string | null, base: string | null): {
  choice: ReactNode
  picture: ReactNode
} {
  const [selected, select] = useState<string | null>(null)
  const size = usePictureSize(game)
  const kind = selected ?? (game ? 'game' : design ? 'design' : 'none')
  const src = kind === 'design' ? design : kind === 'base' ? base : null
  const label = kind === 'design' ? canvasWords.design : canvasWords.basePicture
  return {
    choice: <select className="ws-btn ws-preview-choice" aria-label={canvasWords.preview} value={kind}
      onChange={(event) => select(event.currentTarget.value)}>
      <option value="game" disabled={!game}>{canvasWords.game}</option>
      <option value="design" disabled={!design}>{canvasWords.design}</option>
      <option value="base" disabled={!base}>{canvasWords.basePicture}</option>
      <option value="none">미리 보기 닫기</option>
    </select>,
    picture: kind === 'game' && size && game ? <PictureAtGameSize src={game} {...size} />
      : src ? <aside className="ed-ws-preview ed-ws-preview-picture" aria-label={label}>
        <header>{label}</header><img className={kind === 'base' ? 'px' : undefined} src={src} alt="" />
      </aside> : null
  }
}
