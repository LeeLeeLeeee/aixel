import { createHash, randomUUID } from 'node:crypto'
import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { type ErrorBounds, type ErrorCode, type ErrorCrop, type ErrorGroup, type ErrorLocation, type ErrorOccurrence, type ErrorOccurrenceSummary, type ErrorPicture, type ErrorTarget } from '../shared/errors'
import { causeWords, knownErrorCode, legacyErrorCode, redactError, TOOL_ERROR_CODES } from './errorCauses'
import { readJson, writeJsonAtomic } from './fsx'
import { blankImage, decodePng, encodePng } from './png'

export interface ErrorAttempt {
  id?: string
  operation: string
  operationLabel: string
  code: ErrorCode
  raw: string
  target?: ErrorTarget
  location?: ErrorLocation
  picturePng?: Uint8Array
}

interface Stored {
  id: string
  at: string
  operation: string
  operationLabel: string
  code: ErrorCode
  raw: string
  target: ErrorTarget
  location?: ErrorLocation
  png?: string
}

interface Entry extends Stored {
  scope: string
  work?: string
  legacy?: boolean
  retry?: boolean
}

interface Scope {
  root: string | null
  id: string
}

type LegacyLocation = (work: string) => Promise<unknown>
const APP_SCOPE = 'app'
const MAX_PNG = 24 * 1024 * 1024
const safeId = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,209}$/

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

const string = (value: unknown): string | undefined => typeof value === 'string' && value ? value : undefined
const number = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
const json = async (path: string): Promise<Record<string, unknown>> => record(await readJson(path).catch(() => null))
const hash = (value: string): string => createHash('sha256').update(value).digest('hex')
const files = (path: string) => readdir(path, { withFileTypes: true }).catch(() => [])
const dirs = async (path: string): Promise<string[]> => (await files(path)).filter((item) => item.isDirectory()).map((item) => item.name)
const safe = (value: unknown): string | undefined => typeof value === 'string' && safeId.test(value) ? value : undefined

function bounds(value: unknown): ErrorBounds | undefined {
  const r = record(value)
  const x = number(r.x), y = number(r.y), w = number(r.w), h = number(r.h)
  return x !== undefined && y !== undefined && w && h && Number.isSafeInteger(x + w) && Number.isSafeInteger(y + h) ? { x, y, w, h } : undefined
}

function picture(value: unknown): ErrorPicture | undefined {
  const r = record(value)
  const box = bounds(r.bounds)
  if (!box || !Array.isArray(r.cells)) return undefined
  const cells = r.cells.slice(0, 256).flatMap((point: unknown) => {
    const p = record(point)
    const x = number(p.x), y = number(p.y)
    return x !== undefined && y !== undefined && x >= box.x && y >= box.y && x < box.x + box.w && y < box.y + box.h ? [{ x, y }] : []
  })
  const sheetBounds = bounds(r.sheetBounds)
  return { bounds: box, cells, cellCount: Math.max(cells.length, number(r.cellCount) ?? 0), ...(sheetBounds && { sheetBounds }) }
}

async function contained(folder: string, name: string): Promise<string | undefined> {
  const [parent, path] = await Promise.all([realpath(folder), realpath(join(folder, name))]).catch(() => [])
  if (!parent || !path) return undefined
  const rel = relative(parent, path)
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return undefined
  return path
}

function keyOf(entry: Entry): string {
  return JSON.stringify(TOOL_ERROR_CODES.has(entry.code)
    ? [entry.operation, entry.code, entry.target.tool ?? null, entry.target.account ?? null]
    : [entry.operation, entry.code])
}

