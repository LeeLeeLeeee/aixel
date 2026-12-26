import { useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import { saveBeforeClose } from '../../common/pendingEdits'
import { nearest, placeTags, type Box, type TagNumber } from './placeTags'
import './handleTags.css'

/** `key`: 손잡이의 `data-handle`. 시간줄 막대는 `bar`입니다. */
export interface HandleTag { key: string; label: string; note?: string; numbers: TagNumber[]; /** 이름이 이미 손잡이 곁에 있어 값만. */ bare?: boolean }

let revealed = false
const listeners = new Set<() => void>()
const subscribe = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
const reveal = (next: boolean): void => { revealed = next; for (const listener of listeners) listener() }

interface Spot { key: string; index: number }
function spotOf(target: EventTarget | null): Spot | null {
  if (!(target instanceof Element)) return null
  const tag = target.closest<HTMLElement>('[data-tag]')
  if (tag) return { key: tag.dataset.tag!, index: 0 }
  const handle = target.closest<HTMLElement>('[data-handle]')
  if (handle) return { key: handle.dataset.handle!, index: 0 }
  return target.closest('.wt-interval') ? { key: 'bar', index: target.closest('.wt-interval-end') ? 1 : 0 } : null
}
const handleOf = (root: Element, { key, index }: Spot): HTMLElement | null => key !== 'bar'
  ? root.querySelector<HTMLElement>(`[data-handle="${CSS.escape(key)}"]`)
  : (index ? root.querySelector<HTMLElement>('.wt-interval-end') : null) ?? root.querySelector<HTMLElement>('.wt-interval-move')

/** 손잡이에서 이름표로 가는 길 위인지. */
function between(point: { x: number; y: number }, from: { x: number; y: number }, tag: Box): boolean {
  const to = nearest(tag, from)
  const [dx, dy] = [to.x - from.x, to.y - from.y]
  const along = Math.max(0, Math.min(1, ((point.x - from.x) * dx + (point.y - from.y) * dy) / (dx * dx + dy * dy || 1)))
  return Math.hypot(point.x - from.x - dx * along, point.y - from.y - dy * along) <= 24
}

/**
 * 손잡이의 이름과 값. 마우스를 올리거나 고르거나 끄는 손잡이만 보이고, 「끌 수 있는 곳」을 켜면 모두 보입니다. 숫자를 누르거나
 * 손잡이에서 Enter를 누르면 그 자리에서 적습니다. 손잡이와 같은 부모 안에 두며, `data-picture`(그림)와 `data-avoid`인 것은 덮지 않습니다.
 */
export function HandleTags({ of, tags, first = [], held = null, disabled, track }: {
  /** 고른 것. 바뀌면 `first`의 이름표를 다시 보입니다. */
  of: string
  tags: readonly HandleTag[]
  first?: readonly string[]
  held?: string | null
  disabled: boolean
  /** 시간줄의 한 줄 안에 나란히. */
  track?: boolean
}): React.JSX.Element {
  const all = useSyncExternalStore(subscribe, () => revealed)
  const box = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState<string | null>(null)
  const [focus, setFocus] = useState<string | null>(null)
  const [touched, setTouched] = useState<string | null>(null)
  const [pressing, setPressing] = useState(false)
  const [editing, setEditing] = useState<Spot | null>(null)
  const [, redraw] = useReducer((count: number) => count + 1, 0)
  const now = useRef({ of, tags, disabled })
  now.current = { of, tags, disabled }

  useEffect(() => {
    const root = box.current!.parentElement!
    const stop = new AbortController()
    const on = <K extends keyof HTMLElementEventMap>(type: K, listener: (event: HTMLElementEventMap[K]) => void): void =>
      root.addEventListener(type, listener, { signal: stop.signal })
    const known = (target: EventTarget | null): Spot | null => {
      const spot = spotOf(target)
      return spot && now.current.tags.some(({ key }) => key === spot.key) ? spot : null
    }
    let leaving = 0
    let over: string | null = null
    const stay = (): void => { window.clearTimeout(leaving); leaving = 0 }
    const leave = (): void => { stay(); leaving = window.setTimeout(() => { over = null; leaving = 0; setHover(null) }, 500) }
    // 손잡이에서 이름표까지는 천천히 옮겨도 이름표가 남습니다.
    on('pointermove', (event) => {
      if (!over || known(event.target)) return
      const tag = box.current!.querySelector(`[data-tag="${CSS.escape(over)}"]`)?.getBoundingClientRect()
      const handle = handleOf(root, { key: over, index: 0 })?.getBoundingClientRect()
      if (tag && handle && between({ x: event.clientX, y: event.clientY }, { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }, tag)) stay()
      else if (!leaving) leave()
    })
    on('pointerover', (event) => {
      const spot = known(event.target)
      if (!spot) return leave()
      stay()
      over = spot.key
      setHover(spot.key)
      setTouched(now.current.of)
    })
    on('pointerleave', leave)
    on('focusin', (event) => {
      const spot = known(event.target)
      setFocus(spot?.key ?? null)
      if (spot) setTouched(now.current.of)
    })
    on('focusout', (event) => { if (!known(event.relatedTarget)) setFocus(null) })
    on('keydown', (event) => {
      if (event.key !== 'Enter' || event.isComposing || !(event.target instanceof Element) || event.target.closest('[data-tag], .wt-interval-label')) return
      const spot = known(event.target)
      if (!spot || now.current.disabled) return
      event.preventDefault()
      setEditing(spot)
    })
    // 막대를 끄는 동안의 시간은 막대가 보입니다.
    on('pointerdown', (event) => {
      if (!(event.target instanceof Element) || !event.target.closest('.wt-interval-handle')) return
      setPressing(true)
      for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, () => setPressing(false), { once: true, signal: stop.signal })
    })
    root.addEventListener('scroll', redraw, { capture: true, signal: stop.signal })
    const observer = new ResizeObserver(redraw)
    observer.observe(root)
    return () => { stop.abort(); observer.disconnect(); window.clearTimeout(leaving) }
  }, [])

  const shown = tags.filter(({ key }) => held ? key === held : key === 'bar' && pressing ? false : all || key === hover || key === focus || key === editing?.key
    || touched !== of && first.includes(key))

  useLayoutEffect(() => {
    const layer = box.current!
    const root = layer.parentElement!
    const from = root.getBoundingClientRect()
    const boxOf = (element: Element): Box => {
      const { left, top, width, height } = element.getBoundingClientRect()
      return { x: left - from.left, y: top - from.top, width, height }
    }
    const items = Array.from(layer.querySelectorAll<HTMLElement>('[data-tag]'))
    if (track) {
      const view = root.closest('.ws-rows')?.getBoundingClientRect()
      const right = view ? view.right - from.left - 8 : from.width
      // 막대와 손잡이가 모두 끝난 다음 자리에 차례로.
      const end = Math.max(0, ...Array.from(root.querySelectorAll('.wt-interval, [data-handle]')).map(boxOf).map(({ x, width }) => x + width))
      const wide = items.reduce((sum, item) => sum + item.offsetWidth + 4, 0)
      let left = Math.max(0, Math.min(end + 8, right - wide))
      for (const item of items) {
        item.style.left = `${left}px`
        left += item.offsetWidth + 4
      }
      return
    }
    const pictures = Array.from(root.querySelectorAll('[data-picture], [data-avoid]')).map(boxOf)
    const handles = Array.from(root.querySelectorAll('[data-handle]:not(.d4-layer-area)')).map(boxOf)
    const ats = items.map((item) => {
      const element = handleOf(root, { key: item.dataset.tag!, index: 0 })
      if (!element) return { x: 0, y: 0 }
      const spot = boxOf(element)
      return { x: spot.x + spot.width / 2, y: element.classList.contains('d4-layer-area') ? spot.y : spot.y + spot.height / 2 }
    })
    const boxes = placeTags(items.map((item, i) => ({ at: ats[i], width: item.offsetWidth, height: item.offsetHeight })), pictures, handles, from)
    const lines = Array.from(layer.querySelectorAll('line'))
    items.forEach((item, i) => {
      item.style.left = `${boxes[i].x}px`
      item.style.top = `${boxes[i].y}px`
      const end = nearest(boxes[i], ats[i])
      for (const [name, value] of Object.entries({ x1: ats[i].x, y1: ats[i].y, x2: end.x, y2: end.y })) lines[i].setAttribute(name, String(value))
    })
  })

  const finish = (spot: Spot, back: boolean): void => {
    setEditing(null)
    if (back) handleOf(box.current!.parentElement!, spot)?.focus({ preventScroll: true })
  }
  return <div ref={box} className={track ? 'handle-tags track-tags' : 'handle-tags'}>
    {track ? null : <svg aria-hidden="true">{shown.map(({ key }) => <line key={key} />)}</svg>}
    {shown.map(({ key, label, note, numbers, bare }) => <span key={key} className="handle-tag" data-tag={key} data-held={key === held || undefined}>
      {label && !bare ? <span>{label}{note ? ` ${note}` : ''}</span> : null}
      {numbers.map((number, index) => {
        const name = number.name ? `${label ? `${label} ` : ''}${number.name}` : label
        const spot = { key, index }
        return editing?.key === key && editing.index === index
          ? <TagInput key={index} label={`${name}${number.unit ? ` ${number.unit}` : ''}`} number={number} done={(back) => finish(spot, back)} />
          : <button key={index} type="button" aria-label={`${name} 직접 적기`} aria-disabled={disabled || undefined}
              title={`${number.min}–${number.max}${number.unit ?? ''}`} onClick={() => { if (!disabled) setEditing(spot) }}>
              {number.name ? <small>{number.name}</small> : null}{number.value}{number.unit}</button>
      })}
    </span>)}
    {track || !tags.length ? null : <button type="button" className="ws-btn handle-reveal" aria-pressed={all} onClick={() => reveal(!all)}>끌 수 있는 곳</button>}
  </div>
}

