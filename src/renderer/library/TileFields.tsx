import { useEffect, useState } from 'react'
import type { AssetInputChoice, AssetInputView, AssetOutputChoice } from '../../shared/assetInputs'
import { gameLabel, type StageDefaults } from '../../shared/stages'
import { BOX_WALL_VARIANTS, BOX_WALL_MATERIAL_SLOT, DOOR_LEAF_SLOT, DOOR_WALL_SLOT, defaultTopWallCapHeight, tileKindSettingsProblem, type TileKind, type TileKindSettings, type TileView, type TilesetSettings, type TopWallShape } from '../../shared/tileKinds'

export const VIEWS: Record<TileView, string> = { side: '옆모습', 'top-down': '탑다운', quarter: '쿼터뷰' }

export const tileKind = (value: string): value is TileKind => value === 'material' || value === 'tileset' || value === 'wall' || value === 'door'

export interface TilesetRemake {
  name: string
  gameId: string | null
  settings: TilesetSettings
  inputs: AssetInputView[]
}

export interface TileForm {
  size: string
  view: TileView | ''
  repeat: 'horizontal' | 'vertical' | 'both'
  variants: number
  layout: 16 | 47
  quarterSides?: TilesetSettings['quarterSides']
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
  /** W185: a larger material the wall is drawn again from; `wallWords` says it. */
  wallReference?: AssetOutputChoice | null
  /** W95 box wall: the floor asset under its sample rooms (a top-down material or tileset), or ''. */
  floor: string
  /** M41: 「움직임: 흐르는 물」 adds 06 움직임 after 05 (tilesets only). */
  motion: boolean
  /** W96 문틀 벌: the box wall set, the door leaf material, 잠김, and the set name. */
  doorWall?: AssetOutputChoice | null
  doorLeaf?: AssetOutputChoice | null
  doorLeafWords?: string
  doorLeafReference?: AssetOutputChoice | null
  locked?: boolean
  exitSet?: string
}

export const EMPTY_TILE: TileForm = { size: '', view: '', repeat: 'both', variants: 1, layout: 16, upper: '', lower: '', upperAsset: null, lowerAsset: null, height: 2, frontHeight: 1, capHeight: '', walls: 6, actor: '', shape: 'box', wallVariants: BOX_WALL_VARIANTS, wallWords: '', wallAsset: null, floor: '', motion: false }

export const SIZE_STEPS = [16, 24, 32, 48, 64]

export function defaultSize(profile: StageDefaults | null): number {
  const tile = profile?.tileSize
  if (!tile) return 16
  return tile.width === tile.height || (profile?.camera === 'quarter' && tile.width === tile.height * 2) ? tile.width : 16
}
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
/** 벽이나 문짝 칸보다 큰 재질의 한 칸 크기. 줄이지 않고 그 칸에 새로 그립니다(W185). */
export const oversizedCell = (row: AssetOutputChoice | null | undefined, size: number): number | null =>
  row?.output?.shape === 'picture' && row.output.width > size ? row.output.width : null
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
  let reference: AssetOutputChoice['version'] = null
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
    const found = form.wallAsset, large = oversizedCell(found, tileSize)
    if (!found) reference = form.wallReference?.version ?? null
    if (!found && !form.wallWords.trim()) prerequisite = '재질 선택 또는 설명 필요'
    if (found && !found.version) inputWhy = '마무리를 확정한 재질 선택 필요'
    else if (large) inputWhy = `${large}칸 재질 · ${tileSize}칸 벽에 맞게 새로 그리기`
    else if (found?.version) inputs.push({ slot: BOX_WALL_MATERIAL_SLOT, assetId: found.assetId, version: found.version })
    return { view: quarter ? 'quarter' as const : 'top-down' as const, shape: 'box' as const, ...(quarter && { variants: form.wallVariants }), floor: form.floor || null,
      material: found ? { source: 'asset' as const, assetId: found.assetId } : { source: 'words' as const, description: form.wallWords.trim() } }
  }
  const door = () => {
    const wall = form.doorWall ?? null
    const leaf = form.doorLeaf ?? null
    const leafWords = form.doorLeafWords?.trim()
    const cell = wall?.boxWall?.tileSize ?? tileSize, large = oversizedCell(leaf, cell)
    if (!leaf) reference = form.doorLeafReference?.version ?? null
    if (!wall?.version) prerequisite = '벽 세트 선택 필요'
    else if (!leaf?.version && !leafWords) prerequisite = '문짝 재질 선택 또는 설명 필요'
    else if (large) inputWhy = `${large}칸 재질 · ${cell}칸 문짝에 맞게 새로 그리기`
    else if (!doorWallFits(wall, profile, wallView(profile, form))) inputWhy = '시점이 다른 벽 세트 · 다시 고르기'
    else {
      inputs.push({ slot: DOOR_WALL_SLOT, assetId: wall.assetId, version: wall.version })
      if (leaf?.version) inputs.push({ slot: DOOR_LEAF_SLOT, assetId: leaf.assetId, version: leaf.version })
    }
    return { view: wallView(profile, form) === 'quarter' ? 'quarter' as const : 'top-down' as const, tileSize: cell, wall: wall?.assetId ?? '', leaf: leaf?.assetId ?? '',
      ...(!leaf && leafWords && { leafWords }),
      states: form.locked ? ['closed' as const, 'open' as const, 'locked' as const] : ['closed' as const, 'open' as const], exitSet: (form.exitSet ?? '').trim() }
  }
  const settings: TileKindSettings = kind === 'door' ? { kind, door: door() } : kind === 'material'
    ? { kind, material: { tileSize, view, repeat: form.repeat, variants: form.variants } }
    : kind === 'tileset'
      ? { kind, tileset: { tileSize, view, layout: layoutOf(form, view), upper: choice('upper'), lower: lowerModeOf(form, view) === 'empty' ? { source: 'empty' } : choice('lower'), ...(form.motion && lowerModeOf(form, view) !== 'empty' && { motion: 'scroll' as const }), ...(view === 'quarter' && form.quarterSides && { quarterSides: form.quarterSides }) } }
      : { kind, wall: { tileSize, actor: form.actor || null, ...wallFields() } }
  const wallWhy = kind === 'wall' && wallView(profile, form) === 'side' ? '벽 세트에는 옆모습이 없습니다.'
    : kind === 'door' && wallView(profile, form) === 'side' ? '문틀 벌에는 옆모습이 없습니다.' : null
  const why = wallWhy ?? prerequisite ?? tileKindSettingsProblem(settings) ?? inputWhy ?? (palette.size > 64 ? `재질 포함 ${palette.size}색 · 최대 64색` : null)
  return { settings, why, inputs, reference }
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
