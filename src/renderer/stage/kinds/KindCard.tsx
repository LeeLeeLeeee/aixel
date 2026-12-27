import type { FinishWrites } from '../../workspace/assets/useFinishQueue'
import { PROP_LIGHT_COLORS, PROP_LIGHT_NAMES, PROP_STATES, PROP_STATE_LABELS, WEAPON_POSES, WEAPON_POSE_LABELS, type EdgeBox, type KindFinish, type KindPanelView } from '../../../shared/kinds'
import type { CellPoint } from '../../../shared/stages'

const point = (p: CellPoint | null): string => (p ? `(${p.x}, ${p.y})` : '없음')

/** The finishing values in words, one row each. Empty before the first run. */
function rows(finish: KindFinish | null, view: KindPanelView): [string, string][] {
  if (view.panel === 'effect-frames') return [['프레임', '시간과 이음새']]
  if (!finish) return [['마무리 값', '실행 전']]
  if (finish.kind === 'item') return [['잡는 점', finish.grip ? point(finish.grip) : view.held ? '잡는 점 없음' : '손에 들지 않는 물건']]
  if (finish.kind === 'poses') return WEAPON_POSES.map((pose) => [WEAPON_POSE_LABELS[pose], `잡는 점 ${point(finish.poses[pose].grip)} · 끝점 ${point(finish.poses[pose].tip)}`])
  if (finish.kind === 'prop') {
    const { anchor, collision, light } = finish
    return [
      ['기준점', point(anchor)],
      ['부딪히는 영역', `왼쪽 ${collision.x}, 위 ${collision.y}, ${collision.width}×${collision.height}`],
      ['빛', light ? `${PROP_LIGHT_NAMES[light.color] ?? light.color} · ${point(light.at)}에서 반지름 ${light.radius}px` : '내지 않음']
    ]
  }
  if (finish.kind === 'material') return [['변형 만들기', finish.route === 'swatch' ? '견본에서 자름' : '한 장에서 만듦']]
  if (finish.kind === 'tileset') return [['타일', `${finish.tiles.length}장`]]
  if (finish.kind === 'wall') return [['벽 조각', finish.pieces ? '높은 조각과 낮은 조각' : '조각 만들기 전']]
  if (finish.kind === 'door') return [['문틀', '네 방향']]
  if (finish.kind === 'states') return PROP_STATES.flatMap((state) => finish.states[state] ? [[PROP_STATE_LABELS[state], '그림 있음'] as [string, string]] : [])
  return [['기준점', point(finish.anchor)], ['재생', finish.loop ? '반복' : '한 번']]
}

const TITLES: Record<KindPanelView['panel'], string> = {
  material: '재질 변형', tileset: '타일과 변형', wall: '벽 조각', door: '문틀 벌', 'tile-motion': '움직임',
  item: '마무리 · 아이템', poses: '자세 넷', prop: '마무리 · 소품', 'effect-frames': '이펙트 프레임', effect: '마무리 · 이펙트', layers: '레이어 편집', states: '상태 그림'
}

// ── 값 고치기 ──

/** How a value is picked on the picture: a cell (잡는 점), a cell corner (기준점, 빛 자리: 0–width), or a dragged box. */
export type PickKind = 'cell' | 'edge' | 'box'

/** One value the person can type: a point 「x, y」 (empty: none yet), a box 「x, y, 너비, 높이」, or 반복. */
export interface Field {
  key: string
  label: string
  kind: 'point' | 'box' | 'loop' | 'light-on' | 'light-color' | 'light-radius'
  /** A point that may stay empty (06 before its points are marked, a held item before its grip is set). */
  empty: boolean
  value: string
  /** How to pick it on the stage picture, or null where the picture is not the value's own (06 shows one cut). */
  pick: PickKind | null
}

const pointText = (p: CellPoint | null): string => (p ? `${p.x}, ${p.y}` : '')
export const boxText = (b: EdgeBox): string => `${b.x}, ${b.y}, ${b.width}, ${b.height}`

type PropFinish = Extract<KindFinish, { kind: 'prop' }>

export function propLightFor(finish: PropFinish, lastLight: PropFinish['light'] = null): NonNullable<PropFinish['light']> {
  return finish.light ?? lastLight ?? { at: finish.anchor, radius: 96, color: PROP_LIGHT_COLORS.warm }
}

