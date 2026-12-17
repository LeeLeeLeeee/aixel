import { useEffect, useRef, useState } from 'react'
import type { TilePreviewResult } from '../../../shared/stages'
import './testMap.css'

import { filledCells, type PieceBox } from './tileKindViews'

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('그림을 열 수 없습니다.'))
    image.src = url
  })
}

/**
 * W82 Tkind (KindWallEdit): one piece before and after 구멍 메우기, 밀어 보기 (a line to drag) or 겹쳐 보기 (the after
 * picture over the before one, with its opacity), and how many pixels changed. Both pictures are the same size.
 */
export function PieceCompare(p: {
  before: string; after: string; box: PieceBox; size: number; beforeLabel: string; afterLabel: string
  transformCheck?: Extract<TilePreviewResult, { ok: true }>
}): React.JSX.Element {
  const [mode, setMode] = useState<'wipe' | 'overlay'>('wipe')
  const [wipe, setWipe] = useState(50)
  const [clear, setClear] = useState(50)
  const [changed, setChanged] = useState<number | null>(null)
  const beforeRef = useRef<HTMLCanvasElement>(null)
  const afterRef = useRef<HTMLCanvasElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const { x, y, width, height } = p.box
  const check = p.transformCheck
  const wrong = check?.runs.reduce((total, [, from, to]) => total + to - from, 0) ?? 0
  const scale = Math.max(1, Math.floor(p.size / Math.max(width, height)))

  useEffect(() => {
    let live = true
    void Promise.all([loadImage(p.before), loadImage(p.after)]).then(([before, after]) => {
      if (!live) return
      const read = (canvas: HTMLCanvasElement | null, image: HTMLImageElement) => {
        if (!canvas) return null
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d')!
        ctx.clearRect(0, 0, width, height)
        ctx.drawImage(image, x, y, width, height, 0, 0, width, height)
        return ctx.getImageData(0, 0, width, height).data
      }
      const a = read(beforeRef.current, before), b = read(afterRef.current, after)
      if (!a || !b) return
      if (!check) return setChanged(filledCells(a, b))
      const ctx = afterRef.current?.getContext('2d')
      if (!ctx) return
      ctx.fillStyle = '#ff4a48a6'
      for (const [y, from, to] of check.runs) ctx.fillRect(from, y, to - from, 1)
    }, () => setChanged(null))
    return () => { live = false }
  }, [p.before, p.after, check, x, y, width, height])

  const shown = { width: width * scale, height: height * scale }
  const drag = (event: React.PointerEvent): void => {
    const box = frame.current?.getBoundingClientRect()
    if (box) setWipe(Math.max(0, Math.min(100, (event.clientX - box.left) / box.width * 100)))
  }
  return <div className="tw-compare-piece">
    <span className="tm-mode tw-compare-modes" role="group" aria-label="비교 방법">
      <button type="button" aria-pressed={mode === 'wipe'} onClick={() => setMode('wipe')}>밀어 보기</button>
      <button type="button" aria-pressed={mode === 'overlay'} onClick={() => setMode('overlay')}>겹쳐 보기</button>
    </span>
    <div ref={frame} className="tw-compare-frame" style={shown}>
      <canvas ref={beforeRef} role="img" aria-label={p.beforeLabel} style={shown} />
      <canvas ref={afterRef} role="img" aria-label={p.afterLabel} style={{ ...shown,
        clipPath: mode === 'wipe' ? `inset(0 0 0 ${wipe}%)` : undefined, opacity: mode === 'overlay' ? 1 - clear / 100 : 1 }} />
      {mode === 'wipe' ? <>
        <span className="tw-compare-line" style={{ left: `${wipe}%` }} />
        <button type="button" className="tw-compare-grip" aria-label="밀어 보기 선" style={{ left: `${wipe}%` }}
          onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)} onPointerMove={(event) => { if (event.buttons) drag(event) }}
          onKeyDown={(event) => { if (event.key === 'ArrowLeft') setWipe((v) => Math.max(0, v - 5)); if (event.key === 'ArrowRight') setWipe((v) => Math.min(100, v + 5)) }} />
      </> : null}
    </div>
    {/* The opacity row keeps its place in 밀어 보기 too (hidden), so switching moves nothing. */}
    <label className="tw-compare-opacity" style={{ visibility: check || mode === 'overlay' ? 'visible' : 'hidden', opacity: check && mode === 'wipe' ? 0.5 : undefined }}>
      <span>투명도</span>
      <input type="range" min={0} max={100} value={clear} disabled={!!check && mode === 'wipe'} aria-label="뒤 그림 투명도" onChange={(event) => setClear(Number(event.target.value))} />
      <span>{clear}%</span>
    </label>
    <span className="tm-dim">{check ? (!check.checked ? '위·아래 재질의 색이 같아 자리를 검사하지 못함'
      : wrong ? `재질 어긋남 ${wrong}픽셀 · 빨간 표시` : '재질 맞음')
      : `${p.beforeLabel} ↔ ${p.afterLabel} · 메운 칸 ${changed ?? '…'}`}</span>
  </div>
}
