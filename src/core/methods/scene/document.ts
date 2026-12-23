import type { PictureSet, PictureSetFrame } from '../../../shared/assetInputs'
import {
  SCENE_DIRECTIONS, SCENE_STAGES, type SceneCamera, type SceneClipRef, type SceneCutKey, type SceneDirectionId,
  type SceneDocument, type SceneFrame, type SceneLighting, type SceneMaterial, type SceneModel, type ScenePoint,
  type SceneProjection, type SceneRender, type SceneRenderContext, type SceneRendererId, type SceneRenderInputRef, type SceneRenderSettings,
  type SceneTake, type SceneVec3, type SceneView
} from '../../../shared/scene'
import { isBlobRef } from '../../blobs'
import { hashJson } from '../../hash'
import { asArray, asBool, asInt, asRecord, asString } from '../../../shared/json'

export const SCENE_MAX_FRAMES = 120
export const SCENE_MAX_RENDER_PIXELS = 64_000_000

export function sceneNumber(value: unknown, label: string, min = -Infinity, max = Infinity): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label}: 범위에 맞는 유한한 수를 입력해 주세요.`)
  }
  return value
}

function boundedInt(value: unknown, label: string, min: number, max: number): number {
  const number = asInt(value, label, min)
  if (number > max) throw new Error(`${label}: ${max}까지 입력할 수 있습니다.`)
  return number
}

export function parseSceneHash(value: unknown, label: string): string {
  const hash = asString(value, label)
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(`${label}: SHA-256 해시가 아닙니다.`)
  return hash
}

function sceneId(value: unknown, label: string): string {
  const id = asString(value, label)
  if (!/^[\w-]{1,128}$/.test(id)) throw new Error(`${label}: 영문, 숫자, 밑줄과 붙임표로 된 ID가 필요합니다.`)
  return id
}

function sceneView(value: unknown): SceneView {
  if (value === 'side' || value === 'top-down' || value === 'quarter') return value
  throw new Error('시점은 옆모습, 탑다운, 쿼터뷰 중에서 골라 주세요.')
}

export function parseSceneDirectionId(value: unknown): SceneDirectionId {
  if (value === 'single' || SCENE_DIRECTIONS['top-down'].some((id) => id === value)) return value as SceneDirectionId
  throw new Error(`모르는 방향입니다: ${String(value)}.`)
}

function point(value: unknown, label: string): ScenePoint {
  const row = asRecord(value, label)
  return { x: sceneNumber(row.x, `${label} x`), y: sceneNumber(row.y, `${label} y`) }
}

function vector(value: unknown, label: string): SceneVec3 {
  const row = asRecord(value, label)
  return { ...point(row, label), z: sceneNumber(row.z, `${label} z`) }
}

function blobRef<E extends 'glb' | 'png'>(value: unknown, ext: E, label: string): { hash: string; ext: E } {
  if (!isBlobRef(value) || value.ext !== ext) throw new Error(`${label}: ${ext.toUpperCase()} 블롭 참조가 아닙니다.`)
  return { hash: value.hash, ext }
}

function model(value: unknown): SceneModel {
  const row = asRecord(value, '모델')
  const scale = sceneNumber(row.scale, '모델 배율', 0)
  if (scale === 0) throw new Error('모델 배율은 0보다 커야 합니다.')
  return {
    blob: blobRef(row.blob, 'glb', '모델'), sceneIndex: asInt(row.sceneIndex, '장면 번호', 0), scale,
    rotation: vector(row.rotation, '모델 회전'), ground: vector(row.ground, '바닥 기준점')
  }
}

function material(value: unknown): SceneMaterial {
  const row = asRecord(value, '재질')
  const color = row.color === undefined ? undefined : asArray(row.color, '재질 RGBA')
  if (color && color.length !== 4) throw new Error('재질 색에 RGBA 네 값이 필요합니다.')
  return {
    modelHash: parseSceneHash(row.modelHash, '재질 모델 해시'), materialIndex: asInt(row.materialIndex, '재질 번호', 0),
    ...(color && { color: color.map((factor) => sceneNumber(factor, '재질 RGBA', 0, 1)) as NonNullable<SceneMaterial['color']> }),
    ...(row.roughness !== undefined && { roughness: sceneNumber(row.roughness, '거칠기', 0, 1) }),
    ...(row.metalness !== undefined && { metalness: sceneNumber(row.metalness, '금속성', 0, 1) })
  }
}

function lighting(value: unknown): SceneLighting {
  const row = asRecord(value, '조명')
  const key = asRecord(row.key, '주 조명')
  const color = asString(key.color, '주 조명 색')
  if (!/^#[\da-f]{6}$/i.test(color)) throw new Error('주 조명 색은 #rrggbb 형식이어야 합니다.')
  return {
    key: {
      azimuthDeg: sceneNumber(key.azimuthDeg, '주 조명 방위각'), elevationDeg: sceneNumber(key.elevationDeg, '주 조명 높이각', -90, 90),
      color, intensity: sceneNumber(key.intensity, '주 조명 세기', 0)
    },
    ambientIntensity: sceneNumber(row.ambientIntensity, '전체 조명 세기', 0)
  }
}

function camera(value: unknown): SceneCamera {
  const row = asRecord(value, '카메라')
  const view = sceneView(row.view)
  const baseDirection = parseSceneDirectionId(row.baseDirection)
  const directions = asArray(row.directions, '카메라 방향').map((value) => {
    const direction = asRecord(value, '카메라 방향')
    return {
      id: parseSceneDirectionId(direction.id), azimuthDeg: sceneNumber(direction.azimuthDeg, '카메라 방위각'),
      elevationDeg: sceneNumber(direction.elevationDeg, '카메라 높이각', -90, 90)
    }
  })
  const limit = SCENE_DIRECTIONS[view]
  if ((directions.length !== limit.length && (view === 'side' || directions.length !== 4)) ||
      directions.some(({ id }, i) => id !== limit[i]) || !directions.some(({ id }) => id === baseDirection)) {
    throw new Error(`카메라 방향은 시점에 맞게 ${limit.join('/')} 순서로 넣고 기준 방향을 골라 주세요.`)
  }
  const raw = asRecord(row.projection, '카메라 투영')
  let projection: SceneCamera['projection']
  if (raw.kind === 'orthographic') {
    const span = sceneNumber(raw.span, '카메라 세로 범위', 0)
    if (!span) throw new Error('카메라 세로 범위는 0보다 커야 합니다.')
    projection = { kind: 'orthographic', span }
  } else if (raw.kind === 'perspective') {
    const fovDeg = sceneNumber(raw.fovDeg, '카메라 세로 시야각', 0, 180)
    const distance = sceneNumber(raw.distance, '카메라 거리', 0)
    if (!fovDeg || fovDeg === 180 || !distance) throw new Error('카메라 시야각은 0°와 180° 사이, 거리는 0보다 커야 합니다.')
    projection = { kind: 'perspective', fovDeg, distance }
  } else {
    throw new Error('카메라 투영은 정사영 또는 원근으로 골라 주세요.')
  }
  return { view, baseDirection, directions, target: vector(row.target, '카메라가 보는 점'), projection }
}

function canvas(value: unknown): PictureSet['canvas'] {
  const row = asRecord(value, '캔버스')
  return { width: boundedInt(row.width, '캔버스 너비', 16, 1024), height: boundedInt(row.height, '캔버스 높이', 16, 1024) }
}

function anchor(value: unknown, size: PictureSet['canvas']): ScenePoint {
  const p = point(value, '캔버스 기준점')
  if (p.x < 0 || p.x >= size.width || p.y < 0 || p.y >= size.height) throw new Error('기준점은 캔버스 안에 있어야 합니다.')
  return p
}

function settings(value: unknown): SceneRenderSettings {
  const row = asRecord(value, '렌더 설정')
  const size = canvas(row.canvas)
  const raw = asRecord(row.margin, '투명 여백')
  const margin = {
    top: asInt(raw.top, '위 여백', 0), right: asInt(raw.right, '오른쪽 여백', 0),
    bottom: asInt(raw.bottom, '아래 여백', 0), left: asInt(raw.left, '왼쪽 여백', 0)
  }
  if (margin.left + margin.right >= size.width || margin.top + margin.bottom >= size.height) {
    throw new Error('캔버스에 여백을 뺀 그림 영역이 남아야 합니다.')
  }
  return { canvas: size, margin, anchor: anchor(row.anchor, size), outline: asBool(row.outline, '외곽선'), toon: asBool(row.toon, '툰') }
}

function clip(value: unknown): SceneClipRef | null {
  if (value === null) return null
  const row = asRecord(value, '클립')
  return { modelHash: parseSceneHash(row.modelHash, '클립 모델 해시'), clipIndex: asInt(row.clipIndex, '클립 번호', 0) }
}

function frame(value: unknown): SceneFrame {
  const row = asRecord(value, '컷')
  return {
    takenAtMs: row.takenAtMs === null ? null : asInt(row.takenAtMs, '찍은 시각', 0),
    durationMs: boundedInt(row.durationMs, '컷 재생 시간', 20, 60000)
  }
}

export function parseSceneTake(value: unknown): SceneTake {
  const row = asRecord(value, '렌더 계획')
  const id = sceneId(row.id, '렌더 계획 ID')
  const source = clip(row.clip)
  const rawFrames = asArray(row.frames, '계획 컷')
  if (!rawFrames.length || rawFrames.length > SCENE_MAX_FRAMES) throw new Error('계획에 1–120컷을 넣어 주세요.')
  const frames = rawFrames.map(frame)
  const loop = asBool(row.loop, '계획 반복')
  if (row.kind === 'still') {
    if (frames.length !== 1 || loop || (source === null) !== (frames[0].takenAtMs === null)) {
      throw new Error('정지 계획은 반복 없이 기본 자세나 클립의 한 시각을 한 컷으로 찍습니다.')
    }
    return { id, kind: 'still', clip: source, frames: [frames[0]], loop }
  }
  if (row.kind !== 'motion' || !source || frames.some(({ takenAtMs }, i) =>
    takenAtMs === null || (i > 0 && takenAtMs <= frames[i - 1].takenAtMs!))) {
    throw new Error('동작 계획은 같은 클립에서 찍을 시각을 오름차순으로 골라 주세요.')
  }
  return { id, kind: 'motion', clip: source, frames, loop }
}

export function parseSceneRenderInput(value: unknown): SceneRenderInputRef {
  const row = asRecord(value, '렌더 입력')
  if (row.stageId !== SCENE_STAGES.camera) throw new Error('렌더 입력은 조명과 카메라 판이어야 합니다.')
  return { assetId: sceneId(row.assetId, '렌더 입력 에셋'), stageId: row.stageId, version: asInt(row.version, '렌더 입력 판', 1), hash: parseSceneHash(row.hash, '렌더 입력 해시') }
}

export function parseSceneCut(value: unknown): SceneCutKey {
  const row = asRecord(value, '렌더 컷')
  return { direction: parseSceneDirectionId(row.direction), frame: boundedInt(row.frame, '컷 번호', 0, SCENE_MAX_FRAMES - 1) }
}

export function parseSceneProjection(value: unknown): SceneProjection {
  const row = asRecord(value, '컷 투영 정보')
  const bounds = asRecord(row.bounds, '컷 투영 범위')
  return {
    bounds: {
      left: sceneNumber(bounds.left, '투영 왼쪽'), top: sceneNumber(bounds.top, '투영 위쪽'),
      right: sceneNumber(bounds.right, '투영 오른쪽'), bottom: sceneNumber(bounds.bottom, '투영 아래쪽')
    },
    anchor: point(row.anchor, '투영 기준점'),
    depthClipped: asBool(row.depthClipped, '깊이 범위 잘림')
  }
}

export function parseSceneRendererId(value: unknown): SceneRendererId {
  const row = asRecord(value, '렌더 실행기')
  return { name: asString(row.name, '렌더 실행기 이름'), version: asString(row.version, '렌더 실행기 버전') }
}

export function parseSceneRenderContext(value: unknown): SceneRenderContext {
  const row = asRecord(value, 'WebGL 렌더 환경')
  const webglRenderer = asString(row.webglRenderer, 'WebGL 렌더러').trim()
  if (!webglRenderer || webglRenderer.length > 1024) throw new Error('WebGL 렌더러 이름을 확인해 주세요.')
  if (row.pixelRatio !== 1) throw new Error('렌더 배율은 1이어야 합니다.')
  return { webglRenderer, pixelRatio: 1, antialiasSamples: asInt(row.antialiasSamples, '안티에일리어싱 표본 수', 0) }
}

function renderPictureSet(value: unknown): PictureSet {
  const row = asRecord(value, '렌더 그림 세트')
  if (row.schemaVersion !== 1) throw new Error('렌더 그림 세트 형식 판은 1이어야 합니다.')
  const size = canvas(row.canvas)
  const directions = asArray(row.directions, '렌더 방향')
  if (directions.length > 8) throw new Error('렌더 그림 세트는 최대 8방향입니다.')
  return {
    schemaVersion: 1, view: sceneView(row.view), baseDirection: parseSceneDirectionId(row.baseDirection),
    canvas: size, anchor: anchor(row.anchor, size), loop: asBool(row.loop, '그림 세트 반복'),
    directions: directions.map((value) => {
      const direction = asRecord(value, '그림 세트 방향')
      const frames = asArray(direction.frames, '렌더 그림')
      if (frames.length > SCENE_MAX_FRAMES) throw new Error('한 방향에 렌더 그림을 120컷까지 넣을 수 있습니다.')
      return {
        id: parseSceneDirectionId(direction.id),
        frames: frames.map((value): PictureSetFrame => ({ ...frame(value), blob: blobRef(asRecord(value, '렌더 컷').blob, 'png', '렌더 컷') }))
      }
    })
  }
}

function render(value: unknown): SceneRender | null {
  if (value === null) return null
  const row = asRecord(value, '렌더 결과')
  const cuts = asArray(row.cuts, '렌더 컷 투영 정보')
  if (cuts.length > 8 * SCENE_MAX_FRAMES) throw new Error('렌더 컷 투영 정보가 너무 많습니다.')
  return {
    takeId: sceneId(row.takeId, '렌더 계획 ID'), input: parseSceneRenderInput(row.input),
    settingsHash: parseSceneHash(row.settingsHash, '렌더 설정 해시'), renderer: parseSceneRendererId(row.renderer),
    context: parseSceneRenderContext(row.context),
    pictureSet: renderPictureSet(row.pictureSet), pictureSetHash: parseSceneHash(row.pictureSetHash, '그림 세트 해시'),
    cuts: cuts.map((cut) => ({ ...parseSceneCut(cut), projection: parseSceneProjection(asRecord(cut, '렌더 컷').projection) }))
  }
}

export function parseSceneDocument(value: unknown): SceneDocument {
  const row = asRecord(value, '3D 장면')
  if (row.schemaVersion !== 1) throw new Error(`3D 장면: 모르는 형식 판 ${String(row.schemaVersion)}.`)
  const doc: SceneDocument = {
    schemaVersion: 1, model: model(row.model), materials: asArray(row.materials, '재질 덮어쓰기').map(material),
    lighting: lighting(row.lighting), camera: camera(row.camera), renderSettings: settings(row.renderSettings),
    takes: asArray(row.takes, '렌더 계획').map(parseSceneTake), render: render(row.render)
  }
  if (!doc.takes.length || new Set(doc.takes.map(({ id }) => id)).size !== doc.takes.length) {
    throw new Error('렌더 계획 ID를 중복 없이 한 개 이상 넣어 주세요.')
  }
  if (new Set(doc.materials.map(({ materialIndex }) => materialIndex)).size !== doc.materials.length) {
    throw new Error('같은 재질 덮어쓰기를 한 번씩 넣어 주세요.')
  }
  const { width, height } = doc.renderSettings.canvas
  for (const take of doc.takes) {
    if (width * height * doc.camera.directions.length * take.frames.length > SCENE_MAX_RENDER_PIXELS) {
      throw new Error(`렌더 계획 ${take.id}의 전체 캔버스 픽셀은 6400만까지입니다.`)
    }
  }
  return doc
}

export function sceneTake(doc: SceneDocument, id: string): SceneTake {
  const take = doc.takes.find((entry) => entry.id === id)
  if (!take) throw new Error(`렌더 계획을 찾을 수 없습니다: ${id}.`)
  return take
}

export function sceneSettingsHash(doc: SceneDocument): string {
  const { render: _render, ...settings } = doc
  return hashJson(settings)
}
