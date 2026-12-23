import type { ReactNode } from 'react'
import { MATERIAL_VARIANT_LIMIT, REPEAT_LABELS } from '../../../shared/tileKinds'
import type { StageDefaults } from '../../../shared/stages'
import { profileView, type TileForm } from '../TileFields'
import { boundsOf, cellAt, centered, groundMatrix, outline, project, unproject } from './geo'
import { clamp, DirectStage, Grip, Part, Pills, Tag, type Look, type Scene } from './stage'
import { heightOf, Person, scaleFor, sizeOf, SizePanel, sizeWork, VARIANT_FILLS, VariantStrip, variantWork } from './tileParts'
import { viewNow, viewpointScene } from './viewpoint'

/** 3×3 견본에 변형을 섞는 차례. */
const SAMPLE = [0, 1, 0, 2, 0, 3, 1, 3, 2]
const SAMPLE_FIVE = [0, 1, 0, 2, 0, 3, 4, 3, 2]
const CORNERS = [[-1, -1, 0], [2, -1, 0], [2, 2, 0], [-1, 2, 0]] as const
const REPEATS = Object.entries(REPEAT_LABELS) as [TileForm['repeat'], string][]
const armsOf = (repeat: TileForm['repeat']) => ({ x: repeat !== 'vertical', y: repeat !== 'horizontal' })
const repeatOf = (x: boolean, y: boolean): TileForm['repeat'] => (x && y ? 'both' : x ? 'horizontal' : 'vertical')

