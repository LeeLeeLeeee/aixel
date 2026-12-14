import { assetBodyTemplate, motionBodyNames, motionPartText } from '../../shared/bodyWords'
import { join } from 'node:path'
import { RUN_TOOL_LABELS } from '../../shared/runs'
import { isPictureRigIssue, reviewNoWords } from '../../shared/motions'
import { MANNEQUIN_REASON_CHECKS, MANNEQUIN_STAGE } from '../../shared/mannequin'
import { PALETTE_MATCH_TODO_GROUP, type CharacterTodo, type CharacterTodosView } from '../../shared/characterTodos'
import { DIRECTION_WORDS } from '../../shared/rig'
import type { StageCheck, StageDef, StageTarget } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import type { PixelDocument } from '../methods/pixel/document'
import { exists } from '../fsx'
import { findRigLayer } from '../methods/pixel/rigChanges'
import { readHold } from '../migrationHold'
import { documentHash, StageStore, type DraftFile, type InputRef } from '../stage'
import { PARTS, stageAsset, stageContextOf } from './character'
import { stageGraph } from './kinds'
import { pendingHandConflicts } from './modelMotion'
import { currentRejection, findMotions, modelMotionNotes, readMotionReview, readPoseRejections, readRigMotionChecks, sameSource } from './motions'
import { shortShapeStatus } from './shortShapes'
import { graphLock, stageChecks } from './state'
import { pixelTaskBase } from './taskCleanup'
import { activePoseInputs, resolveStageSource } from './taskInputs'

/**
 * The checks the stage screen shows for the stage's draft (stageChecks, the same function), as rows. A stage whose
 * draft is its newest confirmed version, or that has only versions, has nothing left to do.
 */
async function stageTodos(asset: AssetHandle, def: StageDef): Promise<CharacterTodo[]> {
  const ctx = stageContextOf(asset, def)
  if (!ctx) return []
  const stage = new StageStore<PixelDocument>(asset, def.id)
  const draft = await stage.hasDraft() ? await stage.readDraft() : null
  if (!draft || draft.origin?.pending) return []
  const latest = await stage.latestVersion()
  const confirmed = latest?.documentHash === documentHash(draft.document)
  // M50: a 모형 confirmed by the old 자동 맞춤 (차렷, the far leg hidden) still shows when it fails the leg checks.
  if (confirmed && def.id !== MANNEQUIN_STAGE) return []
  const base = await pixelTaskBase(ctx, draft).catch(() => null)
  const pose = activePoseInputs(ctx.id, draft.origin)
  const checkPose = pose && (ctx.id === PARTS || await resolveStageSource(asset, ctx.id, pose).catch(() => null)) ? pose : undefined
  const all = (await stageChecks(ctx, draft.document, draft.origin?.inputs ?? latest?.inputs ?? [], base ?? undefined, checkPose)).checks
  // M50 리뷰 2: a 모형 confirmed past its leg checks with a reason (`confirmNote`) has nothing left to fix.
  const noted = confirmed ? latest?.confirmNote?.checks ?? [] : []
  const checks = confirmed ? all.filter(({ id }) => (MANNEQUIN_REASON_CHECKS as readonly string[]).includes(id) && !noted.includes(id)) : all
  const { frames } = draft.document
  return checks.flatMap((check: StageCheck): CharacterTodo[] => {
    if (check.ok) return []
    const frameId = check.frameId ?? frames[0]?.id
    const index = frames.findIndex(({ id }) => id === frameId)
    const point = check.cells[0] ?? check.areas?.[0]
    const checkKey = `${check.id}:${check.frameId ?? ''}`
    // W66 L1: a row left without a value by an edit is fixed by 다시 검사, not by the editor.
    const recheck = check.amount === '다시 검사 필요'
    const legCheck = def.id === MANNEQUIN_STAGE && (MANNEQUIN_REASON_CHECKS as readonly string[]).includes(check.id)
    const palette = check.level === 'notice' ? /^paletteMatch-([0-9a-f]{6})-([0-9a-f]{6})$/i.exec(check.id) : null
    const problem = confirmed ? `확정한 모형이 그림과 어긋납니다: ${check.text}`
      : palette ? `디자인 #${palette[1]} → 팔레트 #${palette[2]} · ${check.cellCount}칸`
      : `${check.label} · ${check.text}${check.amount ? ` (${check.amount})` : ''}`
    return [{
      id: `${def.id}:${checkKey}`, status: check.level, stageId: def.id, stage: def.label,
      ...(index >= 0 && { cut: String(index + 1) }),
      problem,
      remedy: recheck ? '다시 검사' : legCheck ? '단계에서 AI로 모형 맞추기' : def.editable ? '편집기에서 손질' : '단계에서 검사 결과 보기',
      group: { key: palette ? PALETTE_MATCH_TODO_GROUP : `check:${check.id}`, label: check.label },
      // M50 리뷰 3: the leg checks are fixed on the stage (「AI로 모형 맞추기」), so their row opens the stage, not the editor.
      focus: { kind: 'check', checkKey, frameId, editor: def.editable && !legCheck && !recheck, ...(recheck && { recheck }),
        ...(point && frameId && { cell: { frameId, x: point.x, y: point.y, partId: null } }) }
    }]
  })
}

