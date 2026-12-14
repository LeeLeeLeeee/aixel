import { useEffect, useState } from 'react'
import { SCENE_STAGES, type SceneDirectionId, type SceneDocument, type SceneTake } from '../../shared/scene'
import type { SceneAiTask, SceneRunAccept, SceneRunDetail, SceneRunPath, SceneRunValue } from '../../shared/sceneRuns'
import type { RunResult, RunView } from '../../shared/runs'
import type { StageTarget } from '../../shared/stages'
import { DIRECTION_WORDS, hexFromLinear, takeWords } from './sceneValues'
import './sceneEditor.css'

const LIGHT_WORDS = { azimuthDeg: '방위각', elevationDeg: '높이각', color: '색', intensity: '세기' } as const
const MATERIAL_WORDS = { color: '기본색', roughness: '거칠기', metalness: '금속성' } as const
const CAMERA_WORDS = { projection: '투영', target: '바라보는 곳', baseDirection: '기준 방향' } as const

/** A scene value path in the words the 3D editor uses. */
export function scenePathWords(path: SceneRunPath, materials: readonly string[], takes: readonly SceneTake[]): string {
  if (path[0] === 'materials') return `재질 ${path[1] + 1}${materials[path[1]] ? ` ${materials[path[1]]}` : ''} · ${MATERIAL_WORDS[path[2]]}`
  if (path[0] === 'lighting') return path[1] === 'ambientIntensity' ? '전체 밝기' : `주 조명 ${LIGHT_WORDS[path[2]]}`
  if (path[0] === 'camera') {
    return path[1] === 'directions' ? `방향 ${DIRECTION_WORDS[path[2]]} · ${path[3] === 'azimuthDeg' ? '방위각' : '높이각'}` : CAMERA_WORDS[path[1]]
  }
  const at = takes.findIndex(({ id }) => id === path[1])
  return at < 0 ? '컷 계획' : `컷 계획 ${at + 1}`
}

const round = (n: number): string => String(Math.round(n * 1000) / 1000)

/** One value as a short text: numbers rounded, linear colours as #rrggbb, objects by their numbers. */
export function sceneValueWords(value: unknown): string {
  if (value === undefined || value === null) return '원본 값'
  if (typeof value === 'number') return round(value)
  if (typeof value === 'string') return Object.hasOwn(DIRECTION_WORDS, value) ? DIRECTION_WORDS[value as SceneDirectionId] : value
  if (Array.isArray(value)) return value.length === 4 && value.every((v) => typeof v === 'number') ? `${hexFromLinear(value)} · 알파 ${round(value[3])}` : value.map(sceneValueWords).join(', ')
  if (typeof value !== 'object') return String(value)
  const record = value as Record<string, unknown>
  if (typeof record.kind === 'string' && typeof record.span === 'number') return `정사영 · 세로 범위 ${round(record.span)}`
  if (typeof record.kind === 'string' && typeof record.fovDeg === 'number') return `원근 · 시야각 ${round(record.fovDeg)}° · 거리 ${round(Number(record.distance))}`
  if (typeof record.x === 'number' && typeof record.y === 'number' && typeof record.z === 'number') return `x ${round(record.x)}, y ${round(record.y)}, z ${round(record.z)}`
  if (Array.isArray(record.frames)) return `컷 ${record.frames.length}개`
  return JSON.stringify(value)
}

/** The values AI may change on this stage, in the order the editor shows them. */
function choices(doc: SceneDocument, stageId: string, materials: readonly string[]): SceneRunPath[] {
  if (stageId === SCENE_STAGES.materials) {
    return materials.flatMap((_, i) => (['color', 'roughness', 'metalness'] as const).map((field): SceneRunPath => ['materials', i, field]))
  }
  return [
    ['lighting', 'ambientIntensity'],
    ...(['azimuthDeg', 'elevationDeg', 'color', 'intensity'] as const).map((field): SceneRunPath => ['lighting', 'key', field]),
    ...(['projection', 'target', 'baseDirection'] as const).map((field): SceneRunPath => ['camera', field]),
    ...doc.camera.directions.flatMap(({ id }) => (['azimuthDeg', 'elevationDeg'] as const).map((field): SceneRunPath => ['camera', 'directions', id, field])),
    ...doc.takes.map(({ id }): SceneRunPath => ['takes', id])
  ]
}

