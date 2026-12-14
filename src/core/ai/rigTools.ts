/**
 * Rig tools on the same MCP server as `pixel_*` (docs/contracts/m5-rig.md 4절, `RIG_TOOLS`). Edit tools keep the
 * eight promises of plan 6-4 the way the pixel tools do: `before` values and `baseHash` are checked, a call applies
 * all or nothing, `pixel_undo` undoes it, the answer carries before/after pictures, and the key bounds it, by the
 * parts and cuts that really change (`rigScope`), not only the ones named in the call.
 */
import { z } from 'zod'
import { applyValueChange, isValueChange, type EditChange } from '../edits'
import type { MethodContext } from '../method'
import type { PixelDocument, Point, RigPartLayer, RigPose } from '../methods/pixel/document'
import { setRamp } from '../methods/pixel/docChanges'
import { PREVIEW_KINDS, renderFrame, rigDrawOrder } from '../methods/pixel/render'
import {
  assertAppliedRigGuides,
  cutNumbers,
  cutsUsingShape,
  findRigLayer,
  moveCells,
  paintShape,
  rebuildCuts,
  setJoints,
  setSkeleton,
  setupGuideState,
  setPartOrder,
  setPartPoint,
  setPlacement,
  type BuildOutput
} from '../methods/pixel/rigChanges'
import { rigScope, scopeProblem } from '../methods/pixel/rigScope'
import { decodePng, pixelAt } from '../png'
import { documentHash } from '../stage'
import { readMotion } from '../stages/motions'
import type { RigMotionPlan } from '../../shared/rig'
import {
  assertBase,
  assertCut,
  assertLive,
  assetArg,
  author,
  baseHashArg,
  colorOrClear,
  defineTool,
  describeCuts,
  frameArg,
  frameOf,
  hex,
  int,
  png,
  reasonArg,
  requireEdit,
  save,
  target,
  withPictures,
  type AiTool,
  type Target,
  type ToolContext,
  type ToolOutput
} from './toolBase'
import { autoScale, enlarge, sideBySide, textGrid } from './view'

/** Which rig stage a key's stage is. */
export type RigStageKind = 'joints' | 'parts' | 'directions' | 'motion' | 'other'

export function rigStageKind(stageId: string): RigStageKind {
  if (stageId === '05-joints') return 'joints'
  if (stageId === '06-parts' || stageId.startsWith('08-parts-')) return 'parts'
  if (stageId === '07-directions') return 'directions'
  if (stageId.startsWith('motion-')) return 'motion'
  return 'other'
}

const STAGE_WORDS: Record<RigStageKind, string> = { joints: '관절', parts: '부위', directions: '방향', motion: '리그 동작', other: '이 단계' }

function requireStage(ctx: ToolContext, allowed: RigStageKind[], tool: string): RigStageKind {
  const kind = rigStageKind(ctx.key.stageId)
  if (!allowed.includes(kind)) throw new Error(`${tool}는 ${allowed.map((k) => STAGE_WORDS[k]).join(', ')}에서만 씁니다(이 실행: ${STAGE_WORDS[kind]})`)
  return kind
}

function rigOf(doc: PixelDocument): RigPartLayer {
  const layer = findRigLayer(doc)
  if (!layer) throw new Error('이 문서에는 부위 레이어가 없습니다')
  return layer
}

const point = z.object({ x: int, y: int }).strict()
const pointEdit = z.object({ before: point, after: point }).strict()

/** The document after value changes, to find what really changes before anything is saved. */
function preview(doc: PixelDocument, changes: EditChange[]): PixelDocument {
  return changes.filter(isValueChange).reduce((d, c) => applyValueChange(d, c, 'forward'), doc)
}

/** Refuses edits whose real change leaves the key's parts and cuts (promise 8). */
function assertScope(ctx: ToolContext, doc: PixelDocument, changes: EditChange[]): Set<string> {
  const scope = rigScope(doc, preview(doc, changes))
  const problem = scopeProblem(doc, scope, { parts: ctx.key.parts, cuts: ctx.key.cuts })
  if (problem) throw new Error(problem)
  return scope.cuts
}

