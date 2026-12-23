/**
 * M7a batch migration entry points (docs/contracts/m7a-migrate.md 3–4절). game-workbench keeps the plan and calls
 * these one entry at a time; they write only the library and never the game copy.
 */
import { wordJosa } from '../shared/korean'
import { cp, mkdir, readdir, readFile, realpath, rename, rm } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { basename, join, relative, resolve, sep } from 'node:path'
import type {
  MigrationBundle, MigrationCheck, MigrationCheckResult, MigrationCheckSite, MigrationCommandResult, MigrationCompareRequest,
  MigrationComparison, MigrationDeferReason, MigrationDeferred, MigrationEntryRequest, MigrationEntrySource, MigrationExistingOwner,
  MigrationBasis, MigrationHold, MigrationPlannedCheck, MigrationPrepared, MigrationPreparedHead, MigrationPrepareRequest, MigrationPublishRequest,
  MigrationReleaseRequest, MigrationSurveyRequest, MigrationSurveyResult
} from '../shared/migration'
import { MIGRATION_DRAFT_MARKER } from '../shared/migration'
import { assetPaths, configurationRoot, openAsset, type AssetHandle } from './asset'
import { recordExported, writeExportBundle, type ExportJson, type PendingExport } from './exportBundle'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { hashJson, sha256 } from './hash'
import { asInt, asRecord, asString } from '../shared/json'
import { libraryPaths, openLibrary, type Library } from './library'
import { BASE_PICTURE } from './methods/pixel'
import { parsePixelDocument, type PixelDocument } from './methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from './methods/pixel/render'
import { buildGameCharacter, compareCharacterBundle, findRegisteredDir, readGameCharacter, type GameCharacterRead, type GameCharacterSource } from './migrate'
import { countDifferentCells, LOCK_FILE, MigrationDeferred as Deferred, MissingMigrationProfile, type MigrationDifference } from './migrateShared'
import { buildGameKind, compareKindBundle, findLinked, isMigratedKind, readGameKind, type KindFinding, type KindLinks, type KindRead } from './migrateKinds'
import { buildPartrig, comparePartrig, partrigFiles, type PartrigSource } from './migratePartrig'
import { readHold, writeHold } from './migrationHold'
import { StageStore } from './stage'
import { withAssetStageLocks, withStageLock } from './stageLock'
import { PARTS } from './stages/character'

const ok = <T>(value: T): MigrationCommandResult<T> => ({ ok: true, value })
const defer = <T>(step: MigrationDeferred['step'], reason: MigrationDeferReason, message: string, fix: string, candidates?: string[]): MigrationCommandResult<T> =>
  ({ ok: false, deferred: deferred(step, reason, message, fix, candidates) })

function deferred(step: MigrationDeferred['step'], reason: MigrationDeferReason, message: string, fix: string, candidates?: string[]): MigrationDeferred {
  return { state: 'deferred', step, reason, message, fix, ...(candidates?.length ? { candidates } : {}) }
}

const slash = (path: string): string => path.split(sep).join('/')
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)

async function library(target: { root: string; libraryId: string }): Promise<Library> {
  const lib = await openLibrary(target.root)
  if (lib.info.libraryId !== target.libraryId) throw new Error(`라이브러리 ID가 계획과 다릅니다(계획 ${target.libraryId}, 라이브러리 ${lib.info.libraryId})`)
  return lib
}

// ── 조사 ──────────────────────────────────────────────

type SurveyEntry = MigrationSurveyResult['entries'][number]

async function folders(dir: string): Promise<string[]> {
  if (!(await exists(dir))) return []
  return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('_')).map((e) => e.name).sort()
}

async function jsonOrNull(path: string): Promise<Record<string, unknown> | null> {
  if (!(await exists(path))) return null
  try {
    const raw = await readJson(path)
    return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : null
  } catch {
    return null
  }
}

/** Who manages this make or registration already (contract 1절): the v1 lock, the draft marker, or a registration `source`. */
async function existingOwner(game: string, makeName: string | null, registeredDir: string | null): Promise<MigrationExistingOwner | null> {
  const owner = (by: MigrationExistingOwner['by'], path: string, raw: Record<string, unknown> | null): MigrationExistingOwner | null =>
    raw && typeof raw.libraryId === 'string' && typeof raw.assetId === 'string' ? { by, path, libraryId: raw.libraryId, assetId: raw.assetId } : null
  if (makeName !== null) {
    for (const [file, by] of [[LOCK_FILE, 'aixel-managed'], [MIGRATION_DRAFT_MARKER, 'aixel-draft']] as const) {
      const path = `art/make/${makeName}/${file}`
      const found = owner(by, path, await jsonOrNull(join(game, path)))
      if (found) return found
    }
  }
  if (registeredDir !== null) {
    const path = `${registeredDir}/.workbench-registration`
    const marker = await jsonOrNull(join(game, path))
    const source = marker?.source
    if (source && typeof source === 'object' && !Array.isArray(source)) return owner('registration-source', path, source as Record<string, unknown>)
  }
  return null
}

function characterChecks(read: GameCharacterRead): MigrationPlannedCheck[] {
  const where = read.registeredDir ?? slash(relative(read.game, join(read.makeDir, '04-touch')))
  const out: MigrationPlannedCheck[] = []
  for (const motion of read.motions) {
    const sheet = motion.source ?? (read.registeredDir === null ? `${where}/base.png` : `${where}/${motion.name}.png`)
    const site: MigrationCheckSite = { originalPath: sheet, motion: motion.name }
    for (const check of ['canvas', 'cut-count', 'pixels'] as const) out.push({ check, site })
    if (read.registeredDir !== null) for (const check of ['durations', 'loop'] as const) out.push({ check, site })
    // Labels after the first are hand edits; the 06 rig's Aseprite file is checked part by part.
    for (const label of (read.checked.get(motion.name) ?? []).slice(1).filter((label) => label !== motion.source)) {
      out.push({ check: label.endsWith(`06-parts/${read.name}.aseprite`) ? 'rig-parts' : 'pixels', site: { originalPath: label, motion: motion.name } })
    }
  }
  return out
}

