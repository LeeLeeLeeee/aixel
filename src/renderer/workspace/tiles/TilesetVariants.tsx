import { useState, type Ref } from 'react'
import type { TileKindFinish } from '../../../shared/tileKinds'
import { TILESET_VARIANT_LIMIT } from '../../../shared/tileKinds'
import { IconButton } from '../../common/IconButton'

export type TilesetFinish = Extract<TileKindFinish, { kind: 'tileset' }>
export type VariantSide = keyof TilesetFinish['variants']

const SIDES = { upper: '위', lower: '아래' } as const
const sides = ['upper', 'lower'] as const
export const REBUILD_WEIGHTS_KEPT = '변형 비율 옮김'
export const REBUILD_WEIGHTS_LOST = '이전 비율을 옮기지 못함'

export function variantRow(finish: TilesetFinish, side: VariantSide) {
  const base = side === 'upper' ? finish.tiles[finish.tiles.length - 1] : finish.lower ?? finish.tiles[0]
  return [base, ...finish.variants[side]]
}

function variantWeights(finish: TilesetFinish, side: VariantSide): number[] {
  if (finish.weights) return finish.weights[side]
  // Match default_variant_weights in the Python exporter.
  const count = finish.variants[side].length
  const unit = count % 2 === 0 ? 1 : 2
  return [Math.max(1, Math.floor(3 * count * unit / 2)), ...Array<number>(count).fill(unit)]
}

function variantName(side: VariantSide, index: number): string {
  return `${SIDES[side]} ${index ? `변형 ${index}` : '기본'}`
}

export function TilesetVariantRows({ finish, names, picked, preview, uses, why, onPick, onAdd }: {
  finish: TilesetFinish
  names: Record<VariantSide, string | undefined>
  picked: string
  preview(id: string): string | undefined
  uses?(id: string): number
  why: string | null
  onPick(id: string): void
  onAdd(side: VariantSide): void
}): React.JSX.Element {
  return <div className="tw-variants">
    {sides.map((side) => {
      const title = `${SIDES[side]} 재질`
      const full = finish.variants[side].length >= TILESET_VARIANT_LIMIT
      const weights = variantWeights(finish, side)
      return <div key={side} className="tw-variant-row" role="group" aria-label={title}>
        <strong title={names[side]}>{title}{names[side] ? ` · ${names[side]}` : ''}</strong>
        <div className="tw-variant-tiles">
          {variantRow(finish, side).map((id, index) => {
            const name = variantName(side, index)
            const image = preview(id)
            const weight = weights[index]
            return <button key={id} type="button" className="tw-variant-tile" aria-label={name} aria-pressed={id === picked}
              title={`${name} · 비율 ${weight}${uses ? ` · 방에서 ${uses(id)}곳` : ''}`} onClick={() => onPick(id)}>
              <span className="tw-piece-cell">{image ? <img src={image} alt="" /> : null}</span>
              <span>{index ? `변형 ${index}` : '기본'}</span>
              <span className="tw-variant-weight">{weight}{id === picked ? ' · 고름' : ''}</span>
            </button>
          })}
          <div className="tw-variant-add">
            <IconButton icon="plus" label={`${SIDES[side]} 변형 더하기`}
              disabledWhy={full ? `한쪽에 ${TILESET_VARIANT_LIMIT}장까지` : why} onClick={() => onAdd(side)} />
            <span>{full ? `${TILESET_VARIANT_LIMIT}장 다 참` : ''}</span>
          </div>
        </div>
      </div>
    })}
  </div>
}

export function TilesetWeightControls({ finish, picked, why, input, onSave, onRemove }: {
  finish: TilesetFinish
  picked: string
  why: string | null
  input: Ref<HTMLInputElement>
  onSave(finish: TilesetFinish): void
  onRemove(side: VariantSide, id: string): void
}): React.JSX.Element {
  const side = sides.find((key) => variantRow(finish, key).includes(picked))
  const index = side ? variantRow(finish, side).indexOf(picked) : -1
  const weights = { upper: variantWeights(finish, 'upper'), lower: variantWeights(finish, 'lower') }
  const saved = side ? weights[side][index] : null
  const [typed, setTyped] = useState<string | null>(null)
  const value = typed ?? (saved === null ? '' : String(saved))
  const weight = Number(value)
  const sum = side ? weights[side].reduce((total, old, i) => total + (i === index ? weight : old), 0) : 0
  const editWhy = why ?? (!side ? '위·아래 줄에서 타일을 골라 주세요.' : null)
  const invalid = !/^\d+$/.test(value) ? '0 이상의 정수를 넣어 주세요.'
    : sum < 1 || sum > 0xffffffff ? '재질별 비율 합 · 1–4,294,967,295' : null
  const saveWhy = editWhy ?? invalid ?? (weight === saved ? '바뀐 비율 없음' : null)
  const removeWhy = why ?? (index === 0 ? '기본 타일은 지울 수 없음' : !side ? '지울 변형을 골라 주세요.' : null)
  const save = (): void => {
    if (!side || saveWhy) return
    onSave({ ...finish, weights: { ...weights, [side]: weights[side].map((old, i) => i === index ? weight : old) } })
  }
  return <form className="tw-weight-controls" aria-label="변형 비율" onSubmit={(event) => { event.preventDefault(); save() }}>
    <strong className="tw-variant-picked">{side ? variantName(side, index) : `조각 ${finish.tiles.indexOf(picked) + 1}`}</strong>
    <div className="tw-weight-chips">
      {['안 씀', '조금 1', '보통 2', '많이 4'].map((label, i) => {
        const ratio = [0, 1, 2, 4][i]
        return <button key={label} className="ws-btn" type="button" aria-pressed={value === String(ratio)}
          disabled={!!editWhy} title={editWhy ?? undefined} onClick={() => setTyped(String(ratio))}>{label}</button>
      })}
    </div>
    <input ref={input} className="ws-btn tw-weight-input" aria-label="직접 입력 비율" inputMode="numeric" type="text" value={value}
      disabled={!!editWhy} aria-invalid={!!side && typed !== null && !!invalid} onChange={(event) => setTyped(event.target.value)} />
    <button type="submit" className="ws-btn tw-weight-save" disabled={!!saveWhy} title={saveWhy ?? undefined}>비율 저장</button>
    <button type="button" className="ws-btn tw-variant-remove" disabled={!!removeWhy} title={removeWhy ?? undefined}
      onClick={() => { if (side) onRemove(side, picked) }}>지우기</button>
    {side && typed !== null && invalid ? <span className="tw-weight-error" role="alert">{invalid}</span> : null}
  </form>
}
