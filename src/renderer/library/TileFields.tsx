import { useEffect, useState } from 'react'
import materialPattern from '../../../resources/rules/materialPattern.json'
import type { AssetInputChoice, AssetOutputChoice } from '../../shared/assetInputs'
import { NO_PROFILE_DEFAULTS, gameLabel, type StageDefaults } from '../../shared/stages'
import { BOX_WALL_VARIANTS, BOX_WALL_MATERIAL_SLOT, DOOR_LEAF_SLOT, DOOR_WALL_SLOT, defaultTopWallCapHeight, REPEAT_LABELS, tileKindSettingsProblem, tileMotionSettingsProblem, TOP_WALL_SHAPE_LABELS, type TileKind, type TileKindSettings, type TileView, type TopWallShape } from '../../shared/tileKinds'
import { StepChips } from '../common/StepChips'
import { MaterialRepeatPreview, MaterialSizePreview, MaterialVariantsPreview, MaterialViewPreview } from './MaterialPreview'
export const VIEWS: Record<TileView, string> = { side: '옆모습', 'top-down': '탑다운', quarter: '쿼터뷰' }

export const tileKind = (value: string): value is TileKind => value === 'material' || value === 'tileset' || value === 'wall' || value === 'door'

export interface TileForm {
  size: string
  view: TileView | ''
  repeat: 'horizontal' | 'vertical' | 'both'
  variants: number
  layout: 16 | 47
  upper: string
  lower: string
  lowerMode?: 'material' | 'empty'
  upperAsset: AssetOutputChoice | null
  lowerAsset: AssetOutputChoice | null
  height: number
  frontHeight: 1 | 2
  capHeight: string
  walls: 6 | 10
  actor: string
  /** W95: a top-down wall's shape; a new one is 「상자 안」. */
  shape: TopWallShape
  wallVariants: number
  /** W95 box wall: its material in words, or a material asset (every variant of its confirmed version). */
  wallWords: string
  wallAsset: AssetOutputChoice | null
  /** W95 box wall: the floor asset under its sample rooms (a top-down material or tileset), or ''. */
  floor: string
  /** M41: 「움직임: 흐르는 물」 adds 06 움직임 after 05 (tilesets only). */
  motion: boolean
  /** W96 문틀 벌: the box wall set, the door leaf material, 잠김, and the set name. */
  doorWall?: AssetOutputChoice | null
  doorLeaf?: AssetOutputChoice | null
  locked?: boolean
  exitSet?: string
}

export const EMPTY_TILE: TileForm = { size: '', view: '', repeat: 'both', variants: 1, layout: 16, upper: '', lower: '', upperAsset: null, lowerAsset: null, height: 2, frontHeight: 1, capHeight: '', walls: 6, actor: '', shape: 'box', wallVariants: BOX_WALL_VARIANTS, wallWords: '', wallAsset: null, floor: '', motion: false }

export const SIZE_STEPS = [16, 24, 32, 48, 64]

export const defaultSize = (profile: StageDefaults | null) => profile?.tileSize?.width === profile?.tileSize?.height ? profile?.tileSize?.width ?? 16 : 16
export const wallGameView = (profile: StageDefaults | null): TileView => profile ? profileView(profile) : 'quarter'
/** 벽과 문틀 벌의 시점. 옆모습 규격이 없어, 다른 종류에서 고른 옆모습은 게임 시점으로 봅니다. */
export const wallView = (profile: StageDefaults | null, form: Pick<TileForm, 'view'>): TileView => form.view && form.view !== 'side' ? form.view : wallGameView(profile)