/** Saves one rig edit bundle and answers with the changed cuts before and after (promise 5). */
async function applyRig(ctx: ToolContext, t: Target, doc: PixelDocument, args: { baseHash: string; reason: string }, changes: EditChange[], what: string, notes: string[] = []): Promise<ToolOutput> {
  if (changes.length === 0) return { text: `바뀐 것이 없습니다. 문서 해시 그대로: ${args.baseHash}`, images: [] }
  const cuts = [...assertScope(ctx, doc, changes)]
  const saved = await save(ctx, () => t.stage.saveEdit({ author: author(ctx.key), reason: args.reason, baseHash: args.baseHash, changes, guard: () => assertLive(ctx) }))
  if (!saved) return { text: `바뀐 것이 없습니다. 문서 해시 그대로: ${args.baseHash}`, images: [] }
  const shown = doc.frames.filter((f) => cuts.includes(f.id)).slice(0, 4)
  const text = [
    `고쳤습니다: ${what}`,
    `바뀐 컷: ${cuts.length > 0 ? cutNumbers(doc, cuts) : '없음(그림은 그대로)'}`,
    `편집 ID ${saved.bundle.id} · 이유 「${saved.bundle.reason}」`,
    `새 문서 해시(다음 편집의 baseHash): ${saved.bundle.afterHash}`,
    ...notes
  ]
  return withPictures(text, '그림: 컷마다 왼쪽 바꾸기 전, 오른쪽 바꾼 뒤. 되돌리려면 pixel_undo.', async () => {
    const s = autoScale(doc.width * 2, doc.height, 768)
    const images = []
    for (const frame of shown) {
      const before = await renderFrame(doc, t.ctx, frame.id, PREVIEW_KINDS)
      const after = await renderFrame(saved.document, t.ctx, frame.id, PREVIEW_KINDS)
      images.push({ label: `컷 ${doc.frames.indexOf(frame) + 1} 전후`, png: png(sideBySide([enlarge(before, s), enlarge(after, s)], s * 2)) })
    }
    return images
  })
}

const editArgs = { asset: assetArg, baseHash: baseHashArg, reason: reasonArg }

async function draftDoc(ctx: ToolContext, assetId: string | undefined): Promise<{ t: Target; doc: PixelDocument }> {
  const t = await target(ctx, assetId)
  return { t, doc: (await t.stage.readDraft()).document }
}

async function guideStateForEdit(ctx: ToolContext, t: Target) {
  const { stageId } = ctx.key
  if (stageId !== '06-parts') return setupGuideState(stageId)
  const { document, origin } = await t.versions.readDraft()
  const state = setupGuideState(stageId, origin?.pose)
  assertAppliedRigGuides(rigOf(document), state)
  return state
}

// ---------- reading ----------

function describeRig(doc: PixelDocument, layer: RigPartLayer): string[] {
  const shapesOf = (partId: string): string =>
    layer.shapes
      .filter((s) => s.partId === partId)
      .map((s) => {
        const marks = [s.angle ? `${s.angle}°` : '', s.touched ? '손질함' : '', s.hidden ? `가려진 곳 ${s.hidden.state} 빈 칸 ${s.hidden.emptyCells}` : '']
        const used = cutsUsingShape(doc, layer, s.id)
        return `${s.id}${marks.some(Boolean) ? `(${marks.filter(Boolean).join(', ')})` : ''}${used.length > 0 ? ` 컷 ${cutNumbers(doc, used)}` : ''}`
      })
      .join('; ')
  const lines = layer.parts.map((p, i) => `${i}. ${p.id} "${p.name}" 부모 ${p.parent ?? '없음'} · 앵커 (${p.anchor.x},${p.anchor.y}) · 기준점 (${p.pivot.x},${p.pivot.y})${p.role && p.role !== 'body' ? ` · ${p.role}` : ''} · 모양: ${shapesOf(p.id)}`)
  const out = [`부위(앞뒤 순서: 0이 맨 뒤):`, ...lines]
  const sk = layer.skeleton
  if (sk) {
    out.push(`관절(05): 몸 ${sk.body ?? '정하지 않음'} · 바닥 y ${sk.groundY} · 키 ${sk.height}`)
    out.push(`뼈: ${sk.bones.map((b) => `${b.id}(${b.pivot.x},${b.pivot.y})`).join(' ')}`)
    out.push(`IK 끝: ${Object.entries(sk.ik).map(([k, c]) => `${k}(${c.end.x},${c.end.y})`).join(' ') || '없음'} · 끝 칸: ${Object.entries(sk.tips).map(([k, p]) => `${k}(${p.x},${p.y})`).join(' ') || '없음'}`)
  }
  if (layer.needsRebuild && layer.needsRebuild.length > 0) out.push(`자세를 다시 지어야 하는 컷: ${cutNumbers(doc, layer.needsRebuild)}`)
  return out
}

