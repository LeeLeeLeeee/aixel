import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { PictureSet, PictureSetFrame } from '../../../shared/assetInputs'
import { SCENE_STAGES, type SceneCheck, type SceneCutKey, type SceneDocument, type SceneProjection, type SceneRenderResult, type SceneRenderTask, type SceneTake } from '../../../shared/scene'
import type { BlobStore } from '../../blobs'
import { writeFileAtomic, writeJsonAtomic } from '../../fsx'
import { canonicalJson, hashJson, sha256 } from '../../hash'
import type { MethodStageScript, MethodStageScriptInput } from '../../method'
import { documentHash } from '../../stage'
import { checkScenePng } from './checks'
import { SCENE_MAX_RENDER_PIXELS, parseSceneDocument, parseSceneProjection, parseSceneRenderContext, parseSceneRenderInput, sceneSettingsHash, sceneTake } from './document'
import { contentHash, cutKey, sceneCutId, sceneRenderRequest } from './renderRequest'
import { getSceneRenderer, type SceneRendererContext } from './renderer'

const taskFields = {
  takeId: z.string().min(1).max(128), input: z.unknown(), reason: z.string().trim().min(1).max(4096).optional()
}
const taskSchema = z.discriminatedUnion('scope', [
  z.object({ ...taskFields, scope: z.literal('all') }).strict(),
  z.object({ ...taskFields, scope: z.literal('cuts'), draftHash: contentHash, cuts: z.array(cutKey).min(1).max(960) }).strict()
])
const resultSchema = z.object({
  schemaVersion: z.literal(1),
  renderer: z.object({ name: z.string(), version: z.string() }).strict(),
  context: z.unknown(),
  cuts: z.array(cutKey.extend({ path: z.string(), hash: contentHash, projection: z.unknown() })).min(1).max(960)
}).strict()

interface RenderedCut extends SceneCutKey {
  projection: SceneProjection
  bytes: Buffer
  path: string
  checks: SceneCheck[]
}

export function sceneRenderer() {
  try { return getSceneRenderer() } catch {
    throw new Error('앱에서 렌더하세요.')
  }
}

const equal = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b)
const unreadablePng = ({ id }: SceneCheck) => /^(png-format|png-size|png-decode)-/.test(id)
const cutLabel = (key: SceneCutKey): string => `${key.direction} ${key.frame + 1}번째 컷`

async function readOutput(directory: string, path: string, maxBytes: number): Promise<Buffer> {
  const segments = path.split('/')
  let current = directory
  for (const segment of segments.slice(0, -1)) {
    current = join(current, segment)
    if (!(await lstat(current)).isDirectory()) throw new Error(`렌더 결과 폴더를 확인해 주세요 (${path}).`)
  }
  const file = join(current, segments[segments.length - 1])
  const stat = await lstat(file)
  if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes) throw new Error(`렌더 결과 파일 크기나 종류를 확인해 주세요 (${path}).`)
  const bytes = await readFile(file)
  if (bytes.length !== stat.size) throw new Error(`읽는 사이 렌더 결과가 바뀌었습니다 (${path}).`)
  return bytes
}

