import { useEffect, useMemo, useRef, useState } from 'react'
import { standingRow, type PaintChange, type PaintDocument } from '../../shared/paint'
import type { PaintEditorTarget, PaintEditorView } from '../../shared/paintEditor'
import type { RunView } from '../../shared/runs'
import { TopBar } from '../common/TopBar'
import { RunButton, saveTool, useRunChoice } from '../common/RunChoice'
import { context, rasterize, surface, type TileImages } from './paintRaster'
import { BackgroundWalk } from './BackgroundWalk'
import './backgroundLayers.css'

type Props = {
  view: PaintEditorView
  images: TileImages
  target: PaintEditorTarget
  run?: RunView
  busy: boolean
  message: string | null
  why: string | null
  confirm(): void
  back(): void
  stage(): void
  confirmed: boolean
  design(): void
  paint(): void
  history(type: 'undo' | 'redo'): void
  perform(operation: () => Promise<void>): Promise<void>
  refresh(): Promise<void>
  edit(changes: PaintChange[], label?: string): Promise<void>
}

function pictures(doc: PaintDocument, images: TileImages) {
  const layers = doc.layers.map(layer => rasterize(doc.canvas, layer.tiles, images))
  const combined = surface(doc.canvas)
  const ctx = context(combined)
  for (const [index, layer] of doc.layers.entries()) {
    if (!layer.visible || !layer.opacity) continue
    ctx.globalAlpha = layer.opacity / 255
    ctx.drawImage(layers[index], 0, 0)
  }
  ctx.globalAlpha = 1
  const { width, height } = doc.canvas
  const diff = surface(doc.canvas)
  let count = 0
  if (doc.source) {
    const left = Math.floor((width - doc.source.width) / 2)
    const source = rasterize({ width: doc.source.width, height }, doc.source.tiles, images)
    const before = new Uint32Array(context(source).getImageData(0, 0, source.width, height).data.buffer)
    const after = new Uint32Array(context(combined).getImageData(left, 0, source.width, height).data.buffer)
    const mask = context(diff).createImageData(source.width, height)
    for (let i = 0; i < before.length; i++) {
      if (before[i] === after[i]) continue
      mask.data.set([255, 94, 25, 255], i * 4)
      count++
    }
    context(diff).putImageData(mask, left, 0)
  }
  return { layers, combined, diff, count }
}

function Picture({ image }: { image: HTMLCanvasElement }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const ctx = context(ref.current!)
    ctx.clearRect(0, 0, image.width, image.height)
    ctx.drawImage(image, 0, 0)
  }, [image])
  return <canvas ref={ref} width={image.width} height={image.height} />
}

function isolate(layers: HTMLCanvasElement[], index: number) {
  const behind = surface(layers[0])
  for (const layer of layers.slice(0, index)) context(behind).drawImage(layer, 0, 0)
  const hole = surface(behind)
  const ctx = context(hole)
  ctx.drawImage(behind, 0, 0)
  ctx.globalCompositeOperation = 'destination-out'
  ctx.drawImage(layers[index], 0, 0)
  return { behind, hole }
}

