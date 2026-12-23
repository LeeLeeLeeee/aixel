import type { ReactNode } from 'react'
import type { AssetOutputChoice } from '../../../shared/assetInputs'
import type { StageDefaults } from '../../../shared/stages'
import { confirmedMaterials, defaultSize, doorWallChoices, doorWallFits, wallView, type TileForm } from '../TileFields'
import { cellAt, centered, groundMatrix, outline, project, type Point } from './geo'
import { clamp, DirectStage, Grip, Part, PieceStrip, Tag, type Look, type Scene } from './stage'
import { InPlace, paint, Pattern, RedrawMaterial, rowKey, RowSelect, scaleFor, Swatch } from './tileParts'
import { PickWallView, ROOM_X, ROOM_Y, roomCorners, roomWalls, wallViewpoint } from './WallStage'

const STATES = ['닫힘', '열림', '잠김'], CARD = 60, CARDS_X = 70

/** 새 문틀 벌: 견본 방의 벽에 벽 세트를, 문에 재질을 놓고, 상태 띠의 끝으로 잠김까지 정합니다. */
export function DoorStage({ value, onChange, sel, onSel, busy, game, profiles, outputs, exitSetTaken, children }: {
  value: TileForm
  onChange: (value: TileForm) => void
  sel: string | null
  onSel: (sel: string | null) => void
  busy: boolean
  game: StageDefaults | null
  profiles: readonly StageDefaults[]
  outputs: readonly AssetOutputChoice[]
  exitSetTaken: string | null
  children?: ReactNode
}): React.JSX.Element {
  // 시점을 바꾸면 그 시점의 벽 세트만 남깁니다.
  const viewpoint = wallViewpoint(game, (form, view) => {
    const next = { ...form, view }
    return doorWallFits(form.doorWall, game, wallView(game, next)) ? next : { ...next, doorWall: null }
  })
  const highOf = (form: TileForm): number => (wallView(game, form) === 'quarter' ? 1.5 : 1)
  const wallsets = doorWallChoices(outputs, game, wallView(game, value)), leaves = confirmedMaterials(outputs)
  const put = (form: TileForm, piece: string): TileForm | null => {
    const doorWall = wallsets.find((row) => rowKey(row) === piece), doorLeaf = leaves.find((row) => rowKey(row) === piece)
    return doorWall ? { ...form, doorWall } : doorLeaf ? { ...form, doorLeaf, doorLeafReference: null, doorLeafWords: undefined } : null
  }
  const cardsY = (H: number): number => H / 2 - 70

  const scene: Scene<TileForm> = {
    draw(look: Look<TileForm>) {
      const { value: form, free, over, W, H } = look
      if (wallView(game, form) === 'side') return { svg: <PickWallView W={W} H={H} onPick={(view) => onChange(viewpoint.set(form, view))} />, hots: [] }
      const quarter = wallView(game, form) === 'quarter', high = highOf(form), size = form.doorWall?.boxWall?.tileSize ?? defaultSize(game), m = groundMatrix(viewpoint.turnOf(look))
      const unit = Math.min(6, scaleFor(viewpoint.turnOf(look), roomCorners(high), size, game, 560, H - 260)) * size, at = project(m, centered(m, unit, roomCorners(high), W / 2 + 40, H / 2 - 24), unit)
      const walls = roomWalls(at, high, quarter), tall = high * 0.78, topMid = at(ROOM_X / 2, 0, high), middle = at(ROOM_X / 2, ROOM_Y / 2), count = form.locked ? 3 : 2, top = cardsY(H)
      const doors: Point[][] = [[at(2, 0), at(3, 0), at(3, 0, tall), at(2, 0, tall)], ...(quarter
        ? [[at(0, 1.5), at(0, 2.5), at(0, 2.5, tall), at(0, 1.5, tall)], [at(ROOM_X, 1.5), at(ROOM_X, 2.5), at(ROOM_X, 2.5, tall), at(ROOM_X, 1.5, tall)], [at(2, ROOM_Y), at(3, ROOM_Y), at(3, ROOM_Y, tall), at(2, ROOM_Y, tall)]]
        : [cellAt(at, -0.3, 1.5, 0.3, 1), cellAt(at, ROOM_X, 1.5, 0.3, 1), cellAt(at, 2, ROOM_Y, 1, 0.3)])]
      return {
        hots: [['빈 곳을 끌면 시점', W / 2 + 400, H / 2 + 110], ...(form.doorWall ? [['벽 세트를 벽에 놓기', topMid[0], topMid[1] - 48] as const] : []), ...(form.doorLeaf ? [['재질을 문에 놓기', middle[0], middle[1] + 26] as const] : []), ['끝을 끌면 잠김도', CARDS_X + 90, top - 20]],
        svg: <>
          <defs><Pattern id="door-wall" row={form.doorWall} at={unit} /><Pattern id="door-leaf" row={form.doorLeaf} at={unit} /></defs>
          <rect className="new-clear" data-d="turn" x={0} y={0} width={W} height={H} />
          <path className="new-ground" data-zone="room" style={{ fill: '#23262d' }} d={outline(cellAt(at, 0, 0, ROOM_X, ROOM_Y))} />
          <g data-zone="room"><Part id="wall" label={`벽 세트 ${form.doorWall?.name ?? '고르기'}`} on={sel === 'wall'} outline={<path d={outline(walls.back)} />}>
            {[walls.side, ...walls.low, walls.back].map((points, i, all) => <path key={i} className="new-ground" data-shade={i < all.length - 1} data-empty={!form.doorWall} data-over={over === 'room'} style={{ fill: paint('door-wall', form.doorWall, '#33373f') }} d={outline(points)} />)}
          </Part>
          <Part id="leaf" label={`문짝 ${form.doorLeaf?.name ?? (form.doorLeafWords?.trim() ? '요청 글' : '고르기')}`} on={sel === 'leaf'} outline={doors.map((points, i) => <path key={i} d={outline(points)} />)}>
            {doors.map((points, i) => <path key={i} className="new-leaf" style={{ fill: paint('door-leaf', form.doorLeaf, '#4a3d33') }} d={outline(points)} />)}
          </Part></g>
          <Tag x={topMid[0]} y={topMid[1] - 22} text={form.doorWall ? `${form.doorWall.name} · 한 칸 ${size}px` : wallsets.length ? '벽 세트를 벽에 놓기' : '이 시점의 벽 세트 없음'} tone={sel === 'wall' ? 'hot' : ''} />
          <Tag x={middle[0]} y={middle[1]} text={form.doorLeaf ? `문짝 · ${form.doorLeaf.name}` : form.doorLeafWords?.trim() ? '문짝 · 요청 글' : '재질을 문에 놓기'} tone={sel === 'leaf' ? 'hot' : ''} />
          <Part id="states" drag="states" label={`만들 상태 ${STATES.slice(0, count).join(', ')}`} on={sel === 'states'} cursor="ew-resize" outline={<rect x={CARDS_X - 2} y={top - 4} width={count * CARD + 4} height={82} rx={8} />}>
            {STATES.map((state, i) => <g key={state} opacity={i < count ? 1 : 0.45}>
              <rect className={i < count ? 'new-cut' : 'new-cell-ghost'} x={CARDS_X + i * CARD + 2} y={top} width={CARD - 4} height={74} rx={6} />
              <path className="new-leaf" style={{ fill: i === 1 ? '#0a0a0a' : '#8c623c' }} d={`M${CARDS_X + i * CARD + 20} ${top + 44}v-18a10 10 0 0120 0v18z`} />
              {i === 2 ? <rect x={CARDS_X + i * CARD + 26} y={top + 30} width={8} height={7} fill="#f2c94c" /> : null}
              <text x={CARDS_X + (i + 0.5) * CARD} y={top + 63} textAnchor="middle">{state}</text>
            </g>)}
          </Part>
          {sel === 'states' ? <Grip drag="states" x={free?.end ?? CARDS_X + count * CARD} y={top + 37} label="잠김까지 끌기" text={form.locked ? '잠김도 만듦' : '닫힘과 열림'} cursor="ew-resize" /> : null}
          <Tag x={CARDS_X + 90} y={top + 100} text="벌 이름" />
          {viewpoint.tag(look, W / 2 + 40, Math.min(H - 100, at(ROOM_X, ROOM_Y)[1] + 56), onChange)}
        </>
      }
    },
    fields: ({ value: form, H }) => wallView(game, form) === 'side' ? null : <>
      <InPlace x={CARDS_X + 90} y={cardsY(H) + 132} label="벌 이름" holder="예: root_gate" value={form.exitSet ?? ''} max={32} busy={busy} aria-describedby="door-set-name-note" aria-invalid={!!exitSetTaken}
        onChange={(exitSet) => onChange({ ...form, exitSet })} />
      <p className="hint new-in-place-note exit-set-note" id="door-set-name-note" aria-live="polite" title={exitSetTaken ?? undefined} style={{ left: CARDS_X, top: cardsY(H) + 154 }}>{exitSetTaken}</p>
    </>,
    drop: (piece, _zone, form) => put(form, piece),
    drags: {
      ...viewpoint.drags,
      states: (_arg, { value: form }) => {
        const endOf = (locked: boolean | undefined): number => CARDS_X + (locked ? 3 : 2) * CARD
        return {
          move(dx) {
            const end = clamp(endOf(form.locked) + dx, endOf(false) - 10, endOf(true) + 6)
            return { free: { end }, value: { ...form, locked: end > endOf(false) + CARD / 2 } }
          },
          rest: (next) => ({ end: endOf(next.locked) })
        }
      }
    },
    keys: { ...viewpoint.keys, states: (_arg, dx, dy, _big, { value: form }) => ({ ...form, locked: (dx || -dy) > 0 }) },
    panel({ value: form }) {
      if (wallView(game, form) === 'side') return null
      if (sel === 'view') return viewpoint.panel(form, onChange)
      if (sel === 'wall') return {
        title: '쓸 벽', body: <RowSelect label="벽 세트" rows={wallsets} none="고르기" value={form.doorWall} game={game} profiles={profiles} disabled={busy}
          words={(row) => `${row.name} · ${row.version?.version}판 · ${row.boxWall?.tileSize}px`} onPick={(doorWall) => onChange({ ...form, doorWall })} />
      }
      if (sel === 'leaf') return { title: '문짝', body: <>
        <RowSelect label="문짝 재질" rows={leaves} none="고르기" value={form.doorLeaf} game={game} profiles={profiles} disabled={busy}
          onPick={(doorLeaf) => onChange({ ...form, doorLeaf, doorLeafReference: null, doorLeafWords: undefined })} />
        <RedrawMaterial row={form.doorLeaf} reference={form.doorLeafReference} size={form.doorWall?.boxWall?.tileSize ?? defaultSize(game)} part="문짝" busy={busy}
          onRedraw={(row) => onChange({ ...form, doorLeaf: null, doorLeafReference: row, doorLeafWords: row.name })} onDrop={() => onChange({ ...form, doorLeafReference: null })} />
        <label>문짝 요청 글
          <textarea value={form.doorLeafWords ?? ''} disabled={busy} placeholder="예: 어두운 참나무 판자"
            onChange={(event) => onChange({ ...form, doorLeaf: null, doorLeafWords: event.target.value })} />
        </label>
      </> }
      if (sel !== 'states') return null
      return {
        title: '만들 상태', body: <>
          <label className="check-line"><input type="checkbox" checked={!!form.locked} disabled={busy} onChange={(event) => onChange({ ...form, locked: event.target.checked })} /> 잠김도 만들기</label>
          <p className="hint">닫힘과 열림{form.locked ? ', 잠김' : ''} × 위·아래·왼쪽·오른쪽{wallView(game, form) === 'quarter' ? ' · 앞벽 낮게 아래·오른쪽' : ''}</p>
        </>
      }
    }
  }
  return <DirectStage name="door" label="문틀 벌 미리 보기" scene={scene} value={value} sel={sel} busy={busy} onChange={onChange} onSel={onSel}>
    {wallView(game, value) === 'side' ? null : <PieceStrip label="끌어 놓을 것" disabled={busy} onPick={(piece) => {
      const next = put(value, piece)
      if (next) onChange(next)
    }} pieces={[...wallsets, ...leaves].map((row) => ({
      id: rowKey(row), text: row.name, title: row.kind === 'wall' ? '벽 세트' : '문짝 재질', picture: <Swatch row={row} />, on: rowKey(row) === rowKey(value.doorWall) || rowKey(row) === rowKey(value.doorLeaf)
    }))} />}
    {children}
  </DirectStage>
}