const readTool = defineTool({
  name: 'rig_read',
  title: '부위 리그 읽기',
  description:
    '부위 트리, 앵커와 기준점, 앞뒤 순서, 모양 목록(각도, 손질 여부, 가려진 곳 상태, 쓰는 컷), 관절, 한 컷의 자리와 자세를 읽습니다. ' +
    '크게 그린 그림과, shapeIds로 고른 모양마다 칸 색 글자 격자를 줍니다. 모양을 칠하기 전에 그 격자의 색을 before로 씁니다.',
  readOnly: true,
  input: {
    asset: assetArg,
    frame: frameArg,
    shapeIds: z.array(z.string()).max(8).optional().describe('칸 격자로 읽을 모양 ID'),
    scale: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8)]).optional()
  },
  async run(ctx, args) {
    const { t, doc } = await draftDoc(ctx, args.asset)
    const layer = rigOf(doc)
    const frameId = frameOf(doc, args.frame)
    const placements = rigDrawOrder(layer.parts.map((p) => p.id), layer.frames[frameId] ?? [])
    const pose = layer.poses?.[frameId]
    const text = [
      `${t.asset.meta.name} · ${STAGE_WORDS[rigStageKind(ctx.key.stageId)]} · 문서 해시(baseHash): ${documentHash(doc)}`,
      `컷(순번. 컷 ID · 시간 · 동작):\n${describeCuts(doc)}`,
      ...(ctx.key.cuts ? [`이 실행이 고칠 수 있는 컷: ${cutNumbers(doc, ctx.key.cuts)}`] : []),
      ...(ctx.key.parts ? [`이 실행이 고칠 수 있는 부위: ${ctx.key.parts.join(', ')}`] : []),
      ...describeRig(doc, layer),
      `컷 ${doc.frames.findIndex((f) => f.id === frameId) + 1}(${frameId})의 자리(뒤부터): ${placements.map((p) => `${p.partId}=${p.shapeId} (${p.x},${p.y}) z${p.z}${p.offset ? ' 부모 따름' : ''}`).join(' | ') || '없음'}`,
      `이 컷의 자세: ${pose ? JSON.stringify(pose) : '없음(손으로 놓은 컷)'}`,
      ...(doc.ramps && doc.ramps.length > 0 ? [`램프: ${doc.ramps.map((r) => `${r.name}[${r.colors.join(' ')}]`).join(' ')}`] : [])
    ]
    const s = args.scale ?? autoScale(doc.width, doc.height)
    const images = [{ label: `컷 ${frameId} ×${s}`, png: png(enlarge(await renderFrame(doc, t.ctx, frameId, PREVIEW_KINDS), s)) }]
    for (const shapeId of args.shapeIds ?? []) {
      const shape = layer.shapes.find((sh) => sh.id === shapeId)
      if (!shape) throw new Error(`없는 모양: ${shapeId}`)
      const image = decodePng(await t.ctx.blobs.get(shape.image))
      text.push(`모양 ${shapeId} 칸 격자(모양 그림 좌표, 기준점 ${shape.pivot ? `(${shape.pivot.x},${shape.pivot.y})` : '없음'}):`)
      text.push(textGrid(image, doc.palette, { x: 0, y: 0, width: image.width, height: image.height }))
      const ss = autoScale(image.width, image.height, 256)
      images.push({ label: `모양 ${shapeId} ×${ss}`, png: png(enlarge(image, ss)) })
    }
    return { text: text.join('\n'), images }
  }
})

/** Which part, shape and shape cell drew a canvas cell in a cut, front first (the first one is what shows). */
export async function whereCell(doc: PixelDocument, ctx: MethodContext, layer: RigPartLayer, frameId: string, at: Point): Promise<{ partId: string; shapeId: string; x: number; y: number; color: string }[]> {
  const order = rigDrawOrder(layer.parts.map((p) => p.id), layer.frames[frameId] ?? []).reverse()
  const out = []
  for (const p of order) {
    const shape = layer.shapes.find((s) => s.id === p.shapeId)
    if (!shape) continue
    const image = decodePng(await ctx.blobs.get(shape.image))
    const x = at.x - p.x
    const y = at.y - p.y
    if (x < 0 || y < 0 || x >= image.width || y >= image.height) continue
    const color = pixelAt(image, x, y)
    if (color) out.push({ partId: p.partId, shapeId: p.shapeId, x, y, color })
  }
  return out
}