async function failedRuns(root: string, scope: string): Promise<Entry[]> {
  const assets = join(root, 'assets')
  const sketches = join(root, 'mannequin', 'sketches')
  const values = join(root, 'value-requests')
  const [assetIds, sketchIds, requestIds] = await Promise.all([dirs(assets), dirs(sketches), dirs(values)])
  const parents: { folder: string; kind: string; assetId?: string }[] = [
    ...assetIds.map((id) => ({ folder: join(assets, id), kind: 'asset', assetId: id })),
    ...sketchIds.map((id) => ({ folder: join(sketches, id), kind: 'body-sketch' })),
    ...requestIds.map((id) => ({ folder: join(values, id), kind: 'value-request' }))
  ]
  const all: Entry[] = []
  for (const parent of parents) {
    const runs = join(parent.folder, 'runs')
    const ids = await dirs(runs)
    if (!ids.length) continue
    const meta = parent.assetId ? await json(join(parent.folder, 'meta.json')) : {}
    for (const id of ids) {
      const folder = await contained(root, relative(root, join(runs, id)))
      if (!folder) continue
      const { view } = await json(join(folder, 'run.json'))
      const run = record(view)
      const failure = record(run.failure)
      const at = string(run.endedAt) ?? string(run.startedAt) ?? string(run.queuedAt)
      if (!safe(id) || run.runId !== id || run.state !== 'failed' || run.cancelReason || !at || !string(failure.reason)) continue
      const task = record(run.task)
      const runTarget = record(run.target)
      const worker = record(run.worker)
      const choice = record(failure.ai ?? worker.choice)
      const tool = worker.type === 'cli' ? string(choice.tool) : undefined
      const account = tool ? string(choice.account) : undefined
      const raw = [failure.reason, failure.detail].filter((part) => typeof part === 'string' && part).join('\n')
      const explicit = knownErrorCode(failure.code)
      const legacy = legacyErrorCode(raw, tool)
      const code = explicit === 'unknown' && legacy === 'painted-size' ? legacy
        : explicit ?? (failure.kind === 'pose-refused' ? 'pose-refused' : legacy)
      const stageId = parent.assetId ? safe(runTarget.stageId) : undefined
      const assetId = safe(parent.assetId ?? record(runTarget.valueRequest).assetId)
      const stageName = string(worker.name) ?? ({ '01-design': '디자인', '02-pixel': '픽셀', '03-clean': '정리', '05-joints': '관절', '06-parts': '부위' } as Record<string, string>)[stageId ?? '']
      const input = record(Array.isArray(run.inputs) ? run.inputs[0] : undefined)
      const operation = ['run', string(meta.kind) ?? parent.kind, stageId, string(task.kind), string(record(task.redo).kind), string(record(task.rig).job)].filter(Boolean).join(':')
      all.push({
        id, at, operation, operationLabel: stageName ?? (parent.kind === 'body-sketch' ? '몸 그림' : parent.kind === 'value-request' ? '값 후보' : '실행'),
        code, raw: redactError(raw), scope, work: await contained(folder, 'work'), legacy: !explicit,
        retry: worker.type === 'cli' && typeof runTarget.root === 'string' && resolve(runTarget.root) === root,
        target: {
          assetId, assetName: string(meta.name), stageId, stageName, runId: id, runNumber: number(run.number),
          tool, account, inputStageId: safe(input.stageId), inputVersion: number(input.version)
        },
        location: assetId ? { place: { assetId, stageId: stageId ?? null } } : undefined
      })
    }
  }
  return all
}