/** 화면에 적힌 값 하나. 누르면 그 자리에서 적습니다. */
export function TagValue({ label, number, disabled, className = '' }: { label: string; number: TagNumber; disabled?: boolean; className?: string }): React.JSX.Element {
  const [typing, setTyping] = useState(false)
  const back = useRef(false)
  const button = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (typing || !back.current) return
    back.current = false
    button.current?.focus({ preventScroll: true })
  }, [typing])
  return typing && !disabled
    ? <TagInput label={`${label}${number.unit ? ` ${number.unit}` : ''}`} number={number} done={(focus) => { back.current = focus; setTyping(false) }} />
    : <button ref={button} type="button" className={`tag-value ${className}`} aria-label={`${label} 직접 적기`} aria-disabled={disabled || undefined}
      title={number.max === Infinity ? undefined : `${number.min}–${number.max}${number.unit ?? ''}`} onClick={() => { if (!disabled) setTyping(true) }}>{number.value}{number.unit}</button>
}

/** Enter와 자리 옮기기는 저장, Esc는 그대로. 적던 중에 화면을 떠나거나 앱을 닫아도 저장합니다. 범위를 넘은 값은 끝값이 됩니다. */
export function TagInput({ label, number, done }: {
  label: string; number: TagNumber; done: (back: boolean) => void
}): React.JSX.Element {
  const { value, min, max, step = 1 } = number
  const ended = useRef(false)
  const typed = useRef<string | null>(null)
  const now = useRef(number)
  now.current = number
  const kept = useRef<string | null>(null)
  const keep = (text: string | null): void => {
    if (text === kept.current) return
    kept.current = text
    const { value, min, max, save } = now.current
    const wanted = Number(text)
    if (!text?.trim() || !Number.isFinite(wanted)) return
    const next = Math.max(min, Math.min(max, wanted))
    if (wanted !== value && next !== value) save(next)
  }
  useLayoutEffect(() => {
    const leave = (): void => {
      if (!ended.current && typed.current !== null) keep(typed.current)
    }
    const forget = saveBeforeClose(leave)
    return () => { forget(); leave() }
  }, [])
  const end = (text: string | null, back: boolean): void => {
    if (ended.current) return
    ended.current = true
    keep(text)
    done(back)
  }
  return <input type="number" className="input input-sm" aria-label={label} autoFocus defaultValue={value} min={min} max={max} step={step}
    onChange={(event) => { typed.current = event.currentTarget.value }}
    onFocus={(event) => event.currentTarget.select()} onBlur={(event) => end(event.currentTarget.value, false)}
    onKeyDown={(event) => {
      event.stopPropagation()
      if (event.key !== 'Enter' && event.key !== 'Escape') return
      event.preventDefault()
      end(event.key === 'Enter' ? event.currentTarget.value : null, true)
    }} />
}
