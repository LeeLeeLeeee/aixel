import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { LayerPictureCandidate, LayerPicturePart } from '../../shared/layered/pictureRequests'
import type { LayeredStageView, LoopLayer } from '../../shared/layered/types'
import type { StageTarget, StageView } from '../../shared/stages'
import { layerDisplayName } from './layerModel'
import './layerPictures.css'

interface LayerPictureRequestsProps {
  target: StageTarget
  seenHash: string
  view: LayeredStageView
  layerId: string
  onClose: () => void
  onApplied: (stage: StageView) => void
}

const partName: Record<LayerPicturePart, string> = { picture: '그림', pattern: '무늬', mask: '마스크' }
const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

function loadImage(url: string): Promise<HTMLImageElement | null> {
  if (!url) return Promise.resolve(null)
  return new Promise((resolve) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => resolve(null)
    image.src = url
  })
}

function LayerPicturePreview({ view, layer, part, urls, x, y, overlay, opacity, playing, cut, onCut }: {
  view: LayeredStageView; layer: LoopLayer; part: LayerPicturePart; urls: string[];
  x: number; y: number; overlay: boolean; opacity: number; playing: boolean; cut: number;
  onCut: (cut: number) => void
}): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  const position = useRef<HTMLOutputElement>(null)
  const { body } = layer
  const baseUrl = overlay && view.kind === 'prop' ? view.base : ''
  const patternUrl = body.kind === 'scroll' && part === 'mask' && body.pattern ? view.images[body.pattern.hash] ?? '' : ''
  const maskUrl = body.kind === 'scroll' && part === 'pattern' && body.mask ? view.images[body.mask.hash] ?? '' : ''
  const cutUrls = urls.join('\n')
  const scroll = body.kind === 'scroll' ? body : null

  useEffect(() => {
    const context = canvas.current?.getContext('2d')
    if (!context) return
    const { width, height } = context.canvas
    let live = true
    let frameId = 0
    const sourceUrls = cutUrls ? cutUrls.split('\n') : []
    void Promise.all([loadImage(baseUrl), loadImage(patternUrl), loadImage(maskUrl), ...sourceUrls.map(loadImage)])
      .then(([base, storedPattern, storedMask, ...frames]) => {
        if (!live) return
        const buffer = document.createElement('canvas')
        if (scroll) {
          buffer.width = scroll.width
          buffer.height = scroll.height
        }
        const surface = buffer.getContext('2d')
        const start = performance.now()
        const draw = (now: number) => {
          const elapsed = playing ? now - start : 0
          const index = playing ? (cut + Math.floor(elapsed / 100)) % Math.max(1, frames.length) : cut
          const picture = frames[index]
          context.clearRect(0, 0, width, height)
          context.imageSmoothingEnabled = false
          context.globalAlpha = 1
          if (base) context.drawImage(base, 0, 0)
          context.globalAlpha = opacity
          if (picture && scroll && surface) {
            const pattern = part === 'pattern' ? picture : storedPattern
            const mask = part === 'mask' ? picture : storedMask
            const paint = pattern && surface.createPattern(pattern, 'repeat')
            surface.clearRect(0, 0, buffer.width, buffer.height)
            surface.globalCompositeOperation = 'source-over'
            if (paint && pattern) {
              const distance = Math.floor((elapsed * layer.speed + layer.phaseMs) * scroll.pxPerSec / 1000 + 1e-6)
              const dx = scroll.direction === 'left' ? -distance : scroll.direction === 'right' ? distance : 0
              const dy = scroll.direction === 'up' ? -distance : scroll.direction === 'down' ? distance : 0
              paint.setTransform(new DOMMatrix().translate(dx % pattern.width, dy % pattern.height))
              surface.fillStyle = paint
              surface.fillRect(0, 0, buffer.width, buffer.height)
            } else {
              surface.fillStyle = '#78cafa'
              surface.fillRect(0, 0, buffer.width, buffer.height)
            }
            if (mask) {
              surface.globalCompositeOperation = 'destination-in'
              surface.drawImage(mask, 0, 0)
            }
            context.drawImage(buffer, x, y)
          } else if (picture) context.drawImage(picture, x, y)
          context.globalAlpha = 1
          if (position.current) position.current.value = String(index + 1)
          if (playing && (frames.length > 1 || scroll)) frameId = requestAnimationFrame(draw)
        }
        draw(start)
      })
    return () => { live = false; cancelAnimationFrame(frameId) }
  }, [baseUrl, patternUrl, maskUrl, cutUrls, x, y, opacity, playing, cut, part, scroll, layer.speed, layer.phaseMs])

  return <>
    <canvas ref={canvas} width={view.doc.canvas.width} height={view.doc.canvas.height} aria-label="레이어 그림 미리 보기" />
    {urls.length > 1 && <div className="layer-picture-timeline">
      <output ref={position} aria-label="보고 있는 컷">{cut + 1}</output> / {urls.length}
      <div aria-label="컷 줄">
        {urls.map((url, index) => <button type="button" className="btn-sm" key={index} aria-label={`${index + 1}번째 컷`}
          aria-pressed={!playing && index === cut} onClick={() => onCut(index)}>
          <img src={url} alt="" />
        </button>)}
      </div>
    </div>}
  </>
}