const whereTool = defineTool({
  name: 'rig_where',
  title: '칸을 누가 그렸나',
  description: '한 컷의 캔버스 칸을 어느 부위, 어느 모양의 어느 칸이 그렸는지 줍니다. 앞에 보이는 것이 먼저이고, 그 밑에 가려진 부위도 이어서 적습니다.',
  readOnly: true,
  input: { asset: assetArg, frame: frameArg, x: int.min(0), y: int.min(0) },
  async run(ctx, args) {
    const { t, doc } = await draftDoc(ctx, args.asset)
    const layer = rigOf(doc)
    const frameId = frameOf(doc, args.frame)
    const hits = await whereCell(doc, t.ctx, layer, frameId, { x: args.x, y: args.y })
    if (hits.length === 0) return { text: `(${args.x}, ${args.y})에는 부위가 그린 칸이 없습니다`, images: [] }
    const lines = hits.map((h, i) => `${i === 0 ? '보임' : '가려짐'} ${h.partId} · 모양 ${h.shapeId} 칸 (${h.x}, ${h.y}) · ${h.color}`)
    return { text: [`컷 ${frameId} (${args.x}, ${args.y}):`, ...lines].join('\n'), images: [] }
  }
})

const checksTool = defineTool({
  name: 'rig_checks',
  title: '부위 리그 검사',
  description: '문서에서 바로 셀 수 있는 리그 검사를 줍니다: 06 합친 그림이 기준 그림과 같은지, 빈 부위, 가려진 곳을 덜 채운 모양, 다시 지어야 하는 컷. Python 검사(관절, 휨, 다른 모델 판단)는 단계 검사에 있습니다.',
  readOnly: true,
  input: { asset: assetArg, frame: frameArg },
  async run(ctx, args) {
    const { t, doc } = await draftDoc(ctx, args.asset)
    const layer = rigOf(doc)
    const frameId = frameOf(doc, args.frame)
    const lines: string[] = []
    let blocking = false
    const reference = doc.layers.find((l) => l.kind === 'reference')
    if (rigStageKind(ctx.key.stageId) === 'parts' && reference) {
      const rig = await renderFrame(doc, t.ctx, frameId, ['rig-part'])
      const base = await renderFrame({ ...doc, layers: [{ ...reference, visible: true }] }, t.ctx, frameId, ['reference'])
      let diff = 0
      for (let y = 0; y < doc.height; y++) for (let x = 0; x < doc.width; x++) if (pixelAt(rig, x, y) !== pixelAt(base, x, y)) diff++
      if (diff > 0) blocking = true
      lines.push(`${diff > 0 ? '막음' : '통과'} 합친 그림: 기준 그림과 다른 칸 ${diff}개`)
    }
    for (const part of layer.parts) {
      if (!(layer.frames[frameId] ?? []).some((p) => p.partId === part.id)) lines.push(`알림 빈 부위: ${part.id}는 이 컷에 없습니다`)
    }
    for (const shape of layer.shapes) {
      if (shape.hidden && shape.hidden.emptyCells > 0) lines.push(`알림 가려진 곳: ${shape.id} 빈 칸 ${shape.hidden.emptyCells}개(${shape.hidden.state})`)
    }
    if (layer.needsRebuild && layer.needsRebuild.length > 0) lines.push(`알림 다시 짓기: 컷 ${cutNumbers(doc, layer.needsRebuild)}의 자세를 다시 지어야 합니다`)
    return { text: lines.length > 0 ? lines.join('\n') : '찾은 문제가 없습니다', images: [], blocking }
  }
})

// ---------- editing ----------

