/**
 * M12d 몸 틀 도구 (design-m12d 3-1): a key with `bodyPlan` reaches one library 몸 틀 started from one character's 06.
 * `body_read_parts` measures the 06 (each part coloured), `body_propose` builds the whole document from the AI's
 * choices with the rules, `body_edit` sends one 몸 틀 편집기 edit, `body_preview` lays the plan's model on the 04
 * picture with two more views and the checks of design 5절. A change checks `baseHash` and the plan's own checks
 * and changes all or nothing; each is one undo step on the person's undo line (「되돌리기」 in the 몸 틀 편집기).
 */
import { z } from 'zod'
import { openAsset } from '../asset'
import { actBodyPlan, openBodyPlan } from '../bodyPlanLibrary'
import { openLibrary } from '../library'
import { guideImage } from '../methods/pixel/mannequin'
import { blankImage, type Rgba } from '../png'
import { partsDraftReport, readPartsSource, type PartsSource } from '../partsToBody'
import { readBodyPlan, registerBodyPlans } from '../../shared/bodyPlan'
import { PART_SHAPES } from '../../shared/bodyPlanEdit'
import { CHAIN_KINDS, JOINT_KINDS, otherSidePart, type MannequinFit, type MannequinTemplate } from '../../shared/mannequin'
import type { BodyPlanEdit, BodyPlanView } from '../../shared/mannequinLibrary'
import { previewFit } from '../../shared/mannequinMotion'
import { cutRgba, sheetFrame } from '../../shared/mannequinSheet'
import {
  BEND_WORDS, buildBodyPlan, defaultChains, fitFromParts, lowestParts, measureParts, partDefaults, partTargets, type BodyChoices
} from '../../shared/partsToBody'
import { assertLive, baseHashArg, defineTool, png, reasonArg, requireEdit, save, type AiTool, type ToolContext, type ToolImage, type ToolOutput } from './toolBase'
import { autoScale, enlarge, sideBySide } from './view'

interface Opened {
  root: string
  view: BodyPlanView
  source: PartsSource
}

async function opened(ctx: ToolContext): Promise<Opened> {
  assertLive(ctx)
  const grant = ctx.key.bodyPlan
  if (!grant) throw new Error('이 열쇠는 몸 틀에 묶여 있지 않습니다')
  const lib = await openLibrary(ctx.key.libraryRoot)
  const view = await openBodyPlan(lib, grant.id)
  if (view.forAsset?.assetId !== grant.assetId) throw new Error(`몸 틀 ${grant.id}은 이 캐릭터의 06에서 시작한 몸 틀이 아닙니다`)
  const source = await readPartsSource(await openAsset(lib, grant.assetId))
  return { root: ctx.key.libraryRoot, view, source }
}

/** The draft as the window reads it (`~draft-<id>`), registered so its model can be posed. */
function draftPlan(view: BodyPlanView): MannequinTemplate {
  const plan = readBodyPlan({ ...view.document, id: `~draft-${view.id}`, version: 1 }, '작업본')
  registerBodyPlans([plan])
  return plan
}

/** 한쪽만 그려짐: plan pairs of which 06 shows one side (the hidden one takes the drawn one's angles). */
function oneSide(plan: MannequinTemplate, source: PartsSource): string[] {
  const targets = partTargets(measureParts(source.input), source.input.view, plan)
  return plan.parts.filter((p) => p.side === 'l').flatMap((p) => {
    const other = otherSidePart(plan.parts, p)
    return other && targets.has(p.id) !== targets.has(other) ? [p.id] : []
  })
}

function fitOf(plan: MannequinTemplate, source: PartsSource): MannequinFit {
  return fitFromParts(plan, source.input, oneSide(plan, source))
}

function checkLines(plan: MannequinTemplate, fit: MannequinFit, source: PartsSource): string[] {
  const report = partsDraftReport(plan, fit, source)
  return [report.summary, ...report.checks.map((c) => `- ${c.ok ? '맞음' : '고칠 것'} ${c.id}: ${c.text}`)]
}

/** The model over the 04 picture, 1x and enlarged. */
function overPicture(fit: MannequinFit, source: PartsSource): ToolImage[] {
  const { width, height } = source.input
  const one = guideImage(fit, fit.rest, width, height, { joints: true, under: source.picture })
  const s = autoScale(width, height, 384)
  return [{ label: '04 위 모형 ×1', png: png(one) }, { label: `04 위 모형 ×${s}`, png: png(enlarge(one, s)) }]
}

