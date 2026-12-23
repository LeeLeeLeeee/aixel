import type { ReactNode } from 'react'
import type { AssetOutputChoice } from '../../../shared/assetInputs'
import type { StageDefaults } from '../../../shared/stages'
import { tileMotionSettingsProblem } from '../../../shared/tileKinds'
import { layoutOf, lowerModeOf, otherGameNote, profileView, tilesetMaterials, type TileForm } from '../TileFields'
import { boundsOf, cellAt, centered, groundMatrix, outline, project, type Point } from './geo'
import { Choices, clamp, DirectStage, Grip, Part, PieceStrip, Pills, Tag, type Look, type Scene } from './stage'
import { heightOf, InPlace, paint, Pattern, Person, rowKey, RowSelect, scaleFor, sizeOf, SizePanel, sizeWork, Swatch } from './tileParts'
import { viewNow, viewpointScene } from './viewpoint'

const FIELD = [[0, 0, 0], [5, 0, 0], [5, 5, 0], [0, 5, 0]] as const
/** 견본 밭에서 위 재질이 덮는 자리(칸). */
const PATCH = [[1.2, 1], [3.8, 1], [4, 1.2], [4, 3.8], [3.8, 4], [1.2, 4], [1, 3.8], [1, 1.2]] as const
const PIECE = 24
const MOTIONS = [['still', '없음'], ['scroll', '흐르는 물']] as const
const EMPTY = 'empty'
type Side = 'upper' | 'lower'
const SIDE_WORDS: Record<Side, readonly [label: string, holder: string]> = { upper: ['위 재질', '예: 잔디'], lower: ['아래 재질', '예: 물'] }

