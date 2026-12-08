/**
 * M10c 모형 tools on the same MCP server as `pixel_*` (design 8-1, `MANNEQUIN_TOOLS`). The AI names values, never
 * coordinates or matrices: `arm_l_up.raise`, a body value id, a part's joint shift. Every edit goes through
 * `mannequinChanges`, the rule the editor's handles and number fields use: each `before` must be the value now, each
 * `after` must be in its range, and the call changes all or nothing (plan 6-4 promises 1–3). An edit is one bundle
 * by the run, so `pixel_undo` undoes it and the person's edits stack with it (promise 4). Edits answer with the
 * guide over the 04 picture before and after, 1x and 4x (promise 5). Inputs are objects, never tuples: Codex
 * drops a tool whose schema holds `prefixItems` (M9 `scene_set`).
 */
import { z } from 'zod'
import { bodyPlanFor } from '../../shared/bodyPlan'
import { mannequinChanges, mannequinChecks, mannequinLayer, guideImage } from '../methods/pixel/mannequin'
import type { PixelDocument } from '../methods/pixel/document'
import { BODY_KINDS, renderFrame } from '../methods/pixel/render'
import { documentHash } from '../stage'
import {
  MANNEQUIN_STAGE, ROOT_LABEL, numberText, poseKeys, poseValueProblem, rangeText,
  type MannequinEdit, type MannequinFit, type MannequinPose, type MannequinTemplate
} from '../../shared/mannequin'
import { bodyValues } from '../../shared/mannequinModel'
import {
  assertBase, assertLive, assetArg, author, baseHashArg, defineTool, png, reasonArg, requireEdit, save, target, withPictures,
  type AiTool, type Target, type ToolContext, type ToolImage, type ToolOutput
} from './toolBase'
import { autoScale, enlarge, sideBySide } from './view'

export const MANNEQUIN_TOOLS = ['mannequin_read', 'mannequin_set_body', 'mannequin_pose', 'mannequin_preview'] as const

function requireStage(ctx: ToolContext, tool: string): void {
  if (ctx.key.stageId !== MANNEQUIN_STAGE) throw new Error(`${tool}는 모형 단계에서만 씁니다(이 실행: ${ctx.key.stageId})`)
}

async function modelDoc(ctx: ToolContext, assetId: string | undefined, tool: string): Promise<{ t: Target; doc: PixelDocument; fit: MannequinFit }> {
  requireStage(ctx, tool)
  const t = await target(ctx, assetId)
  const doc = (await t.stage.readDraft()).document
  const found = mannequinLayer(doc)
  if (!found) throw new Error('이 작업본에는 모형이 없습니다')
  return { t, doc, fit: found.layer.mannequin }
}

/** Edits show the guide before and after at 1x and this scale (design 8-1: 기준 방향 1배와 4배). */
const EDIT_SCALE = 4

/** The guide of a pose over the 04 picture, 1x and enlarged. */
async function guides(t: Target, doc: PixelDocument, fit: MannequinFit, pose: MannequinPose, scale?: number): Promise<{ one: ReturnType<typeof guideImage>; big: ReturnType<typeof guideImage>; s: number }> {
  const under = await renderFrame({ ...doc, layers: doc.layers.filter((l) => l.kind === 'pixel') }, t.ctx, doc.frames[0].id, BODY_KINDS)
  const one = guideImage(fit, pose, doc.width, doc.height, { joints: true, under })
  const s = scale ?? autoScale(doc.width, doc.height, 384)
  return { one, big: enlarge(one, s), s }
}

