import { useState } from 'react'
import { pickPictureSet, type AssetInputView, type PictureSet, type PictureSetPick } from '../../shared/assetInputs'
import type { UpstreamChange } from '../../shared/stages'
import { allPictures, PicturePickFields } from '../library/InputFields'

export function AssetInputsCard({ root, inputs, changes, why, onChoose }: {
  root: string
  inputs: AssetInputView[]
  changes: UpstreamChange[]
  why: string | null
  onChoose: (key: string, choice: 'keep' | 'restart', pick?: PictureSetPick) => Promise<void>
}) {
  if (!inputs.length) return null
  return (
    <section className="card kind-card">
      <h3>다른 에셋의 입력</h3>
      {inputs.map((input) => {
        const change = changes.find((item) => item.asset?.slot === input.slot)
        return <InputRow key={`${input.slot}/${change?.latest.hash ?? ''}`} root={root} input={input} change={change} why={why} onChoose={onChoose} />
      })}
    </section>
  )
}

function InputRow({ root, input, change, why, onChoose }: {
  root: string
  input: AssetInputView
  change?: UpstreamChange
  why: string | null
  onChoose: Parameters<typeof AssetInputsCard>[0]['onChoose']
}) {
  const [selection, setSelection] = useState<{ set: PictureSet; pick: PictureSetPick } | null>(null)
  const [status, setStatus] = useState('')
  const restart = async (key: string): Promise<void> => {
    if (input.slot !== 'design') return onChoose(key, 'restart')
    if (selection) return onChoose(key, 'restart', selection.pick)
    setStatus('새 판의 컷을 읽는 중입니다.')
    const result = await window.aixelStageSetup.listAssetOutputs(root)
    if (!result.ok) return setStatus(result.error)
    const next = result.outputs.find((row) => row.assetId === input.source?.assetId)
    if (next?.version?.hash !== change?.latest.hash || next?.output?.shape !== 'picture-set') {
      return setStatus('새 판이 다시 바뀌었습니다. 화면을 다시 열어 주세요.')
    }
    try {
      if (!input.pick) throw new Error('새 판에서 쓸 방향과 컷을 골라 주세요.')
      pickPictureSet(next.output.set, input.pick)
    } catch (error) {
      setSelection({ set: next.output.set, pick: allPictures(next.output.set) })
      setStatus(error instanceof Error ? error.message : '새 판에서 쓸 방향과 컷을 골라 주세요.')
      return
    }
    setStatus('')
    await onChoose(key, 'restart')
  }
  return (
    <div className="kind-form">
      <p><strong>{input.label}</strong>{input.source ? ` · ${input.source.name}` : ''}</p>
      <p className="hint">{input.used ? `${input.used.version}판 사용 중` : '쓴 판 없음'} · {input.latest ? `최신 ${input.latest.version}판` : '최신 판 없음'}</p>
      {input.pick?.directions.map(({ id, frames }) => (
        <p className="hint" key={id}>{id} {frames.map(({ frame }) => frame + 1).join('·')}컷 · {frames.map(({ durationMs }) => durationMs).join(', ')}ms · {input.pick?.loop ? '반복' : '한 번'}</p>
      ))}
      <div className="asset-input-actions">
        {change?.key && change.asset ? (
          <>
            <p className="hint hint-warn">{change.asset.text}{change.outputChange === 'same-settings-rerender' ? ' · 설정 같음, 다시 렌더함' : ''}</p>
            {selection ? <PicturePickFields set={selection.set} pick={selection.pick} onPick={(pick) => setSelection({ ...selection, pick })} /> : null}
            <div className="run-actions">
              <button type="button" className="btn btn-sm" disabled={!!why} onClick={() => void onChoose(change.key!, 'keep')}>그대로 쓰기</button>
              <button type="button" className="btn btn-sm" disabled={!!why} onClick={() => void restart(change.key!)}>{selection ? '고른 컷으로 다시' : '새 판에서 다시'}</button>
            </div>
          </>
        ) : null}
      </div>
      <p className="hint hint-warn why-slot">{input.problem ?? why ?? status}</p>
    </div>
  )
}
