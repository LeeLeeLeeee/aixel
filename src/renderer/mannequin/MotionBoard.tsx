import { useEffect, useMemo, useRef, useState } from 'react'
import { samePlan } from '../../shared/bodyPlan'
import { defaultView, type CharacterCamera } from '../../shared/mannequin'
import type { BodyPlanList, MannequinDocView, MannequinLibraryItem, PreviewModel, SheetClash, SheetRequest } from '../../shared/mannequinLibrary'
import type { MotionDoc } from '../../shared/mannequinMotion'
import { DIRECTION_WORDS, type Direction } from '../../shared/rig'
import { VIEW_LABELS } from '../library/direct/viewpoint'
import { LibraryEditorFrame } from '../library/LibraryEditorFrame'
import { boardDirections } from './motionBoardDirections'
import type { BoardFrame, BoardMessage, BoardRender } from './motionBoard.worker'
import { playMotion } from './motionPlayback'
import './motionBoard.css'

export interface MotionBoardSettings {
  plan: string
  motion: string
  model: string
  camera: CharacterCamera
  zoom: 1 | 2 | 4
  joints: boolean
  floor: boolean
  outside: boolean
  direction: Direction
}

const defaults: MotionBoardSettings = { plan: '', motion: '', model: '', camera: 'top-down', zoom: 1, joints: true, floor: true, outside: true, direction: 's' }
const planKey = (id: string, version: number): string => `${id}/${version}`
const noPlans: unknown[] = []

