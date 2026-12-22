import {
  EXIT_SIDES, EXIT_STATES, exitSidesOf, ITEM_SIZES, kindSettingsProblem, propCanvas, type ItemSize, type KindSettings, type M6aKind, type PropLightColor, type PropLightRange, type PropView
} from '../../shared/kinds'
import { EffectSetTemplateFields } from '../effects/EffectSetTemplateFields'
import type { AssetViewpoint } from '../../shared/mannequin'
import type { StageDefaults } from '../../shared/stages'
import { lengthInCells } from '../../shared/pixelSize'

/** What the person typed for an item, prop or effect. Numbers stay text until 에셋 만들기 reads them. */
export interface KindForm {
  itemSize: ItemSize
  held: boolean
  madeFor: string
  /** Empty: the game's viewpoint. A prop's own is `view`. */
  itemView: AssetViewpoint | ''
  effectView: AssetViewpoint | ''
  cols: string
  rows: string
  heightAllowance: string
  /** Empty: the profile's tile when it is square, else 16. */
  tileSize: string
  /** Empty: from the profile (`side` → 옆모습, `top` → 탑다운). */
  view: PropView | ''
  light: PropLightColor | 'none'
  lightRange: PropLightRange
  exitFrame: boolean
  exitSide: keyof typeof EXIT_SIDES | ''
  exitState: keyof typeof EXIT_STATES | ''
  exitSet: string
  /** W95 「바닥에 눕힘」: a top-down door frame drawn flat with the box walls. */
  exitFloor: boolean
  frameWidth: string
  frameHeight: string
  frameCount: string
  durationMs: string
  loop: boolean
}

export const EMPTY_KIND_FORM: KindForm = {
  itemSize: 32, held: true, madeFor: '', itemView: '', effectView: '',
  cols: '1', rows: '1', heightAllowance: '1', tileSize: '', view: '', light: 'none', lightRange: 'medium', exitFrame: false, exitSide: '', exitState: '', exitSet: '', exitFloor: false,
  frameWidth: '32', frameHeight: '32', frameCount: '6', durationMs: '100', loop: true
}

export const VIEW_NAMES: Record<PropView, string> = { side: '옆모습', 'top-down': '탑다운', quarter: '쿼터뷰' }
export const RANGE_NAMES: Record<PropLightRange, string> = { small: '좁게', medium: '보통', large: '넓게' }

export function profileTile(profile: StageDefaults | null): number {
  const tile = profile?.tileSize
  return tile && tile.width === tile.height ? tile.width : 16
}

function profileView(profile: StageDefaults | null): PropView {
  return profile?.camera ?? (profile?.view === 'top' ? 'top-down' : 'side')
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
            view: form.view || profileView(profile),
            light: form.light === 'none' ? null : { color: form.light, range: form.lightRange },
            exitFrame: form.exitFrame,
            ...(form.exitFrame && {
              ...(form.exitSide && { exitSide: form.exitSide }),
              ...(form.exitState && { exitState: form.exitState }),
              ...(form.exitSet.trim() && { exitSet: form.exitSet.trim() }),
              ...(form.exitFloor && { exitLayer: 'floor' as const })
            })
          }
        }
      : {
          kind,
          effect: { frameWidth: count(form.frameWidth), frameHeight: count(form.frameHeight), frameCount: count(form.frameCount), durationMs: count(form.durationMs), loop: form.loop }
        }
  return { settings, why: kindSettingsProblem(settings) }
}