function characterSource(read: GameCharacterRead, originalPath: string, makerDir: string | null): MigrationEntrySource {
  const registered = read.registeredDir
  return {
    originalPath, kind: 'character', name: read.name, references: [], files: read.files, absentPaths: [],
    destination: registered === null
      ? { mode: 'draft', makerDir: slash(relative(read.game, read.makeDir)) }
      : { mode: 'registered', registeredDir: registered, makerDir },
    basis: {
      checks: characterChecks(read),
      inputs: [
        ...(registered === null ? [] : [{ purpose: 'registered' as const, paths: [registered], reason: '게임이 읽는 등록 폴더' }]),
        ...[...read.checked.values()].flatMap((labels) => labels.slice(1)).map((path) => ({ purpose: (path.includes('06-parts') ? 'rig' : 'last-edit') as 'rig' | 'last-edit', paths: [path], reason: '마지막 손수정 Aseprite' })),
        ...(registered === null ? [{ purpose: 'last-edit' as const, paths: [slash(relative(read.game, join(read.makeDir, '04-touch', 'base.png')))], reason: '손질의 마지막 그림' }] : [])
      ],
      evidence: ['status.json', 'registered-v2.json', 'registered.json'].map((file) => `art/make/${read.name}/${file}`).filter((path) => read.files[path] !== undefined)
    }
  }
}

/** Sheet and hand edit of each motion that disagree: the person picks the last valid one on 「다시 조사」. */
function characterDiffers(read: GameCharacterRead): MigrationDeferred {
  const candidates = [...new Set(read.differences.flatMap((d) => [read.checked.get(d.motion)?.[0] ?? '', d.against]).filter(Boolean))]
  return deferred('prepare', 'comparison-differs', `게임 그림과 마지막 손수정본이 다릅니다.\n${differencesText(read.differences)}`,
    '게임 PNG와 손수정본 중 마지막으로 맞는 쪽을 골라 「다시 조사」를 누르세요.', candidates)
}

function differencesText(differences: MigrationDifference[]): string {
  return differences.slice(0, 20).map((d) => `${d.motion}${d.frame === null ? '' : ` ${d.frame}번째 컷`} · ${d.against}: ${d.text}`).join('\n') +
    (differences.length > 20 ? `\n외 ${differences.length - 20}곳` : '')
}

async function surveyCharacter(source: GameCharacterSource, originalPath: string, makerDir: string | null): Promise<SurveyEntry | { failed: string }> {
  let read: GameCharacterRead
  try {
    read = await readGameCharacter(source)
  } catch (error) {
    if (error instanceof Deferred) return { failed: error.message }
    return { failed: errorText(error) }
  }
  const entry = characterSource(read, originalPath, makerDir)
  if (read.differences.length) return { source: entry, status: characterDiffers(read) }
  return { source: entry, status: { state: 'pending' } }
}

function kindSource(read: KindRead): MigrationEntrySource {
  return {
    originalPath: read.registeredDir, kind: read.kind, name: read.name, references: read.references, files: read.files, absentPaths: [],
    destination: { mode: 'registered', registeredDir: read.registeredDir, makerDir: read.makeDir },
    basis: {
      checks: read.checks,
      inputs: [
        { purpose: 'registered', paths: [read.registeredDir], reason: '게임이 읽는 등록 폴더' },
        ...(read.makeDir ? [{ purpose: 'last-edit' as const, paths: [read.makeDir], reason: '제작 설정과 마지막 손질본' }] : [])
      ],
      evidence: ['status.json', 'decisions.json'].map((file) => `${read.makeDir}/${file}`).filter((path) => read.files[path] !== undefined)
    }
  }
}

function kindDiffers(read: KindRead): MigrationDeferred {
  return deferred('prepare', 'comparison-differs', `등록 그림과 마지막 손질본이 다릅니다.\n${read.differences.slice(0, 20).map((d) => `${d.site.originalPath}: ${d.message}`).join('\n')}`,
    '등록 그림과 손질본 중 맞는 쪽을 고친 뒤 「다시 조사」를 누르거나, 등록 그림을 마지막 손질본으로 골라 주세요.', read.candidates)
}

async function surveyKind(game: string, dir: string, kind: MigrationEntrySource['kind'], name: string, make: string | null): Promise<SurveyEntry> {
  const makeDir = make && `art/make/${make}`
  const blank = blankSource(dir, kind, name, { mode: 'registered', registeredDir: dir, makerDir: makeDir })
  try {
    const read = await readGameKind(game, dir, makeDir)
    return { source: kindSource(read), status: read.differences.length ? kindDiffers(read) : { state: 'pending' } }
  } catch (error) {
    if (isFileError(error) && !isSourceReadError(error)) throw error
    const path = sourceErrorPath(error, game) ?? dir
    const missing = errorCode(error) === 'ENOENT'
    return {
      source: { ...blank, absentPaths: missing ? [path] : [] },
      status: deferred('prepare', missing ? 'missing-source' : 'unreadable-source',
        `${path}을 읽을 수 없습니다: ${errorText(error)}`, '읽지 못한 파일을 복구한 뒤 「다시 조사」를 누르세요.', [path])
    }
  }
}

function blankSource(originalPath: string, kind: MigrationEntrySource['kind'], name: string, destination: MigrationEntrySource['destination']): MigrationEntrySource {
  return { originalPath, kind, name, references: [], files: {}, absentPaths: [], basis: { checks: [], inputs: [], evidence: [] }, destination }
}