export function fieldsOf(finish: KindFinish, view: KindPanelView, values: Record<string, string> = {}, lastLight: PropFinish['light'] = null): Field[] {
  const point = (key: string, label: string, p: CellPoint | null, pick: PickKind | null, empty = false): Field =>
    ({ key, label, kind: 'point', empty, value: pointText(p), pick })
  if (finish.kind === 'item') return [
    ...(finish.grip || view.held ? [point('grip', '잡는 점', finish.grip, 'cell', true)] : []),
    point('anchor', '기준점', finish.anchor ?? null, 'edge', true)
  ]
  if (finish.kind === 'poses') {
    return WEAPON_POSES.flatMap((pose) => [
      point(`${pose}.grip`, `${WEAPON_POSE_LABELS[pose]} · 잡는 점`, finish.poses[pose].grip, null, true),
      point(`${pose}.tip`, `${WEAPON_POSE_LABELS[pose]} · 끝점`, finish.poses[pose].tip, null, true)
    ])
  }
  if (finish.kind === 'prop') {
    const light = propLightFor(finish, lastLight)
    return [
      point('anchor', '기준점', finish.anchor, 'edge'),
      { key: 'collision', label: '부딪히는 영역', kind: 'box', empty: false, value: boxText(finish.collision), pick: 'box' },
      { key: 'lightOn', label: '빛', kind: 'light-on', empty: false, value: String(finish.light !== null), pick: null },
      ...((values.lightOn ?? String(finish.light !== null)) === 'true' ? [
        { key: 'lightColor', label: '빛 색', kind: 'light-color' as const, empty: false, value: light.color, pick: null },
        { key: 'lightRadius', label: '빛 반지름 (px)', kind: 'light-radius' as const, empty: false, value: String(light.radius), pick: null },
        point('light', '빛 자리', light.at, 'edge')
      ] : [])
    ]
  }
  if (finish.kind !== 'effect') return []
  return [point('anchor', '기준점', finish.anchor, 'edge'), { key: 'loop', label: '반복', kind: 'loop', empty: false, value: String(finish.loop), pick: null }]
}

/** Whole numbers from 「7, 20」 or 「7 20」, or null when the text is not `count` of them. */
export function numbers(text: string, count: number): number[] | null {
  const parts = text.trim().split(/[\s,]+/).filter(Boolean)
  if (parts.length !== count || parts.some((part) => !/^-?\d+$/.test(part))) return null
  return parts.map(Number)
}

/** The finish with the typed values, or why it cannot be read. */
function build(finish: KindFinish, fields: Field[], values: Record<string, string>): KindFinish | string {
  const next = structuredClone(finish)
  for (const field of fields) {
    const text = values[field.key] ?? field.value
    if (field.kind === 'loop') {
      if (next.kind === 'effect') next.loop = text === 'true'
      continue
    }
    if (next.kind === 'prop') {
      if (field.kind === 'light-on') {
        next.light = text === 'true' ? propLightFor(next) : null
        continue
      }
      if (field.kind === 'light-color' && next.light) {
        next.light.color = text
        continue
      }
      if (field.kind === 'light-radius' && next.light) {
        const radius = Number(text)
        if (!Number.isFinite(radius) || radius <= 0) return '빛 반지름은 0보다 커야 합니다.'
        next.light.radius = radius
        continue
      }
    }
    if (field.kind === 'box') {
      const box = numbers(text, 4)
      if (!box) return `${field.label} · x, y, 너비, 높이를 정수로 입력`
      if (next.kind === 'prop') next.collision = { x: box[0], y: box[1], width: box[2], height: box[3] }
      continue
    }
    const xy = field.empty && !text.trim() ? null : numbers(text, 2)
    if (!xy && !(field.empty && !text.trim())) return `${field.label} · x, y를 정수로 입력`
    const at = xy ? { x: xy[0], y: xy[1] } : null
    if (next.kind === 'item') {
      if (field.key === 'grip') next.grip = at
      else if (at || text !== field.value) next.anchor = at
    }
    if (next.kind === 'poses') {
      const [pose, which] = field.key.split('.')
      const cell = next.poses[WEAPON_POSES.find((p) => p === pose) ?? 'held']
      if (which === 'grip') cell.grip = at
      else cell.tip = at
    }
    if (next.kind === 'prop' && at) {
      if (field.key === 'anchor') next.anchor = at
      else if (next.light) next.light = { ...next.light, at }
    }
    if (next.kind === 'effect' && at) next.anchor = at
  }
  return next
}

