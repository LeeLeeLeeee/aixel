import { useEffect, useId, useRef, useState } from 'react'
import { cellsToPixels, lengthInCells, pixelsToCells, pixelSizeProblem, sizeLength, type CharacterSizeFields, type PixelSizeGame } from '../../shared/pixelSize'
import { RUN_TOOL_LABELS, type RunTool } from '../../shared/runs'
import { PIXELIZATION_AIS, type PixelizationDraftMethod, type PixelizationSize, type PixelizationTargetSize } from '../../shared/styles'
import './pixelSize.css'

const AXES = [['width', '가로'], ['height', '세로']] as const
const PRESETS = [[1, 1], [1, 2], [2, 2], [3, 3]] as const
const SIZE_FIELDS = [...AXES, ['characterHeight', '키']] as const

export function PixelSizeFields({ fields, defaults, game, onChange }: {
  fields: CharacterSizeFields
  defaults?: PixelizationSize
  game: PixelSizeGame | null
  onChange: (fields: CharacterSizeFields) => void
}) {
  const [cellEdit, setCellEdit] = useState<{ field: keyof CharacterSizeFields; value: string } | null>(null)
  const tile = game?.tileSize
  const field = (key: keyof CharacterSizeFields, label: string, cells: boolean) => {
    const unit = cells ? '칸' : 'px'
    const tilePixels = tile?.[key === 'width' ? 'width' : 'height']
    const toCells = (value: string): string => value && tilePixels ? pixelsToCells(Number(value), tilePixels) : ''
    const fallback = defaults?.[key]
    const title = `${key === 'characterHeight' ? '캐릭터 키' : `캔버스 ${label}`} (${unit})`
    return <label key={key} className="pixel-size-field">
      <span>{label}</span>
      <input className="input input-sm" aria-label={title} inputMode={cells ? 'decimal' : 'numeric'}
        value={cells ? cellEdit?.field === key ? cellEdit.value : toCells(fields[key]) : fields[key]}
        placeholder={fallback === undefined ? undefined : cells ? toCells(String(fallback)) : String(fallback)}
        onBlur={cells ? () => setCellEdit(null) : undefined}
        onChange={(event) => {
          const value = event.currentTarget.value
          if (!cells) {
            if (!/^\d*$/.test(value)) return
            setCellEdit(null)
            onChange({ ...fields, [key]: value })
            return
          }
          if (!tilePixels || !/^\d*(?:\.\d*)?$/.test(value)) return
          const pixels = cellsToPixels(value, tilePixels)
          setCellEdit({ field: key, value })
          onChange({ ...fields, [key]: pixels === null ? '' : String(pixels) })
        }} />
    </label>
  }
  return <>
    {game && <p className="hint">{game.name} · 1칸 {game.tileSize.width}×{game.tileSize.height}px</p>}
    {tile && <div className="pixel-size-row" role="group" aria-label="게임 칸">
      <span className="hint">칸</span>{SIZE_FIELDS.map(([key, label]) => field(key, label, true))}
    </div>}
    <div className="pixel-size-row" role="group" aria-label="픽셀">
      <span className="hint">px</span>{SIZE_FIELDS.map(([key, label]) => field(key, label, false))}
    </div>
    {tile && <div className="pixel-size-presets" role="group" aria-label="게임 칸 크기 프리셋">
      {PRESETS.map(([width, height]) => {
        const w = width * tile.width
        const h = height * tile.height
        return <button key={`${width}×${height}`} type="button" className="btn btn-sm" disabled={Math.min(w, h) < 8 || Math.max(w, h) > 512}
          onClick={() => {
            setCellEdit(null)
            onChange({ ...fields, width: String(w), height: String(h) })
          }}>{width}×{height}칸</button>
      })}
    </div>}
  </>
}