async function surveyGame(game: string): Promise<MigrationSurveyResult> {
  if (!(await exists(join(game, 'project.godot')))) throw new Error(`Godot 게임 사본이 아닙니다(project.godot 없음): ${game}`)
  const entries: SurveyEntry[] = []
  const retained: MigrationSurveyResult['retained'] = []
  const makes = await folders(join(game, 'art', 'make'))
  const makeOf = new Map<string, string>()
  for (const make of makes) {
    try {
      makeOf.set(await findRegisteredDir(game, join(game, 'art', 'make', make), make), make)
    } catch {
      // A make folder without a registration is a draft (below).
    }
  }
  const registeredRoot = 'assets/characters'
  for (const name of await folders(join(game, registeredRoot))) {
    const dir = `${registeredRoot}/${name}`
    const layout = await jsonOrNull(join(game, dir, 'asset.json'))
    if (!layout) continue
    const make = makeOf.get(dir) ?? null
    const kind = typeof layout.kind === 'string' ? layout.kind : 'character'
    if (kind === 'map') {
      retained.push({ originalPath: dir, kind: 'map', references: [], reason: '맵과 05-map은 game-workbench에 남습니다' })
      if (make) retained.push({ originalPath: `art/make/${make}`, kind: 'map', references: [], reason: '맵 제작 폴더는 game-workbench에 남습니다' })
      continue
    }
    const owner = await existingOwner(game, make, dir)
    const makeName = make ?? name
    if (owner) {
      entries.push({ source: blankSource(dir, kind === 'character' || isMigratedKind(kind) ? kind : 'prop', makeName, { mode: 'registered', registeredDir: dir, makerDir: make && `art/make/${make}` }), status: { state: 'managed', owner } })
      continue
    }
    if (isMigratedKind(kind)) {
      entries.push(await surveyKind(game, dir, kind, makeName, make))
      continue
    }
    if (kind !== 'character') {
      const kindId = kind === 'prop' || kind === 'material' || kind === 'tileset' || kind === 'wall' || kind === 'effect' || kind === 'item' ? kind : 'prop'
      entries.push({
        source: blankSource(dir, kindId, makeName, { mode: 'registered', registeredDir: dir, makerDir: make && `art/make/${make}` }),
        status: deferred('prepare', 'unsupported-data', `${kind} 종류의 일괄 이전은 아직 aixel 이전 입구에 없습니다`, '이 종류의 변환이 들어간 뒤 「다시 조사」를 누르세요. 그때까지 game-workbench에서 그대로 씁니다.')
      })
      continue
    }
    const surveyed = await surveyCharacter({ kind: 'registered', game, name: makeName, registeredDir: dir }, dir, make && `art/make/${make}`)
    entries.push('failed' in surveyed
      ? { source: blankSource(dir, 'character', makeName, { mode: 'registered', registeredDir: dir, makerDir: make && `art/make/${make}` }), status: deferred('prepare', 'unreadable-source', surveyed.failed, '읽지 못한 파일을 고친 뒤 「다시 조사」를 누르세요.') }
      : surveyed)
  }
  const linked = new Set(makeOf.values())
  for (const make of makes) {
    if (linked.has(make)) continue
    const makeDir = `art/make/${make}`
    const spec = await jsonOrNull(join(game, makeDir, 'spec.json'))
    if (spec?.kind === 'map') {
      retained.push({ originalPath: makeDir, kind: 'map', references: [], reason: '맵 제작 폴더는 game-workbench에 남습니다' })
      continue
    }
    const owner = await existingOwner(game, make, null)
    if (owner) {
      entries.push({ source: blankSource(makeDir, 'character', make, { mode: 'draft', makerDir: makeDir }), status: { state: 'managed', owner } })
      continue
    }
    if (typeof spec?.kind === 'string' && spec.kind !== 'character') {
      entries.push({ source: blankSource(makeDir, isMigratedKind(spec.kind) ? spec.kind : 'prop', make, { mode: 'draft', makerDir: makeDir }),
        status: deferred('prepare', 'unsupported-data', `등록하지 않은 ${spec.kind} 제작 폴더는 옮기지 않습니다`, 'game-workbench에서 등록한 뒤 「다시 조사」를 누르세요.') })
      continue
    }
    if (!(await exists(join(game, makeDir, '04-touch', 'base.png')))) {
      entries.push({ source: { ...blankSource(makeDir, 'character', make, { mode: 'draft', makerDir: makeDir }), absentPaths: [`${makeDir}/04-touch/base.png`] },
        status: deferred('prepare', 'missing-source', '손질 그림(04-touch/base.png)이 없어 옮길 기준 그림이 없습니다', 'game-workbench에서 손질까지 마친 뒤 「다시 조사」를 누르세요.') })
      continue
    }
    const surveyed = await surveyCharacter({ kind: 'draft', game, name: make }, makeDir, makeDir)
    entries.push('failed' in surveyed
      ? { source: blankSource(makeDir, 'character', make, { mode: 'draft', makerDir: makeDir }), status: deferred('prepare', 'unreadable-source', surveyed.failed, '읽지 못한 파일을 고친 뒤 「다시 조사」를 누르세요.') }
      : surveyed)
  }
  for (const name of await folders(join(game, 'assets', 'effects'))) {
    retained.push({ originalPath: `assets/effects/${name}`, kind: 'code-effect', references: [], reason: '코드로 그리는 효과라 game-workbench에 남습니다' })
  }
  return { entries, retained }
}

/** A partrig folder of a rehearsal copy: `parts/parts.json` and one hand-edited Aseprite file. */
async function partrigSource(root: string, folder: string): Promise<PartrigSource | null> {
  if (!(await exists(join(folder, 'parts', 'parts.json')))) return null
  const named = `${basename(folder)}.aseprite`
  const files = (await readdir(folder)).filter((file) => file.endsWith('.aseprite'))
  const against = files.includes(named) ? named : files.length === 1 ? files[0] : null
  if (!against) return null
  return { root, folder, name: against.replace(/\.aseprite$/, ''), against }
}

async function surveyRehearsal(root: string): Promise<MigrationSurveyResult> {
  const entries: SurveyEntry[] = []
  const retained: MigrationSurveyResult['retained'] = []
  const candidates = [...await folders(root)]
  for (const group of await folders(root)) for (const child of await folders(join(root, group))) candidates.push(`${group}/${child}`)
  for (const path of candidates) {
    const folder = join(root, path)
    const hasParts = await exists(join(folder, 'parts', 'parts.json'))
    const source = await partrigSource(root, folder)
    if (!hasParts) continue
    if (!source) {
      entries.push({ source: { ...blankSource(path, 'character', basename(path), { mode: 'rehearsal' }), absentPaths: [`${path}/${basename(path)}.aseprite`] },
        status: deferred('prepare', 'ambiguous-source', '손수정 Aseprite 파일을 하나로 정할 수 없습니다', '폴더에 손수정 Aseprite를 하나만 두거나 폴더 이름과 같게 맞춘 뒤 「다시 조사」를 누르세요.') })
      continue
    }
    const motions = (await readdir(join(folder, 'motions'))).filter((file) => file.endsWith('.json'))
    const tags = await Promise.all(motions.map(async (file) => asString(asRecord(await readJson(join(folder, 'motions', file)), file).tag, `${file} tag`)))
    const site = (motion: string): MigrationCheckSite => ({ originalPath: `${path}/${source.against}`, motion })
    entries.push({
      source: {
        originalPath: path, kind: 'character', name: source.name, references: [], files: await partrigFiles(source), absentPaths: [],
        destination: { mode: 'rehearsal' },
        basis: {
          checks: tags.flatMap((tag) => (['cut-count', 'pixels', 'durations'] as const).map((check) => ({ check, site: site(tag) }))),
          inputs: [{ purpose: 'rig', paths: [`${path}/parts`, `${path}/motions`], reason: 'partrig 부위와 동작' }, { purpose: 'last-edit', paths: [`${path}/${source.against}`], reason: '손수정 Aseprite' }],
          evidence: []
        }
      },
      status: { state: 'pending' }
    })
    for (const archive of ['_archive', 'rig-a9']) {
      if (await exists(join(folder, archive))) retained.push({ originalPath: `${path}/${archive}`, kind: 'archive', references: [], reason: '보관·시험 자료라 사본에 남깁니다' })
    }
  }
  return { entries, retained }
}

