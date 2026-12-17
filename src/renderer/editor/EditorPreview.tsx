import { useMemo, useState } from 'react'
import { IconButton } from '../common/IconButton'
import { SideBySide, Slider, type CompareMode } from '../stage/Picture'
import type { EditorView } from '../../shared/editor'
import { OneXPreview } from './Panels'
import { cellsCanvas } from './paint'

type PreviewTarget = { name: string; width: number; height: number } &
  ({ src: string; cells?: never } | { src?: never; cells: (string | null)[] })

export function EditorOpacity({ label, value, onChange, disabled = false }: {
  label: string; value: number; onChange: (value: number) => void; disabled?: boolean
}): React.JSX.Element {
  return <label className="ed-ws-opacity">
    {label}
    <input type="range" disabled={disabled} aria-label={label} min={0} max={100} value={value}
      onChange={(event) => onChange(Number(event.currentTarget.value))} />
    <output>{value}%</output>
  </label>
}

export function PreviewModes({ mode, setMode, opacity, setOpacity }: {
  mode: CompareMode; setMode: (mode: CompareMode) => void; opacity: number; setOpacity: (opacity: number) => void
}): React.JSX.Element {
  return <>
    <div className="wa-seg ed-ws-compare-modes" role="group" aria-label="견주기 방식">
      {([['wipe', '밀어 보기'], ['overlay', '겹쳐 보기'], ['split', '나란히']] as const).map(([id, label]) =>
        <button key={id} type="button" aria-pressed={mode === id} onClick={() => setMode(id)}>{label}</button>)}
    </div>
    <EditorOpacity label="투명도" value={opacity} onChange={setOpacity} disabled={mode !== 'overlay'} />
  </>
}

export function EditorComparison({ view, cells, target, mode, opacity }: {
  view: EditorView; cells: (string | null)[]; target: PreviewTarget; mode: CompareMode; opacity: number
}): React.JSX.Element {
  const current = useMemo(() => cellsCanvas(view.width, view.height, cells).toDataURL(), [view.width, view.height, cells])
  const { src, width, height, cells: targetCells } = target
  const picture = useMemo(() => src ?? cellsCanvas(width, height, targetCells!).toDataURL(), [src, width, height, targetCells])
  const name = `${view.assetName} · ${view.width} × ${view.height}`
  const other = `${target.name} · ${target.width} × ${target.height}`
  return <div className="ed-ws-comparison" aria-label="그림 견주기">
    {mode === 'split' ? <SideBySide left={current} right={picture} leftLabel={name} rightLabel={other}
      leftMarks={[]} rightMarks={[]} backdrop="dark" caption={null} oneToOne />
      : <Slider before={current} after={picture} beforeLabel={name} afterLabel={other} marks={[]} backdrop="dark"
        opacity={mode === 'overlay' ? opacity : undefined} oneToOne />}
  </div>
}

export function FloatingPreview({ view, cells }: { view: EditorView; cells: (string | null)[] }): React.JSX.Element {
  const [folded, setFolded] = useState(false)
  return <aside className="ed-ws-preview" aria-label="1배 미리 보기">
    <header>1배 미리 보기 <IconButton icon={folded ? 'down' : 'up'} label={folded ? '미리 보기 펼치기' : '미리 보기 접기'}
      tip="above" onClick={() => setFolded(!folded)} /></header>
    {folded ? null : <OneXPreview view={view} cells={cells} />}
  </aside>
}
