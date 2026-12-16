/** W82 T2: the 16 pieces as a 4 × 4 sheet beside the map. A piece is a button: its number, 「안 쓰임」 when the map does
 * not use it, 「고름」 when picked. */
export function PieceSheet(p: { pieces: string[]; uses: number[]; picked: number | null; size: number; onPick(n: number): void; label: string }): React.JSX.Element {
  const cell = p.size / 4
  return <div className="tm-sheet" role="group" aria-label={p.label} style={{ width: p.size, height: p.size }}>
    {p.pieces.map((url, n) => <button key={n} type="button" className="tm-sheet-piece" aria-pressed={p.picked === n}
      aria-label={`조각 ${n}`} title={`조각 ${n} · ${p.uses[n] ? `맵에서 ${p.uses[n]}곳` : '안 쓰임'}${p.picked === n ? ' · 고름' : ''}`}
      style={{ left: (n % 4) * cell, top: Math.floor(n / 4) * cell, width: cell, height: cell }} onClick={() => p.onPick(n)}>
      <img src={url} alt="" />
      {p.uses[n] ? null : <span className="tm-sheet-unused">안 쓰임</span>}
    </button>)}
  </div>
}
