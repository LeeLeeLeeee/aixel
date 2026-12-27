import {
  EXIT_SIDES, EXIT_STATES, kindSettingsProblem, type EffectPlacement, type ItemSize, type KindSettings, type M6aKind, type PropLightColor, type PropLightRange, type PropView
} from '../../shared/kinds'
import type { AssetViewpoint } from '../../shared/mannequin'
import type { StageDefaults } from '../../shared/stages'

/** What the person typed for an item, prop or effect. Numbers stay text until 에셋 만들기 reads them. */
export interface KindForm {
  itemSize: ItemSize
  held: boolean
  madeFor: string
  /** Empty: the game's viewpoint. A prop's own is `view`. */
  itemView: AssetViewpoint | ''
  effectPlacement?: EffectPlacement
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
  suggestTiming?: boolean
}

export const EMPTY_KIND_FORM: KindForm = {
  itemSize: 32, held: true, madeFor: '', itemView: '', effectView: '',
  cols: '1', rows: '1', heightAllowance: '1', tileSize: '', view: '', light: 'none', lightRange: 'medium', exitFrame: false, exitSide: '', exitState: '', exitSet: '', exitFloor: false,
  frameWidth: '32', frameHeight: '32', frameCount: '6', durationMs: '100', loop: false, suggestTiming: true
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
          effect: { frameWidth: count(form.frameWidth), frameHeight: count(form.frameHeight), frameCount: count(form.frameCount), durationMs: count(form.durationMs), loop: form.loop,
            ...(form.effectPlacement && { placement: form.effectPlacement }),
            ...(!form.loop && count(form.frameCount) > 1 && form.suggestTiming && { suggestTiming: true }) }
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
