import type { ReactNode } from 'react'
import type { GameScene } from '../../../shared/gameScene'
import { heroLabel } from '../GameScene'
import { sceneHero } from './ItemStage'
import { SceneBackdrop, sceneFrame } from './SceneBackdrop'
import { EXIT_STATES, exitSidesOf, propCanvas, type PropLightRange } from '../../../shared/kinds'
import { assetViewpoint } from '../../../shared/mannequin'
import type { StageDefaults } from '../../../shared/stages'
import { EMPTY_KIND_FORM, kindSettings, NumberField, profileTile, RANGE_NAMES, type KindForm } from '../KindFields'
import { boundsOf, cellAt, centered, groundMatrix, outline, project, unproject, type Point } from './geo'
import { Beside, Choices, clamp, DirectStage, Grip, near, Part, Pills, Tag, type Look, type Scene } from './stage'
import { viewNow, viewpointScene } from './viewpoint'

/** 게임에서 빛이 닿는 반지름(px). core/methods/paint/export.ts와 같은 값입니다. */
const REACH: Record<PropLightRange, number> = { small: 64, medium: 96, large: 128 }
const RANGES = Object.keys(REACH) as PropLightRange[]
const LIGHT_COLORS = { warm: '#ffc773', white: '#ffffff' } as const
const LIGHTS = [['none', '내지 않음'], ['warm', '따뜻한 색'], ['white', '흰색']] as const
const STATES = Object.entries(EXIT_STATES) as [keyof typeof EXIT_STATES, string][]
const ROOM = 120
/** 적는 중인 칸은 비거나 범위를 벗어날 수 있어 그릴 때만 맞춥니다. */
const drawn = (text: string, min: number, max: number): number => clamp(Math.round(Number(text)) || min, min, max)

