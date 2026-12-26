import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react'
import { IconButton } from '../../common/IconButton'
import './picturePicks.css'

/** Something the person picks on the picture itself (a body part; a layer has the same shape). */
export interface PictureItem {
  id: string
  name: string
  /** Canvas-sized; null where it has nothing. */
  cells: readonly (string | null)[]
  /** Why it cannot be pressed on the picture (가려짐, 비어 있음); null when it can. */
  unseen: string | null
}

type Box = { left: number; right: number; top: number; bottom: number }

function boxOf(cells: readonly (string | null)[], width: number): Box | null {
  let box: Box | null = null
  cells.forEach((cell, i) => {
    if (cell === null) return
    const x = i % width, y = Math.floor(i / width)
    box = box ? { left: Math.min(box.left, x), right: Math.max(box.right, x), top: Math.min(box.top, y), bottom: y } : { left: x, right: x, top: y, bottom: y }
  })
  return box
}

const within = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value))

/** The name under the pointer, the picked item's card beside it, and a list of the items the picture cannot show. */
export function PicturePicks({ area, width, zoom, flip, items, picked, pointed, kind, onPick, onPoint, children }: {
  area: RefObject<HTMLDivElement | null>
  width: number
  zoom: number
  flip: boolean
  items: PictureItem[]
  /** Null: the card is about the whole picture. */
  picked: string | null
  pointed: string | null
  /** What one item is called (부위). */
  kind: string
  onPick: (id: string) => void
  onPoint: (id: string | null) => void
  children: ReactNode
}): React.JSX.Element {
  const card = useRef<HTMLElement>(null)
  const name = useRef<HTMLSpanElement>(null)
  const list = useRef<HTMLDetailsElement>(null)
  const boxes = useMemo(() => new Map(items.map(({ id, cells }) => [id, boxOf(cells, width)])), [items, width])
  /** The drawn columns of each row, so the card keeps off the picture but stays near the item. */
  const drawn = useMemo(() => {
    const rows = new Map<number, { left: number; right: number }>()
    for (const { cells } of items) cells.forEach((cell, i) => {
      if (cell === null) return
      const x = i % width, y = Math.floor(i / width), row = rows.get(y)
      rows.set(y, row ? { left: Math.min(row.left, x), right: Math.max(row.right, x) } : { left: x, right: x })
    })
    return rows
  }, [items, width])
  const item = items.find(({ id }) => id === picked) ?? null
  const hovered = items.find(({ id }) => id === pointed) ?? null
  const unseen = items.filter((one) => one.unseen)

  useLayoutEffect(() => {
    const box = area.current
    if (!box) return
    const place = (): void => {
      const picture = box.querySelector('.ed-hit')?.getBoundingClientRect()
      if (!picture) return
      const outer = box.getBoundingClientRect()
      const x = (column: number): number => picture.left - outer.left + (flip ? width - column : column) * zoom
      const y = (row: number): number => picture.top - outer.top + row * zoom
      /** Left and right on the screen, whichever way the picture faces. */
      const across = (part: { left: number; right: number }): [number, number] => {
        const a = x(part.left), b = x(part.right + 1)
        return [Math.min(a, b), Math.max(a, b)]
      }
      const all = [...drawn.values()]
      const whole = all.length ? across({ left: Math.min(...all.map((r) => r.left)), right: Math.max(...all.map((r) => r.right)) }) : [x(0), x(width)]
      if (card.current) {
        const { offsetWidth: w, offsetHeight: h } = card.current
        const target = item && boxes.get(item.id)
        const [left, right] = target ? across(target) : whole
        const middle = target ? y((target.top + target.bottom + 1) / 2) : box.clientHeight / 2
        const top = within(middle - h / 2, 8, box.clientHeight - h - 8)
        const beside = [...drawn].filter(([row]) => y(row + 1) > top - 8 && y(row) < top + h + 8).map(([, row]) => across(row))
        const preview = box.querySelector('.ed-ws-preview')?.getBoundingClientRect()
        const end = (preview ? preview.left - outer.left : box.clientWidth) - w - 8
        const after = Math.max(right, ...beside.map(([, edge]) => edge)) + 16
        const before = Math.min(left, ...beside.map(([edge]) => edge)) - 16 - w
        const toRight = (left + right) / 2 >= (whole[0] + whole[1]) / 2
        const at = toRight ? (after <= end || before < 8 ? after : before) : (before >= 8 || after > end ? before : after)
        card.current.style.left = `${within(at, 8, Math.max(8, end))}px`
        card.current.style.top = `${top}px`
      }
      const over = hovered && boxes.get(hovered.id)
      if (name.current && over) {
        const [left, right] = across(over)
        name.current.style.left = `${within((left + right - name.current.offsetWidth) / 2, 4, box.clientWidth - name.current.offsetWidth - 4)}px`
        name.current.style.top = `${within(y(over.top) - name.current.offsetHeight - 4, 4, box.clientHeight)}px`
      }
    }
    place()
    const sizes = new ResizeObserver(place)
    sizes.observe(box)
    if (card.current) sizes.observe(card.current)
    box.addEventListener('scroll', place, true)
    return () => {
      sizes.disconnect()
      box.removeEventListener('scroll', place, true)
    }
  })
  useEffect(() => {
    const away = (event: PointerEvent): void => {
      if (event.target instanceof Node && !list.current?.contains(event.target)) list.current?.removeAttribute('open')
    }
    window.addEventListener('pointerdown', away)
    return () => window.removeEventListener('pointerdown', away)
  }, [])

  const step = (by: 1 | -1): void => {
    const at = items.findIndex(({ id }) => id === picked)
    onPick(items[(at + by + items.length) % items.length].id)
  }
  return <>
    {hovered ? <span ref={name} className="pp-name" aria-hidden="true">{hovered.name}</span> : null}
    <section ref={card} className="pp-card" aria-label={`고른 ${kind}`}>
      {item ? <header>
        <IconButton icon="chev_l" label={`이전 ${kind}`} tip="above" onClick={() => step(-1)} />
        <strong>{item.name}</strong>{item.unseen ? <span>{item.unseen}</span> : null}
        <IconButton icon="chev_r" label={`다음 ${kind}`} tip="above" onClick={() => step(1)} />
      </header> : null}
      {children}
    </section>
    {unseen.length ? <details ref={list} className="pp-unseen" onKeyDown={(event) => {
      if (event.key !== 'Escape') return
      event.currentTarget.removeAttribute('open')
      event.currentTarget.querySelector('summary')?.focus()
    }}>
      <summary className="ws-btn">가려진 {kind} {unseen.length} ▾</summary>
      <div role="group" aria-label={`가려진 ${kind}`}>
        {unseen.map(({ id, name: label, unseen: why }) => <button key={id} type="button" className="ws-btn" aria-pressed={id === picked}
          onPointerEnter={() => onPoint(id)} onPointerLeave={() => onPoint(null)} onClick={() => {
            onPoint(null)
            onPick(id)
            list.current?.removeAttribute('open')
          }}>{label} · {why}</button>)}
      </div>
    </details> : null}
  </>
}