export function MotionBoard({ root, bodies, initial, onLibrary, onBack, onEdit }: {
  root: string
  bodies: BodyPlanList | null
  initial?: MotionBoardSettings
  onLibrary: () => void
  onBack: () => void
  onEdit: (settings: MotionBoardSettings) => void
}): React.JSX.Element {
  const [settings, setSettings] = useState(initial ?? defaults)
  const [items, setItems] = useState<MannequinLibraryItem[] | null>(null)
  const [models, setModels] = useState<PreviewModel[]>([])
  const [listError, setListError] = useState('')
  const [modelError, setModelError] = useState('')
  const [loaded, setLoaded] = useState<{ id: string; view?: MannequinDocView; error?: string } | null>(null)
  useEffect(() => {
    let active = true
    void window.aixelMannequinLibrary.list(root).then((result) => {
      if (!active) return
      if (result.ok) setItems(result.value.filter(({ kind }) => kind === 'motion'))
      else setListError(result.error)
    })
    void window.aixelMannequinLibrary.previews(root).then((result) => {
      if (!active) return
      if (result.ok) setModels(result.value)
      else setModelError(result.error)
    })
    return () => { active = false }
  }, [root])
  const groups = new Map<string, string>()
  for (const row of items ?? []) {
    if (row.template && row.templateVersion !== null) groups.set(planKey(row.template, row.templateVersion), row.templateName ?? row.template)
  }
  for (const plan of bodies?.items ?? []) {
    if (plan.version !== null) {
      const key = planKey(plan.id, plan.version)
      if (!groups.has(key)) groups.set(key, `${plan.confirmed?.label ?? plan.label} v${plan.version}`)
    }
  }
  const plan = groups.has(settings.plan) ? settings.plan : (groups.keys().next().value ?? '')
  const available = (items ?? []).filter((row) => row.template && row.templateVersion !== null && planKey(row.template, row.templateVersion) === plan)
  const motionId = available.find((row) => row.id === settings.motion)?.id ?? available[0]?.id ?? ''
  useEffect(() => {
    if (!motionId) return
    let active = true
    void window.aixelMannequinLibrary.open(root, 'motion', motionId).then((result) => {
      if (!active) return
      setLoaded(result.ok ? { id: motionId, view: result.value } : { id: motionId, error: result.error })
    })
    return () => { active = false }
  }, [root, motionId])
  const view = loaded?.id === motionId ? loaded.view : undefined
  const motion = view?.document.kind === 'motion' ? view.document : null
  const compatible = models.filter((model) => motion && samePlan(model.fit, motion))
  const model = compatible.find((candidate) => candidate.assetId === settings.model) ?? null
  const change = (patch: Partial<MotionBoardSettings>): void => setSettings((current) => ({ ...current, ...patch }))

  return (
    <LibraryEditorFrame className="ed-app motion-board" top={{ root, crumbs: [
      { label: '라이브러리', onClick: onLibrary }, { label: '자세·동작', onClick: onBack }
    ], after: <><span className="crumb-sep">/</span><h1 className="ed-title">동작 관리</h1></> }}>
      <div className="mb-layout">
        <aside className="mb-list">
          <label>몸 틀 <select aria-label="몸 틀" className="input" value={plan} onChange={(event) => change({ plan: event.target.value, motion: '', model: '' })}>
            {groups.size === 0 ? <option value="">몸 틀 없음</option> : null}
            {Array.from(groups, ([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          {listError ? <p role="alert">{listError}</p> : !items ? <p>동작 목록 읽는 중…</p> : null}
          {items && available.length === 0 ? <p className="hint">이 몸 틀의 동작이 없습니다.</p> : null}
          {available.map((row) => (
            <div key={row.id} className="mb-motion">
              <button type="button" className="btn" aria-pressed={row.id === motionId} onClick={() => change({ motion: row.id })}>{row.name}</button>
              <small>{row.count}컷 · {row.totalMs}ms · {row.version === null ? '확정 전' : `${row.version}판`}</small>
            </div>
          ))}
          {(items ?? []).filter((row) => row.problem).map((row) => <p className="hint" key={row.id}>{row.name} · {row.problem}</p>)}
        </aside>
        <main className="mb-main">
          {loaded?.id === motionId && loaded.error ? <p role="alert">{loaded.error}</p> : motionId && !motion ? <p>동작 읽는 중…</p> : null}
          {view && motion ? <>
            <div className="mb-tools">
              <button type="button" className="btn" onClick={() => onEdit({ ...settings, plan, motion: motionId, model: model?.assetId ?? '' })}>편집 열기</button>
              <label>모형 <select aria-label="모형" className="input" value={model?.assetId ?? ''} onChange={(event) => change({ model: event.target.value })}>
                <option value="">몸 틀 기본 모형</option>
                {compatible.map((candidate) => <option key={candidate.assetId} value={candidate.assetId}>{candidate.name} · {candidate.version}판</option>)}
              </select></label>
              <label>시점 <select aria-label="시점" className="input" value={settings.camera} onChange={(event) => change({ camera: event.target.value as CharacterCamera })}>
                {Object.entries(VIEW_LABELS).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
              </select></label>
              <label>배율 <select aria-label="배율" className="input" value={settings.zoom} onChange={(event) => change({ zoom: Number(event.target.value) as MotionBoardSettings['zoom'] })}>
                {[1, 2, 4].map((zoom) => <option key={zoom} value={zoom}>{zoom}배</option>)}
              </select></label>
              <label><input type="checkbox" checked={settings.joints} onChange={(event) => change({ joints: event.target.checked })} />관절 점</label>
              <label title={settings.camera === 'side' ? undefined : '수평 시점에서 보입니다'}><input type="checkbox" checked={settings.floor} onChange={(event) => change({ floor: event.target.checked })} />바닥선</label>
              <label><input type="checkbox" checked={settings.outside} onChange={(event) => change({ outside: event.target.checked })} />캔버스 밖 표시</label>
            </div>
            {modelError ? <p role="alert">캐릭터 모형 읽기 실패 · {modelError}</p> : null}
            <BoardSheets key={JSON.stringify([view.id, view.hash, model?.assetId, model?.version, settings.camera, settings.joints, settings.floor])}
              root={root} id={view.id} hash={view.hash} motion={motion} model={model} plans={bodies?.documents ?? noPlans}
              settings={settings} onDirection={(direction) => change({ direction })} />
          </> : null}
        </main>
      </div>
    </LibraryEditorFrame>
  )
}

type Row = { frame: BoardFrame; cuts: (ArrayBuffer | undefined)[] }

function BoardSheets({ root, id, hash, motion, model, plans, settings, onDirection }: {
  root: string; id: string; hash: string; motion: MotionDoc; model: PreviewModel | null; plans: readonly unknown[]
  settings: MotionBoardSettings; onDirection: (direction: Direction) => void
}): React.JSX.Element {
  const { camera, joints, floor, zoom, outside } = settings
  const directions = useMemo(() => boardDirections(camera), [camera])
  const active = directions.find(({ dir }) => dir === settings.direction)?.dir ?? directions[0].dir
  const [rows, setRows] = useState<Partial<Record<Direction, Row>>>({})
  const [error, setError] = useState('')
  const [playing, setPlaying] = useState(false)
  const [cut, setCut] = useState(0)
  const [saving, setSaving] = useState(false)
  const [saveNote, setSaveNote] = useState('')
  const [clash, setClash] = useState<{ request: SheetRequest; result: SheetClash } | null>(null)
  useEffect(() => {
    setRows({})
    setError('')
    const worker = new Worker(new URL('./motionBoard.worker.ts', import.meta.url), { type: 'module' })
    const request: BoardRender = { motion, model, plans, camera, joints, floor }
    worker.onmessage = ({ data }: MessageEvent<BoardMessage>) => {
      if (data.type === 'error') return setError(data.message)
      if (data.type === 'frame') {
        setRows((current) => ({ ...current, [data.dir]: { frame: data.frame, cuts: [] } }))
        return
      }
      setRows((current) => {
        const row = current[data.dir]
        if (!row) return current
        const cuts = row.cuts.slice()
        cuts[data.index] = data.pixels
        return { ...current, [data.dir]: { ...row, cuts } }
      })
    }
    worker.onerror = (event) => setError(event.message || '시트 작업을 시작하지 못했습니다.')
    worker.postMessage(request)
    return () => { worker.onmessage = null; worker.onerror = null; worker.terminate() }
  }, [motion, model, plans, camera, joints, floor])
  const from = useRef(0)
  from.current = cut
  useEffect(() => {
    if (!playing) return
    return playMotion(motion, from.current, setCut, () => setPlaying(false))
  }, [motion, active, playing])

  const save = async (request: SheetRequest): Promise<void> => {
    setSaving(true)
    setSaveNote('')
    setClash(null)
    try {
      const result = await window.aixelMannequinLibrary.saveSheet(root, id, request)
      if (!result.ok) setSaveNote(result.error)
      else if (!result.value) setSaveNote('저장 취소')
      else if (result.value.kind === 'clash') setClash({ request, result: result.value })
      else setSaveNote(`PNG 시트 저장 · ${result.value.folder}${result.value.outside.length ? ` · 잘린 컷 ${result.value.outside.join(', ')}` : ''}`)
    } catch (error) {
      setSaveNote(error instanceof Error ? error.message : String(error))
    } finally { setSaving(false) }
  }
  const ready = (dir: Direction): boolean => rows[dir]?.cuts.filter(Boolean).length === motion.cuts.length
  const columnWidth = Math.max(72, ...Object.values(rows).map(({ frame }) => frame.width * zoom + 12))
  return (
    <>
      <div className="mb-tools mb-play">
        <button type="button" className="btn" disabled={!ready(active)} onClick={() => setPlaying(!playing)}>{playing ? '멈춤' : '재생'}</button>
        <span aria-live="off">{DIRECTION_WORDS[active]} · {cut + 1}/{motion.cuts.length}컷 · {motion.loop ? '반복' : '한 번'}</span>
        <span className="hint" role="status">{saveNote || (!error && !directions.every(({ dir }) => ready(dir)) ? '시트 그리는 중…' : '')}</span>
      </div>
      {error ? <p role="alert">시트 읽기 실패 · {error}</p> : null}
      {clash && clash.request.zoom === zoom ? <div className="mb-tools" role="group" aria-label="기존 PNG 시트 확인">
        <span>{clash.result.folder} · 덮어쓸 파일 {clash.result.overwrite.length}개{clash.result.remove.length ? ` · 지울 컷 ${clash.result.remove.join(', ')}` : ''}</span>
        <button type="button" className="btn" onClick={() => void save({ ...clash.request, folder: clash.result.folder, replace: true })}>덮어쓰기</button>
        <button type="button" className="btn" onClick={() => setClash(null)}>취소</button>
      </div> : null}
      <div className="mb-scroll">
        {directions.map(({ dir, flip }) => {
          const row = rows[dir]
          return <section key={dir} data-sheet-direction={dir} className="mb-row" aria-label={DIRECTION_WORDS[dir]}>
            <div className="mb-row-tools">
              <button type="button" className="btn" aria-pressed={active === dir} onClick={() => { if (active !== dir) { onDirection(dir); setCut(0) } }}>{DIRECTION_WORDS[dir]}</button>
              {flip ? <small>{DIRECTION_WORDS[flip]} 뒤집기</small> : null}
              <button type="button" className="btn" disabled={saving || !ready(dir)} onClick={() => void save({
                hash, direction: dir, elevation: defaultView(camera, dir).elevation, zoom, joints, floor, flipFrom: flip,
                preview: model ? { assetId: model.assetId, version: model.version } : null
              })}>PNG로 저장</button>
            </div>
            <div className="mb-cuts" style={{ gridAutoColumns: columnWidth }}>
              {motion.cuts.map(({ id, ms }, i) => {
                const pixels = row?.cuts[i]
                const clipped = outside && row?.frame.outside.includes(i)
                return <figure key={id} className="mb-cut" aria-current={active === dir && cut === i ? 'true' : undefined} data-outside={clipped || undefined}>
                  <div className="mb-picture" style={{ height: row ? row.frame.height * zoom : 62 }}>
                    {pixels && row ? <CutCanvas frame={row.frame} pixels={pixels} zoom={zoom} /> : null}
                  </div>
                  <figcaption>{i + 1} · {ms}ms{clipped ? <span>캔버스 밖</span> : null}</figcaption>
                </figure>
              })}
            </div>
          </section>
        })}
      </div>
    </>
  )
}

function CutCanvas({ frame: { width, height }, pixels, zoom }: {
  frame: BoardFrame; pixels: ArrayBuffer; zoom: number
}): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    canvas.current?.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0)
  }, [pixels, width, height])
  return <canvas ref={canvas} width={width} height={height} style={{ width: width * zoom, height: height * zoom }} />
}