/** 새 소품: 바닥의 변과 모서리로 칸, 윗변으로 여유, 전구로 빛, 작은 방의 벽으로 출구 문틀을 정합니다. */
export function PropStage({ value, onChange, sel, onSel, busy, game, gameScene, layered, exitSetTaken, onRecommendDoor, startPicture, templatePanel, children }: {
  value: KindForm
  onChange: (value: KindForm) => void
  sel: string | null
  onSel: (sel: string | null) => void
  busy: boolean
  game: StageDefaults | null
  gameScene: GameScene
  /** M37b: 레이어 소품은 문틀이 될 수 없습니다. */
  layered: boolean
  exitSetTaken: string | null
  onRecommendDoor?: () => void
  startPicture: string | null
  templatePanel: ReactNode
  children?: ReactNode
}): React.JSX.Element {
  const pickOf = (form: KindForm) => ({ picked: form.view, game: assetViewpoint(game), hasGame: game !== null })
  const viewOf = (form: KindForm) => viewNow(pickOf(form))
  const viewpoint = viewpointScene<KindForm>({
    pickOf,
    // W95: 오른쪽 문틀과 바닥에 눕힘은 탑다운에만 있어 다른 시점으로 가면 함께 뺍니다.
    put: (form, view) => ({ ...form, view, ...(viewNow({ ...pickOf(form), picked: view }) !== 'top-down' && { exitFloor: false, ...(form.exitSide === 'side-right' && { exitSide: '' as const }) }) })
  })
  const cellsOf = (form: KindForm) => ({ cols: drawn(form.cols, 1, 8), rows: drawn(form.rows, 1, 8), up: drawn(form.heightAllowance, 0, 8), tile: form.tileSize.trim() ? drawn(form.tileSize, 8, 64) : profileTile(game) })
  const resize = (form: KindForm, cols: string, rows: string): KindForm => ({ ...form, cols, rows, exitFrame: form.exitFrame && cols === '1' && rows === '1' })
  const upMax = (form: KindForm): number => (form.exitFrame && viewOf(form) === 'top-down' ? 1 : 8)
  const exitWhy = (form: KindForm): string | null => (layered ? '레이어 소품은 안 됨' : form.cols !== '1' || form.rows !== '1' ? '바닥 1×1칸일 때만' : null)
  const setExit = (form: KindForm, on: boolean): KindForm => (form.exitFrame === on ? form : {
    ...form, exitFrame: on, exitFloor: false, ...(viewOf(form) === 'top-down' && { heightAllowance: on ? '0' : EMPTY_KIND_FORM.heightAllowance })
  })
  /** 문을 붙인 벽. 빈 글은 벽에서 뗀 것입니다. */
  const hang = (form: KindForm, side: KindForm['exitSide']): KindForm => ({ ...setExit(form, side !== ''), exitSide: side, ...(side && { exitState: form.exitState || 'closed' }) })
  const canvasOf = (form: KindForm) => {
    const { settings, why } = kindSettings('prop', form, game)
    return { why, canvas: settings.kind === 'prop' && !why ? propCanvas(settings.prop) : null }
  }

  const place = (look: Look<KindForm>) => {
    const { cols, rows, up, tile } = cellsOf(look.value), { W, H, free } = look, m = groundMatrix(viewpoint.turnOf(look))
    const corners: (readonly [number, number, number])[] = [[0, 0, up], [cols, 0, up], [0, rows, 0], [cols, rows, 0], [0, 0, 0], [cols, 0, 0], [0, rows, up]]
    const size = boundsOf(corners.map((corner) => project(m, [0, 0], 1)(...corner)))
    const fit = Math.min(340 / (size.right - size.left), (H - 290) / (size.bottom - size.top)) / tile
    const frame = sceneFrame(gameScene, W, H, Math.min(fit, (H - 220) / gameScene.snapshot.height))
    const unit = free?.unit ?? frame.px * tile
    const origin: Point = free?.unit === undefined
      ? centered(m, unit, corners, W / 2 + 86, frame.foot - (size.bottom - size.top) * unit / 2)
      : [free.ox, free.oy]
    const at = project(m, origin, unit)
    return { cols, rows, up, tile, m, unit, origin, at, foot: frame.foot, lamp: at(cols / 2, rows / 2, up ? up * 0.6 : 0.2), perPx: unit / tile, corners }
  }
  const hold = (look: Look<KindForm>) => {
    const { unit, origin: [ox, oy] } = place({ ...look, free: null })
    return { unit, ox, oy }
  }
  const room = (H: number) => ({ x: 70, y: H / 2 - 120 })
  const doorAt = (H: number, side: KindForm['exitSide'] | 'off'): Point => {
    const { x, y } = room(H), c = ROOM / 2
    return ({ up: [x + c, y], down: [x + c, y + ROOM], side: [x, y + c], 'side-right': [x + ROOM, y + c], '': [x + c, y], off: [x + c, y + ROOM + 52] } as const)[side]
  }
  const sideName = (form: KindForm): string => exitSidesOf(viewOf(form)).find(([side]) => side === form.exitSide)?.[1] ?? '미지정'

  const scene: Scene<KindForm> = {
    draw(look) {
      const { value: form, free, drag, W, H } = look, { cols, rows, up, at, lamp, perPx, foot } = place(look), turn = viewpoint.turnOf(look)
      const heroX = W / 2 - 142
      const { image } = sceneHero(gameScene, viewOf(form), heroX, foot, perPx)
      const flat = turn < 0.5 || turn > 1.5
      const box = boundsOf([at(0, 0, up), at(cols, 0, up), at(cols, 0), at(cols, rows), at(0, rows), flat ? at(0, 0) : at(0, rows, up)])
      const { left, right, top, bottom } = box, middle = (left + right) / 2, { canvas } = canvasOf(form)
      const lit = form.light !== 'none', color = form.light === 'none' ? '#262626' : LIGHT_COLORS[form.light]
      const bulb: Point = [right + 40, top + 14], why = exitWhy(form), corner = room(H)
      const door: Point = free?.doorX === undefined ? doorAt(H, form.exitFrame ? form.exitSide : 'off') : [free.doorX, free.doorY]
      const sizing = drag !== null && ['cols', 'rows', 'both', 'up'].includes(drag)
      const reach: Point = free?.lightX === undefined ? [lamp[0] + (form.light === 'none' ? 34 : REACH[form.lightRange] * perPx), lamp[1]] : [free.lightX, free.lightY]
      return {
        hots: [['누르면 칸 손잡이', middle, bottom - 12], ['전구를 끌면 내는 빛', bulb[0] + 76, bulb[1]], ['빈 곳을 끌면 시점', W / 2 + 200, H / 2 + 120],
          ...(why ? [] : [['문을 벽에 붙이면 출구 문틀', door[0] + 40, door[1] - 34] as const])],
        svg: <>
          <defs><radialGradient id="new-light"><stop offset="0" stopColor={color} stopOpacity=".45" /><stop offset="1" stopColor={color} stopOpacity="0" /></radialGradient></defs>
          <rect className="new-clear" data-d="turn" x={0} y={0} width={W} height={H} />
          <SceneBackdrop key={gameScene.snapshot.background} scene={gameScene} W={W} foot={foot} px={perPx} />
          <image className="new-pixels new-through" {...image} />
          <Tag x={heroX} y={foot + 18} text={heroLabel(gameScene)} />
          {form.light !== 'none' ? <circle className="new-through" cx={lamp[0]} cy={lamp[1]} r={REACH[form.lightRange] * perPx} fill="url(#new-light)" /> : null}
          <Part id="prop" drag="turn" label={`소품 바닥 ${cols}×${rows}칸, 위로 ${up}칸`} on={sel === 'prop'} cursor="ew-resize"
            outline={<rect x={left} y={top} width={right - left} height={bottom - top} />}>
            {sizing ? Array.from({ length: 64 }, (_, i) => [i % 8, Math.floor(i / 8)] as const).filter(([x, y]) => x >= cols || y >= rows)
              .map(([x, y]) => <path key={`${x}-${y}`} className="new-cell-ghost" d={outline(cellAt(at, x, y))} />) : null}
            {Array.from({ length: cols * rows }, (_, i) => <path key={i} className="new-cell" d={outline(cellAt(at, i % cols, Math.floor(i / cols)))} />)}
            {up ? <>
              <path className="new-cell-up" d={outline([at(0, 0), at(cols, 0), at(cols, 0, up), at(0, 0, up)])} />
              {flat ? null : <path className="new-cell-up" d={outline([at(0, 0), at(0, rows), at(0, rows, up), at(0, 0, up)])} />}
              {Array.from({ length: up - 1 }, (_, i) => <path key={i} className="new-snap" d={`M${at(0, 0, i + 1).join(' ')}L${at(cols, 0, i + 1).join(' ')}`} />)}
            </> : null}
            {startPicture ? <image className="new-pixels" href={startPicture} x={left} y={top} width={right - left} height={bottom - top} preserveAspectRatio="xMidYMax meet" /> : null}
            <rect className="new-frame" x={left} y={top} width={right - left} height={bottom - top} />
          </Part>
          <Part id="prop" label="소품 크기 고치기" on={sel === 'prop'} focusKey="prop-size">
            <Tag x={middle} y={top - 20} text={(sel === 'prop' && canvasOf(form).why) || `바닥 ${cols}×${rows}칸${up ? ` · 위로 ${up}칸` : ''}${canvas ? ` · ${canvas.width}×${canvas.height}px` : ''} · ✎ 크기 고치기`} tone={sel !== 'prop' ? '' : canvas ? 'hot' : 'warn'} />
          </Part>
          {sel === 'prop' && drag !== 'turn' ? ([
            ['cols', at(cols, rows / 2), '가로 칸 끌기', `${cols}칸`, flat ? 'ew-resize' : 'nwse-resize'], ['rows', at(cols / 2, rows), '세로 칸 끌기', `${rows}칸`, flat ? 'ns-resize' : 'nesw-resize'],
            ['both', at(cols, rows), '가로와 세로 칸 끌기', `${cols}×${rows}칸`, 'move'], ['up', at(cols / 2, 0, up), '위쪽 여유 끌기', `${up}칸`, 'ns-resize']
          ] as const).map(([id, [x, y], label, text, cursor]) => <Grip key={id} drag={id} x={x} y={y} label={label} text={text} cursor={cursor} />) : null}
          {sel === 'light' ? RANGES.map((range) => {
            const on = lit && form.lightRange === range, r = REACH[range] * perPx
            return <g key={range}><circle className="new-snap" data-on={on} cx={lamp[0]} cy={lamp[1]} r={r} /><Tag x={lamp[0] - r * 0.8} y={lamp[1] - r * 0.6} text={RANGE_NAMES[range]} tone={on ? 'hot' : 'dim'} /></g>
          }) : null}
          <Tag x={bulb[0]} y={bulb[1] - 64} text="내는 빛" />
          <Part id="light" drag="light" label={lit ? `내는 빛 ${RANGE_NAMES[form.lightRange]}` : '빛 내지 않음'} on={sel === 'light'} cursor="grab" outline={<circle cx={bulb[0]} cy={bulb[1]} r={19} />}>
            <circle cx={bulb[0]} cy={bulb[1]} r={15} fill={color} stroke="#8a8a8a" />
            <path d={`M${bulb[0] - 4} ${bulb[1] + 5}h8M${bulb[0]} ${bulb[1] + 1}v-7`} stroke={lit ? '#14121a' : '#a3a3a3'} strokeWidth={2} fill="none" />
          </Part>
          {sel === 'light' ? <>
            <Grip drag="light" x={reach[0]} y={reach[1]} label="빛 범위 끌기" text={lit ? RANGE_NAMES[form.lightRange] : '내지 않음'} cursor="ew-resize" round />
            {drag ? null : <Choices x={W / 2} y={H - 116} label="내는 빛 고르기" options={LIGHTS} now={form.light} onPick={(light) => onChange({ ...form, light })} />}
          </> : null}
          <g opacity={why ? 0.4 : 1}>
            <rect className="new-room" data-on={form.exitFrame} x={corner.x} y={corner.y} width={ROOM} height={ROOM} />
            <Tag x={corner.x + ROOM / 2} y={corner.y + ROOM / 2} text="방" tone="dim" />
            {drag === 'exit' ? exitSidesOf(viewOf(form)).map(([side]) => {
              const [x, y] = doorAt(H, side)
              return <circle key={side} className="new-drop" data-on={form.exitFrame && form.exitSide === side} cx={x} cy={y} r={18} />
            }) : null}
            <Part id="exit" drag={why ? undefined : 'exit'} label={form.exitFrame ? `출구 문틀 ${sideName(form)}` : '출구 문틀 아님'} on={sel === 'exit'} cursor={why ? 'pointer' : 'grab'}
              outline={<rect x={door[0] - 18} y={door[1] - 20} width={36} height={40} rx={6} />}>
              <path className="new-door" data-on={form.exitFrame} d={`M${door[0] - 11} ${door[1] + 13}v-18a11 11 0 0122 0v18z`} />
            </Part>
          </g>
          <Tag x={corner.x + ROOM / 2} y={corner.y + ROOM + (form.exitFrame ? 34 : 90)} tone={sel === 'exit' ? 'hot' : ''}
            text={why ?? (form.exitFrame ? `출구 문틀 · ${sideName(form)}` : '출구 문틀 아님')} />
          {sel === 'exit' && form.exitFrame && !drag ? <Choices x={corner.x + ROOM / 2} y={corner.y + ROOM + 70} label="문의 상태 고르기" options={STATES} now={form.exitState || null}
            onPick={(exitState) => { if (!busy) onChange({ ...form, exitState }) }} /> : null}
          {sel === 'light' ? null : viewpoint.tag(look, sel === 'view' ? W / 2 : 150, 96, onChange)}
        </>
      }
    },
    fields(look) {
      if (sel !== 'prop' || look.drag) return null
      const { value: form } = look, { cols, rows, up, at } = place(look), set = (patch: Partial<KindForm>): void => onChange({ ...form, ...patch })
      const flat = viewpoint.turnOf(look) < 0.5 || viewpoint.turnOf(look) > 1.5
      const { left, top, bottom } = boundsOf([at(0, 0, up), at(cols, 0, up), at(cols, 0), at(cols, rows), at(0, rows), flat ? at(0, 0) : at(0, rows, up)])
      const [right, side] = at(cols, rows / 2), [front] = at(cols / 2, rows), [back] = at(cols / 2, 0, up)
      return <>
        <Beside of="cols" x={right + 78} y={side}><fieldset disabled={busy}><NumberField label="가로 칸" value={form.cols} onChange={(next) => onChange(resize(form, next, form.rows))} /></fieldset></Beside>
        <Beside of="rows" x={front} y={bottom + 32}><fieldset disabled={busy}><NumberField label="세로 칸" value={form.rows} onChange={(next) => onChange(resize(form, form.cols, next))} /></fieldset></Beside>
        <Beside of="up" x={back} y={top - 56}><fieldset disabled={busy}>
          {form.exitFrame && viewOf(form) === 'top-down' ? <label>앞면 높이 (칸)
            <select className="input input-sm" value={form.heightAllowance} onChange={(event) => set({ heightAllowance: event.target.value })}>
              {form.heightAllowance !== '0' && form.heightAllowance !== '1' && <option value={form.heightAllowance}>높이 선택</option>}
              <option value="0">1</option><option value="1">2</option>
            </select>
          </label> : <NumberField label="위쪽 여유" value={form.heightAllowance} onChange={(heightAllowance) => set({ heightAllowance })} />}
        </fieldset></Beside>
        <Beside of="tile" x={left - 78} y={side}><fieldset disabled={busy}><NumberField label="한 칸 px" placeholder={`${profileTile(game)}`} value={form.tileSize} onChange={(tileSize) => set({ tileSize })} /></fieldset></Beside>
      </>
    },
    drags: {
      ...viewpoint.drags,
      ...Object.fromEntries((['cols', 'rows', 'both', 'up'] as const).map((id) => [id, (_arg: string, look: Look<KindForm>) => {
        const { value: form } = look, { m, cols, rows, up } = place(look), free = hold(look)
        return {
          move(dx: number, dy: number) {
            const [across, down] = unproject(m, free.unit, dx, dy)
            if (id === 'up') return { free, value: { ...form, heightAllowance: String(clamp(Math.round(up - dy / free.unit), 0, upMax(form))) } }
            const next = { cols: id === 'rows' ? form.cols : String(clamp(Math.round(cols + across), 1, 8)), rows: id === 'cols' ? form.rows : String(clamp(Math.round(rows + down), 1, 8)) }
            return { free, value: resize(form, next.cols, next.rows) }
          },
          rest: (next: KindForm) => hold({ ...look, value: next })
        }
      }])),
      light: (_arg, look) => {
        const { value: form } = look, { lamp, perPx } = place({ ...look, sel: 'light' }), start = form.light === 'none' ? 34 : REACH[form.lightRange] * perPx
        return {
          move(dx, dy) {
            const x = lamp[0] + start + dx, y = lamp[1] + dy, reach = near(Math.hypot(x - lamp[0], y - lamp[1]) / perPx, [0, ...Object.values(REACH)])
            const range = RANGES.find((id) => REACH[id] === reach)
            return { free: { lightX: x, lightY: y }, value: range ? { ...form, lightRange: range, light: form.light === 'none' ? 'warm' : form.light } : { ...form, light: 'none' } }
          }
        }
      },
      exit: (_arg, look) => {
        const { value: form, H } = look, start = doorAt(H, form.exitFrame ? form.exitSide : 'off')
        return {
          move(dx, dy) {
            const doorX = start[0] + dx, doorY = start[1] + dy
            const [side, far] = exitSidesOf(viewOf(form)).map(([id]) => [id, Math.hypot(doorAt(H, id)[0] - doorX, doorAt(H, id)[1] - doorY)] as const).sort((a, b) => a[1] - b[1])[0]
            return { free: { doorX, doorY }, value: hang(form, far < 46 ? side : '') }
          },
          rest: (next) => {
            const [doorX, doorY] = doorAt(H, next.exitFrame ? next.exitSide : 'off')
            return { doorX, doorY }
          }
        }
      }
    },
    keys: {
      ...viewpoint.keys,
      cols: (_arg, dx, dy, _big, { value: form }) => resize(form, String(clamp(cellsOf(form).cols + (dx || dy), 1, 8)), form.rows),
      rows: (_arg, dx, dy, _big, { value: form }) => resize(form, form.cols, String(clamp(cellsOf(form).rows + (dy || dx), 1, 8))),
      both: (_arg, dx, dy, _big, { value: form }) => resize(form, String(clamp(cellsOf(form).cols + dx, 1, 8)), String(clamp(cellsOf(form).rows + dy, 1, 8))),
      up: (_arg, dx, dy, _big, { value: form }) => ({ ...form, heightAllowance: String(clamp(cellsOf(form).up + (dx || -dy), 0, upMax(form))) }),
      light: (_arg, dx, dy, _big, { value: form }) => {
        const at = clamp((form.light === 'none' ? 0 : RANGES.indexOf(form.lightRange) + 1) + (dx || -dy), 0, 3)
        return at ? { ...form, light: form.light === 'none' ? 'warm' : form.light, lightRange: RANGES[at - 1] } : { ...form, light: 'none' }
      },
      exit: (_arg, dx, dy, _big, { value: form }) => {
        const sides = ['', ...exitSidesOf(viewOf(form)).map(([side]) => side)] as const
        return hang(form, sides[clamp(sides.indexOf(form.exitFrame ? form.exitSide : '') + (dx || dy), 0, sides.length - 1)])
      }
    },
    // 켜진 전구를 다시 누르면 색을 차례로 바꿉니다.
    again: { light: (form) => ({ ...form, light: ({ none: 'warm', warm: 'white', white: 'none' } as const)[form.light] }) },
    panel({ value: form }) {
      const set = (patch: Partial<KindForm>): void => onChange({ ...form, ...patch })
      const top = viewOf(form) === 'top-down', noExit = exitWhy(form)
      if (sel === 'view') return viewpoint.panel(form, onChange)
      if (sel === 'template') return { title: '템플릿', body: templatePanel }
      if (sel === 'light') return {
        title: '내는 빛', body: <>
          <Pills label="내는 빛" options={LIGHTS} now={form.light} disabled={busy} onPick={(light) => set({ light })} />
          <label className="field-label" htmlFor="new-light-range">빛 범위</label>
          <select id="new-light-range" className="input" value={form.lightRange} disabled={busy || form.light === 'none'} onChange={(event) => set({ lightRange: event.target.value as PropLightRange })}>
            {RANGES.map((range) => <option key={range} value={range}>{RANGE_NAMES[range]}</option>)}
          </select>
        </>
      }
      if (sel !== 'exit') return null
      return {
        title: '방 출구 문틀', body: <fieldset disabled={busy}>
          <label className="check-line"><input type="checkbox" checked={form.exitFrame} disabled={!!noExit} onChange={(event) => onChange(setExit(form, event.target.checked))} /> 방 출구 문틀{noExit ? ` (${noExit})` : ''}</label>
          {form.exitFrame ? <>
            {top ? <label className="check-line">
              <input type="checkbox" checked={form.exitFloor} onChange={(event) => set({ exitFloor: event.target.checked, ...(event.target.checked && { heightAllowance: '0' }) })} /> 바닥에 눕힘
            </label> : null}
            <div className="new-numbers new-field">
              <label>문틀 방향
                <select className="input input-sm" value={form.exitSide} onChange={(event) => set({ exitSide: event.target.value as KindForm['exitSide'] })}>
                  <option value="">미지정</option>
                  {exitSidesOf(viewOf(form)).map(([side, label]) => <option key={side} value={side}>{label}</option>)}
                </select>
              </label>
              <label>문틀 상태
                <select className="input input-sm" value={form.exitState} onChange={(event) => set({ exitState: event.target.value as KindForm['exitState'] })}>
                  <option value="">미지정</option>
                  {STATES.map(([state, label]) => <option key={state} value={state}>{label}</option>)}
                </select>
              </label>
            </div>
            <label className="field-label" htmlFor="new-exit-set">문틀 벌 이름</label>
            <input id="new-exit-set" className="input" aria-describedby="prop-set-name-note" aria-invalid={!!exitSetTaken} value={form.exitSet} maxLength={32} onChange={(event) => set({ exitSet: event.target.value })} />
            <p className="hint exit-set-note" id="prop-set-name-note" aria-live="polite" title={exitSetTaken ?? undefined}>{exitSetTaken}</p>
            {onRecommendDoor ? <p className="hint">맞는 벽 세트 있음 <button type="button" className="btn btn-sm" onClick={onRecommendDoor}>문틀 벌 만들기</button></p> : null}
          </> : null}
        </fieldset>
      }
    }
  }
  return <DirectStage name="prop" label="소품 미리 보기" scene={scene} value={value} sel={sel} busy={busy} onChange={onChange} onSel={onSel}>{children}</DirectStage>
}
