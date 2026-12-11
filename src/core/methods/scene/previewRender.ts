import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SceneCheck, SceneCutKey, SceneDocument } from '../../../shared/scene'
import type { AssetHandle } from '../../asset'
import { writeJsonAtomic } from '../../fsx'
import { sha256 } from '../../hash'
import { checkScenePng } from './checks'
import { parseSceneProjection, sceneSettingsHash } from './document'
import { readScenePreview, writeScenePreview } from './preview'
import { renderOne } from './runTools'

export interface ScenePreviewResult {
  /** The PNG blob hash in the core preview cache. */
  hash: string
  /** Margin, depth and anchor checks of the cut, as 04 would report them. Shown as notices before 04. */
  checks: SceneCheck[]
}

/** Beside the core cache: the projection a preview PNG was drawn with, so a cached picture keeps its checks. */
function factsPath(asset: AssetHandle, doc: SceneDocument): string {
  return join(asset.dir, 'scene-preview-checks', `${sceneSettingsHash(doc)}.json`)
}

async function cachedChecks(asset: AssetHandle, doc: SceneDocument, cut: SceneCutKey, png: Buffer): Promise<SceneCheck[] | null> {
  try {
    const facts = JSON.parse(await readFile(factsPath(asset, doc), 'utf8')) as { png?: unknown; projection?: unknown }
    if (facts.png !== sha256(png)) return null
    return checkScenePng(png, doc.renderSettings, cut, parseSceneProjection(facts.projection))
  } catch {
    return null
  }
}

/** The 01–03 preview: the base direction's first cut of the first still plan, drawn once per scene settings. */
export async function renderScenePreview(asset: AssetHandle, doc: SceneDocument, signal: AbortSignal): Promise<ScenePreviewResult> {
  const take = doc.takes.find(({ kind }) => kind === 'still')
  if (!take) throw new Error('조명과 카메라에서 정지 그림 계획을 먼저 만들어 주세요.')
  const cut = { direction: doc.camera.baseDirection, frame: 0 }
  const cached = await readScenePreview(doc, asset.blobs)
  const known = cached && await cachedChecks(asset, doc, cut, cached)
  if (cached && known) return { hash: sha256(cached), checks: known }
  const { png, checks, projection, renderer, context } = await renderOne(doc, take, cut, asset.blobs, signal)
  signal.throwIfAborted()
  const hash = await writeScenePreview(doc, asset.blobs, png, { renderer, context })
  await writeJsonAtomic(factsPath(asset, doc), { png: hash, projection })
  return { hash, checks }
}