/** 새 타일셋: 견본 밭의 위와 아래에 재질을 놓고, 조각 판의 모서리로 16장과 47장을 정합니다. */
export function TilesetStage({ value, onChange, sel, onSel, busy, game, profiles, outputs, native, children }: {
  native?: boolean
  value: TileForm
  onChange: (value: TileForm) => void
  sel: string | null
  onSel: (sel: string | null) => void
  busy: boolean
  game: StageDefaults | null
  profiles: readonly StageDefaults[]
  outputs: readonly AssetOutputChoice[]
  children?: ReactNode
}): React.JSX.Element {
  const pickOf = (form: TileForm) => ({ picked: form.view, game: profileView(game), hasGame: game !== null })
  const viewpoint = viewpointScene<TileForm>({ pickOf, put: (form, view) => ({ ...form, view }) })
  const viewOf = (form: TileForm) => viewNow(pickOf(form))
  const isEmpty = (form: TileForm): boolean => native || lowerModeOf(form, viewOf(form)) === 'empty'
  const scaleOf = (look: Look<TileForm>): number => look.free?.k ?? scaleFor(viewpoint.turnOf(look), FIELD, sizeOf(look.value, game), game, 600, look.H - 210)
  const place = (look: Look<TileForm>) => {
    const m = groundMatrix(viewpoint.turnOf(look)), k = scaleOf(look), unit = k * sizeOf(look.value, game)
    return { k, unit, at: project(m, centered(m, unit, FIELD, look.W / 2, (look.H - 110) / 2), unit) }
  }
  const size = sizeWork(game, 2.5, scaleOf, (form) => viewOf(form) === 'quarter')
  const { usable, unavailable } = tilesetMaterials(outputs, sizeOf(value, game))
  const fits = (row: AssetOutputChoice): boolean => usable.some((item) => item.version?.hash === row.version?.hash && item.assetId === row.assetId)
  const put = (form: TileForm, side: Side, piece: string): TileForm | null => {
    if (piece === EMPTY) return { ...form, lowerMode: 'empty' }
    const row = usable.find((item) => rowKey(item) === piece)
    return row ? { ...form, [`${side}Asset`]: row, ...(side === 'lower' && { lowerMode: 'material' as const }) } : null
  }
  const warning = (form: TileForm, side: Side): string | null => {
    const row = form[`${side}Asset`]
    return row && (fits(row) ? otherGameNote(row, game, viewOf(form), profiles) : '한 칸 크기 불일치')
  }
  const sheet = (W: number, H: number): Point => [W / 2 + 370, Math.max(166, H / 2 - 100)]

  const scene: Scene<TileForm> = {
    draw(look) {
      const { value: form, free, drag, over, W, H } = look, { k, at } = place(look), empty = isEmpty(form), n = sizeOf(form, game), layout = native ? 16 : layoutOf(form, viewOf(form))
      const { left, top, bottom } = boundsOf(cellAt(at, 0, 0, 5, 5)), [sx, sy] = sheet(W, H), columns = layout === 47 ? 7 : 4, corner = at(5, 5), upper = form.upperAsset, lower = empty ? null : form.lowerAsset
      const wide = free?.wide ?? columns, chipX = Math.max(90, left - 84)
      const lines = [1, 2, 3, 4].map((i) => `M${at(i, 0).join(' ')}L${at(i, 5).join(' ')}M${at(0, i).join(' ')}L${at(5, i).join(' ')}`).join('')
      const name = (side: Side, row: AssetOutputChoice, [x, y]: Point): React.JSX.Element => {
        const why = warning(form, side)
        return <Tag x={x} y={y} text={`${row.name}${why ? ` · ${why.split(' · ')[0]}` : ''}`} tone={why ? 'warn' : ''} />
      }
      return {
        hots: [...(usable.length ? [['재질을 끌어다 놓기', ...at(2.5, 3.4)] as const] : []), ['귀퉁이 칸을 눌러 크기', corner[0] + 180, corner[1] + 2], ...(empty ? [] : [['끌면 16장 ↔ 47장', sx + 60, sy + columns * PIECE + 18] as const]), ['빈 곳을 끌면 시점', W / 2 + 380, H / 2 + 140]],
        svg: <>
          <defs><Pattern id="upper" row={upper} at={at} /><Pattern id="lower" row={lower} at={at} /></defs>
          <rect className="new-clear" data-d="turn" x={0} y={0} width={W} height={H} />
          <Person camera={viewOf(form)} x={left - 60} foot={bottom} k={k} height={heightOf(game)} />
          <Tag x={left - 60} y={bottom + 18} text={`기준 키 ${heightOf(game)}px`} />
          {!native && <g data-zone="lower"><Part id="lower" drag="turn" label={`아래쪽 ${empty ? '빈 곳' : lower?.name ?? '말로 설명'}`} on={sel === 'lower'} outline={<path d={outline(cellAt(at, 0, 0, 5, 5))} />}>
            <path className="new-ground" data-empty={empty} data-over={over === 'lower'} style={{ fill: empty ? 'transparent' : paint('lower', lower, '#2c3f52') }} d={outline(cellAt(at, 0, 0, 5, 5))} />
          </Part></g>}
          {!native && form.motion && !empty ? <g className="new-flow">{[0.35, 4.5].map((y) => <path key={y} d={`M${at(0.6, y).join(' ')}L${at(4.2, y).join(' ')}`} />)}</g> : null}
          <g data-zone="upper"><Part id="upper" drag="turn" label={`위쪽 ${upper?.name ?? '말로 설명'}`} on={sel === 'upper'} outline={<path d={outline(PATCH.map(([x, y]) => at(x, y)))} />}>
            <path className="new-ground" data-over={over === 'upper'} style={{ fill: paint('upper', upper, '#4a5a44') }} d={outline(PATCH.map(([x, y]) => at(x, y)))} />
          </Part></g>
          <path className="new-grid" d={lines} />
          <g data-zone="lower"><Part id="tile" drag="turn" label={`한 칸 ${n}×${n}px`} on={sel === 'tile'} outline={<path d={outline(cellAt(at, 4, 4))} />}><path className="new-cell-middle" d={outline(cellAt(at, 4, 4))} /></Part></g>
          <Tag x={corner[0] + 62} y={corner[1] + 2} text={`한 칸 ${n}px`} tone={sel === 'tile' ? 'hot' : ''} />
          {sel === 'tile' && drag !== 'turn' ? <Grip drag="size" x={corner[0]} y={corner[1]} label="한 칸 크기 끌기" text={`${n}px`} cursor="nwse-resize" /> : null}
          {upper ? name('upper', upper, at(2.5, 2.5)) : null}
          {native ? null : empty ? <Tag x={at(2.5, 0.5)[0]} y={at(2.5, 0.5)[1]} text="빈 곳" /> : lower ? name('lower', lower, at(2.5, 0.5)) : null}
          {!native && <Choices x={chipX} y={top + 16} label="움직임" options={MOTIONS} now={form.motion ? 'scroll' : 'still'} onPick={(id) => { if (!busy) onChange({ ...form, motion: id === 'scroll' }) }} />}
          {!native && form.motion ? <Tag x={chipX} y={top + 46} text={tileMotionSettingsProblem({ tileSize: n, view: viewOf(form) }) ? '4px의 배수만' : '움직임 단계 추가'} tone="dim" /> : null}
          {!native && <><Part id="layout" drag={empty ? undefined : 'layout'} label={`타일 구성 ${layout}장`} on={sel === 'layout'} cursor={empty ? 'pointer' : 'nwse-resize'} outline={<rect x={sx - 3} y={sy - 3} width={columns * PIECE + 6} height={columns * PIECE + 6} rx={4} />}>
            <rect className="new-clear" x={sx} y={sy} width={columns * PIECE} height={columns * PIECE} />
            {sel === 'layout' && !empty ? <rect className="new-cell-ghost" x={sx} y={sy} width={7 * PIECE} height={7 * PIECE} /> : null}
            {Array.from({ length: layout }, (_, i) => <rect key={i} className="new-cut" x={sx + (i % columns) * PIECE + 1} y={sy + Math.floor(i / columns) * PIECE + 1} width={PIECE - 2} height={PIECE - 2} rx={2} />)}
          </Part>
          <Tag x={sx + (columns * PIECE) / 2} y={sy - 20} text={layout === 16 ? '16장 · 꼭짓점' : '47장 · 여덟 이웃'} tone={sel === 'layout' ? 'hot' : ''} />
          {sel === 'layout' && !empty ? <Grip drag="layout" x={sx + wide * PIECE} y={sy + wide * PIECE} label="타일 구성 끌기" text={`${layout}장`} cursor="nwse-resize" /> : null}
          </>}
          {viewpoint.tag(look, W / 2, Math.min(H - 100, bottom + 34), onChange)}
        </>
      }
    },
    fields(look) {
      const { value: form } = look, { at } = place(look)
      return (['upper', 'lower'] as const).filter((side) => !form[`${side}Asset`] && (side === 'upper' || !isEmpty(form))).map((side) => {
        const [x, y] = at(2.5, side === 'upper' ? 2.5 : 0.5), [label, holder] = SIDE_WORDS[side]
        return <InPlace key={side} x={x} y={y} zone={side} label={`${native ? '만들 재질' : label} 설명`} holder={`${label} · ${holder}`} value={form[side]} max={200} busy={busy} onChange={(words) => onChange({ ...form, [side]: words })} />
      })
    },
    drop: (piece, zone, form) => put(form, !native && zone === 'lower' ? 'lower' : 'upper', piece),
    drags: {
      ...viewpoint.drags, ...size.drags,
      layout: (_arg, { value: form }) => {
        if (isEmpty(form)) return null
        const start = form.layout === 47 ? 7 : 4
        return {
          move(dx, dy) {
            const wide = clamp(start + (dx + dy) / 2 / PIECE, 3.6, 7.3)
            return { free: { wide }, value: { ...form, layout: wide > 5.5 ? 47 : 16 } }
          },
          rest: (next) => ({ wide: next.layout === 47 ? 7 : 4 })
        }
      }
    },
    keys: { ...viewpoint.keys, ...size.keys, layout: (_arg, dx, dy, _big, { value: form }) => (isEmpty(form) ? null : { ...form, layout: (dx || dy) > 0 ? 47 : 16 }) },
    panel({ value: form }) {
      const empty = isEmpty(form)
      const material = (side: Side): React.JSX.Element => {
        const row = form[`${side}Asset`], why = warning(form, side)
        return <>
          <RowSelect label={SIDE_WORDS[side][0]} rows={row && !fits(row) ? [row, ...usable] : usable} none="말로 설명" value={row} game={game} profiles={profiles} disabled={busy} invalid={!!row && !fits(row)}
            onPick={(next) => onChange({ ...form, [`${side}Asset`]: next })} />
          {why ? <p className="hint hint-warn">{why}</p> : null}
          {unavailable.map(({ assetId, name, output }) => <p className="hint" key={assetId}>
            {name} · {output?.shape === 'picture' ? `한 칸 ${output.width}×${output.height}px · 크기 불일치` : '마무리 확정 필요'}
          </p>)}
        </>
      }
      if (sel === 'view') return viewpoint.panel(form, onChange)
      if (sel === 'tile') return { title: '한 칸', body: <SizePanel form={form} game={game} busy={busy} onChange={onChange} /> }
      if (sel === 'upper') return { title: '위쪽', body: material('upper') }
      if (native) return null
      if (sel === 'lower') return {
        title: '아래쪽', body: <>
          <Pills label="아래쪽 바탕" options={[['material', '재질'], ['empty', '빈 곳']]} now={empty ? 'empty' : 'material'} disabled={busy} onPick={(lowerMode) => onChange({ ...form, lowerMode })} />
          {empty ? <>
            <p className="hint">내보낸 타일에서 투명하게 표시됩니다.</p>
            {form.upperAsset ? null : <p className="hint">말로 설명한 위 재질 · 재질부터 만들고 확정 뒤 덮개</p>}
          </> : material('lower')}
        </>
      }
      if (sel !== 'layout') return null
      const why = empty ? '빈 곳 덮개는 16장만' : null
      return { title: '조각 판', body: <Pills label="타일 구성" options={[[16, '16장 · 꼭짓점'], [47, '47장 · 여덟 이웃', why]]} now={layoutOf(form, viewOf(form))} disabled={busy} onPick={(layout) => onChange({ ...form, layout: layout === 47 ? 47 : 16 })} hint={why} /> }
    }
  }
  const empty = isEmpty(value), target: Side = !native && (sel === 'lower' || (sel !== 'upper' && !!value.upperAsset)) ? 'lower' : 'upper'
  return <DirectStage name="tileset" label="타일셋 미리 보기" scene={scene} value={value} sel={sel} busy={busy} onChange={onChange} onSel={onSel}>
    <p className="hint">{native ? '재질 그림을 고르거나 만들 재질을 설명하세요.' : '쿼터뷰 타일셋은 아직 시안을 줄여 만듭니다.'}</p>
    <PieceStrip label="끌어 놓을 재질" disabled={busy} onPick={(piece) => {
      const next = put(value, target, piece)
      if (next) onChange(next)
    }} pieces={[
      ...usable.map((row) => ({ id: rowKey(row), text: row.name, title: `${row.version?.version}판`, picture: <Swatch row={row} />, on: rowKey(row) === rowKey(value.upperAsset) || (!empty && rowKey(row) === rowKey(value.lowerAsset)) })),
      ...(!native ? [{ id: EMPTY, text: '빈 곳', title: '아래쪽을 비움', picture: <b aria-hidden="true">▨</b>, on: empty }] : [])
    ]} />
    {children}
  </DirectStage>
}
