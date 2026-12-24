import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { AiRecordGame } from '../shared/aiAssetRecord'
import { KIND_CARDS } from '../shared/kinds'

export const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
export const word = (value: unknown) => typeof value === 'string' && value.trim() ? value : null
export const edition = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
export const plain = (value: unknown): value is string => typeof value === 'string' && /^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*$/u.test(value)
export const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)

export async function readJsonValue(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error instanceof SyntaxError || ['ENOENT', 'ENOTDIR', 'EACCES', 'EISDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return undefined
    throw error
  }
}

export const json = async (path: string) => record(await readJsonValue(path))

function within(root: string, path: string) {
  const from = relative(root, path)
  return !isAbsolute(from) && from !== '..' && !from.startsWith('..' + sep)
}

async function gamePath(root: string, path: string) {
  const next = resolve(root, path)
  if (!within(root, next)) return null
  const real = await realpath(next).catch(() => null)
  return real && within(root, real) ? real : null
}

export async function readAiRecordGames(config: string): Promise<(AiRecordGame & { path: string; library?: string })[]> {
  const raw = (await json(config))?.games
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item: unknown) => {
    const game = record(item)
    const id = word(game?.id), path = word(game?.path)
    if (!id || !path || !isAbsolute(path) || path.includes('\0')) return []
    const library = word(game?.aixelLibrary)
    return [{ id, path, name: word(game?.displayName) ?? word(game?.name) ?? basename(path),
      ...(library && isAbsolute(library) && !library.includes('\0') && { library }) }]
  })
}

export interface InstalledSource {
  libraryId: string
  assetId: string
  exportVersion: number
}

interface InstalledAsset {
  id: string
  name: string
  kind: string
  image: string | null
  source: InstalledSource | null
}

const label = (kind: string) => KIND_CARDS.find(card => card.id === kind)?.label ?? ({
  map: '방', 'effect-set': '이펙트 세트', skill: '스킬', sound: '소리', font: '글꼴', ui: 'UI'
} as Record<string, string>)[kind] ?? '종류 기록 없음'

const playRoots = [
  ['assets/effects', 'effect'], ['assets/effect-sets', 'effect-set'], ['assets/skills', 'skill'],
  ['assets/sounds', 'sound'], ['assets/ui', 'ui'], ['assets/fonts', 'font']
] as const
const documents = ['asset.json', 'set.json', 'effect.json', 'map.json', 'sound.json', 'skill.json', 'font.json'] as const

function installedSource(value: unknown): InstalledSource | null {
  const source = record(value)
  if (source?.type !== 'asset-tool' || typeof source.libraryId !== 'string' || !uuid(source.assetId) || !edition(source.exportVersion)) return null
  return { libraryId: source.libraryId, assetId: source.assetId, exportVersion: source.exportVersion }
}

async function entries(dir: string) {
  return await readdir(dir, { withFileTypes: true })
}

const pictureFile = (name: string) => /\.png$/i.test(name) && !/_(?:n|albedo)\.png$/i.test(name)

async function thumbnail(root: string, dir: string, name: string, doc: Record<string, unknown> | undefined, files: string[]) {
  const parts = record(doc?.parts)
  const uiPictures = [parts?.window, parts?.dialog, record(parts?.bar)?.frame, record(parts?.button)?.normal]
    .flatMap(value => word(record(value)?.file) ?? [])
  const preferred = ['기준그림.png', name + '.png', 'map-preview.png', 'tiles.png', 'idle.png', ...uiPictures, ...files.sort()]
  for (const candidate of new Set(preferred)) {
    if (!pictureFile(candidate) || isAbsolute(candidate)) continue
    const path = await gamePath(root, join(dir, candidate))
    if (!path || !within(dir, path)) continue
    const info = await stat(path).catch(() => null)
    const bytes = info?.isFile() ? await readFile(path).catch(() => null) : null
    if (bytes) return 'data:image/png;base64,' + bytes.toString('base64')
  }
  return null
}

