import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { configurationRoot, type AssetHandle } from './asset'
import { wordJosa } from '../shared/korean'
import type { AssetPaletteState } from '../shared/palettes'
import { gameLabel } from '../shared/stages'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { asRecord, asString } from '../shared/json'
import { parseGameProfile, type GameProfile } from './profile'
import { loadLibraryBodyPlans } from './bodyPlanStore'
import { setBodyPlanScope } from '../shared/bodyPlan'

/**
 * M11b 리뷰 1: the library a task opened, for its body plans. `openLibrary` sets it in the caller's async context, so a
 * run in library A that finishes after the window opened B still reads A's plans; outside one, the last library read.
 * Keyed by folder, not `libraryId`: a copied library keeps the id but may change its plans.
 */
const openedLibrary = new AsyncLocalStorage<string>()
let lastOpened: string | null = null
setBodyPlanScope(() => openedLibrary.getStore() ?? lastOpened)

export function withLibraryScope<T>(root: string, run: () => T): T {
  return openedLibrary.run(root, run)
}

const scratchWork = new AsyncLocalStorage<true>()

/** W108: work on a throwaway library (옵션 확인). What it opens never becomes the app's last opened library. */
export function withScratchLibrary<T>(root: string, run: () => T): T {
  return scratchWork.run(true, () => withLibraryScope(root, run))
}

export const LIBRARY_SCHEMA_VERSION = 1

/** `library.json`: the library's fixed ID and format version. */
export interface LibraryInfo {
  app?: string
  schemaVersion: 1
  libraryId: string
  name: string
  createdAt: string
}

export interface Library {
  root: string
  info: LibraryInfo
}

export const libraryPaths = {
  info: (root: string) => join(root, 'library.json'),
  assets: (root: string) => join(root, 'assets'),
  asset: (root: string, assetId: string) => join(root, 'assets', assetId),
  profiles: (root: string) => join(root, 'profiles'),
  palettes: (root: string) => join(root, 'palettes'),
  /** The part drawer (부품 서랍): layers kept by name to be copied into other pictures. */
  parts: (root: string) => join(root, 'parts'),
  styles: (root: string) => join(root, 'styles'),
  /** M10f: aixel's own per-game choices; `profiles/` is the game app's and is rewritten from the game. */
  gameChoices: (root: string, gameId: string) => join(root, 'game-choices', `${gameId}.json`),
  exports: (root: string) => join(root, 'exports'),
  export: (root: string, assetId: string) => join(root, 'exports', assetId)
}

export async function createLibrary(rootPath: string, name?: string): Promise<Library> {
  const root = resolve(rootPath)
  if (await exists(libraryPaths.info(root))) throw new Error(`이미 라이브러리가 있습니다: ${root}`)
  for (const dir of [libraryPaths.assets(root), libraryPaths.profiles(root), libraryPaths.palettes(root), libraryPaths.exports(root)]) {
    await mkdir(dir, { recursive: true })
  }
  const info: LibraryInfo = {
    schemaVersion: 1,
    app: 'aixel',
    libraryId: randomUUID(),
    name: name?.trim() || basename(root),
    createdAt: new Date().toISOString()
  }
  await writeJsonAtomic(libraryPaths.info(root), info)
  return { root, info }
}

export async function openLibrary(rootPath: string): Promise<Library> {
  const root = resolve(rootPath)
  // Before the first await: the caller's context takes it, and what it awaits after this call.
  openedLibrary.enterWith(root)
  if (!(await exists(libraryPaths.info(root)))) throw new Error(`라이브러리가 아닙니다(library.json 없음): ${root}`)
  const raw = asRecord(await readJson(libraryPaths.info(root)), 'library.json')
  if (raw.schemaVersion !== LIBRARY_SCHEMA_VERSION) throw new Error(`library.json: 모르는 형식 판 ${String(raw.schemaVersion)}`)
  const info: LibraryInfo = {
    schemaVersion: 1,
    ...(typeof raw.app === 'string' ? { app: raw.app } : {}),
    libraryId: asString(raw.libraryId, 'library.json libraryId'),
    name: asString(raw.name, 'library.json name'),
    createdAt: asString(raw.createdAt, 'library.json createdAt')
  }
  // M11b: the library's own body plans, so its characters read their plan by id and version.
  await loadLibraryBodyPlans({ root })
  if (!scratchWork.getStore()) lastOpened = root
  return { root, info }
}

export async function listAssetIds(lib: Library): Promise<string[]> {
  const dir = libraryPaths.assets(lib.root)
  if (!(await exists(dir))) return []
  const entries = await readdir(dir, { withFileTypes: true })
  return entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort()
}

export async function readProfile(lib: Library, gameId: string): Promise<GameProfile> {
  return parseGameProfile(await readJson(join(libraryPaths.profiles(lib.root), `${gameId}.json`)))
}

/**
 * M10f (design 6-3): the height angle picked for this game's characters, the next 모형's default. Kept beside the game
 * profile, not in it: the game app writes `profiles/<gameId>.json` again from the game whenever the game changes.
 */
export async function readCharacterElevation(lib: Library, gameId: string): Promise<number | null> {
  const path = libraryPaths.gameChoices(lib.root, gameId)
  if (!(await exists(path))) return null
  const value = (await readJson(path) as { characterElevation?: unknown }).characterElevation
  return typeof value === 'number' && value >= 0 && value <= 90 ? value : null
}

