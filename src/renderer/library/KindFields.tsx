import {
  ITEM_SIZES, kindSettingsProblem, propCanvas, type ItemSize, type KindSettings, type M6aKind, type PropLightColor, type PropLightRange, type PropView
} from '../../shared/kinds'
import { EffectSetTemplateFields } from '../effects/EffectSetTemplateFields'
import type { StageDefaults } from '../../shared/stages'

/** What the person typed for an item, prop or effect. Numbers stay text until 에셋 만들기 reads them. */
export interface KindForm {
  itemSize: ItemSize
  held: boolean
  madeFor: string
  cols: string
  rows: string
  heightAllowance: string
  /** Empty: the profile's tile when it is square, else 16. */
  tileSize: string
  /** Empty: from the profile (`side` → 옆모습, `top` → 탑다운). */
  view: PropView | ''
  shadow: boolean
  light: PropLightColor | 'none'
  lightRange: PropLightRange
  exitFrame: boolean
  frameWidth: string
  frameHeight: string
  frameCount: string
  durationMs: string
  loop: boolean
}

export const EMPTY_KIND_FORM: KindForm = {
  itemSize: 32, held: true, madeFor: '',
  cols: '1', rows: '1', heightAllowance: '1', tileSize: '', view: '', shadow: true, light: 'none', lightRange: 'medium', exitFrame: false,
  frameWidth: '32', frameHeight: '32', frameCount: '6', durationMs: '100', loop: true
}

const VIEW_NAMES: Record<PropView, string> = { side: '옆모습', 'top-down': '탑다운', quarter: '쿼터뷰' }
const RANGE_NAMES: Record<PropLightRange, string> = { small: '좁게', medium: '보통', large: '넓게' }

function profileTile(profile: StageDefaults | null): number {
  const tile = profile?.tileSize
  return tile && tile.width === tile.height ? tile.width : 16
}

function profileView(profile: StageDefaults | null): PropView {
  return profile?.view === 'top' ? 'top-down' : 'side'
}

const count = (text: string): number => (text.trim() === '' ? Number.NaN : Number(text))

/** The settings to send, or why they cannot be made yet. */
export function kindSettings(kind: M6aKind, form: KindForm, profile: StageDefaults | null): { settings: KindSettings; why: string | null } {
  const settings: KindSettings = kind === 'item'
    ? { kind, item: { size: form.itemSize, held: form.held, madeFor: form.held && form.madeFor ? form.madeFor : null } }
    : kind === 'prop'
      ? {
          kind,
          prop: {
            footprint: { cols: count(form.cols), rows: count(form.rows) },
            tileSize: form.tileSize.trim() ? count(form.tileSize) : profileTile(profile),
            heightAllowance: count(form.heightAllowance),
            shadow: form.shadow,
            view: form.view || profileView(profile),
            light: form.light === 'none' ? null : { color: form.light, range: form.lightRange },
            exitFrame: form.exitFrame
          }
        }
      : {
          kind,
          effect: { frameWidth: count(form.frameWidth), frameHeight: count(form.frameHeight), frameCount: count(form.frameCount), durationMs: count(form.durationMs), loop: form.loop }
        }
  return { settings, why: kindSettingsProblem(settings) }
}

function NumberField({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }): React.JSX.Element {
  return (
    <label className="size-field">
      <span className="hint">{label}</span>
      <input className="input input-sm" inputMode="numeric" aria-label={label} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value.replace(/[^0-9]/g, ''))} />
    </label>
  )
}

/**
 * 새 에셋의 종류별 칸. Shown in the place of the character's size fields; the box keeps one height for every kind
 * (`.kind-fields`), so picking a kind moves nothing below it.
 */
