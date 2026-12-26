import { useEffect, useId, useRef, useState } from 'react'
import type { LayerPictureResize } from '../../shared/layered/pictureRequests'
import type { LayerPaintPart } from '../../shared/layered/paint'
import { ValueFields, ValueNumber, type ValueFieldsPart } from '../effects/ValueFields'
import { drawLayerAt, sentAsValues, type Rgba, type SampleSources } from '../../shared/layered/sample'
import { LAYERED_LIMITS } from '../../shared/layered/validate'
import type { LayeredDoc, LoopLayer, ScrollDirection } from '../../shared/layered/types'
import { DEFAULT_PLAY, actualLine, setBehind, setPlay } from './effectLayerModel'
import { kindChip, layerDisplayName, scrollEdgeDiff, scrollLoopText, setLayerBody, setLayerFields, type Edit } from './layerModel'

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const
const ARROWS: Readonly<Record<ScrollDirection, string>> = { down: '↓', up: '↑', left: '←', right: '→' }
type SideGroup = 'play' | 'game' | 'place' | 'motion'
/** M49: the right column's three groups, always in this order, so picking another layer keeps every tab in its place. */
const SIDE_GROUPS: readonly (readonly [SideGroup, string])[] = [['play', '재생'], ['place', '위치와 크기'], ['motion', '움직임']]
/** W74 e2eA: an effect's layers add 「게임에서」 (how long it plays, delay, following, in front or behind), which no longer fits
    under 「재생」 at 1440×900 with 36px buttons. Every effect layer shows all four, so the tabs stay in place. */
const EFFECT_GROUPS: readonly (readonly [SideGroup, string])[] = [['play', '재생'], ['game', '게임에서'], ['place', '위치와 크기'], ['motion', '움직임']]
type ValuePart = 'spawn' | ValueFieldsPart
/** M49: a value layer's 움직임 in five short parts, so each fits the column without scrolling. */
const VALUE_PARTS: readonly (readonly [ValuePart, string])[] = [['spawn', '뿜기'], ['numbers', '값'], ['color', '색'], ['curves', '곡선'], ['place', '자리']]

function paint(ctx: CanvasRenderingContext2D, image: Rgba, x: number, y: number, alpha: number, scale: number): void {
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  canvas.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0)
  ctx.globalAlpha = alpha
  ctx.drawImage(canvas, x * scale, y * scale, image.width * scale, image.height * scale)
  ctx.globalAlpha = 1
}

/** 「이 레이어만 · 바탕은 흐리게」: the picked layer at time t over a faded base. */
function LayerAlone({ doc, layer, sources, t }: { doc: LayeredDoc; layer: LoopLayer; sources: SampleSources; t: number }): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)
  const scale = Math.max(1, Math.floor(Math.min(300 / doc.canvas.width, 96 / doc.canvas.height)))
  useEffect(() => {
    const ctx = ref.current?.getContext('2d')
    if (!ctx) return
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, doc.canvas.width * scale, doc.canvas.height * scale)
    const base = doc.layers.find((item) => item.base)
    if (base && base.id !== layer.id) {
      const drawn = drawLayerAt(base, 0, sources)
      if (drawn) paint(ctx, drawn.image, drawn.x, drawn.y, 0.3, scale)
    }
    const drawn = drawLayerAt(layer, t, sources)
    if (drawn) paint(ctx, drawn.image, drawn.x, drawn.y, 1, scale)
  })
  return <canvas ref={ref} className="layer-alone" width={doc.canvas.width * scale} height={doc.canvas.height * scale} role="img" aria-label={`${layerDisplayName(layer.name, layer.body.kind)}만 보기`} />
}

/** 3 × 3 tiling of a scroll pattern, to see its seams; about 96 px, beside the edge check. */
function PatternTiles({ pattern }: { pattern: Rgba }): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)
  const scale = Math.max(1, Math.floor(32 / Math.max(pattern.width, pattern.height)))
  useEffect(() => {
    const ctx = ref.current?.getContext('2d')
    if (!ctx) return
    ctx.imageSmoothingEnabled = false
    for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) paint(ctx, pattern, x * pattern.width, y * pattern.height, 1, scale)
  })
  return <canvas ref={ref} width={pattern.width * 3 * scale} height={pattern.height * 3 * scale} role="img" aria-label="무늬 이어 붙여 보기 (3 × 3)" />
}

