import { createContext, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { applyVariantColors, colorGroupName, colorGroups, colorPatch, matchColorGroup, pictureColorGroups, rgbaColor, sortVariantShades, type ColorVariantEdits, type ColorVariantSheet, type ColorVariantView, type VariantPalette } from '../../shared/colorVariant'
import './colorVariant.css'

import type { WorkspaceCommand } from '../workspace/contract'

export const ColorVariantTaskContext = createContext<WorkspaceCommand | null>(null)

type Target = { root: string; assetId: string }
type Drag = { palette: number } | { color: string }
type Change = { edits: ColorVariantEdits; groups: string[][]; selectedPalette?: VariantPalette }
const EMPTY: ColorVariantEdits = { colors: {}, kept: {} }
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

function Swatches({ colors }: { colors: string[] }) {
  return <span className="variant-swatches" aria-hidden="true">{colors.map(color => <i key={color} style={{ background: color }} />)}</span>
}

function readPicture(png: string): Promise<ImageData> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onerror = () => reject(new Error('그림을 읽지 못했습니다.'))
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = img.width
      canvas.height = img.height
      const ctx = canvas.getContext('2d')
      if (!ctx) { reject(new Error('그림을 읽지 못했습니다.')); return }
      ctx.drawImage(img, 0, 0)
      resolve(ctx.getImageData(0, 0, img.width, img.height))
    }
    img.src = png
  })
}

type Bounds = { x: number; y: number; width: number; height: number }

/** Keep the same framing on both sides and in every cut. */
function artBounds(sheet: ColorVariantSheet, picture: ImageData): Bounds {
  let left = sheet.width, top = sheet.height, right = -1, bottom = -1
  for (let y = 0; y < sheet.height; y++) {
    for (let x = 0; x < picture.width; x++) {
      if (!picture.data[(y * picture.width + x) * 4 + 3]) continue
      const column = x % sheet.width
      left = Math.min(left, column)
      right = Math.max(right, column)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
    }
  }
  if (right < 0) return { x: 0, y: 0, width: sheet.width, height: sheet.height }
  left = Math.max(0, left - 3)
  top = Math.max(0, top - 3)
  right = Math.min(sheet.width - 1, right + 3)
  bottom = Math.min(sheet.height - 1, bottom + 3)
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

function CutCanvas({ sheet, image, cut, source, highlighted, bounds, ...props }: ComponentProps<'canvas'> & {
  sheet: ColorVariantSheet; image: ImageData; cut: number; source?: ImageData; highlighted?: string[]; bounds?: Bounds
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const { x: offsetX, y: offsetY, width, height } = bounds ?? { x: 0, y: 0, width: sheet.width, height: sheet.height }
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!ctx) return
    const left = cut * sheet.width + offsetX
    ctx.putImageData(image, -left, -offsetY, left, offsetY, width, height)
    if (!source || !highlighted?.length) return
    const colors = new Set(highlighted)
    ctx.fillStyle = '#fff9'
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const pixel = ((y + offsetY) * source.width + left + x) * 4
        if (source.data[pixel + 3] && colors.has(rgbaColor(source.data, pixel))) ctx.fillRect(x, y, 1, 1)
      }
    }
  }, [image, sheet, cut, source, highlighted, offsetX, offsetY, width, height])
  return <canvas {...props} ref={canvas} width={width} height={height} />
}

function useCut(sheet: ColorVariantSheet, playing: boolean) {
  const [cut, setCut] = useState(0)
  useEffect(() => {
    if (!playing || sheet.durations.length < 2) return
    const timer = window.setTimeout(() => setCut((cut + 1) % sheet.durations.length), sheet.durations[cut])
    return () => window.clearTimeout(timer)
  }, [sheet, playing, cut])
  return [cut, setCut] as const
}

function MotionPreview({ sheet, image, selected, onClick }: {
  sheet: ColorVariantSheet; image: ImageData; selected: boolean; onClick: () => void
}) {
  const [cut] = useCut(sheet, true)
  return <button type="button" className="btn variant-motion" aria-pressed={selected} onClick={onClick}>
    <CutCanvas sheet={sheet} image={image} cut={cut} />{sheet.name}
  </button>
}

