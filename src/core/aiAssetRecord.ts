import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { EFFECT_FINISH_STAGE, KIND_STAGE_LABELS } from '../shared/kinds'
import { EFFECT_VALUES_METHOD, EFFECT_VALUES_STAGE } from '../shared/effects/editor'
import { RIG_STAGE_LABELS } from '../shared/rig'
import { TILE_KIND_STAGE_LABELS } from '../shared/tileKinds'
import { RUN_TOOLS } from '../shared/runs'
import type { AiAssetRecord, AiStageRecord } from '../shared/aiAssetRecord'
import { edition, json, plain, readInstalledAiAssets, readJsonValue, record, uuid, word, type InstalledSource } from './aiAssetInventory'
import { libraryPaths } from './library'
import { buildsCuts } from './edits'

const stageNames: Record<string, string> = {
  '01-design': '시안', '01-ui': 'UI 그림', '02-pixel': '픽셀 그림', '03-clean': '정리', '04-touch': '손질',
  mannequin: '모형', [EFFECT_VALUES_STAGE]: '값 맞추기',
  ...KIND_STAGE_LABELS, ...RIG_STAGE_LABELS, ...TILE_KIND_STAGE_LABELS
}

interface Pin { stageId: string; version: number; documentHash?: string }
const pins = (value: unknown): Pin[] => Array.isArray(value) ? value.flatMap((entry: unknown) => {
  const pin = record(entry)
  if (!plain(pin?.stageId) || !edition(pin.version)) return []
  return [{ stageId: pin.stageId, version: pin.version, ...(typeof pin.documentHash === 'string' && { documentHash: pin.documentHash }) }]
}) : []

const stageRoot = (asset: string, configuration: number) =>
  join(configuration === 1 ? asset : join(asset, 'rig-configurations', String(configuration)), 'stages')

const validRunId = (value: unknown): value is string => typeof value === 'string' && /^[0-9]{14}-[a-f0-9]{8}$/i.test(value)
const date = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null

async function folderNames(path: string) {
  try {
    return await readdir(path)
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) return []
    throw error
  }
}

async function sentPins(asset: string, game: string, version: number) {
  const targeted = plain(game) ? await json(join(asset, 'sent-to-games', game, `v${version}.json`)) : undefined
  const archived = !targeted ? await json(join(asset, 'sent-bundles', String(version), 'history.json')) : undefined
  const entry = targeted ?? (!archived?.targetProfile ? archived : undefined)
  if (entry?.exportVersion === version) {
    return { configuration: edition(entry.rigConfiguration) ? entry.rigConfiguration : 1, stages: pins(entry.stages) }
  }
  // Older untargeted sends leave one mark beside each exact stage version.
  const root = stageRoot(asset, 1)
  const stages: Pin[] = []
  for (const stageId of (await folderNames(root)).filter(plain)) {
    const dir = join(root, stageId, 'exported')
    for (const file of (await folderNames(dir)).filter(name => /^v[1-9]\d*\.json$/.test(name))) {
      if ((await json(join(dir, file)))?.exportVersion === version) stages.push({ stageId, version: Number(file.slice(1, -5)) })
    }
  }
  return { configuration: 1, stages }
}

interface VersionRecord {
  asset: string
  configuration: number
  pin: Pin
  dir: string
  value: Record<string, unknown>
}

async function readVersion(asset: string, configuration: number, pin: Pin): Promise<VersionRecord | null> {
  const dir = join(stageRoot(asset, configuration), pin.stageId)
  const value = await json(join(dir, 'versions', `v${pin.version}.json`))
  if (!value || value.version !== pin.version || value.stageId !== pin.stageId ||
      pin.documentHash !== undefined && pin.documentHash !== value.documentHash) return null
  return { asset, configuration, pin, dir, value }
}

async function installedVersions(library: string, asset: string, configuration: number, stages: Pin[]) {
  const seen = new Set<string>()
  const versions: VersionRecord[] = []
  async function visit(dir: string, config: number, pin: Pin) {
    const id = `${dir}/${config}/${pin.stageId}/${pin.version}`
    if (seen.has(id)) return
    const version = await readVersion(dir, config, pin)
    if (!version) return
    seen.add(id)
    for (const ref of Array.isArray(version.value.inputs) ? version.value.inputs : []) {
      const input = record(ref)
      if (!uuid(input?.assetId) || !plain(input.stageId) || !edition(input.version) || typeof input.hash !== 'string') continue
      // Shared references can contribute to a picture too. The hash, rather than their current draft, identifies them.
      const upstream = libraryPaths.asset(library, input.assetId)
      const inputPin = { stageId: input.stageId, version: input.version, documentHash: input.hash }
      const configurations = upstream === dir ? [config, 1] : [1, ...(await folderNames(join(upstream, 'rig-configurations'))).map(Number).filter(edition)]
      for (const n of new Set(configurations)) {
        if (!await readVersion(upstream, n, inputPin)) continue
        await visit(upstream, n, inputPin)
        break
      }
    }
    versions.push(version)
  }
  for (const pin of stages) await visit(asset, configuration, pin)
  return versions
}

