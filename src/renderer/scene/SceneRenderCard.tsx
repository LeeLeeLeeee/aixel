import { useEffect, useState } from 'react'
import { SCENE_STAGES, type SceneDirectionId, type SceneRenderTask } from '../../shared/scene'
import type { SceneRenderInput, SceneSetView } from '../../shared/sceneEditor'
import type { StageTarget } from '../../shared/stages'
import { DIRECTION_WORDS, takeWords } from './sceneValues'

type Scope = 'all' | 'cuts'

/** What the render card hands 「할 일」 when the draft has no render set yet (M20 1): the run button goes up there. */
export interface SceneRender {
  /** The draft has no render set: the first render is the one thing to press. */
  empty: boolean
  label: string
  why: string | null
  send: () => void
  /** The card with the choices; with `sendAbove` its own button gives way to the one in 「할 일」. */
  card: (sendAbove: boolean) => React.JSX.Element
}

/**
 * 04/05: renders a confirmed 03 version's plan with the app's off-screen renderer. 04 takes a still plan, 05 a motion plan;
 * the result is compared and taken into the draft like any script result. 「고른 컷만 다시」 redraws one cut of the draft's
 * set and keeps the others; when the draft's set cannot take it, the reason is written before anything is sent.
 * A hook, so the stage screen can put 「렌더 실행」 in 「할 일」 while the card keeps the choices.
 */
