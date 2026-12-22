import type { ReferenceControl } from '../../common/DesignReference'
import { useEffect, useMemo, useRef, useState } from 'react'
import { strokeEdits, type CellEdit, type Point } from '../../../core/methods/pixel/tools'
import type { EditorLayer, EditorView } from '../../../shared/editor'
import type { EffectFramesView, StageMotion } from '../../../shared/effectStage'
import { Canvas } from '../../editor/Canvas'
import { gridOf } from '../../editor/paint'
import { cutAt } from '../../effects/previewScene'
import '../../editor/editor.css'

type Cut = EffectFramesView['frames'][number]

export function EffectWorkspaceCanvas({ reference, view, layer, zoom, zoomBy, tool, color, paint, ghosts, character, flip = false, light, anchor }: {
  reference: ReferenceControl
  view: EditorView
  layer: EditorLayer | undefined
  zoom: number
  zoomBy(delta: number): void
  tool: 'pen' | 'erase'
  color: string
  paint: ((layerId: string, cells: CellEdit[]) => void) | null
  ghosts: { preview: string; opacity: number }[]
  character?: { motion: StageMotion; time: number }
  /** W85 보는 쪽 · 왼쪽: the effect and the character are seen mirrored; painting still lands on the right cell. */
  flip?: boolean
  /** On the light floor the pixel grid is drawn dark. */
  light: boolean
  anchor: EffectFramesView['anchor']
}): React.JSX.Element {
  const layers = useMemo(() => new Map(view.layers.map((layer) => [layer.id, layer])), [view.layers])
  const points = useRef<Point[]>([])
  const [stroke, setStroke] = useState<CellEdit[]>([])
  const cancel = () => { points.current = []; setStroke([]) }
  function draw(phase: 'down' | 'move' | 'up', point: Point) {
    if (!layer || !paint || (phase !== 'down' && !points.current.length)) return
    points.current = phase === 'down' ? [point] : [...points.current, point]
    const edits = strokeEdits(gridOf(view, layer), points.current, tool === 'erase' ? null : color)
    if (phase === 'up') {
      cancel()
      if (edits.length) paint(layer.id, edits)
    } else setStroke(edits)
  }

  return <div className="ws-canvas-area">
    <Canvas reference={reference} view={view} layers={layers} zoom={zoom} flip={flip} grid background={light ? 'white' : 'checker'} look="plain" fadeAbove={null}
      compare={false} underlayView={false} selection={null} marks={[]} ground={null}
      onCell={draw} onCellCancel={cancel} onWheelZoom={zoomBy} strokeOnTop={stroke}
      behind={<>
        {character ? <Character motion={character.motion} time={character.time} anchor={anchor} zoom={zoom} flipIn={flip ? view.width : null} /> : null}
        {ghosts.map((ghost, index) => <img key={index} className="fx-ghost" src={ghost.preview} alt=""
          style={{ opacity: ghost.opacity / 100, transform: flip ? 'scaleX(-1)' : undefined }} />)}
      </>} />
  </div>
}

/** The attacker's foot on the effect's anchor; `flipIn` mirrors both inside a frame that wide. */
function Character({ motion, time, anchor, zoom, flipIn = null }: {
  motion: StageMotion; time: number; anchor: EffectFramesView['anchor']; zoom: number; flipIn?: number | null
}) {
  const at = cutAt(motion.frames.map(({ durationMs }) => durationMs), time, 'hold')
  if (at === null) return null
  const left = flipIn === null ? anchor.x - motion.foot.x : flipIn - anchor.x - (motion.width - motion.foot.x)
  return <img className="fx-character" src={motion.frames[at].image} alt="캐릭터 참고"
    style={{ left: left * zoom, top: (anchor.y - motion.foot.y) * zoom, width: motion.width * zoom, height: motion.height * zoom,
      transform: flipIn === null ? undefined : 'scaleX(-1)' }} />
}

/** The confirmed version beside the working picture: 밀어 보기 (a line) or 겹쳐 보기 (the working picture see-through over it). */
export interface PriorComparison {
  version: number
  /** null: that version has no such cut (while playing). */
  picture: string | null
  mode: 'slide' | 'overlay'
  opacity: number
}