/** Entries whose make was reserved by an unfinished entry of another plan: the held library asset of that name. */
async function reservedConflicts(lib: Library, root: string, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const id of ids) {
    const dir = libraryPaths.asset(lib.root, id)
    const hold = await readHold(dir).catch(() => null)
    if (!hold || resolve(hold.sourceRoot) !== root) continue
    const meta = asRecord(await readJson(assetPaths.meta(dir)), 'meta.json')
    out.set(String(meta.name), hold.planId)
  }
  return out
}

export async function survey(request: MigrationSurveyRequest): Promise<MigrationCommandResult<MigrationSurveyResult>> {
  const lib = await library(request.library)
  const root = await realpath(resolve(request.source.root))
  const result = request.source.mode === 'game' ? await surveyGame(root) : await surveyRehearsal(root)
  const taken = await reservedConflicts(lib, root, request.reservedElsewhere)
  for (const entry of result.entries) {
    const plan = taken.get(entry.source.name)
    if (plan && entry.status.state === 'pending') {
      entry.status = deferred('prepare', 'target-conflict', `다른 계획(${plan})이 이 에셋을 옮기는 중입니다`, '그 계획을 마치거나 그만둔 뒤 「다시 조사」를 누르세요.')
    }
  }
  return ok(result)
}

// ── 준비 ──────────────────────────────────────────────

const bundleDir = (assetId: string): string => `assets/${assetId}/migration/bundle`
const pendingNote = (assetDir: string): string => join(assetDir, 'migration', 'pending.json')

async function fileHashes(dir: string, prefix = ''): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) Object.assign(out, await fileHashes(path, `${prefix}${entry.name}/`))
    else if (entry.isFile()) out[`${prefix}${entry.name}`] = sha256(await readFile(path))
  }
  return out
}

const sameHashes = (a: Record<string, string>, b: Record<string, string>): boolean =>
  Object.keys({ ...a, ...b }).every((key) => a[key] === b[key])

async function headsOf(asset: AssetHandle): Promise<MigrationPreparedHead[]> {
  const out: MigrationPreparedHead[] = []
  for (const stageId of await folders(join(configurationRoot(asset), 'stages'))) {
    const store = new StageStore(asset, stageId)
    const latest = await store.latestVersion()
    if (latest) out.push({ state: 'confirmed', stageId, version: latest.version })
  }
  return out
}

const headText = (head: MigrationPreparedHead): string => head.state === 'confirmed' ? `${head.stageId} v${head.version}` : `${head.stageId} 작업본`

type SourceRead = { kind: 'character'; read: GameCharacterRead } | { kind: 'partrig'; source: PartrigSource } | { kind: 'kind'; read: KindRead }

const changedFiles = (now: Record<string, string>, then: Record<string, string>): string[] =>
  Object.keys({ ...now, ...then }).filter((key) => now[key] !== then[key]).sort()

/** Reads the entry's sources again and checks they are the bytes the survey recorded. */
async function readSource(request: MigrationEntryRequest, step: 'prepare' | 'compare', lastEdit?: string): Promise<{ read: SourceRead } | { deferred: MigrationDeferred }> {
  const root = resolve(request.sourceRoot)
  let changed: string[]
  try {
    const result = await readSourceFiles(request, lastEdit)
    if ('read' in result) return result
    changed = result.changed
  } catch (error) {
    if (isFileError(error) && !isSourceReadError(error)) throw error
    // Decoding may fail before the reader can return hashes. Find the changed paths in the survey's file list.
    changed = []
    for (const [path, hash] of Object.entries(request.source.files)) {
      const full = resolve(root, path)
      if (!full.startsWith(root + sep)) continue
      try {
        if (sha256(await readFile(full)) !== hash) changed.push(path)
      } catch (readError) {
        if (!isSourceReadError(readError)) throw readError
        changed.push(path)
      }
    }
    if (!changed.length) {
      const path = sourceErrorPath(error, root) ?? request.source.originalPath
      if (errorCode(error) === 'ENOENT') changed.push(path)
      else return { deferred: deferred(step, 'unreadable-source', `${path}을 읽을 수 없습니다: ${errorText(error)}`,
        '읽지 못한 파일을 복구한 뒤 「다시 조사」를 누르세요.', [path]) }
    }
  }
  return { deferred: deferred(step, 'source-changed', `조사한 뒤 원본이 바뀌었습니다: ${changed.slice(0, 10).join(', ')}`,
    '파일을 복구하거나 바뀐 원본으로 「다시 조사」를 누르세요.', changed) }
}

async function readSourceFiles(request: MigrationEntryRequest, lastEdit?: string): Promise<{ read: SourceRead } | { changed: string[] }> {
  const root = await realpath(resolve(request.sourceRoot))
  const { source } = request
  if (source.destination.mode === 'rehearsal') {
    const found = await partrigSource(root, join(root, source.originalPath))
    if (!found) return { changed: [source.originalPath] }
    const now = await partrigFiles(found)
    if (!sameHashes(now, source.files)) return { changed: Object.keys({ ...now, ...source.files }).filter((key) => now[key] !== source.files[key]).sort() }
    return { read: { kind: 'partrig', source: found } }
  }
  if (isMigratedKind(source.kind) && source.destination.mode === 'registered') {
    const read = await readGameKind(root, source.destination.registeredDir, source.destination.makerDir, { lastEdit })
    if (!sameHashes(read.files, source.files)) return { changed: changedFiles(read.files, source.files) }
    return { read: { kind: 'kind', read } }
  }
  const from: GameCharacterSource = source.destination.mode === 'registered'
    ? { kind: 'registered', game: root, name: source.name, registeredDir: source.destination.registeredDir }
    : { kind: 'draft', game: root, name: source.name }
  const read = await readGameCharacter(from, { lastEdit })
  if (!sameHashes(read.files, source.files)) return { changed: changedFiles(read.files, source.files) }
  return { read: { kind: 'character', read } }
}

/** Where the Python tools are, for the tile kinds' bundle checks (`aixel migration` passes the package root). */
export interface MigrationRunOptions {
  resourceRoot?: string
  pythonPath?: string
}