export function useSceneRender(p: {
  /** Off on other stages: nothing is read. */
  on: boolean
  target: StageTarget
  /** Changes when a new 03 version may exist, so the list is read again. */
  readKey: string
  /** The 04/05 draft hash, or null without a draft. A partial render replaces cuts of this draft's set. */
  draftHash: string | null
  /** The 03 version the draft was made from, or null. */
  draftInput: number | null
  busyWhy: string | null
  onSend: (payload: SceneRenderTask, inputVersion: number) => void
}): SceneRender {
  const kind = p.target.stageId === SCENE_STAGES.motion ? 'motion' : 'still'
  const [inputs, setInputs] = useState<SceneRenderInput[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [version, setVersion] = useState<number | null>(null)
  const [takeId, setTakeId] = useState<string | null>(null)
  const [scope, setScope] = useState<Scope>('all')
  const [direction, setDirection] = useState<SceneDirectionId | null>(null)
  const [frame, setFrame] = useState(0)
  const [reason, setReason] = useState('')
  const [draftSet, setDraftSet] = useState<{ hash: string; set: SceneSetView | null } | null>(null)
  useEffect(() => {
    if (!p.on) return
    let live = true
    void window.aixelScene.renderInputs(p.target).then((r) => {
      if (!live) return
      setInputs(r.ok ? r.value : [])
      setError(r.ok ? null : r.error)
    })
    return () => { live = false }
  }, [p.on, p.target.root, p.target.assetId, p.target.stageId, p.readKey])
  useEffect(() => {
    let live = true
    const hash = p.draftHash
    if (!hash || !p.on) return setDraftSet(null)
    void window.aixelScene.renderSet(p.target, null).then((r) => { if (live) setDraftSet({ hash, set: r.ok ? r.value : null }) })
    return () => { live = false }
  }, [p.on, p.target.root, p.target.assetId, p.target.stageId, p.draftHash])

  const input = inputs?.find((row) => row.version === version) ?? inputs?.at(-1) ?? null
  const takes = input?.takes.filter((take) => take.kind === kind) ?? []
  const take = takes.find(({ id }) => id === takeId) ?? takes[0] ?? null
  const set = draftSet?.hash === p.draftHash ? draftSet?.set ?? null : null
  const row = set?.directions.find(({ id }) => id === direction) ?? set?.directions.find(({ id }) => id === set.baseDirection) ?? null
  const cut = Math.min(frame, Math.max(0, (row?.frames.length ?? 1) - 1))
  const rerun = !!set
  const cutWhy = scope === 'all' ? '전체 렌더는 모든 방향과 컷을 그립니다.'
    : !set ? '작업본에 렌더 세트가 있으면 방향과 컷을 고를 수 있습니다.'
    : row?.frames.length === 1 ? '이 방향에는 컷이 하나입니다.' : ''
  const why = p.busyWhy ?? (inputs === null ? '조명과 카메라 판 목록을 읽는 중입니다.'
    : error ? `조명과 카메라 판을 읽지 못했습니다. ${error}`
    : !input ? '조명과 카메라의 판을 먼저 확정해 주세요.'
    : !take ? (kind === 'still' ? '이 조명과 카메라 판에 정지 계획이 없습니다.' : '조명과 카메라의 컷 계획에서 동작 계획을 만들어 확정해 주세요.')
    : scope === 'cuts' ? partialWhy() ?? (!reason.trim() ? '다시 그리는 까닭을 적어 주세요.' : null)
    : rerun && !reason.trim() ? '다시 렌더하는 까닭을 적어 주세요.' : null)
  function partialWhy(): string | null {
    if (!p.draftHash) return '작업본이 없어 고른 컷만 다시 그릴 수 없습니다. 전체 렌더를 실행해 주세요.'
    if (draftSet?.hash !== p.draftHash) return '작업본의 렌더 세트를 읽는 중입니다.'
    if (!set) return '작업본에 렌더 세트가 없어 고른 컷만 다시 그릴 수 없습니다. 전체 렌더를 실행해 주세요.'
    if (input && p.draftInput !== null && p.draftInput !== input.version) {
      return `작업본은 조명과 카메라 ${p.draftInput}판으로 렌더했습니다. 고른 컷만 다시는 같은 판에서만 됩니다. 전체 렌더를 실행해 주세요.`
    }
    if (take && set.takeId !== take.id) return `작업본 세트는 계획 ${set.takeId}입니다. 고른 컷만 다시는 같은 계획에서만 됩니다. 전체 렌더를 실행해 주세요.`
    return null
  }
  const send = (): void => {
    if (why || !input || !take) return
    const ref = { assetId: p.target.assetId, stageId: SCENE_STAGES.camera, version: input.version, hash: input.hash }
    const note = reason.trim() ? { reason: reason.trim() } : {}
    if (scope === 'cuts' && row && p.draftHash) {
      p.onSend({ scope: 'cuts', takeId: take.id, input: ref, cuts: [{ direction: row.id, frame: cut }], draftHash: p.draftHash, ...note }, input.version)
    } else {
      p.onSend({ scope: 'all', takeId: take.id, input: ref, ...note }, input.version)
    }
    setReason('')
  }
  const label = scope === 'cuts' ? '고른 컷 다시 렌더' : '렌더 실행'
  // The draft's set is read (or there is no draft) and holds no render: nothing to compare yet.
  const empty = !p.draftHash || (draftSet?.hash === p.draftHash && !set)
  const card = (sendAbove: boolean): React.JSX.Element => (
    <section className="card">
      <h3>{kind === 'still' ? '정지 세트 렌더' : '동작 세트 렌더'}</h3>
      <div className="scene-render-fields">
        <label className="paint-field">
          입력 판
          <select value={input?.version ?? ''} disabled={!inputs?.length} onChange={(event) => { setVersion(Number(event.currentTarget.value)); setTakeId(null) }}>
            {inputs?.length ? inputs.map((row) => <option key={row.version} value={row.version}>조명과 카메라 {row.version}판</option>) :
              <option value="">확정한 판 없음</option>}
          </select>
        </label>
        <label className="paint-field">
          계획
          <select value={take?.id ?? ''} disabled={!takes.length} onChange={(event) => setTakeId(event.currentTarget.value)}>
            {takes.length ? takes.map((row) => <option key={row.id} value={row.id}>{row.id} · {takeWords(row, input?.clips ?? [])}</option>) :
              <option value="">{kind === 'still' ? '정지 계획 없음' : '동작 계획 없음'}</option>}
          </select>
        </label>
        <label className="paint-field">
          범위
          <select value={scope} onChange={(event) => setScope(event.currentTarget.value as Scope)}>
            <option value="all">전체 렌더 · 모든 방향과 컷</option>
            <option value="cuts">고른 컷만 다시 · 나머지는 그대로</option>
          </select>
        </label>
        <div className="scene-render-cut">
          <label className="paint-field">
            방향
            <select value={row?.id ?? ''} disabled={scope !== 'cuts' || !set} onChange={(event) => { setDirection(event.currentTarget.value as SceneDirectionId); setFrame(0) }}>
              {(set?.directions ?? []).map(({ id }) => <option key={id} value={id}>{DIRECTION_WORDS[id]} {id}</option>)}
            </select>
          </label>
          <label className="paint-field">
            컷
            <select value={cut} disabled={scope !== 'cuts' || !row || row.frames.length < 2} onChange={(event) => setFrame(Number(event.currentTarget.value))}>
              {(row?.frames ?? []).map((_, i) => <option key={i} value={i}>컷 {i + 1}</option>)}
            </select>
          </label>
        </div>
        <p className="hint scene-render-cut-why">{cutWhy}</p>
        <label className="paint-field">
          까닭
          <input type="text" value={reason} placeholder={rerun || scope === 'cuts' ? '다시 렌더하는 까닭' : '첫 렌더는 비워도 됩니다'}
            onChange={(event) => setReason(event.currentTarget.value)} />
        </label>
      </div>
      {sendAbove ? <p className="hint">고른 뒤 위 할 일의 「렌더 실행」을 누릅니다.</p> : (
        <>
          <button type="button" className="btn btn-sm" disabled={!!why} onClick={send}>{label}</button>
          <p className="hint why-slot">{why ?? (scope === 'cuts'
            ? `${row ? `${DIRECTION_WORDS[row.id]} 컷 ${cut + 1}` : '고른 컷'}만 다시 그리고 다른 컷의 PNG는 그대로 둡니다.`
            : '앱이 화면 밖에서 방향마다 렌더합니다. 결과를 비교한 뒤 작업본에 넣습니다.')}</p>
        </>
      )}
    </section>
  )
  return { empty, label, why, send, card }
}