export async function readInstalledAiAssets(gameDir: string): Promise<InstalledAsset[]> {
  const root = await realpath(gameDir)
  if (!await gamePath(root, 'project.godot')) throw new Error('게임 폴더를 열 수 없습니다.')
  const readGame = async (path: string) => {
    const safe = await gamePath(root, path)
    return safe ? json(safe) : undefined
  }
  const settings = await readGame('.workbench/settings.json')
  const charRoot = word(settings?.characterDir)
  const candidates = new Map<string, string>()
  const singleFiles = new Map<string, string>()
  for (const [location, kind] of [...playRoots, ...(charRoot ? [[charRoot, 'character']] : [])]) {
    const dir = await gamePath(root, location)
    if (!dir || !(await stat(dir)).isDirectory()) continue
    for (const entry of await entries(dir)) {
      if (entry.name.startsWith('.')) continue
      const path = join(dir, entry.name)
      if (kind === 'character' && (playRoots.some(([folder]) => path === join(root, folder)) ||
          path === join(root, 'generated') || within(join(root, 'generated/asset-effects'), path))) continue
      if (entry.isDirectory() && !candidates.has(path)) candidates.set(path, kind)
      if (entry.isFile() && (kind === 'skill' && /\.json$/i.test(entry.name) ||
        kind === 'sound' && /\.(?:ogg|wav|mp3)$/i.test(entry.name) || kind === 'font' && /\.(?:ttf|otf|woff2?|fnt)$/i.test(entry.name))) singleFiles.set(path, kind)
    }
  }
  // Registrations can also install outside the currently configured folder.
  const imports = await gamePath(root, '.workbench/aixel-imports')
  if (imports && (await stat(imports)).isDirectory()) {
    for (const entry of await entries(imports)) {
      if (!entry.isDirectory()) continue
      const registration = await readGame(join(imports, entry.name, 'registered-v2.json'))
      const dir = typeof registration?.dir === 'string' && await gamePath(root, registration.dir)
      if (!dir || !await readGame(join(dir, '.workbench-registration'))) continue
      candidates.set(dir, word(registration?.kind) ?? 'character')
    }
  }
  const rows = await Promise.all(Array.from(candidates, async ([dir, fallback]): Promise<InstalledAsset> => {
    const folder = basename(dir)
    const [marker, children, metadata] = await Promise.all([
      readGame(join(dir, '.workbench-registration')), entries(dir),
      Promise.all(documents.map(file => readGame(join(dir, file))))
    ])
    const [asset, set, effect, map, sound, skill, font] = metadata
    const doc = { ...font, ...skill, ...sound, ...map, ...effect, ...set, ...asset }
    const spec = fallback === 'character' && !asset ? await readGame(join('art/make', folder, 'spec.json')) : undefined
    const kind = word(asset?.kind) ?? word(marker?.kind) ?? (map ? 'map' : word(spec?.kind) ?? fallback)
    const name = word(doc?.displayName) ?? word(doc?.name) ?? folder
    return {
      id: relative(root, dir), name, kind: label(kind),
      image: await thumbnail(root, dir, folder, doc, children.filter(child => child.isFile()).map(child => child.name)),
      source: installedSource(marker?.source ?? set?.source)
    }
  }))
  for (const [path, kind] of singleFiles) {
    const doc = kind === 'skill' ? await readGame(path) : undefined
    rows.push({ id: relative(root, path), name: word(doc?.name) ?? basename(path), kind: label(kind), image: null, source: null })
  }
  const effects = new Map(rows.filter(row => row.kind === label('effect')).map(row => [basename(row.id), row.image]))
  for (const row of rows.filter(row => row.kind === label('effect-set') && !row.image)) {
    const phases = record((await readGame(join(row.id, 'set.json')))?.phases)
    row.image = Object.values(phases ?? {}).flatMap(phase => typeof phase === 'string' ? effects.get(phase) ?? [] : [])[0] ?? null
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name, 'ko') || a.id.localeCompare(b.id))
}