/** The same rest pose from the side turned a quarter and from above, on the plan's own body. */
function otherViews(plan: MannequinTemplate, fit: MannequinFit): ToolImage[] {
  const ref = { template: plan.id, templateVersion: plan.version }
  const draw = (view: MannequinFit['view']): Rgba => {
    const frame = sheetFrame(previewFit(ref, view), [fit.rest], null)
    return { width: frame.width, height: frame.height, data: cutRgba(frame.fit, fit.rest, frame.width, frame.height, true) }
  }
  const turned = draw({ azimuth: (fit.view.azimuth + 90) % 360, elevation: fit.view.elevation })
  const above = draw({ azimuth: fit.view.azimuth, elevation: 90 })
  return [{ label: '방위각 +90°와 위에서', png: png(enlarge(sideBySide([turned, above], 4), 2)) }]
}

const COLOURS: [number, number, number][] = [
  [230, 25, 75], [60, 180, 75], [255, 225, 25], [0, 130, 200], [245, 130, 48], [145, 30, 180], [70, 240, 240], [240, 50, 230],
  [210, 245, 60], [250, 190, 190], [0, 128, 128], [170, 110, 40], [128, 0, 0], [128, 128, 0], [0, 0, 128], [128, 128, 128]
]

/** Each 06 part in its own colour (the list says which), 1x and enlarged. */
function partsPicture(source: PartsSource): ToolImage[] {
  const { width, height, parts } = source.input
  const image = blankImage(width, height)
  parts.forEach((part, i) => {
    const [r, g, b] = COLOURS[i % COLOURS.length]
    for (const { x, y } of part.cells) {
      if (x < 0 || y < 0 || x >= width || y >= height) continue
      image.data.set([r, g, b, 255], (y * width + x) * 4)
    }
  })
  const s = autoScale(width, height, 384)
  return [{ label: '06 부위 ×1', png: png(image) }, { label: `06 부위 ×${s}`, png: png(enlarge(image, s)) }]
}

const colourName = (i: number): string => `rgb(${COLOURS[i % COLOURS.length].join(',')})`
const cell = (p: { x: number; y: number }): string => `(${p.x},${p.y})`
const n3 = (n: number): string => String(Math.round(n * 1000) / 1000)

/** body_read_parts' text: what the rules read from 06 and what they choose when the AI leaves a value out. */
export function partsText(view: BodyPlanView, source: PartsSource): string[] {
  const measured = measureParts(source.input)
  const chains = defaultChains(source.input, measured)
  const defaults = partDefaults(measured, chains, lowestParts(measured))
  const lines = [
    `몸 틀 「${String(view.document.label)}」(${view.id}) · 문서 해시(baseHash): ${view.hash} · ${source.start ? `틀에서 시작: ${source.start.template}` : '빈 몸에서 시작'}`,
    `06 ${source.parts.version}판, 캔버스 ${source.input.width}×${source.input.height}, 1키 = ${n3(measured.unit)}칸, 보는 방향 방위각 ${source.input.view.azimuth}° 높이각 ${source.input.view.elevation}°`,
    '06 부위(그림 색은 이 순서). 길이와 굵기는 키 단위, 몸 틀 id의 near/far는 l로 읽습니다:'
  ]
  measured.parts.forEach((m) => {
    const i = source.input.parts.findIndex((p) => p.id === m.id)
    const d = defaults[m.planId]
    const rule = d ? ` · 규칙 기본값: 뻗는 쪽 ${d.reach}, 관절 ${d.kind}${d.bend ? ` ${BEND_WORDS[d.bend]} 굽힘` : ''}, 모양 ${d.shape}, 깊이 ${d.depth}` : ''
    lines.push(`- ${m.id} → ${m.planId} 「${m.label}」 색 ${colourName(i)} · 부모 ${m.planParent ?? '없음(맨 위)'} · 관절 ${cell(m.joint)} 끝 ${cell(m.tip)} · 길이 ${n3(m.length)} 굵기 ${n3(m.thick)}${m.lowest ? ' · 맨 아랫줄' : ''}${m.side ? ` · ${m.side}` : ''}${rule}`)
  })
  lines.push(`규칙 사슬: ${chains.map((c) => `${c.name}(${c.kind}: ${c.parts.join(', ')})`).join(' · ') || '없음'}`)
  lines.push(`규칙 닿는 곳(맨 아랫줄): ${lowestParts(measured).join(', ') || '없음'}`)
  if (source.start) {
    const template = readBodyPlan(view.document, '작업본')
    const own = new Set(template.parts.map((p) => p.id))
    lines.push(`틀에 없어 더할 부위: ${measured.order.filter((id) => !own.has(id)).join(', ') || '없음'}`)
    lines.push('틀에서 시작: body_propose의 parts는 틀에 없어 더할 부위만 고릅니다. 틀 부위의 치수, 사슬, 닿는 곳은 body_edit로 고칩니다.')
  }
  return lines
}