export function NumberBox({ label, value, min, max, onValue, disabled, unit, sideways = false }: {
  label: string; value: number; min: number; max: number; onValue: (value: number) => void; disabled: boolean; unit?: string
  /** M49 위치 x: ←→ change the value too (↑↓ always do). */
  sideways?: boolean
}): React.JSX.Element {
  const [typed, setTyped] = useState<string | null>(null)
  useEffect(() => setTyped(null), [value])
  const text = typed ?? String(value)
  const ok = /^-?\d+$/.test(text) && Number(text) >= min && Number(text) <= max
  return (
    <label className="side-field">
      <span>{label}</span>
      <input className="input input-sm" value={text} disabled={disabled} aria-label={label} aria-invalid={!ok}
        onChange={(event) => setTyped(event.target.value)}
        onBlur={() => { if (ok && Number(text) !== value) onValue(Number(text)); else setTyped(null) }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
          const by = event.key === 'ArrowUp' || (sideways && event.key === 'ArrowRight') ? 1
            : event.key === 'ArrowDown' || (sideways && event.key === 'ArrowLeft') ? -1 : 0
          if (by) {
            event.preventDefault()
            const next = Math.max(min, Math.min(max, value + by))
            if (next !== value) onValue(next)
          }
        }} />
      {unit ? <span className="hint">{unit}</span> : null}
    </label>
  )
}

function PictureSize({ width, height, label, busy, onResize, cropOnly }: {
  width: number; height: number; label: string; busy: boolean; cropOnly: boolean; onResize: (change: LayerPictureResize) => void
}): React.JSX.Element {
  const [w, setWidth] = useState(String(width))
  const [h, setHeight] = useState(String(height))
  const valid = (n: string) => /^\d+$/.test(n) && Number(n) >= 1 && Number(n) <= LAYERED_LIMITS.box
  const changed = Number(w) !== width || Number(h) !== height
  const disabled = busy || !changed || !valid(w) || !valid(h)
  const cropWarning = useId()
  const clips = !disabled && (Number(w) < width || Number(h) < height)
  const apply = (mode: LayerPictureResize['mode']) => onResize({ mode, width: Number(w), height: Number(h) })
  return (
    <div className="side-grid" role="group" aria-label={`${label} 크기`}>
      <label className="side-field"><span>{label} 가로</span>
        <input className="input input-sm" inputMode="numeric" value={w} disabled={busy} aria-invalid={!valid(w)}
          onChange={(event) => setWidth(event.target.value)} />
      </label>
      <label className="side-field"><span>{label} 세로</span>
        <input className="input input-sm" inputMode="numeric" value={h} disabled={busy} aria-invalid={!valid(h)}
          onChange={(event) => setHeight(event.target.value)} />
      </label>
      <div className="side-row side-wide">
        <button className="btn btn-sm" type="button" disabled={disabled} aria-describedby={clips ? cropWarning : undefined} onClick={() => apply('canvas')}>판 크기 바꾸기</button>
        {cropOnly ? null : <button className="btn btn-sm" type="button" disabled={disabled} onClick={() => apply('scale')}>늘이기·줄이기</button>}
      </div>
      {clips && <p id={cropWarning} className="hint hint-warn side-wide" role="status">판 크기를 줄이면 왼쪽 위를 기준으로 오른쪽·아래 픽셀이 잘립니다.</p>}
    </div>
  )
}

/**
 * The picked layer's values in three tabs (M49): 재생 (게임에서, speed, start offset, blend), 위치와 크기 (x, y, picture
 * size) and 움직임 (frames: time per cut, scroll: direction cross, speed, pattern and the edge check, values: firing
 * interval, variants and the M33 fields). One height for every kind and tab, so picking another layer never moves the screen.
 */