/** The app and AI previews use the same request and renderer result. */
export async function renderSceneJob(
  doc: SceneDocument, take: SceneTake, selected: SceneCutKey[] | undefined, blobs: BlobStore, ctx: SceneRendererContext
): Promise<Pick<SceneRenderResult, 'renderer' | 'context'> & { cuts: RenderedCut[] }> {
  const renderer = sceneRenderer()
  const request = sceneRenderRequest(doc, take, selected)
  const maxPixels = doc.renderSettings.canvas.width * doc.renderSettings.canvas.height
  if (request.cuts.length * maxPixels > SCENE_MAX_RENDER_PIXELS) throw new Error('한 세트는 전체 6400만 픽셀까지 렌더할 수 있습니다.')
  const hooks = { beforeRename: () => ctx.signal.throwIfAborted() }
  ctx.signal.throwIfAborted()
  const model = await blobs.get(doc.model.blob)
  await writeFileAtomic(join(ctx.directory, 'in/model.glb'), model, hooks)
  await writeJsonAtomic(join(ctx.directory, 'scene.json'), { ...doc, render: null }, hooks)
  await writeJsonAtomic(join(ctx.directory, 'request.json'), request, hooks)
  await renderer.run(ctx)
  ctx.signal.throwIfAborted()
  const result = resultSchema.parse(JSON.parse((await readOutput(ctx.directory, 'out/result.json', 1024 * 1024)).toString('utf8')))
  if (!equal(result.renderer, renderer.id) || request.cuts.length !== result.cuts.length) {
    throw new Error('렌더 결과의 실행기나 컷 수가 요청과 다릅니다.')
  }
  const context = parseSceneRenderContext(result.context)
  const rendered: RenderedCut[] = []
  for (const [index, expected] of request.cuts.entries()) {
    ctx.signal.throwIfAborted()
    const cut = result.cuts[index]
    if (sceneCutId(cut) !== sceneCutId(expected) || cut.path !== expected.path) {
      throw new Error(`렌더 결과의 ${cutLabel(expected)} 경로 또는 순서가 다릅니다.`)
    }
    const projection = parseSceneProjection(cut.projection)
    const bytes = await readOutput(ctx.directory, expected.path, maxPixels * 5 + 65536)
    if (sha256(bytes) !== cut.hash) throw new Error(`${cutLabel(expected)}의 PNG 해시가 렌더 기록과 다릅니다.`)
    const key = { direction: expected.direction, frame: expected.frame }
    const checks = checkScenePng(bytes, doc.renderSettings, key, projection)
    const invalid = checks.find(unreadablePng)
    if (invalid) throw new Error(invalid.text)
    rendered.push({ ...key, path: join(ctx.directory, expected.path), bytes, projection, checks })
  }
  return { renderer: result.renderer, context, cuts: rendered }
}

function prepare(stageId: string, value: unknown, context: MethodStageScriptInput): SceneRenderTask | null {
  sceneRenderer()
  if (stageId !== SCENE_STAGES.render && stageId !== SCENE_STAGES.motion) throw new Error('렌더 단계에서 계획을 실행해 주세요.')
  if (!context.explicitTask) return null
  const raw = taskSchema.parse(value)
  const input = parseSceneRenderInput(raw.input)
  if (input.version !== context.inputVersion || !equal(input, context.input)) {
    throw new Error('렌더에 쓸 조명과 카메라 판 번호와 해시를 다시 확인해 주세요.')
  }
  if (raw.scope === 'cuts' && (!context.stageDraft || documentHash(context.stageDraft.document) !== raw.draftHash)) {
    throw new Error('렌더 작업본이 바뀌었습니다. 그릴 컷을 다시 골라 주세요.')
  }
  return { ...raw, input }
}

async function priorSet(doc: SceneDocument, take: SceneTake, task: Extract<SceneRenderTask, { scope: 'cuts' }>,
  ctx: Parameters<MethodStageScript<SceneDocument>['run']>[2]
): Promise<NonNullable<SceneDocument['render']>> {
  const draft = ctx.stageDraft && parseSceneDocument(ctx.stageDraft.document)
  const prior = draft?.render
  const full = sceneRenderRequest(doc, take)
  const why = (reason: string): never => { throw new Error(`${reason} 전체 렌더를 다시 실행해 주세요.`) }
  if (!prior || !draft) return why('작업본에 완전한 렌더 세트가 없습니다.')
  if (!equal(prior.input, task.input)) return why('작업본의 조명과 카메라 입력 판이 다릅니다.')
  if (prior.settingsHash !== sceneSettingsHash(doc) || prior.settingsHash !== sceneSettingsHash(draft) || prior.takeId !== take.id) {
    return why('장면 설정이나 계획이 이전 렌더와 다릅니다.')
  }
  if (!equal(prior.renderer, sceneRenderer().id)) return why('렌더 실행기 버전이 다릅니다.')
  const set = prior.pictureSet
  const expected = pictureSet(doc, take, (key) => set.directions.find(({ id }) => id === key.direction)?.frames[key.frame]?.blob)
  if (!equal(set, expected) || prior.pictureSetHash !== hashJson(set) ||
      !equal(prior.cuts.map(sceneCutId), full.cuts.map(sceneCutId))) {
    return why('기존 렌더의 방향·컷·시간이 현재 계획과 다릅니다.')
  }
  for (const [index, cut] of prior.cuts.entries()) {
    ctx.signal.throwIfAborted()
    const direction = set.directions.find(({ id }) => id === cut.direction)!
    const blob = direction.frames[cut.frame].blob
    const bytes = await ctx.blobs.get(blob).catch(() => why('기존 렌더의 PNG를 읽을 수 없습니다.'))
    if (checkScenePng(bytes, doc.renderSettings, full.cuts[index], cut.projection).some(unreadablePng)) {
      return why('기존 렌더의 PNG 형식이나 크기가 현재 계획과 다릅니다.')
    }
  }
  return prior
}

