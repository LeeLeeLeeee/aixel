import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import type { DesignReference as Picture } from '../../shared/stages'
import './designReference.css'

type Target = { root: string; assetId: string; stageId?: string }
type Layout = { open: boolean; x: number | null; y: number; width: number; height: number }

const initial: Layout = { open: true, x: null, y: 10, width: 230, height: 174 }

function readLayout(key: string): Layout {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Layout | null
    return saved && typeof saved.open === 'boolean' &&
      (saved.x === null || Number.isFinite(saved.x)) && Number.isFinite(saved.y) &&
      saved.width > 0 && saved.height > 0 ? saved : initial
  } catch {
    return initial
  }
}

export function useDesignReference(target: Target, screen?: string) {
  const { root, assetId, stageId } = target
  const key = 'aixel:design-reference:' + JSON.stringify([root, assetId, screen ?? stageId ?? '04-touch'])
  const [saved, setSaved] = useState(() => ({ key, layout: readLayout(key) }))
  const layout = saved.key === key ? saved.layout : readLayout(key)
  const [loaded, setLoaded] = useState<{ root: string; assetId: string; picture: Picture | null; error?: boolean }>()
  const current = loaded?.root === root && loaded.assetId === assetId ? loaded : undefined
  useEffect(() => {
    let revision = 0
    const read = () => {
      const request = ++revision
      void window.aixelStages.readDesignReference({ root, assetId }).then(
        (picture) => { if (request === revision) setLoaded({ root, assetId, picture }) },
        () => { if (request === revision) setLoaded({ root, assetId, picture: null, error: true }) }
      )
    }
    read()
    const stop = window.aixelStages.onStageChanged((stage) => {
      if (stage.assetId === assetId && stage.def.id === '01-design') read()
    })
    return () => { revision++; stop() }
  }, [root, assetId])

  return {
    layout, picture: current?.picture ?? null,
    status: !current ? '시안 읽는 중' : current.error ? '시안을 읽을 수 없음' : current.picture ? null : '고른 시안 없음',
    setLayout(next: Layout) {
      setSaved({ key, layout: next })
      try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* the layout still works for this visit */ }
    }
  }
}

export type ReferenceControl = ReturnType<typeof useDesignReference>

export function DesignReferenceButton({ control }: { control: ReferenceControl }) {
  const { picture, status, layout, setLayout } = control
  return <div className="reference-tool">
    <button type="button" className="ws-btn" disabled={!picture} aria-pressed={!!picture && layout.open} title={status ?? '시안 창 켜기·끄기'}
      onClick={() => setLayout({ ...layout, open: !layout.open })}>시안</button>
    {status ? <span role="status">{status}</span> : null}
  </div>
}

type ElementRef = RefObject<HTMLElement | null>
type Space = { hostWidth: number; hostHeight: number; paneWidth: number; paneHeight: number; x: number; y: number; width: number; height: number }

function clamp(value: number, max: number) {
  return Math.max(0, Math.min(value, max))
}

