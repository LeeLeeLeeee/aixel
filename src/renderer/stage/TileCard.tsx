import { useState } from 'react'
import type { KindFinish, KindPanelView } from '../../shared/kinds'
import type { StageCheck, TilePreviewResult } from '../../shared/stages'
import { MATERIAL_EDGE_LABELS, TILESET_VARIANT_LIMIT, type MaterialEdge, type TileTransform } from '../../shared/tileKinds'

interface Props {
  view: KindPanelView
  checks: StageCheck[]
  selected?: string
  draftHash?: string
  why: string | null
  startWhy: string | null
  onSelect: (cut: string) => void
  onEdge: (cut: string, edge: MaterialEdge, side: number) => void
  onFound: (count: number) => void
  onSave: (finish: KindFinish) => void
  onVariant: (side: 'upper' | 'lower', cut?: string) => void
  onTransform: (transform: TileTransform) => void
  onPreview: (transform: TileTransform) => Promise<TilePreviewResult>
}

type TilesetFinish = Extract<KindFinish, { kind: 'tileset' }>
const SIDES = { upper: '위', lower: '아래' } as const

function MaterialCard({ view, checks, selected, startWhy, onSelect, onEdge, onFound }: Props) {
  const settings = view.tileSettings
  if (settings?.kind !== 'material') return null
  const { variants, repeat, tileSize } = settings.material
  const tiles = view.tileCuts ?? []
  const current = tiles.find(({ id }) => id === selected) ?? tiles[0]
  const horizontal = repeat !== 'vertical'
  const vertical = repeat !== 'horizontal'
  const edges: MaterialEdge[] = [...(horizontal ? ['left', 'right'] as const : []), ...(vertical ? ['top', 'bottom'] as const : [])]
  const found = view.found && view.found < variants ? view.found : null
  return <>
    <p>요청 {variants}장 · 만든 {view.finish ? tiles.length : 0}장</p>
    <div className="seg">
      {tiles.map(({ id }, index) => <button key={id} type="button" aria-pressed={id === current?.id} onClick={() => onSelect(id)}>변형 {index + 1}</button>)}
    </div>
    {current ? <>
      <div className="tile-repeat" role="img" aria-label="반복해서 붙인 재질"
        style={{ width: horizontal ? 144 : 48, height: vertical ? 144 : 48, backgroundImage: `url("${current.preview}")` }} />
      <div className="seg">
        {edges.map((edge) => <button key={edge} type="button" onClick={() => onEdge(current.id, edge, tileSize)}>{MATERIAL_EDGE_LABELS[edge]}</button>)}
      </div>
    </> : null}
    {checks.filter(({ id }) => /seams/i.test(id)).map(({ id, text }) => <p key={id} className="hint">{text}</p>)}
    {found ? <>
      <button type="button" className="btn" disabled={!!startWhy} onClick={() => onFound(found)}>찾은 {found}장으로 만들기</button>
      <p className="hint why-slot">{startWhy ?? '그림을 고치려면 04 손질로 돌아가세요.'}</p>
    </> : null}
  </>
}

function TileOrientation({ props, cut, canRotate }: { props: Props; cut: string; canRotate: boolean }) {
  const [preview, setPreview] = useState<{ transform: TileTransform; result: TilePreviewResult }>()
  const [busy, setBusy] = useState(false)
  async function show(rotate: TileTransform['rotate'], flipX: boolean, flipY: boolean) {
    const transform = { cut, rotate, flipX, flipY }
    setBusy(true)
    try {
      setPreview({ transform, result: await props.onPreview(transform) })
    } finally {
      setBusy(false)
    }
  }
  const result = preview?.result
  const wrong = result?.ok ? result.runs.reduce((total, [, from, to]) => total + to - from, 0) : 0
  return <>
    <div className="run-actions">
      <button className="btn btn-sm" type="button" disabled={busy || !!props.why || !canRotate} onClick={() => void show(90, false, false)}>시계 방향 90°</button>
      <button className="btn btn-sm" type="button" disabled={busy || !!props.why} onClick={() => void show(0, true, false)}>좌우 뒤집기</button>
      <button className="btn btn-sm" type="button" disabled={busy || !!props.why} onClick={() => void show(0, false, true)}>위아래 뒤집기</button>
    </div>
    <p className="hint why-slot">{busy ? '바꾼 타일을 검사하고 있습니다.' : props.why ?? (!canRotate ? '쿼터뷰 타일은 뒤집기만 할 수 있습니다.' : '')}</p>
    {result?.ok && preview ? <div className="tile-orientation">
      <img src={result.image} alt="바꾼 타일" />
      <p className="hint">{result.checked ? wrong ? `바꾼 뒤 재질 자리가 어긋난 곳 ${wrong}칸` : '바꾼 뒤 재질 자리가 맞습니다.' : '위·아래 재질의 색을 구별할 수 없어 자리를 검사하지 못했습니다.'}</p>
      <button type="button" className="btn btn-sm" disabled={busy || !!props.why} onClick={() => props.onTransform(preview.transform)}>바꾼 타일 적용</button>
    </div> : result && !result.ok ? <p className="hint hint-warn">{result.error}</p> : null}
  </>
}

