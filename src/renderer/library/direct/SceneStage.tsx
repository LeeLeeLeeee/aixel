import type { ReactNode } from 'react'
import type { AssetViewpoint } from '../../../shared/mannequin'
import { SCENE_DIRECTION_AZIMUTH, SCENE_DIRECTIONS, type SceneDirectionId, type SceneView } from '../../../shared/scene'
import type { StageDefaults } from '../../../shared/stages'
import { DIRECTION_WORDS } from '../../scene/sceneValues'
import { profileView } from '../TileFields'
import type { Point } from './geo'
import { clamp, DirectStage, Grip, Part, Pills, Tag, type Look, type Scene } from './stage'
import { Person } from './tileParts'
import { viewNow, viewpointScene } from './viewpoint'

/** 3D로 들여올 때 정하는 값. `view`가 빈 글이면 게임 시점(게임이 없으면 탑다운), `base`가 null이면 첫 방향입니다. */
export interface SceneForm { view: SceneView | ''; eight: boolean; base: SceneDirectionId | null }
export const EMPTY_SCENE: SceneForm = { view: '', eight: false, base: null }
const pickOf = (form: SceneForm, game: StageDefaults | null) => ({ picked: form.view, game: game ? profileView(game) : 'top-down' as AssetViewpoint, hasGame: game !== null })
export function sceneImport(form: SceneForm, game: StageDefaults | null): { view: SceneView; directions: readonly SceneDirectionId[]; base: SceneDirectionId } {
  const view = viewNow(pickOf(form, game))
  const directions: readonly SceneDirectionId[] = SCENE_DIRECTIONS[view].slice(0, view === 'side' ? 1 : form.eight ? 8 : 4)
  return { view, directions, base: form.base && directions.includes(form.base) ? form.base : directions[0] }
}

/** 시점(0 옆모습, 1 쿼터뷰, 2 탑다운)에 따라 보이는 고리의 납작한 정도. */
const flatOf = (turn: number): number => (turn < 1 ? 0.06 + (0.42 - 0.06) * clamp(turn, 0, 1) : 0.42 + (0.6 - 0.42) * clamp(turn - 1, 0, 1))
const COUNTS = [[false, '4', '4방향'], [true, '8', '8방향']] as const