// Older saves kept some cut numbers only in the Korean message.
function savedCut(text: string): number | undefined {
  const number = text.match(/컷\s+(\d+)|\b(\d+)번 컷/)
  return number ? Number(number[1] ?? number[2]) : undefined
}

async function lastMotionChecks(stage: StageStore<PixelDocument>, draft: DraftFile<PixelDocument>, source: InputRef, rig: boolean) {
  const [hasRig, hasReview] = await Promise.all([
    rig && exists(join(stage.dir, 'rig-checks')), exists(join(stage.dir, 'reviews'))
  ])
  let checks = hasRig ? await readRigMotionChecks(stage, draft.document, source) : undefined
  let reviewDoc = draft.document
  let review = hasReview ? await readMotionReview(stage, documentHash(reviewDoc), source) : null
  if ((hasRig && !checks) || (hasReview && !review)) {
    // Only reuse a result from the same draft's edit history and pinned source.
    for await (const prior of stage.earlierDocuments(draft)) {
      if (hasRig && !checks) checks = await readRigMotionChecks(stage, prior, source)
      if (hasReview && !review) {
        review = await readMotionReview(stage, documentHash(prior), source)
        if (review) reviewDoc = prior
      }
      if ((!hasRig || checks) && (!hasReview || review)) break
    }
  }
  return { checks, review, reviewDoc }
}