const setJointsTool = defineTool({
  name: 'rig_set_joints',
  title: '관절 옮기기',
  description: '관절에서 뼈 관절(pivots), IK 끝(ends), 끝 칸(tips)을 이름으로 옮깁니다. 이름마다 지금 칸(before)과 옮길 칸(after)을 줍니다.',
  readOnly: false,
  input: { ...editArgs, pivots: z.record(z.string(), pointEdit).optional(), ends: z.record(z.string(), pointEdit).optional(), tips: z.record(z.string(), pointEdit).optional() },
  async run(ctx, args) {
    requireEdit(ctx)
    requireStage(ctx, ['joints'], 'rig_set_joints')
    const { t, doc } = await draftDoc(ctx, args.asset)
    assertBase(doc, args.baseHash)
    const changes = setJoints(doc, rigOf(doc).id, { pivots: args.pivots, ends: args.ends, tips: args.tips })
    const n = Object.keys(args.pivots ?? {}).length + Object.keys(args.ends ?? {}).length + Object.keys(args.tips ?? {}).length
    return applyRig(ctx, t, doc, args, changes, `관절 ${n}개`)
  }
})

const setSkeletonTool = defineTool({
  name: 'rig_set_skeleton',
  title: '뼈 목록 쓰기',
  description:
    '직접 구성 몸의 05에서 뼈 목록 전체를 한 번에 씁니다(부모가 앞, 뿌리 하나). 뼈마다 id, 부모, 관절 칸, 자식도 IK 끝도 없으면 끝 칸, 옆(near/far/centre). ' +
    '짝 뼈는 이름에 near나 far를 넣고 다른 쪽은 그 낱말만 다릅니다(한쪽만 그려져도 leg_near_up처럼). 두 마디 다리는 ik에 이름, 위아래 뼈, 끝 칸, 굽는 쪽(1이면 가운데 관절이 + 각도 쪽, rig_pose의 +와 같은 쪽)을 줍니다. ' +
    '하나라도 틀리면 까닭을 모두 적어 아무것도 바꾸지 않습니다. 두발과 네발은 rig_set_joints를 씁니다.',
  readOnly: false,
  input: {
    ...editArgs,
    bones: z.array(z.object({
      id: z.string(), parent: z.string().nullable(), pivot: point, tip: point.optional(), side: z.enum(['near', 'far', 'centre']).optional()
    }).strict()).min(1).max(200),
    ik: z.record(z.string(), z.object({ upper: z.string(), lower: z.string(), end: point, bend: z.union([z.literal(1), z.literal(-1)]) }).strict()).optional()
  },
  async run(ctx, args) {
    requireEdit(ctx)
    requireStage(ctx, ['joints'], 'rig_set_skeleton')
    const { t, doc } = await draftDoc(ctx, args.asset)
    assertBase(doc, args.baseHash)
    const ik = Object.fromEntries(Object.entries(args.ik ?? {}).map(([name, c]) => [name, { bones: [c.upper, c.lower] as [string, string], end: c.end, bend: c.bend }]))
    const changes = setSkeleton(doc, rigOf(doc).id, { bones: args.bones, ik })
    return applyRig(ctx, t, doc, args, changes, `뼈 ${args.bones.length}개, IK ${Object.keys(ik).length}개`)
  }
})

const shapeCellsTool = defineTool({
  name: 'rig_shape_cells',
  title: '모양 칸 칠하기',
  description:
    '모양 그림의 칸을 칠합니다(모양 그림 좌표). 기준 자세는 가려진 칸만 칠할 수 있습니다. 울타리 안의 가려진 빈칸은 지금 모양 밖의 좌표도 쓸 수 있습니다. 리그 동작에서는 모양이 「손질함」이 되고, 그 모양을 쓰는 모든 컷이 함께 바뀝니다. ' +
    '범위 밖 컷도 쓰는 모양이면 거절합니다.',
  readOnly: false,
  input: { ...editArgs, shapeId: z.string(), cells: z.array(z.object({ x: int, y: int, before: colorOrClear, after: colorOrClear }).strict()).min(1).max(4096) },
  async run(ctx, args) {
    requireEdit(ctx)
    const kind = requireStage(ctx, ['parts', 'motion'], 'rig_shape_cells')
    const { t, doc } = await draftDoc(ctx, args.asset)
    assertBase(doc, args.baseHash)
    const changes = await paintShape(doc, t.ctx, rigOf(doc).id, args.shapeId, args.cells, {
      mode: kind === 'parts' ? 'setup' : 'motion', guideState: await guideStateForEdit(ctx, t)
    })
    return applyRig(ctx, t, doc, args, changes, `모양 ${args.shapeId} ${args.cells.length}칸`)
  }
})