/** W96: a 문틀 벌's wall set must be seen the way the door set is (a top-down set for a top-down one, a quarter one for quarter). */
export function doorWallFits(wall: AssetOutputChoice | null | undefined, profile: StageDefaults | null, view: TileView = wallGameView(profile)): boolean {
  return !wall?.boxWall || wall.boxWall.view === view
}
export function doorWallChoices(outputs: readonly AssetOutputChoice[], profile: StageDefaults | null, view: TileView = wallGameView(profile)): AssetOutputChoice[] {
  return outputs.filter((row) => row.kind === 'wall' && row.version && row.boxWall && doorWallFits(row, profile, view))
}
/** 확정된 재질. 상자 안 벽과 문짝은 한 칸 크기가 달라도 받습니다(W95). */
export const confirmedMaterials = (outputs: readonly AssetOutputChoice[]): AssetOutputChoice[] => outputs.filter(({ kind, output, version }) => kind === 'material' && version && output?.shape === 'picture')
/** 타일셋에 놓을 수 있는 재질과, 크기가 다르거나 확정하지 않아 놓을 수 없는 재질. */
export function tilesetMaterials(outputs: readonly AssetOutputChoice[], size: number): { usable: AssetOutputChoice[]; unavailable: AssetOutputChoice[] } {
  const materials = outputs.filter(({ kind }) => kind === 'material')
  const usable = materials.filter(({ output, version }) => version && output?.shape === 'picture' && output.width === size && output.height === size)
  return { usable, unavailable: materials.filter((row) => !usable.includes(row)) }
}

export const lowerModeOf = (form: TileForm, view: TileView) => form.lowerMode ?? (view === 'side' ? 'empty' : 'material')
/** W84 rfcover: a new 빈 곳 덮개 is 16 pieces only (its edge goes by 맵 칠하기 · 경계 모양); 47장 빈 곳 assets made before stay as they are. */
export const layoutOf = (form: TileForm, view: TileView): 16 | 47 => lowerModeOf(form, view) === 'empty' ? 16 : form.layout
export const profileView = (profile: StageDefaults | null): TileView => profile?.camera ?? (profile?.view === 'top' ? 'top-down' : 'side')

/** `paletteColors`: the new-asset form's picked palette (M26 D3), which the run adds the materials' colours to. */
export function buildTile(kind: TileKind, form: TileForm, profile: StageDefaults | null, paletteColors: string[] | null) {
  const tileSize = form.size ? Number(form.size) : defaultSize(profile)
  const view = form.view || profileView(profile)
  const inputs: AssetInputChoice[] = []
  const palette = new Set(paletteColors ?? [])
  let inputWhy: string | null = null
  let prerequisite: string | null = null
  const choice = (side: 'upper' | 'lower') => {
    const found = form[`${side}Asset`]
    if (!found) return { source: 'words' as const, description: form[side].trim(), ...(side === 'lower' && { opaque: true as const }) }
    const id = found.assetId
    if (found?.output?.shape !== 'picture' || !found.version || (found.output.width !== tileSize || found.output.height !== tileSize)) {
      inputWhy = '한 칸 크기에 맞는 재질 선택 필요'
    } else {
      inputs.push({ slot: side, assetId: id, version: found.version })
      for (const color of found.output.palette) palette.add(color)
    }
    return { source: 'asset' as const, assetId: id }
  }
  const wallFields = () => {
    const quarter = wallView(profile, form) === 'quarter'
    if (quarter && form.shape !== 'box') return { view: 'quarter' as const, height: form.height, layout: form.walls }
    if (form.shape !== 'box') return { view: 'top-down' as const, frontHeight: form.frontHeight, capHeight: form.capHeight === '' ? defaultTopWallCapHeight(tileSize) : Number(form.capHeight) }
    const found = form.wallAsset
    if (!found && !form.wallWords.trim()) prerequisite = '재질 선택 또는 설명 필요'
    if (found && !found.version) inputWhy = '마무리를 확정한 재질 선택 필요'
    else if (found?.version) inputs.push({ slot: BOX_WALL_MATERIAL_SLOT, assetId: found.assetId, version: found.version })
    return { view: quarter ? 'quarter' as const : 'top-down' as const, shape: 'box' as const, ...(quarter && { variants: form.wallVariants }), floor: form.floor || null,
      material: found ? { source: 'asset' as const, assetId: found.assetId } : { source: 'words' as const, description: form.wallWords.trim() } }
  }
  const door = () => {
    const wall = form.doorWall ?? null
    const leaf = form.doorLeaf ?? null
    if (!wall?.version) prerequisite = '벽 세트 선택 필요'
    else if (!leaf?.version) prerequisite = '문짝 재질 선택 필요'
    else if (!doorWallFits(wall, profile, wallView(profile, form))) inputWhy = '시점이 다른 벽 세트 · 다시 고르기'
    else inputs.push({ slot: DOOR_WALL_SLOT, assetId: wall.assetId, version: wall.version }, { slot: DOOR_LEAF_SLOT, assetId: leaf.assetId, version: leaf.version })
    return { view: wallView(profile, form) === 'quarter' ? 'quarter' as const : 'top-down' as const, tileSize: wall?.boxWall?.tileSize ?? tileSize, wall: wall?.assetId ?? '', leaf: leaf?.assetId ?? '',
      states: form.locked ? ['closed' as const, 'open' as const, 'locked' as const] : ['closed' as const, 'open' as const], exitSet: (form.exitSet ?? '').trim() }
  }
  const settings: TileKindSettings = kind === 'door' ? { kind, door: door() } : kind === 'material'
    ? { kind, material: { tileSize, view, repeat: form.repeat, variants: form.variants } }
    : kind === 'tileset'
      ? { kind, tileset: { tileSize, view, layout: layoutOf(form, view), upper: choice('upper'), lower: lowerModeOf(form, view) === 'empty' ? { source: 'empty' } : choice('lower'), ...(form.motion && { motion: 'scroll' as const }) } }
      : { kind, wall: { tileSize, actor: form.actor || null, ...wallFields() } }
  const wallWhy = kind === 'wall' && wallView(profile, form) === 'side' ? '벽 세트에는 옆모습이 없습니다.'
    : kind === 'door' && wallView(profile, form) === 'side' ? '문틀 벌에는 옆모습이 없습니다.' : null
  const why = wallWhy ?? prerequisite ?? tileKindSettingsProblem(settings) ?? inputWhy ?? (palette.size > 64 ? `재질 포함 ${palette.size}색 · 최대 64색` : null)
  return { settings, why, inputs }
}