async function motionTodos(asset: AssetHandle, { stage, settings }: Awaited<ReturnType<typeof findMotions>>[number]) {
  const draft = await stage.hasDraft() ? await stage.readDraft() : null
  const document = draft?.document
  const used = draft?.origin?.inputs[0] ?? settings.source
  const label = settings.dir ? `${settings.of ?? settings.request.name} (${DIRECTION_WORDS[settings.dir]})` : settings.request.name
  const base = { stageId: stage.stageId, stage: label }
  const frames = document?.frames ?? []
  const rows: CharacterTodo[] = []
  const rig = settings.plan.kind === 'rig'
  const { checks, review, reviewDoc } = draft ? await lastMotionChecks(stage, draft, used, rig) : {}
  // The outline check saves one item per cell (`컷 n · 부위 · 칸 (x, y) — 고칠 말`): one row per cut, its first cell opens.
  const grouped = new Map<string, { row: CharacterTodo; hows: Map<string, number> }>()
  // Other rules save one item per part: one row per cut and rule, its first item's words.
  const ruled = new Map<string, { row: CharacterTodo; count: number }>()
  checks?.forEach((check, index) => {
    const targetFrame = check.cell?.frameId ?? check.frameId
    const cut = targetFrame ? frames.findIndex(({ id }) => id === targetFrame) + 1 : savedCut(check.text)
    if (targetFrame && !cut) return
    const frameId = targetFrame ?? (cut ? frames[cut - 1]?.id : undefined)
    const status = check.notice ? 'notice' : !check.recheck && isPictureRigIssue(check) ? 'waivable' : 'block'
    const row: CharacterTodo = {
      ...base, id: `${stage.stageId}:check:${index}`, status,
      ...(cut && { cut: String(cut) }),
      problem: check.text, remedy: '편집기에서 손질한 뒤 다시 검토',
      focus: { kind: 'check', frameId, cell: check.cell, editor: true }
    }
    const cell = check.cell && check.text.match(/^컷 \d+ · .+? · 칸 \(\d+, \d+\) — (.+)$/s)
    if (!cell && check.rule) {
      const key = `${status}:${frameId ?? ''}:${check.rule}`
      const same = ruled.get(key)
      if (same) return void (same.count += 1)
      // The group's title is the rule's words; counts and cell lists stay in each row's own text.
      const words = check.text.replace(/^(?:\d+번: |컷 \d+ · )/, '')
      const endTitle = check.rule === 'end' && words.replace(/^(?:\d+, )+\d+번: /, '')
        .replace(/\((?:앞 숫자|뒤 숫자)[^)]*\)/g, '').split('. ', 1)[0].replace(/ — .*$/s, '')
      const label = endTitle || words.replace(/\s*(?:—.*|\d+개.*|\(.*)$/s, '') || words
      const first = { row: { ...row, id: `${stage.stageId}:rule:${key}`, group: { key: `rule:${status}:${check.rule}`, label } }, count: 1 }
      ruled.set(key, first)
      return rows.push(first.row)
    }
    if (!cell) return rows.push(row)
    const how = cell[1]
    const key = `${status}:${frameId}:outline`
    const group = grouped.get(key) ?? { row: { ...row, id: `${stage.stageId}:check:${key}`, group: { key: `outline:${status}`, label: '외곽선 칸' } }, hows: new Map<string, number>() }
    if (!grouped.has(key)) {
      grouped.set(key, group)
      rows.push(group.row)
    }
    group.hows.set(how, (group.hows.get(how) ?? 0) + 1)
  })
  for (const { row, hows } of grouped.values()) {
    const counts = [...hows].sort((a, b) => b[1] - a[1])
    const cells = counts.reduce((sum, [, n]) => sum + n, 0)
    row.problem = `외곽선 ${cells}칸 — ${counts[0][0]}${counts.length > 1 ? ` 외 ${counts.length - 1}가지` : ''}`
  }
  for (const { row, count } of ruled.values()) if (count > 1) row.problem = `${row.problem} 외 ${count - 1}곳`

  // 2판 2-2: a review that said 「아니요」 stays on the draft it saw (confirming past it needs a reason).
  const saidNo = review && reviewDoc === document ? reviewNoWords(review.report) : null
  if (saidNo) rows.push({
    ...base, id: `${stage.stageId}:review-no`, status: 'waivable',
    problem: `${RUN_TOOL_LABELS[review!.tool]} 그림 검토가 ${saidNo}를 냈습니다.`,
    remedy: '편집기에서 손질한 뒤 다시 검토하거나, 까닭을 적고 확정', focus: { kind: 'status' }
  })
  if (review && reviewDoc) {
    const issues = new Set<string>()
    // Picture reviews already store both passes in this format. The first section repeats matching findings.
    const passes = review.report.split(/^\d+번째 보기 · /m).slice(1)
    for (const pass of passes) {
      for (const [, number, problem] of pass.matchAll(/^- (\d+)번 컷 · (.+?) \((?:바로 보임|작은 문제)\)$/gm)) {
        const frameId = reviewDoc.frames[Number(number) - 1]?.id
        const cut = frameId ? frames.findIndex(({ id }) => id === frameId) + 1 : 0
        if (!cut) continue
        const id = `${frameId}:${problem}`
        if (issues.has(id)) continue
        issues.add(id)
        rows.push({ ...base, id: `${stage.stageId}:review:${id}`, status: 'notice', cut: String(cut),
          problem: `그림 검토 · ${problem}`, remedy: '편집기에서 컷을 확인한 뒤 다시 검토',
          group: { key: `review:${problem}`, label: `그림 검토 · ${problem}` },
          focus: { kind: 'check', frameId, editor: true } })
      }
    }
  }

  const poseReviews = rig ? await readPoseRejections(stage) : []
  if (rig && (!draft || !sameSource(used, settings.source))) {
    const rejection = await currentRejection(stage, settings, draft, poseReviews)
    if (rejection) {
      const cut = savedCut(rejection.note)
      rows.push({
        ...base, id: `${stage.stageId}:pose`, status: 'decision', runId: rejection.runId, ...(cut && { cut: String(cut) }),
        problem: `${RUN_TOOL_LABELS[rejection.tool]} 자세 검토가 짓기를 거절했습니다. ${rejection.note}`,
        remedy: '계획을 고쳐 다시 검토받거나, 검토를 넘기고 그래도 짓기', focus: { kind: 'status' }
      })
    }
  }

  const { model } = settings
  if (model) {
    const template = assetBodyTemplate(asset.meta)
    const names = motionBodyNames(template)
    model.blocks?.forEach((problem, index) => {
      const cut = savedCut(problem)
      rows.push({ ...base, id: `${stage.stageId}:plan:${index}`, status: 'block', ...(cut && { cut: String(cut) }),
        problem: motionPartText(problem, names), remedy: '내 동작에서 자세를 고친 뒤 새 판 받기', focus: { kind: 'plan', cut } })
    })
    modelMotionNotes(model, template, settings.plan.rig?.travel).forEach((problem, index) => rows.push({
      ...base, id: `${stage.stageId}:note:${index}`, status: 'notice', problem,
      remedy: '동작 계획에서 알림 보기', focus: { kind: 'plan' }
    }))
    model.cutIds.forEach((id, index) => (model.cutNotes[id] ?? []).map((text) => motionPartText(text, names)).forEach((problem, note) => rows.push({
      ...base, id: `${stage.stageId}:cut:${id}:${note}`, status: 'notice', cut: String(index + 1), problem,
      remedy: '컷 미리보기에서 자세 확인', group: { key: `cut-note:${problem.replace(/\d+/g, '#')}`, label: problem }, focus: { kind: 'plan', cut: index + 1 }
    })))
    const conflicts = document ? await pendingHandConflicts(asset, model, document).catch(() => []) : []
    for (const { cutId, number } of conflicts) rows.push({
      ...base, id: `${stage.stageId}:conflict:${cutId}`, status: 'decision', cut: String(number),
      problem: '손으로 놓은 컷의 자세가 새 판에서 바뀌었습니다.',
      remedy: '손으로 놓은 컷 유지 또는 모형으로 다시 짓기', group: { key: 'conflict', label: '손으로 놓은 컷의 자세가 새 판에서 바뀜' }, focus: { kind: 'conflict', cutId }
    })
    const layer = document ? findRigLayer(document) : null
    for (const group of model.shapes ?? []) {
      const shape = shortShapeStatus(settings, group, layer, names)
      if (shape.touched && shape.attached) continue
      const remedy = !document ? '컷을 지은 뒤 새 모양 붙이기'
        : !shape.attached ? '모양 붙여 다시 짓기'
          : 'AI가 먼저 그리기 또는 편집기에서 모양 손질'
      rows.push({ ...base, id: `${stage.stageId}:shape:${group.key}`, status: 'notice', cut: shape.cuts.join(', '),
        problem: `꺾여서 다시 그릴 부위 · ${shape.label}`, remedy, focus: { kind: 'shape', key: group.key },
        group: { key: `shape:${remedy}`, label: '꺾여서 다시 그릴 부위' } })
    }
  }
  // A confirmed motion keeps its draft: its old checks and notices have nothing left to do. W60m (audit-w60k 하 1): nor
  // the 「꺾여서 다시 그릴 부위」 the person confirmed as drawn (not a must-fix of a confirmed 판).
  const latest = await stage.latestVersion()
  const confirmed = !!draft && latest?.documentHash === documentHash(draft.document)
  const open = confirmed ? rows.filter((row) => row.status !== 'notice' && row.focus.kind !== 'check' && row.focus.kind !== 'shape' && row.id !== `${stage.stageId}:review-no`) : rows
  if (latest?.pictureIssueOverride) open.push({
    ...base, id: `${stage.stageId}:picture-override:v${latest.version}`, status: 'notice',
    problem: `${latest.version}판에 그림 검사 지적 ${latest.pictureIssueOverride.count}건을 남긴 채 확정했습니다.`,
    remedy: '동작에서 검사 지적 보기', focus: { kind: 'status' }
  })
  return { label, stageId: stage.stageId, rows: open, poseReviewRuns: poseReviews.map(({ runId }) => runId) }
}