function RequestPart({ layer, part, target, seenHash, view, onApplied, onBusy }: LayerPictureRequestsProps & {
  layer: LoopLayer; part: LayerPicturePart; onBusy: (busy: boolean) => void
}): React.JSX.Element {
  const [prompt, setPrompt] = useState(layer.prompt)
  const [count, setCount] = useState(layer.body.kind === 'frames'
    ? layer.body.cuts.length || Number(/(\d+)\s*컷/.exec(layer.prompt)?.[1] ?? 4) : 1)
  const [result, setResult] = useState<{ hash: string; prompt: string; candidates: LayerPictureCandidate[]; problems: string[] } | null>(null)
  const [chosen, setChosen] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [overlay, setOverlay] = useState(true)
  const [opacity, setOpacity] = useState(100)
  const [playing, setPlaying] = useState(true)
  const [cut, setCut] = useState(0)
  const [marking, setMarking] = useState(false)
  const [marked, setMarked] = useState(false)
  const [runId, setRunId] = useState<string | null>(null)
  const [stopping, setStopping] = useState(false)
  const [busy, setBusy] = useState<'draw' | 'save' | null>(null)
  const [error, setError] = useState('')
  const guide = useRef<HTMLCanvasElement>(null)
  const stroke = useRef<{ x: number; y: number } | null>(null)
  const selected = result?.candidates.find(({ number }) => number === chosen)
  const { body } = layer
  const current = body.kind === 'frames' ? body.cuts.map(({ image }) => image)
    : body.kind === 'still' ? [body.image] : body.kind === 'scroll' ? [part === 'mask' ? body.mask : body.pattern] : []
  const removed = body.kind === 'frames' && selected ? body.cuts.slice(selected.cuts.length) : []
  const removedMs = removed.reduce((sum, { durationMs }) => sum + durationMs, 0)
  const replaced = selected ? current.slice(0, selected.cuts.length).filter(Boolean).length : 0
  const existingUrls = current.flatMap((image) => image && view.images[image.hash] ? [view.images[image.hash]] : [])
  const x = layer.x + offset.x
  const y = layer.y + offset.y
  const stale = result !== null && result.hash !== seenHash

  function move(dx: number, dy: number) {
    setOffset((before) => ({ x: before.x + dx, y: before.y + dy }))
  }

  function nudge(event: KeyboardEvent<HTMLDivElement>) {
    const step = arrows[event.key]
    if (!step || !selected || marking) return
    event.preventDefault()
    move(...step)
  }

  function mark(event: PointerEvent<HTMLCanvasElement>) {
    if (event.type === 'pointerdown') event.currentTarget.setPointerCapture(event.pointerId)
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    const canvas = event.currentTarget
    const rect = canvas.getBoundingClientRect()
    const point = { x: Math.floor((event.clientX - rect.left) * canvas.width / rect.width) + 0.5,
      y: Math.floor((event.clientY - rect.top) * canvas.height / rect.height) + 0.5 }
    const context = canvas.getContext('2d')
    if (!context) return
    context.strokeStyle = '#ff9140'
    context.lineWidth = 1
    context.lineCap = 'round'
    context.beginPath()
    context.moveTo(stroke.current?.x ?? point.x - 0.1, stroke.current?.y ?? point.y)
    context.lineTo(point.x, point.y)
    context.stroke()
    stroke.current = point
    setMarked(true)
  }

  function clearGuide() {
    const context = guide.current?.getContext('2d')
    if (context) context.clearRect(0, 0, context.canvas.width, context.canvas.height)
    setMarked(false)
  }

  async function draw(refine = false) {
    const id = crypto.randomUUID()
    setRunId(id)
    setBusy('draw')
    onBusy(true)
    setError('')
    try {
      const response = await window.aixelStages.requestLayerPictures(target, seenHash, {
        runId: id, layerId: layer.id, part, prompt, count, placement: { x, y },
        guide: marked ? guide.current?.toDataURL('image/png') : undefined,
        source: refine ? selected?.cuts : undefined
      })
      if (!response.ok) throw new Error(response.error)
      setResult({ hash: seenHash, prompt: prompt.trim(), candidates: response.candidates, problems: response.problems })
      setChosen(response.candidates[0].number)
      setCut(0)
      setMarking(false)
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setRunId(null)
      setStopping(false)
      setBusy(null)
      onBusy(false)
    }
  }

  async function cancel() {
    if (!runId) return
    setStopping(true)
    try {
      if (!await window.aixelStages.cancelLayerPictures(runId)) setStopping(false)
    } catch (error) {
      setError(messageOf(error))
      setStopping(false)
    }
  }

  async function apply() {
    if (!selected || !result) return
    setBusy('save')
    onBusy(true)
    setError('')
    try {
      const response = await window.aixelStages.putLayerImage(target, result.hash, layer.id, { part, cuts: selected.cuts, x, y, prompt: result.prompt })
      if (!response.ok) throw new Error(response.error)
      onApplied(response.stage)
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(null)
      onBusy(false)
    }
  }

  const disabled = Boolean(busy) || !prompt.trim() || !Number.isInteger(count) || count < 1 || count > 64
  return <div className="layer-picture-body">
    <section className="layer-picture-prompt">
      <label>Codex에 요청<textarea maxLength={2000} rows={5} value={prompt} disabled={Boolean(busy)} onChange={(event) => setPrompt(event.target.value)} /></label>
      {body.kind === 'frames' && <label>컷 수 <input type="number" min={1} max={64} value={count || ''} disabled={Boolean(busy)}
        onChange={(event) => setCount(event.target.valueAsNumber)} /></label>}
      <div className="layer-picture-controls">
        <button type="button" className="btn-sm" disabled={disabled} onClick={() => void draw()}>{stale ? '다시 요청' : '후보 3장 요청'}</button>
        {selected && <button type="button" className="btn-sm" disabled={disabled || stale || count !== selected.cuts.length} onClick={() => void draw(true)}>이 후보 다시 그리기</button>}
      </div>
      {busy === 'draw' && <p role="status">{stopping ? '멈추는 중' : '그리는 중'}
        <button type="button" className="btn-sm" disabled={!runId || stopping} onClick={() => void cancel()}>취소</button>
      </p>}
      {error && <p role="alert" className="hint hint-warn">{error}</p>}
      {result?.problems.map((problem) => <p key={problem} className="hint hint-warn">{problem}</p>)}
      {result && <div className="layer-picture-candidates" aria-label="그림 후보">
        {result.candidates.map(({ number, cuts }) => <button type="button" className="btn-sm" key={number} disabled={Boolean(busy)}
          aria-pressed={number === chosen} onClick={() => { setChosen(number); setCut(0) }}>
          <img src={cuts[0]} alt="" />후보 {number}<span style={{ visibility: number === chosen ? 'visible' : 'hidden' }}>고름</span>
        </button>)}
      </div>}
      {stale && <p className="hint hint-warn" role="status">작업본 바뀜</p>}
    </section>
    <section>
      <div className="layer-picture-controls">
        <button type="button" className="btn-sm" aria-pressed={overlay} onClick={() => setOverlay(true)}>겹쳐 보기</button>
        <button type="button" className="btn-sm" aria-pressed={!overlay} onClick={() => setOverlay(false)}>레이어만</button>
        <label>진하기 <input type="range" min={0} max={100} value={opacity} onChange={(event) => setOpacity(event.target.valueAsNumber)} /></label>
      </div>
      <div className="layer-picture-stage" tabIndex={0} aria-label="미리 보기와 맞춰 붙이기" onKeyDown={nudge}>
        <div className="layer-picture-canvas" style={{ aspectRatio: view.doc.canvas.width / view.doc.canvas.height }}>
          <LayerPicturePreview view={view} layer={layer} part={part} urls={selected?.cuts ?? existingUrls} x={x} y={y}
            overlay={overlay} opacity={opacity / 100} cut={cut} playing={playing && !marking}
            onCut={(next) => { setPlaying(false); setCut(next) }} />
          <canvas className={`layer-picture-guide${marking ? ' is-marking' : ''}`} ref={guide} width={view.doc.canvas.width}
            height={view.doc.canvas.height} aria-label="위치 그리기" onPointerDown={mark} onPointerMove={mark}
            onLostPointerCapture={() => { stroke.current = null }} />
        </div>
      </div>
      <div className="layer-picture-controls">
        {(body.kind === 'frames' || body.kind === 'scroll') && <button type="button" className="btn-sm" onClick={() => setPlaying(!playing)}>{playing ? '멈춤' : '재생'}</button>}
        {part !== 'pattern' && <button type="button" className="btn-sm" aria-pressed={marking} disabled={Boolean(busy)}
          onClick={() => { setOverlay(true); setMarking(!marking) }}>위치 그리기</button>}
        {marked && <button type="button" className="btn-sm" disabled={Boolean(busy)} onClick={clearGuide}>안내 지우기</button>}
      </div>
      {selected && <div className="layer-picture-controls" aria-label="맞춰 붙이기">
        <span>맞춰 붙이기 {x}, {y}</span>
        {Object.entries(arrows).map(([key, [dx, dy]], index) => <button type="button" className="btn-sm" key={key} disabled={Boolean(busy)}
          aria-label={`${['왼쪽', '오른쪽', '위', '아래'][index]} 1픽셀`} onClick={() => move(dx, dy)}>{'←→↑↓'[index]}</button>)}
        <button type="button" className="btn-sm" disabled={Boolean(busy)} onClick={() => setOffset({ x: 0, y: 0 })}>위치 되돌리기</button>
      </div>}
    </section>
    <footer>
      {selected && !stale && body.kind === 'frames' && <span className={removed.length ? 'hint hint-warn' : 'hint'}>
        적용하면 {selected.cuts.length}컷{removed.length ? ` · 끝 ${removed.length}컷 삭제 · ${removedMs}ms` : ''}
      </span>}
      {selected && !stale && replaced > 0 && <span className="hint">기존 그림 {replaced}장 교체</span>}
      <button type="button" className="btn-sm primary" disabled={!selected || stale || Boolean(busy)} onClick={() => void apply()}>받기</button>
    </footer>
  </div>
}

