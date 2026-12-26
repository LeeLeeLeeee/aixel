import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import './direct.css'

/** 끄는 동안에만 쓰는 화면 자리(각도, 위치). 저장하는 값은 `value`에 있고, 놓으면 `rest`까지 움직인 뒤 사라집니다. */
export type Free = Readonly<Record<string, number>>

export interface Look<V> {
  value: V
  free: Free | null
  sel: string | null
  /** 끄는 중인 끌기 이름. 4px 넘게 움직이기 전에는 null입니다. */
  drag: string | null
  /** 아래 띠의 조각을 끌어 온 자리(`data-zone`). */
  over: string | null
  W: number
  H: number
}

export interface Work<V> {
  /** `fine`: Alt를 누른 채 끌면 붙지 않습니다. */
  move(dx: number, dy: number, fine: boolean): { value: V; free: Free }
  /** 놓은 값에 맞는 자리. 없으면 바로 끝납니다. */
  rest?(value: V): Free
}

/** 「끌 수 있는 곳」에 보이는 글과 자리. */
export type Hot = readonly [text: string, x: number, y: number]

export interface Scene<V> {
  draw(look: Look<V>): { svg: ReactNode; hots: Hot[] }
  drags: Record<string, (arg: string, look: Look<V>) => Work<V> | null>
  /** 방향키. `big`은 Shift입니다. */
  keys: Record<string, (arg: string, dx: number, dy: number, big: boolean, look: Look<V>) => V | null>
  /** 고른 것을 한 번 더 누를 때. */
  again?: Record<string, (value: V) => V>
  panel(look: Look<V>): { title: string; body: ReactNode } | null
  /** 그림 위에 바로 적는 칸. */
  fields?(look: Look<V>): ReactNode
  /** 아래 띠의 조각(`PieceStrip`)을 놓을 때. */
  drop?(piece: string, zone: string, value: V): V | null
  /** 그 자리가 조각을 받지 못하는 까닭. 끄는 동안과 놓은 뒤에 보입니다. */
  refuse?(piece: string, zone: string, value: V): string | null
  /** 띠에서 흐리게 한 조각의 까닭. */
  note?(look: Look<V>): string | null
}

export const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))
export const near = (value: number, list: readonly number[]): number => list.reduce((a, b) => (Math.abs(b - value) < Math.abs(a - value) ? b : a))