async function writeComparisonBundle(lib: Library, asset: AssetHandle, hold: MigrationHold, options: MigrationRunOptions): Promise<MigrationBundle> {
  const dir = join(asset.dir, 'migration', 'bundle')
  const written = await writeExportBundle(lib, asset.meta.assetId, { ...options, migration: { dir, exportVersion: hold.exportVersion } })
  if (!written.unrecorded) throw new Error('비교용 묶음의 기록을 남기지 못했습니다')
  await writeJsonAtomic(pendingNote(asset.dir), { stageDir: slash(relative(asset.dir, written.unrecorded.stageDir)), pending: written.unrecorded.pending })
  return { dir: bundleDir(asset.meta.assetId), exportVersion: hold.exportVersion, files: await fileHashes(dir) }
}

/** `migration/choice.json`: the person's hand-edit pick the asset was built from, and the checks that pick leaves. */
const choicePath = (assetDir: string): string => join(assetDir, 'migration', 'choice.json')
interface Choice { lastEdit: string; basis: MigrationBasis }
const readChoice = async (assetDir: string): Promise<Choice | null> => (await jsonOrNull(choicePath(assetDir))) as Choice | null // written by prepare below

async function prepared(asset: AssetHandle, heads: MigrationPreparedHead[], registered: boolean): Promise<MigrationPrepared> {
  const dir = join(asset.dir, 'migration', 'bundle')
  const hold = await readHold(asset.dir)
  const choice = await readChoice(asset.dir)
  return {
    preparedAt: new Date().toISOString(),
    heads,
    bundle: registered && hold && await exists(join(dir, 'export.json')) ? { dir: bundleDir(asset.meta.assetId), exportVersion: hold.exportVersion, files: await fileHashes(dir) } : null,
    ...(choice ? { lastEdit: choice.lastEdit, basis: choice.basis } : {})
  }
}

const errorCode = (error: unknown): string | undefined =>
  error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
const isFileError = (error: unknown): boolean => typeof error === 'object' && error !== null && 'code' in error
const isSourceReadError = (error: unknown): boolean =>
  ['ENOENT', 'ENOTDIR', 'EISDIR', 'EACCES', 'EPERM'].includes(errorCode(error) ?? '')

function sourceErrorPath(error: unknown, root: string): string | null {
  if (!(error instanceof Error) || !('path' in error) || typeof error.path !== 'string') return null
  const path = slash(relative(root, error.path))
  return path && path !== '..' && !path.startsWith('../') ? path : null
}

/** The comparison bundle, or why aixel's own checks refuse the prepared asset (the tile kinds run their 05 checks). */
async function bundleOrWhy(lib: Library, asset: AssetHandle, hold: MigrationHold, options: MigrationRunOptions): Promise<MigrationDeferred | null> {
  try {
    await writeComparisonBundle(lib, asset, hold, options)
    return null
  } catch (error) {
    if (isFileError(error)) throw error
    return deferred('prepare', 'unsupported-data', `옮긴 에셋의 비교용 묶음을 만들지 못했습니다: ${errorText(error)}`, 'aixel에서 그 까닭을 고친 뒤 「다시 조사」를 누르세요.')
  }
}

/**
 * The library assets an entry names by game name (a tileset's materials, an item's holder), or the first one this
 * library does not have yet, with why the entry waits for it.
 */
async function kindLinks(lib: Library, read: KindRead, root: string, planId: string): Promise<{ found: KindLinks } | { missing: string; why: string }> {
  const found: KindLinks = {}
  const { data } = read
  if (data.kind === 'item' && data.poses) {
    const holder = await findLinked(lib, root, data.poses.holder, planId, 'character')
    if (!holder) return { missing: data.poses.holder, why: `아이템의 네 자세(poseSet)를 쥐는 캐릭터가 아직 이 라이브러리에 없습니다: 「${data.poses.holder}」. 자세는 들 캐릭터에 이어야 해서 그 캐릭터 없이는 옮기지 않습니다` }
    found.holder = holder
  }
  if (data.kind !== 'tileset') return { found }
  for (const slot of ['upper', 'lower'] as const) {
    const side = data.sides[slot]
    if (side.source !== 'make') continue
    const material = await findLinked(lib, root, side.name, planId, 'material')
    if (!material) return { missing: side.name, why: `타일셋이 쓰는 재질 「${side.name}」${wordJosa(side.name, '이', '가')} 아직 이 라이브러리에 없습니다` }
    found[slot] = material
  }
  return { found }
}

/** Checks the pick names one of the candidates a plain read offers. Null when it does. */
async function badPick(request: MigrationEntryRequest, lastEdit: string): Promise<MigrationCommandResult<MigrationPrepared> | null> {
  const plain = await readSource(request, 'prepare')
  if ('deferred' in plain) return { ok: false, deferred: plain.deferred }
  const candidates = plain.read.kind === 'character' ? characterDiffers(plain.read.read).candidates ?? []
    : plain.read.kind === 'kind' ? plain.read.read.candidates : []
  if (!candidates.includes(lastEdit)) {
    return defer('prepare', 'ambiguous-source', `고른 손질본 ${lastEdit}은 이 항목의 후보가 아닙니다`, '후보 가운데 하나를 골라 「다시 조사」를 누르세요.', candidates)
  }
  // Kinds keep their registered pictures: a hand edit that differs from them would need new registered bytes.
  const registered = plain.read.kind === 'kind' ? plain.read.read.registeredDir : null
  if (registered !== null && !(lastEdit.startsWith(`${registered}/`) && lastEdit.endsWith('.png'))) {
    return defer('prepare', 'unsupported-data', '캐릭터가 아닌 종류(아이템, 소품, 재질, 타일셋, 벽 세트)는 등록 그림을 마지막 손질본으로 고를 때만 옮깁니다', `손질본을 게임에 다시 등록하거나 ${registered}의 PNG를 골라 「다시 조사」를 누르세요.`)
  }
  return null
}

async function withMigrationLock<T>(lib: Library, assetId: string, work: () => Promise<T>): Promise<T> {
  if (!/^[0-9a-f-]{36}$/.test(assetId)) throw new Error(`예약한 에셋 ID가 UUID가 아닙니다: ${assetId}`)
  const assets = libraryPaths.assets(lib.root)
  await mkdir(assets, { recursive: true })
  return withStageLock(join(assets, `.migration-${assetId}.lock`), work)
}

const sameHeads = (a: MigrationPreparedHead[], b: MigrationPreparedHead[]): boolean => sameHashes(
  Object.fromEntries(a.map((h) => [h.stageId, headText(h)])), Object.fromEntries(b.map((h) => [h.stageId, headText(h)]))
)

