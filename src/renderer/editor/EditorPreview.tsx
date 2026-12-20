import { canvasWords } from '../stage/words'
import { useEffect, useMemo, useState } from 'react'
import { IconButton } from '../common/IconButton'
import { cleanCellSpans } from '../../shared/runs'
import { useDiffCells } from '../common/images'
import { Slider, MarkBox, type Mark, type CompareMode } from '../stage/Picture'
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

export function useEditorComparison(view: EditorView | null, cells: (string | null)[], target: PreviewTarget | null, canMark: boolean) {
  const [on, setOn] = useState(false)
  const width = view?.width
  const height = view?.height
  const active = !!target
  const current = useMemo(() => active && width && height ? cellsCanvas(width, height, cells).toDataURL() : null, [active, width, height, cells])
  const picture = useMemo(() => target ? target.src ?? cellsCanvas(target.width, target.height, target.cells!).toDataURL() : null,
    [target?.src, target?.width, target?.height, target?.cells])
  const diff = useDiffCells(canMark ? current : null, canMark ? picture : null)
  useEffect(() => setOn(false), [current, picture, view?.frameId])
  const marks = useMemo<Mark[]>(() => on && diff?.length ? [{
    key: 'changed-cells', cell: { x: 0, y: 0 }, label: null, strong: true, spans: cleanCellSpans(diff), outline: true
  }] : [], [on, diff])
  return {
    images: current && picture ? { current, picture, marks } : null,
    diff: diff ? { count: diff.length, on, toggle: () => setOn(!on) } : undefined
  }
}

export function EditorComparison({ view, current, picture, marks, target, mode, opacity }: {
  view: EditorView; current: string; picture: string; marks: Mark[]; target: PreviewTarget; mode: CompareMode; opacity: number
}): React.JSX.Element {
  const { width, height } = target
  const name = `${view.assetName} · ${view.width} × ${view.height}`
  const other = `${target.name} · ${target.width} × ${target.height}`
  const heightDifference = view.height - height
  const overlayOffsets = {
    '--ed-current-top': `${Math.max(0, -heightDifference / 2)}px`,
    '--ed-target-top': `${Math.max(0, heightDifference / 2)}px`
  } as React.CSSProperties
  return <div className="ed-ws-comparison" aria-label="그림 견주기" style={overlayOffsets}>
    {mode === 'split' ? <div className="pic pic-dark pic-split ed-ws-comparison-split">
      {[
        { src: current, label: name, width: view.width, height: view.height },
        { src: picture, label: other, width, height }
      ].map(({ src, label, width, height }, side) => <div className="pic-half" key={side}>
        <div className="ed-ws-comparison-scroll" role="region" aria-label={label} tabIndex={0}>
          <div className="pic-frame" style={{ width, height }}>
            <img className="px" src={src} width={width} height={height} alt="" draggable={false} />
            {marks.map((mark) => <MarkBox key={mark.key} mark={mark} size={{ width, height }} scale={1} />)}
          </div>
        </div>
        <span className="pic-tag pic-tag-left">{label}</span>
      </div>)}
    </div>
      : <Slider before={current} after={picture} beforeLabel={name} afterLabel={other} marks={marks} marksAboveCompare backdrop="dark"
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

export function usePictureSize(src: string | null | undefined): { width: number; height: number } | undefined {
  const [size, setSize] = useState<{ src: string; width: number; height: number }>()
  useEffect(() => {
    if (!src) return
    const picture = new Image()
    picture.onload = () => setSize({ src, width: picture.naturalWidth, height: picture.naturalHeight })
    picture.src = src
    return () => { picture.onload = null }
  }, [src])
  return size?.src === src ? size : undefined
}

export function GamePreview({ view, cells, playing, onPlay }: {
  view: EditorView; cells: (string | null)[]; playing: boolean; onPlay?: () => void
}): React.JSX.Element {
  const src = useMemo(() => cellsCanvas(view.width, view.height, cells).toDataURL(), [view.width, view.height, cells])
  return <PictureAtGameSize src={src} width={view.width} height={view.height} playing={playing} onPlay={onPlay} />
}

export function PictureAtGameSize({ src, width, height, playing, onPlay }: {
  src: string; width: number; height: number; playing?: boolean; onPlay?: () => void
}): React.JSX.Element {
  const [folded, setFolded] = useState(false)
  return <aside className="ed-ws-preview" aria-label={canvasWords.game}>
    <header>{canvasWords.game}
      <button className="ws-btn" type="button" disabled={!onPlay} onClick={onPlay}>{playing ? '멈춤' : '재생'}</button>
      <IconButton icon={folded ? 'down' : 'up'} label={folded ? '미리 보기 펼치기' : '미리 보기 접기'}
        tip="above" onClick={() => setFolded(!folded)} />
    </header>
    {!folded && <div className="ed-ws-game-scales">
      {[1, 2].map((scale) => <figure key={scale}>
        <div style={{ width: Math.max(75, Math.min(156, width * scale)), height: Math.max(72, Math.min(156, height * scale)) }}><img className="px" src={src} width={width * scale} height={height * scale} alt="" /></div>
        <figcaption>{scale}배</figcaption>
      </figure>)}
    </div>}
  </aside>
}