export function createErrorStore(appData: string, locateLegacy?: LegacyLocation) {
  const folder = join(appData, 'errors')
  const libraryIds = new Map<string, string>()
  const locations = new Map<string, Promise<ErrorPicture | undefined>>()

  async function scopeFor(value: string | null): Promise<Scope> {
    if (typeof value !== 'string' || !isAbsolute(value)) return { root: null, id: APP_SCOPE }
    const root = resolve(value)
    const libraryId = string((await json(join(root, 'library.json'))).libraryId)
    if (libraryId) libraryIds.set(root, hash(libraryId))
    const id = libraryIds.get(root)
    return id ? { root, id } : { root: null, id: APP_SCOPE }
  }

  const fallback = (id: string): string => join(folder, 'occurrences', id)
  const marker = (item: Entry): string => join(folder, 'acknowledged', item.scope, hash(item.id) + '.json')

  async function recordAttempt(root: string | null, attempt: ErrorAttempt): Promise<void> {
    const scope = await scopeFor(root)
    const id = safe(attempt.id) ?? randomUUID()
    const { operation, operationLabel, code, target = {}, location, picturePng } = attempt
    const asset = safe(target.assetId)
    const assetName = scope.root && asset && !target.assetName ? string((await json(join(scope.root, 'assets', asset, 'meta.json'))).name) : undefined
    const entry: Stored = {
      id, operation, operationLabel, code, target: { ...target, ...(assetName && { assetName }) }, location,
      raw: redactError(attempt.raw), at: new Date().toISOString(),
      ...(picturePng && picturePng.byteLength <= MAX_PNG && { png: Buffer.from(picturePng).toString('base64') })
    }
    if (scope.root) {
      try {
        const journalPath = join(scope.root, '.aixel-errors')
        const existing = await realpath(journalPath).catch(() => null)
        if (existing && existing !== join(await realpath(scope.root), '.aixel-errors')) throw new Error('오류 기록 폴더가 라이브러리 밖에 있습니다.')
        await writeJsonAtomic(join(journalPath, id + '.json'), entry)
        return
      } catch {
        // A write failure can itself be what is being recorded.
      }
    }
    await writeJsonAtomic(join(fallback(scope.id), id + '.json'), entry)
  }

  async function journal(path: string, scope: string): Promise<Entry[]> {
    const rows: Entry[] = []
    for (const file of await files(path)) {
      if (!file.isFile() || !file.name.endsWith('.json')) continue
      const stored = await json(join(path, file.name))
      const id = safe(stored.id)
      const at = string(stored.at), operation = string(stored.operation), operationLabel = string(stored.operationLabel)
      const code = knownErrorCode(stored.code)
      if (!id || file.name !== id + '.json' || !at || !operation || !operationLabel || !code) continue
      rows.push({
        id, at, operation, operationLabel, code, scope,
        raw: redactError(string(stored.raw) ?? ''),
        target: record(stored.target) as ErrorTarget,
        location: stored.location as ErrorLocation | undefined,
        png: string(stored.png)
      })
    }
    return rows
  }

  async function entries(root: string | null): Promise<Entry[]> {
    const scope = await scopeFor(root)
    const app = journal(fallback(APP_SCOPE), APP_SCOPE)
    const scoped = scope.root ? await Promise.all([
      journal(fallback(scope.id), scope.id),
      contained(scope.root, '.aixel-errors').then((path) => path ? journal(path, scope.id) : []),
      failedRuns(scope.root, scope.id)
    ]) : []
    const unique = new Map((await app).map((row) => [row.id, row]))
    for (const row of scoped.flat()) unique.set(row.id, row)
    return [...unique.values()].sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id))
  }

  async function summary(item: Entry): Promise<ErrorOccurrenceSummary> {
    const unread = !(await stat(marker(item)).then((file) => file.isFile(), () => false))
    return { id: item.id, groupKey: keyOf(item), at: item.at, unread, operationLabel: item.operationLabel, target: item.target }
  }

  const pixelFailures = new Set<ErrorCode>(['grid-mixed', 'grid-size', 'frame-mismatch', 'face-empty', 'empty-painted'])

  async function runPicture(item: Entry): Promise<ErrorPicture | undefined> {
    const work = item.work
    if (!work) return undefined
    const savedPath = await contained(work, 'failure.json')
    const diagnostic = savedPath ? await json(savedPath) : {}
    const saved = picture(diagnostic.picture)
    if (saved && diagnostic.code === item.code) return saved
    if (!item.legacy || !locateLegacy || !pixelFailures.has(item.code)) return undefined
    const previous = locations.get(work)
    if (previous) return previous
    const next = (async () => {
      if (!(await contained(work, 'input.png')) || !(await contained(work, 'input.json'))) return undefined
      const result = record(await locateLegacy(work).catch(() => null))
      const code = knownErrorCode(result.code)
      if (!code || !pixelFailures.has(code)) return undefined
      const found = picture(result.picture)
      if (!found || code === item.code) return found
      return { ...found, recheckedLabel: causeWords(code, false, false).label }
    })()
    if (locations.size >= 128) locations.delete(locations.keys().next().value!)
    locations.set(work, next)
    if (!(await next)) locations.delete(work)
    return next
  }

  async function getPicture(item: Entry): Promise<ErrorPicture | undefined> {
    return item.work ? runPicture(item) : picture(item.location?.picture)
  }

  return {
    record: recordAttempt,
    async list(root: string | null): Promise<{ unread: number; groups: ErrorGroup[] }> {
      const groups = new Map<string, ErrorGroup>()
      for (const item of await entries(root)) {
        const row = await summary(item)
        const group = groups.get(row.groupKey) ?? {
          key: row.groupKey, operation: item.operation, code: item.code, label: causeWords(item.code, false, false).label,
          latestAt: item.at, count: 0, unread: 0
        }
        group.count++
        if (row.unread) group.unread++
        groups.set(row.groupKey, group)
      }
      const rows = [...groups.values()]
      return { unread: rows.filter((group) => group.unread > 0).length, groups: rows }
    },
    async group(root: string | null, key: string): Promise<ErrorOccurrenceSummary[]> {
      return Promise.all((await entries(root)).filter((item) => keyOf(item) === key).map(summary))
    },
    async detail(root: string | null, id: string): Promise<ErrorOccurrence | null> {
      const item = (await entries(root)).find((row) => row.id === id)
      if (!item) return null
      const found = await getPicture(item)
      const location = found ? { ...item.location, picture: found } : item.location
      return { ...await summary(item), code: item.code, raw: item.raw, ...causeWords(item.code, !!location?.place, !!item.retry), location }
    },
    async crop(root: string | null, id: string): Promise<ErrorCrop | null> {
      const item = (await entries(root)).find((row) => row.id === id)
      if (!item) return null
      const source = await getPicture(item)
      if (!source) return null
      try {
        const path = item.work ? await contained(item.work, 'input.png') : undefined
        if (path && (await stat(path)).size > MAX_PNG) return null
        const png = path ? await readFile(path) : item.png && Buffer.from(item.png, 'base64')
        if (!png || png.length < 24 || png.length > MAX_PNG || png.readUInt32BE(16) * png.readUInt32BE(20) > 24_000_000) return null
        const image = decodePng(png)
        const { x, y, w, h } = source.bounds
        if (x + w > image.width || y + h > image.height) return null
        const crop = blankImage(w, h)
        for (let row = 0; row < h; row++) {
          const index = ((y + row) * image.width + x) * 4
          crop.data.set(image.data.subarray(index, index + w * 4), row * w * 4)
        }
        return {
          ...source, png: `data:image/png;base64,${encodePng(crop).toString('base64')}`,
          cells: source.cells.map((point) => ({ x: point.x - x, y: point.y - y }))
        }
      } catch {
        return null
      }
    },
    async acknowledge(root: string | null, ids: string[]): Promise<void> {
      if (!Array.isArray(ids)) return
      const selected = new Set(ids)
      await Promise.all((await entries(root)).filter((row) => selected.has(row.id)).map((row) => writeJsonAtomic(marker(row), { id: row.id })))
    }
  }
}
