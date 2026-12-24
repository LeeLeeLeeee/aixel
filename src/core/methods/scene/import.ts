import { open, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import {
  SCENE_DIRECTION_AZIMUTH, SCENE_DIRECTIONS, SCENE_METHOD, SCENE_STAGES,
  type SceneCamera, type SceneDirectionId, type SceneDocument, type SceneRenderSettings, type SceneTake, type SceneView
} from '../../../shared/scene'
import { assetViewpoint } from '../../../shared/mannequin'
import { createAsset, type AssetHandle } from '../../asset'
import type { BlobStore } from '../../blobs'
import { readProfile, type Library } from '../../library'
import { documentHash, StageStore } from '../../stage'
import { sceneModelChange } from './changes'
import { parseSceneDocument } from './document'
import type { PlannedAs } from '../../../shared/openRequest'
import { inspectGlb, MAX_GLB_BYTES, type SceneBounds, type SceneModelInfo } from './glb'

export interface SceneImportRequest {
  file: string
  name: string
  profileId?: string
  /** The view to open with. Without a choice, use the profile or top-down. */
  view?: SceneView
  eightDirections?: boolean
  baseDirection?: SceneDirectionId
  plannedAs?: PlannedAs
}

const AZIMUTH = SCENE_DIRECTION_AZIMUTH
const ELEVATION: Record<SceneView, number> = { 'top-down': 50, quarter: 30, side: 0 }

export function sceneCameraPreset(view: SceneView, eightDirections = false, base?: SceneDirectionId): SceneCamera {
  const directions = SCENE_DIRECTIONS[view].slice(0, eightDirections ? 8 : 4)
  if (base !== undefined && !directions.some((id) => id === base)) throw new Error(`기준 방향은 ${directions.join('/')} 중에서 골라 주세요.`)
  return {
    view, baseDirection: base ?? directions[0],
    directions: directions.map((id) => ({ id, azimuthDeg: AZIMUTH[id], elevationDeg: ELEVATION[view] })),
    target: { x: 0, y: 0.5, z: 0 },
    projection: { kind: 'orthographic', span: 2 }
  }
}

function fitSceneCamera(view: SceneView, bounds: SceneBounds | null, output: SceneRenderSettings, eightDirections = false, base?: SceneDirectionId) {
  const camera = sceneCameraPreset(view, eightDirections, base)
  const ground = { x: 0, y: 0, z: 0 }
  if (!bounds) return { scale: 1, ground, camera }
  const { min, max } = bounds
  const longest = Math.max(max.x - min.x, max.y - min.y, max.z - min.z)
  if (!longest) return { scale: 1, ground, camera }
  const scale = 1 / longest
  ground.x = (min.x + max.x) * scale / 2
  ground.y = min.y * scale
  ground.z = (min.z + max.z) * scale / 2
  camera.target = { ...ground, y: (min.y + max.y) * scale / 2 }

  // Orthographic rendering lands the ground at the output anchor. Fit both sides of that anchor.
  const { canvas, anchor, margin } = output
  const availableX = Math.min(anchor.x - margin.left, canvas.width - margin.right - anchor.x)
  const availableTop = anchor.y - margin.top
  const availableBottom = canvas.height - margin.bottom - anchor.y
  const halfX = (max.x - min.x) * scale / 2
  const halfZ = (max.z - min.z) * scale / 2
  const height = (max.y - min.y) * scale
  const span = Math.max(...sceneCameraPreset(view, true).directions.map(({ azimuthDeg, elevationDeg }) => {
    const azimuth = azimuthDeg * Math.PI / 180
    const elevation = elevationDeg * Math.PI / 180
    const right = Math.abs(Math.cos(azimuth)) * halfX + Math.abs(Math.sin(azimuth)) * halfZ
    const down = Math.sin(elevation) * (Math.abs(Math.sin(azimuth)) * halfX + Math.abs(Math.cos(azimuth)) * halfZ)
    const up = down + Math.cos(elevation) * height
    return canvas.height * Math.max(right / availableX, up / availableTop, down / availableBottom)
  }))
  camera.projection = { kind: 'orthographic', span: span * 1.12 }
  return { scale, ground, camera }
}

function openScene(info: SceneModelInfo, index: number): void {
  if (!info.scenes[index]?.triangles) throw new Error(`장면 ${index + 1}에 그릴 삼각형 메시가 없습니다.`)
}

const modelInfoCache = new Map<string, { stamp: string; info: Promise<SceneModelInfo> }>()

export async function inspectSceneModel(doc: SceneDocument, blobs: BlobStore): Promise<SceneModelInfo> {
  const ref = doc.model.blob
  const file = blobs.path(ref)
  try {
    const fileStat = await stat(file, { bigint: true })
    const stamp = `${fileStat.ino}/${fileStat.size}/${fileStat.mtimeNs}/${fileStat.ctimeNs}`
    let entry = modelInfoCache.get(file)
    if (entry?.stamp !== stamp) {
      const info = blobs.get(ref).then((bytes) => inspectGlb(bytes))
      entry = { stamp, info }
      modelInfoCache.set(file, entry)
      info.catch(() => { if (modelInfoCache.get(file)?.info === info) modelInfoCache.delete(file) })
      if (modelInfoCache.size > 32) modelInfoCache.delete(modelInfoCache.keys().next().value!)
    }
    const info = await entry.info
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
  if (asset.meta.method !== SCENE_METHOD) throw new Error('3D 에셋의 모델을 열어 주세요.')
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

export async function importScene(lib: Library, { file, name, profileId, view: chosenView, eightDirections, baseDirection, plannedAs }: SceneImportRequest): Promise<AssetHandle> {
  if (!name.trim()) throw new Error('새 3D 캐릭터의 이름을 적어 주세요.')
  if (profileId !== undefined && !/^[\w-]+$/.test(profileId)) throw new Error('게임 프로필을 다시 골라 주세요.')
  if (chosenView !== undefined && !Object.hasOwn(SCENE_DIRECTIONS, chosenView)) throw new Error('시점은 탑다운, 쿼터뷰, 옆모습 중에서 골라 주세요.')
  const profile = profileId ? await readProfile(lib, profileId) : null
  const view = chosenView ?? (profile ? assetViewpoint(profile) : 'top-down')
  const eight = eightDirections === true && view !== 'side'
  const base = baseDirection && SCENE_DIRECTIONS[view].slice(0, eight ? 8 : 4).some((id) => id === baseDirection) ? baseDirection : undefined
  const { bytes, info } = await readSceneSource(file)
  return createAsset(lib, {
    kind: 'character', method: SCENE_METHOD, name: name.trim(), viewpoint: view, plannedAs,
    ...(profile && { profile: { gameId: profile.gameId, version: profile.version } })
  }, async (asset) => {
    const stored = await asset.blobs.put(bytes, 'glb')
    const renderSettings = {
      canvas: { width: 128, height: 128 }, margin: { top: 4, right: 4, bottom: 4, left: 4 },
      anchor: { x: 64, y: 100 }, outline: false, toon: false
    }
    const { scale, ground, camera } = fitSceneCamera(view, info.scenes[info.defaultScene].bounds, renderSettings, eight, base)
    const doc = parseSceneDocument({
      schemaVersion: 1,
      model: {
        blob: { hash: stored.hash, ext: 'glb' }, sceneIndex: info.defaultScene, scale,
        rotation: { x: 0, y: 0, z: 0 }, ground
      },
      materials: [],
      lighting: { key: { azimuthDeg: 35, elevationDeg: 55, color: '#ffffff', intensity: 2 }, ambientIntensity: 0.7 },
      camera,
      renderSettings,
      takes: [defaultStill()],
      render: null
    })
    await new StageStore<SceneDocument>(asset, SCENE_STAGES.model).createDraft(doc, 'tool:import-glb')
  })
}