const ARROWS: Record<string, readonly [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
const HOT_MS = 3200
const shownHots = new Set<string>()
const split = (name: string): [string, string] => {
  const at = name.indexOf(':')
  return at < 0 ? [name, ''] : [name.slice(0, at), name.slice(at + 1)]
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const overlayOpen = (): boolean => !!document.querySelector('dialog[open], :popover-open')

interface Live<V> { value: V; free: Free | null; drag: string | null }
interface Press<V> { id: number; x: number; y: number; name: string | null; was: string | null; owner: string | null; work: Work<V> | null; moved: boolean }

/**
 * 새 에셋 화면의 그림 영역. 끄는 동안의 값은 여기에만 두고 놓을 때 `onChange`를 한 번 부르므로, 끄는 동안 폼 전체를 다시
 * 그리지 않고 끌기 한 번이 되돌리기 한 번이 됩니다.
 */
export function DirectStage<V>({ name, label, scene, value, sel, busy, onChange, onSel, children }: {
  /** 「끌 수 있는 곳」을 처음 한 번 보일 단위(종류와 만드는 방식). */
  name: string
  label: string
  scene: Scene<V>
  value: V
  sel: string | null
  busy: boolean
  onChange: (value: V) => void
  onSel: (sel: string | null) => void
  children?: ReactNode
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const svg = useRef<SVGSVGElement>(null)
  const [size, setSize] = useState({ W: 900, H: 560 })
  const [live, setLive] = useState<Live<V> | null>(null)
  const [reveal, setReveal] = useState(false)
  const [over, setOver] = useState<string | null>(null)
  const piece = useRef<string | null>(null)
  const [refused, setRefused] = useState<{ why: string; value: V; sel: string | null } | null>(null)
  const press = useRef<Press<V> | null>(null)
  const tween = useRef(0)
  const wantFocus = useRef<string | null>(null)
  const look: Look<V> = { value: live?.value ?? value, free: live?.free ?? null, drag: live?.drag ?? null, over, sel, ...size }

  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    const read = (): void => {
      if (element.clientWidth && element.clientHeight) setSize({ W: element.clientWidth, H: element.clientHeight })
    }
    read()
    const observer = new ResizeObserver(read)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (shownHots.has(name)) return setReveal(false)
    shownHots.add(name)
    setReveal(true)
    const timer = window.setTimeout(() => setReveal(false), HOT_MS)
    return () => window.clearTimeout(timer)
  }, [name])
  useEffect(() => () => cancelAnimationFrame(tween.current), [])
  // 누른 부분이 고른 뒤에 손잡이로 바뀌어도 방향키를 이어 쓸 수 있게 초점을 옮깁니다.
  useLayoutEffect(() => {
    const key = wantFocus.current
    if (!key) return
    const active = document.activeElement
    if (active instanceof SVGElement && active.dataset.k === key) return
    svg.current?.querySelector<SVGElement>(`[data-k="${CSS.escape(key)}"]`)?.focus({ preventScroll: true })
  })

  const settle = (from: Free, to: Free, at: V): void => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return setLive(null)
    const start = performance.now()
    const tick = (now: number): void => {
      const t = Math.min(1, (now - start) / 160)
      if (t === 1) return setLive(null)
      const eased = 1 - (1 - t) ** 3
      setLive({ value: at, drag: null, free: Object.fromEntries(Object.entries(to).map(([key, end]) => [key, (from[key] ?? end) + (end - (from[key] ?? end)) * eased])) })
      tween.current = requestAnimationFrame(tick)
    }
    tween.current = requestAnimationFrame(tick)
  }
  const down = (event: PointerEvent<SVGSVGElement>): void => {
    if (event.button !== 0 || press.current || busy) return
    const target = event.target as Element
    if (target.closest('[data-p]')) return
    cancelAnimationFrame(tween.current)
    setLive(null)
    setReveal(false)
    setRefused(null)
    const owner = target.closest<SVGElement>('[data-s]')?.dataset.s ?? null
    const dragName = target.closest<SVGElement>('[data-d]')?.dataset.d ?? null
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const key = target.closest<SVGElement>('[data-k]')?.dataset.k ?? null
    wantFocus.current = key
    const [kind, arg] = split(dragName ?? '')
    press.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY, name: dragName, was: sel, owner, moved: false,
      work: dragName ? scene.drags[kind]?.(arg, { ...look, value, free: null, drag: null }) ?? null : null
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    if (owner && owner !== sel) onSel(owner)
    if (key) svg.current?.querySelector<SVGElement>(`[data-k="${CSS.escape(key)}"]`)?.focus({ preventScroll: true })
  }
  const move = (event: PointerEvent<SVGSVGElement>): void => {
    const now = press.current
    if (!now?.work || event.pointerId !== now.id) return
    const dx = event.clientX - now.x, dy = event.clientY - now.y
    if (!now.moved && Math.hypot(dx, dy) < 4) return
    now.moved = true
    setLive({ ...now.work.move(dx, dy, event.altKey), drag: now.name })
  }
  const release = (): Press<V> | null => {
    const now = press.current
    press.current = null
    wantFocus.current = null
    if (now && svg.current?.hasPointerCapture(now.id)) svg.current.releasePointerCapture(now.id)
    return now
  }
  const cancel = (): void => {
    const now = release()
    setLive(null)
    if (now && now.was !== sel) onSel(now.was)
  }
  const up = (event: PointerEvent<SVGSVGElement>): void => {
    if (press.current?.id !== event.pointerId) return
    const now = release()
    if (!now) return
    if (!now.moved) {
      if (!now.owner) return onSel(null)
      const next = now.was === now.owner ? scene.again?.[now.owner]?.(value) : undefined
      if (next !== undefined) onChange(next)
      return
    }
    const last = now.work?.move(event.clientX - now.x, event.clientY - now.y, event.altKey)
    if (!last) return
    if (!same(last.value, value)) onChange(last.value)
    const rest = now.work?.rest?.(last.value)
    if (rest) settle(last.free, rest, last.value)
    else setLive(null)
  }
  const escape = useRef<() => boolean>(() => false)
  escape.current = () => {
    if (press.current) {
      cancel()
      return true
    }
    if (overlayOpen() || (!sel && !reveal)) return false
    if (reveal) setReveal(false)
    onSel(null)
    return true
  }
  useEffect(() => {
    const key = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || !box.current?.offsetParent) return
      if (event.target instanceof HTMLElement && event.target.matches('input, textarea, select') && !press.current) return event.target.blur()
      if (escape.current()) event.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const keys = (event: KeyboardEvent<SVGSVGElement>): void => {
    if (busy || press.current) return
    const target = event.target as SVGElement
    const { d, s } = target.dataset
    if ((event.key === 'Enter' || event.key === ' ') && !event.metaKey && !event.ctrlKey) {
      event.preventDefault()
      if (target.dataset.p !== undefined) return void target.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      if (s) onSel(s)
      // 손잡이에서 누르면 그 곁의 숫자를 적습니다.
      else if (d) {
        const value = box.current?.querySelector<HTMLElement>(`[data-beside="${CSS.escape(d)}"] :is(input, select, .tag-value)`)
        if (value?.matches('.tag-value')) value.click()
        else value?.focus()
      }
      return
    }
    const arrow = ARROWS[event.key]
    if (!arrow || !d) return
    event.preventDefault()
    const [kind, arg] = split(d)
    const next = scene.keys[kind]?.(arg, arrow[0], arrow[1], event.shiftKey, { ...look, value, free: null })
    if (next !== null && next !== undefined && !same(next, value)) onChange(next)
  }

  const { svg: picture, hots } = scene.draw(look)
  const panel = sel ? scene.panel(look) : null
  const zoneAt = (event: DragEvent): string | null => (!busy && scene.drop && event.dataTransfer.types.includes(PIECE)
    ? (event.target as Element).closest<HTMLElement | SVGElement>('[data-zone]')?.dataset.zone ?? null : null)
  // 끄는 동안에는 자료를 읽을 수 없어, 끌기를 시작할 때 조각을 적어 둡니다.
  const note = (refused && same(refused.value, value) && refused.sel === sel ? refused.why : null) ?? scene.note?.(look) ?? null
  return <div className="new-stage" ref={box} role="region" aria-label={label} onDragStart={(event) => {
    piece.current = event.dataTransfer.getData(PIECE) || null
    setRefused(null)
  }} onDragOver={(event) => {
    const zone = zoneAt(event)
    const why = zone && piece.current ? scene.refuse?.(piece.current, zone, value) ?? null : null
    if (zone) event.preventDefault()
    setOver(why ? null : zone)
    if (why !== (refused?.why ?? null)) setRefused(why ? { why, value, sel } : null)
  }} onDragLeave={() => setOver(null)} onDrop={(event) => {
    const zone = zoneAt(event)
    setOver(null)
    if (!zone) return
    event.preventDefault()
    const next = scene.drop?.(event.dataTransfer.getData(PIECE), zone, value)
    if (next && !same(next, value)) onChange(next)
  }}>
    <svg ref={svg} className="new-stage-svg" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel}
      onMouseDown={(event) => event.preventDefault()} onKeyDown={keys}>
      {picture}
      {reveal && !look.drag ? hots.map(([text, x, y]) => <Tag key={text} x={Math.max(100, x)} y={y} text={text} tone="tip" />) : null}
    </svg>
    {scene.fields?.(look)}
    {scene.refuse ? <p className="new-stage-note" role="status">{note}</p> : null}
    {children}
    {hots.length ? <button type="button" className="btn new-stage-help" aria-pressed={reveal} onClick={() => setReveal(!reveal)}>끌 수 있는 곳</button> : null}
    {panel ? <aside className="new-stage-panel" aria-label={panel.title}>
      <h2>{panel.title}<button type="button" aria-label="닫기" onClick={() => onSel(null)}>×</button></h2>
      {panel.body}
    </aside> : null}
  </div>
}

