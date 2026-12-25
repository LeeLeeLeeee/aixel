import { join } from 'node:path'
import { applyVariantColors } from '../shared/colorVariant'
import { asArray, asRecord } from '../shared/json'
import { TRAIL_PARTS, TRAIL_STAGE, trailFile, type TrailDoc, type TrailPartId } from '../shared/trail'
import { assetPaths, configurationRoot, rigConfigurationNumber, type AssetHandle } from './asset'
import type { ColorVariantRecord } from './colorVariantFiles'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { hashJson } from './hash'
import { decodePng, encodePng } from './png'
import { StageStore } from './stage'
import { latestTrail, parseTrailDoc } from './trail'

const UNDO_STEPS = 60
const trailFolder = (asset: AssetHandle) => assetPaths.stage(configurationRoot(asset), TRAIL_STAGE)

async function readTrailWork(asset: AssetHandle) {
  const path = join(trailFolder(asset), 'work.json')
  return await exists(path) ? asRecord(await readJson(path), 'work.json') : null
}

const trailVersions = (asset: AssetHandle) => new StageStore(asset, TRAIL_STAGE).listVersions()

/**
 * The snake, or the legs, are kept beside the stages in their own format: its confirmed versions and its work go to the variant with the
 * part pictures recolored. `versionOf` names the variant's version of a confirmed stage picture of the source.
 */
export async function copyTrail(source: AssetHandle, variant: AssetHandle, edits: Pick<ColorVariantRecord, 'colors' | 'kept'>, {
  current, versionOf, recoloredAt
}: { current?: AssetHandle; versionOf: (stageId: string, version: number) => number | undefined; recoloredAt: string }): Promise<void> {
  const [numbers, work, latest] = await Promise.all([trailVersions(source), readTrailWork(source), latestTrail(source)])
  const draft = work && parseTrailDoc(work.document)
  if (!numbers.length && !Object.keys(draft?.parts ?? {}).length) return

  /** Pictures the parts came from, wherever the document names them. */
  const remap = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(remap)
    if (value === null || typeof value !== 'object') return value
    const mapped = Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, remap(entry)]))
    if (typeof mapped.stageId !== 'string' || typeof mapped.version !== 'number') return mapped
    return { ...mapped, version: versionOf(mapped.stageId, mapped.version) ?? mapped.version }
  }
  const recolored = async (doc: TrailDoc): Promise<TrailDoc> => {
    const parts: TrailDoc['parts'] = {}
    for (const id of TRAIL_PARTS) {
      const part = doc.parts[id]
      if (part) parts[id] = { ...part, image: await picture(id, part.image) }
    }
    return parseTrailDoc(remap({ ...doc, parts }))
  }
  const picture = async (id: TrailPartId, ref: { hash: string; ext: string }) => {
    const image = decodePng(await variant.blobs.get(ref))
    // The kept cells were picked on the newest confirmed picture.
    const kept = latest?.document.parts[id]?.image.hash === ref.hash ? edits.kept[trailFile(id)] : undefined
    const before = Buffer.from(image.data)
    applyVariantColors(image.data, edits.colors, new Set(kept))
    return before.equals(image.data) ? ref : variant.blobs.put(encodePng(image), 'png')
  }

  const offset = current ? (await trailVersions(current)).at(-1) ?? 0 : 0
  for (const number of numbers) {
    const raw = asRecord(await readJson(join(trailFolder(source), 'versions', `v${number}.json`)), `이동 방식 ${number}판`)
    const document = await recolored(parseTrailDoc(raw.document))
    await writeJsonAtomic(join(trailFolder(variant), 'versions', `v${offset + number}.json`), {
      ...raw, version: offset + number, documentHash: hashJson(document), inputs: remap(raw.inputs), document,
      variantSource: { configuration: rigConfigurationNumber(source.meta), version: number, recoloredAt }
    })
  }
  if (!work || !draft) return
  // What a person did to the variant's own snake stays one undo away.
  const own = current && rigConfigurationNumber(current.meta) === rigConfigurationNumber(variant.meta) ? await readTrailWork(current) : null
  await writeJsonAtomic(join(trailFolder(variant), 'work.json'), {
    ...work, document: await recolored(draft), done: own ? [...asArray(own.done, 'work.json done'), own.document].slice(-UNDO_STEPS) : [], undone: []
  })
}