/** W85: whose material a choice is, as the list shows it: the game's name and the material's view. */
function materialGame(row: AssetOutputChoice, profiles: readonly StageDefaults[]): string {
  const game = row.gameId ? gameLabel(profiles.find((p) => p.gameId === row.gameId) ?? { gameId: row.gameId }) : '게임 없음'
  return row.view ? `${game} ${VIEWS[row.view]}` : game
}

export function groupedByGame(rows: readonly AssetOutputChoice[], profile: StageDefaults | null, profiles: readonly StageDefaults[]): [string, AssetOutputChoice[]][] {
  const groups = new Map<string, AssetOutputChoice[]>()
  const own = rows.filter((row) => (row.gameId ?? null) === (profile?.gameId ?? null))
  for (const row of [...own, ...rows.filter((row) => !own.includes(row))]) {
    const game = materialGame(row, profiles)
    groups.set(game, [...groups.get(game) ?? [], row])
  }
  return [...groups]
}

/** W85: a short line when the chosen material was made for another game or view, with the colours it adds. */
export function otherGameNote(row: AssetOutputChoice, profile: StageDefaults | null, view: TileView, profiles: readonly StageDefaults[]): string | null {
  const otherGame = (row.gameId ?? null) !== (profile?.gameId ?? null)
  if (!otherGame && (!row.view || row.view === view)) return null
  const fixed = profile?.palette ? new Set(profile.palette.map((color) => color.toLowerCase())) : null
  const added = fixed && row.output?.shape === 'picture' ? row.output.palette.filter((color) => !fixed.has(color.toLowerCase())).length : 0
  return `${otherGame ? '다른 게임' : '다른 시점'} 재질 · ${materialGame(row, profiles)}${added ? ` · 게임 팔레트 밖 ${added}색 더함` : ''}`
}