/** 끌어 놓는 조각의 자료 이름. 파일 끌어 놓기(시작할 그림)와 섞이지 않습니다. */
const PIECE = 'application/x-aixel-piece'

/** 그림 위에 끌어 놓거나 눌러서 넣는 조각의 띠. */
export function PieceStrip({ label, pieces, disabled, onPick }: {
  label: string; pieces: readonly { id: string; text: string; title?: string; why?: string | null; picture: ReactNode; on: boolean }[]; disabled: boolean; onPick: (id: string) => void
}): React.JSX.Element | null {
  return pieces.length ? <div className="new-strip" role="group" aria-label={label}>
    {pieces.map(({ id, text, title, why, picture, on }) => <button key={id} type="button" draggable={!disabled} aria-pressed={on} disabled={disabled} title={why ?? title} aria-disabled={why ? true : undefined}
      onDragStart={(event) => event.dataTransfer.setData(PIECE, id)} onClick={() => { if (!why) onPick(id) }}>{picture}<span>{text}</span></button>)}
  </div> : null
}

// ── 그림 조각 ─────────────────────────────────────────

const textWidth = (text: string, narrow: number, wide: number): number => [...text].reduce((sum, letter) => sum + (letter.charCodeAt(0) > 0x2000 ? wide : narrow), 0)