export async function saveCharacterElevation(lib: Library, gameId: string, elevation: number): Promise<void> {
  const path = libraryPaths.gameChoices(lib.root, gameId)
  await mkdir(dirname(path), { recursive: true })
  await writeJsonAtomic(path, { schemaVersion: 1, gameId, characterElevation: elevation })
}

export async function listProfiles(lib: Library): Promise<GameProfile[]> {
  const dir = libraryPaths.profiles(lib.root)
  if (!(await exists(dir))) return []
  const names = (await readdir(dir)).filter((n) => n.endsWith('.json')).sort()
  return Promise.all(names.map((n) => readProfile(lib, n.slice(0, -'.json'.length))))
}

/** How the game profile an asset was made with stands against the library's current one (plan 5-5). */
export type ProfileState =
  | { state: 'none' }
  | { state: 'same'; gameId: string; version: number; name?: string; folderName?: string }
  | { state: 'changed'; gameId: string; from: number; to: number; name?: string; folderName?: string }
  | { state: 'missing'; gameId: string; version: number }
  | { state: 'unreadable'; gameId: string; version: number; problem: string }

/**
 * Older assets may have a profile ID and version without a saved copy of its rules. M26 D2: a request with a library
 * palette ID leaves the profile's colours out of this comparison because it gets a separate palette warning.
 */
export async function assetProfileState(asset: AssetHandle): Promise<ProfileState> {
  const used = asset.meta.profile
  if (!used) return { state: 'none' }
  let snapshot: GameProfile | null = null
  let ownPalette = false
  for (const name of ['character-request.json', 'kind-request.json']) {
    const request = join(configurationRoot(asset), name)
    if (!(await exists(request))) continue
    try {
      const raw = asRecord(await readJson(request), name)
      // A copy of the profile's own colours (no paletteId) still follows the profile.
      const copy = raw.palette
      ownPalette = typeof copy === 'object' && copy !== null && typeof (copy as { paletteId?: unknown }).paletteId === 'string'
      const saved = parseGameProfile(raw.profile)
      if (saved.gameId === used.gameId && saved.version === used.version) snapshot = saved
    } catch { /* Fall back to the version when the original rules cannot be read. */ }
    break
  }
  return profileState(asset.lib, used, snapshot, ownPalette)
}

function profileRules({ view, camera, tileSize, palette, style, referenceHeight }: GameProfile, withPalette = true): string {
  const effectiveCamera = camera ?? (view === 'top' ? 'top-down' : 'side')
  return JSON.stringify({ view, camera: effectiveCamera, tileSize, ...(withPalette ? { palette } : {}), style, referenceHeight })
}

export async function profileState(lib: Library, used: { gameId: string; version: number } | null, snapshot: GameProfile | null = null, ownPalette = false): Promise<ProfileState> {
  if (!used) return { state: 'none' }
  const path = join(libraryPaths.profiles(lib.root), `${used.gameId}.json`)
  if (!(await exists(path))) return { state: 'missing', ...used }
  try {
    const current = await readProfile(lib, used.gameId)
    const { name, folderName } = current
    const names = { ...(name ? { name } : {}), ...(folderName ? { folderName } : {}) }
    if (snapshot ? profileRules(current, !ownPalette) === profileRules(snapshot, !ownPalette) : current.version === used.version) return { state: 'same', ...used, ...names }
    return { state: 'changed', gameId: used.gameId, from: used.version, to: current.version, ...names }
  } catch (error) {
    return { state: 'unreadable', ...used, problem: error instanceof Error ? error.message : String(error) }
  }
}

/** The line an asset screen shows about its profile, or null when it was made without one. */
export function profileText(state: ProfileState): string | null {
  if (state.state === 'none') return null
  const name = gameLabel(state)
  switch (state.state) {
    case 'same': return `게임 프로필 ${name} ${state.version}판`
    case 'changed': return `게임 프로필 ${name}${wordJosa(name, '이', '가')} ${state.from}판에서 ${state.to}판으로 바뀜 · 이 에셋은 ${state.from}판 기준`
    case 'missing': return `게임 프로필 ${name}${wordJosa(name, '이', '가')} 라이브러리에 없음 · 에셋에 복사한 ${state.version}판 기준`
    case 'unreadable': return `게임 프로필 ${name}${wordJosa(name, '을', '를')} 읽지 못함 · 에셋에 복사한 ${state.version}판 기준 (${state.problem})`
  }
}

/**
 * M26 D7, D11: only a palette that lost a colour the asset's copy has, or that can no longer be found, gets a line. The
 * confirmed pictures keep the colours they were made with.
 */
export function paletteWarning(state: AssetPaletteState | null): string | null {
  if (!state) return null
  switch (state.state) {
    case 'profile':
    case 'same': return null
    case 'changed': return state.changed ? `팔레트 ${state.palette.paletteId}${wordJosa(state.palette.paletteId, '이', '가')} ${state.palette.version}판에서 ${state.currentVersion}판으로 바뀜 · 이 에셋은 ${state.palette.version}판 기준` : null
    case 'missing':
    case 'unreadable': return `팔레트 ${state.palette.paletteId}${wordJosa(state.palette.paletteId, '을', '를')} 찾을 수 없음 · 이 에셋은 ${state.palette.version}판 사본 기준`
  }
}