function Compare({ sheet, source, image, groups, hover, onHover, dragging, onDrop, onPatch }: {
  sheet: ColorVariantSheet; source: ImageData; image: ImageData; groups: string[][]; hover: number | null;
  onHover: (group: number | null) => void; dragging: boolean; onDrop: (group: number) => void;
  onPatch: (x: number, y: number) => void
}) {
  const pane = useRef<HTMLDivElement>(null)
  const bounds = useMemo(() => artBounds(sheet, source), [sheet, source])
  const [zoom, setZoom] = useState(1)
  const [playing, setPlaying] = useState(true)
  const [cut, setCut] = useCut(sheet, playing && hover === null && !dragging)
  useEffect(() => {
    if (!pane.current) return
    const observer = new ResizeObserver(([entry]) => {
      setZoom(Math.max(1, Math.floor(Math.min(entry.contentRect.width / bounds.width, entry.contentRect.height / bounds.height))))
    })
    observer.observe(pane.current)
    return () => observer.disconnect()
  }, [bounds])
  function coords(event: { currentTarget: HTMLCanvasElement; clientX: number; clientY: number }) {
    const rect = event.currentTarget.getBoundingClientRect()
    return {
      x: Math.floor((event.clientX - rect.left) * bounds.width / rect.width) + bounds.x + cut * sheet.width,
      y: Math.floor((event.clientY - rect.top) * bounds.height / rect.height) + bounds.y,
    }
  }
  function groupAt(event: Parameters<typeof coords>[0]) {
    const { x, y } = coords(event)
    const pixel = (y * source.width + x) * 4
    if (!source.data[pixel + 3]) return null
    const index = groups.findIndex(group => group.includes(rgbaColor(source.data, pixel)))
    return index < 0 ? null : index
  }
  const style = { width: bounds.width * zoom, height: bounds.height * zoom }
  return <>
    <div className="variant-pair">
      <figure><figcaption>원본</figcaption><div ref={pane} className="variant-picture">
        <CutCanvas sheet={sheet} image={source} cut={cut} bounds={bounds} style={style} aria-label="원본 그림" />
      </div></figure>
      <figure><figcaption>변형</figcaption><div className="variant-picture">
        <CutCanvas sheet={sheet} image={image} cut={cut} bounds={bounds} style={style} aria-label="변형 그림"
          source={source} highlighted={!dragging && hover !== null ? groups[hover] : undefined}
          onPointerMove={event => onHover(groupAt(event))} onPointerLeave={() => onHover(null)}
          onDragLeave={() => onHover(null)}
          onDragOver={event => {
            if (!dragging) return
            const group = groupAt(event)
            onHover(group)
            if (group !== null) event.preventDefault()
          }}
          onDrop={event => {
            const group = groupAt(event)
            if (!dragging || group === null) return
            event.preventDefault()
            onDrop(group)
          }}
          onClick={event => { const { x, y } = coords(event); setPlaying(false); onPatch(x, y) }} />
      </div></figure>
    </div>
    {sheet.durations.length > 1 && <div className="variant-track" aria-label="컷 그림">
      <button type="button" className="btn btn-sm" onClick={() => setPlaying(!playing)}>{playing ? '멈춤' : '재생'}</button>
      {sheet.durations.map((duration, i) => <button type="button" key={i} className="btn variant-cut"
        aria-pressed={i === cut} aria-label={`${i + 1}번 컷 (${duration}ms)`} onClick={() => { setPlaying(false); setCut(i) }}>
        <CutCanvas sheet={sheet} image={image} cut={i} />{i + 1}
      </button>)}
    </div>}
  </>
}

