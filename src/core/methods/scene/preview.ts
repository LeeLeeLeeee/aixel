import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SceneDocument } from '../../../shared/scene'
import type { BlobStore } from '../../blobs'
import { writeFileAtomic } from '../../fsx'
import { decodePng } from '../../png'
import { sceneSettingsHash } from './document'

function previewPath(doc: SceneDocument, blobs: BlobStore): string {
  return join(blobs.dir, 'scene-previews', `${sceneSettingsHash(doc)}.txt`)
}

/** Cache only, independent of the work copy and its versions. Returns the PNG blob hash. */
export async function writeScenePreview(doc: SceneDocument, blobs: BlobStore, png: Uint8Array): Promise<string> {
  const bytes = Buffer.from(png)
  const { width, height } = doc.renderSettings.canvas
  if (bytes.length < 33 || bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a' || bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height) {
    throw new Error(`미리보기는 ${width}×${height}px PNG여야 합니다.`)
  }
  try {
    decodePng(bytes)
  } catch {
    throw new Error('미리보기 PNG를 읽을 수 없습니다.')
  }
  const ref = await blobs.put(bytes, 'png')
  await writeFileAtomic(previewPath(doc, blobs), `${ref.hash}\n`)
  return ref.hash
}

export async function readScenePreview(doc: SceneDocument, blobs: BlobStore): Promise<Buffer | null> {
  try {
    const hash = (await readFile(previewPath(doc, blobs), 'utf8')).trim()
    return /^[0-9a-f]{64}$/.test(hash) ? await blobs.get({ hash, ext: 'png' }) : null
  } catch {
    return null
  }
}