/** An old version has no list of the applied edits. Follow only unambiguous hash links into its confirmed document. */
async function editEvidence(version: VersionRecord) {
  const committed = date(version.value.committedAt)
  if (!committed) return { humanEdited: null, runs: [] }
  const dir = join(version.dir, 'edits')
  const edits = await Promise.all((await folderNames(dir)).filter(file => uuid(file.slice(0, -5)) && file.endsWith('.json')).map(file => json(join(dir, file))))
  const byHash = new Map<string, Record<string, unknown>[]>()
  for (const edit of edits) {
    if (!edit || typeof edit.at !== 'string' || edit.at > committed || typeof edit.afterHash !== 'string' ||
        edit.beforeHash === edit.afterHash || !Array.isArray(edit.changes) || !edit.changes.length) continue
    byHash.set(edit.afterHash, [...byHash.get(edit.afterHash) ?? [], edit])
  }
  const runs: string[] = []
  let humanEdited = version.value.humanEdited === true ? true : version.value.humanEdited === false ? false : null
  let hash = version.value.documentHash
  while (typeof hash === 'string') {
    const matches = byHash.get(hash)
    if (matches?.length !== 1) break
    const [edit] = matches
    byHash.delete(hash)
    if (edit.author === 'human' && !buildsCuts({ author: 'human', builds: edit.builds === true ? true : undefined, reason: word(edit.reason) ?? '' })) humanEdited = true
    const run = word(edit.author)?.match(/^run:(.+)$/)?.[1]
    if (validRunId(run)) runs.unshift(run)
    hash = edit.beforeHash
  }
  return { humanEdited, runs }
}

async function runRecord(asset: string, id: string, stage: string) {
  const view = record((await json(join(asset, 'runs', id, 'run.json')))?.view)
  const target = record(view?.target)
  // Some old records lack a target, but the explicit run link and its own record still identify them.
  if (!view || view.runId !== id || target?.stageId && target.stageId !== stage) return null
  return view
}

async function stageRecords(version: VersionRecord): Promise<AiStageRecord[]> {
  const { stageId } = version.pin
  const motion = stageId.startsWith('motion-') ? await json(join(version.dir, 'motion.json')) : undefined
  const stage = word(record(motion?.request)?.name) ?? stageNames[stageId] ?? (motion ? '동작' : stageId)
  const { runs, humanEdited } = await editEvidence(version)
  const candidates = typeof version.value.candidateId === 'string' ? await readJsonValue(join(version.dir, 'candidates.json')) : undefined
  const candidate = Array.isArray(candidates)
    ? candidates.map(record).find(row => row?.id === version.value.candidateId) : undefined
  const ids = [version.value.runId, candidate?.runId, ...runs].filter(validRunId)
  const rows: AiStageRecord[] = []
  const seen = new Set<string>()
  for (const id of new Set(ids)) {
    const run = await runRecord(version.asset, id, stageId)
    const workers = [run]
    // The pixel reduction was a script, but old records can explicitly link the CLI run that drew the sheet.
    if (validRunId(run?.sheetRunId)) workers.unshift(await runRecord(version.asset, run.sheetRunId, stageId))
    for (const worker of workers) {
      const choice = record(record(worker?.worker)?.choice)
      const tool = word(choice?.tool)
      const runId = word(worker?.runId)
      if (!runId || seen.has(runId) || !RUN_TOOLS.some(value => value === tool)) continue
      seen.add(runId)
      rows.push({ stage, tool, model: word(choice?.model), date: date(worker?.endedAt) ?? date(worker?.startedAt), humanEdited })
    }
  }
  const recordedTool = RUN_TOOLS.find(value => value === candidate?.tool) ?? null
  return rows.length ? rows : [{
    stage, tool: recordedTool, model: null, date: date(candidate?.createdAt) ?? date(version.value.committedAt), humanEdited,
    ...(!recordedTool && !ids.length && version.value.aiUsed === false && { ai: false as const })
  }]
}

