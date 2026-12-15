import { useEffect, useState } from 'react'
import type { PictureSet, PictureSetPick } from '../../../shared/assetInputs'
import { DIRECTION_WORDS } from '../../../shared/rig'
import { SCENE_STAGES } from '../../../shared/scene'
import type { InputVersionRef, StageTarget } from '../../../shared/stages'
import { allPictures } from '../../library/InputFields'

type Render = { name: string; version: InputVersionRef; set: PictureSet }

export function DesignRenderPicker({ target, onAdded, disabled }: {
  target: StageTarget
  onAdded: (message: string) => void
  disabled: boolean
}): React.JSX.Element {
  const [renders, setRenders] = useState<Render[] | null>(null)
  const [selected, setSelected] = useState('')
  const [cut, setCut] = useState<PictureSetPick['design'] | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  useEffect(() => {
    let live = true
    void window.aixelStageSetup.listAssetOutputs(target.root).then((r) => {
      if (!live) return
      if (!r.ok) return setError(r.error)
      setRenders(r.outputs.flatMap(({ name, version, output }) => version?.stageId === SCENE_STAGES.render && output?.shape === 'picture-set'
        ? [{ name, version, set: output.set }] : []))
    }, () => { if (live) setError('3D 렌더 목록을 읽지 못했습니다.') })
    return () => { live = false }
  }, [target.root])

  const render = renders?.find(({ version }) => version.assetId === selected)
  const frames = render?.set.directions.find(({ id }) => id === cut?.direction)?.frames ?? []
  useEffect(() => {
    let live = true
    setPreview(null)
    if (render && cut) void window.aixelStageSetup.designPreview(target.root, render.version, cut)
      .then((src) => { if (live) setPreview(src) }, () => { if (live) setError('렌더 그림을 읽지 못했습니다.') })
    return () => { live = false }
  }, [target.root, render, cut])

  const add = async (): Promise<void> => {
    if (!render || !cut) return
    setAdding(true)
    setError(null)
    try {
      const result = await window.aixelStages.addDesignRender(target, render.version, allPictures(render.set, cut))
      if (!result.ok) return setError(result.error)
      onAdded(result.message ?? '3D 렌더를 시안에 추가했습니다.')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setAdding(false)
    }
  }

  return <section className="dw-render" aria-label="3D 렌더에서 시안 추가">
    <label>3D 렌더 <select className="input" aria-label="3D 렌더" value={selected} disabled={adding} onChange={(event) => {
      const id = event.currentTarget.value
      const next = renders?.find(({ version }) => version.assetId === id)
      setSelected(id)
      setCut(next ? { direction: next.set.baseDirection, frame: 0 } : null)
    }}>
      <option value="">{renders ? renders.length ? '확정 렌더 고르기' : '확정 렌더 없음' : '목록 읽는 중'}</option>
      {renders?.map(({ version, name }) => <option key={version.assetId} value={version.assetId}>{name} · {version.version}판</option>)}
    </select></label>
    {render && cut ? <>
      <label>렌더 방향 <select className="input" aria-label="렌더 방향" value={cut.direction} disabled={adding} onChange={(event) => {
        const direction = render.set.directions.find(({ id }) => id === event.currentTarget.value)
        if (direction) setCut({ direction: direction.id, frame: 0 })
      }}>{render.set.directions.map(({ id }) => <option key={id} value={id}>{id === 'single' ? '한 방향' : DIRECTION_WORDS[id]}</option>)}</select></label>
      <label>렌더 컷 <select className="input" aria-label="렌더 컷" value={cut.frame} disabled={adding} onChange={(event) => setCut({ ...cut, frame: Number(event.currentTarget.value) })}>
        {frames.map(({ durationMs }, frame) => <option key={frame} value={frame}>{frame + 1}번째 컷 · {durationMs}ms</option>)}
      </select></label>
      {preview ? <img src={preview} alt="고른 3D 렌더 컷" /> : null}
      <button type="button" className="ws-btn" disabled={disabled || adding || !preview} onClick={() => void add()}>렌더를 시안으로 추가</button>
    </> : null}
    {error ? <p role="alert">{error}</p> : null}
  </section>
}
