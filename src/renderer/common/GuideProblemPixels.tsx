import type { GuideProblem } from '../../shared/partGuides'

export function GuideProblemPixels({ cells, transform }: {
  cells: readonly GuideProblem['cells'][number][]
  transform?: string
}): React.JSX.Element | null {
  if (cells.length === 0) return null
  return <path className="pose-guide-cells" transform={transform}
    d={cells.map(([x, y]) => `M ${x - 0.5} ${y - 0.5} h 1 v 1 h -1 Z`).join(' ')}
    fill="#ff724d" fillOpacity={0.65} stroke="#23131c" strokeWidth={1} vectorEffect="non-scaling-stroke" />
}
