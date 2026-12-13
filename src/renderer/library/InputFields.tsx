import { PROP_FINISH_STAGE } from '../../shared/kinds'
import type { AssetInputChoice, AssetOutputChoice, PictureSet, PictureSetDirection, PictureSetPick } from '../../shared/assetInputs'
import { DIRECTION_WORDS } from '../../shared/rig'
import type { InputVersionRef } from '../../shared/stages'

export type PictureSetFields = Pick<PictureSet, 'baseDirection' | 'loop'> & {
  directions: { id: PictureSetDirection; frames: { durationMs: number; png?: string | null }[] }[]
}

export interface DesignSelection {
  choice: AssetInputChoice
  set: PictureSetFields
  propPicture?: boolean
  propPalette?: string[]
}

export function allPictures(set: PictureSetFields, design: PictureSetPick['design'] = { direction: set.baseDirection, frame: 0 }): PictureSetPick {
  return {
    design,
    directions: set.directions.map(({ id, frames }) => ({
      id, frames: frames.map(({ durationMs }, frame) => ({ frame, durationMs }))
    })),
    loop: set.loop
  }
}

const directionWord = (id: PictureSetDirection) => id === 'single' ? '한 방향' : DIRECTION_WORDS[id]

export function PicturePickFields({ set, pick, onPick }: { set: PictureSetFields; pick: PictureSetPick; onPick: (pick: PictureSetPick) => void }) {
  const start = set.directions.find(({ id }) => id === pick.design.direction)!
  return <div className="kind-fields">
    <label>시안으로 넣을 컷 · {directionWord(start.id)}
      <select className="input" value={pick.design.frame} onChange={(event) => onPick({ ...pick, design: { direction: start.id, frame: Number(event.target.value) } })}>
        {start.frames.map(({ durationMs }, frame) => <option key={frame} value={frame}>{frame + 1}번째 컷 · {durationMs}ms</option>)}
      </select>
    </label>
    <p>뒤 단계에서 참고할 컷 (방향 그림, 동작 시간)</p>
    {set.directions.map(({ id, frames }) => <fieldset key={id} className="kind-fields">
      <legend>{directionWord(id)} 컷</legend>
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
    <p className="hint">시안으로 넣을 컷은 하나, 참고할 컷은 여러 개 고를 수 있습니다.</p>
  </div>
}

function versionKey(ref: InputVersionRef): string {
  return `${ref.assetId}/${ref.stageId}/${ref.version}/${ref.hash}`
}

export function DesignInput({ outputs, selected, onChange }: { outputs: AssetOutputChoice[]; selected: DesignSelection | null; onChange: (value: DesignSelection | null) => void }) {
  const choice = selected?.choice
  const value = choice ? versionKey(choice.version) : ''
  const sets = outputs.flatMap(({ assetId, name, output, version, kind, propPalette }) =>
    output?.shape === 'picture-set' && version ? [{ assetId, name, set: output.set, version, propPalette, propPicture: kind === 'prop' && version.stageId === PROP_FINISH_STAGE, key: versionKey(version) }] : [])
  const pinned = choice && !sets.some((row) => row.key === value) ? choice : null
  return <div className="kind-fields">
    <label htmlFor="new-design-source">시작할 그림</label>
    <select id="new-design-source" className="input" value={value} onChange={(event) => {
      if (event.target.value === value) return
      const row = sets.find(({ key }) => key === event.target.value)
      if (!row) return onChange(null)
      onChange({ choice: { slot: 'design', assetId: row.assetId, name: row.name, version: row.version, pick: allPictures(row.set) }, set: row.set, propPicture: row.propPicture, propPalette: row.propPalette })
    }}>
      <option value="">고르지 않음</option>
      {pinned ? <option value={value}>{pinned.name ?? pinned.assetId} · {pinned.version.version}판</option> : null}
      {sets.map(({ key, name, version }) => <option key={key} value={key}>{name} · {version.version}판</option>)}
    </select>
    {selected && !selected.propPicture && selected.choice.pick ? <PicturePickFields set={selected.set} pick={selected.choice.pick}
      onPick={(pick) => onChange({ ...selected, choice: { ...selected.choice, pick } })} /> : null}
    {sets.length === 0 && !pinned ? <p className="hint">확정한 그림 세트가 있으면 여기서 고를 수 있습니다.</p> : null}
  </div>
}
