import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type { AssetHandle } from './asset'
import { ro } from '../shared/korean'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { asRecord, asString } from './json'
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

export const LIBRARY_SCHEMA_VERSION = 1

/** `library.json`: the library's fixed ID and format version. */
export interface LibraryInfo {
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
    libraryId: asString(raw.libraryId, 'library.json libraryId'),
    name: asString(raw.name, 'library.json name'),
    createdAt: asString(raw.createdAt, 'library.json createdAt')
  }
  // M11b: the library's own body plans, so its characters read their plan by id and version.
  await loadLibraryBodyPlans({ root })
  lastOpened = root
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
  | { state: 'same'; gameId: string; version: number }
  | { state: 'changed'; gameId: string; from: number; to: number }
  | { state: 'missing'; gameId: string; version: number }
  | { state: 'unreadable'; gameId: string; version: number; problem: string }

/** Older assets may have a profile ID and version without a saved copy of its rules. */
export async function assetProfileState(asset: AssetHandle): Promise<ProfileState> {
  const used = asset.meta.profile
  if (!used) return { state: 'none' }
  let snapshot: GameProfile | null = null
  const request = join(asset.dir, 'character-request.json')
  if (await exists(request)) {
    try {
      const saved = parseGameProfile(asRecord(await readJson(request), 'character-request.json').profile)
      if (saved.gameId === used.gameId && saved.version === used.version) snapshot = saved
    } catch { /* Fall back to the version when the original rules cannot be read. */ }
  }
  return profileState(asset.lib, used, snapshot)
}

function profileRules({ view, tileSize, palette, style, referenceHeight }: GameProfile): string {
  return JSON.stringify({ view, tileSize, palette, style, referenceHeight })
}

export async function profileState(lib: Library, used: { gameId: string; version: number } | null, snapshot: GameProfile | null = null): Promise<ProfileState> {
  if (!used) return { state: 'none' }
  const path = join(libraryPaths.profiles(lib.root), `${used.gameId}.json`)
  if (!(await exists(path))) return { state: 'missing', ...used }
  try {
    const current = await readProfile(lib, used.gameId)
    // Older request snapshots only recorded the broader side/top view.
    const cameraChanged = snapshot?.camera !== undefined && current.camera !== undefined && snapshot.camera !== current.camera
    if (snapshot ? !cameraChanged && profileRules(current) === profileRules(snapshot) : current.version === used.version) return { state: 'same', ...used }
    return { state: 'changed', gameId: used.gameId, from: used.version, to: current.version }
  } catch (error) {
    return { state: 'unreadable', ...used, problem: error instanceof Error ? error.message : String(error) }
  }
}

/** The line an asset screen shows about its profile, or null when it was made without one. */
export function profileText(state: ProfileState): string | null {
  switch (state.state) {
    case 'none': return null
    case 'same': return `게임 프로필 ${state.gameId} v${state.version}`
    case 'changed': return `게임 프로필 ${state.gameId}이 v${state.from}에서 v${state.to}${ro(state.to)} 바뀜 · 이 에셋은 v${state.from} 기준`
    case 'missing': return `게임 프로필 ${state.gameId}이 라이브러리에 없음 · 에셋에 복사한 v${state.version} 기준`
    case 'unreadable': return `게임 프로필 ${state.gameId}을 읽지 못함 · 에셋에 복사한 v${state.version} 기준 (${state.problem})`
  }
}
