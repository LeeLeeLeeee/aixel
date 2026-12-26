import { SKETCH } from '../../../shared/motionSketch'

/** One cell of an 8-cut sketch, cut out of its sheet by the screen only. */
export function SketchCell({ sheet, index, filled }: { sheet: string; index: number; filled?: boolean }): React.JSX.Element {
  const [column, row] = [index % SKETCH.columns, Math.floor(index / SKETCH.columns)]
  return <span className="sk-cell" role="img" aria-label={`시안 ${index + 1}번`} data-filled={filled || undefined} style={{
    backgroundImage: `url(${sheet})`, backgroundSize: `${SKETCH.columns * 100}% ${SKETCH.rows * 100}%`,
    backgroundPosition: `${100 * column / (SKETCH.columns - 1)}% ${100 * row / (SKETCH.rows - 1)}%`
  }} />
}
