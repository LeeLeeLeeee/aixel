import { useEffect, useMemo, useRef, useState } from 'react'
import { strokeEdits, type CellEdit, type Point } from '../../../core/methods/pixel/tools'
import type { EditorLayer, EditorView } from '../../../shared/editor'
import type { EffectFramesView, StageMotion } from '../../../shared/effectStage'
import { Canvas } from '../../editor/Canvas'
import { gridOf } from '../../editor/paint'
import { cutAt } from '../../effects/previewScene'
import '../../editor/editor.css'

type Cut = EffectFramesView['frames'][number]

export function EffectWorkspaceCanvas({ view, layer, zoom, zoomBy, tool, color, paint, ghosts, character, flip = false, anchor }: {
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
    <Canvas view={view} layers={layers} zoom={zoom} flip={flip} grid background="checker" look="plain" fadeAbove={null}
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

export function EffectPreviewCanvas({ frames, current, zoom, candidate, prior, keys, seam, character, time, flip = false, ghosts }: {
  frames: EffectFramesView
  current: Cut
  zoom: number
  candidate?: string
  prior?: string
  keys?: [Cut, Cut]
  seam: boolean
  character?: StageMotion
  time: number
  flip?: boolean
  ghosts: { preview: string; opacity: number }[]
}): React.JSX.Element {
  const [wipe, setWipe] = useState(50)
  useEffect(() => setWipe(50), [candidate, prior])
  const style = { width: frames.width * zoom, height: frames.height * zoom }
  return <div className="fx-preview">
    {keys && current.blank && candidate ? <figure><div className="fx-preview-art" style={style}><img src={keys[0].preview} alt="" /></div><figcaption>앞 키컷</figcaption></figure> : null}
    <figure>
      <div className="fx-preview-art" style={flip ? { ...style, transform: 'scaleX(-1)' } : style}>
        {character ? <Character motion={character} time={time} anchor={frames.anchor} zoom={zoom} /> : null}
        {ghosts.map((ghost, index) => <img key={index} className="fx-ghost" src={ghost.preview} alt="" style={{ opacity: ghost.opacity / 100 }} />)}
        <img src={current.preview} alt={current.blank ? '빈 컷' : '작업본'}
          style={prior ? { clipPath: `inset(0 0 0 ${wipe}%)` } : undefined} />
        {prior ? <div className="fx-wipe" style={{ clipPath: `inset(0 ${100 - wipe}% 0 0)` }}><img src={prior} alt="이전 판" /></div> : null}
        {candidate && !current.blank ? <div className="fx-wipe" style={{ clipPath: `inset(0 ${100 - wipe}% 0 0)` }}><img src={candidate} alt="후보" /></div> : null}
        {seam ? <img className="fx-ghost" src={frames.frames[0].preview} alt="첫 컷 겹쳐 보기" style={{ opacity: 0.5 }} /> : null}
      </div>
      {candidate && !current.blank ? <label className="fx-compare">후보 <input type="range" aria-label="후보와 작업본 비교" min={0} max={100} value={wipe}
        onChange={(event) => setWipe(event.target.valueAsNumber)} /> 작업본</label> : null}
      {current.blank && candidate ? <figcaption>빈 컷</figcaption> : null}
    </figure>
    {prior ? <label className="fx-compare fx-prior-compare">이전 판 <input type="range" aria-label="이전 판과 작업본 비교" min={0} max={100} value={wipe}
      onChange={(event) => setWipe(event.target.valueAsNumber)} /> 작업본</label> : null}
    {keys && current.blank && candidate ? <>
      <figure><div className="fx-preview-art" style={style}><img src={candidate} alt="후보" /></div><figcaption>후보</figcaption></figure>
      <figure><div className="fx-preview-art" style={style}><img src={keys[1].preview} alt="" /></div><figcaption>뒤 키컷</figcaption></figure>
    </> : null}
  </div>
}
