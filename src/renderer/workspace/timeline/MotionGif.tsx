import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { GifScale, MotionGifPreview, MotionGifSource } from '../../../shared/motionGif'
import './motionGif.css'

export function MotionGifAction({ source }: { source: MotionGifSource }) {
  const [opened, open] = useState<MotionGifSource>()
  return <>
    <button type="button" className="ws-btn" onClick={() => open(source)}>GIF로 저장</button>
    {opened && <MotionGif source={opened} onClose={() => open(undefined)} />}
  </>
}

function MotionGif({ source, onClose }: { source: MotionGifSource; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const focusEdge = useRef<'first' | 'last' | null>(null)
  const drag = useRef<{ edge?: 'first' | 'last'; anchor: number } | null>(null)
  const [preview, show] = useState<MotionGifPreview>()
  const [first, start] = useState(0)
  const [last, end] = useState(0)
  const [current, play] = useState(0)
  const [scale, zoom] = useState<GifScale>(2)
  const place = useRef<HTMLDivElement>(null)
  const [room, measure] = useState<{ width: number; height: number }>()
  const [saving, busy] = useState(false)
  const [error, fail] = useState('')
  const [saved, done] = useState(false)
  const frames = preview?.frames ?? []
  const frame = frames[current < first || current > last ? first : current]

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  useEffect(() => {
    let live = true
    window.aixelExport.previewMotionGif(source).then(result => {
      if (!live) return
      if (!result.ok) return fail(result.error)
      show(result.preview)
      end(result.preview.frames.length - 1)
    }, error => { if (live) fail(String(error)) })
    return () => { live = false }
  }, [source])
  useLayoutEffect(() => {
    if (!preview || !place.current) return
    const watch = new ResizeObserver(([entry]) => measure(entry.contentRect))
    watch.observe(place.current)
    return () => watch.disconnect()
  }, [preview])
  useEffect(() => {
    if (!frame || first === last) return
    const index = current < first || current > last ? first : current
    const timer = window.setTimeout(() => play(index < last ? index + 1 : first), frame.ms)
    return () => window.clearTimeout(timer)
  }, [current, first, last, frame])

  useLayoutEffect(() => {
    if (!focusEdge.current) return
    strip.current?.querySelector<HTMLButtonElement>(`[data-edge="${focusEdge.current}"]`)?.focus()
    focusEdge.current = null
  }, [first, last])

  const indexAt = (x: number): number => {
    const cuts = Array.from(strip.current?.querySelectorAll('[data-gif-cut]') ?? [])
    const at = cuts.findIndex(cut => x < cut.getBoundingClientRect().right)
    return at < 0 ? frames.length - 1 : at
  }
  const setRange = (a: number, b: number) => {
    start(a)
    end(b)
    fail('')
    done(false)
  }
  const grab = (event: PointerEvent<HTMLDivElement>) => {
    if (saving || event.button !== 0 || !frames.length) return
    const edge = (event.target as HTMLElement).closest<HTMLElement>('[data-edge]')?.dataset.edge
    const index = indexAt(event.clientX)
    drag.current = { anchor: index, edge: edge === 'first' || edge === 'last' ? edge : undefined }
    if (!edge) setRange(index, index)
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const slide = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return
    const { edge, anchor } = drag.current
    const index = indexAt(event.clientX)
    if (edge === 'first') return setRange(Math.min(index, last), last)
    if (edge === 'last') return setRange(first, Math.max(index, first))
    setRange(Math.min(index, anchor), Math.max(index, anchor))
  }
  const arrow = (event: KeyboardEvent<HTMLButtonElement>, edge: 'first' | 'last') => {
    const index = edge === 'first' ? first : last
    const next = event.key === 'ArrowLeft' ? index - 1 : event.key === 'ArrowRight' ? index + 1
      : event.key === 'Home' ? 0 : event.key === 'End' ? frames.length - 1 : null
    if (next === null) return
    event.preventDefault()
    const moved = edge === 'first' ? Math.max(0, Math.min(next, last)) : Math.min(frames.length - 1, Math.max(first, next))
    if (moved === index) return
    focusEdge.current = edge
    if (edge === 'first') setRange(moved, last)
    else setRange(first, moved)
  }
  const save = async () => {
    if (saving || !preview) return
    busy(true)
    fail('')
    done(false)
    try {
      const result = await window.aixelExport.saveMotionGif(source, frames.slice(first, last + 1).map(({ id }) => id), scale)
      if (!result.ok) return fail(result.error)
      done(result.saved)
    } catch (error) {
      fail(String(error))
    } finally {
      busy(false)
    }
  }
  // The picture is shown whole: the chosen scale, or the largest whole step under it that fits.
  const fit = preview && room ? Math.min(scale, room.width / preview.width, room.height / preview.height) : 0
  const shown = fit < 1 ? fit : Math.floor(fit)
  return <dialog ref={dialog} className="ws-motion-gif" aria-label="GIF로 저장" onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); if (!saving) onClose() }}>
    <header><strong>GIF로 저장{source.version !== undefined && ` · ${source.version}판`}</strong>
      <button className="ws-btn" onClick={onClose} disabled={saving}>닫기</button></header>
    {preview && frame ? <>
      <div className="ws-motion-gif-main">
        <div className="ws-motion-gif-preview" ref={place}>
          <img src={frame.picture} alt={`${frame.number}번 컷 미리보기`} width={preview.width * shown} height={preview.height * shown} />
        </div>
        <div className="ws-motion-gif-options">
          <div role="group" aria-label="GIF 크기">{([1, 2, 4] as const).map(value =>
            <button key={value} type="button" className="ws-btn" aria-pressed={scale === value} disabled={saving}
              onClick={() => { zoom(value); done(false) }}>{value}배</button>)}</div>
          <span>{preview.width * scale} × {preview.height * scale} · {last - first + 1}컷 · {frames.slice(first, last + 1).reduce((ms, cut) => ms + cut.ms, 0)}ms</span>
          <button type="button" className="ws-btn ws-btn-primary" disabled={saving} onClick={() => void save()}>{saving ? '저장 중…' : 'GIF로 저장'}</button>
        </div>
      </div>
      <div className="ws-motion-gif-time">
        <div className="ws-motion-gif-track" ref={strip} onPointerDown={grab} onPointerMove={slide}
          onPointerUp={() => { drag.current = null }} onLostPointerCapture={() => { drag.current = null }}>
          {frames.map((cut, i) => <div key={cut.id} data-gif-cut="" className="ws-motion-gif-cut"
            data-chosen={i >= first && i <= last} data-current={cut.id === frame.id} style={{ flexGrow: cut.ms }}>
            <img src={cut.picture} alt="" draggable={false} />
            <span>{cut.number}번</span><small>{cut.ms}ms</small>
            {i === first && <button type="button" data-edge="first" aria-label={`시작 컷 ${cut.number}번`} disabled={saving} onKeyDown={event => arrow(event, 'first')} />}
            {i === last && <button type="button" data-edge="last" aria-label={`끝 컷 ${cut.number}번`} disabled={saving} onKeyDown={event => arrow(event, 'last')} />}
          </div>)}
        </div>
      </div>
    </> : !error && <p role="status">컷을 여는 중…</p>}
    {error && <p role="alert">{error}</p>}
    {saved && <p role="status">GIF를 저장했습니다.</p>}
  </dialog>
}
