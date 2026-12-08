import { useEffect, useState } from 'react'
import { SCENE_STAGES, type SceneRenderTask } from '../../shared/scene'
import type { SceneRenderInput } from '../../shared/sceneEditor'
import type { StageTarget } from '../../shared/stages'
import { takeWords } from './sceneValues'

/**
 * 04/05: renders a confirmed 03 version's plan with the app's off-screen renderer. 04 takes a still plan, 05 a motion plan;
 * the result is compared and taken into the draft like any script result.
 */
export function SceneRenderCard(p: {
  target: StageTarget
  /** Changes when a new 03 version may exist, so the list is read again. */
  readKey: string
  busyWhy: string | null
  onSend: (payload: SceneRenderTask, inputVersion: number) => void
}): React.JSX.Element {
  const kind = p.target.stageId === SCENE_STAGES.motion ? 'motion' : 'still'
  const [inputs, setInputs] = useState<SceneRenderInput[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [version, setVersion] = useState<number | null>(null)
  const [takeId, setTakeId] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void window.aixelScene.renderInputs(p.target).then((r) => {
      if (!live) return
      setInputs(r.ok ? r.value : [])
      setError(r.ok ? null : r.error)
    })
    return () => { live = false }
  }, [p.target.root, p.target.assetId, p.target.stageId, p.readKey])

  const input = inputs?.find((row) => row.version === version) ?? inputs?.at(-1) ?? null
  const takes = input?.takes.filter((take) => take.kind === kind) ?? []
  const take = takes.find(({ id }) => id === takeId) ?? takes[0] ?? null
  const why = p.busyWhy ?? (inputs === null ? '03 판 목록을 읽는 중입니다.'
    : error ? `03 판을 읽지 못했습니다. ${error}`
    : !input ? '03 조명과 카메라의 판을 먼저 확정해 주세요.'
    : !take ? (kind === 'still' ? '이 03 판에 정지 계획이 없습니다.' : '03 컷 계획에서 동작 계획을 만들어 확정해 주세요.') : null)
  const send = (): void => {
    if (why || !input || !take) return
    p.onSend({ scope: 'all', takeId: take.id, input: { assetId: p.target.assetId, stageId: SCENE_STAGES.camera, version: input.version, hash: input.hash } }, input.version)
  }
  return (
    <section className="card">
      <h3>{kind === 'still' ? '정지 세트 렌더' : '동작 세트 렌더'}</h3>
      <div className="scene-render-fields">
        <label className="paint-field">
          입력 판
          <select value={input?.version ?? ''} disabled={!inputs?.length} onChange={(event) => { setVersion(Number(event.currentTarget.value)); setTakeId(null) }}>
            {inputs?.length ? inputs.map((row) => <option key={row.version} value={row.version}>03 조명과 카메라 v{row.version}</option>) :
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
      </div>
      <button type="button" className="btn btn-sm" disabled={!!why} onClick={send}>렌더 실행</button>
      <p className="hint why-slot">{why ?? '앱이 화면 밖에서 방향마다 렌더합니다. 결과를 비교한 뒤 작업본에 넣습니다.'}</p>
    </section>
  )
}