/** Every pose value of a template by part: its name, meaning and range (mannequin_read on a stage or a library document). */
export function valueNames(template: MannequinTemplate): string[] {
  const keys = poseKeys(template)
  const parts = [...template.parts.map((p) => ({ id: p.id, label: p.label, parent: p.parent })), { id: 'root', label: ROOT_LABEL, parent: null }]
  const controls = template.controls ?? []
  return [
    '부위와 값 이름(이름 = 뜻 범위). 각도는 도, 위치는 키 단위입니다. 적지 않은 값은 0입니다:',
    ...parts.map((p) => `- ${p.id} "${p.label}" 부모 ${p.parent ?? (p.id === 'root' ? '없음(몸 전체)' : '몸 전체')}: ${keys.filter((k) => k.part === p.id).map((k) => `${k.key} = ${k.label} ${rangeText(k)}`).join(' · ')}`),
    // M11f: a control turns its angles by value × degrees, added to the pose's own angles and held in their ranges.
    ...(controls.length ? [
      '조절값(@id = 뜻 범위: 값 1일 때 더하는 각도, 짝). 관절 각도 = 자세의 각도 + 조절값 × 각도, 범위 끝에서 멈춥니다:',
      ...controls.map((c) => {
        const k = keys.find((key) => key.key === `@${c.id}`)
        const mirror = k && k.mirror.key !== k.key ? ` · 짝 ${k.mirror.key}` : ''
        return `- @${c.id} = ${c.label} ${rangeText({ min: c.min, max: c.max, unit: '값' })}: ${Object.entries(c.at).map(([key, d]) => `${key} ${numberText(d)}°`).join(' · ')}${mirror}`
      })
    ] : [])
  ]
}

function describe(fit: MannequinFit): string[] {
  const template = bodyPlanFor(fit)
  const body = bodyValues(template, fit.body)
  const set = Object.entries(fit.rest).filter(([, v]) => v !== 0)
  return [
    `틀: ${template.label}(${template.id}) 판 ${fit.templateVersion}`,
    `보는 방향: 방위각 ${numberText(fit.view.azimuth)}° · 내려다보는 각도 ${numberText(fit.view.elevation)}° · 배율 키 1 = ${numberText(fit.scale)}칸 · 바닥 기준점 (${numberText(fit.ground.x)}, ${numberText(fit.ground.y)})`,
    '체형 값(id 이름 지금 값 범위):',
    ...template.body.map((d) => `- ${d.id} ${d.label} ${numberText(body[d.id])} (${numberText(d.min)}–${numberText(d.max)})`),
    `관절 위치 보정(키 단위, ±0.15): ${Object.entries(fit.joints).map(([id, v]) => `${id}(${numberText(v.x)}, ${numberText(v.y)}, ${numberText(v.z)})`).join(' ') || '없음'}`,
    `기준 자세에서 0이 아닌 값: ${set.map(([k, v]) => `${k}=${numberText(v)}`).join(' ') || '없음(모두 0)'}`,
    ...valueNames(template)
  ]
}

const readTool = defineTool({
  name: 'mannequin_read',
  title: '모형 읽기',
  description:
    '모형 단계의 3D 모형을 읽습니다: 틀, 체형 값과 범위, 부위 나무와 한국어 이름, 각도와 위치 값의 이름과 범위, 기준 자세의 값, ' +
    '보는 방향과 배율, 맞추기 검사. 04 그림 위에 모형 가이드(부위마다 한 색, 검은 점이 관절)를 겹친 1배와 큰 그림을 줍니다. ' +
    '고치기 전에 여기서 문서 해시(baseHash)와 값의 지금 숫자(before)를 읽습니다.',
  readOnly: true,
  input: { asset: assetArg },
  async run(ctx, args) {
    const { t, doc, fit } = await modelDoc(ctx, args.asset, 'mannequin_read')
    const under = await renderFrame({ ...doc, layers: doc.layers.filter((l) => l.kind === 'pixel') }, t.ctx, doc.frames[0].id, BODY_KINDS)
    const checks = mannequinChecks(fit, under)
    const { one, big, s } = await guides(t, doc, fit, fit.rest)
    return {
      text: [
        `${t.asset.meta.name} · 모형 · 문서 해시(baseHash): ${documentHash(doc)} · 캔버스 ${doc.width}×${doc.height}`,
        ...describe(fit),
        `맞추기 검사: ${checks.map((c) => `${c.ok ? '통과' : c.level === 'block' ? '막음' : '알림'} ${c.text}`).join(' / ')}`
      ].join('\n'),
      images: [{ label: '04 위 모형 ×1', png: png(one) }, { label: `04 위 모형 ×${s}`, png: png(big) }]
    }
  }
})

const number = z.number().finite()
const numberEdit = z.object({ before: number.nullable(), after: number }).strict()
const vec = z.object({ x: number, y: number, z: number }).strict()