async function originalVersion(source: string, own: VersionRecord) {
  const pin = record(own.value.variantSource)
  if (edition(pin?.configuration) && edition(pin.version)) {
    return readVersion(source, pin.configuration, { stageId: own.pin.stageId, version: pin.version })
  }
  const configurations = [1, ...(await folderNames(join(source, 'rig-configurations'))).map(Number).filter(edition)]
  const matches: VersionRecord[] = []
  for (const config of new Set(configurations)) {
    const stage = join(stageRoot(source, config), own.pin.stageId, 'versions')
    for (const name of (await folderNames(stage)).filter(file => /^v[1-9]\d*\.json$/.test(file))) {
      const candidate = await readVersion(source, config, { stageId: own.pin.stageId, version: Number(name.slice(1, -5)) })
      if (candidate && date(candidate.value.committedAt) && candidate.value.committedAt === own.value.committedAt &&
          candidate.value.runId === own.value.runId && candidate.value.candidateId === own.value.candidateId) matches.push(candidate)
    }
  }
  // The variant keeps the original confirmation time and drawing-run ID when it copies a version.
  return matches.length === 1 ? matches[0] : null
}

async function copiedSource(source: string, own: VersionRecord) {
  const direct = await originalVersion(source, own)
  if (direct) return { version: direct, copied: true }
  // A version confirmed after a person edited the variant can still inherit its picture from an earlier copy.
  const versions = (await folderNames(join(own.dir, 'versions'))).flatMap(file =>
    /^v[1-9]\d*\.json$/.test(file) ? [Number(file.slice(1, -5))] : [])
  for (const n of versions.filter(n => n < own.pin.version).sort((a, b) => b - a)) {
    const previous = await readVersion(own.asset, own.configuration, { stageId: own.pin.stageId, version: n })
    const version = previous && await originalVersion(source, previous)
    if (version) return { version, copied: false }
  }
  return { version: null, copied: false }
}

async function provenance(library: string, game: string, source: InstalledSource): Promise<Pick<AiAssetRecord, 'stages' | 'original'>> {
  const asset = libraryPaths.asset(library, source.assetId)
  const meta = await json(join(asset, 'meta.json'))
  const { configuration, stages } = await sentPins(asset, game, source.exportVersion)
  const versions = await installedVersions(library, asset, configuration, stages)
  const variant = record(meta?.variantOf)
  if (!uuid(variant?.assetId) || variant.assetId === source.assetId) {
    return { stages: (await Promise.all(versions.map(stageRecords))).flat(), original: null }
  }
  const originalDir = libraryPaths.asset(library, variant.assetId)
  const [original, sidecar] = await Promise.all([json(join(originalDir, 'meta.json')), json(join(asset, 'color-variant.json'))])
  const links = await Promise.all(versions.map(async row => ({
    row, ...(row.asset === asset ? await copiedSource(originalDir, row) : { version: null, copied: false })
  })))
  const exact = links.flatMap(({ version }) => version ?? [])
  // The effect variant starts as a calculated value effect with a pinned original effect version.
  const effect = meta?.kind === 'effect'
  if (effect && edition(variant.version)) {
    const stageId = original?.method === EFFECT_VALUES_METHOD ? EFFECT_VALUES_STAGE : EFFECT_FINISH_STAGE
    const version = await readVersion(originalDir, 1, { stageId, version: variant.version })
    if (version) exact.push(version)
  }
  const own = (await Promise.all(links.filter(link => !link.copied).map(({ row }) => stageRecords(row)))).flat()
  const recoloredAt = links.flatMap(({ row }) => date(record(row.value.variantSource)?.recoloredAt) ?? []).sort().at(-1) ??
    (effect ? date(meta?.createdAt) : null)
  const records: AiStageRecord[] = [
    { stage: '색만 바꿈', ai: false, tool: null, model: null, date: recoloredAt, humanEdited: false },
    ...own.filter(row => row.tool || row.humanEdited || !effect)
  ]
  const originalRecords = new Map<string, VersionRecord>()
  for (const row of exact) {
    for (const linked of await installedVersions(library, row.asset, row.configuration, [row.pin])) {
      originalRecords.set(`${linked.dir}/${linked.pin.version}`, linked)
    }
  }
  return { stages: records, original: {
    name: word(original?.name) ?? word(sidecar?.sourceName) ?? variant.assetId,
    stages: (await Promise.all(Array.from(originalRecords.values(), stageRecords))).flat()
  } }
}

export async function readAiAssetRecords(library: string, game: { id: string; path: string; library?: string }): Promise<AiAssetRecord[]> {
  const [assets, libraries] = await Promise.all([
    readInstalledAiAssets(game.path),
    Promise.all([...new Set([library, game.library ?? library])].map(async path =>
      [path, (await json(libraryPaths.info(path)))?.libraryId] as const))
  ])
  return Promise.all(assets.map(async ({ source, ...asset }) => {
    const linked = source && libraries.find(([, id]) => id === source.libraryId)
    const missing = { stages: [], original: null }
    return { ...asset, ...(linked && source ? await provenance(linked[0], game.id, source) : missing) }
  }))
}