function changedHeads(heads: MigrationPreparedHead[]): MigrationCommandResult<MigrationPrepared> {
  return defer('prepare', 'prepared-changed', '다시 비교할 준비본이 지금 확정한 판과 다릅니다',
    'aixel에서 확정한 판을 골라 「다시 조사」를 누르세요.', heads.map(headText))
}

export async function prepare(request: MigrationPrepareRequest, options: MigrationRunOptions = {}): Promise<MigrationCommandResult<MigrationPrepared>> {
  const lib = await library(request.library)
  return withMigrationLock(lib, request.assetId, () => prepareLocked(lib, request, options))
}

async function prepareLocked(lib: Library, request: MigrationPrepareRequest, options: MigrationRunOptions): Promise<MigrationCommandResult<MigrationPrepared>> {
  const { assetId, planId, entryId } = request
  const lastEdit = request.recheck?.lastEdit
  const registered = request.source.destination.mode === 'registered'
  const dir = libraryPaths.asset(lib.root, assetId)
  // A stop while the staged folder was being filled leaves it hidden; it never became the asset.
  await rm(join(libraryPaths.assets(lib.root), `.asset-${assetId}`), { recursive: true, force: true })
  if (await exists(dir)) {
    const hold = await readHold(dir)
    if (!hold || hold.planId !== planId || hold.entryId !== entryId) {
      return defer('prepare', 'target-conflict', `예약한 ID ${assetId}에 이 항목이 만들지 않은 에셋이 있습니다`, '계획에서 이 항목의 예약 ID를 지우고 「다시 조사」를 누르세요.')
    }
    const choice = await readChoice(dir)
    if (lastEdit && choice?.lastEdit !== lastEdit) {
      return defer('prepare', 'prepared-changed', `이 에셋은 다른 손질본 기준으로 준비했습니다. ${lastEdit} 기준으로 다시 만들지 않습니다`, '이 항목의 이전을 그만두고 다시 조사하세요.')
    }
    const source = await readSource(request, 'prepare', choice?.lastEdit)
    if ('deferred' in source) return { ok: false, deferred: source.deferred }
    const asset = await openAsset(lib, assetId)
    const chosen = request.recheck?.prepared
    // A confirmed write may already hold a stage lock. Let it finish before checking the chosen heads and freezing edits.
    const snapshot = await withAssetStageLocks(dir, async () => {
      const heads = await headsOf(asset)
      // After a deferral a person may have changed the prepared asset; with the very versions of the last prepare
      // nothing changed, and the recheck compares again without asking which versions to use.
      const unchanged = hold.heads !== undefined && sameHeads(hold.heads, heads)
      if (chosen ? !sameHeads(chosen, heads) : hold.state === 'deferred' && !unchanged) {
        if (chosen && hold.state === 'preparing') await writeHold(dir, { ...hold, state: 'deferred' })
        return { heads, allowed: false }
      }
      if (hold.state === 'deferred') await writeHold(dir, { ...hold, state: 'preparing' })
      return { heads, allowed: true }
    })
    if (!snapshot.allowed) return changedHeads(snapshot.heads)
    const bundle = join(dir, 'migration', 'bundle')
    if (registered && (hold.state !== 'prepared' || !(await exists(join(bundle, 'export.json'))))) {
      const why = await bundleOrWhy(lib, asset, hold, options)
      if (why) {
        if (chosen) await writeHold(dir, { ...hold, state: 'deferred' })
        return { ok: false, deferred: why }
      }
    }
    return finishPrepare(asset, hold, snapshot.heads, registered)
  }
  if (lastEdit) {
    const bad = await badPick(request, lastEdit)
    if (bad) return bad
  }
  const source = await readSource(request, 'prepare', lastEdit)
  if ('deferred' in source) return { ok: false, deferred: source.deferred }
  const root = await realpath(resolve(request.sourceRoot))
  const { destination } = request.source
  const gameId = destination.mode === 'rehearsal' ? undefined : request.gameId
  if (destination.mode !== 'rehearsal' && !gameId) {
    return defer('prepare', 'missing-profile', '이전 요청에 게임 ID가 없습니다.', 'game-workbench를 업데이트한 뒤 「다시 조사」를 누르세요.')
  }
  const hold: MigrationHold = {
    planId, entryId, sourceRoot: root, state: 'preparing', heldAt: new Date().toISOString(), exportVersion: 1,
    ...(destination.mode === 'registered' ? { registeredDir: destination.registeredDir } : {})
  }
  const reserved = (basis?: MigrationBasis) => ({
    assetId, migration: hold,
    ...(lastEdit && basis ? { beforePublish: (staged: string) => writeJsonAtomic(choicePath(staged), { lastEdit, basis } satisfies Choice) } : {})
  })
  try {
    if (source.read.kind === 'partrig') await buildPartrig(lib, { ...source.read.source, gameId }, reserved())
    else if (source.read.kind === 'kind') {
      const { read } = source.read
      if (read.differences.length) return { ok: false, deferred: kindDiffers(read) }
      const links = await kindLinks(lib, read, root, planId)
      if ('missing' in links) {
        return defer('prepare', 'missing-source', links.why, `「${links.missing}」 항목을 먼저 준비한 뒤 「다시 조사」를 누르세요.`)
      }
      await buildGameKind(lib, read, links.found, { gameId, reserved: reserved(kindSource(read).basis) })
    } else {
      const { read } = source.read
      if (read.differences.length) return { ok: false, deferred: characterDiffers(read) }
      const basis = characterSource(read, request.source.originalPath, destination.mode === 'registered' ? destination.makerDir : null).basis
      await buildGameCharacter(lib, read, { gameId, reserved: reserved(basis) })
    }
  } catch (error) {
    if (error instanceof MissingMigrationProfile) {
      return defer('prepare', 'missing-profile', error.message, '이전에 쓸 라이브러리에 이 게임의 프로필을 쓴 뒤 「다시 조사」를 누르세요.')
    }
    if (error instanceof Deferred) {
      return defer('prepare', 'comparison-differs', `옮긴 결과가 마지막 손수정본과 다릅니다.\n${differencesText(error.differences)}`, '손수정본과 맞지 않는 부위·컷을 고친 뒤 「다시 조사」를 누르세요.')
    }
    // A file system error (ENOENT, ENOSPC…) can be tried again as it is; anything else is a value the conversion cannot hold.
    if (isFileError(error)) throw error
    return defer('prepare', 'unsupported-data', `옮길 수 없는 값이 있습니다: ${errorText(error)}`, '원본에서 그 값을 고친 뒤 「다시 조사」를 누르세요.')
  }
  const asset = await openAsset(lib, assetId)
  const heads = await headsOf(asset)
  if (registered) {
    const why = await bundleOrWhy(lib, asset, hold, options)
    if (why) return { ok: false, deferred: why }
  }
  return finishPrepare(asset, hold, heads, registered)
}

