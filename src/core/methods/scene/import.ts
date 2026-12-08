import { open } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import {
  SCENE_DIRECTIONS, SCENE_METHOD, SCENE_STAGES,
  type SceneCamera, type SceneDirectionId, type SceneDocument, type SceneTake, type SceneView
} from '../../../shared/scene'
import { createAsset, type AssetHandle } from '../../asset'
import type { BlobStore } from '../../blobs'
import { readProfile, type Library } from '../../library'
import { documentHash, StageStore } from '../../stage'
import { sceneModelChange } from './changes'
import { parseSceneDocument } from './document'
import { inspectGlb, MAX_GLB_BYTES, type SceneModelInfo } from './glb'

export interface SceneImportRequest {
  file: string
  name: string
  profileId?: string
}

const AZIMUTH: Record<SceneDirectionId, number> = {
  e: 0, se: 45, s: 90, sw: 135, w: 180, nw: 225, n: 270, ne: 315, single: 0
}
const ELEVATION: Record<SceneView, number> = { 'top-down': 50, quarter: 30, side: 0 }

export function sceneCameraPreset(view: SceneView, eightDirections = false): SceneCamera {
  const directions = SCENE_DIRECTIONS[view].slice(0, eightDirections ? 8 : 4)
  return {
    view, baseDirection: directions[0],
    directions: directions.map((id) => ({ id, azimuthDeg: AZIMUTH[id], elevationDeg: ELEVATION[view] })),
    target: { x: 0, y: 0.5, z: 0 },
    projection: { kind: 'orthographic', span: 2 }
  }
}

function openScene(info: SceneModelInfo, index: number): void {
  if (!info.scenes[index]?.triangles) throw new Error(`장면 ${index + 1}에 그릴 삼각형 메시가 없습니다.`)
}

export async function inspectSceneModel(doc: SceneDocument, blobs: BlobStore): Promise<SceneModelInfo> {
  try {
    const info = inspectGlb(await blobs.get(doc.model.blob))
    openScene(info, doc.model.sceneIndex)
    return info
  } catch (error) {
    throw new Error(`모델 GLB를 열 수 없습니다. ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function readGlbFile(file: string): Promise<Buffer> {
  if (extname(file).toLowerCase() !== '.glb') throw new Error('확장자가 .glb인 파일을 골라 주세요.')
  const handle = await open(file, 'r')
  try {
    const stats = await handle.stat()
    if (!stats.isFile()) throw new Error('폴더 대신 GLB 파일을 골라 주세요.')
    if (stats.size > MAX_GLB_BYTES) throw new Error('GLB 크기는 64 MiB까지입니다.')
    const bytes = Buffer.allocUnsafe(stats.size + 1)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset !== stats.size) throw new Error('읽는 사이 GLB 파일 길이가 바뀌었습니다.')
    return bytes.subarray(0, offset)
  } finally {
    await handle.close()
  }
}

async function readSceneSource(file: string) {
  try {
    const bytes = await readGlbFile(file)
    const info = inspectGlb(bytes, { decodeTextures: true })
    openScene(info, info.defaultScene)
    return { bytes, info }
  } catch (error) {
    throw new Error(`「${basename(file)}」 가져오기 실패. ${error instanceof Error ? error.message : String(error)}`)
  }
}

export function defaultStill(): SceneTake {
  return { id: 'still', kind: 'still', clip: null, frames: [{ takenAtMs: null, durationMs: 100 }], loop: false }
}

export async function replaceSceneModel(asset: AssetHandle, { file, baseHash }: { file: string; baseHash: string }) {
  if (asset.meta.method !== SCENE_METHOD) throw new Error('3D 에셋의 01 모델을 열어 주세요.')
  const { bytes, info } = await readSceneSource(file)
  const stage = new StageStore<SceneDocument>(asset, SCENE_STAGES.model)
  const removedMaterials: number[] = []
  const removedTakes: string[] = []
  const result = await stage.saveEdit({
    author: 'human', baseHash, reason: 'GLB 바꿈',
    async prepare({ document }) {
      const { hash } = await asset.blobs.put(bytes, 'glb')
      if (hash === document.model.blob.hash) return []
      removedMaterials.push(...document.materials.map(({ materialIndex }) => materialIndex))
      removedTakes.push(...document.takes.filter(({ clip }) => clip).map(({ id }) => id))
      const takes = document.takes.filter(({ clip }) => !clip)
      return [sceneModelChange(document, {
        model: { ...document.model, blob: { hash, ext: 'glb' }, sceneIndex: info.defaultScene },
        materials: [], takes: takes.length ? takes : [defaultStill()]
      })]
    }
  })
  return { documentHash: result ? documentHash(result.document) : baseHash, removedMaterials, removedTakes }
}

export async function importScene(lib: Library, { file, name, profileId }: SceneImportRequest): Promise<AssetHandle> {
  if (!name.trim()) throw new Error('새 3D 캐릭터의 이름을 적어 주세요.')
  if (profileId !== undefined && !/^[\w-]+$/.test(profileId)) throw new Error('게임 프로필을 다시 골라 주세요.')
  const profile = profileId ? await readProfile(lib, profileId) : null
  const view = profile?.camera ?? (profile?.view === 'side' ? 'side' : 'top-down')
  const { bytes, info } = await readSceneSource(file)
  return createAsset(lib, {
    kind: 'character', method: SCENE_METHOD, name: name.trim(),
    ...(profile && { profile: { gameId: profile.gameId, version: profile.version } })
  }, async (asset) => {
    const stored = await asset.blobs.put(bytes, 'glb')
    const doc = parseSceneDocument({
      schemaVersion: 1,
      model: {
        blob: { hash: stored.hash, ext: 'glb' }, sceneIndex: info.defaultScene, scale: 1,
        rotation: { x: 0, y: 0, z: 0 }, ground: { x: 0, y: 0, z: 0 }
      },
      materials: [],
      lighting: { key: { azimuthDeg: 35, elevationDeg: 55, color: '#ffffff', intensity: 2 }, ambientIntensity: 0.7 },
      camera: sceneCameraPreset(view),
      renderSettings: {
        canvas: { width: 128, height: 128 }, margin: { top: 4, right: 4, bottom: 4, left: 4 },
        anchor: { x: 64, y: 100 }, outline: false, toon: false
      },
      takes: [defaultStill()],
      render: null
    })
    await new StageStore<SceneDocument>(asset, SCENE_STAGES.model).createDraft(doc, 'tool:import-glb')
  })
}