/** 글 상자(가운데 정렬). */
export function Tag({ x, y, text, tone = '' }: { x: number; y: number; text: string; tone?: string }): React.JSX.Element {
  const width = textWidth(text, 6.9, 11.5) + 16
  return <g className={`new-tag ${tone}`} transform={`translate(${x} ${y})`}>
    <rect x={-width / 2} y={-11} width={width} height={22} rx={5} /><text y={4} textAnchor="middle">{text}</text>
  </g>
}

/** 고른 것의 손잡이. `drag`는 `scene.drags`와 `scene.keys`의 이름입니다. */
export function Grip({ drag, x, y, label, text, cursor = 'grab', round = false }: {
  drag: string; x: number; y: number; label: string; text: string; cursor?: string; round?: boolean
}): React.JSX.Element {
  return <g className="new-grip" data-d={drag} data-k={drag} tabIndex={0} role="slider" aria-label={label} aria-valuenow={0} aria-valuetext={text}
    transform={`translate(${x} ${y})`} style={{ cursor }}>
    <circle className="new-clear" r={18} />
    {round ? <circle className="new-knob" r={9} /> : <rect className="new-knob" x={-7.5} y={-7.5} width={15} height={15} rx={4} />}
  </g>
}

/** 손잡이 곁에 바로 적는 값. `of`는 그 손잡이의 `drag`입니다. */
export function Beside({ of, x, y, children }: { of: string; x: number; y: number; children: ReactNode }): React.JSX.Element {
  return <div className="new-beside" data-beside={of} style={{ left: x, top: y }}>{children}</div>
}

/** 누르거나 끌 수 있는 것. `outline`은 가리키거나 골랐을 때만 보입니다. */
export function Part({ id, drag, label, on, cursor = 'pointer', outline, children, focusKey = `s-${id}` }: {
  id: string; drag?: string; label: string; on: boolean; cursor?: string; outline?: ReactNode; children?: ReactNode; focusKey?: string
}): React.JSX.Element {
  return <g className="new-part" data-s={id} data-d={drag} data-k={focusKey} tabIndex={0} role="button" aria-pressed={on} aria-label={label} style={{ cursor }}>
    {children}<g className="new-outline">{outline}</g>
  </g>
}

/** 그림 바로 아래에서 누르는 작은 칸. 끌기와 같은 값을 정합니다. */
export function Choices<T extends string>({ x, y, label, options, now, onPick }: {
  x: number; y: number; label: string; options: readonly (readonly [value: T, text: string])[]; now: T | null; onPick: (value: T) => void
}): React.JSX.Element {
  const widths = options.map(([, text]) => textWidth(text, 7, 12) + 22)
  const total = widths.reduce((a, b) => a + b, 0)
  let at = x - total / 2
  return <g role="group" aria-label={label}>
    <rect className="new-choice-bar" x={at - 4} y={y - 16} width={total + 8} height={32} rx={8} />
    {options.map(([value, text], i) => {
      const left = at
      at += widths[i]
      return <g key={value} className="new-choice" data-p="" data-k={`p-${value}`} tabIndex={0} role="button" aria-pressed={value === now} aria-label={text} onClick={() => onPick(value)}>
        <path className="new-clear" d={`M${left} ${y - 18}h${widths[i]}v36h${-widths[i]}z`} /><rect x={left} y={y - 12} width={widths[i]} height={24} rx={6} /><text x={left + widths[i] / 2} y={y + 4.5} textAnchor="middle">{text}</text>
      </g>
    })}
  </g>
}

/** 오른쪽 칸의 고르기 단추 한 줄. */
export function Pills<T extends string | number | boolean>({ label, options, now, disabled, onPick, hint }: {
  label: string; options: readonly (readonly [value: T, text: string, why?: string | null])[]; now: T | null; disabled?: boolean; onPick: (value: T) => void; hint?: ReactNode
}): React.JSX.Element {
  return <div className="new-field" role="group" aria-label={label}>
    <span className="field-label">{label}</span>
    <div className="pill-row">{options.map(([value, text, why]) => <button key={String(value)} type="button" className="pill" aria-pressed={value === now}
      disabled={disabled || !!why} title={why ?? undefined} onClick={() => onPick(value)}>{text}</button>)}</div>
    {hint ? <p className="hint">{hint}</p> : null}
  </div>
}