async function finishPrepare(asset: AssetHandle, hold: MigrationHold, heads: MigrationPreparedHead[], registered: boolean): Promise<MigrationCommandResult<MigrationPrepared>> {
  return withAssetStageLocks(asset.dir, async () => {
    const current = await headsOf(asset)
    if (!sameHeads(heads, current)) {
      await writeHold(asset.dir, { ...hold, state: 'deferred' })
      return changedHeads(current)
    }
    if (hold.state !== 'prepared' || !hold.heads || !sameHeads(hold.heads, heads)) await writeHold(asset.dir, { ...hold, state: 'prepared', heads })
    return ok(await prepared(asset, heads, registered))
  })
}

// ── 비교 ──────────────────────────────────────────────

type Found = KindFinding & { unavailable?: true }

/** The check a difference line answers, from its words (the M3/M5 comparisons say it in text). */
function foundOf(d: MigrationDifference, originalPath: string): Found {
  const cells = /(\d+)칸이 다릅니다/.exec(d.text)
  const check: MigrationCheck = cells ? 'pixels' : d.text.includes('시간') ? 'durations' : d.text.includes('반복') ? 'loop' : d.text.includes('컷 수') ? 'cut-count'
    : d.text.includes('크기') ? 'canvas' : d.text.includes('directions') ? 'directions' : d.text.includes('부위') || d.text.includes('레이어') ? 'rig-parts' : 'pixels'
  return {
    check, message: d.text, site: { originalPath, motion: d.motion, ...(d.frame === null ? {} : { cut: d.frame }) },
    ...(cells ? { changedCells: Number(cells[1]) } : {})
  }
}

function judge(planned: MigrationPlannedCheck[], found: Found[]): MigrationCheckResult[] {
  const out: MigrationCheckResult[] = []
  for (const { check, site } of planned) {
    const hit = found.some((f) => f.check === check && f.site.originalPath === site.originalPath && f.site.motion === site.motion)
    if (!hit) out.push({ ...site, check, result: 'same' })
  }
  for (const f of found) {
    const row = { ...f.site, check: f.check, message: f.message }
    out.push(f.unavailable ? { ...row, result: 'unavailable' } :
      { ...row, result: 'different', ...(f.changedCells === undefined ? {} : { changedCells: f.changedCells }) })
  }
  return out
}

/** 06 v1 was checked against the same source files during the conversion. Only that rig can inherit the check. */
async function unverifiedRig(asset: AssetHandle, planned: MigrationPlannedCheck[]): Promise<Found[]> {
  const checks = planned.filter(({ check }) => check === 'rig-parts')
  if (!checks.length) return []
  const store = new StageStore<PixelDocument>(asset, PARTS)
  const versions = await store.listVersions()
  const first = versions.includes(1) ? await store.readVersion(1) : null
  const checked = first?.document.layers.some((layer) => layer.kind === 'rig-part' && layer.parts.length > 0)
  const latest = checked && await store.latestVersion()
  const rig = (doc: PixelDocument) => [doc.width, doc.height, doc.frames,
    doc.layers.filter(({ kind }) => kind === 'rig-part').map(({ orderOffset: _offset, ...layer }) => layer)]
  if (first && latest && hashJson(rig(first.document)) === hashJson(rig(latest.document))) return []
  const message = first
    ? '지금 확정한 부위가 이전 때 확인한 부위 v1과 달라 원본과 같은지 확인하지 못했습니다.'
    : '원본과 맞춰 본 부위 v1이 없어 지금 부위를 확인하지 못했습니다.'
  return checks.map(({ check, site }) => ({ check, site, message, unavailable: true }))
}

/** A draft has no bundle: its confirmed 04 picture against the make folder's last 04 picture. */
async function compareDraft(asset: AssetHandle, read: GameCharacterRead): Promise<MigrationDifference[]> {
  const latest = await new StageStore<PixelDocument>(asset, '04-touch').latestVersion()
  const motion = read.motions[0]
  const against = slash(relative(read.game, join(read.makeDir, '04-touch', 'base.png')))
  if (!latest) return [{ motion: BASE_PICTURE, frame: null, against, text: '확정한 손질 판이 없습니다' }]
  const doc = parsePixelDocument(latest.document)
  const cells = countDifferentCells(motion.frames[0], await renderFrame(doc, asset, doc.frames[0].id, PREVIEW_KINDS))
  return cells ? [{ motion: BASE_PICTURE, frame: 1, against, text: cells < 0 ? '크기가 다릅니다' : `${cells}칸이 다릅니다` }] : []
}

export async function compare(request: MigrationCompareRequest): Promise<MigrationCommandResult<MigrationComparison>> {
  const lib = await library(request.library)
  return withMigrationLock(lib, request.assetId, () => compareLocked(lib, request))
}