export function DesignReferenceWindow({ control, host, viewport, art, flip = false, repeat = 1, framing }: {
  control?: ReferenceControl; host: ElementRef; viewport: ElementRef; art: ElementRef; flip?: boolean
  repeat?: number; framing?: Picture['fit'] | null
}) {
  const { picture, layout, setLayout } = control ?? {}
  const open = !!(picture && layout?.open)
  const [space, setSpace] = useState<Space | null>(null)
  const drag = useRef<{ pointer: number; resize: boolean; x: number; y: number; origin: Layout } | null>(null)
  useEffect(() => {
    const panel = host.current
    const pane = viewport.current
    const image = art.current
    if (!open || !panel || !pane || !image) return
    const measure = () => {
      const frame = pane.getBoundingClientRect()
      const rect = image.getBoundingClientRect()
      const next: Space = {
        hostWidth: panel.clientWidth, hostHeight: panel.clientHeight,
        paneWidth: pane.clientWidth, paneHeight: pane.clientHeight,
        x: rect.left - frame.left - pane.clientLeft, y: rect.top - frame.top - pane.clientTop,
        width: rect.width, height: rect.height
      }
      setSpace((prev) => prev && (Object.keys(next) as (keyof Space)[]).every((key) => prev[key] === next[key]) ? prev : next)
    }
    measure()
    const resize = new ResizeObserver(measure)
    for (const item of new Set([panel, pane, image])) resize.observe(item)
    const move = new MutationObserver(measure)
    move.observe(image, { attributes: true, attributeFilter: ['style', 'class'] })
    pane.addEventListener('scroll', measure, { passive: true })
    return () => {
      resize.disconnect()
      move.disconnect()
      pane.removeEventListener('scroll', measure)
    }
  }, [open, host, viewport, art])

  if (!picture || !layout?.open || !setLayout || !space?.paneWidth || !space.paneHeight || !space.hostWidth || !space.hostHeight) return null
  const { hostWidth, hostHeight, paneWidth, paneHeight } = space
  const width = Math.min(layout.width, layout.x === null ? Math.min(hostWidth, Math.max(72, hostWidth * 0.52)) : hostWidth)
  const height = Math.min(layout.height, layout.x === null ? Math.min(hostHeight, Math.max(48, hostHeight * 0.7)) : hostHeight)
  const x = clamp(layout.x ?? hostWidth - width - 10, hostWidth - width)
  const y = clamp(layout.y ?? 10, hostHeight - height)
  const title = 24
  const scale = Math.min(width / paneWidth, Math.max(0, height - title) / paneHeight)
  const fit = framing === undefined ? picture.fit : framing
  const start = (event: PointerEvent<HTMLButtonElement>, resize: boolean) => {
    if (event.button !== 0 || drag.current) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { pointer: event.pointerId, resize, x: event.clientX, y: event.clientY, origin: { open: true, x, y, width, height } }
  }
  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const active = drag.current
    if (!active || event.pointerId !== active.pointer) return
    const dx = event.clientX - active.x
    const dy = event.clientY - active.y
    const { origin } = active
    setLayout(active.resize ? {
      ...origin, width: Math.min(hostWidth - x, Math.max(92, origin.width + dx)),
      height: Math.min(hostHeight - y, Math.max(66, origin.height + dy))
    } : { ...origin, x: clamp((origin.x ?? 0) + dx, hostWidth - width), y: clamp((origin.y ?? 0) + dy, hostHeight - height) })
  }
  const end = () => { drag.current = null }

  return <div className="reference-window" role="region" aria-label="시안 창" style={{ left: x, top: y, width, height }}>
    <button type="button" className="reference-drag" aria-label="시안 창 옮기기" onPointerDown={(event) => start(event, false)}
      onPointerMove={move} onLostPointerCapture={end}>{picture.kind === 'improved' ? '개선한 시안' : '고른 시안'}</button>
    <div className="reference-viewport" style={{ width: paneWidth * scale, height: paneHeight * scale }}>
      <div className="reference-art" style={{
        left: space.x * scale, top: space.y * scale, width: space.width * scale, height: space.height * scale,
        ...(flip && { transform: 'scaleX(-1)' })
      }}>
        <div className="reference-tiles" style={{ gridTemplateColumns: `repeat(${repeat}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${repeat}, minmax(0, 1fr))` }}>
          {Array.from({ length: repeat * repeat }, (_, index) => <div className="reference-tile" key={index}>
            <div className="reference-fit" style={fit ? {
              left: `${fit.result.x * 100}%`, top: `${fit.result.y * 100}%`,
              width: `${fit.result.width * 100}%`, height: `${fit.result.height * 100}%`
            } : undefined}>
              <img src={picture.src} alt={index ? '' : picture.kind === 'improved' ? '개선한 시안' : '고른 시안'} draggable={false} style={fit ? {
                left: `${-fit.source.x / fit.source.width * 100}%`, top: `${-fit.source.y / fit.source.height * 100}%`,
                width: `${100 / fit.source.width}%`, height: `${100 / fit.source.height}%`
              } : undefined} />
            </div>
          </div>)}
        </div>
      </div>
    </div>
    <button type="button" className="reference-resize" aria-label="시안 창 크기 조절" onPointerDown={(event) => start(event, true)}
      onPointerMove={move} onLostPointerCapture={end} />
  </div>
}
