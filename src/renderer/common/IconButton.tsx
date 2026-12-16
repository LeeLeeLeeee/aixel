import { forwardRef, useCallback, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ICONS, type IconName } from './iconPaths'
import './iconButton.css'

export type { IconName } from './iconPaths'

/** A 24-box line icon in the text colour (W82 캔버스 세트). */
export function Icon({ name, size = 20 }: { name: IconName; size?: number }): React.JSX.Element {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}
    strokeLinecap="round" strokeLinejoin="round" className="ic" dangerouslySetInnerHTML={{ __html: ICONS[name] }} />
}

/** Where the tip opens: beside the left tool column, or under/over a bar. */
export type TipSide = 'right' | 'below' | 'above'

/**
 * The tip's words: 「이름 키」, then 「· 켜짐」 for a switch or 「· 지금 도구」 for the picked tool, so the state is in words and
 * not only in the button's colour. The name is also the button's accessible name.
 */
export function tipText(label: string, keyHint?: string, toggle?: boolean, pressed?: boolean): string {
  const state = toggle !== undefined ? (toggle ? '켜짐' : '꺼짐') : pressed ? '지금 도구' : null
  return [label + (keyHint ? ` ${keyHint}` : ''), state].filter(Boolean).join(' · ')
}

const MOUSE_DELAY = 400

/**
 * 마우스(0.4초 뒤)와 키보드 초점(바로)에 같은 글. Esc closes it and a press hides it. The tip is drawn in a layer over the
 * window, so a column that scrolls or clips never cuts it.
 */
export function useTip(text: string, side: TipSide, note?: string | null) {
  const anchor = useRef<HTMLElement | null>(null)
  const [at, setAt] = useState<{ x: number; y: number; side: TipSide } | null>(null)
  const timer = useRef<number | null>(null)
  const id = useId()
  const clear = (): void => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
  }
  const show = useCallback((): void => {
    const box = anchor.current?.getBoundingClientRect()
    if (!box) return
    const flip = side === 'below' && box.bottom + 40 > window.innerHeight ? 'above' : side === 'above' && box.top < 40 ? 'below' : side
    setAt(flip === 'right' ? { x: box.right + 8, y: box.top + box.height / 2, side: flip }
      : { x: Math.min(Math.max(box.left + box.width / 2, 148), window.innerWidth - 148), y: flip === 'below' ? box.bottom + 6 : box.top - 6, side: flip })
  }, [side])
  const hide = (): void => {
    clear()
    setAt(null)
  }
  useEffect(() => {
    if (!at) return
    const key = (event: KeyboardEvent): void => { if (event.key === 'Escape') setAt(null) }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [at])
  useEffect(() => clear, [])
  const handlers = {
    onPointerEnter: (): void => {
      clear()
      timer.current = window.setTimeout(show, MOUSE_DELAY)
    },
    onPointerLeave: hide,
    onPointerDown: hide,
    onFocus: (event: React.FocusEvent<HTMLElement>): void => {
      if (event.target.matches(':focus-visible')) show()
    },
    onBlur: hide
  }
  const tip = at ? createPortal(
    <div role="tooltip" id={id} className={`ic-tip ic-tip-${at.side}`} style={{ left: at.x, top: at.y }}>
      <span>{text}</span>{note ? <span className="ic-tip-note">{note}</span> : null}
    </div>, document.body) : null
  return { anchor, handlers, tip, describedBy: at ? id : undefined }
}

export interface IconButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  icon: IconName
  /** The name: the accessible name and the tip's first words. */
  label: string
  keyHint?: string
  /** A switch: aria-pressed and 「· 켜짐 / 꺼짐」 at the tip's end. */
  toggle?: boolean
  /** A picked tool: aria-pressed without on/off words. */
  pressed?: boolean
  /** Set: the button stays in its place, off; the reason is the tip's second line. */
  disabledWhy?: string | null
  /** 툴팁 둘째 줄(회색): what the tool does, when the name alone does not say it. */
  note?: string | null
  tip?: TipSide
  /** 모서리 삼각형: the button holds a folded group. */
  folded?: boolean
  size?: number
}

/**
 * 아이콘 단추 36 × 36. 상태·막힌 이유·다음 행동은 글자로 두고, 도구와 보기 켜기만 이 단추로. An off button is
 * aria-disabled, not disabled: it keeps its Tab stop, so the keyboard reaches its reason as the mouse does; a press does nothing.
 */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon, label, keyHint, toggle, pressed, disabledWhy, note, tip = 'below', folded, size = 20, className, disabled, onClick, ...rest }, ref
) {
  const off = disabled || !!disabledWhy
  const { anchor, handlers, tip: tipNode, describedBy } = useTip(tipText(label, keyHint, toggle, pressed), tip, disabledWhy || note)
  return (
    <span className="ic-wrap" ref={(node) => { anchor.current = node }} onPointerEnter={handlers.onPointerEnter}
      onPointerLeave={handlers.onPointerLeave} onPointerDown={handlers.onPointerDown}>
      <button ref={ref} type="button" {...rest} className={['ic-btn', folded ? 'ic-folded' : '', className].filter(Boolean).join(' ')}
        aria-label={label} aria-pressed={toggle ?? pressed} aria-describedby={describedBy}
        aria-keyshortcuts={keyHint && /^[A-Z0-9#]$/.test(keyHint) ? keyHint : undefined}
        aria-disabled={off || undefined} onFocus={handlers.onFocus} onBlur={handlers.onBlur}
        onClick={(event) => { if (!off) onClick?.(event) }}>
        <Icon name={icon} size={size} />
      </button>
      {tipNode}
    </span>
  )
})
