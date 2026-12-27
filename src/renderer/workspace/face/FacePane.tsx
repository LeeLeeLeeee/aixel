import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { FaceEye, FaceLine, FaceMotionView, FacePart, FaceValues } from '../../../shared/face'
import { faceCurve, isShut, jawLine, type FaceSize } from '../../../shared/faceShape'

/** Left, top, right, bottom in cells. */
export type FaceBox = [number, number, number, number]

/** What moves on a face over all these poses, with `around` cells about it. `withEars` false: they may be cut off. */
export function faceBox(size: FaceSize, poses: FaceValues[], around = 6, withEars = true): FaceBox {
  const points = poses.flatMap(({ eyes, mouth, ears, chin, cheeks }) => [chin, ...mouth.flat(), ...(withEars ? ears.flat() : []),
    ...eyes.flatMap(({ upper, lower, brow }) => [...upper, ...lower, ...brow]), ...cheeks.flatMap(([x, y, rx, ry]) => [[x - rx, y - ry], [x + rx, y + ry]])])
  if (!points.length) return [0, 0, size.width, size.height]
  const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)]
  return [Math.max(0, Math.min(...xs) - around), Math.max(0, Math.min(...ys) - around), Math.min(size.width, Math.max(...xs) + around), Math.min(size.height, Math.max(...ys) + around)]
}

/** The size of a place on the screen, null until it is there. */
export function useRoom<T extends HTMLElement>(): [React.RefObject<T | null>, { w: number; h: number } | null] {
  const place = useRef<T>(null)
  const [room, setRoom] = useState<{ w: number; h: number } | null>(null)
  useLayoutEffect(() => {
    const node = place.current!
    const read = (): void => setRoom({ w: node.clientWidth, h: node.clientHeight })
    read()
    const observer = new ResizeObserver(read)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return [place, room]
}

/** One picture as large as its place allows (or `most`), whole screen pixels a cell, with `box` in the middle. */
export function FacePane({ size, box = [0, 0, size.width, size.height], most = Infinity, children, ...props }: {
  size: FaceSize
  box?: FaceBox
  most?: number
  children: (scale: number) => ReactNode
} & Omit<React.ComponentPropsWithoutRef<'div'>, 'children'>): React.JSX.Element {
  const [place, room] = useRoom<HTMLDivElement>()
  const step = 1 / window.devicePixelRatio
  const [left, top, right, bottom] = box
  const fit = room ? Math.min(most, room.w / (right - left), room.h / (bottom - top)) : 1
  /** Too small a place for a whole screen pixel a cell shows the box shrunk. */
  const scale = fit < step ? fit : Math.floor(fit / step) * step
  /** The box in the middle, but no empty side while the picture has more to show there. */
  const put = (space: number, middle: number, cells: number): number => {
    const whole = cells * scale
    return Math.round(whole <= space ? (space - whole) / 2 : Math.min(0, Math.max(space - whole, space / 2 - middle * scale)))
  }
  return <div {...props} ref={place} className={`fw-pane ${props.className ?? ''}`}>
    {room && <div className="fw-picture" style={{ left: put(room.w, (left + right) / 2, size.width), top: put(room.h, (top + bottom) / 2, size.height), width: size.width * scale, height: size.height * scale }}>
      {children(scale)}
    </div>}
  </div>
}

const path = (line: FaceLine): string => 'M' + faceCurve(line).map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')

/** The model's lines. `part`: that part alone. */
export function FaceLines({ size, values, part, tone }: { size: FaceSize; values: FaceValues; part?: FacePart | null; tone?: 'before' | 'now' }): React.JSX.Element {
  const on = (...parts: FacePart[]): boolean => !part || part === 'head' || parts.includes(part)
  const eye = (one: FaceEye, i: number): ReactNode => {
    const { upper, lower, iris: [x, y, rx, ry] } = one
    return <g key={i}><path data-line="eye" d={path(upper)} />
      {!isShut(one) && <><path data-line="eye" d={path(lower)} /><ellipse data-line="iris" cx={x} cy={y} rx={rx} ry={ry} /></>}</g>
  }
  return <svg className="fw-lines" data-tone={tone} viewBox={`0 0 ${size.width} ${size.height}`} aria-hidden="true">
    {on('eye_l', 'eye_r') && values.eyes.map(eye)}
    {values.eyes.map(({ brow }, i) => on(i ? 'brow_r' : 'brow_l') && <path key={`b${i}`} data-line="brow" d={path(brow)} />)}
    {on('mouth') && values.mouth.map((line, i) => <path key={`m${i}`} data-line="mouth" d={path(line)} />)}
    {values.ears.map((ear, i) => on(i ? 'ear_r' : 'ear_l') && <path key={`e${i}`} data-line="ear" d={path(ear)} />)}
    {([0, 1] as const).map((i) => (part ? on(i ? 'cheek_r' : 'cheek_l') : values.puff[i] > 0) && <path key={`c${i}`} data-line="cheek" d={path(jawLine(values, i))} />)}
  </svg>
}

/** A cut's picture; one that waits shows its lines over the last picture there was. */
export function CutPicture({ size, motion, cut, dim }: { size: FaceSize; motion: FaceMotionView; cut: string; dim: string }): React.JSX.Element {
  const drawn = motion.pictures[cut]
  if (drawn) return <img className="fw-px" src={drawn} alt="" draggable={false} />
  return <><img className="fw-px" data-dim="true" src={dim} alt="" draggable={false} /><FaceLines size={size} values={motion.values[cut]} /></>
}
