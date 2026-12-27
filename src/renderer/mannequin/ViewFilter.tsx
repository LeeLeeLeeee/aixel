import { wordJosa } from '../../shared/korean'
import type { AssetViewpoint } from '../../shared/mannequin'
import type { MannequinLibraryItem } from '../../shared/mannequinLibrary'
import { VIEW_LABELS } from '../library/direct/viewpoint'
import './motionBoard.css'

const views: AssetViewpoint[] = ['side', 'quarter', 'top-down']
export type ViewChoice = 'all' | AssetViewpoint | 'none'
const labels = { all: '전체', ...VIEW_LABELS, none: '시점 안 정함' }
type Row = { viewpoints: readonly AssetViewpoint[] }

export function viewWords(points: readonly AssetViewpoint[]): string {
  if (!points.length) return labels.none
  return points.length === views.length ? '세 시점' : points.map(v => labels[v]).join('·')
}

export function inView({ viewpoints }: Row, choice: ViewChoice): boolean {
  if (choice === 'all') return true
  return choice === 'none' ? !viewpoints.length : viewpoints.includes(choice)
}

export function ViewFilter({ rows, choice, onPick }: {
  rows: readonly Row[]; choice: ViewChoice; onPick: (choice: ViewChoice) => void
}): React.JSX.Element {
  const choices: ViewChoice[] = ['all', ...views, 'none']
  return <div className="mb-views" role="group" aria-label="시점으로 보기">
    {choices.map(key => {
      const count = rows.filter(row => inView(row, key)).length
      if (key === 'none' && !count) return null
      return <button key={key} type="button" className="filter-chip" aria-pressed={choice === key} onClick={() => onPick(key)}>{labels[key]} <b>{count}</b></button>
    })}
  </div>
}

export function ViewSet({ item, busy, onChange }: {
  item: MannequinLibraryItem; busy: boolean; onChange: (next: AssetViewpoint[]) => void
}): React.JSX.Element {
  const suggestions = item.usedBy?.flatMap(({ name, camera }) => camera ? [`${name}(${labels[camera]})${wordJosa(name, '이', '가')} 씀`] : [])
  return <span className="mb-viewset" role="group" aria-label="맞는 시점"><span>맞는 시점</span>
    {views.map(v => <button key={v} type="button" className="btn" disabled={busy} aria-pressed={item.viewpoints.includes(v)}
      onClick={() => onChange(views.filter(point => item.viewpoints.includes(point) !== (point === v)))}>{labels[v]}</button>)}
    {!item.viewpoints.length && suggestions?.length ? <small>{suggestions.join(' · ')}</small> : null}
  </span>
}