const pathKey = (path: SceneRunPath): string => JSON.stringify(path)

type Loaded = { key: string; doc: SceneDocument; materials: string[]; clips: { name: string }[] } | { key: string; error: string }

/**
 * 02/03: asks Claude or Codex to change chosen scene values of the draft. The run works on a copy (AI 작업본) and the
 * result is compared value by value before anything goes into the draft. Render settings, the view and the model stay closed.
 */
export function SceneAiRequestCard(p: {
  target: StageTarget
  /** Changes when the draft changes, so the values are read again. */
  readKey: string
  pick: React.ReactNode
  why: string | null
  onSend: (payload: SceneAiTask) => void
}): React.JSX.Element {
  const key = `${p.target.assetId}/${p.target.stageId}/${p.readKey}`
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [retry, setRetry] = useState(0)
  const [reason, setReason] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [takeId, setTakeId] = useState<string | null>(null)
  const [direction, setDirection] = useState<SceneDirectionId | null>(null)
  const [frame, setFrame] = useState(0)
  useEffect(() => {
    let live = true
    void window.aixelScene.open(p.target).then((r) => {
      if (!live) return
      setLoaded(r.ok
        ? { key, doc: r.value.document, materials: r.value.model?.materials.map(({ name }) => name) ?? [], clips: r.value.model?.clips ?? [] }
        : { key, error: r.error })
    })
    return () => { live = false }
  }, [key, retry])

  const ready = loaded?.key === key && 'doc' in loaded ? loaded : null
  const doc = ready?.doc ?? null
  const list = doc && ready ? choices(doc, p.target.stageId, ready.materials) : []
  const paths = list.filter((path) => picked.includes(pathKey(path)))
  const take = doc?.takes.find(({ id }) => id === takeId) ?? doc?.takes.find(({ kind }) => kind === 'still') ?? doc?.takes[0] ?? null
  const dir = doc?.camera.directions.find(({ id }) => id === direction)?.id ?? doc?.camera.baseDirection ?? null
  const cut = Math.min(frame, Math.max(0, (take?.frames.length ?? 1) - 1))
  const why = p.why ?? (loaded?.key !== key ? '장면 값 읽는 중'
    : !ready ? `장면 값 읽기 실패 · ${loaded && 'error' in loaded ? loaded.error : ''}`
    : !list.length ? 'AI가 고칠 값 없음'
    : !paths.length ? 'AI가 고칠 값 1개 이상 선택'
    : !reason.trim() ? '고칠 까닭 입력'
    : !take || !dir ? '비교할 계획·방향 없음' : null)
  const send = (): void => {
    if (why || !take || !dir) return
    p.onSend({ kind: 'scene-edit', reason: reason.trim(), paths, takeId: take.id, cut: { direction: dir, frame: cut } })
    setReason('')
  }
  const names = ready?.materials ?? []
  return (
    <section className="card">
      <h3>AI에게 장면 값 고치기 요청</h3>
      <p className="hint">AI 작업본 · 고른 값만 변경 · 렌더 설정·시점·모델 유지</p>
      <label className="paint-field">
        까닭
        <textarea rows={2} value={reason} placeholder="예: 빛이 왼쪽 위 앞에서 오게" onChange={(event) => setReason(event.currentTarget.value)} />
      </label>
      <fieldset className="scene-ai-values">
        <legend>AI가 고칠 값 · {paths.length}개 고름</legend>
        <div className="scene-ai-list">
          {list.map((path) => {
            const k = pathKey(path)
            return (
              <label key={k}>
                <input type="checkbox" checked={picked.includes(k)}
                  onChange={(event) => setPicked(event.currentTarget.checked ? [...picked, k] : picked.filter((item) => item !== k))} />
                {scenePathWords(path, names, doc?.takes ?? [])}
              </label>
            )
          })}
        </div>
      </fieldset>
      <div className="scene-render-fields">
        <label className="paint-field">
          비교할 계획
          <select value={take?.id ?? ''} disabled={!doc?.takes.length} onChange={(event) => { setTakeId(event.currentTarget.value); setFrame(0) }}>
            {(doc?.takes ?? []).map((row, i) => <option key={row.id} value={row.id}>{i + 1}. {takeWords(row, ready?.clips ?? [])}</option>)}
          </select>
        </label>
        <label className="paint-field">
          방향
          <select value={dir ?? ''} disabled={!doc} onChange={(event) => setDirection(event.currentTarget.value as SceneDirectionId)}>
            {(doc?.camera.directions ?? []).map(({ id }) => <option key={id} value={id}>{DIRECTION_WORDS[id]}{id === doc?.camera.baseDirection ? ' · 기준' : ''}</option>)}
          </select>
        </label>
        <label className="paint-field">
          컷
          <select value={cut} disabled={!take || take.frames.length < 2} onChange={(event) => setFrame(Number(event.currentTarget.value))}>
            {(take?.frames ?? []).map((_, i) => <option key={i} value={i}>컷 {i + 1}</option>)}
          </select>
        </label>
      </div>
      {p.pick}
      <button type="button" className="btn btn-sm" disabled={!!why} onClick={send}>AI에게 요청</button>
      {loaded?.key === key && 'error' in loaded &&
        <button type="button" className="btn btn-sm" onClick={() => { setLoaded(null); setRetry((n) => n + 1) }}>장면 값 다시 읽기</button>}
      <p className="hint why-slot">{why ?? '고른 컷에서 전후 비교'}</p>
    </section>
  )
}

