import { wordJosa } from '../../../shared/korean'
import type { SceneCheck, SceneCutKey, SceneDocument, SceneProjection, SceneRenderSettings } from '../../../shared/scene'
import { SCENE_STAGES } from '../../../shared/scene'
import { checkIsOff } from '../../../shared/checkSettings'
import { readCheckSettings } from '../../checkSettings'
import { hashJson } from '../../hash'
import type { MethodContext } from '../../method'
import { decodePng } from '../../png'
import { documentHash, StageStore } from '../../stage'
import { sceneSettingsHash } from './document'
import { inspectSceneModel } from './import'

function problem(id: string, text: string, cut?: SceneCutKey, marks: SceneCheck['marks'] = []): SceneCheck {
  const suffix = cut ? `-${cut.direction}-${cut.frame}` : ''
  return {
    id: `${id}${suffix}`, level: 'block', text: cut ? `${cut.direction} ${cut.frame + 1}번째 컷: ${text}` : text,
    ...(cut && { cut: { direction: cut.direction, frame: cut.frame } }), marks
  }
}

function explanation(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function cutId(cut: SceneCutKey): string {
  return `${cut.direction}/${cut.frame}`
}

class ScenePngError extends Error {
  constructor(readonly id: string, message: string) { super(message) }
}

export function readScenePng(png: Uint8Array, { width, height }: SceneRenderSettings['canvas']) {
  const bytes = Buffer.isBuffer(png) ? png : Buffer.from(png)
  if (bytes.length < 33 || bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR' ||
      bytes[24] !== 8 || bytes[25] !== 6) {
    throw new ScenePngError('png-format', '8비트 RGBA PNG를 읽을 수 없습니다.')
  }
  if (bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height) {
    throw new ScenePngError('png-size', `PNG 크기는 ${width}×${height}px이어야 합니다.`)
  }
  try {
    return decodePng(bytes)
  } catch {
    throw new ScenePngError('png-decode', 'PNG를 읽을 수 없습니다.')
  }
}

export function checkScenePng(png: Uint8Array, settings: SceneRenderSettings, cut: SceneCutKey, projection: SceneProjection): SceneCheck[] {
  const { width, height } = settings.canvas
  const checks: SceneCheck[] = []
  const add = (id: string, text: string, marks?: SceneCheck['marks']) => checks.push(problem(id, text, cut, marks))
  let data: Uint8Array
  try {
    data = readScenePng(png, settings.canvas).data
  } catch (error) {
    if (!(error instanceof ScenePngError)) throw error
    return [problem(error.id, error.message, cut)]
  }
  const alpha = { left: width, top: height, right: 0, bottom: 0 }
  let nonBlackTransparent = false
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) {
      nonBlackTransparent ||= !!(data[i] || data[i + 1] || data[i + 2])
      continue
    }
    const x = (i / 4) % width
    const y = Math.floor(i / 4 / width)
    alpha.left = Math.min(alpha.left, x)
    alpha.top = Math.min(alpha.top, y)
    alpha.right = Math.max(alpha.right, x + 1)
    alpha.bottom = Math.max(alpha.bottom, y + 1)
  }
  const visible = alpha.right > alpha.left && alpha.bottom > alpha.top
  if (!visible) add('png-empty', 'PNG에 보이는 픽셀이 없습니다.')
  if (nonBlackTransparent) add('png-alpha', '투명 픽셀의 RGB가 0이어야 합니다.')
  return checks.concat(checkProjection(settings, cut, projection, visible ? alpha : undefined))
}

