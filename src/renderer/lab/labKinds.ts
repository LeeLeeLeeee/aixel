import type { AssetOutputChoice } from '../../shared/assetInputs'
import { EXIT_STATES, exitSidesOf, ITEM_SIZES } from '../../shared/kinds'
import { BOX_WALL_VARIANTS, boxWallWords, defaultTopWallCapHeight, isBoxWall, joinedTilesetWords, tilesetJoinsShape, type TilesetSettings, type WallSettings } from '../../shared/tileKinds'
import type { LabKindEffect, LabKindSettings } from '../../shared/optionLab'
import { EMPTY_KIND_FORM, kindSettings, RANGE_NAMES, VIEW_NAMES, type KindForm } from '../library/KindFields'
import { AI_TILE_MATERIAL_NOTE, COVER_MATERIAL_NOTE, coverFirst, coverMaterialSettings, JOIN_MATERIAL_NOTE, missingJoinMaterial } from '../library/coverFirst'
import { buildTile, EMPTY_TILE, SIZE_STEPS, VIEWS } from '../library/TileFields'
import { commonOptions, named, option, type LabCommon, type LabLibrary, type LabOption } from './labOptions'

export type { LabCommon }

export interface LabKindLibrary extends LabLibrary { outputs: AssetOutputChoice[] }

/** One kind's tab: its rows, and the app's own reading of the form. */
export interface KindLabSpec<T extends LabCommon> {
  words: string
  /** The app calculates from an example picture. */
  example: boolean
  first: T
  second: Partial<T>
  options: LabOption<T>[]
  /** What else 새 에셋 changes with a value. */
  change(settings: T, key: keyof T, value: T[keyof T]): T
  make(settings: T, words: string): { sent: LabKindSettings; why: string | null; note?: string }
  /** Where a value goes when no result here changes. */
  used: Partial<Record<keyof T, string>>
}

const profileOf = ({ profiles }: LabLibrary, gameId: string | null) => profiles.find((profile) => profile.gameId === gameId) ?? null

type LabItem = LabCommon & Pick<KindForm, 'itemSize' | 'held' | 'madeFor'>

function itemLab(library: LabKindLibrary, common: LabCommon): KindLabSpec<LabItem> {
  const { gameId, styleRef, palette, count, tool } = commonOptions(library)
  const { itemSize, held, madeFor } = EMPTY_KIND_FORM
  return {
    words: '녹슨 철검', example: true, first: { ...common, itemSize, held, madeFor }, second: { held: false },
    options: [
      gameId,
      option<LabItem, 'itemSize'>('itemSize', '캔버스 크기', ITEM_SIZES.map((size) => [`${size}×${size}px`, size])),
      option<LabItem, 'held'>('held', '손에 들기', [['손에 듦', true], ['들지 않음', false]]),
      { ...option<LabItem, 'madeFor'>('madeFor', '들 캐릭터', [['고르지 않음', ''], ...library.outputs.filter(({ kind }) => kind === 'character')
        .map(({ name, assetId }): [string, string] => [name, assetId])]), off: (settings) => !settings.held },
      styleRef, palette, count, tool
    ],
    change: (settings, key, value) => ({ ...settings, [key]: value, ...(key === 'held' && !value && { madeFor: '' }) }),
    make: (settings, words) => {
      const { settings: kind, why } = kindSettings('item', { ...EMPTY_KIND_FORM, ...settings }, profileOf(library, settings.gameId))
      return { sent: sentOf(settings, words, kind), why }
    },
    used: { palette: '픽셀화할 때 색으로 씁니다.', madeFor: '마무리의 크기 비교와 자세에 씁니다.' }
  }
}

type LabProp = LabCommon & Pick<KindForm, 'cols' | 'rows' | 'heightAllowance' | 'tileSize' | 'view' | 'light' | 'lightRange' | 'exitFrame' | 'exitSide' | 'exitState' | 'exitSet' | 'exitFloor'>

const typed = <T, K extends keyof T>(key: K, label: string, kind: 'number' | 'text', more: Partial<LabOption<T>> = {}): LabOption<T> => ({ ...option<T, K>(key, label, []), typed: kind, ...more })

