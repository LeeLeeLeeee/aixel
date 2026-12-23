import type { AssetOutputChoice } from '../../../shared/assetInputs'
import type { AssetViewpoint } from '../../../shared/mannequin'
import { NO_PROFILE_DEFAULTS, type StageDefaults } from '../../../shared/stages'
import { NumberField } from '../KindFields'
import { defaultSize, groupedByGame, oversizedCell, SIZE_STEPS, type TileForm } from '../TileFields'
import { CELLS } from './figure'
import { boundsOf, groundMatrix, type Point, type Project } from './geo'
import { holderAt } from './ItemStage'
import { clamp, Grip, near, Part, Pills, Tag, type Look, type Scene } from './stage'

export const VARIANT_FILLS = ['#355452', '#51465c', '#67543b', '#40506a', '#5a4148']
export const heightOf = (game: StageDefaults | null): number => game?.characterHeight ?? NO_PROFILE_DEFAULTS.characterHeight

export const sizeOf = (form: TileForm, game: StageDefaults | null): number => (form.size ? clamp(Math.round(Number(form.size)) || 8, 8, 64) : defaultSize(game))
const withSize = (form: TileForm, size: number, game: StageDefaults | null): TileForm => ({ ...form, size: size === defaultSize(game) ? '' : String(size) })

/** 게임 1px의 화면 크기. 견본(칸 단위 귀퉁이)과 옆에 선 캐릭터가 함께 들어오게 합니다. */
export function scaleFor(turn: number, corners: readonly (readonly [number, number, number])[], size: number, game: StageDefaults | null, width: number, height: number): number {
  const [a, b, c, d] = groundMatrix(turn)
  const { left, right, top, bottom } = boundsOf(corners.map(([x, y, z]): Point => [a * x + b * y, c * x + d * y - z]))
  return Math.min(8, width / ((right - left) * size), height / ((bottom - top) * size), height / heightOf(game))
}

/** 모서리를 끌거나 방향키로 정하는 한 칸 크기. `cells`는 1px 커질 때 모서리가 움직이는 칸 수입니다. */
export function sizeWork(game: StageDefaults | null, cells: number, scaleOf: (look: Look<TileForm>) => number, isQuarter: (form: TileForm) => boolean): Pick<Scene<TileForm>, 'drags' | 'keys'> {
  return {
    drags: {
      size: (_arg, look) => {
        const k = scaleOf(look), start = sizeOf(look.value, game), even = isQuarter(look.value) ? 2 : 1
        return {
          move(dx, dy, fine) {
            const raw = start + (dx + dy) / k / cells, step = near(raw, SIZE_STEPS)
            const size = !fine && Math.abs(step - raw) < 1.3 ? step : Math.round(raw / even) * even
            return { free: { k }, value: withSize(look.value, clamp(size, 8, 64), game) }
          },
          rest: (next) => ({ k: scaleOf({ ...look, value: next, free: null }) })
        }
      }
    },
    keys: {
      size: (_arg, dx, dy, big, { value }) => {
        const size = sizeOf(value, game), up = dx || dy
        const next = big ? clamp(size + up * 2, 8, 64) : up > 0 ? SIZE_STEPS.find((step) => step > size) : SIZE_STEPS.findLast((step) => step < size)
        return next === undefined ? null : withSize(value, next, game)
      }
    }
  }
}
export function SizePanel({ form, game, busy, onChange }: { form: TileForm; game: StageDefaults | null; busy: boolean; onChange: (form: TileForm) => void }): React.JSX.Element {
  const base = defaultSize(game), size = sizeOf(form, game)
  return <fieldset disabled={busy}>
    <Pills label="한 칸 크기" now={form.size === String(base) ? '' : form.size} onPick={(next) => onChange({ ...form, size: next })}
      options={[['', `게임 기본 ${base}px`], ...SIZE_STEPS.filter((step) => step !== base).map((step) => [String(step), `${step}px`] as const)]} />
    <NumberField label="한 칸 크기 직접 (px)" placeholder={String(base)} value={form.size} onChange={(next) => onChange({ ...form, size: next.slice(0, 2) })} />
    <p className="hint">한 칸 {size}×{size}px · 기준 키 {heightOf(game)}px</p>
  </fieldset>
}

