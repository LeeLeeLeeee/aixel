import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import { paintCutRect, type PaintPoint, type PaintRect, type PaintScriptPanel } from '../../shared/paint'
import type { MethodRunTask } from '../../shared/runs'
import type { StageView } from '../../shared/stages'
import { useImageSize } from '../common/images'
import { useCut } from '../library/direct/EffectStage'
import { clamp, DragHandle } from '../scene/DragHandle'
import '../scene/sceneEditor.css'

type Props = {
  inputs: NonNullable<StageView['methodScript']>['inputs']
  inputLabel: string
  busy: boolean
  onSend(task: MethodRunTask, version: number): void
  /** Filled while the card is open: runs with what is set on it, for the screen's own 「실행」. */
  submit?: RefObject<(() => void) | null>
}

/** The run of the newest input version with nothing changed on the card. */
export function defaultPaintRun(inputs: Props['inputs']): { task: MethodRunTask; version: number } | null {
  const input = inputs.at(-1)
  const panel = paintPanel(input?.panel)
  if (!input || !panel) return null
  return { version: input.version, task: { kind: 'method', payload: panel.kind === 'paint-background'
    ? { mode: 'auto', erase: [], keep: [] } : { destination: panel.destination, layout: panel.layout } } }
}

function paintPanel(value: unknown): PaintScriptPanel | null {
  if (value && typeof value === 'object' && 'kind' in value &&
    (value.kind === 'paint-fit' || value.kind === 'paint-background')) return value as PaintScriptPanel
  return null
}

export function PaintScriptCard({ inputs, inputLabel, busy, onSend, submit }: Props): React.JSX.Element {
  const [version, setVersion] = useState(0)
  const input = inputs.find((row) => row.version === version) ?? inputs.at(-1)
  const panel = paintPanel(input?.panel)
  const run = (payload: unknown) => {
    if (!busy && input) onSend({ kind: 'method', payload }, input.version)
  }
  return (
    <section className="card">
      <h3>스크립트 실행</h3>
      <label className="paint-field">
        입력 판
        <select value={input?.version ?? ''} disabled={busy || !inputs.length} onChange={(event) => setVersion(Number(event.currentTarget.value))}>
          {inputs.length ? inputs.map(({ version }) => <option key={version} value={version}>{inputLabel} {version}판</option>) :
            <option value="">확정한 판 없음</option>}
        </select>
      </label>
      {input && panel?.kind === 'paint-background' ?
        <BackgroundFields key={input.version} canvas={panel.canvas} preview={input.preview} busy={busy} run={run} submit={submit} /> :
        input && panel?.kind === 'paint-fit' ? <FitFields key={input.version} panel={panel} preview={input.preview} busy={busy} run={run} submit={submit} /> :
          <Submit why={inputs.length ? '입력 그림 없음' : '입력 판 확정 필요'} />}
    </section>
  )
}

function Submit({ why, action, submit }: { why: string | null; action?: () => void; submit?: Props['submit'] }): React.JSX.Element {
  useEffect(() => {
    if (!submit) return
    submit.current = () => { if (!why) action?.() }
    return () => { submit.current = null }
  })
  return (
    <>
      <button type="button" className="btn btn-sm" disabled={!!why} onClick={action}>실행</button>
      <p className="hint why-slot">{why}</p>
    </>
  )
}