function propLab(library: LabKindLibrary, common: LabCommon): KindLabSpec<LabProp> {
  const { gameId, styleRef, palette, count, tool } = commonOptions(library)
  const { cols, rows, heightAllowance, tileSize, view, light, lightRange, exitFrame, exitSide, exitState, exitSet, exitFloor } = EMPTY_KIND_FORM
  const read = (settings: LabProp) => kindSettings('prop', { ...EMPTY_KIND_FORM, ...settings }, profileOf(library, settings.gameId))
  const propOf = (settings: LabProp) => {
    const { settings: made } = read(settings)
    if (made.kind !== 'prop') throw new Error('소품 설정이 아닙니다.')
    return made.prop
  }
  const top = (settings: LabProp): boolean => propOf(settings).view === 'top-down'
  const single = (settings: LabProp): boolean => settings.cols === '1' && settings.rows === '1'
  const framed = (settings: LabProp): boolean => settings.exitFrame
  return {
    words: '돌기둥 등불', example: true, first: { ...common, cols, rows, heightAllowance, tileSize, view, light, lightRange, exitFrame, exitSide, exitState, exitSet, exitFloor },
    second: { light: 'warm' },
    options: [
      gameId,
      typed<LabProp, 'cols'>('cols', '가로 칸', 'number'), typed<LabProp, 'rows'>('rows', '세로 칸', 'number'),
      typed<LabProp, 'heightAllowance'>('heightAllowance', '위쪽 여유', 'number'),
      typed<LabProp, 'tileSize'>('tileSize', '한 칸 px', 'number', { placeholder: (settings) => String(propOf({ ...settings, tileSize: '' }).tileSize) }),
      option<LabProp, 'view'>('view', '시점', [['게임 시점 따르기', ''], ...named(VIEW_NAMES)]),
      option<LabProp, 'light'>('light', '빛', [['내지 않음', 'none'], ['따뜻한 색', 'warm'], ['흰색', 'white']]),
      { ...option<LabProp, 'lightRange'>('lightRange', '빛 범위', named(RANGE_NAMES)), off: (settings) => settings.light === 'none' },
      { ...option<LabProp, 'exitFrame'>('exitFrame', '방 출구 문틀', [['끔', false], ['켬', true]]), off: (settings) => !single(settings) },
      option<LabProp, 'exitFloor'>('exitFloor', '바닥에 눕힘', [['끔', false], ['켬', true]], (settings) => framed(settings) && top(settings)),
      option<LabProp, 'exitSide'>('exitSide', '문틀 방향', [['미지정', ''], ...exitSidesOf('top-down').map(([side, label]): [string, KindForm['exitSide']] => [label, side])], framed),
      option<LabProp, 'exitState'>('exitState', '문틀 상태', [['미지정', ''], ...named(EXIT_STATES)], framed),
      typed<LabProp, 'exitSet'>('exitSet', '문틀 벌 이름', 'text', { shown: framed }),
      styleRef, palette, count, tool
    ],
    // The same resets as KindFields: a frame stands on 1×1, and only a top-down one lies flat or faces right.
    change: (settings, key, value) => {
      const next = { ...settings, [key]: value }
      if (key === 'exitFrame') {
        next.exitFloor = false
        if (top(next)) next.heightAllowance = value ? '0' : heightAllowance
      }
      if (key === 'exitFloor' && value) next.heightAllowance = '0'
      if (!single(next)) next.exitFrame = false
      if (!next.exitFrame || !top(next)) next.exitFloor = false
      if (!top(next) && next.exitSide === 'side-right') next.exitSide = ''
      return next
    },
    make: (settings, words) => {
      const { settings: kind, why } = read(settings)
      return { sent: sentOf(settings, words, kind), why }
    },
    used: {
      palette: '픽셀화할 때 색으로 씁니다.', lightRange: '빛을 낼 때 게임에 보냅니다.',
      exitSide: '방향, 상태, 벌 이름을 모두 정하면 게임에 보냅니다.', exitState: '방향, 상태, 벌 이름을 모두 정하면 게임에 보냅니다.',
      exitSet: '방향, 상태, 벌 이름을 모두 정하면 게임에 보냅니다.'
    }
  }
}

type TileForm = typeof EMPTY_TILE

const outputName = ({ name, version }: AssetOutputChoice): string => `${name} · ${version?.version}판`
const materialsOf = ({ outputs }: LabKindLibrary): AssetOutputChoice[] => outputs.filter(({ kind, version, output }) => kind === 'material' && version && output?.shape === 'picture')
const assetChoices = (rows: AssetOutputChoice[]): [string, AssetOutputChoice | null][] => [['말로 설명', null], ...rows.map((row): [string, AssetOutputChoice] => [outputName(row), row])]
const TILE_SIZES: [string, string][] = [['게임 기본', ''], ...SIZE_STEPS.map((size): [string, string] => [`${size}px`, String(size)])]

