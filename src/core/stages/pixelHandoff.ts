import { configurationRoot } from '../asset'
import { join } from 'node:path'
import type { AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { hashJson } from '../hash'
import type { PixelDocument } from '../methods/pixel/document'
import { StageStore, type DraftFile, type InputRef } from '../stage'
import { DESIGN } from './character'
import { versionRef } from './state'

export interface PixelHandoff {
  design: InputRef
  document: PixelDocument
  before: DraftFile<PixelDocument> | null
  previous?: InputRef
}

export const PIXEL_HANDOFF_FILE = '.pixel-handoff.json'
const path = (asset: AssetHandle) => join(configurationRoot(asset), PIXEL_HANDOFF_FILE)

export async function readPixelHandoff(asset: AssetHandle): Promise<PixelHandoff | null> {
  if (!await exists(path(asset))) return null
  const handoff = await readJson(path(asset)) as PixelHandoff
  const latest = await new StageStore<PixelDocument>(asset, DESIGN).latestVersion()
  return latest && hashJson(versionRef(asset, latest)) === hashJson(handoff.design) ? handoff : null
}

export function savePixelHandoff(asset: AssetHandle, handoff: PixelHandoff): Promise<void> {
  return writeJsonAtomic(path(asset), handoff)
}

export const pixelDesign = (draft: DraftFile<PixelDocument> | null) => draft?.origin?.inputs.find(({ stageId }) => stageId === DESIGN)
export const usesHandoff = (source: DraftFile<PixelDocument> | null, handoff: PixelHandoff) =>
  hashJson(pixelDesign(source) ?? null) === hashJson(handoff.design)