function VariantEditor({ view, pictures, root, assetId, onClose, onMade }: {
  view: ColorVariantView; pictures: ImageData[]; onClose: () => void; onMade: (id: string) => void
} & Target) {
  const [error, setError] = useState('')
  const [choices, setChoices] = useState<VariantPalette[]>(view.savedPalette ? [view.savedPalette] : [])
  useEffect(() => {
    if (!view.canPickPalette) return
    let live = true
    void window.aixelPalettes.list(root).then(result => {
      if (!live) return
      if (!result.ok) return setError(result.error)
      const saved = view.savedPalette
      setChoices(saved ? [saved, ...result.value.filter(p => p.paletteId !== saved.paletteId || p.version !== saved.version)] : result.value)
    })
    return () => { live = false }
  }, [root, view])
  const first = useMemo(() => ({
    selectedPalette: view.savedPalette,
    groups: pictureColorGroups(view.colors, pictures.map(({ data, width, height }, i) =>
      ({ data, width, height, frameWidth: view.sheets[i].width }))),
    edits: view.edits ? { ...view.edits, colors: Object.fromEntries(Object.entries(view.edits.colors)
      .filter(([from, to]) => view.colors.includes(from) && (view.savedPalette?.colors ?? view.palette).includes(to))) } : EMPTY,
  }), [view, pictures])
  const [history, setHistory] = useState<Change[]>([])
  const { edits, groups, selectedPalette } = history.at(-1) ?? first
  const destinations = useMemo(() => colorGroups(selectedPalette?.colors ?? view.palette), [selectedPalette, view])
  const [name, setName] = useState(view.remakeName ?? (view.startName ?? view.name) + ' 2')
  const [selected, setSelected] = useState(0)
  const [chosen, setChosen] = useState<number | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [saving, setSaving] = useState(false)
  const sheet = view.sheets[selected]
  const source = pictures[selected]
  const palette = drag && 'palette' in drag ? destinations[drag.palette] : null
  const preview = useMemo(() => palette && hover !== null ? matchColorGroup(groups[hover], palette) : null, [palette, hover, groups])
  const merged = preview ? new Set(Object.values(preview)).size : null
  const rendered = useMemo(() => view.sheets.map(({ path }, i) => {
    const picture = pictures[i]
    const data = new Uint8ClampedArray(picture.data)
    applyVariantColors(data, preview ? { ...edits.colors, ...preview } : edits.colors, new Set(edits.kept[path]))
    return new ImageData(data, picture.width, picture.height)
  }), [view, pictures, edits, preview])

  function endDrag() {
    setDrag(null)
    setHover(null)
  }
  function choosePalette(next?: VariantPalette) {
    const allowed = next?.colors ?? view.palette
    const colors = Object.fromEntries(Object.entries(edits.colors).filter(([, to]) => allowed.includes(to)))
    setHistory([...history, { edits: { ...edits, colors }, groups, selectedPalette: next }])
    setError(Object.keys(colors).length < Object.keys(edits.colors).length ? '팔레트에 없는 색은 원래 색으로 돌아갔습니다.' : '')
    setChosen(null)
    endDrag()
  }
  function replace(group: number, to: number) {
    setError('')
    setHistory([...history, { groups, selectedPalette, edits: { ...edits, colors: { ...edits.colors, ...matchColorGroup(groups[group], destinations[to]) } } }])
    endDrag()
    setChosen(null)
  }
  function moveColor(color: string, to?: number) {
    const from = groups.findIndex(group => group.includes(color))
    if (from === to || (to === undefined && groups[from].length === 1)) { endDrag(); return }
    const next = groups.map((group, i) => i === from ? group.filter(entry => entry !== color) : i === to ? sortVariantShades([...group, color]) : group)
    if (to === undefined) next.push([color])
    setHistory([...history, { edits, selectedPalette, groups: next.filter(group => group.length) }])
    setChosen(null)
    endDrag()
  }
  function keepPatch(x: number, y: number) {
    const kept = new Set(edits.kept[sheet.path])
    const pixel = y * source.width + x
    if (!source.data[pixel * 4 + 3] || (!kept.has(pixel) && !Object.hasOwn(edits.colors, rgbaColor(source.data, pixel * 4)))) return
    const remove = kept.has(pixel)
    for (const cell of colorPatch(source.data, source.width, x, y, sheet.width)) {
      if (remove) kept.delete(cell)
      else kept.add(cell)
    }
    setHistory([...history, { groups, selectedPalette, edits: { ...edits, kept: { ...edits.kept, [sheet.path]: [...kept] } } }])
  }
  async function save() {
    setSaving(true)
    setError('')
    try {
      const result = await window.aixelExport.colorVariant({ root, assetId }, {
        kind: 'create', snapshot: view.snapshot, name, ...edits, asNew: !!view.startName,
        palette: selectedPalette && { paletteId: selectedPalette.paletteId, version: selectedPalette.version }
      })
      if (!result.ok) { setError(result.error); return }
      if ('assetId' in result) onMade(result.assetId)
    } catch (error) {
      setError(message(error))
    } finally {
      setSaving(false)
    }
  }
  return <>
    <header><h2>{view.remakeName ? view.remakeName + ' 다시 만들기' : (view.startName ?? view.name) + '의 색 변형 만들기'}</h2><button type="button" className="btn" onClick={onClose} disabled={saving}>닫기</button></header>
    <div className="variant-body">
      <aside>
        <p>팔레트 색을 변형 그림이나 왼쪽 색 묶음 위에 끌어 놓으세요.</p>
        {choices.length > 0 && <select className="input" aria-label="변형 팔레트"
          value={selectedPalette ? choices.indexOf(selectedPalette) : -1} onChange={event => choosePalette(choices[Number(event.target.value)])}>
          <option value={-1}>원본 팔레트</option>
          {choices.map((p, i) => <option key={i} value={i}>{p.name} · {p.version}판</option>)}
        </select>}
        <div className="variant-groups">
          <section><h3>그림의 색</h3>{groups.map((group, i) => <div key={group[0]} className="variant-group"
            data-highlight={hover === i} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}
            onDragOver={event => { if (drag) { event.preventDefault(); setHover(i) } }}
            onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setHover(null) }}
            onDrop={event => {
              event.preventDefault()
              if (drag && 'palette' in drag) replace(i, drag.palette)
              else if (drag && 'color' in drag) moveColor(drag.color, i)
            }}>
            <button type="button" className="btn btn-sm" aria-pressed={chosen === i} aria-label={`그림 색 묶음 ${i + 1} · ${colorGroupName(group)}`} onFocus={() => setHover(i)} onBlur={() => setHover(null)} onClick={() => setChosen(i)}>{colorGroupName(group)}</button>
            <span className="variant-swatches">{group.map(color => <span key={color} title={color}
              style={{ background: preview?.[color] ?? edits.colors[color] ?? color }} draggable
              onDragStart={event => { event.dataTransfer.setData('text/plain', color); setDrag({ color }) }} onDragEnd={endDrag} />)}</span>
          </div>)}
          <div className="variant-split" onDragOver={event => { if (drag && 'color' in drag) event.preventDefault() }}
            onDrop={event => { event.preventDefault(); if (drag && 'color' in drag) moveColor(drag.color) }}>낱색 떼어 놓기</div></section>
          <section><h3>팔레트</h3>{destinations.map((group, i) => <button key={group[0]} className="btn variant-palette" type="button"
            draggable aria-label={`팔레트 색 묶음 ${i + 1} · ${colorGroupName(group)}`} onDragStart={event => {
              event.dataTransfer.setData('text/plain', group.join(' ')); setDrag({ palette: i })
            }} onDragEnd={endDrag} onClick={() => { if (chosen !== null) replace(chosen, i) }}>{colorGroupName(group)}<Swatches colors={group} /></button>)}</section>
        </div>
      </aside>
      <section className="variant-comparison" aria-label="그림 비교">
        <div className="variant-preview-note" aria-live="polite">
          {preview && hover !== null ? (merged !== null && merged < groups[hover].length ? `${groups[hover].length}색이 ${merged}색으로 합쳐짐` : '놓으면 이 색으로 바뀝니다.')
            : '바뀐 그림을 누르면 그 부분의 원래 색을 남길 수 있습니다.'}
        </div>
        <Compare key={sheet.path} sheet={sheet} source={source} image={rendered[selected]} groups={groups} hover={hover}
          onHover={setHover} dragging={!!palette} onDrop={group => { if (drag && 'palette' in drag) replace(group, drag.palette) }} onPatch={keepPatch} />
      </section>
    </div>
    <div className="variant-track" aria-label="그림과 동작">{view.sheets.map((motion, i) =>
      <MotionPreview key={motion.path} sheet={motion} image={rendered[i]} selected={i === selected}
        onClick={() => { setSelected(i); setHover(null) }} />)}</div>
    <footer>
      <button type="button" className="btn" disabled={!history.length || saving} onClick={() => { setHistory(history.slice(0, -1)); setChosen(null); setError('') }}>되돌리기</button>
      {error && <p role="alert" className="hint-warn">{error}</p>}
      {view.remakeName ? <p className="hint-warn">같은 에셋에 새 판을 더합니다. 이 변형에서 따로 고친 작업은 새 판에 이어지지 않습니다.</p>
        : <label>새 에셋 이름 <input className="input" value={name} onChange={event => setName(event.target.value)} maxLength={100} /></label>}
      <button type="button" className="btn btn-primary" disabled={saving || !name.trim() || !Object.entries(edits.colors).some(([from, to]) => from !== to)}
        onClick={() => void save()}>{saving ? '저장 중' : view.remakeName ? '같은 에셋에 새 판 저장' : '새 에셋으로 저장'}</button>
    </footer>
  </>
}

