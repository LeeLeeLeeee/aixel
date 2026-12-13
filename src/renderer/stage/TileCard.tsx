import { useState } from 'react'
import type { KindFinish, KindPanelView } from '../../shared/kinds'
import type { StageCheck, TilePreviewResult } from '../../shared/stages'
import { MATERIAL_EDGE_LABELS, TILESET_VARIANT_LIMIT, type MaterialEdge, type TileTransform } from '../../shared/tileKinds'
import { StepChips } from '../common/StepChips'
import { useImageSize } from '../common/images'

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
      <p className="hint">가장자리를 누르면 그 띠를 칠한 곳으로 고릅니다. 다시 요청은 모든 변형의 같은 칸을 함께 고칩니다.</p>
    </> : null}
    {checks.filter(({ id }) => /seams/i.test(id)).map(({ id, text }) => <p key={id} className="hint">{text}</p>)}
    {found ? <>
      <button type="button" className="btn" disabled={!!startWhy} onClick={() => onFound(found)}>찾은 {found}장으로 만들기</button>
      <p className="hint why-slot">{startWhy ?? '그림을 고치려면 손질로 돌아가세요.'}</p>
    </> : null}
  </>
}

/** Always on screen in the sheet view so picking a tile never pushes the rest down; the preview keeps its own fixed box. */
function TileOrientation({ props, cut, label, notWhy, canRotate }: {
  props: Props; cut: string | null; label: string | null; notWhy: string | null; canRotate: boolean
}) {
  const [preview, setPreview] = useState<{ transform: TileTransform; result: TilePreviewResult }>()
  const [busy, setBusy] = useState(false)
  async function show(rotate: TileTransform['rotate'], flipX: boolean, flipY: boolean) {
    if (!cut) return
    const transform = { cut, rotate, flipX, flipY }
    setBusy(true)
    try {
      setPreview({ transform, result: await props.onPreview(transform) })
    } finally {
      setBusy(false)
    }
  }
  const result = preview?.result
  const imageSize = useImageSize(result?.ok ? result.image : null)
  const wrong = result?.ok ? result.runs.reduce((total, [, from, to]) => total + to - from, 0) : 0
  const why = busy ? '바꾼 타일을 검사하고 있습니다.' : props.why ?? notWhy
  const rotateWhy = why ?? (!canRotate ? '쿼터뷰 타일은 뒤집기만 할 수 있습니다.' : null)
  const applyWhy = (busy ? '바꾼 타일을 검사하고 있습니다.' : props.why) ?? (result?.ok ? null : '먼저 돌리거나 뒤집어 바꾼 모습을 보세요.')
  const text = !result ? '단추를 누르면 바꾼 모습과 재질 자리 검사를 여기에 보입니다.'
    : !result.ok ? result.error
      : result.checked ? wrong ? `바꾼 뒤 재질 자리가 어긋난 곳 ${wrong}칸 · 그림에 빨갛게 표시` : '바꾼 뒤 재질 자리가 맞습니다 · 이웃 타일과의 경계는 적용한 뒤 검사합니다.'
        : '위·아래 재질의 색을 구별할 수 없어 자리를 검사하지 못했습니다.'
  return <div className="tile-orient-box">
    <p>돌리기와 뒤집기 · {label ? `${label} 고름` : '고른 타일 없음'}</p>
    <div className="run-actions">
      <button className="btn btn-sm" type="button" disabled={!!rotateWhy} onClick={() => void show(90, false, false)}>시계 방향 90°</button>
      <button className="btn btn-sm" type="button" disabled={!!why} onClick={() => void show(0, true, false)}>좌우 뒤집기</button>
      <button className="btn btn-sm" type="button" disabled={!!why} onClick={() => void show(0, false, true)}>위아래 뒤집기</button>
    </div>
    <p className="hint why-slot">{rotateWhy ?? ''}</p>
    <div className="tile-orientation">
      {result?.ok ? (
        // W65: the cells whose material moved are drawn over the turned tile, in the same fixed box.
        <span className="tile-orientation-pic">
          <img src={result.image} alt="바꾼 타일" />
          {imageSize && result.runs.length ? (
            <svg viewBox={`0 0 ${imageSize.width} ${imageSize.height}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
              {result.runs.map(([y, from, to]) => <rect key={`${y}:${from}`} x={from} y={y} width={to - from} height={1} />)}
            </svg>
          ) : null}
        </span>
      ) : <span className="tile-orientation-empty" aria-hidden="true" />}
      <div>
        <p className={`hint${result && !result.ok ? ' hint-warn' : ''}`}>{text}</p>
        <button type="button" className="btn btn-sm" disabled={!!applyWhy} onClick={() => preview && props.onTransform(preview.transform)}>바꾼 타일 적용</button>
        <p className="hint why-slot">{applyWhy ?? (wrong ? '적용하면 이웃 타일과 경계가 이 칸만큼 달라집니다.' : '')}</p>
      </div>
    </div>
  </div>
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
      {weights[side].map((weight, index) => {
        const put = (value: string): void => setWeights({ ...weights, [side]: weights[side].map((old, i) => i === index ? value : old) })
        const sum = parsed[side].reduce((total, n) => total + n, 0)
        const share = sum > 0 && /^\d+$/.test(weight) ? Math.round(Number(weight) / sum * 100) : null
        return <StepChips key={index} label={`${SIDES[side]} ${index ? `변형 ${index}` : '기본'}`} value={weight} onPick={put}
          steps={[{ value: '0', text: '안 씀' }, { value: '1', text: '조금 1' }, { value: '2', text: '보통 2' }, { value: '4', text: '많이 4' }]}
          now={`비율 ${weight}${share === null ? '' : ` · 이 재질 칸의 ${share}%`}`}
          typed={{ min: 0, max: 4294967295, onTyped: (n) => put(String(n)) }} />
      })}
    </fieldset>)}
    <div className="run-actions">
      <button className="btn btn-sm" type="button" disabled={!!why || invalid} onClick={() => onSave({ ...finish, weights: parsed })}>비율 저장</button>
    </div>
    <p className="hint why-slot">{why ?? (invalid ? '각 재질의 비율 합은 1–4,294,967,295 사이여야 합니다.' : '')}</p>
  </div>
}

function TilesetCard(props: Props & { finish: TilesetFinish }) {
  const { finish, view, selected, why, onSelect, onVariant } = props
  const island = view.review.find(({ label }) => label === '이어 붙인 섬')
  const image = (id: string) => view.tileCuts?.find((cut) => cut.id === id)?.preview
  const cutButton = (id: string, label: string) => <button key={id} type="button" className="btn btn-sm tile-cut"
    aria-pressed={selected === id} onClick={() => onSelect(id)}><img src={image(id)} alt="" />{label}</button>
  // 4-6: every tile at once, picture only (its number in the name and on hover), beside the island laid from them.
  const sheetTile = (id: string, label: string) => <button key={id} type="button" className="tile-grid-cut" aria-label={label} title={label}
    aria-pressed={selected === id} onClick={() => onSelect(id)}><img src={image(id)} alt="" /></button>
  const tileIndex = selected ? finish.tiles.indexOf(selected) : -1
  const orientCut = tileIndex >= 0 ? selected! : null
  const orientWhy = orientCut ? null : selected ? '아래 바탕과 변형은 돌리거나 뒤집지 않습니다. 시트의 경계 타일을 골라 주세요.'
    : '돌리거나 뒤집을 타일을 시트에서 골라 주세요.'
  return <>
    <p className="field-label">이어 붙인 섬 · 타일을 깔아 본 견본</p>
    {island ? <img className="tile-island" src={island.image} alt={island.label} /> : <p className="hint">다시 검사하면 이어 붙인 섬을 볼 수 있습니다.</p>}
    <p className="field-label">타일 시트 · {finish.tiles.length}장{finish.lower ? '과 아래 바탕' : ''} · 누르면 그 타일을 고릅니다</p>
    <div className="tile-grid">
      {finish.tiles.map((id, index) => sheetTile(id, `타일 ${index}`))}
      {finish.lower ? sheetTile(finish.lower, '아래 바탕') : null}
    </div>
    <TileOrientation key={`${orientCut}/${props.draftHash}`} props={props} cut={orientCut}
      label={orientCut ? `타일 ${tileIndex}` : selected === finish.lower ? '아래 바탕' : selected ? '변형' : null} notWhy={orientWhy}
      canRotate={view.tileSettings?.kind === 'tileset' && view.tileSettings.tileset.view !== 'quarter'} />
    {(['upper', 'lower'] as const).map((side) => {
      const variants = finish.variants[side]
      const full = variants.length >= TILESET_VARIANT_LIMIT
      const picked = selected && variants.includes(selected) ? selected : null
      const pickNote = picked ? '' : '지울 변형을 아래에서 고르세요'
      const addNote = why ?? (full ? '한쪽에 변형을 네 장까지 둘 수 있습니다.' : '')
      return <div key={side}>
        <div className="run-actions">
          <button className="btn btn-sm" type="button" disabled={!!why || full} onClick={() => onVariant(side)}>{SIDES[side]} 변형 더하기</button>
          <button className="btn btn-sm" type="button" disabled={!!why || !picked}
            onClick={() => { if (picked) onVariant(side, picked) }}>{SIDES[side]} 변형 지우기</button>
        </div>
        <p className="hint why-slot">{[addNote, pickNote].filter(Boolean).join(' · ')}</p>
        {variants.length > 0 ? <p className="hint">더한 변형은 기본 타일을 복사한 것입니다. 「직접 고치기」에서 안쪽을 다르게 칠하면 검사를 통과합니다.</p> : null}
        <div className="tile-sheet">{variants.map((id, index) => cutButton(id, `${SIDES[side]} 변형 ${index + 1}`))}</div>
      </div>
    })}
    {finish.weights ? <VariantWeights key={JSON.stringify(finish.weights)} {...props} /> : null}
  </>
}

export function TileCard(props: Props) {
  const { view } = props
  if (view.panel === 'tile-motion') return <section className="card kind-card">
    <h3>움직임</h3>
    <p className="hint">마무리의 확정 판으로 움직일 쪽과 무늬를 만듭니다. 아래 「움직임 실행」을 누르세요.</p>
  </section>
  const title = view.panel === 'material' ? '재질 변형' : view.panel === 'tileset' ? '타일셋 조립' : view.panel === 'wall' ? '벽 조각과 견본 방' : null
  const review = view.panel === 'wall' ? view.review : view.review.filter(({ label }) => label !== '이어 붙인 섬')
  return <section className="card kind-card">
    {title && <h3>{title}</h3>}
    {view.panel === 'material' ? <MaterialCard {...props} /> : null}
    {view.finish?.kind === 'tileset' ? <TilesetCard {...props} finish={view.finish} /> : null}
    {view.panel === 'wall' ? <p className="hint">그림과 이음새는 손질에서 고칩니다.</p> : null}
    {review.length ? <details>
      <summary>검토 그림</summary>
      {review.map(({ label, image }) => <figure key={label}><img className="tile-island" src={image} alt={label} /><figcaption>{label}</figcaption></figure>)}
    </details> : null}
  </section>
}