const moveCellsTool = defineTool({
  name: 'rig_move_cells',
  title: '칸을 다른 부위로',
  description: '06에서 기준 그림의 캔버스 칸을 다른 부위로 넘깁니다. 칸마다 지금 주인(from)을 줍니다. 합친 그림이 한 칸이라도 바뀌면 거절합니다. 주는 부위와 받는 부위가 모두 범위 안이어야 합니다.',
  readOnly: false,
  input: { ...editArgs, frame: frameArg, to: z.string(), cells: z.array(z.object({ x: int.min(0), y: int.min(0), from: z.string() }).strict()).min(1).max(4096) },
  async run(ctx, args) {
    requireEdit(ctx)
    requireStage(ctx, ['parts'], 'rig_move_cells')
    const { t, doc } = await draftDoc(ctx, args.asset)
    assertBase(doc, args.baseHash)
    const frameId = frameOf(doc, args.frame)
    const guideState = frameId === doc.frames[0]?.id ? await guideStateForEdit(ctx, t) : undefined
    const changes = await moveCells(doc, t.ctx, rigOf(doc).id, frameId, args.to, args.cells, guideState)
    return applyRig(ctx, t, doc, args, changes, `칸 ${args.cells.length}개를 ${args.to}로`)
  }
})

const setPartTool = defineTool({
  name: 'rig_set_part',
  title: '앵커, 기준점, 앞뒤 순서',
  description:
    '한 부위의 앵커(부모에 매달리는 칸), 기준점(도는 칸), 기본 앞뒤 순서(0이 맨 뒤)를 고칩니다. 칸은 그대로이고 좌표만 바뀝니다. 부모를 따르는 자리는 바로 다시 계산되고, 자세로 지은 컷은 「다시 지어야 함」이 됩니다.',
  readOnly: false,
  input: { ...editArgs, partId: z.string(), anchor: pointEdit.optional(), pivot: pointEdit.optional(), order: z.object({ before: int, after: int }).strict().optional() },
  async run(ctx, args) {
    requireEdit(ctx)
    const kind = requireStage(ctx, ['parts', 'motion'], 'rig_set_part')
    const { t, doc } = await draftDoc(ctx, args.asset)
    assertBase(doc, args.baseHash)
    const layerId = rigOf(doc).id
    if (!args.anchor && !args.pivot && !args.order) throw new Error('anchor, pivot, order 가운데 하나는 주세요')
    let now = doc
    const changes: EditChange[] = []
    const step = (made: EditChange[]): void => {
      changes.push(...made)
      now = preview(now, made)
    }
    if (args.anchor) {
      const keepDrawn = kind === 'motion' && (await readMotion(t.versions)).plan.rig?.reconstructed === true
      step(setPartPoint(now, layerId, args.partId, 'anchor', { ...args.anchor, keepDrawn }))
    }
    if (args.pivot) step(setPartPoint(now, layerId, args.partId, 'pivot', args.pivot))
    if (args.order) step(setPartOrder(now, layerId, args.partId, args.order))
    return applyRig(ctx, t, doc, args, changes, `부위 ${args.partId}`)
  }
})

const placementValue = z.object({ shapeId: z.string(), x: int, y: int, z: int }).strict()

const setPlacementTool = defineTool({
  name: 'rig_set_placement',
  title: '한 컷의 부위 자리',
  description: '리그 동작의 한 컷에서 한 부위의 모양, 자리(왼쪽 위 칸), 앞뒤(z)를 정합니다. null이면 그 컷에서 부위를 빼거나 더합니다. 손으로 놓은 자리는 부모를 따르지 않습니다.',
  readOnly: false,
  input: { ...editArgs, frame: z.string(), partId: z.string(), before: placementValue.nullable(), after: placementValue.nullable() },
  async run(ctx, args) {
    requireEdit(ctx)
    requireStage(ctx, ['motion'], 'rig_set_placement')
    const { t, doc } = await draftDoc(ctx, args.asset)
    assertBase(doc, args.baseHash)
    const frameId = frameOf(doc, args.frame)
    assertCut(ctx, doc, frameId)
    const changes = setPlacement(doc, rigOf(doc).id, frameId, args.partId, { before: args.before, after: args.after })
    return applyRig(ctx, t, doc, args, changes, `컷 ${doc.frames.findIndex((f) => f.id === frameId) + 1}의 ${args.partId}`)
  }
})

const poseArg = z.object({
  rot: z.record(z.string(), z.number()),
  world: z.record(z.string(), z.number()),
  move: z.record(z.string(), point),
  ik: z.record(z.string(), point),
  attach: z.record(z.string(), z.string().nullable()),
  order: z.record(z.string(), int),
  fixedParts: z.array(z.string()).optional()
}).strict()