function checkProjection(settings: SceneRenderSettings, cut: SceneCutKey, projection: SceneProjection, alpha?: SceneProjection['bounds']): SceneCheck[] {
  const { width, height } = settings.canvas
  const checks: SceneCheck[] = []
  const add = (id: string, text: string, marks?: SceneCheck['marks']) => checks.push(problem(id, text, cut, marks))
  const { bounds, depthClipped, anchor } = projection
  const validBounds = bounds.left < bounds.right && bounds.top < bounds.bottom
  if (!validBounds) add('projection-bounds', '투영 범위가 비었거나 좌우·상하가 뒤바뀌었습니다.')
  if (depthClipped) add('projection-depth', '카메라 깊이 범위에서 모델이 잘립니다.')

  const { margin } = settings
  const left = Math.min(validBounds ? bounds.left : Infinity, alpha?.left ?? Infinity)
  const top = Math.min(validBounds ? bounds.top : Infinity, alpha?.top ?? Infinity)
  const right = Math.max(validBounds ? bounds.right : -Infinity, alpha?.right ?? -Infinity)
  const bottom = Math.max(validBounds ? bounds.bottom : -Infinity, alpha?.bottom ?? -Infinity)
  const sides = [
    { fails: left < margin.left - 1e-6, name: '왼쪽', mark: { x: 0, y: 0, width: Math.max(1, margin.left), height } },
    { fails: top < margin.top - 1e-6, name: '위쪽', mark: { x: 0, y: 0, width, height: Math.max(1, margin.top) } },
    { fails: right > width - margin.right + 1e-6, name: '오른쪽', mark: { x: Math.min(width - 1, width - margin.right), y: 0, width: Math.max(1, margin.right), height } },
    { fails: bottom > height - margin.bottom + 1e-6, name: '아래쪽', mark: { x: 0, y: Math.min(height - 1, height - margin.bottom), width, height: Math.max(1, margin.bottom) } }
  ].filter(({ fails }) => fails)
  if (sides.length) add('projection-margin', `${sides.map(({ name }) => name).join('·')} 투명 여백을 침범합니다.`, sides.map(({ mark, name }) => ({ ...mark, label: name })))
  if (Math.abs(anchor.x - settings.anchor.x) > 1e-4 || Math.abs(anchor.y - settings.anchor.y) > 1e-4) {
    add('projection-anchor', '투영 기준점이 캔버스의 공통 기준점과 다릅니다.', [
      { x: settings.anchor.x, y: settings.anchor.y, width: 1, height: 1, label: '공통 기준점' }
    ])
  }
  return checks
}

export async function checkSceneDocument(doc: SceneDocument, ctx: MethodContext, { pngs = false } = {}): Promise<SceneCheck[]> {
  const checks: SceneCheck[] = []
  const stageId = ctx.stage?.id
  const off = ctx.checksOff ?? (ctx.stage ? await readCheckSettings(ctx.stage.asset) : [])
  try {
    const info = await inspectSceneModel(doc, ctx.blobs)
    for (const material of doc.materials) {
      const source = info.materials[material.materialIndex]
      if (material.modelHash !== doc.model.blob.hash || !source) {
        checks.push(problem(`material-${material.materialIndex}`, `재질 번호 ${material.materialIndex}가 현재 모델에 없습니다.`))
      } else if (source.unlit) {
        const id = `material-unlit-${material.materialIndex}`
        if (checkIsOff(stageId ?? SCENE_STAGES.materials, { id, level: 'notice' }, off)) {
          ctx.onCheckSkipped?.('material-unlit')
          continue
        }
        checks.push({ id, level: 'warn', text: `「${source.name}」${wordJosa(source.name, '은', '는')} 무조명 재질입니다. 조명, 거칠기, 금속성을 바꿔도 그림에는 적용되지 않습니다.`, marks: [] })
      }
    }
    for (const take of doc.takes) {
      if (!take.clip) continue
      const clip = info.clips[take.clip.clipIndex]
      if (take.clip.modelHash !== doc.model.blob.hash || !clip) {
        checks.push(problem(`clip-${take.id}`, `계획 「${take.id}」의 클립이 현재 모델에 없습니다.`))
      } else if (take.frames.some(({ takenAtMs }) => takenAtMs !== null && takenAtMs > clip.durationMs)) {
        checks.push(problem(`clip-time-${take.id}`, `계획 「${take.id}」의 찍는 시각이 클립 끝(${clip.durationMs}ms)을 넘습니다.`))
      }
    }
  } catch (error) {
    checks.push(problem('model', explanation(error)))
  }
  const requiredKind = stageId === SCENE_STAGES.render ? 'still' : stageId === SCENE_STAGES.motion ? 'motion' : null
  if (stageId && !requiredKind) {
    if (doc.render) checks.push(problem('render-stage', '렌더 결과는 렌더나 동작에 저장해 주세요.'))
    return checks
  }
  if (!doc.render) {
    if (requiredKind) checks.push(problem('render-missing', '확정할 렌더 세트를 먼저 만들어 주세요.'))
    return checks
  }
  const take = doc.takes.find(({ id }) => id === doc.render?.takeId)
  if (take && requiredKind && take.kind !== requiredKind) {
    checks.push(problem('render-take-kind', requiredKind === 'still' ? '렌더 단계에는 정지 계획을 렌더해 주세요.' : '동작 단계에는 동작 계획을 렌더해 주세요.'))
  }
  return checks.concat(await checkSceneRenderProvenance(doc, ctx), await checkRender(doc, ctx, pngs))
}

