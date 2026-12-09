import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import type { SceneCutKey, SceneDocument, SceneTake } from '../../../shared/scene'
import { SCENE_METHOD } from '../../../shared/scene'
import { assertCurrentMethodRun, methodDraftTarget } from '../../ai/methodAccess'
import { assertLive, author, defineTool, requireEdit, save, type ToolContext } from '../../ai/toolBase'
import type { BlobStore } from '../../blobs'
import { readCheckSettings } from '../../checkSettings'
import { writeFileAtomic } from '../../fsx'
import { documentHash } from '../../stage'
import { checkSceneDocument } from './checks'
import { sceneTake } from './document'
import { contentHash, cutKey, directionId } from './renderRequest'
import { renderSceneJob, sceneRenderer } from './renderRuns'
import { applySceneValues, assertScenePaths, pathKey, sameSceneValue, scenePath, sceneScope, sceneValue, sceneValueChanges } from './runValues'

export const scenePngUrl = (png: Buffer): string => `data:image/png;base64,${png.toString('base64')}`

export async function renderOne(doc: SceneDocument, take: SceneTake, cut: SceneCutKey, blobs: BlobStore, signal: AbortSignal) {
  const directory = await mkdtemp(join(tmpdir(), 'aixel-scene-'))
  try {
    const { cuts, renderer, context } = await renderSceneJob(doc, take, [cut], blobs, { directory, signal, progress() {} })
    return { png: cuts[0].bytes, checks: cuts[0].checks, projection: cuts[0].projection, renderer, context }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

export async function withLiveScene<T>(ctx: ToolContext, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  assertLive(ctx)
  const controller = new AbortController()
  const timer = setInterval(() => {
    if (!ctx.isLive()) controller.abort(new Error('끊긴 열쇠입니다. 이 실행은 더 고칠 수 없습니다.'))
  }, 50)
  timer.unref()
  try {
    const result = await work(controller.signal)
    assertLive(ctx)
    return result
  } finally {
    clearInterval(timer)
  }
}

async function target(ctx: ToolContext) {
  const scope = sceneScope.parse(ctx.key.methodScope)
  assertScenePaths(scope.paths, ctx.key.stageId)
  const result = await methodDraftTarget<SceneDocument>(ctx, SCENE_METHOD)
  async function guard() {
    assertLive(ctx)
    await assertCurrentMethodRun(result.asset, ctx.key.stageId, ctx.key.runId)
    assertLive(ctx)
  }
  await guard()
  return { ...result, scope, guard }
}

async function savePreview(directory: string, png: Buffer, signal: AbortSignal) {
  const output = await mkdtemp(join(directory, 'scene-view-'))
  const path = join(output, 'preview.png')
  await writeFileAtomic(path, png, { beforeRename: () => signal.throwIfAborted() })
  return path
}

export const sceneReadTool = defineTool({
  name: 'scene_read', title: '장면 값 읽기',
  description: '현재 해시와 이 실행에서 고칠 수 있는 값을 읽습니다. 방향과 컷 번호를 함께 주면 PNG도 그립니다. 컷 번호는 0부터 셉니다.',
  readOnly: true, input: { takeId: z.string().min(1).max(128).optional(), cut: cutKey.optional() },
  async run(ctx, args) {
    const { asset, stage, scope, directory, guard } = await target(ctx)
    const { document } = await stage.readDraft()
    const result = {
      baseHash: documentHash(document), values: scope.paths.map((path) => ({ path, value: sceneValue(document, path) })),
      directions: document.camera.directions.map(({ id }) => id),
      takes: document.takes.map(({ id, frames }) => ({ id, frames: frames.length }))
    }
    if (!args.cut) return { text: JSON.stringify(result), images: [] }
    const cut = args.cut
    return withLiveScene(ctx, async (signal) => {
      const { png, checks } = await renderOne(document, sceneTake(document, args.takeId ?? scope.takeId), cut, asset.blobs, signal)
      await guard()
      const path = await savePreview(directory, png, signal)
      return { text: JSON.stringify({ ...result, path, checks }), images: [{ label: '장면 미리보기', png }] }
    })
  }
})

export const scenePreviewTool = defineTool({
  name: 'scene_preview', title: '장면 한 컷 렌더',
  description: '지정한 방향에서 0부터 센 컷 번호 또는 클립 시각(ms) 한 컷을 그립니다. PNG 경로와 검사를 돌려줍니다.',
  readOnly: true, input: {
    takeId: z.string().min(1).max(128).optional(), direction: directionId,
    frame: z.number().int().min(0).max(119).optional(), atMs: z.number().int().nonnegative().optional()
  },
  async run(ctx, { takeId, direction, frame, atMs }) {
    sceneRenderer()
    if ((frame === undefined) === (atMs === undefined)) throw new Error('컷 번호나 시각 중 하나를 적어 주세요.')
    const { asset, stage, scope, directory, guard } = await target(ctx)
    const { document } = await stage.readDraft()
    const plan = sceneTake(document, takeId ?? scope.takeId)
    if (atMs !== undefined && !plan.clip) throw new Error('시각을 고르려면 계획에 애니메이션 클립이 있어야 합니다.')
    const take: SceneTake = atMs === undefined ? plan : { ...plan, frames: [{ takenAtMs: atMs, durationMs: plan.frames[0].durationMs }] }
    const doc = atMs === undefined ? document : { ...document, takes: document.takes.map((item) => item.id === take.id ? take : item) }
    const blocker = (await checkSceneDocument(doc, { blobs: asset.blobs, checksOff: await readCheckSettings(asset) })).find(({ level }) => level === 'block')
    if (blocker) throw new Error(blocker.text)
    return withLiveScene(ctx, async (signal) => {
      const { png, checks } = await renderOne(doc, take, { direction, frame: frame ?? 0 }, asset.blobs, signal)
      await guard()
      const path = await savePreview(directory, png, signal)
      return { text: JSON.stringify({ path, checks }), images: [{ label: '장면 미리보기', png }] }
    })
  }
})

// The path is a plain list here and parsed as a scene path in `run`: Codex drops MCP tools whose input holds a tuple
// (`prefixItems`, `items: false`), so a tuple here would hide scene_set from Codex runs.
const edit = z.object({ path: z.array(z.union([z.string().max(128), z.number().int()])).min(2).max(4), before: z.json(), after: z.json() }).strict()
export const sceneSetTool = defineTool({
  name: 'scene_set', title: '장면 값 고치기',
  description: 'scene_read에서 읽은 해시와 허용한 값의 전후 내용을 줍니다. 한 번에 한 편집 묶음으로 기록합니다.',
  readOnly: false, input: {
    baseHash: contentHash, reason: z.string().trim().min(1).max(4096), changes: z.array(edit).min(1).max(128)
  },
  async run(ctx, { baseHash, reason, changes: given }) {
    requireEdit(ctx)
    const changes = given.map((change) => {
      const path = scenePath.safeParse(change.path)
      if (!path.success) throw new Error(`장면 값 경로를 알 수 없습니다: ${JSON.stringify(change.path)}`)
      return { ...change, path: path.data }
    })
    const { asset, stage, scope, guard } = await target(ctx)
    const keys = new Set(changes.map(({ path }) => pathKey(path)))
    const allowed = new Set(scope.paths.map(pathKey))
    if (keys.size !== changes.length || [...keys].some((key) => !allowed.has(key))) throw new Error('허용한 장면 값만 한 번씩 고칠 수 있습니다.')
    return save(ctx, () => withLiveScene(ctx, async (signal) => {
      let images: { label: string; png: Buffer }[] = []
      let checks: Awaited<ReturnType<typeof checkSceneDocument>> = []
      const saved = await stage.saveEdit({
        author: author(ctx.key), reason, baseHash, guard,
        async prepare({ document: before }) {
          if (changes.some((change) => !sameSceneValue(sceneValue(before, change.path), change.before))) {
            throw new Error('그사이 장면 값이 바뀌었습니다. scene_read로 다시 읽어 주세요.')
          }
          const after = applySceneValues(before, changes)
          const edits = sceneValueChanges(before, after)
          if (!edits.length) return []
          checks = await checkSceneDocument(after, { blobs: asset.blobs, checksOff: await readCheckSettings(asset) })
          const blocker = checks.find(({ level }) => level === 'block')
          if (blocker) throw new Error(blocker.text)
          const a = await renderOne(before, sceneTake(before, scope.takeId), scope.cut, asset.blobs, signal)
          const b = await renderOne(after, sceneTake(after, scope.takeId), scope.cut, asset.blobs, signal)
          images = [{ label: '편집 전', png: a.png }, { label: '편집 후', png: b.png }]
          checks = [...checks, ...b.checks]
          return edits
        }
      })
      return { text: JSON.stringify({ baseHash: saved?.bundle.afterHash ?? baseHash, changed: saved !== null, checks }), images }
    }))
  }
})
