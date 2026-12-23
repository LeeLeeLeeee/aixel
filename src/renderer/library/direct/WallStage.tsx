import type { ReactNode } from 'react'
import materialPattern from '../../../../resources/rules/materialPattern.json'
import type { AssetOutputChoice } from '../../../shared/assetInputs'
import type { StageDefaults } from '../../../shared/stages'
import { BOX_WALL_VARIANTS, defaultTopWallCapHeight, TOP_WALL_SHAPE_LABELS } from '../../../shared/tileKinds'
import { NumberField } from '../KindFields'
import { confirmedMaterials, otherGameNote, oversizedCell, useWallPattern, wallGameView, wallView, type TileForm } from '../TileFields'
import { cellAt, centered, groundMatrix, outline, project, type Point, type Project } from './geo'
import { Choices, clamp, DirectStage, Grip, Part, PieceStrip, Pills, Tag, type Look, type Scene } from './stage'
import { heightOf, InPlace, paint, Pattern, Person, RedrawMaterial, rowKey, RowSelect, scaleFor, sizeOf, SizePanel, sizeWork, Swatch, VariantStrip, variantWork } from './tileParts'
import { viewpointScene } from './viewpoint'

/** 큰 재질을 참고로 돌리고, 적어 둔 설명이 없으면 재질 이름으로 설명을 채웁니다. */
const redrawn = (form: TileForm, row: AssetOutputChoice): Partial<TileForm> => ({ wallAsset: null, wallReference: row, wallWords: form.wallWords.trim() || row.name })

/** 견본 방의 칸 수. */
export const ROOM_X = 5, ROOM_Y = 4
export const roomCorners = (high: number) => [[0, 0, Math.max(high, 1.5)], [ROOM_X, 0, 0], [ROOM_X, ROOM_Y, 0], [0, ROOM_Y, 0], [0, 0, 0]] as const
/** 견본 방의 뒷벽, 왼쪽 벽, 낮은 앞벽들. */
export function roomWalls(at: Project, high: number, quarter: boolean): { back: Point[]; side: Point[]; low: Point[][] } {
  const back = [at(0, 0), at(ROOM_X, 0), at(ROOM_X, 0, high), at(0, 0, high)]
  if (quarter) return {
    back, side: [at(0, 0), at(0, ROOM_Y), at(0, ROOM_Y, high), at(0, 0, high)],
    low: [[at(ROOM_X, 0), at(ROOM_X, ROOM_Y), at(ROOM_X, ROOM_Y, 0.125), at(ROOM_X, 0, 0.125)], [at(0, ROOM_Y), at(ROOM_X, ROOM_Y), at(ROOM_X, ROOM_Y, 0.125), at(0, ROOM_Y, 0.125)]]
  }
  return {
    back, side: [at(-0.3, 0, high), at(0, 0, high), at(0, ROOM_Y), at(-0.3, ROOM_Y)],
    low: [[at(ROOM_X, 0, high), at(ROOM_X + 0.3, 0, high), at(ROOM_X + 0.3, ROOM_Y), at(ROOM_X, ROOM_Y)], [at(-0.3, ROOM_Y), at(ROOM_X + 0.3, ROOM_Y), at(ROOM_X + 0.3, ROOM_Y + 0.3), at(-0.3, ROOM_Y + 0.3)]]
  }
}
/** 벽과 문틀은 옆모습 규격이 없어 두 시점에서만 만듭니다. */
export const wallViewpoint = (game: StageDefaults | null, put: (form: TileForm, view: TileForm['view']) => TileForm = (form, view) => ({ ...form, view })) => viewpointScene<TileForm>({
  pickOf: (form) => ({ picked: form.view === 'side' ? '' : form.view, game: wallGameView(game), hasGame: game !== null }), put, offered: ['quarter', 'top-down']
})
/** 옆모습 게임에서는 이 에셋의 시점부터 고릅니다. */
export const PickWallView = ({ W, H, onPick }: { W: number; H: number; onPick: (view: 'quarter' | 'top-down') => void }): React.JSX.Element => <>
  <Tag x={W / 2} y={H / 2 - 60} text="게임 시점이 옆모습입니다. 이 에셋의 시점을 고르세요." />
  <Choices x={W / 2} y={H / 2 - 20} label="시점 고르기" options={[['quarter', '쿼터뷰'], ['top-down', '탑다운']]} now={null} onPick={onPick} />