export function EffectPreviewCanvas({ frames, current, zoom, candidate, prior, keys, seam, character, time, flip = false, ghosts, mark, beside }: {
  frames: EffectFramesView
  current: Cut
  zoom: number
  candidate?: string
  prior?: PriorComparison
  keys?: [Cut, Cut]
  seam: boolean
  character?: StageMotion
  time: number
  flip?: boolean
  ghosts: { preview: string; opacity: number }[]
  /** Drawn over the picture, and after it (마무리: the anchor to drag, and the hit it lands on). */
  mark?: React.ReactNode
  beside?: React.ReactNode
}): React.JSX.Element {
  const [wipe, setWipe] = useState(50)
  useEffect(() => setWipe(50), [candidate, prior?.version])
  const style = { width: frames.width * zoom, height: frames.height * zoom }
  // The pictures are mirrored one by one, so a comparison's left side stays at the left.
  const mirror = flip ? { transform: 'scaleX(-1)' } : undefined
  const sliding = prior?.mode === 'slide'
  const separateKeys = !!(keys && current.blank && candidate)
  const overlay = candidate && !separateKeys
  const left = { clipPath: `inset(0 ${100 - wipe}% 0 0)` }
  return <div className="fx-preview">
    {keys && current.blank && candidate ? <figure><div className="fx-preview-art" style={style}><img src={keys[0].preview} alt="" /></div><figcaption>앞 키컷</figcaption></figure> : null}
    <figure>
      <div className="fx-preview-art" style={style}>
        <div className="fx-wipe" style={mirror}>
          {character ? <Character motion={character} time={time} anchor={frames.anchor} zoom={zoom} /> : null}
          {ghosts.map((ghost, index) => <img key={index} className="fx-ghost" src={ghost.preview} alt="" style={{ opacity: ghost.opacity / 100 }} />)}
        </div>
        {prior?.picture ? <div className="fx-wipe" style={sliding ? left : undefined}><img src={prior.picture} alt="이전 판" style={mirror} /></div> : null}
        <div className="fx-wipe" style={sliding || overlay ? { clipPath: `inset(0 0 0 ${wipe}%)` } : prior ? { opacity: prior.opacity / 100 } : undefined}>
          {current.preview ? <img src={current.preview} alt={current.blank ? '빈 컷' : '작업본'} style={mirror} /> : null}
        </div>
        {overlay ? <div className="fx-wipe" style={left}><img src={candidate} alt="후보" style={mirror} /></div> : null}
        {seam ? <img className="fx-ghost" src={frames.frames[0].preview} alt="첫 컷 겹쳐 보기" style={{ opacity: 0.5, ...mirror }} /> : null}
        {sliding ? <>
          <span className="fx-divider" aria-hidden="true" style={{ left: `${wipe}%` }} />
          <input type="range" className="d4-compare-divider" aria-label="이전 판과 작업본 비교" aria-valuetext={`${wipe}%`} min={0} max={100} value={wipe}
            onChange={(event) => setWipe(event.target.valueAsNumber)} />
        </> : null}
        {mark}
      </div>
      {overlay ? <label className="fx-compare">후보 <input type="range" aria-label="후보와 작업본 비교" min={0} max={100} value={wipe}
        onChange={(event) => setWipe(event.target.valueAsNumber)} /> 작업본</label> : null}
      {separateKeys ? <figcaption>빈 컷</figcaption> : null}
    </figure>
    {prior ? <>
      <span className="fx-side-tag fx-side-prior">{sliding ? '' : '아래 · '}{prior.version}판</span>
      <span className="fx-side-tag fx-side-now">{sliding ? '' : '위 · '}작업본</span>
    </> : null}
    {keys && current.blank && candidate ? <>
      <figure><div className="fx-preview-art" style={style}><img src={candidate} alt="후보" /></div><figcaption>후보</figcaption></figure>
      <figure><div className="fx-preview-art" style={style}><img src={keys[1].preview} alt="" /></div><figcaption>뒤 키컷</figcaption></figure>
    </> : null}
    {beside}
  </div>
}