const poseTool = defineTool({
  name: 'rig_pose',
  title: '자세 정하고 다시 짓기',
  description:
    '리그 동작에서 컷의 자세를 정하고 그 컷을 다시 짓습니다(앱 안의 정해진 Python build만 부름). 같은 부위와 각도의 모양은 다시 쓰고, 손질한 모양은 바꾸지 않습니다. ' +
    'before는 그 컷의 지금 자세(없으면 null)입니다. 각도는 도, + = 화면에서 반시계.',
  readOnly: false,
  input: { ...editArgs, cuts: z.array(z.object({ frameId: z.string(), before: poseArg.nullable(), after: poseArg }).strict()).min(1).max(64) },
  async run(ctx, args) {
    requireEdit(ctx)
    requireStage(ctx, ['motion'], 'rig_pose')
    if (!ctx.rigBuild) throw new Error('이 실행에서는 자세를 다시 지을 수 없습니다(앱의 리그 동작 실행에서만 됩니다)')
    const { t, doc } = await draftDoc(ctx, args.asset)
    assertBase(doc, args.baseHash)
    const layer = rigOf(doc)
    const poses: Record<string, RigPose> = {}
    for (const cut of args.cuts) {
      const frameId = frameOf(doc, cut.frameId)
      assertCut(ctx, doc, frameId)
      const now = layer.poses?.[frameId] ?? null
      if (JSON.stringify(now) !== JSON.stringify(cut.before)) throw new Error(`컷 ${doc.frames.findIndex((f) => f.id === frameId) + 1}의 지금 자세가 before와 다릅니다`)
      poses[frameId] = cut.after
    }
    const cuts = Object.keys(poses)
    const { plan, built, failures = [] } = await ctx.rigBuild({ assetId: t.asset.meta.assetId, stageId: ctx.key.stageId, document: doc, layerId: layer.id, cuts, poses })
    assertLive(ctx)
    const changes = await rebuildCuts(doc, t.ctx, { layerId: layer.id, cuts, plan, built })
    const notes = failures.length ? ['지은 그림의 검사에서 고칠 곳이 남았습니다. 모양 칸이나 자세를 고친 뒤 다시 지으세요(확정은 이것이 없어질 때까지 막힙니다):', ...failures] : []
    return applyRig(ctx, t, doc, args, changes, `컷 ${cutNumbers(doc, cuts)}의 자세를 다시 지음`, notes)
  }
})

const rampTool = defineTool({
  name: 'pixel_set_ramp',
  title: '램프 단계',
  description:
    '램프(한 재질의 밝기 단계, 어두운 것부터)를 고칩니다. before null은 새로 만들기, after null은 지우기. 단계 하나의 색을 팔레트에 없는 새 색으로 바꾸면 그 색을 쓰던 칸이 문서 전체에서 바뀝니다. ' +
    '문서 전체가 바뀔 수 있어 범위가 정해진 실행에서는 달라지는 것이 모두 범위 안일 때만 됩니다.',
  readOnly: false,
  input: { ...editArgs, name: z.string().trim().min(1), before: z.array(hex).nullable(), after: z.array(hex).nullable() },
  async run(ctx, args) {
    requireEdit(ctx)
    const { t, doc } = await draftDoc(ctx, args.asset)
    assertBase(doc, args.baseHash)
    const changes = await setRamp(doc, t.ctx, args.name, args.before, args.after)
    return applyRig(ctx, t, doc, args, changes, `램프 ${args.name}`)
  }
})

export const RIG_AI_TOOLS: readonly AiTool[] = [readTool, whereTool, checksTool, setJointsTool, setSkeletonTool, shapeCellsTool, moveCellsTool, setPartTool, setPlacementTool, poseTool, rampTool]

/** What `rig_pose` asks the app for: the whole plan with these cuts' new poses, and the Python build result. */
export interface RigBuildRequest {
  assetId: string
  stageId: string
  document: PixelDocument
  layerId: string
  cuts: string[]
  poses: Record<string, RigPose>
}

/** `failures`: what the build check found in the rebuilt cuts (the cuts are still built). */
export type RigBuilder = (request: RigBuildRequest) => Promise<{ plan: RigMotionPlan; built: BuildOutput; failures?: string[] }>