export interface FinishEditing {
  lastLight: PropFinish['light']
  rememberLight: (light: NonNullable<PropFinish['light']>) => void
  /** Why the values cannot be saved now (no draft yet, busy), or null. */
  why: string | null
  onSave: (finish: KindFinish) => void
  /** The typed values by field key (kept by the stage screen, so a pick on the picture can fill them). */
  values: Record<string, string>
  setValues: (values: Record<string, string>) => void
  /** The field being picked on the picture, or null. */
  picking: string | null
  onPick: (field: Field | null) => void
  /** Why 「되돌리기」 is off, or null. */
  undoWhy: string | null
  onUndo: () => void
  /** The same saves for a workspace that changes values on the picture and queues them (`useFinishQueue`). */
  writes: FinishWrites
}

/** Typed finishing values, saved as one undoable edit (`setFinish`). The stage screen resets them when the values change. */
function FinishForm({ finish, view, edit }: { finish: KindFinish; view: KindPanelView; edit: FinishEditing }): React.JSX.Element | null {
  const { values, setValues } = edit
  const fields = fieldsOf(finish, view, values, edit.lastLight)
  const changed = fields.some((field) => values[field.key] !== undefined && values[field.key] !== field.value)
  const next = build(finish, fields, values)
  const why = edit.why ?? (typeof next === 'string' ? next : changed ? null : '변경 없음')
  const picking = fields.find((field) => field.key === edit.picking) ?? null
  const suggested = view.suggestedCollision
  const suggestedText = suggested ? boxText(suggested) : null
  const defaultText = view.defaultCollision ? boxText(view.defaultCollision) : null
  const collisionNow = values.collision ?? (finish.kind === 'prop' ? boxText(finish.collision) : '')
  const unsaved = unsavedText(fields, values)
  return (
    <div className="kind-form">
      {fields.map((field) => (
        <label key={field.key} className="kind-field">
          <span className="hint">{field.label}</span>
          {field.kind === 'loop' || field.kind === 'light-on' || field.kind === 'light-color' ? (
            <select className="input input-sm" value={values[field.key] ?? field.value} onChange={(e) => {
              if (field.kind === 'light-on' && e.target.value === 'false' && picking?.key === 'light') edit.onPick(null)
              setValues({ ...values, [field.key]: e.target.value })
            }}>
              {field.kind === 'light-color' ? <>
                <option value={PROP_LIGHT_COLORS.warm}>따뜻한 색</option>
                <option value={PROP_LIGHT_COLORS.white}>흰색</option>
                {!Object.values<string>(PROP_LIGHT_COLORS).includes(field.value) ? <option value={field.value}>기존 색 ({field.value})</option> : null}
              </> : <>
                <option value="true">{field.kind === 'loop' ? '반복' : '켬'}</option>
                <option value="false">{field.kind === 'loop' ? '한 번' : '끔'}</option>
              </>}
            </select>
          ) : (
            <span className="kind-field-row">
              <input className="input input-sm mono" value={values[field.key] ?? field.value} inputMode={field.kind === 'light-radius' ? 'decimal' : undefined} placeholder={field.kind === 'light-radius' ? '96' : field.kind === 'box' ? 'x, y, 너비, 높이' : field.empty ? '아직 없음 · x, y' : 'x, y'}
                onChange={(e) => setValues({ ...values, [field.key]: e.target.value })} />
              {field.pick ? (
                <button type="button" className="btn btn-sm" aria-pressed={picking?.key === field.key} disabled={edit.why !== null}
                  onClick={() => edit.onPick(picking?.key === field.key ? null : field)}>
                  {picking?.key === field.key ? '다 찍음' : '그림에서 찍기'}
                </button>
              ) : null}
            </span>
          )}
        </label>
      ))}
      <div className="run-actions">
        <button type="button" className="btn btn-sm" disabled={why !== null} onClick={() => typeof next !== 'string' && edit.onSave(next)}>
          마무리 값 저장
        </button>
        {suggestedText && finish.kind === 'prop' ? (
          <button type="button" className="btn btn-sm" disabled={edit.why !== null || (values.collision ?? boxText(finish.collision)) === suggestedText}
            onClick={() => setValues({ ...values, collision: suggestedText })}>
            제안 영역 쓰기
          </button>
        ) : null}
        {defaultText && finish.kind === 'prop' ? (
          <button type="button" className="btn btn-sm" disabled={edit.why !== null || collisionNow === defaultText}
            onClick={() => setValues({ ...values, collision: defaultText })}>
            {view.defaultCollision!.height === view.tileSize ? '기본 영역(맨 아래 한 칸)으로' : '기본 영역(바닥 칸)으로'}
          </button>
        ) : null}
        <button type="button" className="btn btn-sm" disabled={!changed} onClick={() => { if (picking) edit.onPick(null); setValues({}) }}>
          입력 취소
        </button>
        <button type="button" className="btn btn-sm" disabled={edit.undoWhy !== null} onClick={edit.onUndo}>
          {view.lastFinishEdit ? `되돌리기 · ${view.lastFinishEdit}` : '되돌리기'}
        </button>
      </div>
      <p className="hint why-slot">{edit.why ?? (typeof next === 'string' ? next : picking ? pickText(picking) : why ?? unsaved)}</p>
      <p className="hint why-slot">{edit.undoWhy ?? ''}</p>
    </div>
  )
}