async function compareLocked(lib: Library, request: MigrationCompareRequest): Promise<MigrationCommandResult<MigrationComparison>> {
  const dir = libraryPaths.asset(lib.root, request.assetId)
  const hold = await readHold(dir)
  if (!hold || hold.planId !== request.planId || hold.entryId !== request.entryId) {
    return defer('compare', 'target-conflict', `에셋 ${request.assetId}가 이 항목의 이전 중 기록을 갖고 있지 않습니다`, '이 항목을 그만두고 새로 조사하세요.')
  }
  const asset = await openAsset(lib, request.assetId)
  const heads = await headsOf(asset)
  if (hold.state !== 'prepared' || !sameHeads(request.prepared.heads, heads)) {
    return defer('compare', 'prepared-changed', '준비한 뒤 aixel에서 준비본이 바뀌었습니다', '비교할 판을 골라 「다시 조사」를 누르세요.', heads.map(headText))
  }
  const bundlePath = join(lib.root, ...(request.prepared.bundle?.dir ?? bundleDir(request.assetId)).split('/'))
  if (request.prepared.bundle && !sameHashes(await fileHashes(bundlePath).catch(() => ({})), request.prepared.bundle.files)) {
    return defer('compare', 'prepared-changed', '비교용 묶음이 준비한 때와 다릅니다', '「다시 조사」로 묶음을 다시 만드세요.')
  }
  const choice = await readChoice(dir)
  const source = await readSource(request, 'compare', choice?.lastEdit)
  if ('deferred' in source) return { ok: false, deferred: source.deferred }
  const planned = choice?.basis.checks ?? request.source.basis.checks
  const found: Found[] = []
  if (source.read.kind === 'partrig') {
    const against = `${request.source.originalPath}/${source.read.source.against}`
    for (const d of await comparePartrig(asset, source.read.source)) found.push(foundOf(d, against))
  } else if (source.read.kind === 'kind') {
    const { read } = source.read
    found.push(...read.differences)
    const links = await kindLinks(lib, read, await realpath(resolve(request.sourceRoot)), request.planId)
    if (!request.prepared.bundle) found.push({ check: 'pixels', site: { originalPath: read.registeredDir }, message: '비교용 묶음이 없습니다' })
    else {
      const exportJson = await readJson(join(bundlePath, 'export.json')) as ExportJson
      found.push(...await compareKindBundle(read, bundlePath, exportJson, 'found' in links ? links.found : {}))
    }
  } else {
    const { read } = source.read
    const where = read.registeredDir
    for (const d of read.differences) found.push(foundOf(d, d.against))
    if (where === null) {
      for (const d of await compareDraft(asset, read)) found.push(foundOf(d, d.against))
    } else if (request.prepared.bundle) {
      const exportJson = await readJson(join(bundlePath, 'export.json')) as ExportJson
      for (const d of await compareCharacterBundle(read, bundlePath, exportJson)) found.push(foundOf(d, read.motions.find((m) => m.name === d.motion)?.source ?? `${where}/${d.motion}.png`))
    } else {
      found.push({ check: 'pixels', site: { originalPath: where }, message: '비교용 묶음이 없습니다' })
    }
    found.push(...await unverifiedRig(asset, planned))
  }
  return ok({ checkedAt: new Date().toISOString(), prepared: { heads, bundleFiles: request.prepared.bundle?.files ?? null }, results: judge(planned, found) })
}

// ── 발행과 풀기 ─────────────────────────────────────────

export async function publish(request: MigrationPublishRequest): Promise<MigrationCommandResult<MigrationBundle>> {
  const lib = await library(request.library)
  return withMigrationLock(lib, request.assetId, () => publishLocked(lib, request))
}

async function publishLocked(lib: Library, request: MigrationPublishRequest): Promise<MigrationCommandResult<MigrationBundle>> {
  const dir = libraryPaths.asset(lib.root, request.assetId)
  const hold = await readHold(dir)
  if (!hold || hold.planId !== request.planId || hold.entryId !== request.entryId || hold.state !== 'prepared') {
    return defer('ownership', 'target-conflict', `에셋 ${request.assetId}가 이 항목의 준비된 이전 중 기록을 갖고 있지 않습니다`, '이 항목을 「다시 조사」하세요.')
  }
  const source = join(lib.root, ...request.bundle.dir.split('/'))
  const target = libraryPaths.export(lib.root, request.assetId)
  const published: MigrationBundle = { ...request.bundle, dir: slash(relative(lib.root, target)) }
  const asset = await openAsset(lib, request.assetId)
  const record = async () => {
    const note = await jsonOrNull(pendingNote(dir))
    if (!note) return
    const pending = asRecord(note.pending, 'pending.json pending') as unknown as PendingExport // written by writeComparisonBundle above
    await recordExported(asset, join(dir, asString(note.stageDir, 'pending.json stageDir')), pending)
    await rm(pendingNote(dir), { force: true })
  }
  if (await exists(join(target, 'export.json'))) {
    const version = asInt(asRecord(await readJson(join(target, 'export.json')), 'export.json').exportVersion, 'export.json exportVersion', 1)
    if (version === hold.exportVersion && sameHashes(await fileHashes(target), request.bundle.files)) {
      await record()
      return ok(published)
    }
    return defer('ownership', 'target-conflict', `exports/${request.assetId}에 다른 묶음(판 ${version})이 있습니다`, 'aixel에서 그 묶음을 확인한 뒤 이 항목을 「다시 조사」하세요.')
  }
  if (!sameHashes(await fileHashes(source).catch(() => ({})), request.bundle.files)) {
    return defer('ownership', 'prepared-changed', '비교용 묶음이 비교한 때와 다릅니다', '「다시 조사」로 다시 비교하세요.')
  }
  const tmp = join(libraryPaths.exports(lib.root), `.tmp-${request.assetId}-${randomBytes(4).toString('hex')}`)
  await mkdir(libraryPaths.exports(lib.root), { recursive: true })
  await cp(source, tmp, { recursive: true })
  if (!sameHashes(await fileHashes(tmp), request.bundle.files)) {
    await rm(tmp, { recursive: true, force: true })
    throw new Error('옮긴 묶음을 다시 읽으니 해시가 다릅니다')
  }
  await rename(tmp, target)
  await record()
  return ok(published)
}

export async function release(request: MigrationReleaseRequest): Promise<MigrationCommandResult<null>> {
  const lib = await library(request.library)
  return withMigrationLock(lib, request.assetId, () => releaseLocked(lib, request))
}

async function releaseLocked(lib: Library, request: MigrationReleaseRequest): Promise<MigrationCommandResult<null>> {
  const dir = libraryPaths.asset(lib.root, request.assetId)
  if (!(await exists(dir))) return ok(null)
  const hold = await readHold(dir)
  if (!hold) return ok(null)
  if (hold.planId !== request.planId || hold.entryId !== request.entryId) {
    return defer('ownership', 'target-conflict', `에셋 ${request.assetId}는 다른 항목(${hold.planId}/${hold.entryId})이 옮기는 중입니다`, '그 계획에서 이 에셋을 정리하세요.')
  }
  if (request.outcome === 'deferred') {
    await writeHold(dir, { ...hold, state: 'deferred' })
    return ok(null)
  }
  await rm(join(dir, 'migration'), { recursive: true, force: true })
  await writeHold(dir, null)
  return ok(null)
}

/** `aixel migration <command>`: reads the request file and answers with a MigrationCommandResult. */
export async function runMigrationCommand(command: string, requestJson: unknown, options: MigrationRunOptions = {}): Promise<MigrationCommandResult<unknown>> {
  switch (command) {
    case 'survey': return survey(requestJson as MigrationSurveyRequest)
    case 'prepare': return prepare(requestJson as MigrationPrepareRequest, options)
    case 'compare': return compare(requestJson as MigrationCompareRequest)
    case 'publish': return publish(requestJson as MigrationPublishRequest)
    case 'release': return release(requestJson as MigrationReleaseRequest)
    default: throw new Error(`모르는 이전 명령: ${command} (survey, prepare, compare, publish, release)`)
  }
}

export const MIGRATION_COMMANDS = ['survey', 'prepare', 'compare', 'publish', 'release'] as const