/** Saves one bundle of model edits and answers with the guide before and after. */
async function applyModel(ctx: ToolContext, t: Target, doc: PixelDocument, fit: MannequinFit, args: { baseHash: string; reason: string }, edits: MannequinEdit[], what: string): Promise<ToolOutput> {
  requireEdit(ctx)
  assertBase(doc, args.baseHash)
  if (edits.length === 0) throw new Error('고칠 값을 하나 이상 적어 주세요')
  const changes = mannequinChanges(doc, edits)
  const saved = await save(ctx, () => t.stage.saveEdit({ author: author(ctx.key), reason: args.reason, baseHash: args.baseHash, changes, guard: () => assertLive(ctx) }))
  if (!saved) return { text: `바뀐 것이 없습니다. 문서 해시 그대로: ${args.baseHash}`, images: [] }
  const after = mannequinLayer(saved.document)!.layer.mannequin
  const text = [
    `고쳤습니다: ${what}`,
    `편집 ID ${saved.bundle.id} · 이유 「${saved.bundle.reason}」`,
    `새 문서 해시(다음 편집의 baseHash): ${saved.bundle.afterHash}`
  ]
  return withPictures(text, '그림: 왼쪽 바꾸기 전, 오른쪽 바꾼 뒤(04 위 모형). 되돌리려면 pixel_undo.', async () => {
    const before = await guides(t, doc, fit, fit.rest, EDIT_SCALE)
    const next = await guides(t, saved.document, after, after.rest, EDIT_SCALE)
    const images: ToolImage[] = [
      { label: '×1 전후', png: png(sideBySide([before.one, next.one], 2)) },
      { label: `×${before.s} 전후`, png: png(sideBySide([before.big, next.big], before.s * 2)) }
    ]
    return images
  })
}

const poseTool = defineTool({
  name: 'mannequin_pose',
  title: '모형 자세 고치기',
  description:
    '모형의 기준 자세(04 그림의 자세)를 값 이름으로 고칩니다. 예: {"arm_l_up.raise": {"before": 0, "after": 30}}. ' +
    'before는 mannequin_read가 준 지금 값입니다(적지 않은 값은 0, 처음 넣는 값은 null도 됩니다). 이름과 범위는 mannequin_read에 있습니다. ' +
    '범위 밖 값이 하나라도 있으면 그 이름과 범위를 적어 아무것도 바꾸지 않습니다.',
  readOnly: false,
  input: {
    asset: assetArg,
    baseHash: baseHashArg,
    values: z.record(z.string(), numberEdit).describe('값 이름 → { before, after }. 각도는 도, 위치(.x .y .z)는 키 단위'),
    reason: reasonArg
  },
  async run(ctx, args) {
    const { t, doc, fit } = await modelDoc(ctx, args.asset, 'mannequin_pose')
    const template = bodyPlanFor(fit)
    const refused = Object.entries(args.values).flatMap(([key, e]) => {
      const problem = poseValueProblem(template, key, e.after)
      return problem ? [`${key} ${numberText(e.after)} → ${problem}`] : []
    })
    if (refused.length) throw new Error(`범위 밖이거나 없는 값이라 아무것도 바꾸지 않았습니다: ${refused.join(' / ')}`)
    // A value never set reads as 0 in mannequin_read; either 0 or null is the value now.
    const edits = Object.entries(args.values).map(([key, e]): MannequinEdit => ({
      path: ['rest', key], before: e.before === 0 && fit.rest[key] === undefined ? null : e.before, after: e.after
    }))
    return applyModel(ctx, t, doc, fit, args, edits, Object.entries(args.values).map(([k, e]) => `${k} ${numberText(e.before ?? 0)} → ${numberText(e.after)}`).join(', '))
  }
})

