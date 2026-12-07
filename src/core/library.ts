import { randomUUID } from 'node:crypto'
import { mkdir, readdir } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { asRecord, asString } from './json'
import { parseGameProfile, type GameProfile } from './profile'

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
  exports: (root: string) => join(root, 'exports'),
  export: (root: string, assetId: string) => join(root, 'exports', assetId)
}

export async function createLibrary(rootPath: string, name?: string): Promise<Library> {
  const root = resolve(rootPath)
  if (await exists(libraryPaths.info(root))) throw new Error(`이미 라이브러리가 있습니다: ${root}`)
  for (const dir of [libraryPaths.assets(root), libraryPaths.profiles(root), libraryPaths.exports(root)]) {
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
  if (!(await exists(libraryPaths.info(root)))) throw new Error(`라이브러리가 아닙니다(library.json 없음): ${root}`)
  const raw = asRecord(await readJson(libraryPaths.info(root)), 'library.json')
  if (raw.schemaVersion !== LIBRARY_SCHEMA_VERSION) throw new Error(`library.json: 모르는 형식 판 ${String(raw.schemaVersion)}`)
  const info: LibraryInfo = {
    schemaVersion: 1,
    libraryId: asString(raw.libraryId, 'library.json libraryId'),
    name: asString(raw.name, 'library.json name'),
    createdAt: asString(raw.createdAt, 'library.json createdAt')
  }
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

export async function listProfiles(lib: Library): Promise<GameProfile[]> {
  const dir = libraryPaths.profiles(lib.root)
  if (!(await exists(dir))) return []
  const names = (await readdir(dir)).filter((n) => n.endsWith('.json')).sort()
  return Promise.all(names.map((n) => readProfile(lib, n.slice(0, -'.json'.length))))
}
