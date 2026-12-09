import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { PaintPoint, PaintRect, PaintScriptPanel } from '../../shared/paint'
import type { MethodRunTask } from '../../shared/runs'
import type { StageView } from '../../shared/stages'
import { useImageSize } from '../common/images'
import { DragField } from '../scene/SceneFields'
import '../scene/sceneEditor.css'

type Props = {
  inputs: NonNullable<StageView['methodScript']>['inputs']
  inputLabel: string
  busy: boolean
  onSend(task: MethodRunTask, version: number): void
}

function paintPanel(value: unknown): PaintScriptPanel | null {
  if (value && typeof value === 'object' && 'kind' in value &&
    (value.kind === 'paint-fit' || value.kind === 'paint-background')) return value as PaintScriptPanel
  return null
}

export function PaintScriptCard({ inputs, inputLabel, busy, onSend }: Props): React.JSX.Element {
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
          {inputs.length ? inputs.map(({ version }) => <option key={version} value={version}>{inputLabel} v{version}</option>) :
            <option value="">확정한 판 없음</option>}
        </select>
      </label>
      {input && panel?.kind === 'paint-background' ?
        <BackgroundFields key={input.version} canvas={panel.canvas} preview={input.preview} busy={busy} run={run} /> :
        input && panel?.kind === 'paint-fit' ? <FitFields key={input.version} panel={panel} preview={input.preview} busy={busy} run={run} /> :
          <Submit why={inputs.length ? '입력 그림을 읽을 수 없습니다.' : '앞 단계의 판을 먼저 확정해 주세요.'} />}
    </section>
  )
}

function Submit({ why, action }: { why: string | null; action?: () => void }): React.JSX.Element {
  return (
    <>
      <button type="button" className="btn btn-sm" disabled={!!why} onClick={action}>실행</button>
      <p className="hint why-slot">{why ?? '결과를 비교한 뒤 작업본에 넣습니다.'}</p>
    </>
  )
}

function BackgroundFields({ canvas, preview, busy, run }: {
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
          <button type="button" className="btn btn-sm" aria-pressed={tool === 'erase'} onClick={() => setTool('erase')}>지울 곳</button>
          <button type="button" className="btn btn-sm" aria-pressed={tool === 'keep'} onClick={() => setTool('keep')}>남길 곳</button>
          <button type="button" className="btn btn-sm" disabled={!points.length} onClick={() => setMarks({})}>표시 지우기</button>
        </div>
        <p className="hint">{mode === 'keep' ? '배경을 유지하면 표시를 사용하지 않습니다.' : preview ? `지금 표시: ${tool === 'erase' ? '지울 곳' : '남길 곳'}. 누른 곳과 이어진 비슷한 색을 함께 ${tool === 'erase' ? '지웁니다' : '남깁니다'}.` : '입력 그림이 없습니다.'}</p>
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
      <Submit why={busy ? '보내는 중입니다.' : null} action={() => run({
        mode, erase: points.filter((point) => point.tool === 'erase'), keep: points.filter((point) => point.tool === 'keep')
      })} />
    </>
  )
}

function NumberField({ label, value, change, min }: {
  label: string
  value: number
  change(value: number): void
  min?: number
}): React.JSX.Element {
  return (
    <label className="paint-field">{label}
      <input type="number" step="1" min={min} value={Number.isFinite(value) ? value : ''} onChange={(event) => change(event.currentTarget.valueAsNumber)} />
    </label>
  )
}

