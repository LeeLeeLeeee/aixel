import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { jointRequest, JOINT_LIMBS, type JointLines, type JointPoint, type JointVerdict } from '../../../shared/drawnJoints'
import { REDRAW_LIMIT } from '../../../shared/characterLayers'
import type { CutLayersCut, CutLayersJob, CutLayersView, LayerMove, SampleView } from '../../../shared/cutLayers'
import type { RunResult, RunView } from '../../../shared/runs'
import type { StageTarget } from '../../../shared/stages'
import { useRunChoice } from '../../common/RunChoice'
import { useStageSettings } from '../../common/StageSettings'
import { CharacterStageFrame } from '../../stage/CharacterStageFrame'
import { runFailureWords } from '../../stage/words'
import type { CharacterNavigation, WorkspaceCommand } from '../contract'
import { PicturePicks, type PictureItem } from './PicturePicks'
import './layersWork.css'
import './cutLayersWork.css'

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)
const live = (run: RunView): boolean => run.state === 'queued' || run.state === 'running'
const waits = (run: RunView): boolean => run.state === 'done' && run.decision === 'waiting'
export const cutLayersOf = (run: RunView | null | undefined): CutLayersJob | undefined => run?.task.kind === 'stage' ? run.task.cutLayers : undefined

/** The rim of the cells `inside`, in cell units. */
function rim(width: number, height: number, inside: (cell: number) => boolean): string {
  const lines: string[] = []
  const at = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < width && y < height && inside(y * width + x)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!at(x, y)) continue
    if (!at(x, y - 1)) lines.push(`M${x} ${y}h1`)
    if (!at(x, y + 1)) lines.push(`M${x} ${y + 1}h1`)
    if (!at(x - 1, y)) lines.push(`M${x} ${y}v1`)
    if (!at(x + 1, y)) lines.push(`M${x + 1} ${y}v1`)
  }
  return lines.join('')
}

/** W240: a limb whose joints do not bend as the 모형's, on the draft it was read from. */
export interface OffLimb { cutId: string; draftHash: string | null; joints: JointLines }

/** The layer seen under the lower half of the limb: a sleeve can share the upper half with the body. */
function layerUnder({ width, height }: CutLayersView, { layers }: CutLayersCut, { read: [, middle, last], model }: JointLines): string | null {
  const [from, to] = [middle ?? model[1], last ?? model[2]]
  const found = new Map<string, number>()
  for (let i = 0; i <= 20; i++) {
    const [x, y] = [from.x + (to.x - from.x) * i / 20, from.y + (to.y - from.y) * i / 20].map(Math.floor)
    if (x < 0 || y < 0 || x >= width || y >= height) continue
    const id = layers?.findLast(({ cells }) => cells[y * width + x] !== null)?.id
    if (id) found.set(id, (found.get(id) ?? 0) + 1)
  }
  return [...found].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
}

function JointLine({ points, kind }: { points: (JointPoint | null)[]; kind: 'model' | 'read' }): React.JSX.Element {
  const seen = points.filter((point) => point !== null)
  const line = seen.map(({ x, y }) => `${x},${y}`).join(' ')
  return <g className={`cl-joint cl-joint-${kind}`}>
    <polyline className="cl-joint-rim" points={line} /><polyline points={line} />
    {seen.map(({ x, y }) => <circle key={`${x},${y}`} cx={x} cy={y} r=".7" />)}
  </g>
}