/** 새 에셋's own reading of the tile form, with the palette it would send. */
function readTile<K extends 'tileset' | 'wall'>(library: LabKindLibrary, kind: K, form: LabCommon & Partial<TileForm>) {
  const profile = profileOf(library, form.gameId)
  const { palette } = form
  const colors = palette === 'profile' ? profile?.palette : library.palettes.find(({ paletteId }) => paletteId === palette?.paletteId)?.colors
  return buildTile(kind, { ...EMPTY_TILE, ...form }, profile, colors ?? null)
}

type LabTileset = LabCommon & Pick<TileForm, 'size' | 'view' | 'layout' | 'upper' | 'lower' | 'lowerMode' | 'upperAsset' | 'lowerAsset' | 'motion'>

function tilesetLab(library: LabKindLibrary, common: LabCommon): KindLabSpec<LabTileset> {
  const { gameId, styleRef, palette, count, tool } = commonOptions(library)
  const { size, view, layout, upperAsset, lowerAsset, motion } = EMPTY_TILE
  const tilesetOf = (form: LabTileset): TilesetSettings => {
    const { settings } = readTile(library, 'tileset', form)
    if (settings.kind !== 'tileset') throw new Error('타일셋 설정이 아닙니다.')
    return settings.tileset
  }
  const covers = (form: LabTileset): boolean => tilesetOf(form).lower.source === 'empty'
  const materials = assetChoices(materialsOf(library))
  return {
    words: '풀밭과 물가', example: false,
    first: { ...common, size, view, layout, upper: '잔디', lower: '물', lowerMode: undefined, upperAsset, lowerAsset, motion }, second: { layout: 47 },
    options: [
      gameId,
      option<LabTileset, 'size'>('size', '한 칸 크기', TILE_SIZES),
      option<LabTileset, 'view'>('view', '시점', [['게임 시점 따르기', ''], ...named(VIEWS)]),
      { ...option<LabTileset, 'layout'>('layout', '타일 구성', [['16장 · 꼭짓점', 16], ['47장 · 여덟 이웃', 47]]), off: covers },
      option<LabTileset, 'upperAsset'>('upperAsset', '위 재질', materials),
      typed<LabTileset, 'upper'>('upper', '위 재질 설명', 'text', { shown: (form) => !form.upperAsset }),
      option<LabTileset, 'lowerMode'>('lowerMode', '아래쪽', [['시점 기본값', undefined], ['재질', 'material'], ['빈 곳', 'empty']]),
      option<LabTileset, 'lowerAsset'>('lowerAsset', '아래 재질', materials, (form) => !covers(form)),
      typed<LabTileset, 'lower'>('lower', '아래 재질 설명', 'text', { shown: (form) => !covers(form) && !form.lowerAsset }),
      { ...option<LabTileset, 'motion'>('motion', '움직임', [['없음', false], ['흐르는 물', true]]),
        off: (form) => covers(form) && tilesetOf(form).view !== 'quarter' },
      styleRef, palette, count, tool
    ],
    change: (settings, key, value) => ({ ...settings, [key]: value }),
    make: (form, words) => {
      const { settings, why, inputs } = readTile(library, 'tileset', form)
      const tileset = tilesetOf(form)
      const cover = coverFirst(tileset)
      const native = tileset.view !== 'quarter'
      if (cover) return { sent: sentOf(form, cover.upper.description, coverMaterialSettings(cover)), why, note: native ? AI_TILE_MATERIAL_NOTE : COVER_MATERIAL_NOTE }
      const missingSide = missingJoinMaterial(tileset)
      const missing = missingSide ? tileset[missingSide] : null
      if (missing?.source === 'words') return { sent: sentOf(form, missing.description, coverMaterialSettings(tileset)), why, note: JOIN_MATERIAL_NOTE }
      const appStart = tilesetJoinsShape(tileset)
      const joined = appStart ? joinedTilesetWords(form.upperAsset?.name ?? '', covers(form) ? '빈 곳' : form.lowerAsset?.name ?? '', tileset.layout).request : ''
      return {
        sent: { ...sentOf(form, words.trim() || joined, settings), assetInputs: inputs, appStart, ...(native && { nativeTiles: true as const }) }, why: why ?? (words.trim() || joined ? null : '요청 글 필요'),
        ...(appStart && covers(form) && { note: native ? 'AI 타일에서 한 벌을 그립니다.' : '맵 칠하기에서 경계를 만듭니다.' })
      }
    },
    used: { palette: '픽셀화할 때 색으로 씁니다.', layout: '재질을 확정한 뒤 타일셋에 적용합니다.', motion: '재질을 확정한 뒤 타일셋에 적용합니다.' }
  }
}