/** 견본과 같은 비율로 선 캐릭터. */
export function Person({ camera, x, foot, k, height, opacity = 0.5 }: { camera: AssetViewpoint; x: number; foot: number; k: number; height: number; opacity?: number }): React.JSX.Element | null {
  const { src, all } = holderAt(camera), scale = (height * k) / (all.bottom - all.top)
  return src ? <image className="new-pixels new-through" href={src} opacity={opacity} x={x - ((all.left + all.right) / 2) * scale} y={foot - all.bottom * scale} width={CELLS * scale} height={CELLS * scale} /> : null
}

/** 섞어 쓸 변형의 장 수. 띠의 끝을 끌어 1장부터 `max`장까지로 정합니다. */
const VARIANT = 46
export function VariantStrip({ x, y, count, max, free, on }: { x: number; y: number; count: number; max: number; free: number | undefined; on: boolean }): React.JSX.Element {
  const cells = (from: number, to: number, ghost: boolean) => Array.from({ length: to - from }, (_, i) => from + i).map((i) => <g key={i}>
    <rect className={ghost ? 'new-cell-ghost' : 'new-variant'} x={x + i * VARIANT + 2} y={y + 2} width={VARIANT - 4} height={VARIANT - 4} rx={4} style={ghost ? undefined : { fill: VARIANT_FILLS[i] }} />
    {ghost ? null : <text x={x + (i + 0.5) * VARIANT} y={y + VARIANT / 2 + 4} textAnchor="middle">{'ABCDE'[i]}</text>}
  </g>)
  return <>
    {on ? cells(count, max, true) : null}
    <Part id="variants" drag="count" label={`변형 ${count}장`} on={on} cursor="ew-resize" outline={<rect x={x - 2} y={y - 2} width={count * VARIANT + 4} height={VARIANT + 4} rx={4} />}>{cells(0, count, false)}</Part>
    <Tag x={x + Math.max(count, 1.6) * VARIANT / 2} y={y + VARIANT + 16} text={`변형 ${count}장`} tone={on ? 'hot' : ''} />
    {on ? <Grip drag="count" x={x + (free ?? count * VARIANT)} y={y + VARIANT / 2} label="변형 수 끌기" text={`${count}장`} cursor="ew-resize" /> : null}
  </>
}
export function variantWork(field: 'variants' | 'wallVariants', max: number): Pick<Scene<TileForm>, 'drags' | 'keys'> {
  return {
    drags: {
      count: (_arg, { value }) => ({
        move(dx) {
          const count = clamp(value[field] * VARIANT + dx, VARIANT, VARIANT * max)
          return { free: { count }, value: { ...value, [field]: Math.round(count / VARIANT) } }
        },
        rest: (next) => ({ count: next[field] * VARIANT })
      })
    },
    keys: { count: (_arg, dx, dy, _big, { value }) => ({ ...value, [field]: clamp(value[field] + (dx || -dy), 1, max) }) }
  }
}

// ── 다른 에셋의 재질 ──
export const rowKey = (row: AssetOutputChoice | null | undefined): string => (row ? `${row.assetId}/${row.version?.version}` : '')
const colorsOf = (row: AssetOutputChoice): string[] => {
  const colors = row.output?.shape === 'picture' ? row.output.palette : []
  return [0, 1, 2].map((i) => colors[Math.floor((i * colors.length) / 3)] ?? '#59616f')
}
const Texture = ({ colors: [base, mid, dark] }: { colors: string[] }): React.JSX.Element =>
  <><path fill={base} d="M0 0h16v16H0z" /><path fill={mid} d="M0 0h8v5H0zM9 6h7v5H9z" /><path fill={dark} d="M2 12h9v4H2z" /></>