export function ColorVariantDialog({ target: { root, assetId }, onClose, onMade }: {
  target: Target; onClose: () => void; onMade: (id: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [opened, setOpened] = useState<{ view: ColorVariantView; pictures: ImageData[] } | null>(null)
  const [error, setError] = useState('')
  useEffect(() => { dialog.current?.showModal() }, [])
  useEffect(() => {
    let live = true
    async function load() {
      const result = await window.aixelExport.colorVariant({ root, assetId }, { kind: 'open' })
      if (!result.ok) throw new Error(result.error)
      if (!('view' in result)) return
      const pictures = await Promise.all(result.view.sheets.map(sheet => readPicture(sheet.png)))
      if (live) setOpened({ view: result.view, pictures })
    }
    void load().catch(error => { if (live) setError(message(error)) })
    return () => { live = false }
  }, [root, assetId])
  return <dialog ref={dialog} className="card color-variant" aria-label="색 변형 만들기" onCancel={event => { event.preventDefault(); onClose() }}>
    {opened ? <VariantEditor {...opened} root={root} assetId={assetId} onClose={onClose} onMade={onMade} />
      : <header><p role={error ? 'alert' : 'status'}>{error || '확정 그림을 읽는 중'}</p><button type="button" className="btn" onClick={onClose}>닫기</button></header>}
  </dialog>
}
