import { useState } from 'react'
import type { KindFinish, KindPanelView } from '../../shared/kinds'
import type { StageCheck, TilePreviewResult } from '../../shared/stages'
import { MATERIAL_EDGE_LABELS, TILESET_VARIANT_LIMIT, type MaterialEdge, type TileTransform } from '../../shared/tileKinds'
import { StepChips } from '../common/StepChips'
import { useImageSize } from '../common/images'

export const TILESET_WEIGHTS_ID = 'tileset-weights'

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
  const why = busy ? '검사 중' : props.why ?? notWhy
  const rotateWhy = why ?? (!canRotate ? '쿼터뷰 · 뒤집기만 가능' : null)
  const applyWhy = (busy ? '검사 중' : props.why) ?? (result?.ok ? null : '돌리기 또는 뒤집기 먼저')
  const text = !result ? ''
    : !result.ok ? result.error
      : result.checked ? wrong ? `재질 어긋남 ${wrong}픽셀 · 빨간 표시` : '재질 맞음'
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
        <p className="hint why-slot">{applyWhy ?? '적용 후 이웃 타일 경계 검사'}</p>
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
  return <div className="kind-form" id={TILESET_WEIGHTS_ID} tabIndex={-1}>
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
    <p className="hint why-slot">{why ?? (invalid ? '재질별 비율 합 · 1–4,294,967,295' : '')}</p>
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
  const variantSide = selected ? (['upper', 'lower'] as const).find((side) => finish.variants[side].includes(selected)) : undefined
  const variantLabel = variantSide && selected ? `${SIDES[variantSide]} 변형 ${finish.variants[variantSide].indexOf(selected) + 1}` : null
  const orientWhy = orientCut ? null : selected ? '경계 타일만'
    : '경계 타일 먼저'
  return <>
    <p className="field-label">이어 붙인 섬</p>
    {island ? <img className="tile-island" src={island.image} alt={island.label} /> : <p className="hint">이어 붙인 섬 없음 · 다시 검사</p>}
    <p className="field-label">타일 시트 · {finish.tiles.length}장{finish.lower ? '과 아래 바탕' : ''}</p>
    <div className="tile-grid">
      {finish.tiles.map((id, index) => sheetTile(id, `타일 ${index}`))}
      {finish.lower ? sheetTile(finish.lower, '아래 바탕') : null}
    </div>
    <TileOrientation key={`${orientCut}/${props.draftHash}`} props={props} cut={orientCut}
      label={orientCut ? `타일 ${tileIndex}` : selected === finish.lower ? '아래 바탕' : variantLabel} notWhy={orientWhy}
      canRotate={view.tileSettings?.kind === 'tileset' && view.tileSettings.tileset.view !== 'quarter'} />
    {(['upper', 'lower'] as const).map((side) => {
      const variants = finish.variants[side]
      const full = variants.length >= TILESET_VARIANT_LIMIT
      const picked = variantSide === side ? selected : null
      const pickNote = picked ? `지울 변형 · ${variantLabel}` : '지울 변형 먼저 고르기'
      const addNote = why ?? (full ? '한쪽 4장까지' : '')
      return <div key={side}>
        <div className="run-actions">
          <button className="btn btn-sm" type="button" disabled={!!why || full} onClick={() => onVariant(side)}>{SIDES[side]} 변형 더하기</button>
          <button className="btn btn-sm" type="button" disabled={!!why || !picked}
            onClick={() => { if (picked) onVariant(side, picked) }}>{SIDES[side]} 변형 지우기</button>
        </div>
        <p className="hint why-slot">{[addNote, pickNote].filter(Boolean).join(' · ')}</p>
        {variants.length > 0 ? <p className="hint">새 변형 · 기본 타일 복사본 · 「직접 고치기」에서 안쪽 변경</p> : null}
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
  return <section className="card kind-card tile-kind-card">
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