</>

const actorsOf = (outputs: readonly AssetOutputChoice[]): AssetOutputChoice[] => outputs.filter(({ kind, output }) => kind === 'character' && output?.shape === 'picture')
const floorsOf = (outputs: readonly AssetOutputChoice[]): AssetOutputChoice[] => outputs.filter(({ kind, version, view }) => (kind === 'material' || kind === 'tileset') && version && view === 'top-down')

/** 새 벽 세트: 견본 방의 벽과 바닥에 재질을, 가운데에 캐릭터를 놓고 윗선으로 높이를 정합니다. */
export function WallStage({ root, value, onChange, sel, onSel, busy, game, profiles, outputs, onRedoMaterial, children }: {
  root: string
  value: TileForm
  onChange: (value: TileForm) => void
  sel: string | null
  onSel: (sel: string | null) => void
  busy: boolean
  game: StageDefaults | null
  profiles: readonly StageDefaults[]
  outputs: readonly AssetOutputChoice[]
  onRedoMaterial: (assetId: string, reason: string) => void
  children?: ReactNode
}): React.JSX.Element {
  const viewpoint = wallViewpoint(game), isQuarter = (form: TileForm): boolean => wallView(game, form) === 'quarter', isBox = (form: TileForm): boolean => form.shape === 'box'
  const highOf = (form: TileForm): number => (isBox(form) ? isQuarter(form) ? 1.5 : 1 : isQuarter(form) ? form.height : form.frontHeight)
  const capOf = (form: TileForm): number => { const n = sizeOf(form, game); return clamp(Math.round(Number(form.capHeight)) || defaultTopWallCapHeight(n), 1, n - 1) }
  const scaleOf = (look: Look<TileForm>): number => look.free?.k ?? Math.min(6, scaleFor(viewpoint.turnOf(look), roomCorners(highOf(look.value)), sizeOf(look.value, game), game, 600, look.H - 260))
  const place = (look: Look<TileForm>) => {
    const { free, W, H } = look, high = free?.high ?? highOf(look.value), m = groundMatrix(viewpoint.turnOf(look)), k = scaleOf(look), unit = k * sizeOf(look.value, game)
    const origin: Point = free?.ox === undefined ? centered(m, unit, roomCorners(high), W / 2, H / 2 - 16) : [free.ox, free.oy]
    return { k, unit, high, origin, at: project(m, origin, unit) }
  }
  const hold = (look: Look<TileForm>) => {
    const { k, origin: [ox, oy] } = place({ ...look, free: null })
    return { k, ox, oy }
  }
  const size = sizeWork(game, ROOM_X / 2, scaleOf, isQuarter), variants = variantWork('wallVariants', BOX_WALL_VARIANTS)
  const setHigh = (form: TileForm, high: number): TileForm => (isQuarter(form) ? { ...form, height: clamp(Math.round(high), 1, 4) } : { ...form, frontHeight: high >= 1.5 ? 2 : 1 })
  const setCap = (form: TileForm, cap: number): TileForm => {
    const n = sizeOf(form, game), next = clamp(Math.round(cap), 1, n - 1)
    return { ...form, capHeight: next === defaultTopWallCapHeight(n) ? '' : String(next) }
  }
  const materials = confirmedMaterials(outputs), actors = actorsOf(outputs), floors = floorsOf(outputs)
  const wallMaterials = value.wallAsset && !materials.some((row) => rowKey(row) === rowKey(value.wallAsset)) ? [...materials, value.wallAsset] : materials
  /** 조각을 그 자리에 놓을 수 없는 까닭. 캐릭터는 어디에 놓아도 가운데에 섭니다. */
  const refuse = (form: TileForm, piece: string, zone: string): string | null => {
    if (actors.some((row) => rowKey(row) === piece)) return null
    if (zone === 'wall') return wallMaterials.some((row) => rowKey(row) === piece) ? null : '벽에는 재질만 놓습니다.'
    if (!isBox(form)) return '상자 안 벽에서만 바닥을 고릅니다.'
    return floors.some((row) => rowKey(row) === piece) ? null : '바닥은 탑다운 재질만 받습니다.'
  }
  /** 띠의 조각을 누르면 고른 자리에, 벽이 받지 못하면 바닥에 놓습니다. */
  const refusePick = (form: TileForm, piece: string): string | null => (sel === 'floor' ? refuse(form, piece, 'floor') : refuse(form, piece, 'wall') && refuse(form, piece, 'floor'))
  const put = (form: TileForm, piece: string, zone: string): TileForm | null => {
    const actor = actors.find((row) => rowKey(row) === piece)
    if (actor) return { ...form, actor: actor.assetId }
    if (zone === 'floor' || zone === 'actor') {
      const floor = floors.find((row) => rowKey(row) === piece)
      return floor && isBox(form) ? { ...form, floor: floor.assetId } : null
    }
    const row = materials.find((item) => rowKey(item) === piece)
    return row ? { ...form, wallAsset: row, wallReference: null, shape: 'box' } : null
  }
  const pieces = [...wallMaterials, ...floors.filter((row) => !wallMaterials.some((item) => rowKey(item) === rowKey(row)))]
  const pattern = useWallPattern(root, value, game)
  const patternWords = pattern?.dense ? materialPattern.warning : pattern?.error ? '무늬 검사 실패' : null
  const shapeWords = (form: TileForm) => [['box', TOP_WALL_SHAPE_LABELS.box], ['front', isQuarter(form) ? '기존 조각' : TOP_WALL_SHAPE_LABELS.front]] as const

  const scene: Scene<TileForm> = {
    draw(look) {
      const { value: form, free, drag, over, W, H } = look
      if (wallView(game, form) === 'side') return { svg: <PickWallView W={W} H={H} onPick={(view) => onChange({ ...form, view })} />, hots: [] }
      const { k, unit, high, at } = place(look), quarter = isQuarter(form), box = isBox(form), n = sizeOf(form, game), cap = capOf(form), walls = roomWalls(at, high, quarter)
      const wallRow = box ? form.wallAsset : null, floorRow = box ? floors.find(({ assetId }) => assetId === form.floor) : null, actor = actors.find(({ assetId }) => assetId === form.actor)
      const fill = paint('wall', wallRow, '#59616f'), spot = at(2.5, 2.4), corner = at(ROOM_X, ROOM_Y), topMid = at(ROOM_X / 2, 0, high), idle = drag === null || drag === 'turn'
      const lines = [...Array.from({ length: ROOM_X - 1 }, (_, i) => [at(i + 1, 0), at(i + 1, ROOM_Y)]), ...Array.from({ length: ROOM_Y - 1 }, (_, i) => [at(0, i + 1), at(ROOM_X, i + 1)])]
        .map(([from, to]) => `M${from.join(' ')}L${to.join(' ')}`).join('')
      const note = wallRow ? otherGameNote(wallRow, game, wallView(game, form), profiles) : null
      const words = !box ? quarter ? `높이 ${form.height}칸 · ${form.walls}조각` : `앞면 ${form.frontHeight}칸 · 윗면 ${cap}px` : wallRow ? [wallRow.name, oversizedCell(wallRow, n) ? `${oversizedCell(wallRow, n)}칸 재질` : null, patternWords ?? note?.split(' · ')[0]].filter(Boolean).join(' · ') : TOP_WALL_SHAPE_LABELS.box
      return {
        hots: [['빈 곳을 끌면 시점', W / 2 + 400, H / 2 + 110], ['누르면 벽 모양', topMid[0] - 90, at(0, 0, high / 2)[1]], ['귀퉁이 칸을 눌러 크기', corner[0] + 184, corner[1] + 6], ['누르면 캐릭터', spot[0], spot[1] - 40],
          ...(box && materials.length ? [['재질을 벽이나 바닥에 놓기', ...at(3.6, 3)] as const] : []), ...(box && quarter ? [['끌면 변형 수', 150, H / 2 - 56] as const] : [])],
        svg: <>
          <defs><Pattern id="wall" row={wallRow} at={unit} /><Pattern id="floor" row={floorRow} at={at} /></defs>
          <rect className="new-clear" data-d="turn" x={0} y={0} width={W} height={H} />
          <g data-zone="floor"><Part id="floor" label={`바닥 ${floorRow?.name ?? '고르지 않음'}`} on={sel === 'floor'} outline={<path d={outline(cellAt(at, 0, 0, ROOM_X, ROOM_Y))} />}>
            <path className="new-ground" data-over={over === 'floor'} style={{ fill: paint('floor', floorRow, '#23262d') }} d={outline(cellAt(at, 0, 0, ROOM_X, ROOM_Y))} /><path className="new-grid" d={lines} />
          </Part></g>
          <g data-zone="wall"><Part id="wall" label={`벽 ${box ? wallRow?.name ?? '말로 설명' : shapeWords(form)[1][1]}`} on={sel === 'wall'} outline={<path d={outline(walls.back)} />}>
            {[walls.side, ...walls.low, walls.back].map((points, i, all) => <path key={i} className="new-ground" data-shade={i < all.length - 1} data-over={over === 'wall'} style={{ fill }} d={outline(points)} />)}
          </Part></g>
          {!box && !quarter ? <path className="new-cap" d={outline([at(0, 0, high), at(ROOM_X, 0, high), at(ROOM_X, 0, high - cap / n), at(0, 0, high - cap / n)])} /> : null}
          {!box ? Array.from({ length: Math.max(0, Math.ceil(high - 1.01)) }, (_, i) => <path key={i} className="new-snap" d={`M${at(0, 0, i + 1).join(' ')}L${at(ROOM_X, 0, i + 1).join(' ')}`} />) : null}
          <g data-zone="actor"><Part id="actor" label={`캐릭터 ${actor?.name ?? '실루엣'}`} on={sel === 'actor'} outline={<ellipse cx={spot[0]} cy={spot[1]} rx={34} ry={13} />}>
            <ellipse className="new-ring" cx={spot[0]} cy={spot[1]} rx={30} ry={11} /><Person camera={wallView(game, form)} x={spot[0]} foot={spot[1] + 4} k={k} height={heightOf(game)} opacity={actor ? 1 : 0.55} />
          </Part></g>
          <Tag x={spot[0]} y={spot[1] + 28} text={actor?.name ?? '실루엣'} tone={sel === 'actor' ? 'hot' : ''} />
          <g data-zone="floor"><Part id="tile" label={`한 칸 ${n}px`} on={sel === 'tile'} outline={<path d={outline(cellAt(at, ROOM_X - 1, ROOM_Y - 1))} />}><path className="new-cell-middle" d={outline(cellAt(at, ROOM_X - 1, ROOM_Y - 1))} /></Part></g>
          <Tag x={corner[0] + 66} y={corner[1] + 6} text={`한 칸 ${n}px`} tone={sel === 'tile' ? 'hot' : ''} />
          {sel === 'tile' && idle ? <Grip drag="size" x={corner[0]} y={corner[1]} label="한 칸 크기 끌기" text={`${n}px`} cursor="nwse-resize" /> : null}
          {sel === 'wall' && box && !wallRow ? null : <Tag x={topMid[0]} y={topMid[1] - 24} text={words} tone={sel === 'wall' ? 'hot' : patternWords || note || oversizedCell(wallRow, n) ? 'warn' : ''} />}
          {sel === 'wall' ? <>
            {idle ? <Choices x={topMid[0]} y={topMid[1] - 58} label="벽 모양 고르기" options={shapeWords(form)} now={form.shape} onPick={(shape) => { if (!busy) onChange({ ...form, shape }) }} /> : null}
            {box ? null : <Grip drag="high" x={topMid[0]} y={topMid[1]} label={quarter ? '벽 높이 끌기' : '앞면 높이 끌기'} text={`${highOf(form)}칸`} cursor="ns-resize" />}
            {box || quarter ? null : <Grip drag="cap" x={at(ROOM_X * 0.8, 0)[0]} y={at(0, 0, high - cap / n)[1]} label="윗면 높이 끌기" text={`${cap}px`} cursor="ns-resize" />}
          </> : null}
          {box && quarter ? <VariantStrip x={60} y={H / 2 - 40} count={form.wallVariants} max={BOX_WALL_VARIANTS} free={free?.count} on={sel === 'variants'} /> : null}
          {viewpoint.tag(look, W / 2, Math.min(H - 100, corner[1] + 56), onChange)}
        </>
      }
    },
    fields(look) {
      const { value: form } = look
      if (wallView(game, form) === 'side' || !isBox(form) || form.wallAsset) return null
      const { at, high } = place(look), [x, y] = at(ROOM_X / 2, 0, high / 2)
      return <InPlace x={x} y={y} zone="wall" label="재질 설명" holder="벽 재질 · 예: 푸른 돌벽" value={form.wallWords} max={200} busy={busy} onChange={(wallWords) => onChange({ ...form, wallWords })} />
    },
    drop: (piece, zone, form) => put(form, piece, zone),
    refuse: (piece, zone, form) => refuse(form, piece, zone),
    note: ({ value: form }) => (wallView(game, form) === 'side' ? null : pieces.map((row) => refusePick(form, rowKey(row))).find(Boolean) ?? null),
    drags: {
      ...viewpoint.drags, ...size.drags, ...variants.drags,
      high: (_arg, look) => {
        const free = hold(look), start = highOf(look.value), max = isQuarter(look.value) ? 4 : 2, { unit } = place(look)
        return {
          move(_dx, dy) {
            const high = clamp(start - dy / unit, 0.8, max + 0.2)
            return { free: { ...free, high }, value: setHigh(look.value, high) }
          },
          rest: (next) => ({ ...hold({ ...look, value: next }), high: highOf(next) })
        }
      },
      cap: (_arg, look) => {
        const start = capOf(look.value), { k } = place(look)
        return { move: (_dx, dy) => ({ free: {}, value: setCap(look.value, start + dy / k) }) }
      }
    },
    keys: {
      ...viewpoint.keys, ...size.keys, ...variants.keys,
      high: (_arg, dx, dy, _big, { value: form }) => setHigh(form, highOf(form) + (dx || -dy)),
      cap: (_arg, dx, dy, _big, { value: form }) => setCap(form, capOf(form) + (dx || dy))
    },
    panel({ value: form }) {
      const set = (patch: Partial<TileForm>): void => onChange({ ...form, ...patch }), box = isBox(form), quarter = isQuarter(form), n = sizeOf(form, game)
      if (wallView(game, form) === 'side') return null
      if (sel === 'view') return viewpoint.panel(form, onChange)
      if (sel === 'tile') return { title: '한 칸', body: <SizePanel form={form} game={game} busy={busy} onChange={onChange} /> }
      if (sel === 'variants') return box && quarter ? { title: '변형', body: <Pills label="변형 수" options={[1, 2, 3, 4].map((count) => [count, `${count}장`] as const)} now={form.wallVariants} disabled={busy} onPick={(wallVariants) => set({ wallVariants })} /> } : null
      if (sel === 'floor') return {
        title: '바닥', body: box ? <select className="input" aria-label="견본 방의 바닥" value={form.floor} disabled={busy} onChange={(event) => set({ floor: event.target.value })}>
          <option value="">고르지 않음</option>
          {floors.map(({ assetId, name }) => <option key={assetId} value={assetId}>{name}</option>)}
        </select> : <p className="hint">상자 안 벽에서만 바닥을 고릅니다.</p>
      }
      if (sel === 'actor') return {
        title: '캐릭터', body: <select className="input" aria-label="견본 방의 캐릭터" value={form.actor} disabled={busy} onChange={(event) => set({ actor: event.target.value })}>
          <option value="">실루엣</option>
          {actors.map(({ assetId, name }) => <option key={assetId} value={assetId}>{name}</option>)}
        </select>
      }
      if (sel !== 'wall') return null
      const note = form.wallAsset ? otherGameNote(form.wallAsset, game, wallView(game, form), profiles) : null
      return {
        title: '벽', body: <fieldset disabled={busy}>
          <Pills label="벽 모양" options={shapeWords(form)} now={form.shape} onPick={(shape) => set({ shape })} />
          {box ? <>
            <RowSelect label="재질" rows={wallMaterials} none="말로 설명" value={form.wallAsset} game={game} profiles={profiles} disabled={busy} describedBy="wall-material-density" onPick={(wallAsset) => set({ wallAsset, wallReference: null })} />
            <RedrawMaterial row={form.wallAsset} reference={form.wallReference} size={n} part="벽" busy={busy} onRedraw={(row) => set(redrawn(form, row))} onDrop={() => set({ wallReference: null })} />
            {form.wallAsset && !oversizedCell(form.wallAsset, n) ? <p className="hint">변형 모두 사용</p> : null}
            {note ? <p className="hint hint-warn">{note}</p> : null}
            <p id="wall-material-density" className="hint hint-warn" role="status" title={pattern?.error}>{patternWords}</p>
            {pattern?.dense && form.wallAsset ? <button type="button" className="btn btn-sm" onClick={() => onRedoMaterial(form.wallAsset!.assetId, materialPattern.redo.reason)}>{materialPattern.redo.label}</button> : null}
          </> : quarter ? <>
            <Pills label="높이 (칸)" options={[1, 2, 3, 4].map((count) => [count, `${count}칸`] as const)} now={form.height} onPick={(height) => set({ height })} />
            <Pills label="조각 수" options={[[6, '6조각'], [10, '10조각']]} now={form.walls} onPick={(walls) => set({ walls: walls === 6 ? 6 : 10 })} />
          </> : <>
            <Pills label="앞면 높이 (칸)" options={[[1, '1칸'], [2, '2칸']]} now={form.frontHeight} onPick={(frontHeight) => set({ frontHeight: frontHeight === 2 ? 2 : 1 })} />
            <NumberField label="윗면 높이 (px)" placeholder={String(defaultTopWallCapHeight(n))} value={form.capHeight} onChange={(capHeight) => set({ capHeight })} />
          </>}
        </fieldset>
      }
    }
  }
  const box = isBox(value)
  return <DirectStage name="wall" label="벽 세트 미리 보기" scene={scene} value={value} sel={sel} busy={busy} onChange={onChange} onSel={onSel}>
    {wallView(game, value) === 'side' ? null : <PieceStrip label="끌어 놓을 것" disabled={busy} onPick={(piece) => {
      const next = put(value, piece, sel === 'floor' ? 'floor' : 'wall') ?? put(value, piece, 'floor')
      if (next) onChange(next)
    }} pieces={[
      ...pieces.map((row) => ({ id: rowKey(row), text: row.name, title: `${row.version?.version}판`, why: refusePick(value, rowKey(row)), picture: <Swatch row={row} />, on: box && (rowKey(row) === rowKey(value.wallAsset) || row.assetId === value.floor) })),
      ...actors.map((row) => ({ id: rowKey(row), text: row.name, title: '견본 방의 캐릭터', picture: <b aria-hidden="true">☻</b>, on: row.assetId === value.actor }))
    ]} />}
    {children}
  </DirectStage>
}