function FitFields({ panel, preview, busy, run }: {
  panel: Extract<PaintScriptPanel, { kind: 'paint-fit' }>
  preview: string | null
  busy: boolean
  run(payload: unknown): void
}): React.JSX.Element {
  const [destination, setDestination] = useState(panel.destination)
  const [layout, setLayout] = useState(panel.layout)
  const [dragWhy, setDragWhy] = useState<string | null>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const dragging = useRef<{ kind: 'image' | 'anchor' | 'light'; pointer: number; start: PaintPoint; value: PaintPoint } | null>(null)
  const { canvas, source } = panel
  const previewSize = useImageSize(preview)
  const { x, y, width, height } = destination
  const place = (key: keyof PaintRect, value: number) => {
    setDestination((old) => ({
      ...old, [key]: value,
      ...(key === 'width' ? { height: Math.max(1, Math.round(value * source.height / source.width)) } :
        key === 'height' ? { width: Math.max(1, Math.round(value * source.width / source.height)) } : {})
    }))
  }
  const prop = layout?.kind === 'prop' ? layout : null
  const effect = layout?.kind === 'effect' ? layout : null
  const anchor = prop?.anchor ?? (effect ? [effect.anchor.x, effect.anchor.y] : null)
  const lightAt = prop?.lightAt
  const setAnchor = (axis: 0 | 1, value: number) => {
    if (prop) setLayout({ ...prop, anchor: axis === 0 ? [value, prop.anchor[1]] : [prop.anchor[0], value] })
    if (effect) setLayout({ ...effect, anchor: { ...effect.anchor, [axis === 0 ? 'x' : 'y']: value } })
  }
  const moveTo = (kind: 'image' | 'anchor' | 'light', value: PaintPoint) => {
    const min = kind === 'image' ? -4096 : 0
    const maxX = kind === 'image' ? 4096 : canvas.width - (kind === 'light' ? 1 : 0)
    const maxY = kind === 'image' ? 4096 : canvas.height - (kind === 'light' ? 1 : 0)
    const x = Math.max(min, Math.min(maxX, value.x))
    const y = Math.max(min, Math.min(maxY, value.y))
    setDragWhy(x !== value.x || y !== value.y ? (kind === 'image' ? '그림 배치는 ±4096px에서 멈춥니다.' : '기준점과 광원은 캔버스 경계에서 멈춥니다.') : null)
    if (kind === 'image') { setDestination((old) => ({ ...old, x, y })); return }
    setLayout((old) => {
      if (!old) return old
      if (kind === 'light') return old.kind === 'prop' ? { ...old, lightAt: [x, y] } : old
      return old.kind === 'prop' ? { ...old, anchor: [x, y] } : { ...old, anchor: { x, y } }
    })
  }
  const startDrag = (event: PointerEvent<HTMLButtonElement>, kind: 'image' | 'anchor' | 'light', value: PaintPoint) => {
    if (busy || event.button !== 0) return
    event.preventDefault()
    dragging.current = { kind, pointer: event.pointerId, start: { x: event.clientX, y: event.clientY }, value }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const drag = (event: PointerEvent<HTMLButtonElement>) => {
    const gesture = dragging.current
    const rect = previewRef.current?.getBoundingClientRect()
    if (!gesture || gesture.pointer !== event.pointerId || !rect?.width || !rect.height) return
    moveTo(gesture.kind, { x: gesture.value.x + Math.round((event.clientX - gesture.start.x) / rect.width * canvas.width),
      y: gesture.value.y + Math.round((event.clientY - gesture.start.y) / rect.height * canvas.height) })
  }
  const keyMove = (event: KeyboardEvent<HTMLButtonElement>, kind: 'image' | 'anchor' | 'light', value: PaintPoint) => {
    const dx = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
    const dy = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
    if (!dx && !dy) return
    event.preventDefault()
    moveTo(kind, { x: value.x + dx, y: value.y + dy })
  }
  const coordinate = (label: string, value: number, min: number, max: number, change: (value: number) => void) =>
    <DragField label={label} value={value} min={Math.min(min, value)} max={Math.max(max, value)} unit="px" disabledWhy={busy ? '보내는 중입니다.' : null}
      onPreview={(n) => { if (n !== null) change(n) }} onCommit={change} onProblem={setDragWhy} />
  const values = [x, y, width, height, ...(anchor ?? []), ...(lightAt ?? []), ...Object.values(prop?.collision ?? {})]
  const why = busy ? '보내는 중입니다.' :
    !values.every(Number.isInteger) ? '배치와 기준점에 정수를 넣어 주세요.' :
      width < 1 || height < 1 || Math.max(Math.abs(x), Math.abs(y), width, height) > 4096 ? '그림 배치를 4096px 이내로 맞춰 주세요.' :
        prop && values.slice(4).some((value) => value < 0) ? '기준점, 충돌 영역과 광원에 0 이상의 수를 넣어 주세요.' : null
  const position = (rect: PaintRect) => ({
    left: `${rect.x / canvas.width * 100}%`, top: `${rect.y / canvas.height * 100}%`,
    width: `${rect.width / canvas.width * 100}%`, height: `${rect.height / canvas.height * 100}%`
  })
  const clipped = x < 0 || y < 0 || x + width > canvas.width || y + height > canvas.height
  return (
    <>
      <p className="hint">출력 {canvas.width}×{canvas.height}px · 원본 비율 유지</p>
      <div ref={previewRef} className="paint-fit-preview" role="group" aria-label="출력 캔버스에서 그림과 기준점 미리보기"
        style={{ aspectRatio: `${canvas.width} / ${canvas.height}`, width: `min(100%, ${200 * canvas.width / canvas.height}px)` }}>
        {[x, y, width, height].every(Number.isFinite) && width > 0 && height > 0 &&
          <button type="button" className="paint-fit-image" aria-label="그림 배치 끌기" disabled={busy} style={position(destination)}
            onPointerDown={(event) => startDrag(event, 'image', { x, y })} onPointerMove={drag}
            onPointerUp={() => { dragging.current = null }} onPointerCancel={() => { dragging.current = null }}
            onKeyDown={(event) => keyMove(event, 'image', { x, y })}>
            {preview && previewSize && <img src={preview} alt="" draggable={false} style={{
              left: `${-source.x / source.width * 100}%`, top: `${-source.y / source.height * 100}%`,
              width: `${previewSize.width / source.width * 100}%`, height: `${previewSize.height / source.height * 100}%`
            }} />}
          </button>}
        {prop && Object.values(prop.collision).every(Number.isFinite) &&
          <span className="paint-fit-collision" style={position(prop.collision)} />}
        {([['anchor', anchor], ['light', lightAt]] as const).map(([kind, point]) =>
          point?.every(Number.isFinite) && <button type="button" key={kind} className="paint-fit-point" data-kind={kind} disabled={busy}
            aria-label={kind === 'anchor' ? '기준점 끌기' : '광원 끌기'}
            style={{ left: `clamp(5px, ${(point[0] + 0.5) / canvas.width * 100}%, calc(100% - 5px))`,
              top: `clamp(5px, ${(point[1] + 0.5) / canvas.height * 100}%, calc(100% - 5px))` }}
            onPointerDown={(event) => startDrag(event, kind, { x: point[0], y: point[1] })} onPointerMove={drag}
            onPointerUp={() => { dragging.current = null }} onPointerCancel={() => { dragging.current = null }}
            onKeyDown={(event) => keyMove(event, kind, { x: point[0], y: point[1] })} />)}
      </div>
      <p className="hint why-slot">{dragWhy ?? (clipped ? '배치 영역이 캔버스 밖에 걸립니다. 결과에서 잘린 곳을 확인할 수 있습니다.' :
        [anchor && '노란 점 기준점', prop && '파란 선 충돌 영역', lightAt && '흰 점 광원'].filter(Boolean).join(' · ') || '출력 캔버스 안의 그림 위치입니다.')}</p>
      <p className="hint">그림과 점을 끌어 옮깁니다. 선택한 뒤 방향키로 한 칸씩 옮길 수도 있습니다.</p>
      <fieldset disabled={busy}>
        <legend>그림 배치</legend>
        <div className="paint-fields">
          {coordinate('왼쪽', x, -4096, 4096, (n) => place('x', n))}
          {coordinate('위', y, -4096, 4096, (n) => place('y', n))}
          <NumberField label="너비" min={1} value={width} change={(n) => place('width', n)} />
          <NumberField label="높이" min={1} value={height} change={(n) => place('height', n)} />
        </div>
        <button type="button" className="btn btn-sm" onClick={() => { setDestination(panel.destination); setLayout(panel.layout); setDragWhy(null) }}>기본 배치로</button>
      </fieldset>
      {anchor && <fieldset disabled={busy}>
        <legend>게임에서 쓸 위치</legend>
        <div className="paint-fields">
          {coordinate('기준점 X', anchor[0], 0, canvas.width, (n) => setAnchor(0, n))}
          {coordinate('기준점 Y', anchor[1], 0, canvas.height, (n) => setAnchor(1, n))}
          {prop && (Object.entries({ x: '왼쪽', y: '위', width: '너비', height: '높이' }) as [keyof PaintRect, string][]).map(([key, label]) =>
            key === 'x' || key === 'y' ? <div key={key}>{coordinate(`충돌 영역 ${label}`, prop.collision[key], 0, (key === 'x' ? canvas.width : canvas.height) - 1,
              (n) => setLayout({ ...prop, collision: { ...prop.collision, [key]: n } }))}</div> :
              <NumberField key={key} label={`충돌 영역 ${label}`} min={0} value={prop.collision[key]} change={(n) =>
                setLayout({ ...prop, collision: { ...prop.collision, [key]: n } })} />)}
          {prop && lightAt && <>
            {coordinate('광원 X', lightAt[0], 0, canvas.width - 1, (n) => setLayout({ ...prop, lightAt: [n, lightAt[1]] }))}
            {coordinate('광원 Y', lightAt[1], 0, canvas.height - 1, (n) => setLayout({ ...prop, lightAt: [lightAt[0], n] }))}
          </>}
        </div>
      </fieldset>}
      <Submit why={why} action={() => run({ destination, layout })} />
    </>
  )
}
