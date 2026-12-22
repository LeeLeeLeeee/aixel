/**
 * W82 Tkind (KindTileset): every piece of a tileset on one grid, eight to a row (47 pieces → 8 × 6), beside the 견본 방.
 * Pressing a piece picks it; the room then outlines every place it is used, and the line under the grid says how many.
 */
export function PieceGrid(p: {
  pieces: { id: string; preview: string | null }[]
  picked: string | null
  uses(id: string): number
  /** Pieces counted in the room (a 견본 방 exists). */
  counted: boolean
  onPick(id: string): void
  lastIsLower?: boolean
  columns?: number
  children?: React.ReactNode
}): React.JSX.Element {
  const columns = p.columns ?? 8
  const rows = Math.ceil(p.pieces.length / columns)
  const index = p.pieces.findIndex(({ id }) => id === p.picked)
  const pieceLabel = (i: number) => p.lastIsLower && i === p.pieces.length - 1 ? '빈칸 · 아래 바탕' : `조각 ${i + 1}`
  return <div className="tw-piece-grid">
    <strong>{p.lastIsLower ? `조각 ${p.pieces.length - 1}장 · ${columns} × ${rows}칸 · 빈칸 1개` : `조각 ${p.pieces.length} · ${columns} × ${rows}`}</strong>
    <div className="tw-piece-cells" role="group" aria-label="조각 격자" style={{ gridTemplateColumns: `repeat(${columns}, 48px)` }}>
      {p.pieces.map(({ id, preview }, i) => <button key={id} type="button" className="tw-piece-cell" aria-label={pieceLabel(i)} aria-pressed={id === p.picked}
        title={`${pieceLabel(i)}${p.counted ? ` · 방에서 ${p.uses(id)}곳` : ''}${id === p.picked ? ' · 고름' : ''}`} onClick={() => p.onPick(id)}>
        {preview ? <img src={preview} alt="" /> : null}
      </button>)}
    </div>
    {/* Always one line tall, so picking a piece never moves the grid. */}
    <span className="tw-piece-line">{index >= 0 ? `${pieceLabel(index)}${p.counted ? ` · 방에서 ${p.uses(p.picked!)}곳` : ''}` : ''}</span>
    {p.children}
  </div>
}