type LabWall = LabCommon & Pick<TileForm, 'size' | 'shape' | 'wallAsset' | 'wallWords' | 'wallVariants' | 'floor' | 'frontHeight' | 'capHeight' | 'height' | 'walls' | 'actor'>

function wallLab(library: LabKindLibrary, common: LabCommon): KindLabSpec<LabWall> {
  const { gameId, styleRef, palette, count, tool } = commonOptions(library)
  const { size, shape, wallAsset, wallVariants, floor, frontHeight, capHeight, height, walls, actor } = EMPTY_TILE
  const wallOf = (form: LabWall): WallSettings => {
    const { settings } = readTile(library, 'wall', form)
    if (settings.kind !== 'wall') throw new Error('벽 설정이 아닙니다.')
    return settings.wall
  }
  const box = (form: LabWall): boolean => isBoxWall(wallOf(form))
  const quarter = (form: LabWall): boolean => wallOf(form).view === 'quarter'
  const numbers = (most: number, unit: string): [string, number][] => Array.from({ length: most }, (_, i) => [`${i + 1}${unit}`, i + 1])
  const { outputs } = library
  // A side-view game has no wall sets, so the tab starts without a game there.
  const profile = profileOf(library, common.gameId)
  const side = profile && (profile.camera ?? profile.view) === 'side'
  return {
    words: '푸른 돌벽', example: false,
    first: { ...common, ...(side && { gameId: null }), size, shape, wallAsset, wallWords: '푸른 돌벽', wallVariants, floor, frontHeight, capHeight, height, walls, actor },
    second: { shape: 'front' },
    options: [
      gameId,
      option<LabWall, 'size'>('size', '한 칸 크기', TILE_SIZES),
      option<LabWall, 'shape'>('shape', '벽 모양', [['상자 안', 'box'], ['앞면만 · 기존 조각', 'front']]),
      option<LabWall, 'wallAsset'>('wallAsset', '재질', assetChoices(materialsOf(library)), box),
      typed<LabWall, 'wallWords'>('wallWords', '재질 설명', 'text', { shown: (form) => box(form) && !form.wallAsset }),
      option<LabWall, 'wallVariants'>('wallVariants', '변형 수', numbers(BOX_WALL_VARIANTS, '장'), (form) => box(form) && quarter(form)),
      option<LabWall, 'floor'>('floor', '견본 방의 바닥', [['고르지 않음', ''], ...outputs.filter(({ kind, version, view }) => (kind === 'material' || kind === 'tileset') && version && view === 'top-down')
        .map(({ name, assetId }): [string, string] => [name, assetId])], box),
      option<LabWall, 'frontHeight'>('frontHeight', '앞면 높이', [['1칸', 1], ['2칸', 2]], (form) => !box(form) && !quarter(form)),
      typed<LabWall, 'capHeight'>('capHeight', '윗면 높이 (px)', 'number', {
        shown: (form) => !box(form) && !quarter(form), placeholder: (form) => String(defaultTopWallCapHeight(wallOf(form).tileSize))
      }),
      option<LabWall, 'height'>('height', '높이', numbers(4, '칸'), (form) => !box(form) && quarter(form)),
      option<LabWall, 'walls'>('walls', '조각 수', [['6조각', 6], ['10조각', 10]], (form) => !box(form) && quarter(form)),
      option<LabWall, 'actor'>('actor', '견본 방의 캐릭터', [['실루엣', ''], ...outputs.filter(({ kind, output }) => kind === 'character' && output?.shape === 'picture')
        .map(({ name, assetId }): [string, string] => [name, assetId])]),
      styleRef, palette, count, tool
    ],
    change: (settings, key, value) => ({ ...settings, [key]: value }),
    make: (form, words) => {
      const { settings, why, inputs } = readTile(library, 'wall', form)
      const wall = wallOf(form)
      const appStart = isBoxWall(wall) && wall.material.source === 'asset'
      const request = words.trim() || (isBoxWall(wall) && boxWallWords(wall.material.source === 'words' ? wall.material.description : form.wallAsset?.name ?? '')?.request) || ''
      return { sent: { ...sentOf(form, request, settings), assetInputs: inputs, appStart }, why: why ?? (request ? null : '요청 글 필요') }
    },
    used: { palette: '픽셀화할 때 색으로 씁니다.', wallVariants: '벽 조각을 합성할 때 씁니다.', floor: '견본 방 그림과 바닥 검사에 씁니다.', actor: '견본 방 그림에 씁니다.' }
  }
}