function CutPicture({ view, cut, src, picked, onPick, marks = [], lines, children }: {
  view: CutLayersView
  cut: CutLayersCut
  src: string
  picked: string | null
  /** Null: the picture is only looked at. */
  onPick: ((id: string) => void) | null
  marks?: number[]
  lines?: { model: JointPoint[]; read: (JointPoint | null)[] | null } | null
  children?: ReactNode
}): React.JSX.Element {
  const area = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState({ width: 0, height: 0 })
  const [pointed, setPointed] = useState<string | null>(null)
  useEffect(() => {
    if (!area.current) return
    const watch = new ResizeObserver(([{ contentRect }]) => setRoom({ width: contentRect.width, height: contentRect.height }))
    watch.observe(area.current)
    return () => watch.disconnect()
  }, [])
  const { width, height } = view
  const zoom = Math.max(1, Math.floor(Math.min(room.width / width, room.height / height)))
  const { items, owners } = useMemo(() => {
    const owners = Array<string | null>(width * height).fill(null)
    for (const { id, cells } of cut.layers ?? []) cells.forEach((cell, i) => { if (cell !== null) owners[i] = id })
    const items: PictureItem[] = (cut.layers ?? []).map(({ id, name, cells }) => ({ id, name, cells, unseen: owners.includes(id) ? null : '가려짐' }))
    return { items, owners }
  }, [cut, width, height])
  const under = (event: React.PointerEvent): string | null => {
    const box = event.currentTarget.getBoundingClientRect()
    const x = Math.floor((event.clientX - box.left) / zoom), y = Math.floor((event.clientY - box.top) / zoom)
    return x < 0 || y < 0 || x >= width || y >= height ? null : owners[y * width + x]
  }
  return <div className="cl-area" ref={area}>
    <div className="lw-art" style={{ width: width * zoom, height: height * zoom }}>
      <img className="px" src={src} alt="컷 그림" style={{ width: width * zoom, height: height * zoom }} />
      <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`}>
        {marks.length ? <path d={marks.map((cell) => `M${cell % width} ${Math.floor(cell / width)}h1v1h-1z`).join('')} /> : null}
        {onPick && pointed && pointed !== picked ? <path className="cl-rim" d={rim(width, height, (cell) => owners[cell] === pointed)} /> : null}
        {onPick && picked ? <path className="cl-rim cl-picked" d={rim(width, height, (cell) => owners[cell] === picked)} /> : null}
        {lines ? <JointLine kind="model" points={lines.model} /> : null}
        {lines?.read ? <JointLine kind="read" points={lines.read} /> : null}
      </svg>
      <div className="ed-hit" onPointerMove={(event) => setPointed(onPick && under(event))} onPointerLeave={() => setPointed(null)}
        onPointerDown={(event) => { const id = under(event); if (id) onPick?.(id) }} />
    </div>
    {onPick && zoom > 1 ? <PicturePicks area={area} width={width} zoom={zoom} flip={false} items={items} picked={picked} pointed={pointed} kind="레이어"
      onPick={onPick} onPoint={setPointed}>{children}</PicturePicks> : null}
  </div>
}

const SampleButtons = ({ samples, chosen, onChoose }: { samples: SampleView[]; chosen: SampleView | null; onChoose: (sample: SampleView) => void }): React.JSX.Element =>
  <div className="cl-samples" role="group" aria-label="견본">
    {samples.map((one) => <button key={one.label} type="button" className="ws-btn" aria-pressed={one === chosen} onClick={() => onChoose(one)}>
      <img className="px" src={one.picture} alt="" />{one.label}</button>)}
  </div>

/** W233 부위 바꾸기: one layer of a drawn motion changed in one cut or in every cut, picked on the picture. */
export function CutLayersWork({ target, name, runs, navigation, startCut, offLimb, onLibrary, onClose, onChanged }: {
  target: StageTarget
  name: string
  runs: RunView[]
  navigation: CharacterNavigation
  startCut: string | undefined
  offLimb: OffLimb | null
  onLibrary: () => void
  onClose: (cutId: string | undefined) => void
  onChanged: () => void
}): React.JSX.Element {
  const { settings } = useStageSettings()
  const pick = useRunChoice('none', { tool: 'claude', account: settings?.runDefaults.claude?.account ?? null, model: 'opus', effort: 'high' })
  const own = runs.filter((run) => run.target.stageId === target.stageId)
  const last = own.find((run) => cutLayersOf(run))
  const running = last && live(last) ? last : null
  const waiting = last && waits(last) ? last : null
  const otherWhy = own.some((run) => run !== last && (live(run) || waits(run))) ? '다른 실행을 먼저 마치기' : null
  const [view, setView] = useState<CutLayersView | null>(null)
  const [at, setAt] = useState(startCut)
  const [picked, setPicked] = useState<string | null>(null)
  const [form, setForm] = useState<{ all: boolean; text: string; fresh: boolean } | null>(null)
  const [move, setMove] = useState<{ layerId: string; sample: SampleView; answer: LayerMove } | null>(null)
  const [result, setResult] = useState<{ run: RunResult; pictures: Record<string, string>; joints: Record<string, JointVerdict[] | null> } | null>(null)
  const [before, setBefore] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  const act = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setNote(null)
    try {
      await work()
    } catch (error) {
      setNote(messageOf(error))
    } finally {
      setBusy(false)
    }
  }
  const answered = <T extends { ok: true } | { ok: false; error: string }>(answer: T): Extract<T, { ok: true }> => {
    if (!answer.ok) throw new Error(answer.error)
    return answer as Extract<T, { ok: true }>
  }
  const ask = (action: Parameters<typeof window.aixelMotions.cutLayers>[1]) => window.aixelMotions.cutLayers(target, action)
  const read = async (): Promise<void> => { setView((await ask({ type: 'read' })).view ?? null) }
  useEffect(() => { void act(read) }, [target.stageId, last?.runId, last?.state, last?.decision])
  useEffect(() => {
    setResult(null)
    if (!waiting) return
    let left = false
    void act(async () => {
      const [answer, { pictures = {}, joints = {} }] = await Promise.all([window.aixelRuns.runResult(waiting.runId), ask({ type: 'result', runId: waiting.runId })])
      const { result: found } = answered(answer)
      if (left || !found) return
      setMove(null)
      setForm(null)
      setBefore(false)
      setResult({ run: found, pictures, joints })
      const job = cutLayersOf(waiting)
      if (job?.job === 'redraw') setAt(job.cutIds[0])
    })
    return () => { left = true }
  }, [waiting?.runId])

  const cuts = view?.cuts ?? []
  const index = Math.max(0, cuts.findIndex(({ id }) => id === at))
  const cut = cuts[index]
  useEffect(() => {
    if (!playing || !cut) return
    const timer = setTimeout(() => setAt(cuts[(index + 1) % cuts.length].id), cut.durationMs)
    return () => clearTimeout(timer)
  }, [playing, index, view])

  // The lines are of the picture that was read: once another is taken they say nothing.
  const off = offLimb && cut?.id === offLimb.cutId && view?.draftHash === offLimb.draftHash ? offLimb.joints : null
  // A new picture has its own reading, which is there without `offLimb` too: the app may have been closed since.
  const asked = cutLayersOf(waiting)
  const limb = asked?.job === 'redraw' ? asked.limb : undefined
  const reread = limb && cut ? result?.joints[cut.id] : undefined
  const lines = result && !before ? reread?.find((one) => one.limb === limb)?.lines ?? null : off
  useEffect(() => {
    const under = off && view && cut?.layers && !waiting ? layerUnder(view, cut, off) : null
    if (!under) return
    setPicked(under)
    setForm({ all: false, text: jointRequest(off!), fresh: true })
  }, [off, cut?.layers, waiting?.runId])

  const moved = move ? new Map(move.answer.cuts.flatMap(({ cutId, picture }) => picture ? [[cutId, picture] as const] : [])) : null
  const pictureOf = ({ id, preview }: CutLayersCut): string => before ? preview : result?.pictures[id] ?? moved?.get(id) ?? preview
  const numbers = (ids: readonly string[]): string => cuts.flatMap(({ id }, i) => ids.includes(id) ? [i + 1] : []).join(', ')
  const sendWhy = busy ? '처리하는 중' : running ? '그리는 중' : otherWhy ?? pick.why
  const start = (job: CutLayersJob): void => void act(async () => {
    answered(await window.aixelRuns.startRun({ target, task: { kind: 'stage', cutLayers: job }, worker: { type: 'cli', choice: pick.choice }, seenDraftHash: view?.draftHash ?? null }))
    setForm(null)
    setMove(null)
    setPlaying(false)
  })
  const showMove = (layerId: string, sample: SampleView, anchorId?: string): void => void act(async () => {
    const { move: answer } = await ask({ type: 'move', layerId, sample: sample.sample, anchorId, draftHash: view!.draftHash })
    if (answer) setMove({ layerId, sample, answer })
    setForm(null)
    setBefore(false)
  })
  const applyMove = (): void => void act(async () => {
    if (!move) return
    const { layerId, sample: { sample }, answer: { anchorId, draftHash } } = move
    const answer = await ask({ type: 'move', layerId, sample, anchorId, draftHash, apply: true })
    if (answer.view) setView(answer.view)
    setMove(null)
    onChanged()
  })
  const take = (): void => void act(async () => {
    if (!result) return
    answered(await window.aixelRuns.acceptRun({ runId: result.run.runId, aiHash: result.run.aiHash, draftHash: result.run.draftHash, picks: [], destination: 'cells' }))
    setResult(null)
    await read()
    onChanged()
  })

  const strip = <div className="cl-cuts" role="group" aria-label="컷">
    <button type="button" className="ws-btn" aria-pressed={playing} onClick={() => setPlaying(!playing)}>{playing ? '멈춤' : '재생'}</button>
    {cuts.map((one, i) => <button key={one.id} type="button" className="ws-btn cl-cut" aria-pressed={i === index} aria-label={`${i + 1}컷`}
      onClick={() => { setPlaying(false); setAt(one.id) }}>
      <img className="px" src={pictureOf(one)} alt="" /><span>{i + 1}{one.layers ? '' : ' · 레이어 없음'}</span></button>)}
  </div>
  const frame = (state: string, next: WorkspaceCommand | null, main: ReactNode, side: ReactNode = null): React.JSX.Element =>
    <CharacterStageFrame root={target.root} navigation={navigation} onLibrary={onLibrary} legacy={null} state={`${name} · ${state}`} next={next} note={note}
      bar={running || waiting ? undefined : <button type="button" className="ws-btn" onClick={() => onClose(cut?.id)}>동작으로 돌아가기</button>}>
      <div className="cl"><div className="lw">{main}{side ? <section className="lw-side">{side}</section> : null}</div>{strip}</div>
    </CharacterStageFrame>
  if (!view || !cut) return frame('레이어 읽는 중', null, <p className="hint">{note ?? '컷마다 보관한 레이어를 읽고 있습니다.'}</p>)

  const look = <CutPicture view={view} cut={cut} src={pictureOf(cut)} picked={null} onPick={null} lines={lines} />
  const verdictWords = reread === undefined ? null : !reread?.length ? <p>관절 · 확인 필요 · {reread ? '앞뒤가 겹치는 방향' : 'AI가 읽지 못함'}</p>
    : [...reread.filter((one) => one.limb === limb), ...reread.filter((one) => one.limb !== limb && one.result === 'off')].map((one) => <p key={one.limb} className={`cl-verdict cl-verdict-${one.result}`}>
      {JOINT_LIMBS[one.limb]} · {one.result === 'right' ? '맞음' : `${one.result === 'off' ? '어긋남' : '확인 필요'} · ${one.why}`}</p>)
  const offWords = off ? <p>{JOINT_LIMBS[off.limb]} · 파란 선은 모형, 빨간 선은 그림</p> : null
  const compare = <div className="wa-seg" role="group" aria-label="볼 그림">
    <button type="button" aria-pressed={before} onClick={() => setBefore(true)}>원본</button>
    <button type="button" aria-pressed={!before} onClick={() => setBefore(false)}>바꾼 모습</button>
  </div>

  if (running) {
    const job = cutLayersOf(running)!
    return frame(job.job === 'split' ? '컷 레이어 나누는 중' : '레이어 다시 그리는 중',
      { id: 'stop', label: '그만두기', disabledWhy: busy || running.stopping ? '처리하는 중' : null, run: () => void act(async () => { answered(await window.aixelRuns.cancelRun(running.runId)) }) },
      look, <p role="status">{job.job === 'split' ? `${numbers([job.cutId])}컷을 레이어로 나누고 있습니다. 합친 그림이 지금 컷과 같으면 바로 엽니다.` : `${numbers(job.cutIds)}컷을 그리고 있습니다.`}</p>)
  }

  if (waiting) {
    const job = cutLayersOf(waiting)
    const drawn = job?.job === 'redraw' ? job : null
    return frame('다시 그린 컷 확인', { id: 'take', label: '받기', disabledWhy: busy || !result ? '읽는 중' : null, run: take }, look, <>
      {compare}
      {verdictWords}
      {verdictWords && lines ? <p>파란 선은 모형, 빨간 선은 그림</p> : null}
      {drawn ? <p>AI가 그린 컷: {numbers(drawn.cutIds)}</p> : null}
      {drawn?.request ? <p>요청: {drawn.request}</p> : null}
      <p>나머지 레이어는 0칸 바뀌었습니다.</p>
      <button type="button" className="ws-btn" disabled={busy} onClick={() => void act(async () => { answered(await window.aixelRuns.discardRun(waiting.runId)) })}>버리기</button>
    </>)
  }

  const layerName = (id: string): string => cuts.flatMap(({ layers }) => layers?.filter((layer) => layer.id === id) ?? [])[0]?.name ?? ''
  if (move) {
    const { layerId, sample, answer } = move
    const why = (kind: LayerMove['cuts'][number]['why']): string[] => answer.cuts.flatMap((one) => one.why === kind ? [one.cutId] : [])
    const turned = [...why('turned'), ...why('outside')], bare = why('layers')
    const count = moved?.size ?? 0
    const drawable = cuts.filter(({ layers }) => layers?.some(({ id }) => id === layerId)).map(({ id }) => id)
    const draw = (cutIds: string[], follow: boolean): void =>
      start({ job: 'redraw', cutIds, layerId, request: '', sample: sample.sample, anchorId: answer.anchorId, ...(follow && { follow: true }) })
    const others = cuts.flatMap(({ layers }) => layers ? [layers] : [])[0]?.filter(({ id }) => id !== layerId) ?? []
    return frame(`「${layerName(layerId)}」 모든 컷`, { id: 'take', label: `${count}컷에 넣기`, disabledWhy: busy ? '처리하는 중' : !count ? '옮길 수 있는 컷 없음' : null, run: applyMove }, look, <>
      {compare}
      {(view.samples[layerId] ?? []).length > 1 ? <SampleButtons samples={view.samples[layerId]} chosen={sample} onChoose={(one) => showMove(layerId, one, answer.anchorId)} /> : null}
      <label className="cl-anchor">따라갈 부위
        <select className="ws-input" value={answer.anchorId} disabled={busy} onChange={({ target: { value } }) => showMove(layerId, sample, value)}>
          {others.map(({ id, name: label }) => <option key={id} value={id}>{label}</option>)}
        </select></label>
      {count ? <p>견본을 「{layerName(answer.anchorId)}」 위치에 맞춰 옮겼습니다. AI는 쓰지 않았습니다.</p> : null}
      {turned.length ? <>
        <p>{numbers(turned)}컷은 「{layerName(answer.anchorId)}」의 모양이나 기울기가 달라 옮기지 않았습니다.</p>
        <button type="button" className="ws-btn" disabled={!!sendWhy} title={sendWhy ?? undefined} onClick={() => draw(turned, false)}>{numbers(turned)}컷 그리기 · AI</button>
      </> : null}
      {bare.length ? <p>{numbers(bare)}컷은 이 레이어나 따라갈 부위가 없어 그대로 둡니다.</p> : null}
      <button type="button" className="ws-btn" disabled={!!sendWhy} title={sendWhy ?? undefined} onClick={() => draw(drawable, true)}>끝이 늦게 따라오게 · AI</button>
      <button type="button" className="ws-btn ws-btn-quiet" onClick={() => { setMove(null); setBefore(false) }}>그만두기</button>
    </>)
  }

  const failed = last?.state === 'failed' ? last : null
  const failedWhy = failed ? runFailureWords(failed).reason : null
  if (!cut.layers) {
    const job = cutLayersOf(failed)
    const failure = failed && job?.job === 'split' && job.cutId === cut.id && view.failure?.runId === failed.runId ? view.failure : null
    return frame(failure ? '받지 않음' : '레이어 없는 컷', { id: 'split', label: '이 컷 레이어 나누기 · AI', disabledWhy: sendWhy, run: () => start({ job: 'split', cutId: cut.id }) },
      <CutPicture view={view} cut={cut} src={cut.preview} picked={null} onPick={null} marks={failure?.cells} lines={lines} />,
      failure ? <div className="lw-failure" role="alert"><strong>나눈 레이어를 받지 않았습니다</strong><p>{failedWhy}</p></div>
        : <>{offWords}<p>{index + 1}컷에는 지금 그림과 맞는 레이어가 없습니다. 레이어로 나누면 이 컷도 부위를 바꿀 수 있습니다. 컷 그림은 바뀌지 않습니다.</p></>)
  }

  const layer = cut.layers.find(({ id }) => id === picked) ?? null
  const samples = layer ? view.samples[layer.id] ?? [] : []
  const other = samples.find(({ sample }) => sample.from === 'standing' || sample.cutId !== cut.id) ?? null
  const sent = form?.fresh ? null : other
  const oneWhy = sendWhy ?? (!form?.text.trim() && !sent ? '무엇으로 바꿀지 적기' : null)
  return frame(otherWhy ?? (failed ? '받지 못함' : '바꿀 부위 고르기'), null,
    <CutPicture view={view} cut={cut} src={cut.preview} picked={layer?.id ?? null} onPick={(id) => { setPlaying(false); setPicked(id); setForm(null) }} lines={lines}>
      {!layer ? <p className="cl-hint">그림에서 바꿀 부위를 누르세요.</p> : !form ? <div className="pp-actions">
        <button type="button" className="ws-btn" onClick={() => setForm({ all: false, text: '', fresh: !other?.sure })}>이 레이어만 다시 그리기 · AI</button>
      </div> : <form className="lw-redraw" onSubmit={(event) => {
        event.preventDefault()
        if (form.all || oneWhy) return
        start({ job: 'redraw', cutIds: [cut.id], layerId: layer.id, request: form.text.trim(), sample: sent?.sample ?? null, ...(off && { limb: off.limb }) })
      }}>
        <div className="wa-seg" role="group" aria-label="적용할 곳">
          <button type="button" aria-pressed={!form.all} onClick={() => setForm({ ...form, all: false })}>이 컷만</button>
          <button type="button" aria-pressed={form.all} onClick={() => setForm({ ...form, all: true })}>모든 컷</button>
        </div>
        {form.all ? samples.length ? <>
          <p className="cl-hint">모든 컷에 넣을 그림</p>
          <SampleButtons samples={samples} chosen={null} onChoose={(one) => showMove(layer.id, one)} />
        </> : <p className="cl-hint">먼저 이 컷만 바꾸거나 서 있는 그림의 레이어를 바꿔 주세요. 그 그림을 모든 컷에 넣습니다.</p> : <>
          {other ? <div className="cl-samples">
            <button type="button" className="ws-btn" aria-pressed={!form.fresh} onClick={() => setForm({ ...form, fresh: false })}><img className="px" src={other.picture} alt="" />{other.label}과 같게</button>
            <button type="button" className="ws-btn" aria-pressed={form.fresh} onClick={() => setForm({ ...form, fresh: true })}>다른 물건</button>
          </div> : null}
          <input className="ws-input" aria-label="무엇으로 바꿀지" placeholder={sent ? '더할 말 (선택)' : '예: 챙이 넓은 초록색 모자'} autoFocus maxLength={REDRAW_LIMIT}
            value={form.text} onChange={({ target: { value } }) => setForm({ ...form, text: value })} />
        </>}
        <div className="pp-actions">
          {form.all ? null : <button type="submit" className="ws-btn ws-btn-primary" disabled={!!oneWhy} title={oneWhy ?? undefined}>다시 그리기</button>}
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setForm(null)}>그만두기</button>
        </div>
      </form>}
    </CutPicture>, failedWhy || offWords ? <>{failedWhy ? <p role="alert">{failedWhy}</p> : null}{offWords}</> : null)
}