export function LayerSide({ doc, layer, sources, t, busy, palette, onEdit, onRequest, onEditBase, onPaint, onResize, onSeam, effect = null, inner }: {
  doc: LayeredDoc
  layer: LoopLayer
  sources: SampleSources
  t: number
  busy: boolean
  palette: readonly string[]
  onEdit: (edit: Edit) => void
  /** Opens the picture request for this layer; null when it is not wired. */
  onRequest: (() => void) | null
  /** Opens the pixel editor on the base picture; null when it is not wired. */
  onEditBase: (() => void) | null
  /** 직접 그리기: opens the pixel editor on this layer's picture (frames: its cuts, scroll: the tile or the shape). */
  onPaint: ((part: LayerPaintPart) => void) | null
  onResize: ((change: LayerPictureResize) => void) | null
  /** Absent for effects: their versions compare on the stage. */
  onSeam: (() => void) | null
  /** 이펙트 (m38 1-4): the 「게임에서」 group, and speed and start offset locked for value layers sent as values. */
  effect?: { castMs: number } | null
  /** W232: places, sizes, flow and times are dragged on the picture and the repeat bar, so only the rest is here, in one
   * column without tabs; `inner` is the value layer's own part. */
  inner?: React.ReactNode
}): React.JSX.Element {
  const direct = inner !== undefined
  const { body } = layer
  const [valueId, setValueId] = useState<string | null>(null)
  const [picked, setGroup] = useState<SideGroup>('place')
  const groups = effect ? EFFECT_GROUPS : SIDE_GROUPS
  const group: SideGroup = picked === 'game' && !effect ? 'place' : picked
  const [valuePart, setValuePart] = useState<ValuePart>('numbers')
  const fields = (patch: Parameters<typeof setLayerFields>[2], reason: string) => onEdit(setLayerFields(doc, layer.id, patch, reason))
  const hasBlack = palette.some((color) => color.toLowerCase() === '#000000')
  const pattern = body.kind === 'scroll' && body.pattern ? sources.picture(body.pattern) : null
  const valueLayer = body.kind === 'values' ? body.layers.find((item) => item.id === valueId) ?? body.layers[0] : null
  const play = layer.play ?? DEFAULT_PLAY
  const asValues = !!effect && sentAsValues(layer)
  const playEdit = (patch: Parameters<typeof setPlay>[2], reason: string) => onEdit(setPlay(doc, layer.id, patch, reason))
  return (
    <section className="layer-side" aria-label="고른 레이어">
      <div className="layer-head">
        <h3>{layerDisplayName(layer.name, layer.body.kind)}</h3>
        <span className="chip chip-wait">{kindChip(layer)}</span>
      </div>
      <LayerAlone doc={doc} layer={layer} sources={sources} t={t} />
      {direct ? null : <div className={effect ? 'side-tabs side-tabs-4' : 'side-tabs'} role="tablist" aria-label="값 묶음">
        {groups.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={group === key} className={group === key ? 'btn btn-sm btn-on' : 'btn btn-sm'}
            onClick={() => setGroup(key)}>{label}<span aria-hidden="true" style={{ visibility: group === key ? 'visible' : 'hidden' }}> ✓</span></button>
        ))}
      </div>}
      <div className="side-scroll" role={direct ? undefined : 'tabpanel'} aria-label={direct ? undefined : groups.find(([key]) => key === group)?.[1]}>
        {group === 'game' && effect ? <div className="side-game" role="group" aria-label="게임에서">
          <div className="side-row"><span>얼마나 트나</span>
            {([['once', '한 번'], ['cast', '시전 동안'], ['ms', '정한 시간']] as const).map(([key, label]) => {
              const on = key === 'ms' ? typeof play.lasts === 'object' : play.lasts === key
              return <button key={key} type="button" className={on ? 'btn btn-sm btn-on' : 'btn btn-sm'} aria-pressed={on} disabled={busy}
                onClick={() => { if (!on) playEdit({ lasts: key === 'ms' ? { ms: 3000 } : key }, `얼마나 트나 → ${label}`) }}>{label}</button>
            })}
          </div>
          <div className="side-grid">
            {typeof play.lasts === 'object' ? <NumberBox label="정한 시간" unit="ms" value={play.lasts.ms} min={LAYERED_LIMITS.lastsMs.min} max={LAYERED_LIMITS.lastsMs.max}
              disabled={busy} onValue={(ms) => playEdit({ lasts: { ms } }, `정한 시간 ${ms}ms`)} /> : <span />}
            <NumberBox label="시작 지연" unit="ms" value={play.delayMs} min={LAYERED_LIMITS.delayMs.min} max={LAYERED_LIMITS.delayMs.max} disabled={busy}
              onValue={(delayMs) => playEdit({ delayMs }, `시작 지연 ${delayMs}ms`)} />
          </div>
          <p className="side-note" data-testid="effect-actual">{actualLine(layer, effect.castMs)}</p>
          <div className="side-row"><span>따라가기</span>
            {([['world', '시작한 자리에 남음'], ['anchor', '붙는 곳을 따라감']] as const).map(([follow, label]) => (
              <button key={follow} type="button" className={play.follow === follow ? 'btn btn-sm btn-on' : 'btn btn-sm'} aria-pressed={play.follow === follow} disabled={busy}
                onClick={() => playEdit({ follow }, `따라가기 → ${label}`)}>{label}<span aria-hidden="true" style={{ visibility: play.follow === follow ? 'visible' : 'hidden' }}> ✓</span></button>
            ))}
          </div>
          <div className="side-row"><span>앞뒤</span>
            {([[false, '캐릭터 앞'], [true, '캐릭터 뒤']] as const).map(([behind, label]) => (
              <button key={label} type="button" className={play.behind === behind ? 'btn btn-sm btn-on' : 'btn btn-sm'} aria-pressed={play.behind === behind} disabled={busy}
                onClick={() => { if (play.behind !== behind) onEdit(setBehind(doc, layer.id, behind)) }}>{label}</button>
            ))}
          </div>
        </div> : null}
        {direct || group === 'play' ? <>
          {asValues ? <p className="hint">속도 1배 · 시작 어긋남 0</p> : null}
          {!direct && body.kind !== 'still' && !asValues ? <div className="side-grid">
            <label className="side-field"><span>속도</span>
              <select className="input input-sm" value={layer.speed} disabled={busy} aria-label="속도"
                onChange={(event) => fields({ speed: Number(event.target.value) }, `속도 ${layer.speed} → ${event.target.value}배`)}>
                {SPEEDS.map((speed) => <option key={speed} value={speed}>{speed}배</option>)}
              </select>
            </label>
            <NumberBox label="시작 어긋남" unit="ms" value={Math.round(layer.phaseMs)} min={0} max={600000} disabled={busy}
              onValue={(phaseMs) => fields({ phaseMs }, `시작 어긋남 ${phaseMs}ms`)} />
          </div> : null}
          <div className="side-row">
            <span>섞는 법</span>
            {(['normal', 'add'] as const).map((blend) => (
              <button key={blend} type="button" className={layer.blend === blend ? 'btn btn-sm btn-on' : 'btn btn-sm'} aria-pressed={layer.blend === blend}
                disabled={busy} onClick={() => fields({ blend }, blend === 'add' ? '더하기로 섞기' : '보통으로 섞기')}>{blend === 'add' ? '더하기' : '보통'}</button>
            ))}
          </div>
          {body.kind === 'scroll' ? <p className="hint side-fog">{hasBlack
            ? '안개처럼 비치게 하려면 무늬의 빈 곳을 검정으로 채우고 더하기를 고르세요.'
            : '이 팔레트에는 검정(#000000)이 없습니다. 더하기를 고르면 무늬의 빈 곳도 아래 그림을 밝힙니다.'}</p> : null}
        </> : null}

        {direct || group === 'place' ? <>
          {layer.base ? <p className="hint">바탕 고정</p> : direct ? null : <div className="side-grid">
            <NumberBox label="위치 x" value={layer.x} min={LAYERED_LIMITS.position.min} max={LAYERED_LIMITS.position.max} disabled={busy} sideways onValue={(x) => fields({ x }, `위치 x ${x}`)} />
            <NumberBox label="위치 y" value={layer.y} min={LAYERED_LIMITS.position.min} max={LAYERED_LIMITS.position.max} disabled={busy} onValue={(y) => fields({ y }, `위치 y ${y}`)} />
          </div>}
          {!layer.base && body.kind !== 'values' && onResize ? <PictureSize key={`${layer.id}:${body.width}:${body.height}`}
            width={body.width} height={body.height} label={body.kind === 'scroll' ? '마스크' : '그림'} cropOnly={direct} busy={busy} onResize={onResize} /> : null}
          {!direct && body.kind === 'values' ? <p className="hint">그림 크기 없음 · 「움직임」에서 퍼지는 크기 조절</p> : null}
        </> : null}

        {direct || group === 'motion' ? <>
          {!direct && body.kind === 'still' && !layer.base ? <p className="hint">정지 그림</p> : null}

          {!direct && body.kind === 'frames' ? <div className="side-cuts">
            <div className="side-row"><span>컷마다 시간 (ms)</span><span className="hint">합 {body.cuts.reduce((sum, cut) => sum + cut.durationMs, 0)}ms</span></div>
            {body.cuts.length ? <div className="side-cut-grid">
              {body.cuts.map((cut, i) => <NumberBox key={i} label={`${i + 1}컷`} value={cut.durationMs} min={20} max={60000} disabled={busy}
                onValue={(durationMs) => onEdit(setLayerBody(doc, layer.id, { ...body, cuts: body.cuts.map((other, n) => n === i ? { ...other, durationMs } : other) }, `${i + 1}컷 시간 ${durationMs}ms`))} />)}
            </div> : <p className="hint">그림 없음</p>}
          </div> : null}

          {body.kind === 'scroll' ? <div className="side-scrollbody">
            {/* W74 e2eA: with 36px buttons the 3×3 direction cross was 112px tall and the 「움직임」 tab scrolled at 1440×900;
                the four arrows sit in one row beside 속도, and the pattern size takes one row of two. */}
            {direct ? null : <><div className="side-flow side-flow-dir">
              <div className="side-cross" role="group" aria-label="흐르는 방향">
                {(['left', 'up', 'down', 'right'] as const).map((direction) => (
                  <button key={direction} type="button" className={body.direction === direction ? 'btn btn-sm btn-on' : 'btn btn-sm'}
                    aria-pressed={body.direction === direction} aria-label={`방향 ${ARROWS[direction]}`} disabled={busy}
                    onClick={() => onEdit(setLayerBody(doc, layer.id, { ...body, direction }, `방향 ${ARROWS[direction]}`))}>{ARROWS[direction]}</button>
                ))}
              </div>
              <div className="side-flow-fields">
                <NumberBox label="속도" unit="픽셀/초" value={Math.round(body.pxPerSec)} min={1} max={256} disabled={busy}
                  onValue={(pxPerSec) => onEdit(setLayerBody(doc, layer.id, { ...body, pxPerSec }, `흐르는 속도 ${pxPerSec}칸/초`))} />
              </div>
            </div>
            <div className="side-grid side-flow-size">
              <NumberBox label="무늬 가로" value={body.patternWidth} min={2} max={256} disabled={busy}
                onValue={(patternWidth) => onEdit(setLayerBody(doc, layer.id, { ...body, patternWidth }, `무늬 가로 ${patternWidth}`))} />
              <NumberBox label="무늬 세로" value={body.patternHeight} min={2} max={256} disabled={busy}
                onValue={(patternHeight) => onEdit(setLayerBody(doc, layer.id, { ...body, patternHeight }, `무늬 세로 ${patternHeight}`))} />
            </div></>}
            <p className="side-note">{scrollLoopText(layer)} · 끝과 처음이 저절로 이어짐</p>
            <div className="side-flow">
              {pattern ? <PatternTiles pattern={pattern} /> : null}
              <div className="side-flow-fields">
                {pattern ? <p className="side-note" data-testid="scroll-edge">
                  {(() => {
                    const diff = scrollEdgeDiff(body, pattern)
                    const edge = body.direction === 'up' || body.direction === 'down' ? '위아래' : '좌우'
                    return <><span className={diff ? 'chip chip-changed' : 'chip chip-mine'}>{diff ? `다름 ${diff}` : '통과'}</span> {edge} 가장자리 다른 픽셀 {diff}</>
                  })()}
                </p> : <p className="hint">무늬 없음</p>}
                <p className="hint">{body.mask ? '마스크 안만 보임' : '마스크 없음 · 상자 전체에 보임'}</p>
              </div>
            </div>
          </div> : null}

          {direct && body.kind === 'values' ? <div className="side-values">
            <div className="side-grid">
              <NumberBox label="변형 수" value={body.variants} {...LAYERED_LIMITS.variants} disabled={busy}
                onValue={(variants) => onEdit(setLayerBody(doc, layer.id, { ...body, variants }, `변형 수 ${variants}`))} />
              <NumberBox label="시드" value={body.seed} min={0} max={Math.max(9999, body.seed)} disabled={busy}
                onValue={(seed) => onEdit(setLayerBody(doc, layer.id, { ...body, seed }, `시드 ${seed}`))} />
            </div>
            {inner}
          </div> : null}
          {!direct && body.kind === 'values' && valueLayer ? <div className="side-values">
            <div className="side-subtabs" role="tablist" aria-label="값 레이어 움직임">
              {VALUE_PARTS.map(([key, label]) => (
                <button key={key} type="button" role="tab" aria-selected={valuePart === key} className={valuePart === key ? 'btn btn-sm btn-on' : 'btn btn-sm'}
                  onClick={() => setValuePart(key)}>{label}<span aria-hidden="true" style={{ visibility: valuePart === key ? 'visible' : 'hidden' }}> ✓</span></button>
              ))}
            </div>
            {body.layers.length > 1 && valuePart !== 'spawn' ? <div className="side-row">{body.layers.map((item, index) => (
              <button key={item.id} type="button" className={item.id === valueLayer.id ? 'btn btn-sm btn-on' : 'btn btn-sm'}
                aria-pressed={item.id === valueLayer.id} onClick={() => setValueId(item.id)}>
                {index + 1}번째 움직임<span aria-hidden="true" style={{ visibility: item.id === valueLayer.id ? 'visible' : 'hidden' }}> ✓</span>
              </button>
            ))}</div> : null}
            {valuePart === 'spawn' ? <>
              <div className="side-grid">
                <NumberBox label="뿜는 간격" unit="ms" value={body.everyMs} min={20} max={10000} disabled={busy}
                  onValue={(everyMs) => onEdit(setLayerBody(doc, layer.id, { ...body, everyMs }, `뿜는 간격 ${everyMs}ms`))} />
                <NumberBox label="변형 수" value={body.variants} min={1} max={16} disabled={busy}
                  onValue={(variants) => onEdit(setLayerBody(doc, layer.id, { ...body, variants }, `변형 수 ${variants}`))} />
              </div>
              <p className="side-note">한 바퀴 = 간격 × 변형 수 = {body.everyMs * body.variants}ms · 저절로 이어짐</p>
              <ValueNumber label="시드" value={body.seed} min={0} max={9999} step={1} slider={false}
                onValue={(seed) => onEdit(setLayerBody(doc, layer.id, { ...body, seed }, `시드 ${seed}`))} />
            </> : <fieldset disabled={busy} className="side-valuefields">
              <ValueFields layer={valueLayer} palettes={{ game: palette }} seed={body.seed} part={valuePart}
                onChange={(next, reason) => onEdit(setLayerBody(doc, layer.id, { ...body, layers: body.layers.map((item) => item.id === next.id ? next : item) }, reason))} />
            </fieldset>}
          </div> : null}
        </> : null}
      </div>
      <div className="side-buttons">
        {layer.base ? <button className="btn btn-sm" type="button" disabled={busy || !onEditBase} onClick={() => onEditBase?.()}>바탕 직접 그리기</button>
          : body.kind !== 'values' ? <button className="btn btn-sm" type="button" disabled={busy || !onRequest} onClick={() => onRequest?.()}>그림 요청</button> : null}
        {!layer.base && body.kind === 'scroll' ? <>
          <button className="btn btn-sm" type="button" disabled={busy || !onPaint} onClick={() => onPaint?.('pattern')}>무늬 직접 그리기</button>
          <button className="btn btn-sm" type="button" disabled={busy || !onPaint} onClick={() => onPaint?.('mask')}>마스크 직접 그리기</button>
        </> : !layer.base && (body.kind === 'frames' || body.kind === 'still')
          ? <button className="btn btn-sm" type="button" disabled={busy || !onPaint} onClick={() => onPaint?.(body.kind === 'frames' ? 'cuts' : 'still')}>직접 그리기</button> : null}
        {onSeam ? <button className="btn btn-sm" type="button" onClick={onSeam}>이음새 보기</button> : null}
      </div>
    </section>
  )
}
