import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AssetHandle } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { encodePng, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, confirmStage, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import type { StageTarget } from '../../src/shared/stages'

export function opaqueColor(data: Rgba['data'], offset: number): string {
  return `#${[0, 1, 2].map((c) => data[offset + c].toString(16).padStart(2, '0')).join('')}`
}

export function colorsOf(...pictures: Rgba[]): string[] {
  const colors = new Set<string>()
  for (const { data } of pictures) {
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) continue
      colors.add(opaqueColor(data, i))
    }
  }
  return [...colors]
}

export async function seedTouch(asset: AssetHandle, picture: Rgba, palette = colorsOf(picture)) {
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  const document = pixelDocument(picture.width, picture.height, palette, await asset.blobs.put(encodePng(picture), 'png'))
  await touch.createDraft(document, 'human', { inputs: [], startedFrom: null })
  await touch.commitVersion('human')
}

export async function confirmTestStage(target: StageTarget) {
  await confirmStage(target, (await openStage(target)).draft!.documentHash)
}

export async function confirmTestFit(asset: AssetHandle, fit: MannequinFit) {
  const target = { root: asset.lib.root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE }
  const model = new StageStore<PixelDocument>(asset, target.stageId)
  await openStage(target)
  const draft = await model.readDraft()
  const found = mannequinLayer(draft.document)!
  await model.saveEdit({ author: 'human', reason: '자세', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }] })
  await confirmTestStage(target)
  return found.layer.mannequin
}

export async function runTestRigStage(target: StageTarget, pythonPath: string | undefined, workerName: string, seenDraftHash: string | null = null) {
  const worker = { type: 'app', job: 'script', name: workerName } as const
  const prepared = await prepareStageRun({ target, worker, task: { kind: 'stage' }, seenDraftHash }, { pythonPath })
  const dir = await mkdtemp(join(tmpdir(), `aixel-test-${target.stageId}-`))
  try {
    await acceptPixelStage(prepared, await runPixelStage(prepared, dir, { pythonPath }), `r-${target.stageId}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