export function PixelSizePreview({ target, game, picture }: {
  target: PixelizationTargetSize
  game: PixelSizeGame | null
  picture?: string | null
}) {
  const [pixels, setPixels] = useState(true)
  const [cells, setCells] = useState(true)
  const [guide, setGuide] = useState(true)
  const [imageShape, setImageShape] = useState<{ src: string; wide: boolean } | null>(null)
  const { width, height } = target
  const length = sizeLength(target)
  const tile = game?.tileSize
  const horizontal = target.kind === 'item' && imageShape?.src === picture && imageShape?.wide
  const grid = (x: number, y: number, color: string): React.CSSProperties => ({
    backgroundImage: `linear-gradient(to right, ${color} 1px, transparent 1px), linear-gradient(to top, ${color} 1px, transparent 1px)`,
    backgroundSize: `${100 * x / width}% ${100 * y / height}%`, backgroundPosition: 'left bottom'
  })
  return <div className="pixel-size-preview">
    <div className="pixel-size-board" aria-label="크기 격자 미리보기"
      style={{ aspectRatio: width / height, width: `min(100%, calc(var(--pixel-size-preview-height, 360px) * ${width / height}))` }}>
      {picture && <img src={picture} alt="픽셀화 원본" onLoad={(event) => {
        const image = event.currentTarget
        setImageShape({ src: picture, wide: image.naturalWidth > image.naturalHeight })
      }} />}
      {pixels && <span className="pixel-size-grid" aria-hidden="true" style={grid(1, 1, '#ffffff26')} />}
      {tile && cells && <span className="pixel-size-grid" data-size-grid="game" aria-hidden="true" style={grid(tile.width, tile.height, '#f5a35b')} />}
      {length && guide && <span className={horizontal ? 'pixel-size-guide horizontal' : 'pixel-size-guide'} aria-hidden="true"
        style={horizontal ? { width: `${Math.min(100, 100 * length.pixels / width)}%` }
          : { height: `${Math.min(100, 100 * length.pixels / height)}%` }}>
        <span>{length.label} {length.pixels}px</span>
      </span>}
    </div>
    <div className="pixel-size-presets" role="group" aria-label="크기 미리보기 표시">
      <button type="button" className="btn btn-sm" aria-pressed={pixels} onClick={() => setPixels(!pixels)}>픽셀 격자 · {pixels ? '켜짐' : '꺼짐'}</button>
      {game && <button type="button" className="btn btn-sm" aria-pressed={cells} onClick={() => setCells(!cells)}>게임 칸 · {cells ? '켜짐' : '꺼짐'}</button>}
      {length && <button type="button" className="btn btn-sm" aria-pressed={guide} onClick={() => setGuide(!guide)}>{length.label} 표시 · {guide ? '켜짐' : '꺼짐'}</button>}
    </div>
  </div>
}

export function PixelSizeDialog({ target, game, picture, palette, tool, onTool, draftMethod, onApply, onClose }: {
  target: PixelizationTargetSize
  game: PixelSizeGame | null
  picture: string | null
  palette: string
  tool: RunTool
  onTool: (tool: RunTool) => void
  draftMethod: PixelizationDraftMethod
  onApply: ((target: PixelizationSize, method: PixelizationDraftMethod) => void) | null
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const [fields, setFields] = useState<CharacterSizeFields>({
    width: String(target.width), height: String(target.height), characterHeight: String(target.characterHeight ?? '')
  })
  const [engine, setEngine] = useState(tool)
  const [method, setMethod] = useState(draftMethod)
  useEffect(() => { dialog.current?.showModal() }, [])
  const parsed = { width: Number(fields.width), height: Number(fields.height), characterHeight: Number(fields.characterHeight) }
  const problem = onApply ? pixelSizeProblem(parsed) : null
  const length = sizeLength(target)
  return <dialog className="pixel-size-dialog" aria-labelledby={heading} ref={dialog} onCancel={(event) => {
    event.preventDefault()
    onClose()
  }}>
    <PixelSizePreview target={onApply && !problem ? parsed : target} game={game} picture={picture} />
    <section className="pixel-size-panel">
      <h2 id={heading}>크기</h2>
      {onApply ? <PixelSizeFields fields={fields} game={game} onChange={setFields} /> : <>
        {game && <p className="hint">{game.name} · 1칸 {game.tileSize.width}×{game.tileSize.height}px</p>}
        <p>캔버스 {target.width}×{target.height}px
          {game && ` · ${pixelsToCells(target.width, game.tileSize.width)}×${pixelsToCells(target.height, game.tileSize.height)}칸`}
        </p>
        {length && <p>{length.label} {length.pixels}px{game && ` · ${lengthInCells(length.pixels, game.tileSize, target.kind === 'item')}`}</p>}
      </>}
      {onApply && <p className={problem ? 'hint hint-warn' : 'hint'} aria-live="polite">{problem ?? `캔버스 8–512px · 키 최대 ${parsed.height - 2}px`}</p>}
      <p className="hint">팔레트 · {palette}</p>
      <PixelEngineField tool={engine} onChange={setEngine} />
      {onApply && <label className="pixel-size-engine">초안 방식
        <select className="input" value={method} onChange={(event) => setMethod(event.currentTarget.value === 'dominant' ? 'dominant' : 'area')}>
          <option value="area">면적 평균 (A)</option>
          <option value="dominant">가장 많이 쓰인 색 (D)</option>
        </select>
      </label>}
      <div className="pixel-size-actions">
        <button type="button" className="btn" onClick={onClose}>취소</button>
        <button type="button" className="btn btn-primary" disabled={!!problem} onClick={() => {
          onApply?.(parsed, method)
          if (engine !== tool) onTool(engine)
          onClose()
        }}>크기 적용</button>
      </div>
    </section>
  </dialog>
}

export function PixelEngineField({ tool, onChange, disabled }: { tool: RunTool; onChange: (tool: RunTool) => void; disabled?: boolean }) {
  return <label className="pixel-size-engine">픽셀화 AI
    <select className="input" value={tool} disabled={disabled} onChange={(event) => {
      const selected = PIXELIZATION_AIS.find((option) => option === event.currentTarget.value)
      if (selected) onChange(selected)
    }}>
      {PIXELIZATION_AIS.map((option) => <option key={option} value={option}>{RUN_TOOL_LABELS[option]}</option>)}
    </select>
  </label>
}