/** 3D 가져오기: 모델 둘레의 고리에서 기준 방향을, 아래 띠에서 방향 수를 정합니다. */
export function SceneStage({ value, onChange, sel, onSel, busy, game, file, children }: {
  value: SceneForm
  onChange: (value: SceneForm) => void
  sel: string | null
  onSel: (sel: string | null) => void
  busy: boolean
  game: StageDefaults | null
  /** 고른 GLB의 이름. */
  file: string | null
  children?: ReactNode
}): React.JSX.Element {
  const viewpoint = viewpointScene<SceneForm>({ pickOf: (form) => pickOf(form, game), put: (form, view) => ({ ...form, view }) })
  const ring = (look: Look<SceneForm>) => {
    const { W, H } = look, r = Math.min(210, H / 2 - 90), cy = H / 2 + 20, flat = flatOf(viewpoint.turnOf(look))
    return { r, cy, flat, at: (id: SceneDirectionId): Point => {
      const angle = ((id === 'single' ? SCENE_DIRECTION_AZIMUTH.e : SCENE_DIRECTION_AZIMUTH[id]) * Math.PI) / 180
      return [W / 2 - Math.sin(angle) * r, cy + Math.cos(angle) * r * flat]
    } }
  }
  const scene: Scene<SceneForm> = {
    draw(look) {
      const { value: form, free, W, H } = look, { view, directions, base } = sceneImport(form, game), { r, cy, flat, at } = ring(look)
      const [x, y] = free?.x === undefined ? at(base) : [free.x, free.y]
      return {
        hots: [['빈 곳을 끌면 시점', W / 2 + 330, H / 2 - 40], ...(directions.length > 1 ? [['점을 끌면 기준 방향', x, y - 26] as const] : [])],
        svg: <>
          <rect className="new-clear" data-d="turn" x={0} y={0} width={W} height={H} />
          <ellipse className="new-ring" cx={W / 2} cy={cy} rx={r} ry={r * flat} />
          <Person camera={view} x={W / 2} foot={cy + 12} k={1} height={H / 2 - 40} opacity={file ? 1 : 0.35} />
          {directions.filter((id) => id !== base).map((id) => <g key={id} className="new-point" data-p="" data-k={`p-${id}`} tabIndex={0} role="button" aria-label={`기준 방향 ${DIRECTION_WORDS[id]}`}
            onClick={() => { if (!busy) { onChange({ ...form, base: id }); onSel('base') } }}>
            <circle className="new-clear" cx={at(id)[0]} cy={at(id)[1]} r={16} /><circle className="new-direction" cx={at(id)[0]} cy={at(id)[1]} r={7} />
          </g>)}
          <Part id="base" drag={directions.length > 1 ? 'base' : undefined} label={`지금 기준 방향 ${DIRECTION_WORDS[base]}`} on={sel === 'base'} outline={<circle cx={x} cy={y} r={14} />}>
            <circle className="new-direction" data-base cx={x} cy={y} r={7} />
          </Part>
          {directions.length > 1 ? <Grip drag="base" x={x} y={y} label="기준 방향 끌기" text={DIRECTION_WORDS[base]} round /> : null}
          <Tag x={x} y={y + 28} text={directions.length > 1 ? `기준 ${DIRECTION_WORDS[base]}` : '오른쪽 한 방향'} tone={sel === 'base' ? 'hot' : ''} />
          {viewpoint.tag(look, W / 2, Math.min(H - 138, cy + r * flat + 48), onChange)}
        </>
      }
    },
    drags: {
      ...viewpoint.drags,
      base: (_arg, look) => {
        const { directions, base } = sceneImport(look.value, game), { at } = ring(look), [x0, y0] = at(base)
        if (directions.length < 2) return null
        return {
          move(dx, dy) {
            const far = (id: SceneDirectionId): number => Math.hypot(at(id)[0] - x0 - dx, at(id)[1] - y0 - dy)
            return { free: { x: x0 + dx, y: y0 + dy }, value: { ...look.value, base: directions.reduce((a, b) => (far(b) < far(a) ? b : a)) } }
          },
          rest: (next) => { const [x, y] = at(sceneImport(next, game).base); return { x, y } }
        }
      }
    },
    keys: {
      ...viewpoint.keys,
      base: (_arg, dx, dy, _big, { value: form }) => {
        const { directions, base } = sceneImport(form, game)
        const around = [...directions].sort((a, b) => SCENE_DIRECTION_AZIMUTH[a] - SCENE_DIRECTION_AZIMUTH[b])
        return { ...form, base: around[(around.indexOf(base) + (dx || dy) + around.length) % around.length] }
      }
    },
    panel({ value: form }) {
      if (sel === 'view') return viewpoint.panel(form, onChange)
      const { directions, base } = sceneImport(form, game)
      if (sel !== 'base' || directions.length < 2) return null
      return { title: '방향', body: <Pills label="기준 방향" options={directions.map((id) => [id, DIRECTION_WORDS[id]] as const)} now={base} disabled={busy} onPick={(id) => onChange({ ...form, base: id })} /> }
    }
  }
  const { view } = sceneImport(value, game)
  return <DirectStage name="scene" label="3D 가져오기" scene={scene} value={value} sel={sel} busy={busy} onChange={onChange} onSel={onSel}>
    <div className="new-strip" role="group" aria-label="방향 수">
      {view === 'side' ? <button type="button" aria-pressed disabled><b aria-hidden="true">1</b><span>한 방향</span></button>
        : COUNTS.map(([eight, mark, text]) => <button key={mark} type="button" aria-pressed={value.eight === eight} disabled={busy} title={eight ? '게임 등록은 4방향' : undefined}
          onClick={() => { if (value.eight !== eight) onChange({ ...value, eight }) }}><b aria-hidden="true">{mark}</b><span>{text}</span></button>)}
    </div>
    {children}
  </DirectStage>
}