/** 새 재질: 가운데 칸의 모서리로 한 칸 크기, 견본의 끝으로 반복 방향, 아래 띠로 변형 수를 정합니다. */
export function MaterialStage({ value, onChange, sel, onSel, busy, game, startPicture, children }: {
  value: TileForm
  onChange: (value: TileForm) => void
  sel: string | null
  onSel: (sel: string | null) => void
  busy: boolean
  game: StageDefaults | null
  startPicture: string | null
  children?: ReactNode
}): React.JSX.Element {
  const pickOf = (form: TileForm) => ({ picked: form.view, game: profileView(game), hasGame: game !== null })
  const viewpoint = viewpointScene<TileForm>({ pickOf, put: (form, view) => ({ ...form, view }) })
  const scaleOf = (look: Look<TileForm>): number => look.free?.k ?? scaleFor(viewpoint.turnOf(look), CORNERS, sizeOf(look.value, game), game, 480, look.H - 260)
  const place = (look: Look<TileForm>) => {
    const { W, H } = look, m = groundMatrix(viewpoint.turnOf(look)), k = scaleOf(look), unit = k * sizeOf(look.value, game)
    return { m, k, unit, at: project(m, centered(m, unit, CORNERS, W / 2 + 40, (H - 160) / 2), unit) }
  }
  const size = sizeWork(game, 1, scaleOf, (form) => viewNow(pickOf(form)) === 'quarter'), variants = variantWork('variants', MATERIAL_VARIANT_LIMIT)

  const scene: Scene<TileForm> = {
    draw(look) {
      const { value: form, free, drag, W, H } = look, { k, at } = place(look), n = sizeOf(form, game), arms = armsOf(form.repeat)
      const { left, bottom } = boundsOf(cellAt(at, -1, -1, 3, 3)), middle = boundsOf(cellAt(at, 0, 0)), camera = viewNow(pickOf(form)), strip = { x: W / 2 - 52, y: H - 128 }
      const armX = at(free?.x ?? (arms.x ? 2 : 1), 0.5), armY = at(0.5, free?.y ?? (arms.y ? 2 : 1))
      return {
        hots: [['가운데 칸을 눌러 크기', ...at(0.5, 0.5)], ['둘레를 눌러 반복 방향', at(1.5, -0.5)[0] + 50, at(1.5, -0.5)[1]], ['끌면 변형 수', strip.x + 240, strip.y + 23], ['빈 곳을 끌면 시점', W / 2 + 400, H / 2 + 60]],
        svg: <>
          <rect className="new-clear" data-d="turn" x={0} y={0} width={W} height={H} />
          <Person camera={camera} x={left - 70} foot={bottom} k={k} height={heightOf(game)} />
          <Tag x={left - 70} y={bottom + 18} text={`기준 키 ${heightOf(game)}px`} />
          {SAMPLE.map((_, i) => [i % 3 - 1, Math.floor(i / 3) - 1] as const).filter(([x, y]) => (x && !arms.x) || (y && !arms.y))
            .map(([x, y]) => <path key={`${x}${y}`} className="new-cell-ghost" d={outline(cellAt(at, x, y))} />)}
          <Part id="repeat" drag="turn" label={`반복 방향 ${REPEAT_LABELS[form.repeat]}`} on={sel === 'repeat'}
            outline={<path d={outline(cellAt(at, arms.x ? -1 : 0, arms.y ? -1 : 0, arms.x ? 3 : 1, arms.y ? 3 : 1))} />}>
            {(form.variants === 5 ? SAMPLE_FIVE : SAMPLE).map((sample, i) => {
              const x = i % 3 - 1, y = Math.floor(i / 3) - 1, variant = sample % form.variants, [cx, cy] = at(x + 0.5, y + 0.5)
              if ((x && !arms.x) || (y && !arms.y)) return null
              return <g key={i}><path className="new-variant" style={{ fill: VARIANT_FILLS[variant] }} d={outline(cellAt(at, x, y))} />
                {form.variants > 1 ? <text x={cx} y={cy + 4} textAnchor="middle">{'ABCDE'[variant]}</text> : null}</g>
            })}
          </Part>
          {startPicture ? <image className="new-pixels new-through" href={startPicture} x={middle.left} y={middle.top} width={middle.right - middle.left} height={middle.bottom - middle.top} preserveAspectRatio="none" /> : null}
          <Part id="tile" drag="turn" label={`한 칸 ${n}×${n}px`} on={sel === 'tile'} outline={<path d={outline(cellAt(at, 0, 0))} />}>
            <path className="new-cell-middle" d={outline(cellAt(at, 0, 0))} />
          </Part>
          <Tag x={(middle.left + middle.right) / 2} y={Math.max(20, middle.top - 14)} text={`${n}×${n}px`} tone={sel === 'tile' ? 'hot' : ''} />
          {sel === 'tile' && drag !== 'turn' ? <Grip drag="size" x={at(1, 1)[0]} y={at(1, 1)[1]} label="한 칸 크기 끌기" text={`${n}px`} cursor="nwse-resize" /> : null}
          {sel === 'repeat' && drag !== 'turn' ? <>
            <Tag x={at(2, 0.5)[0] + 48} y={at(2, 0.5)[1]} text="가로" tone={arms.x ? 'hot' : 'dim'} /><Tag x={at(0.5, 2)[0]} y={at(0.5, 2)[1] + 26} text="세로" tone={arms.y ? 'hot' : 'dim'} />
            <Grip drag="arm:x" x={armX[0]} y={armX[1]} label="가로로 잇기" text={arms.x ? '이음' : '잇지 않음'} cursor="ew-resize" />
            <Grip drag="arm:y" x={armY[0]} y={armY[1]} label="세로로 잇기" text={arms.y ? '이음' : '잇지 않음'} cursor="ns-resize" />
          </> : null}
          <VariantStrip {...strip} count={form.variants} max={MATERIAL_VARIANT_LIMIT} free={free?.count} on={sel === 'variants'} />
          {viewpoint.tag(look, W / 2 + 40, Math.min(strip.y - 18, bottom + 48), onChange)}
        </>
      }
    },
    drags: {
      ...viewpoint.drags, ...size.drags, ...variants.drags,
      arm: (axis, look) => {
        const { m, unit } = place(look), { value: form } = look, on = armsOf(form.repeat), key = axis === 'x' ? 'x' : 'y'
        return {
          move(dx, dy) {
            const to = clamp((on[key] ? 2 : 1) + unproject(m, unit, dx, dy)[key === 'x' ? 0 : 1], 1, 2), next = { ...on, [key]: to > 1.5 }
            // 적어도 한 방향은 이어야 합니다.
            return { free: { [key]: to }, value: next.x || next.y ? { ...form, repeat: repeatOf(next.x, next.y) } : form }
          },
          rest: (next) => ({ [key]: armsOf(next.repeat)[key] ? 2 : 1 })
        }
      }
    },
    keys: {
      ...viewpoint.keys, ...size.keys, ...variants.keys,
      arm: (axis, dx, dy, _big, { value: form }) => {
        const next = { ...armsOf(form.repeat), [axis]: (dx || dy) > 0 }
        return next.x || next.y ? { ...form, repeat: repeatOf(next.x, next.y) } : null
      }
    },
    panel({ value: form }) {
      if (sel === 'view') return viewpoint.panel(form, onChange)
      if (sel === 'tile') return { title: '한 칸', body: <SizePanel form={form} game={game} busy={busy} onChange={onChange} /> }
      if (sel === 'repeat') return { title: '이어 붙이기', body: <Pills label="반복 방향" options={REPEATS} now={form.repeat} disabled={busy} onPick={(repeat) => onChange({ ...form, repeat })} /> }
      if (sel !== 'variants') return null
      return { title: '변형', body: <Pills label="변형 수" options={[1, 2, 3, 4, 5].map((count) => [count, `${count}가지`] as const)} now={form.variants} disabled={busy} onPick={(count) => onChange({ ...form, variants: count })} /> }
    }
  }
  return <DirectStage name="material" label="재질 미리 보기" scene={scene} value={value} sel={sel} busy={busy} onChange={onChange} onSel={onSel}>{children}</DirectStage>
}