function BackgroundFields({ canvas, preview, busy, run, submit }: {
  submit: Props['submit']
  canvas: { width: number; height: number }
  preview: string | null
  busy: boolean
  run(payload: unknown): void
}): React.JSX.Element {
  const [mode, setMode] = useState<'auto' | 'keep'>('auto')
  const [tool, setTool] = useState<'erase' | 'keep'>('erase')
  const [marks, setMarks] = useState<Record<string, PaintPoint & { tool: typeof tool }>>({})
  const points = Object.values(marks)
  function mark(event: PointerEvent<HTMLImageElement>) {
    if (mode !== 'auto' || busy) return
    const rect = event.currentTarget.getBoundingClientRect()
    const x = Math.floor((event.clientX - rect.left) / rect.width * canvas.width)
    const y = Math.floor((event.clientY - rect.top) / rect.height * canvas.height)
    if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return
    setMarks((old) => old[`${x},${y}`]?.tool === tool ? old : { ...old, [`${x},${y}`]: { x, y, tool } })
  }
  return (
    <>
      <label className="paint-field">
        배경 처리
        <select value={mode} disabled={busy} onChange={(event) => setMode(event.currentTarget.value === 'keep' ? 'keep' : 'auto')}>
          <option value="auto">자동으로 배경 지우기</option>
          <option value="keep">배경 유지</option>
        </select>
      </label>
      <fieldset disabled={busy || mode === 'keep' || !preview}>
        <legend>배경 표시</legend>
        <div className="run-actions">
          <button type="button" className="btn btn-sm" aria-pressed={tool === 'erase'} onClick={() => setTool('erase')}>지울 곳<span aria-hidden="true" className="stage-picked">선택됨</span></button>
          <button type="button" className="btn btn-sm" aria-pressed={tool === 'keep'} onClick={() => setTool('keep')}>남길 곳<span aria-hidden="true" className="stage-picked">선택됨</span></button>
          <button type="button" className="btn btn-sm" disabled={!points.length} onClick={() => setMarks({})}>표시 지우기</button>
        </div>
        <p className="hint">{mode === 'keep' ? '배경 유지 중 · 표시 꺼짐' : preview ? '이어진 비슷한 색에 함께 적용' : '입력 그림 없음'}</p>
        {preview && <div className="paint-mask">
          <img src={preview} alt="지울 곳과 남길 곳을 표시할 입력 그림" draggable={false} onPointerDown={(event) => {
            if (event.button !== 0) return
            event.currentTarget.setPointerCapture(event.pointerId)
            mark(event)
          }} onPointerMove={(event) => { if (event.buttons === 1) mark(event) }} />
          {points.map(({ x, y, tool }) => <span key={`${x},${y}`} data-mark={tool} style={{
            left: `${(x + 0.5) / canvas.width * 100}%`, top: `${(y + 0.5) / canvas.height * 100}%`
          }} />)}
        </div>}
        <p className="hint">지울 곳 {points.filter((point) => point.tool === 'erase').length} · 남길 곳 {points.filter((point) => point.tool === 'keep').length}</p>
      </fieldset>
      <Submit submit={submit} why={busy ? '보내는 중' : null} action={() => run({
        mode, erase: points.filter((point) => point.tool === 'erase'), keep: points.filter((point) => point.tool === 'keep')
      })} />
    </>
  )
}

type FitDraft = Pick<Extract<PaintScriptPanel, { kind: 'paint-fit' }>, 'destination' | 'layout'>
type FitHandle = 'image' | 'size' | 'anchor' | 'light' | 'collision' | 'left' | 'right' | 'top' | 'bottom'