export async function checkSceneRenderProvenance(doc: SceneDocument, ctx: MethodContext): Promise<SceneCheck[]> {
  const render = doc.render!
  const { pictureSet: set, input } = render
  const checks: SceneCheck[] = []
  const add = (id: string, text: string, cut?: SceneCutKey) => checks.push(problem(id, text, cut))
  if (render.pictureSetHash !== hashJson(set)) add('set-hash', '렌더 그림 세트가 기록한 해시와 다릅니다.')
  if (render.settingsHash !== sceneSettingsHash(doc)) add('settings-hash', '렌더한 뒤 장면 설정이 바뀌었습니다. 전체 렌더를 다시 실행해 주세요.')
  if (ctx.stage) {
    try {
      const { asset } = ctx.stage
      if (input.assetId !== asset.meta.assetId) throw new Error('같은 에셋의 조명과 카메라 판이 필요합니다.')
      const source = await new StageStore<SceneDocument>(asset, SCENE_STAGES.camera).readVersion(input.version)
      if (documentHash(source.document) !== input.hash || source.documentHash !== input.hash ||
          source.document.render || sceneSettingsHash(source.document) !== render.settingsHash) {
        throw new Error('저장한 조명과 카메라 판의 장면과 렌더가 다릅니다.')
      }
    } catch (error) {
      add('render-input', `렌더의 조명과 카메라 입력 판을 확인해 주세요. ${explanation(error)}`)
    }
  }
  return checks
}

async function checkRender(doc: SceneDocument, ctx: MethodContext, pngs: boolean): Promise<SceneCheck[]> {
  const render = doc.render!
  const set = render.pictureSet
  const checks: SceneCheck[] = []
  const add = (id: string, text: string, cut?: SceneCutKey) => checks.push(problem(id, text, cut))
  const take = doc.takes.find(({ id }) => id === render.takeId)
  if (!take) {
    add('render-take', '렌더한 계획을 현재 장면에서 찾을 수 없습니다.')
    return checks
  }

  const { camera, renderSettings } = doc
  if (set.view !== camera.view || set.baseDirection !== camera.baseDirection || set.loop !== take.loop ||
      hashJson(set.canvas) !== hashJson(renderSettings.canvas) || hashJson(set.anchor) !== hashJson(renderSettings.anchor)) {
    add('set-metadata', '렌더 그림 세트의 시점·기준 방향·반복·캔버스·기준점이 계획과 다릅니다.')
  }
  const expectedKeys = new Set(camera.directions.flatMap(({ id }) => take.frames.map((_, frame) => cutId({ direction: id, frame }))))
  const projections = new Map<string, SceneProjection>()
  for (const cut of render.cuts) {
    const key = cutId(cut)
    if (projections.has(key) || !expectedKeys.has(key)) add('projection-unexpected', '중복되거나 계획에 없는 투영 정보입니다.', cut)
    else projections.set(key, cut.projection)
  }
  const directions = new Map<SceneCutKey['direction'], (typeof set.directions)[number]['frames']>()
  for (const [{ id }, expectedRow] of camera.directions.map((direction, i) => [direction, set.directions[i]] as const)) {
    if (id !== expectedRow?.id) add('direction-order', `그림 세트에서 ${id} 방향 위치가 계획과 다릅니다.`, { direction: id, frame: 0 })
  }
  for (const { id, frames } of set.directions) {
    if (directions.has(id) || !camera.directions.some((direction) => direction.id === id)) add('direction-unexpected', '중복되거나 계획에 없는 방향입니다.', { direction: id, frame: 0 })
    else directions.set(id, frames)
  }
  for (const { id: direction } of camera.directions) {
    const frames = directions.get(direction)
    for (const [frame, expected] of take.frames.entries()) {
      const cut = { direction, frame }
      const png = frames?.[frame]
      const projection = projections.get(cutId(cut))
      if (!png) add('png-missing', '계획에 있는 PNG가 빠졌습니다.', cut)
      if (!projection) add('projection-missing', '투영 정보가 빠졌습니다.', cut)
      if (!png) continue
      if (expected.durationMs !== png.durationMs || expected.takenAtMs !== png.takenAtMs) {
        add('frame-timing', `찍은 시각(${expected.takenAtMs ?? '기본 자세'}) 또는 재생 시간(${expected.durationMs}ms)이 계획과 다릅니다.`, cut)
      }
      if (!projection) continue
      if (!pngs) {
        checks.push(...checkProjection(renderSettings, cut, projection))
        continue
      }
      try {
        checks.push(...checkScenePng(await ctx.blobs.get(png.blob), renderSettings, cut, projection))
      } catch (error) {
        add('png-blob', `저장한 렌더 PNG를 열 수 없습니다. ${explanation(error)}`, cut)
      }
    }
    if (frames && frames.length > take.frames.length) add('png-unexpected', '계획보다 PNG가 많습니다.', { direction, frame: take.frames.length })
  }
  return checks
}