export const Swatch = ({ row }: { row: AssetOutputChoice }): React.JSX.Element => <svg viewBox="0 0 16 16" aria-hidden="true"><Texture colors={colorsOf(row)} /></svg>
/** 고른 재질의 색으로 칠할 무늬. `url(#new-m-<id>)`로 씁니다. */
export const Pattern = ({ id, row, at }: {
  id: string; row: AssetOutputChoice | null | undefined
  /** 바닥이면 칸의 자리를 따라 눕히고, 벽이면 한 칸의 화면 크기만 씁니다. */
  at: Project | number
}): React.JSX.Element | null => {
  if (!row) return null
  const [[ox, oy], [ax, ay], [bx, by]] = typeof at === 'number' ? [[0, 0], [at, 0], [0, at]] : [at(0, 0), at(1, 0), at(0, 1)]
  return <pattern id={`new-m-${id}`} width={16} height={16} patternUnits="userSpaceOnUse" patternTransform={`matrix(${[ax - ox, ay - oy, bx - ox, by - oy].map((n) => n / 16).join(' ')} ${ox} ${oy})`}><Texture colors={colorsOf(row)} /></pattern>
}
export const paint = (id: string, row: AssetOutputChoice | null | undefined, plain: string): string => (row ? `url(#new-m-${id})` : plain)

/** 그림 위에 바로 적는 칸. */
export const InPlace = ({ x, y, zone, label, holder, value, max, busy, onChange, ...rest }: {
  x: number; y: number; zone?: string; label: string; holder: string; value: string; max: number; busy: boolean; onChange: (value: string) => void
} & Pick<React.AriaAttributes, 'aria-invalid' | 'aria-describedby'>): React.JSX.Element =>
  <input className="input new-in-place" data-zone={zone} style={{ left: x, top: y }} aria-label={label} placeholder={holder} maxLength={max} value={value} disabled={busy} {...rest} onChange={(event) => onChange(event.target.value)} />

/** 재질이나 벽 세트를 고르는 목록. 이 게임의 것이 먼저 오게 게임과 시점으로 묶습니다. */
export function RowSelect({ label, rows, none, value, game, profiles, disabled, words, invalid, onPick, describedBy }: {
  label: string; rows: readonly AssetOutputChoice[]; none: string; value: AssetOutputChoice | null | undefined; game: StageDefaults | null; profiles: readonly StageDefaults[]; disabled: boolean
  words?: (row: AssetOutputChoice) => string; invalid?: boolean; onPick: (row: AssetOutputChoice | null) => void; describedBy?: string
}): React.JSX.Element {
  return <><span className="field-label" aria-hidden="true">{label}</span><select className="input" aria-label={label} aria-invalid={invalid || undefined} aria-describedby={describedBy} value={rowKey(value)} disabled={disabled}
    onChange={(event) => onPick(rows.find((row) => rowKey(row) === event.target.value) ?? null)}>
    <option value="">{none}</option>
    {groupedByGame(rows, game, profiles).map(([name, group]) => <optgroup key={name} label={name}>
      {group.map((row) => <option key={rowKey(row)} value={rowKey(row)}>{words?.(row) ?? `${row.name} · ${row.version?.version}판`}</option>)}
    </optgroup>)}
  </select></>
}

/** 칸보다 큰 재질을 고르면 줄이지 않고, 그 재질을 참고로 칸 크기에 새로 그리게 합니다(W185). */
export function RedrawMaterial({ row, reference, size, part, busy, onRedraw, onDrop }: { row: AssetOutputChoice | null | undefined; reference: AssetOutputChoice | null | undefined; size: number
  part: '벽' | '문짝'; busy: boolean; onRedraw: (row: AssetOutputChoice) => void; onDrop: () => void }): React.JSX.Element | null {
  const cell = oversizedCell(row, size)
  if (row && cell) return <div className="new-redraw" role="status">
    <p className="hint hint-warn">이 재질은 {cell}칸입니다.</p>
    <button type="button" className="btn btn-sm" disabled={busy} onClick={() => onRedraw(row)}>{size}칸 {part}에 맞게 새로 그리기</button>
  </div>
  return !row && reference ? <p className="hint new-redraw">참고 재질 · {reference.name} <button type="button" className="btn btn-sm" disabled={busy} onClick={onDrop}>빼기</button></p> : null
}