const partChoice = z.object({
  reach: z.enum(['down', 'forward', 'back', 'out', 'up']).optional().describe('관절에서 끝으로 뻗는 쪽'),
  kind: z.enum(JOINT_KINDS as [string, ...string[]]).optional().describe('관절 종류'),
  bend: z.enum(['forward', 'back', 'up', 'down']).optional().describe('굽힘 관절(bend)이 굽는 쪽'),
  range: z.object({ min: z.number(), max: z.number() }).strict().optional().describe('첫 각도의 범위. 규칙 범위 안에서 좁히기만 합니다'),
  shape: z.enum(PART_SHAPES as unknown as [string, ...string[]]).optional(),
  depth: z.number().optional().describe('깊이: 몸을 가로지르는 두께, 너비의 0.3–3배'),
  oneSide: z.boolean().optional().describe('한쪽만 그려짐(이름에 near나 far가 있는 부위만)'),
  label: z.string().optional()
}).strict()

const choicesArg = z.object({
  label: z.string().describe('몸 틀 이름'),
  parts: z.record(z.string(), partChoice).optional().describe('몸 틀 부위 id(fl_l_up) → 고른 값. 적지 않은 값은 규칙 기본값'),
  chains: z.array(z.object({
    kind: z.enum(CHAIN_KINDS as [string, ...string[]]), name: z.string(), parts: z.array(z.string()),
    web: z.array(z.string()).optional(), spread: z.enum(['even', 'tip']).optional()
  }).strict()).optional().describe('적지 않으면 규칙 사슬, 빈 배열이면 사슬 없음. 틀에서 시작이면 틀 사슬에 더합니다'),
  contacts: z.array(z.object({ part: z.string(), way: z.enum(['plant', 'slide', 'roll', 'none']) }).strict()).optional()
    .describe('적지 않으면 맨 아랫줄 부위가 디딤. 틀에서 시작이면 무시'),
  ground: z.enum(['floor', 'none']).optional()
}).strict()

/** The edit is saved by now: a failure drawing the answer must not read as a failed edit. */
async function answer(root: string, id: string, source: PartsSource, head: string[]): Promise<ToolOutput> {
  const view = await openBodyPlan(await openLibrary(root), id)
  const text = [...head, `새 문서 해시(다음 편집의 baseHash): ${view.hash}`, '되돌리려면 사람이 몸 틀 편집기의 되돌리기를 누릅니다.']
  try {
    const plan = draftPlan(view)
    const fit = fitOf(plan, source)
    return { text: [...text, ...checkLines(plan, fit, source)].join('\n'), images: overPicture(fit, source) }
  } catch (error) {
    return { text: [...text, `편집은 저장했지만 검사와 그림을 만들지 못했습니다(${error instanceof Error ? error.message : String(error)}). body_preview로 확인해 주세요.`].join('\n'), images: [] }
  }
}

function checkBase(view: BodyPlanView, baseHash: string): void {
  if (view.hash !== baseHash) throw new Error('그사이 몸 틀이 바뀌었습니다. body_read_parts로 다시 읽어 주세요')
}

const readPartsTool = defineTool({
  name: 'body_read_parts',
  title: '06 부위 재기',
  description: '확정한 06을 잽니다: 부위마다 몸 틀 id, 부모, 관절과 끝 칸, 길이, 굵기, 맨 아랫줄, 규칙 기본값. 부위마다 한 색으로 칠한 그림(1배, 크게)도 줍니다.',
  readOnly: true,
  input: {},
  async run(ctx) {
    const { view, source } = await opened(ctx)
    return { text: partsText(view, source).join('\n'), images: partsPicture(source) }
  }
})