function pictureSet(doc: SceneDocument, take: SceneTake, blobAt: (key: SceneCutKey) => PictureSetFrame['blob'] | undefined): PictureSet {
  return {
    schemaVersion: 1, view: doc.camera.view, baseDirection: doc.camera.baseDirection,
    canvas: doc.renderSettings.canvas, anchor: doc.renderSettings.anchor, loop: take.loop,
    directions: doc.camera.directions.map(({ id }) => ({
      id, frames: take.frames.map((timing, frame) => {
        const blob = blobAt({ direction: id, frame })
        if (!blob) throw new Error(`${cutLabel({ direction: id, frame })} PNG가 없습니다. 전체 렌더를 다시 실행해 주세요.`)
        return { ...timing, blob }
      })
    }))
  }
}

export const sceneRenderScript: MethodStageScript<SceneDocument> = {
  job: 'render', prepare,
  async run(doc, value, ctx) {
    const kind = ctx.stage.id === SCENE_STAGES.motion ? 'motion' : 'still'
    const defaultTake = doc.takes.find((take) => take.kind === kind)
    const parsed = value === null ? null : taskSchema.parse(value)
    const input = parseSceneRenderInput(ctx.input)
    const task: SceneRenderTask = parsed ? { ...parsed, input: parseSceneRenderInput(parsed.input) }
      : { scope: 'all', takeId: defaultTake?.id ?? '', input }
    if (!task.takeId) throw new Error('조명과 카메라에서 이 단계에 쓸 렌더 계획을 먼저 확정해 주세요.')
    if (!equal(task.input, input)) throw new Error('렌더에 쓸 조명과 카메라 입력 판이 다릅니다.')
    const take = sceneTake(doc, task.takeId)
    if (take.kind !== kind) throw new Error(kind === 'still' ? '렌더 단계에서는 정지 계획을 렌더합니다.' : '동작 단계에서는 동작 계획을 렌더합니다.')
    const previous = task.scope === 'cuts' ? await priorSet(doc, take, task, ctx) : null
    const selected = task.scope === 'cuts' ? task.cuts : undefined
    const rendered = await renderSceneJob(doc, take, selected, ctx.blobs, ctx)
    if (previous && !equal(previous.context, rendered.context)) {
      throw new Error('렌더 환경(그래픽 장치, 픽셀 배율 또는 안티에일리어싱)이 다릅니다. 전체 렌더를 다시 실행해 주세요.')
    }
    const pngs = new Map(previous?.pictureSet.directions.flatMap(({ id, frames }) =>
      frames.map(({ blob }, frame) => [sceneCutId({ direction: id, frame }), blob] as const)))
    const projections = new Map(previous?.cuts.map((fact) => [sceneCutId(fact), fact.projection]))
    for (const { bytes, direction, frame, projection } of rendered.cuts) {
      ctx.signal.throwIfAborted()
      const key = sceneCutId({ direction, frame })
      pngs.set(key, { hash: (await ctx.blobs.put(bytes, 'png')).hash, ext: 'png' })
      projections.set(key, projection)
    }
    const set = pictureSet(doc, take, (key) => pngs.get(sceneCutId(key)))
    const cuts = sceneRenderRequest(doc, take).cuts.map(({ direction, frame }) => {
      const projection = projections.get(sceneCutId({ direction, frame }))
      if (!projection) throw new Error(`${cutLabel({ direction, frame })} 투영 결과가 없습니다.`)
      return { direction, frame, projection }
    })
    ctx.signal.throwIfAborted()
    return { ...doc, render: {
      takeId: take.id, input, settingsHash: sceneSettingsHash(doc), renderer: rendered.renderer, context: rendered.context,
      pictureSet: set, pictureSetHash: hashJson(set), cuts
    } }
  }
}