/** 상자 안 벽에 고른 재질의 무늬가 촘촘한지 미리 봅니다. */
export function useWallPattern(root: string, form: TileForm, profile: StageDefaults | null): { dense: boolean; error?: string } | null {
  const size = form.size ? Number(form.size) : defaultSize(profile), view = wallView(profile, form)
  const material = form.shape === 'box' ? form.wallAsset?.version : null
  const variants = view === 'quarter' ? form.wallVariants : undefined
  const key = material && buildTile('wall', form, profile, null).why === null ? JSON.stringify([root, material, view, size, variants]) : null
  const [pattern, setPattern] = useState<{ key: string; dense: boolean; error?: string } | null>(null)
  useEffect(() => {
    if (!key || !material || view === 'side') return
    let active = true
    void window.aixelStageSetup.wallMaterialPattern(root, material, { view, tileSize: size, variants }).then((result) => {
      if (!active) return
      setPattern(result.ok ? { key, dense: result.dense } : { key, dense: false, error: result.error })
    }, (error: unknown) => {
      if (active) setPattern({ key, dense: false, error: String(error) })
    })
    return () => { active = false }
  }, [root, key])
  return pattern?.key === key ? pattern : null
}

const VIEW_NOW: Record<TileView, string> = { side: '옆 단면', 'top-down': '탑다운 바닥', quarter: '마름모 바닥' }
const REPEAT_NOW: Record<TileForm['repeat'], string> = { horizontal: '좌우 이음', vertical: '위아래 이음', both: '사방 이음' }
interface Card<T> { value: T; text: string; picture: React.ReactNode }

/**
 * W66g 리뷰 8: a material pick as cards, each with its own example picture, so the choices are seen side by side. The line underneath shows the current value or a validation message.
 */
export function PickCards<T extends string | number>({ label, cards, value, onPick, now, extra }: {
  label: string; cards: readonly Card<T>[]; value: T; onPick: (value: T) => void; now: string; extra?: React.ReactNode
}): React.JSX.Element {
  return <div className="mat-pick" role="group" aria-label={label}>
    <div className="field-label">{label}</div>
    <div className="mat-pick-row">
      {cards.map((card) => <button key={String(card.value)} type="button" className="mat-card" aria-pressed={card.value === value} onClick={() => onPick(card.value)}>
        <span className="mat-card-picture" aria-hidden="true">{card.picture}</span>
        <span className="mat-card-name">{card.text}</span>
      </button>)}
      {extra}
    </div>
    <p className="hint mat-pick-now">{now}</p>
  </div>
}