const proposeTool = defineTool({
  name: 'body_propose',
  title: '몸 틀 초안 짓기',
  description:
    '고른 값으로 규칙이 몸 틀 문서 전체를 짓고 작업본을 그 문서로 바꿉니다(되돌리기 한 단계 「AI 초안: 이유」). ' +
    '이름 없는 부위, 범위를 넓히는 값, 맞지 않는 짝은 이유를 적어 아무것도 바꾸지 않습니다. 답에 04 위 모형 그림과 검사 결과가 있습니다.',
  readOnly: false,
  input: { baseHash: baseHashArg, choices: choicesArg, reason: reasonArg },
  async run(ctx, args) {
    requireEdit(ctx)
    const { root, view, source } = await opened(ctx)
    checkBase(view, args.baseHash)
    // zod checked every enum; the rule types are the same words.
    const choices = args.choices as BodyChoices
    const document = { ...buildBodyPlan(source.input, choices, source.start, view.id), id: view.id }
    await save(ctx, async () => actBodyPlan(await openLibrary(root), view.id, { type: 'replace', hash: args.baseHash, document, reason: `AI 초안: ${args.reason}` }))
    return answer(root, view.id, source, [`초안을 지었습니다: ${choices.label}`])
  }
})

const editTool = defineTool({
  name: 'body_edit',
  title: '몸 틀 고치기',
  description:
    '몸 틀 편집기의 편집 하나를 그대로 보냅니다(되돌리기 한 단계). 예: {"type":"size","part":"head","length":1.2,"thick":1}, ' +
    '{"type":"contact","part":"tail_1","way":null}, {"type":"addPart",...}, {"type":"chain",...}. 편집기와 같은 검사로 거절합니다.',
  readOnly: false,
  input: {
    baseHash: baseHashArg,
    edit: z.object({ type: z.enum(['label', 'body', 'size', 'addPart', 'removePart', 'chain', 'removeChain', 'contact', 'control', 'removeControl']) })
      .passthrough().describe('BodyPlanEdit 하나')
  },
  async run(ctx, args) {
    requireEdit(ctx)
    const { root, view, source } = await opened(ctx)
    checkBase(view, args.baseHash)
    // The library's own edit checks (`edited`, `editStructure`) read every field; a wrong one is refused there.
    const edit = args.edit as unknown as BodyPlanEdit
    const after = await save(ctx, async () => actBodyPlan(await openLibrary(root), view.id, { type: 'edit', hash: args.baseHash, edit }))
    return answer(root, view.id, source, [`고쳤습니다: ${after.undoReason ?? edit.type}`])
  }
})

const previewTool = defineTool({
  name: 'body_preview',
  title: '몸 틀 미리보기',
  description: '작업본으로 지은 모형을 04 위에 놓은 그림, 방위각 +90°와 위에서 본 그림, 검사 결과(겹침, 04 밖 부위, 떨어짐, 뼈 이음, 사슬)를 줍니다.',
  readOnly: true,
  input: {},
  async run(ctx) {
    const { view, source } = await opened(ctx)
    const plan = draftPlan(view)
    const fit = fitOf(plan, source)
    return {
      text: [`몸 틀 「${String(view.document.label)}」(${view.id}) · 문서 해시(baseHash): ${view.hash}`, ...checkLines(plan, fit, source)].join('\n'),
      images: [...overPicture(fit, source), ...otherViews(plan, fit)]
    }
  }
})

export const BODY_TOOLS: readonly AiTool[] = [readPartsTool, proposeTool, editTool, previewTool]

/** The words the 몸 틀 run's MCP server starts with. */
export const BODY_INSTRUCTIONS =
  '이 실행은 캐릭터의 06 부위로 몸 틀 초안을 짓습니다. body_read_parts로 부위를 읽고, 그림에서 알 수 없는 값(굽는 쪽, 깊이, 한쪽만 그려짐, 사슬, 닿는 곳)을 골라 ' +
  'body_propose로 초안을 지은 뒤, body_preview의 검사가 모두 맞음이 되도록 body_edit로 고칩니다. 몸 틀 확정은 사람이 앱에서 합니다.'