/** The scene result of a run, or null when the result is not a scene edit. */
export function sceneDetail(result: RunResult | null): SceneRunDetail | null {
  const detail = result?.detail as Partial<SceneRunDetail> | undefined
  return detail?.kind === 'scene-edit' && Array.isArray(detail.values) ? detail as SceneRunDetail : null
}

/** 02/03 after an AI run: every changed value with its start, AI and current value; each overlap needs a pick. */
export function SceneResultCard(p: {
  run: RunView
  scope: string
  result: RunResult | null
  error: string | null
  target: StageTarget
  busy: boolean
  onReload: () => void
  onAccept: (detail: SceneRunAccept) => void
  onDiscard: () => void
}): React.JSX.Element {
  const detail = sceneDetail(p.result)
  const [keep, setKeep] = useState<Map<string, 'ai' | 'mine'>>(new Map())
  const [labels, setLabels] = useState<{ materials: string[]; takes: SceneTake[]; clips: { name: string }[] }>({ materials: [], takes: [], clips: [] })
  useEffect(() => setKeep(new Map()), [p.run.runId])
  useEffect(() => {
    let live = true
    void window.aixelScene.open(p.target).then((r) => { if (live && r.ok) setLabels({ materials: r.value.model?.materials.map(({ name }) => name) ?? [],
      takes: r.value.document.takes, clips: r.value.model?.clips ?? [] }) })
    return () => { live = false }
  }, [p.target.root, p.target.assetId, p.target.stageId])
  const values: SceneRunValue[] = detail?.values ?? []
  const comparisonTake = labels.takes.find(({ id }) => id === detail?.takeId)
  const changed = values.filter(({ path, conflict }) => !conflict || keep.get(pathKey(path)) !== 'mine').length
  const conflicts = values.filter(({ conflict }) => conflict)
  const missing = conflicts.filter(({ path }) => !keep.has(pathKey(path))).length
  const acceptWhy = p.error ? '결과 읽기 실패'
    : !p.result ? '결과 읽는 중'
    : !detail ? '장면 비교 결과 없음'
    : detail.blockedWhy ? detail.blockedWhy
    : !values.length ? 'AI가 바꾼 값 없음'
    : missing > 0 ? `겹친 값 ${missing}개 선택 필요`
    : p.busy ? '처리 중' : null
  const accept = (): void => {
    if (acceptWhy) return
    p.onAccept({ picks: conflicts.map(({ path }) => ({ path, keep: keep.get(pathKey(path))! })) })
  }
  const blocks = (detail?.checks ?? []).filter(({ level }) => level === 'block')
  return (
    <section className="card">
      <div className="card-head">
        <h3>실행 {p.run.number} 결과</h3>
        <span className="hint">AI가 바꾼 값 {values.length}개{conflicts.length ? ` · 겹친 값 ${conflicts.length}개` : ''}</span>
      </div>
      <p className="strong">범위 · {p.scope}</p>
      {p.error ? (
        <div className="act-row">
          <span className="hint hint-warn">결과 읽기 실패 · {p.error}</span>
          <button type="button" className="btn btn-sm" disabled={p.busy} onClick={p.onReload}>다시 읽기</button>
        </div>
      ) : null}
      {detail ? <p className="hint">비교한 컷 · {DIRECTION_WORDS[detail.cut.direction]} · 컷 {detail.cut.frame + 1}{comparisonTake ? ` · ${takeWords(comparisonTake, labels.clips)}` : ''}</p> : null}
      {values.length ? (
        <table className="scene-ai-table">
          <thead><tr><th>값</th><th>처음</th><th>AI</th><th>지금 내 것</th><th>남길 것</th></tr></thead>
          <tbody>
            {values.map(({ path, before, ai, mine, conflict }) => {
              const k = pathKey(path)
              const choice = keep.get(k) ?? null
              return (
                <tr key={k}>
                  <td>{scenePathWords(path, labels.materials, labels.takes)}</td>
                  <td className="mono">{sceneValueWords(before)}</td>
                  <td className="mono">{sceneValueWords(ai)}</td>
                  <td className="mono">{sceneValueWords(mine)}</td>
                  <td>
                    {conflict ? (
                      <span className="seg">
                        <button type="button" style={{ minHeight: 36 }} aria-pressed={choice === 'mine'} disabled={p.busy} onClick={() => setKeep(new Map(keep).set(k, 'mine'))}>내 것</button>
                        <button type="button" style={{ minHeight: 36 }} aria-pressed={choice === 'ai'} disabled={p.busy} onClick={() => setKeep(new Map(keep).set(k, 'ai'))}>AI 것</button>
                      </span>
                    ) : <span className="hint">AI 것 · 겹침 없음</span>}
                    {conflict ? <span className="hint"> {choice === 'mine' ? '내 것 남김' : choice === 'ai' ? 'AI 것 남김' : '고르기 전'}</span> : null}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      ) : null}
      {detail?.minePreview ? (
        <div className="scene-ai-mine">
          <img src={detail.minePreview} alt="" width={64} height={64} />
          <span className="hint">지금 내 작업본의 같은 컷</span>
        </div>
      ) : null}
      {blocks.length ? <p className="hint hint-warn">합친 장면 검사 · {blocks.map(({ text }) => text).join(' · ')}</p> : null}
      <div className="two-btn">
        <button type="button" className="btn" disabled={p.busy} onClick={p.onDiscard}>버리기</button>
        <button type="button" className="btn-primary" disabled={acceptWhy !== null} onClick={accept}>받기</button>
      </div>
      <p className="hint why-slot">{[acceptWhy ?? `받기 · 작업본 값 ${changed}개 바꿈`, '버리기 · 실행 기록 보관'].join(' · ')}</p>
    </section>
  )
}