export function TileFields({ root, kind, form, profile, profiles, outputs, onChange, onRedoMaterial, exitSetTaken }: {
  root: string; kind: TileKind; form: TileForm; profile: StageDefaults | null; profiles: readonly StageDefaults[]; outputs: AssetOutputChoice[]; onChange: (next: TileForm) => void
  onRedoMaterial: (assetId: string, reason: string) => void
  exitSetTaken?: string | null
}) {
  const size = form.size ? Number(form.size) : defaultSize(profile)
  const materials = outputs.filter(({ kind }) => kind === 'material')
  const usable = materials.filter(({ output, version }) => version && output?.shape === 'picture' && output.width === size && output.height === size)
  const unavailable = materials.filter((row) => !usable.includes(row))
  // W95: a box wall takes a material of any tile size (its repeat is laid along the wall as it is).
  const confirmedMaterials = materials.filter(({ output, version }) => version && output?.shape === 'picture')
  const wallMaterial = kind === 'wall' && form.shape === 'box' ? form.wallAsset?.version : null
  const camera = wallView(profile, form)
  const wallVariants = camera === 'quarter' ? form.wallVariants : undefined
  const patternKey = wallMaterial && buildTile('wall', form, profile, null).why === null
    ? JSON.stringify([root, wallMaterial, camera, size, wallVariants]) : null
  const [pattern, setPattern] = useState<{ key: string; dense: boolean; error?: string } | null>(null)
  useEffect(() => {
    if (!patternKey || !wallMaterial || camera === 'side') return
    let active = true
    void window.aixelStageSetup.wallMaterialPattern(root, wallMaterial, { view: camera, tileSize: size, variants: wallVariants }).then((result) => {
      if (!active) return
      setPattern(result.ok ? { key: patternKey, dense: result.dense } : { key: patternKey, dense: false, error: result.error })
    }, (error: unknown) => {
      if (active) setPattern({ key: patternKey, dense: false, error: String(error) })
    })
    return () => { active = false }
  }, [root, patternKey, wallMaterial, camera, size, wallVariants])
  const checkedPattern = pattern?.key === patternKey ? pattern : null
  const selectedWallMaterial = form.wallAsset
  const wallMaterials = selectedWallMaterial && !confirmedMaterials.some(({ assetId, version }) =>
    assetId === selectedWallMaterial.assetId && version?.version === selectedWallMaterial.version?.version)
    ? [...confirmedMaterials, selectedWallMaterial] : confirmedMaterials
  const gameView = profileView(profile)
  const view = form.view || gameView
  const lowerMode = lowerModeOf(form, view)
  const motionWhy = tileMotionSettingsProblem({ tileSize: size, view })
  // W66g 리뷰 8: the material's 「직접」 card keeps what is being typed; only 8–64px is saved, as 「직접 적기」 did.
  const presetSizes = SIZE_STEPS.filter((n) => n !== defaultSize(profile))
  const custom = form.size !== '' && !presetSizes.includes(Number(form.size))
  const [typing, setTyping] = useState(custom ? form.size : '')
  const sizeField = <StepChips label="한 칸 크기" value={form.size} onPick={(v) => onChange({ ...form, size: v })}
    steps={[{ value: '', text: `게임 기본 ${defaultSize(profile)}px` }, ...[16, 24, 32, 48, 64].map((n) => ({ value: String(n), text: `${n}px` }))]}
    now={`한 칸 ${size}×${size}px`} typed={{ min: 8, max: 64, unit: 'px', onTyped: (n) => onChange({ ...form, size: String(n) }) }} />
  const viewField = <label>시점
    <select className="input" aria-label="시점" value={form.view} onChange={(e) => onChange({ ...form, view: e.target.value as TileForm['view'] })}>
      <option value="">게임 시점 따르기</option>
      {Object.entries(VIEWS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select>
  </label>
  // W66 (U6b), W66g 리뷰 8: a material's four picks as cards with their example pictures; 시점 and 반복 방향 share a row.
  if (kind === 'material') {
    const height = profile?.characterHeight ?? NO_PROFILE_DEFAULTS.characterHeight
    const typedSize = Number(typing)
    const typedWhy = typing !== '' && !(typedSize >= 8 && typedSize <= 64) ? '한 칸 크기 · 8–64px' : null
    const sizeCard = (value: string, text: string, n: number): Card<string> => ({ value, text, picture: <MaterialSizePreview size={n} characterHeight={height} /> })
    return <div className="material-grid">
      <div>
        <PickCards label="한 칸 크기" value={custom ? '직접' : form.size} onPick={(value) => { setTyping(''); onChange({ ...form, size: value }) }}
          cards={[sizeCard('', `게임 기본 ${defaultSize(profile)}px`, defaultSize(profile)), ...presetSizes.map((n) => sizeCard(String(n), `${n}px`, n))]}
          now={typedWhy ?? `한 칸 ${size}×${size}px · 기준 키 ${height}px`}
          extra={<label className={custom ? 'mat-card mat-card-on' : 'mat-card'}>
            <span className="mat-card-picture" aria-hidden="true"><MaterialSizePreview size={custom ? size : 64} characterHeight={height} /></span>
            <span className="mat-card-name">직접 <input className="input input-sm mat-card-input" inputMode="numeric" aria-label="한 칸 크기 직접 (px)"
              aria-invalid={typedWhy !== null} value={typing} onChange={(e) => {
                const text = e.target.value.replace(/[^0-9]/g, '').slice(0, 2)
                setTyping(text)
                const n = Number(text)
                if (n >= 8 && n <= 64) onChange({ ...form, size: String(n) })
              }} />px</span>
          </label>} />
      </div>
      <div className="material-pair">
      <PickCards label="시점" value={form.view} onPick={(value) => onChange({ ...form, view: value })}
        cards={[{ value: '' as TileForm['view'], text: `${VIEWS[gameView]} · 게임 시점`, picture: <MaterialViewPreview view={gameView} /> },
          ...(Object.keys(VIEWS) as TileView[]).filter((id) => id !== gameView).map((id) => ({ value: id as TileForm['view'], text: VIEWS[id], picture: <MaterialViewPreview view={id} /> }))]}
        now={`${VIEW_NOW[view]}${view !== gameView ? ' · 게임 시점과 다름' : ''}`} />
      <PickCards label="반복 방향" value={form.repeat} onPick={(value) => onChange({ ...form, repeat: value })}
        cards={(Object.keys(REPEAT_LABELS) as TileForm['repeat'][]).map((id) => ({ value: id, text: REPEAT_LABELS[id], picture: <MaterialRepeatPreview repeat={id} /> }))}
        now={`${REPEAT_NOW[form.repeat]}`} />
      </div>
      <div>
        <PickCards label="변형 수" value={form.variants} onPick={(value) => onChange({ ...form, variants: value })}
          cards={[1, 2, 3, 4].map((count) => ({ value: count, text: `${count}가지`, picture: <MaterialVariantsPreview count={count} /> }))}
          now={`${form.variants}장${form.variants > 1 ? ' 섞기' : ''}`} />
      </div>
    </div>
  }
  if (kind === 'door') {
    const walls = doorWallChoices(outputs, profile)
    const value = (row: AssetOutputChoice | null | undefined) => row ? `${row.assetId}/${row.version?.version}` : ''
    return <div className="kind-fields">
      <label>벽 세트
        <select className="input" aria-label="벽 세트" value={value(form.doorWall)} onChange={(e) => onChange({ ...form, doorWall: walls.find((row) => value(row) === e.target.value) ?? null })}>
          <option value="">고르기</option>
          {walls.map((row) => <option key={value(row)} value={value(row)}>{row.name} · {row.version?.version}판 · {row.boxWall?.tileSize}px</option>)}
        </select>
      </label>
      <label>문짝 재질
        <select className="input" aria-label="문짝 재질" value={value(form.doorLeaf)} onChange={(e) => onChange({ ...form, doorLeaf: confirmedMaterials.find((row) => value(row) === e.target.value) ?? null })}>
          <option value="">고르기</option>
          {groupedByGame(confirmedMaterials, profile, profiles).map(([game, rows]) => <optgroup key={game} label={game}>
            {rows.map((row) => <option key={value(row)} value={value(row)}>{row.name} · {row.version?.version}판</option>)}
          </optgroup>)}
        </select>
      </label>
      <label className="check"><input type="checkbox" checked={!!form.locked} onChange={(e) => onChange({ ...form, locked: e.target.checked })} /> 잠김도 만들기</label>
      <label>벌 이름
        <input className="input" aria-label="벌 이름" aria-describedby="door-set-name-note" aria-invalid={!!exitSetTaken} placeholder="예: root_gate" maxLength={32} value={form.exitSet ?? ''} onChange={(e) => onChange({ ...form, exitSet: e.target.value })} />
      </label>
      <p className="hint exit-set-note" id="door-set-name-note" aria-live="polite" title={exitSetTaken ?? undefined}>{exitSetTaken}</p>
      <p className="hint">닫힘과 열림{form.locked ? ', 잠김' : ''} × 위·아래·왼쪽·오른쪽{wallView(profile, form) === 'quarter' ? ' · 앞벽 낮게 아래·오른쪽' : ''} · 한 칸 {form.doorWall?.boxWall?.tileSize ?? size}px</p>
    </div>
  }
  return <div className="kind-fields">
    {sizeField}
    {kind === 'wall' ? <div>
      <div className="field-label">시점</div>
      <span>{wallView(profile, form) === 'top-down' ? '위에서 봄' : VIEWS[wallView(profile, form)]}{profile ? <span className="hint"> · 게임 제작 시점 따름</span> : null}</span>
    </div> : viewField}
    {kind === 'tileset' ? <>
      {/* The reason sits on the label line, so picking 빈 곳 moves nothing below. */}
      <label>타일 구성{lowerMode === 'empty' ? <span className="hint"> · 빈 곳 덮개는 16장만</span> : null}
        <select className="input" aria-label="타일 구성" value={layoutOf(form, view)} onChange={(e) => onChange({ ...form, layout: e.target.value === '16' ? 16 : 47 })}>
          <option value={16}>16장 · 꼭짓점</option><option value={47} disabled={lowerMode === 'empty'}>47장 · 여덟 이웃</option>
        </select></label>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
        {(['upper', 'lower'] as const).map((side) => {
          const label = side === 'upper' ? '위 재질' : '아래 재질'
          const chosen = form[`${side}Asset`]
          const wrongSize = chosen && !usable.some((item) => item.version?.hash === chosen.version?.hash && item.assetId === chosen.assetId)
          const choices = wrongSize ? [chosen, ...usable] : usable
          return <div key={side}>
            {side === 'lower' ? <label>아래쪽
              <select className="input" aria-label="아래쪽" value={lowerMode} onChange={(e) => onChange({ ...form, lowerMode: e.target.value === 'empty' ? 'empty' : 'material' })}>
                <option value="material">재질</option><option value="empty">빈 곳</option>
              </select>
            </label> : null}
            {side === 'upper' || lowerMode === 'material' ? <>
            <label>{label}
              <select className="input" aria-label={label} aria-invalid={!!wrongSize} value={chosen ? `${chosen.assetId}/${chosen.version?.version}` : ''} onChange={(e) => {
                const row = choices.find(({ assetId, version }) => `${assetId}/${version?.version}` === e.target.value)
                onChange({ ...form, [`${side}Asset`]: row ?? null })
              }}>
                <option value="">말로 설명</option>
                {/* W85: grouped by the game and view each material was made for, this game's first. */}
                {groupedByGame(choices, profile, profiles).map(([game, rows]) => <optgroup key={game} label={game}>
                  {rows.map(({ assetId, name, version }) => <option key={`${assetId}/${version?.version}`} value={`${assetId}/${version?.version}`}>{name} · {version?.version}판</option>)}
                </optgroup>)}
              </select>
            </label>
            <div style={{ minHeight: 36 }}>
              {chosen ? (wrongSize ? <span className="hint hint-warn">한 칸 크기 불일치</span>
                : otherGameNote(chosen, profile, view, profiles) ? <span className="hint hint-warn">{otherGameNote(chosen, profile, view, profiles)}</span> : null)
                : <input className="input" aria-label={`${label} 설명`} placeholder={side === 'upper' ? '예: 잔디' : '예: 물'} value={form[side]} maxLength={200}
                  onChange={(e) => onChange({ ...form, [side]: e.target.value })} />}
            </div>
            </> : <>
              <p className="hint">내보낸 타일에서 투명하게 표시됩니다.</p>
              {/* W84 덮개 (가): a described upper material is made as a material first (`coverFirst.ts`). */}
              {form.upperAsset ? null : <p className="hint">말로 설명한 위 재질 · 재질부터 만들고 확정 뒤 덮개</p>}
            </>}
          </div>
        })}
      </div>
      <fieldset className="tile-motion-pick">
        <legend>움직임</legend>
        <div className="seg" role="group" aria-label="움직임">
          <button type="button" aria-pressed={!form.motion} onClick={() => onChange({ ...form, motion: false })}>없음 <span className="tile-motion-chosen" aria-hidden="true">선택</span></button>
          <button type="button" aria-pressed={form.motion} onClick={() => onChange({ ...form, motion: true })}>흐르는 물 <span className="tile-motion-chosen" aria-hidden="true">선택</span></button>
        </div>
        <p className={form.motion && motionWhy ? 'hint hint-warn' : 'hint'} style={{ minHeight: '1lh' }}>
          {form.motion ? (motionWhy ? '쿼터뷰 움직임 · 한 칸 크기는 4px의 배수' : '움직임 단계 추가') : null}
        </p>
      </fieldset>
      {unavailable.map(({ assetId, name, output }) => <p className="hint" key={assetId}>
        {name} · {output?.shape === 'picture' ? `한 칸 ${output.width}×${output.height}px · 크기 불일치` : '마무리 확정 필요'}
      </p>)}
    </> : null}
    {kind === 'wall' ? <>
      {wallView(profile, form) !== 'side' ? <>
      <div className="seg" role="group" aria-label="벽 모양">
        {(Object.keys(TOP_WALL_SHAPE_LABELS) as TopWallShape[]).map((shape) => <button key={shape} type="button" aria-pressed={form.shape === shape}
          onClick={() => onChange({ ...form, shape })}>{shape === 'front' && wallView(profile, form) === 'quarter' ? '기존 조각' : TOP_WALL_SHAPE_LABELS[shape]}</button>)}
      </div>
      {form.shape === 'box' ? <>
      <label>재질
        <select className="input" aria-label="재질" aria-describedby="wall-material-density" value={form.wallAsset ? `${form.wallAsset.assetId}/${form.wallAsset.version?.version}` : ''} onChange={(e) => {
          onChange({ ...form, wallAsset: wallMaterials.find(({ assetId, version }) => `${assetId}/${version?.version}` === e.target.value) ?? null })
        }}>
          <option value="">말로 설명</option>
          {groupedByGame(wallMaterials, profile, profiles).map(([game, rows]) => <optgroup key={game} label={game}>
            {rows.map(({ assetId, name, version }) => <option key={`${assetId}/${version?.version}`} value={`${assetId}/${version?.version}`}>{name} · {version?.version}판</option>)}
          </optgroup>)}
        </select>
      </label>
      <div style={{ minHeight: 36, display: 'flex', alignItems: 'center', gap: 8 }}>
        {form.wallAsset ? <span className="hint">변형 모두 사용</span>
          : <input className="input" aria-label="재질 설명" placeholder="예: 푸른 돌벽" value={form.wallWords} maxLength={200}
            onChange={(e) => onChange({ ...form, wallWords: e.target.value })} />}
        <span id="wall-material-density" className="hint hint-warn" role="status" title={checkedPattern?.error}>
          {checkedPattern?.dense ? materialPattern.warning : checkedPattern?.error ? '무늬 검사 실패' : null}
        </span>
        {checkedPattern?.dense && wallMaterial ? <button type="button" className="btn btn-sm"
          onClick={() => onRedoMaterial(wallMaterial.assetId, materialPattern.redo.reason)}>{materialPattern.redo.label}</button> : null}
      </div>
      {wallView(profile, form) === 'quarter' && <label>변형 수<select className="input" value={form.wallVariants}
        onChange={(e) => onChange({ ...form, wallVariants: Number(e.target.value) })}>
        {Array.from({ length: BOX_WALL_VARIANTS }, (_, i) => <option key={i} value={i + 1}>{i + 1}장</option>)}
      </select></label>}
      <label>견본 방의 바닥<select className="input" aria-label="견본 방의 바닥" value={form.floor} onChange={(e) => onChange({ ...form, floor: e.target.value })}>
        <option value="">고르지 않음</option>
        {outputs.filter(({ kind, version, view }) => (kind === 'material' || kind === 'tileset') && version && view === 'top-down')
          .map(({ assetId, name }) => <option key={assetId} value={assetId}>{name}</option>)}
      </select></label>
      </> : wallView(profile, form) === 'top-down' ? <>
      <label>앞면 높이 (칸)
        <select className="input" value={form.frontHeight} onChange={(e) => onChange({ ...form, frontHeight: e.target.value === '2' ? 2 : 1 })}>
          <option value={1}>1</option><option value={2}>2</option>
        </select>
      </label>
      <label>윗면 높이 (px)
        <input className="input" type="number" min={1} max={size - 1} step={1}
          placeholder={String(defaultTopWallCapHeight(size))} value={form.capHeight}
          onChange={(e) => onChange({ ...form, capHeight: e.target.value })} />
      </label>
      </> : <>
      <label>높이 (칸)<select className="input" value={form.height} onChange={(e) => onChange({ ...form, height: Number(e.target.value) })}>
        {[1, 2, 3, 4].map((count) => <option key={count}>{count}</option>)}
      </select></label>
      <label>조각 수<select className="input" value={form.walls} onChange={(e) => onChange({ ...form, walls: e.target.value === '6' ? 6 : 10 })}>
        <option value={6}>6조각</option><option value={10}>10조각</option>
      </select></label>
      </>}
      </> : null}
      <label>견본 방의 캐릭터<select className="input" value={form.actor} onChange={(e) => onChange({ ...form, actor: e.target.value })}>
        <option value="">실루엣</option>
        {outputs.filter(({ kind, output }) => kind === 'character' && output?.shape === 'picture').map(({ assetId, name }) => <option key={assetId} value={assetId}>{name}</option>)}
      </select></label>
    </> : null}
  </div>
}
