import type { KindPanelView } from '../../shared/kinds'
import type { StageCheck } from '../../shared/stages'
import { DOOR_ROOM_LABEL, LEGACY_DOOR_ROOM_LABEL, MATERIAL_EDGE_LABELS, type MaterialEdge } from '../../shared/tileKinds'

interface Props {
  view: KindPanelView
  checks: StageCheck[]
  selected?: string
  startWhy: string | null
  onSelect: (cut: string) => void
  onEdge: (cut: string, edge: MaterialEdge, side: number) => void
  onFound: (count: number) => void
}

function MaterialCard({ view, checks, selected, startWhy, onSelect, onEdge, onFound }: Props) {
  const settings = view.tileSettings
  if (settings?.kind !== 'material') return null
  const { variants, repeat, tileSize } = settings.material
  const tiles = view.tileCuts ?? []
  const currentIndex = Math.max(0, tiles.findIndex(({ id }) => id === selected))
  const current = tiles[currentIndex]
  const horizontal = repeat !== 'vertical'
  const vertical = repeat !== 'horizontal'
  const edges: MaterialEdge[] = [...(horizontal ? ['left', 'right'] as const : []), ...(vertical ? ['top', 'bottom'] as const : [])]
  const found = view.found && view.found < variants ? view.found : null
  return <>
    <p>요청 {variants}장 · 만든 {view.finish ? tiles.length : 0}장{current ? ` · 변형 ${currentIndex + 1} 선택` : ''}</p>
    <div className="seg">
      {tiles.map(({ id }, index) => <button key={id} type="button" aria-pressed={id === current?.id} onClick={() => onSelect(id)}>변형 {index + 1}</button>)}
    </div>
    {current ? <>
      <p className="hint">게임 크기 · 한 칸 {tileSize}px</p>
      <div className="tile-repeat" role="img" aria-label="게임 크기로 이어 붙인 재질"
        style={{ width: horizontal ? '100%' : tileSize, height: vertical ? tileSize * Math.max(3, Math.floor(112 / tileSize)) : tileSize,
          backgroundSize: `${tileSize}px ${tileSize}px`, backgroundImage: `url("${current.preview}")` }} />
      <p className="hint">확대해서 보기</p>
      <div className="tile-repeat" role="img" aria-label="반복해서 붙인 재질"
        style={{ width: horizontal ? 144 : 48, height: vertical ? 144 : 48, backgroundImage: `url("${current.preview}")` }} />
      <div className="seg">
        {edges.map((edge) => <button key={edge} type="button" onClick={() => onEdge(current.id, edge, tileSize)}>{MATERIAL_EDGE_LABELS[edge]}</button>)}
      </div>
      <p className="hint">칠한 곳 다시 요청 · 변형 {tiles.length}장 같은 위치 변경</p>
    </> : null}
    {checks.filter(({ id }) => /seams/i.test(id)).map(({ id, text }) => <p key={id} className="hint">{text}</p>)}
    {found ? <>
      <button type="button" className="btn" disabled={!!startWhy} onClick={() => onFound(found)}>찾은 {found}장으로 만들기</button>
      <p className="hint why-slot">{startWhy ?? ''}</p>
    </> : null}
  </>
}

export function TileCard(props: Props) {
  const { view } = props
  if (view.panel === 'tile-motion') return <section className="card kind-card">
    <h3>움직임</h3>
    <p className="hint">마무리의 확정 판으로 움직일 쪽과 무늬를 만듭니다. 아래 「움직임 실행」을 누르세요.</p>
  </section>
  const title = view.panel === 'material' ? '재질 변형' : view.panel === 'wall' ? '벽 조각과 견본 방' : null
  const review = view.review.filter(({ label }) => {
    if (view.tileSettings?.kind === 'door') return label !== DOOR_ROOM_LABEL && label !== LEGACY_DOOR_ROOM_LABEL
    return view.panel === 'wall' || label !== '이어 붙인 섬'
  })
  return <section className="card kind-card tile-kind-card">
    {title && <h3>{title}</h3>}
    {view.panel === 'material' ? <MaterialCard {...props} /> : null}
    {view.panel === 'wall' ? <p className="hint">그림과 이음새는 손질에서 고칩니다.</p> : null}
    {review.length ? <details>
      <summary>검토 그림</summary>
      {review.map(({ label, image }) => <figure key={label}><img className="tile-island" src={image} alt={label} /><figcaption>{label}</figcaption></figure>)}
    </details> : null}
  </section>
}