/** When the stage's draft or versions last changed: a stopped run older than this was dealt with another way. */
async function lastChange(stage: StageStore<PixelDocument>): Promise<string | null> {
  const [draft, latest] = await Promise.all([stage.hasDraft().then((has) => has ? stage.readDraft() : null), stage.latestVersion()])
  const edit = draft?.history.done.at(-1)
  const times = [draft?.createdAt, edit && (await stage.readEdit(edit)).at, latest?.committedAt]
  return times.filter((time): time is string => !!time).sort().at(-1) ?? null
}

export async function listCharacterTodos(target: Omit<StageTarget, 'stageId'>): Promise<CharacterTodosView> {
  const asset = await stageAsset(target)
  if (asset.meta.kind !== 'character') return { rows: [], stageLabels: {}, changedAt: {}, poseReviewRuns: [] }
  return graphLock(asset, async () => characterTodos(await stageAsset(target)))
}

async function characterTodos(asset: AssetHandle): Promise<CharacterTodosView> {
  if (await readHold(asset.dir)) return { rows: [], stageLabels: {}, changedAt: {}, poseReviewRuns: [] }
  const [graph, motions] = await Promise.all([stageGraph(asset), findMotions(asset)])
  const stageIds = [...graph.stages.map(({ id }) => id), ...motions.map(({ stage }) => stage.stageId)]
  const [stages, motionItems, changes] = await Promise.all([
    asset.meta.method === 'pixel' ? Promise.all(graph.stages.map((def) => stageTodos(asset, def).catch((error: unknown): CharacterTodo[] => [{
      id: `${def.id}:unread`, status: 'block', stageId: def.id, stage: def.label,
      problem: `검사를 읽지 못했습니다. ${error instanceof Error ? error.message : String(error)}`,
      remedy: '단계 화면에서 확인', focus: { kind: 'status' }
    }]))) : [],
    Promise.all(motions.map((motion) => motionTodos(asset, motion))),
    Promise.all(stageIds.map((id) => lastChange(new StageStore<PixelDocument>(asset, id))))
  ])
  return {
    changedAt: Object.fromEntries(stageIds.flatMap((id, index) => changes[index] ? [[id, changes[index]]] : [])),
    rows: [...stages.flat(), ...motionItems.flatMap(({ rows }) => rows)],
    stageLabels: Object.fromEntries([
      ...graph.stages.map(({ id, label }) => [id, label]),
      ...motionItems.map(({ stageId, label }) => [stageId, label])
    ]),
    poseReviewRuns: motionItems.flatMap(({ poseReviewRuns }) => poseReviewRuns)
  }
}
