import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SceneDocument, SceneRender } from '../../../shared/scene'
import { isBlobRef, type BlobStore } from '../../blobs'
import { writeJsonAtomic } from '../../fsx'
import { hashJson } from '../../hash'
import { asRecord } from '../../../shared/json'
import { readScenePng } from './checks'
import { parseSceneRenderContext, parseSceneRendererId, sceneSettingsHash } from './document'
import { sceneRendererId } from './renderer'

type ScenePreviewEnvironment = Pick<SceneRender, 'renderer' | 'context'>
let observed: ScenePreviewEnvironment | undefined

function previewPath(doc: SceneDocument, blobs: BlobStore): string {
  return join(blobs.dir, 'scene-previews', `${sceneSettingsHash(doc)}.json`)
}

/**
 * The WebGL environment the app last drew a preview with. An app that has not drawn yet in this process reads it, so
 * stored previews stay readable after a restart; the first draw replaces it with what this machine reports.
 */
function environmentPath(blobs: BlobStore): string {
  return join(blobs.dir, 'scene-previews', 'environment.json')
}

async function lastEnvironment(blobs: BlobStore): Promise<ScenePreviewEnvironment | undefined> {
  try {
    const row = asRecord(JSON.parse(await readFile(environmentPath(blobs), 'utf8')), '3D 미리보기 환경')
    return { renderer: parseSceneRendererId(row.renderer), context: parseSceneRenderContext(row.context) }
  } catch {
    return undefined
  }
}

/** Cache only, independent of the work copy and its versions. Returns the PNG blob hash. */
export async function writeScenePreview(doc: SceneDocument, blobs: BlobStore, png: Uint8Array, environment: ScenePreviewEnvironment): Promise<string> {
  readScenePng(png, doc.renderSettings.canvas)
  const renderer = parseSceneRendererId(environment.renderer)
  const context = parseSceneRenderContext(environment.context)
  const ref = await blobs.put(png, 'png')
  await writeJsonAtomic(previewPath(doc, blobs), { ref, renderer, context })
  observed = { renderer, context }
  await writeJsonAtomic(environmentPath(blobs), observed)
  return ref.hash
}

export async function readScenePreview(doc: SceneDocument, blobs: BlobStore): Promise<Buffer | null> {
  try {
    const row = asRecord(JSON.parse(await readFile(previewPath(doc, blobs), 'utf8')), '3D 미리보기')
    const renderer = parseSceneRendererId(row.renderer)
    const context = parseSceneRenderContext(row.context)
    const active = sceneRendererId()
    // The app learns the actual WebGL context when it first draws; until then it trusts the last one it drew with.
    // A renderer-free CLI can read stored pictures.
    const known = active ? observed ?? await lastEnvironment(blobs) : undefined
    if (active && (hashJson(active) !== hashJson(renderer) ||
        !known || hashJson(known) !== hashJson({ renderer, context }))) return null
    return isBlobRef(row.ref) && row.ref.ext === 'png' ? await blobs.get(row.ref) : null
  } catch {
    return null
  }
}