function VariantWeights({ finish, why, onSave }: Pick<Props, 'why' | 'onSave'> & { finish: TilesetFinish }) {
  const [weights, setWeights] = useState(() => ({
    upper: (finish.weights?.upper ?? [1]).map(String),
    lower: (finish.weights?.lower ?? [1]).map(String)
  }))
  const parsed = { upper: weights.upper.map(Number), lower: weights.lower.map(Number) }
  const invalid = (['upper', 'lower'] as const).some((side) =>
    weights[side].some((value) => !/^\d+$/.test(value)) ||
    parsed[side].reduce((sum, weight) => sum + weight, 0) > 4294967295 ||
    !parsed[side].some((weight) => weight > 0))
  return <div className="kind-form">
    {(['upper', 'lower'] as const).map((side) => <fieldset key={side}>
      <legend>{SIDES[side]} 재질 비율</legend>
      {weights[side].map((weight, index) => <label key={index}>{index ? `변형 ${index}` : '기본'}
        <input className="input" type="number" min={0} max={4294967295} value={weight}
          onChange={(e) => setWeights({ ...weights, [side]: weights[side].map((value, i) => i === index ? e.target.value : value) })} />
      </label>)}
    </fieldset>)}
    <div className="run-actions">
      <button className="btn btn-sm" type="button" disabled={!!why || invalid} onClick={() => onSave({ ...finish, weights: parsed })}>비율 저장</button>
    </div>
    <p className="hint why-slot">{why ?? (invalid ? '각 재질의 비율 합은 1–4,294,967,295 사이여야 합니다.' : '')}</p>
  </div>
}

function TilesetCard(props: Props & { finish: TilesetFinish }) {
  const { finish, view, selected, why, onSelect, onVariant } = props
  const [sheet, setSheet] = useState(false)
  const island = view.review.find(({ label }) => label === '이어 붙인 섬')
  const image = (id: string) => view.tileCuts?.find((cut) => cut.id === id)?.preview
  const cutButton = (id: string, label: string) => <button key={id} type="button" className="btn btn-sm tile-cut"
    aria-pressed={selected === id} onClick={() => onSelect(id)}><img src={image(id)} alt="" />{label}</button>
  const canOrient = !!selected && [...finish.tiles, finish.lower].includes(selected)
  return <>
    <div className="seg">
      <button type="button" aria-pressed={!sheet} onClick={() => setSheet(false)}>이어 붙인 섬</button>
      <button type="button" aria-pressed={sheet} onClick={() => setSheet(true)}>타일 시트</button>
    </div>
    <div className="tile-sheet">
      {sheet ? <>
        {finish.tiles.map((id, index) => cutButton(id, `타일 ${index}`))}
        {finish.lower ? cutButton(finish.lower, '아래 바탕') : null}
      </> : island ? <img className="tile-island" src={island.image} alt={island.label} /> : <p className="hint">다시 검사하면 이어 붙인 섬을 볼 수 있습니다.</p>}
    </div>
    {sheet && canOrient ? <TileOrientation key={`${selected}/${props.draftHash}`} props={props} cut={selected}
      canRotate={view.tileSettings?.kind === 'tileset' && view.tileSettings.tileset.view !== 'quarter'} /> : null}
    {(['upper', 'lower'] as const).map((side) => {
      const variants = finish.variants[side]
      const full = variants.length >= TILESET_VARIANT_LIMIT
      return <div key={side}>
        <div className="run-actions">
          <button className="btn btn-sm" type="button" disabled={!!why || full} onClick={() => onVariant(side)}>{SIDES[side]} 변형 더하기</button>
          {selected && variants.includes(selected) ? <button className="btn btn-sm" type="button" disabled={!!why}
            onClick={() => onVariant(side, selected)}>{SIDES[side]} 변형 지우기</button> : null}
        </div>
        <p className="hint why-slot">{why ?? (full ? '한쪽에 변형을 네 장까지 둘 수 있습니다.' : '')}</p>
        <div className="tile-sheet">{variants.map((id, index) => cutButton(id, `${SIDES[side]} 변형 ${index + 1}`))}</div>
      </div>
    })}
    {finish.weights ? <VariantWeights key={JSON.stringify(finish.weights)} {...props} /> : null}
  </>
}

export function TileCard(props: Props) {
  const { view } = props
  const title = view.panel === 'material' ? '재질 변형' : view.panel === 'tileset' ? '타일셋 조립' : '벽 조각과 견본 방'
  const review = view.panel === 'wall' ? view.review : view.review.filter(({ label }) => label !== '이어 붙인 섬')
  return <section className="card kind-card">
    <h3>{title}</h3>
    {view.panel === 'material' ? <MaterialCard {...props} /> : null}
    {view.finish?.kind === 'tileset' ? <TilesetCard {...props} finish={view.finish} /> : null}
    {view.panel === 'wall' ? <p className="hint">그림과 이음새는 04 손질에서 고칩니다.</p> : null}
    {review.length ? <details>
      <summary>검토 그림</summary>
      {review.map(({ label, image }) => <figure key={label}><img className="tile-island" src={image} alt={label} /><figcaption>{label}</figcaption></figure>)}
    </details> : null}
  </section>
}