const setBodyTool = defineTool({
  name: 'mannequin_set_body',
  title: '모형 체형과 배율 고치기',
  description:
    '모형의 체형 값, 관절 위치 보정(부위 id → {x,y,z} 키 단위, ±0.15), 배율(키 1 = 몇 칸), 바닥 기준점(캔버스 칸), 보는 방향을 고칩니다. ' +
    '값마다 before(지금 값, 없으면 null)와 after를 적습니다. 범위 밖이거나 before가 지금 값과 다르면 아무것도 바꾸지 않습니다.',
  readOnly: false,
  input: {
    asset: assetArg,
    baseHash: baseHashArg,
    body: z.record(z.string(), numberEdit).optional().describe('체형 값 id → { before, after }'),
    joints: z.record(z.string(), z.object({ before: vec.nullable(), after: vec }).strict()).optional().describe('부위 id → 관절 위치 보정 { before, after }'),
    scale: z.object({ before: number, after: number }).strict().optional(),
    ground: z.object({ before: z.object({ x: number, y: number }).strict(), after: z.object({ x: number, y: number }).strict() }).strict().optional(),
    view: z.object({
      before: z.object({ azimuth: number, elevation: number }).strict(),
      after: z.object({ azimuth: number, elevation: number }).strict()
    }).strict().optional(),
    reason: reasonArg
  },
  async run(ctx, args) {
    const { t, doc, fit } = await modelDoc(ctx, args.asset, 'mannequin_set_body')
    const template = bodyPlanFor(fit)
    const shown = bodyValues(template, fit.body)
    const edits: MannequinEdit[] = [
      // A body value never set reads as its default; that default or null is the value now.
      ...Object.entries(args.body ?? {}).map(([id, e]): MannequinEdit => ({ path: ['body', id], before: fit.body[id] === undefined && e.before === shown[id] ? null : e.before, after: e.after })),
      ...Object.entries(args.joints ?? {}).map(([id, e]): MannequinEdit => ({ path: ['joints', id], before: e.before, after: e.after })),
      ...(args.scale ? [{ path: ['scale'], before: args.scale.before, after: args.scale.after } satisfies MannequinEdit] : []),
      ...(args.ground ? [{ path: ['ground'], before: args.ground.before, after: args.ground.after } satisfies MannequinEdit] : []),
      ...(args.view ? [{ path: ['view'], before: args.view.before, after: args.view.after } satisfies MannequinEdit] : [])
    ]
    const what = edits.map((e) => e.path.join('.')).join(', ')
    return applyModel(ctx, t, doc, fit, args, edits, what)
  }
})

const previewTool = defineTool({
  name: 'mannequin_preview',
  title: '모형 가이드 보기',
  description:
    '기준 자세에 values를 얹은 자세를 고른 방향에서 본 가이드를 1배와 큰 그림으로 줍니다(04 그림 위). 문서는 바뀌지 않습니다. ' +
    '고치기 전에 값이 어떻게 보일지 볼 때 씁니다.',
  readOnly: true,
  input: {
    asset: assetArg,
    values: z.record(z.string(), number).optional().describe('기준 자세 위에 얹을 값 이름 → 값'),
    view: z.object({ azimuth: number, elevation: number }).strict().optional().describe('보는 방향. 비우면 모형의 기준 방향'),
    scale: z.number().int().min(1).max(16).optional()
  },
  async run(ctx, args) {
    const { t, doc, fit } = await modelDoc(ctx, args.asset, 'mannequin_preview')
    const template = bodyPlanFor(fit)
    const refused = Object.entries(args.values ?? {}).flatMap(([key, value]) => {
      const problem = poseValueProblem(template, key, value)
      return problem ? [`${key} ${numberText(value)} → ${problem}`] : []
    })
    if (refused.length) throw new Error(`범위 밖이거나 없는 값입니다: ${refused.join(' / ')}`)
    const shown = { ...fit, view: args.view ?? fit.view }
    const pose = { ...fit.rest, ...(args.values ?? {}) }
    const { one, big, s } = await guides(t, doc, shown, pose, args.scale)
    return {
      text: `${t.asset.meta.name} · 가이드 · 방위각 ${numberText(shown.view.azimuth)}° 내려다보는 각도 ${numberText(shown.view.elevation)}° · 얹은 값 ${Object.keys(args.values ?? {}).length}개 · ×1과 ×${s}`,
      images: [{ label: '가이드 ×1', png: png(one) }, { label: `가이드 ×${s}`, png: png(big) }]
    }
  }
})

export const MANNEQUIN_AI_TOOLS: readonly AiTool[] = [readTool, setBodyTool, poseTool, previewTool]