export function NumberField({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }): React.JSX.Element {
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
export function KindFields({ kind, form, onChange, profile, characters, effectSet, layered = false, exitSetTaken, onRecommendDoor }: {
  kind: M6aKind
  form: KindForm
  onChange: (form: KindForm) => void
  profile: StageDefaults | null
  characters: { assetId: string; name: string }[]
  effectSet?: Parameters<typeof EffectSetTemplateFields>[0]
  /** M37b: a layered prop cannot be a door frame. */
  layered?: boolean
  exitSetTaken?: string | null
  onRecommendDoor?: () => void
}): React.JSX.Element {
  if (effectSet) return <EffectSetTemplateFields {...effectSet} />
  const set = (patch: Partial<KindForm>): void => onChange({ ...form, ...patch })
  if (kind === 'item') {
    const maxLongSide = form.itemSize - 2
    return (
      <div className="kind-fields">
        <div className="field-label">캔버스 크기</div>
        <div className="pill-row">
          {ITEM_SIZES.map((size) => (
            <button key={size} type="button" className="pill" aria-pressed={form.itemSize === size} onClick={() => set({ itemSize: size })}>
              {size}×{size}px
            </button>
          ))}
        </div>
        <p className="hint">긴 변 최대 {maxLongSide}px{profile?.tileSize ? ` · ${lengthInCells(maxLongSide, profile.tileSize, true)}` : ''}</p>
        <div className="field-label">손에 들기</div>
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
          {!form.held ? '' : form.madeFor ? '자세 4개' : characters.length ? '' : '캐릭터 없음'}
        </p>
      </div>
    )
  }
  if (kind === 'prop') {
    const { settings, why } = kindSettings('prop', form, profile)
    const canvas = settings.kind === 'prop' && !why ? propCanvas(settings.prop) : null
    const top = (form.view || profileView(profile)) === 'top-down'
    const exitFrameWhy = layered ? ' (레이어 소품은 안 됨)' : form.cols !== '1' || form.rows !== '1' ? ' (바닥 1×1칸일 때만)' : ''
    return (
      <div className="kind-fields">
        <div className="field-label">차지하는 칸</div>
        <div className="size-row">
          <NumberField label="가로 칸" value={form.cols} onChange={(cols) => set({ cols, exitFrame: form.exitFrame && cols === '1' && form.rows === '1' })} />
          <NumberField label="세로 칸" value={form.rows} onChange={(rows) => set({ rows, exitFrame: form.exitFrame && form.cols === '1' && rows === '1' })} />
          {form.exitFrame && top ? <label className="size-field">
            <span className="hint">앞면 높이 (칸)</span>
            <select className="input input-sm" value={form.heightAllowance} onChange={(e) => set({ heightAllowance: e.target.value })}>
              {form.heightAllowance !== '0' && form.heightAllowance !== '1' && <option value={form.heightAllowance}>높이 선택</option>}
              <option value="0">1</option><option value="1">2</option>
            </select>
          </label> : <NumberField label="위쪽 여유" value={form.heightAllowance} onChange={(heightAllowance) => set({ heightAllowance })} />}
        </div>
        <div className="size-row">
          <NumberField label="한 칸 px" placeholder={`${profileTile(profile)}`} value={form.tileSize} onChange={(tileSize) => set({ tileSize })} />
          <label className="size-field kind-wide">
            <span className="hint">시점</span>
            <select className="input input-sm" aria-label="시점" value={form.view === profileView(profile) ? '' : form.view} onChange={(e) => {
              const view = e.target.value as PropView | ''
              // W95: the right frame and 바닥에 눕힘 are top-down only; another view drops them with their fields.
              set({ view, ...((view || profileView(profile)) !== 'top-down' && { exitFloor: false, ...(form.exitSide === 'side-right' && { exitSide: '' as const }) }) })
            }}>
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
        <div className="exit-frame-choice">
          <label className="check-line">
            <input type="checkbox" checked={form.exitFrame} disabled={!!exitFrameWhy} onChange={(e) => set({
              exitFrame: e.target.checked, exitFloor: false,
              ...(top && { heightAllowance: e.target.checked ? '0' : EMPTY_KIND_FORM.heightAllowance })
            })} /> 방 출구 문틀{exitFrameWhy}
          </label>
          {onRecommendDoor && !exitFrameWhy ? <div className="exit-frame-choice" style={form.exitFrame ? undefined : { visibility: 'hidden' }}>
            <span className="hint">맞는 벽 세트 있음</span>
            <button type="button" className="btn btn-sm" onClick={onRecommendDoor}>문틀 벌 만들기</button>
          </div> : null}
        </div>
        {form.exitFrame && top ? <label className="check-line">
          <input type="checkbox" checked={form.exitFloor} onChange={(e) => set({ exitFloor: e.target.checked, ...(e.target.checked && { heightAllowance: '0' }) })} /> 바닥에 눕힘
        </label> : null}
        {form.exitFrame ? <div className="size-row">
          <label className="size-field"><span className="hint">문틀 방향</span>
            <select className="input input-sm" value={form.exitSide} onChange={(e) => set({ exitSide: e.target.value as KindForm['exitSide'] })}>
              <option value="">미지정</option>
              {exitSidesOf(form.view || profileView(profile)).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="size-field"><span className="hint">문틀 상태</span>
            <select className="input input-sm" value={form.exitState} onChange={(e) => set({ exitState: e.target.value as KindForm['exitState'] })}>
              <option value="">미지정</option>
              {Object.entries(EXIT_STATES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="size-field kind-wide"><span className="hint">문틀 벌 이름</span>
            <input className="input input-sm" aria-describedby="prop-set-name-note" aria-invalid={!!exitSetTaken} value={form.exitSet} maxLength={32} onChange={(e) => set({ exitSet: e.target.value })} />
          </label>
          <p className="hint kind-wide exit-set-note" id="prop-set-name-note" aria-live="polite" title={exitSetTaken ?? undefined}>{exitSetTaken}</p>
        </div> : null}
        <p className="hint">{why ?? (canvas ? `캔버스 ${canvas.width}×${canvas.height}px` : '')}</p>
      </div>
    )
  }
  // W99 g3 (B18): a wrong 컷 value is said once, on the bar under the form beside 만들기.
  return (
    <div className="kind-fields">
      <div className="field-label">컷</div>
      <div className="size-row">
        <NumberField label="가로" value={form.frameWidth} onChange={(frameWidth) => set({ frameWidth })} />
        <NumberField label="세로" value={form.frameHeight} onChange={(frameHeight) => set({ frameHeight })} />
        <NumberField label="컷 수" value={form.frameCount} onChange={(frameCount) => set({ frameCount })} />
      </div>
      <div className="size-row">
        <NumberField label="한 컷 (ms)" value={form.durationMs} onChange={(durationMs) => set({ durationMs })} />
      </div>
      <div className="field-label">재생</div>
      <div className="pill-row">
        <button type="button" className="pill" aria-pressed={form.loop} onClick={() => set({ loop: true })}>반복</button>
        <button type="button" className="pill" aria-pressed={!form.loop} onClick={() => set({ loop: false })}>한 번</button>
      </div>
    </div>
  )
}