export function LayerPictureRequests(props: LayerPictureRequestsProps): React.JSX.Element | null {
  const { layerId, view, onClose } = props
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  const layer = view.doc.layers.find(({ id }) => id === layerId)
  const scroll = layer?.body.kind === 'scroll'
  const [part, setPart] = useState<LayerPicturePart>(scroll ? 'pattern' : 'picture')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  if (!layer || layer.base || layer.body.kind === 'values') return null
  return <dialog ref={dialog} className="layer-picture-requests" aria-labelledby={title} onCancel={(event) => { event.preventDefault(); if (!busy) onClose() }}>
    <header><h2 id={title}>{layerDisplayName(layer.name, layer.body.kind)} 그림 요청</h2><button type="button" className="btn-sm" disabled={busy} onClick={onClose}>닫기</button></header>
    {scroll && <nav aria-label="흐르는 그림의 요청">
      {(['pattern', 'mask'] as const).map((entry) => <button type="button" className="btn-sm" key={entry} disabled={busy}
        aria-pressed={part === entry} onClick={() => setPart(entry)}>{partName[entry]}<span aria-hidden="true" style={{ visibility: part === entry ? 'visible' : 'hidden' }}> ✓</span></button>)}
    </nav>}
    <RequestPart key={`${layerId}:${part}`} {...props} layer={layer} part={part} onBusy={setBusy} />
  </dialog>
}