export function KindFields({ kind, form, onChange, profile, characters, effectSet, layered = false }: {
  kind: M6aKind
  form: KindForm
  onChange: (form: KindForm) => void
  profile: StageDefaults | null
  characters: { assetId: string; name: string }[]
  effectSet?: { root: string; name: string; gameId: string | null }
  /** M37b: a layered prop cannot be a door frame. */
  layered?: boolean
}): React.JSX.Element {
  if (effectSet) return <EffectSetTemplateFields {...effectSet} />
  const set = (patch: Partial<KindForm>): void => onChange({ ...form, ...patch })
  if (kind === 'item') {
    return (
      <div className="kind-fields">
        <div className="field-label">크기</div>
        <div className="pill-row">
          {ITEM_SIZES.map((size) => (
            <button key={size} type="button" className="pill" aria-pressed={form.itemSize === size} onClick={() => set({ itemSize: size })}>
              {size}×{size}
            </button>
          ))}
        </div>
        <div className="field-label">손에 드는지</div>
        <div className="pill-row">
          <button type="button" className="pill" aria-pressed={form.held} onClick={() => set({ held: true })}>손에 듦 (칼, 횃불)</button>
          <button type="button" className="pill" aria-pressed={!form.held} onClick={() => set({ held: false, madeFor: '' })}>들지 않음 (물약, 열쇠)</button>
        </div>
        <label className="field-label" htmlFor="new-made-for">들 캐릭터</label>
        <select id="new-made-for" className="input" value={form.madeFor} disabled={!form.held} onChange={(e) => set({ madeFor: e.target.value })}>
          <option value="">고르지 않음</option>
          {characters.map((c) => <option key={c.assetId} value={c.assetId}>{c.name}</option>)}
        </select>
        <p className="hint">
          {!form.held ? '손에 들지 않는 물건은 들 캐릭터를 고르지 않습니다.'
            : form.madeFor ? '고른 캐릭터에 맞춰 자세(내린 채 듦, 치켜듦, 내리치는 중간, 내리친 끝)를 만듭니다.'
              : characters.length ? '캐릭터를 고르면 그 캐릭터가 휘두를 자세 넷을 자세 단계에서 만듭니다.' : '이 라이브러리에 캐릭터가 없어 자세는 만들지 않습니다.'}
        </p>
      </div>
    )
  }
  if (kind === 'prop') {
    const { settings, why } = kindSettings('prop', form, profile)
    const canvas = settings.kind === 'prop' && !why ? propCanvas(settings.prop) : null
    const exitFrameWhy = layered ? ' (레이어 소품은 안 됨)' : form.cols !== '1' || form.rows !== '1' ? ' (바닥 1×1칸일 때만)' : ''
    return (
      <div className="kind-fields">
        <div className="field-label">차지하는 칸</div>
        <div className="size-row">
          <NumberField label="가로 칸" value={form.cols} onChange={(cols) => set({ cols, exitFrame: form.exitFrame && cols === '1' && form.rows === '1' })} />
          <NumberField label="세로 칸" value={form.rows} onChange={(rows) => set({ rows, exitFrame: form.exitFrame && form.cols === '1' && rows === '1' })} />
          <NumberField label="위쪽 여유" value={form.heightAllowance} onChange={(heightAllowance) => set({ heightAllowance })} />
        </div>
        <div className="size-row">
          <NumberField label="한 칸 px" placeholder={`${profileTile(profile)}`} value={form.tileSize} onChange={(tileSize) => set({ tileSize })} />
          <label className="size-field kind-wide">
            <span className="hint">시점</span>
            <select className="input input-sm" aria-label="시점" value={form.view === profileView(profile) ? '' : form.view} onChange={(e) => set({ view: e.target.value as PropView | '' })}>
              <option value="">게임 시점 따르기 ({VIEW_NAMES[profileView(profile)]})</option>
              {(Object.keys(VIEW_NAMES) as PropView[]).filter((view) => view !== profileView(profile)).map((view) => <option key={view} value={view}>{VIEW_NAMES[view]}</option>)}
            </select>
          </label>
        </div>
        <div className="field-label">빛</div>
        <div className="pill-row">
          <button type="button" className="pill" aria-pressed={form.light === 'none'} onClick={() => set({ light: 'none' })}>내지 않음</button>
          <button type="button" className="pill" aria-pressed={form.light === 'warm'} onClick={() => set({ light: 'warm' })}>따뜻한 색</button>
          <button type="button" className="pill" aria-pressed={form.light === 'white'} onClick={() => set({ light: 'white' })}>흰색</button>
          <select className="input input-sm kind-range" aria-label="빛 범위" value={form.lightRange} disabled={form.light === 'none'} onChange={(e) => set({ lightRange: e.target.value as PropLightRange })}>
            {(Object.keys(RANGE_NAMES) as PropLightRange[]).map((range) => <option key={range} value={range}>{RANGE_NAMES[range]}</option>)}
          </select>
        </div>
        <label className="check-line"><input type="checkbox" checked={form.shadow} onChange={(e) => set({ shadow: e.target.checked })} /> 그림자</label>
        <label className="check-line">
          <input type="checkbox" checked={form.exitFrame} disabled={!!exitFrameWhy} onChange={(e) => set({ exitFrame: e.target.checked })} /> 방 출구 문틀{exitFrameWhy}
        </label>
        <p className="hint">{why ?? (canvas ? `그림은 ${canvas.width}×${canvas.height}px입니다.` : '')}</p>
      </div>
    )
  }
  const { why } = kindSettings('effect', form, profile)
  return (
    <div className="kind-fields">
      <div className="field-label">프레임</div>
      <div className="size-row">
        <NumberField label="가로" value={form.frameWidth} onChange={(frameWidth) => set({ frameWidth })} />
        <NumberField label="세로" value={form.frameHeight} onChange={(frameHeight) => set({ frameHeight })} />
        <NumberField label="장 수" value={form.frameCount} onChange={(frameCount) => set({ frameCount })} />
      </div>
      <div className="size-row">
        <NumberField label="한 장 ms" value={form.durationMs} onChange={(durationMs) => set({ durationMs })} />
      </div>
      <div className="field-label">재생</div>
      <div className="pill-row">
        <button type="button" className="pill" aria-pressed={form.loop} onClick={() => set({ loop: true })}>반복</button>
        <button type="button" className="pill" aria-pressed={!form.loop} onClick={() => set({ loop: false })}>한 번 (마지막 장에서 멈춤)</button>
      </div>
      <p className="hint">{why ?? '프레임에서 장 수만큼 그리고, 시간은 장마다 타임라인에서 고칩니다.'}</p>
    </div>
  )
}