export function BackgroundLayers(props: Props) {
  const { view, target, run, perform, busy, images } = props
  const { document: doc } = view
  const layered = doc.schemaVersion !== 1
  const [selected, select] = useState(doc.layers.length - 1)
  const index = Math.min(doc.layers.length - 1, selected)
  const layer = doc.layers[index]
  const [mode, modeTo] = useState(layered ? '고른 겹' : '합친 그림')
  const [reason, explain] = useState('')
  const [moving, move] = useState(false)
  const { layers, combined, diff, count } = useMemo(() => pictures(doc, images), [doc, images])
  const { behind, hole } = useMemo(() => isolate(layers, index), [layers, index])
  const pick = useRunChoice('none', run?.worker.type === 'cli' ? run.worker.choice : null, target)
  const going = run?.state === 'running' || run?.state === 'queued'
  const waiting = run?.decision === 'waiting'
  const canvas = useRef<HTMLCanvasElement>(null)
  const [preview, show] = useState<number[] | null>(null)
  const speeds = preview ?? doc.layers.map(l => l.depth?.speed ?? 0)
  const locked = busy || going || waiting
  function change(i: number, speed: number) {
    select(i)
    show(speeds.map((n, j) => j === i ? speed : n))
  }
  function saveSpeeds(values = speeds) {
    show(null)
    if (locked || values.every((n, i) => n === doc.layers[i].depth!.speed)) return
    const before = doc.layers.map(({ tiles: _, ...settings }) => settings)
    const after = before.map((l, i) => ({ ...l, depth: { ...l.depth!, speed: values[i] } }))
    void props.edit([{ type: 'paint-layers', before, after }])
  }
  const gap = view.checks.find(c => c.id?.startsWith('holes-'))
  const { width, height } = doc.canvas
  const screen = doc.originalSize ? width : Math.min(width, Math.round(height * 16 / 9))
  const [dragY, drag] = useState<number | null>(null)
  const grab = useRef(0)
  useEffect(() => drag(null), [layer])
  const line = dragY ?? layer.standingY
  const clamp = (y: number) => Math.max(0, Math.min(height - 1, Math.round(y)))
  const dragged = (clientY: number) => clamp(layer.standingY! + (clientY - grab.current) * height / canvas.current!.getBoundingClientRect().height)
  function saveLine(y?: number) {
    if (locked || y === layer.standingY) return
    const before = doc.layers.map(({ tiles: _, ...settings }) => settings)
    const after = [...before]
    const { standingY, speedBeforeLine, ...settings } = before[index]
    const speed = settings.depth!.speed
    if (y === undefined) after[index] = { ...settings, depth: { ...settings.depth!, speed: speed === 1 ? speedBeforeLine ?? 1 : speed } }
    else if (standingY !== undefined) after[index] = { ...before[index], standingY: y }
    else after[index] = { ...settings, standingY: y, ...(speed !== 1 && { speedBeforeLine: speed }), depth: { ...settings.depth!, speed: 1 } }
    void props.edit([{ type: 'paint-layers', before, after }], '서는 선')
  }
  const automatic = () => saveLine(standingRow(context(layers[index]).getImageData(0, 0, width, height)) ?? clamp(height * 8 / 9))
  const first = view.design ? 'draw' : 'split'
  const second = view.design ? 'split' : 'draw'
  const name = { draw: '겹마다 그리기', split: '겹으로 나누기' }
  const precise = useMemo(() => {
    if (!view.pixel || layered) return false
    const colors = new Set<number>()
    for (const color of new Uint32Array(context(combined).getImageData(0, 0, width, height).data.buffer)) {
      if (color) colors.add(color & 0xffffff)
      if (colors.size > 64) return false
    }
    return true
  }, [combined, width, height, view.pixel, layered])
  useEffect(() => {
    if (moving) return
    const ctx = context(canvas.current!)
    const focus = gap?.marks[0]?.x ?? width / 2
    const x = Math.max(0, Math.min(width - screen, Math.floor(focus - screen / 2)))
    ctx.clearRect(0, 0, screen, height)
    ctx.drawImage(combined, -x, 0)
    if (layered && mode !== '합친 그림') {
      ctx.fillStyle = '#10090899'
      ctx.fillRect(0, 0, screen, height)
    }
    if (mode === '달라진 곳') ctx.drawImage(diff, -x, 0)
    if (layered && mode === '고른 겹') {
      const selected = layers[index]
      ctx.shadowColor = '#ff8955'
      ctx.shadowBlur = 1
      for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
        ctx.shadowOffsetX = dx
        ctx.shadowOffsetY = dy
        ctx.drawImage(selected, -x, 0)
      }
      ctx.shadowColor = 'transparent'
    }
    ctx.fillStyle = '#ff4922'
    for (const mark of gap?.marks ?? []) ctx.fillRect(mark.x - x - 1, mark.y - 1, 3, 3)
  }, [moving, gap, mode, layered, index, combined, layers, diff, screen, width, height])
  function start(action: string) {
    void perform(async () => {
      const answer = await window.aixelRuns.startRun({ target, seenDraftHash: view.hash, worker: { type: 'cli', choice: pick.choice },
        task: { kind: 'method', payload: { kind: 'paint-depth', action, ...(action === 'redraw' ? { id: layer.id, reason: reason.trim() } : action === 'fill' ? { id: gap?.id?.slice(6) } : {}) } } })
      if (!answer.ok) throw new Error(answer.error)
      saveTool(pick.choice.tool)
    })
  }
  function decide(accept: boolean) {
    if (!run) return
    void perform(async () => {
      if (!accept) {
        const answer = going ? await window.aixelRuns.cancelRun(run.runId) : await window.aixelRuns.discardRun(run.runId)
        if (!answer.ok) throw new Error(answer.error)
        return
      }
      const result = await window.aixelRuns.runResult(run.runId)
      if (!result.ok || !result.result) throw new Error(result.ok ? '결과를 찾을 수 없습니다.' : result.error)
      const { runId, draftHash, aiHash } = result.result
      const answer = await window.aixelRuns.acceptRun({ runId, draftHash, aiHash, picks: [] })
      if (!answer.ok) throw new Error(answer.error)
      await props.refresh()
      explain('')
    })
  }
  const [dismissed, dismiss] = useState<string[]>([])
  const [explained, explainTone] = useState('')
  const alert = view.checks.find(c => c.level === 'block') ?? view.checks.find(c => !dismissed.includes(c.id ?? ''))
  const tone = alert?.id?.startsWith('tone-') ? alert.id : ''
  const affected = doc.layers.findIndex(l => 'tone-' + l.id === tone)
  const toneHelp = affected === index && explained === tone && !moving
  const canMark = layered && view.sideBackground && !moving && !layer.depth?.front && mode !== '달라진 곳' && !toneHelp
  const note = props.message || (going ? run.progress.lastLine || '배경 그리는 중…' : run?.failure?.reason)
  return <div className="bg-depth">
    <TopBar root={target.root} crumbs={[{ label: '라이브러리', onClick: props.back }, { label: view.name, onClick: props.stage }]} />
    <div className="bg-title"><strong>{view.name}</strong> 배경 · 2D 그림 · {width}×{height}px
      <span>{note || (affected < 0 ? alert?.text : <button className="bg-alert" onClick={() => {
        move(false)
        select(affected)
        modeTo('고른 겹')
        explainTone(tone)
      }}>{alert?.text} ›</button>)}</span>
      {!note && affected >= 0 && <button aria-label="색 대비 알림 닫기" onClick={() => dismiss([...dismissed, tone])}>닫기</button>}
      {view.undoId && <button disabled={busy || going || waiting} onClick={() => props.history('undo')}>↶ 되돌리기</button>}
      {view.redoId && <button disabled={busy || going || waiting} onClick={() => props.history('redo')}>↷ 다시 실행</button>}
    </div>
    <div className="bg-head">
      <button onClick={props.stage}>배경 그림<small>{layered ? `겹 ${layers.length}장` : '한 장'} · {view.version && props.confirmed ? `확정 ${view.version}판` : '확정 전'}</small></button>
      {toneHelp && <div role="status">
        {layer.name}이 멀어 보이면 아래에 “명암 차이를 키우고 색을 더 선명하게”라고 적고 이 겹만 다시 그리세요.
      </div>}
      {canMark && <>
        {line === undefined ? <button disabled={locked} onClick={automatic}
          title="바닥이 있는 겹에서 선을 정하세요. 게임에서 바닥을 맞추려면 이 겹이 방과 같은 빠르기로 움직여야 합니다.">
          서는 선 추가{speeds[index] !== 1 && ' · 빠르기 100%로'}</button> : <>
          <strong>서는 선 {line}px</strong><span>끌어서 이동 · ↑↓ 1px</span>
          <button disabled={locked} onClick={automatic} title="겹 너비의 85% 이상이 채워진 첫 줄을 찾습니다. 없으면 그림 높이의 8/9 지점에 놓습니다.">자동으로</button>
          <button disabled={locked} onClick={() => saveLine()}>선 빼기{speeds[index] === 1 && layer.speedBeforeLine !== undefined &&
            ` · 빠르기 ${Math.round(layer.speedBeforeLine * 100)}%로`}</button>
          {speeds[index] !== 1 && <button disabled={locked} title="게임에서 선을 맞추려면 방과 같은 빠르기가 필요합니다."
            onClick={() => saveSpeeds(speeds.map((n, i) => i === index ? 1 : n))}>빠르기 100%로</button>}
        </>}
      </>}
      {!layered && <button onClick={props.paint}>직접 칠하기</button>}
      {layered && <div className="bg-tabs"><button aria-pressed={!moving} onClick={() => move(false)}>겹</button>
        <button aria-pressed={moving} onClick={() => move(true)}>움직여 보기</button></div>}
    </div>
    <div className="bg-body">
      <div className="bg-left">
        {moving ? <BackgroundWalk layers={doc.layers} pictures={layers} screen={screen} speeds={speeds} disabled={locked} change={change} commit={saveSpeeds} /> : <>
        <div className="bg-stage bg-still">
          <div className="bg-frame" style={{ width: `min(100cqw, ${100 * screen / height}cqh)`, aspectRatio: `${screen}/${height}` }}>
            <canvas ref={canvas} width={screen} height={height} />
            {canMark && line !== undefined && <button className="bg-line" role="slider" aria-label="서는 선" aria-disabled={locked}
              aria-orientation="vertical" aria-valuemin={0} aria-valuemax={height - 1} aria-valuenow={line} style={{ top: `${100 * line / height}%` }}
              onPointerDown={e => {
                if (locked) return
                grab.current = e.clientY
                e.currentTarget.setPointerCapture(e.pointerId)
              }}
              onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) drag(dragged(e.clientY)) }}
              onLostPointerCapture={() => drag(null)}
              onPointerUp={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) saveLine(dragged(e.clientY)) }}
              onKeyDown={e => {
                if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
                e.preventDefault()
                saveLine(clamp(line + (e.key === 'ArrowUp' ? -1 : 1)))
              }} />}
          </div>
        </div>
        <div className="bg-foot">
          {layered && index > 0 && <>
            <Picture image={hole} /><div>떼어 낸 자리<small>뒤가 비어 있음</small></div>›
            <Picture image={behind} /><div>채운 뒤<small>뒤 겹만 보기</small></div></>}
          {layered && <div className="bg-tabs">{['합친 그림', '고른 겹', ...(doc.source && !doc.source.precise ? ['달라진 곳'] : [])].map(m =>
            <button key={m} aria-pressed={mode === m} onClick={() => modeTo(m)}>{m}{m === '달라진 곳' && mode === m && ` · ${count.toLocaleString()}칸`}</button>)}</div>}
        </div>
        </>}
      </div>
      <aside>
        {layered && doc.layers.map(({ id, name, depth, standingY }, i) =>
          <div key={id} className="bg-row" role="button" tabIndex={0} aria-pressed={i === index}
            onKeyDown={e => { if (e.key === 'Enter') select(i) }} onClick={() => { select(i); modeTo('고른 겹'); explainTone('') }}>
            <Picture image={layers[i]} /><div>{moving && <output>{speeds[i]}</output>}{name}
              {moving ? <input aria-label={name + ' 빠르기'} type="range" min={depth?.front ? 1 : 0} max={depth?.front ? 2.5 : 1}
                step={0.05} disabled={locked} value={speeds[i]} onChange={e => change(i, Number(e.target.value))}
                onPointerUp={() => saveSpeeds()} onKeyUp={() => saveSpeeds()} /> :
                <small>{depth?.repeat ? '↔ 옆으로 이어짐' : '한 번만'}{depth?.front && ' · 주인공 앞'}{standingY !== undefined && ' · 서는 선'}</small>}</div>
          </div>).reverse()}
        <div className="bg-actions">
          {going || waiting ? <>
            {waiting && <button className="btn btn-primary" disabled={busy} onClick={() => decide(true)}>그림 받기</button>}
            <button className="btn" disabled={busy} onClick={() => decide(false)}>{going ? '실행 취소' : '결과 버리기'}</button>
          </> : <>
            {doc.originalSize ? (
              <button className="btn" disabled={busy} onClick={props.design}>시안으로 돌아가기</button>
            ) : moving ? <>
              <small>그림에서 겹을 좌우로 끌어 빠르기를 바꿉니다.</small>
              <button className="btn" disabled={busy} onClick={() => saveSpeeds(doc.layers.map(l => l.initialSpeed!))}>처음 빠르기로</button>
            </> : layered ? <>
              {gap && <button className="btn" disabled={busy} onClick={() => start('fill')}>드러난 곳 채우기</button>}
              <textarea rows={2} maxLength={300} placeholder="예: 풍차 날개를 덜 부러지게" aria-label="고칠 곳" value={reason} onChange={e => explain(e.target.value)} />
              <RunButton pick={pick} label="이 겹만 다시 그리기" className="btn" disabled={busy || !reason.trim()} onClick={() => start('redraw')} />
            </> : <>
              {!precise && <small>도트로 먼저 그리면 원본 그대로 나눌 수 있습니다.</small>}
              {!precise && <button className="btn" disabled={busy} onClick={() => start('dots')}>도트로 그리기</button>}
              <RunButton pick={pick} label={name[first]} className="btn btn-primary" disabled={busy} onClick={() => start(first)} />
              <button className="btn" disabled={busy} onClick={() => start(second)}>{name[second]}</button>
            </>}
            <button className={layered || doc.originalSize ? 'btn btn-primary' : 'btn'} title={props.why ?? ''} disabled={!!props.why || busy} onClick={props.confirm}>배경 확정</button>
          </>}
        </div>
      </aside>
    </div>
  </div>
}