type LabEffect = LabCommon & Pick<KindForm, 'frameWidth' | 'frameHeight' | 'frameCount' | 'durationMs' | 'loop'>

function effectLab(library: LabKindLibrary, common: LabCommon): KindLabSpec<LabEffect> {
  const { gameId, styleRef, palette, count, tool } = commonOptions(library)
  const { frameWidth, frameHeight, frameCount, durationMs, loop } = EMPTY_KIND_FORM
  return {
    words: '불꽃 폭발', example: true, first: { ...common, frameWidth, frameHeight, frameCount, durationMs, loop }, second: { frameCount: '4' },
    options: [
      gameId,
      typed<LabEffect, 'frameWidth'>('frameWidth', '가로', 'number'), typed<LabEffect, 'frameHeight'>('frameHeight', '세로', 'number'),
      typed<LabEffect, 'frameCount'>('frameCount', '컷 수', 'number'), typed<LabEffect, 'durationMs'>('durationMs', '한 컷 (ms)', 'number'),
      option<LabEffect, 'loop'>('loop', '재생', [['반복', true], ['한 번', false]]),
      styleRef, palette, count, tool
    ],
    change: (settings, key, value) => ({ ...settings, [key]: value }),
    make: (settings, words) => {
      const { settings: kind, why } = kindSettings('effect', { ...EMPTY_KIND_FORM, ...settings }, profileOf(library, settings.gameId))
      return { sent: sentOf(settings, words, kind), why }
    },
    used: { palette: '픽셀화할 때 색으로 씁니다.', durationMs: '컷 시간으로 게임에 보냅니다.', loop: '반복할지를 게임에 보냅니다.' }
  }
}

function sentOf({ gameId, styleRef, palette, count, tool }: LabCommon, request: string, settings: LabKindSettings['settings']): LabKindSettings {
  return { request, gameId, styleRef, palette, count, tool, settings, assetInputs: [], appStart: false }
}

/** The tab's form type stays inside its spec. */
export interface OpenLab { with<R>(use: <T extends LabCommon>(spec: KindLabSpec<T>) => R): R }
const lab = <T extends LabCommon>(open: (library: LabKindLibrary, common: LabCommon) => KindLabSpec<T>) =>
  (library: LabKindLibrary, common: LabCommon): OpenLab => ({ with: (use) => use(open(library, common)) })

export const LAB_KINDS = [
  { kind: 'item', label: '아이템', open: lab(itemLab) },
  { kind: 'prop', label: '소품', open: lab(propLab) },
  { kind: 'tileset', label: '타일셋', open: lab(tilesetLab) },
  { kind: 'wall', label: '벽 세트', open: lab(wallLab) },
  { kind: 'effect', label: '이펙트', open: lab(effectLab) }
] as const

const sentenceWords = (count: number): string | 0 => count && `요청 글 ${count}문장 바뀜`

export function kindEffectWords(effect: LabKindEffect, used: string | undefined): { sent: boolean; text: string } {
  const { alone, sentences, images, run, start, stages, canvas, cells, pictures, later, values } = effect
  if (!alone) return { sent: true, text: '다른 옵션과 함께 바꿔야 해서 따로 견줄 수 없음' }
  const asked = [start && 'AI에 요청하는지가 바뀜', sentenceWords(sentences), images && '참고 그림 바뀜', run && '실행할 AI 바뀜'].filter(Boolean)
  const after = [
    later && `${later.stage} AI의 ${[sentenceWords(later.sentences), later.images && '참고 그림 바뀜'].filter(Boolean).join(', ')}`,
    stages && '단계 바뀜', canvas && '캔버스 바뀜', cells ? `그림 ${cells}칸 바뀜` : pictures && !canvas && '앱이 만든 그림 바뀜', values && '게임에 보내는 값 바뀜'
  ].filter(Boolean)
  if (asked.length) return { sent: true, text: [...asked, ...after].join(' · ') }
  if (after.length) return { sent: !!later, text: ['시안 AI에 전달되지 않음', ...after].join(' · ') }
  return { sent: false, text: ['AI에 전달되지 않음', used].filter(Boolean).join(' · ') }
}
