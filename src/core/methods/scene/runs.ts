import { z } from 'zod'
import type { SceneDocument } from '../../../shared/scene'
import type { SceneRunDetail } from '../../../shared/sceneRuns'
import type { JsonValue } from '../../../shared/json'
import type { MethodRunComparisonContext, MethodRuns } from '../../method'
import { checkSceneDocument } from './checks'
import { sceneTake } from './document'
import { sceneRenderRequest } from './renderRequest'
import { sceneRenderer } from './renderRuns'
import { renderOne, scenePngUrl, scenePreviewTool, sceneReadTool, sceneSetTool } from './runTools'
import {
  applySceneValues, assertScenePaths, pathKey, sameSceneValue, scenePath, sceneRunValues, sceneScope, sceneValue,
  sceneValueChanges, type SceneScope
} from './runValues'

export const SCENE_STDIO_SCOPE = { kind: 'scene-stdio' }
const acceptSchema = z.object({
  picks: z.array(z.object({ path: scenePath, keep: z.enum(['ai', 'mine']) }).strict()).max(128)
}).strict()

function compareValues(base: SceneDocument, ai: SceneDocument, mine: SceneDocument, ctx: MethodRunComparisonContext, scope: SceneScope) {
  if (!ctx.mineEdits || ctx.blockedWhy || !sameSceneValue(base.model, mine.model) || mine.render) {
    throw new Error(ctx.blockedWhy || '실행을 시작한 뒤 모델이나 입력 작업본이 바뀌었습니다. 다시 요청해 주세요.')
  }
  return sceneRunValues(base, ai, mine, scope)
}

export const sceneRuns: MethodRuns<SceneDocument> = {
  async prepare(task, doc, ctx) {
    sceneRenderer()
    if (!doc || doc.render) throw new Error('장면의 재질 또는 조명과 카메라 작업본을 먼저 열어 주세요.')
    const scope = sceneScope.parse(task.payload)
    assertScenePaths(scope.paths, ctx.run.target.stageId)
    sceneRenderRequest(doc, sceneTake(doc, scope.takeId), [scope.cut])
    for (const path of scope.paths) sceneValue(doc, path)
    const blocker = (await checkSceneDocument(doc, ctx)).find(({ level }) => level === 'block')
    if (blocker) throw new Error(blocker.text)
    return {
      scope, permission: 'edit',
      prompt: [
        '3D 장면의 지정한 값만 고칩니다. scene_read로 현재 값과 해시를 읽고 scene_preview로 방향과 컷을 확인하세요.',
        'scene_set에는 현재 해시, 각 경로의 before와 after, 고치는 이유를 담으세요. 모델이나 파일은 직접 쓰지 않습니다.',
        `요청: ${scope.reason}`, `고칠 값: ${JSON.stringify(scope.paths)}`,
        `비교할 계획과 컷: ${scope.takeId} ${scope.cut.direction} ${scope.cut.frame} (컷은 0부터 셉니다)`,
        '끝에 남기는 말은 사람이 앱에서 읽습니다. 한국어로 짧게 씁니다.'
      ].join('\n')
    }
  },
  tools(scope) {
    if (sameSceneValue(scope, SCENE_STDIO_SCOPE)) return [scenePreviewTool]
    sceneScope.parse(scope)
    return [sceneReadTool, scenePreviewTool, sceneSetTool]
  },
  async compare(base, ai, mine, ctx) {
    const scope = sceneScope.parse(ctx.scope)
    const detail: SceneRunDetail = {
      kind: 'scene-edit', takeId: scope.takeId, cut: scope.cut, values: [], checks: [], blockedWhy: null, minePreview: null
    }
    const summary: { beforePreview: string | null; afterPreview: string | null } = { beforePreview: null, afterPreview: null }
    try {
      detail.values = compareValues(base, ai, mine, ctx, scope)
      const a = await renderOne(base, sceneTake(base, scope.takeId), scope.cut, ctx.blobs, new AbortController().signal)
      const b = sameSceneValue(ai, base) ? a : await renderOne(ai, sceneTake(ai, scope.takeId), scope.cut, ctx.blobs, new AbortController().signal)
      const m = sameSceneValue(mine, base) ? a : sameSceneValue(mine, ai) ? b
        : await renderOne(mine, sceneTake(mine, scope.takeId), scope.cut, ctx.blobs, new AbortController().signal)
      summary.beforePreview = scenePngUrl(a.png)
      summary.afterPreview = scenePngUrl(b.png)
      detail.minePreview = scenePngUrl(m.png)
      const combined = applySceneValues(mine, detail.values.filter(({ conflict }) => !conflict)
        .map(({ path, ai: after }) => ({ path, after: after as JsonValue })))
      detail.checks = [...b.checks, ...await checkSceneDocument(combined, ctx)]
    } catch (error) {
      detail.blockedWhy = error instanceof Error ? error.message : String(error)
    }
    return { summary, detail }
  },
  async take(base, ai, mine, raw, ctx) {
    const scope = sceneScope.parse(ctx.scope)
    const values = compareValues(base, ai, mine, ctx, scope)
    const { picks } = acceptSchema.parse(raw)
    const chosen = new Map(picks.map(({ path, keep }) => [pathKey(path), keep]))
    const conflicts = values.filter(({ conflict }) => conflict)
    if (picks.length !== conflicts.length || chosen.size !== conflicts.length || conflicts.some(({ path }) => !chosen.has(pathKey(path)))) {
      throw new Error('겹친 값마다 AI 것과 내 것 중 하나를 골라 주세요.')
    }
    const next = applySceneValues(mine, values.filter(({ path, conflict }) => !conflict || chosen.get(pathKey(path)) === 'ai')
      .map(({ path, ai: after }) => ({ path, after: after as JsonValue })))
    const blocker = (await checkSceneDocument(next, ctx)).find(({ level }) => level === 'block')
    if (blocker) throw new Error(blocker.text)
    return sceneValueChanges(mine, next)
  }
}