function FitFields({ panel, preview, busy, run, submit }: {
  submit: Props['submit']
  panel: Extract<PaintScriptPanel, { kind: 'paint-fit' }>
  preview: string | null
  busy: boolean
  run(payload: unknown): void
}): React.JSX.Element {
  const initial = { destination: panel.destination, layout: panel.layout }
  const [draft, setDraft] = useState<FitDraft>(initial)
  const [editing, setEditing] = useState<'image' | 'anchor' | 'light' | 'collision'>('image')
  const [undo, setUndo] = useState<FitDraft[]>([])
  const [dragWhy, setDragWhy] = useState<string | null>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const startDraft = useRef(draft)
  const { canvas, source, cuts } = panel
  const previewSize = useImageSize(preview)
  // 여러 컷이면 시트에서 지금 재생할 컷만 보여 줍니다.
  const cut = useCut(cuts?.count ?? 1, cuts?.durationMs ?? 1000, cuts?.loop ?? true)
  const shown = cuts && previewSize ? paintCutRect(previewSize, cuts, cut) : { x: 0, y: 0 }
  const { destination, layout } = draft
  const { x, y, width, height } = destination
  const prop = layout?.kind === 'prop' ? layout : null
  const effect = layout?.kind === 'effect' ? layout : null
  const anchor = prop?.anchor ?? (effect ? [effect.anchor.x, effect.anchor.y] : null)
  const lightAt = prop?.lightAt
  const collision = prop?.collision

  function change(kind: FitHandle, dx: number, dy: number, keyboard: boolean): FitDraft {
    const limit = (n: number, min: number, max: number, why: string) => {
      const next = clamp(n, min, max)
      if (next !== n) setDragWhy(why)
      return next
    }
    const sizeWhy = '그림 크기 1–4096px'
    const areaWhy = '캔버스 경계 또는 맞은편 가장자리에서 멈춤'
    if (kind === 'size') {
      const ratio = source.height / source.width
      const delta = keyboard ? dx + dy : (dx + dy * ratio) / (1 + ratio * ratio)
      const w = limit(Math.round(width + delta), 1, Math.max(1, Math.floor(Math.min(4096, 4096 / ratio))), sizeWhy)
      return w === width ? draft : { ...draft, destination: { ...destination, width: w, height: Math.max(1, Math.round(w * ratio)) } }
    }
    if (kind === 'image') {
      const why = '그림 배치 한계 ±4096px'
      return { ...draft, destination: { ...destination, x: limit(x + dx, -4096, 4096, why), y: limit(y + dy, -4096, 4096, why) } }
    }
    if ((kind === 'anchor' || kind === 'light') && layout) {
      const point = kind === 'anchor' ? anchor : lightAt
      if (!point) return draft
      const why = '캔버스 경계에서 멈춤'
      const edge = kind === 'light' ? 1 : 0
      const x = limit(point[0] + dx, 0, canvas.width - edge, why)
      const y = limit(point[1] + dy, 0, canvas.height - edge, why)
      if (layout.kind === 'effect') return { ...draft, layout: { ...layout, anchor: { x, y } } }
      return { ...draft, layout: kind === 'anchor' ? { ...layout, anchor: [x, y] } : { ...layout, lightAt: [x, y] } }
    }
    if (!prop || !collision) return draft
    let { x: left, y: top } = collision
    let right = left + collision.width
    let bottom = top + collision.height
    if (kind === 'collision') {
      left = limit(left + dx, 0, Math.max(0, canvas.width - collision.width), areaWhy)
      top = limit(top + dy, 0, Math.max(0, canvas.height - collision.height), areaWhy)
      right = left + collision.width
      bottom = top + collision.height
    }
    if (kind === 'left') left = limit(left + dx, 0, Math.min(right, canvas.width), areaWhy)
    if (kind === 'right') right = limit(right + dx, Math.min(left, canvas.width), canvas.width, areaWhy)
    if (kind === 'top') top = limit(top + dy, 0, Math.min(bottom, canvas.height), areaWhy)
    if (kind === 'bottom') bottom = limit(bottom + dy, Math.min(top, canvas.height), canvas.height, areaWhy)
    return { ...draft, layout: { ...prop, collision: { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) } } }
  }

  const handle = (kind: FitHandle) => ({
    disabled: busy,
    start: () => {
      const rect = previewRef.current?.getBoundingClientRect()
      if (!rect?.width || !rect.height) return null
      startDraft.current = draft
      return (dx: number, dy: number, commit: boolean, keyboard: boolean) => {
        setDragWhy(null)
        const x = keyboard ? dx : Math.round(dx * canvas.width / rect.width)
        const y = keyboard ? dy : Math.round(dy * canvas.height / rect.height)
        const next = x || y ? change(kind, x, y, keyboard) : draft
        setDraft(next)
        if (commit && JSON.stringify(next) !== JSON.stringify(draft)) setUndo((history) => [...history, draft])
      }
    },
    cancel: () => { setDraft(startDraft.current); setDragWhy(null) }
  })
  const pointStyle = (x: number, y: number, offsetX = 0, offsetY = 0) => ({
    left: `clamp(18px, calc(${x / canvas.width * 100}% + ${offsetX}px), calc(100% - 18px))`,
    top: `clamp(18px, calc(${y / canvas.height * 100}% + ${offsetY}px), calc(100% - 18px))`
  })
  const position = (rect: PaintRect) => ({
    left: `${rect.x / canvas.width * 100}%`, top: `${rect.y / canvas.height * 100}%`,
    width: `${rect.width / canvas.width * 100}%`, height: `${rect.height / canvas.height * 100}%`
  })
  const clipped = x < 0 || y < 0 || x + width > canvas.width || y + height > canvas.height
  const collisionHandles = collision ? ([
    ['collision', '부딪히는 영역 옮기기', '✥', pointStyle(collision.x + collision.width / 2, collision.y + collision.height / 2)],
    ['left', '부딪히는 영역 왼쪽 가장자리', '‹', { ...pointStyle(0, collision.y + collision.height / 2), left: -18 }],
    ['right', '부딪히는 영역 오른쪽 가장자리', '›', { ...pointStyle(0, collision.y + collision.height / 2), left: 'calc(100% + 18px)' }],
    ['top', '부딪히는 영역 위 가장자리', '⌃', { ...pointStyle(collision.x + collision.width / 2, 0), top: -18 }],
    ['bottom', '부딪히는 영역 아래 가장자리', '⌄', { ...pointStyle(collision.x + collision.width / 2, 0), top: 'calc(100% + 18px)' }]
  ] as const) : []
  const layoutValues = [...(anchor ?? []), ...(lightAt ?? []), ...Object.values(collision ?? {})]
  const submitWhy = busy ? '보내는 중' :
    ![x, y, width, height, ...layoutValues].every(Number.isInteger) ? '배치와 기준점에 정수 필요' :
      width < 1 || height < 1 || Math.max(Math.abs(x), Math.abs(y), width, height) > 4096 ? '그림 위치 ±4096px · 크기 1–4096px' :
        prop && layoutValues.some((value) => value < 0) ? '기준점·부딪히는 영역·빛 자리는 0 이상' : null

  return <>
    <p className="hint">출력 {canvas.width}×{canvas.height}px{cuts ? ` · ${cuts.count}컷 · ${cut + 1}번째` : ''} · 원본 비율 유지</p>
    {anchor && <div className="run-actions" role="group" aria-label="배치에서 고칠 항목">
      {([['image', '그림', true], ['anchor', '기준점', anchor], ['light', '빛 자리', lightAt], ['collision', '부딪히는 영역', collision]] as const)
        .filter(([, , available]) => available).map(([kind, label]) => <button key={kind} type="button" className="btn btn-sm"
          disabled={busy} aria-pressed={editing === kind} onClick={() => { setEditing(kind); setDragWhy(null) }}>{label}<span aria-hidden="true" className="stage-picked">선택됨</span></button>)}
    </div>}
    <div className="paint-fit-frame" data-collision={!!collision}
      style={{ maxWidth: Math.max(collision ? 36 : 0, 200 * canvas.width / canvas.height) }}>
      <div ref={previewRef} className="paint-fit-preview" role="group" aria-label="출력 캔버스에서 그림과 기준점 미리보기"
        style={{ aspectRatio: `${canvas.width} / ${canvas.height}`, minHeight: collision ? 36 : undefined }}>
        <DragHandle className="paint-fit-image" aria-label="그림 배치 끌기" style={position(destination)} {...handle('image')} disabled={busy || editing !== 'image'} tabIndex={editing === 'image' ? 0 : -1}>
          {preview && previewSize && <img src={preview} alt="" draggable={false} style={{
            left: `${-(shown.x + source.x) / source.width * 100}%`, top: `${-(shown.y + source.y) / source.height * 100}%`,
            width: `${previewSize.width / source.width * 100}%`, height: `${previewSize.height / source.height * 100}%`
          }} />}
        </DragHandle>
        {collision && <span className="paint-fit-collision" style={position(collision)} />}
        {editing === 'image' && <DragHandle className="sc-handle" aria-label="배치 그림 크기" style={pointStyle(x + width, y + height)} {...handle('size')}>↘</DragHandle>}
        {clipped && editing === 'image' && <DragHandle className="sc-handle" aria-label="잘린 그림 옮기기" style={pointStyle(x + width / 2, y + height / 2, -20, -20)} {...handle('image')}>↔</DragHandle>}
        {([['anchor', anchor], ['light', lightAt]] as const).map(([kind, point]) =>
          point && <DragHandle key={kind} className="paint-fit-point" data-kind={kind} style={pointStyle(point[0], point[1])}
            aria-label={kind === 'anchor' ? '기준점 끌기' : '빛 자리 끌기'} {...handle(kind)} disabled={busy || editing !== kind}
            tabIndex={editing === kind ? 0 : -1} />)}
      </div>
      {editing === 'collision' && collisionHandles.map(([kind, label, icon, style]) => <DragHandle key={kind}
        className="sc-handle paint-fit-edge" data-kind={kind} aria-label={label}
        style={style} {...handle(kind)}>{icon}</DragHandle>)}
    </div>
    <p className="hint why-slot">{[
      dragWhy, clipped && '캔버스 밖에서 잘림', anchor && '노란 점 기준점',
      prop && '파란 상자 부딪히는 영역', lightAt && '흰 점 빛 자리'
    ].filter(Boolean).join(' · ')}</p>
    <p className="hint paint-fit-readout">{editing === 'image' ? `그림 · ${x}, ${y}px · ${width}×${height}px` :
      editing === 'anchor' ? `기준점 · ${anchor?.join(', ')}px` : editing === 'light' ? `빛 자리 · ${lightAt?.join(', ')}px` :
        collision ? `부딪히는 영역 · ${collision.x}, ${collision.y}px · ${collision.width}×${collision.height}px` : ''}</p>
    <div className="run-actions">
      <button type="button" className="btn btn-sm" disabled={busy || !undo.length} onClick={() => {
        setDraft(undo[undo.length - 1]); setUndo((history) => history.slice(0, -1)); setDragWhy(null)
      }}>배치 되돌리기</button>
      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => {
        setUndo((history) => [...history, draft]); setDraft(initial); setDragWhy(null)
      }}>기본 배치로</button>
    </div>
    <Submit submit={submit} why={submitWhy} action={() => run({ destination, layout })} />
  </>
}