/** W65: the typed values not saved yet, against the saved ones above (「저장 안 한 값: 빛 반지름 (px) 96 → 80」), or ''. */
export function unsavedText(fields: Field[], values: Record<string, string>): string {
  const word = (field: Field, text: string): string => field.kind === 'light-on' ? (text === 'true' ? '켬' : '끔')
    : field.kind === 'loop' ? (text === 'true' ? '반복' : '한 번') : text.trim() || '없음'
  const changes = fields.filter((field) => values[field.key] !== undefined && values[field.key] !== field.value)
    .map((field) => `${field.label} ${word(field, field.value)} → ${word(field, values[field.key])}`)
  return changes.length ? `저장 안 한 값: ${changes.join(', ')}` : ''
}

/** What to do on the picture while a value is being picked. */
export function pickText(field: Field): string {
  if (field.pick === 'box') return `${field.label} · 그림 위에서 영역을 끄세요.`
  if (field.pick === 'edge') return `${field.label} · 칸 모서리를 누르세요.`
  return `${field.label} · 그림에서 칸을 누르세요.`
}

/**
 * The kind panel of 05 마무리, 06 자세 and 04 프레임 (`StageView.kindPanel`): the finishing values in words, a form to
 * change them (`setFinish`), and the review pictures the finishing script drew. `form` false: the workspace changes the
 * values itself, on the picture and beside it.
 */
export function KindCard({ view, edit, form = true }: { view: KindPanelView; edit: FinishEditing | null; form?: boolean }): React.JSX.Element {
  const suggested = view.suggestedCollision
  return (
    <section className="card kind-card">
      <p className="strong">{TITLES[view.panel]}{view.finish && edit && fieldsOf(view.finish, view).length ? ' · 저장된 값' : ''}</p>
      <dl className="kind-rows">
        {rows(view.finish, view).map(([label, value]) => (
          <div key={label} className="kind-row">
            <dt className="hint">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
        {view.tileSize ? (
          <div className="kind-row">
            <dt className="hint">한 칸</dt>
            <dd>{view.tileSize}px 격자</dd>
          </div>
        ) : null}
        {suggested ? (
          <div className="kind-row">
            <dt className="hint">제안 영역</dt>
            <dd>{`왼쪽 ${suggested.x}, 위 ${suggested.y}, ${suggested.width}×${suggested.height}`}</dd>
          </div>
        ) : null}
      </dl>
      {form && view.finish && edit ? <FinishForm finish={view.finish} view={view} edit={edit} /> : null}
      {view.review.length ? (
        <div className="kind-review">
          {view.review.map(({ label, image }) => {
            const pose = view.panel === 'poses' && WEAPON_POSES.find((name) => label.startsWith(`${name} · `))
            const caption = pose ? WEAPON_POSE_LABELS[pose] + label.slice(pose.length) : label
            return <figure key={label} className="kind-figure">
              <img src={image} alt={caption} />
              <figcaption className="hint">{caption}</figcaption>
            </figure>
          })}
        </div>
      ) : null}
    </section>
  )
}
