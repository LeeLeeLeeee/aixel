import type { AssetInputChoice, AssetOutputChoice, PictureSet, PictureSetPick } from '../../shared/assetInputs'

export function allPictures(set: PictureSet): PictureSetPick {
  return {
    design: { direction: set.baseDirection, frame: 0 },
    directions: set.directions.map(({ id, frames }) => ({
      id, frames: frames.map(({ durationMs }, frame) => ({ frame, durationMs }))
    })),
    loop: set.loop
  }
}

export function PicturePickFields({ set, pick, onPick }: { set: PictureSet; pick: PictureSetPick; onPick: (pick: PictureSetPick) => void }) {
  const base = set.directions.find(({ id }) => id === set.baseDirection)!
  return <div className="kind-fields">
    <label>시작 그림 · {base.id}
      <select className="input" value={pick.design.frame} onChange={(event) => onPick({ ...pick, design: { direction: base.id, frame: Number(event.target.value) } })}>
        {base.frames.map(({ durationMs }, frame) => <option key={frame} value={frame}>{frame + 1}번째 컷 · {durationMs}ms</option>)}
      </select>
    </label>
    {set.directions.map(({ id, frames }) => <fieldset key={id} className="kind-fields">
      <legend>{id} 컷</legend>
      <div className="pill-row">
        {frames.map(({ durationMs }, frame) => <label key={frame}>
          <input type="checkbox" checked={pick.directions.find((row) => row.id === id)?.frames.some((item) => item.frame === frame) ?? false}
            onChange={(event) => {
              const selected = new Set(pick.directions.find((row) => row.id === id)?.frames.map((item) => item.frame))
              if (event.target.checked) selected.add(frame)
              else selected.delete(frame)
              const next = frames.flatMap((item, index) => selected.has(index) ? [{ frame: index, durationMs: item.durationMs }] : [])
              onPick({ ...pick, directions: set.directions.flatMap((row) => {
                if (row.id === id) return next.length ? [{ id, frames: next }] : []
                const old = pick.directions.find((group) => group.id === row.id)
                return old ? [old] : []
              }) })
            }} /> {frame + 1} · {durationMs}ms
        </label>)}
      </div>
    </fieldset>)}
  </div>
}

export function DesignInput({ outputs, choice, selectedSet, onChange }: { outputs: AssetOutputChoice[]; choice: AssetInputChoice | null; selectedSet: PictureSet | null; onChange: (value: AssetInputChoice | null, set?: PictureSet | null) => void }) {
  const sets = outputs.filter((row) => row.output?.shape === 'picture-set' && row.version)
  return <div className="kind-fields">
    <label htmlFor="new-design-source">디자인 입력</label>
    <select id="new-design-source" className="input" value={choice?.assetId ?? ''} onChange={(event) => {
      const row = sets.find(({ assetId }) => assetId === event.target.value)
      if (row?.version && row.output?.shape === 'picture-set') {
        onChange({ slot: 'design', assetId: row.assetId, version: row.version, pick: allPictures(row.output.set) }, row.output.set)
      } else onChange(null, null)
    }}>
      <option value="">고르지 않음</option>
      {sets.map(({ assetId, name, version }) => <option key={assetId} value={assetId}>{name} · v{choice?.assetId === assetId ? choice.version.version : version?.version}</option>)}
    </select>
    {choice?.pick && selectedSet ? <PicturePickFields set={selectedSet} pick={choice.pick} onPick={(pick) => onChange({ ...choice, pick })} /> : null}
    {sets.length === 0 ? <p className="hint">확정한 그림 세트가 있으면 여기서 고를 수 있습니다.</p> : null}
  </div>
}
