/**
 * M10c 모형 tools on a library 자세 모음 or 모형 동작 (design 8-1, a key with `mannequinDoc`): `mannequin_read`,
 * `mannequin_pose` and `mannequin_preview` on a pose or a key cut, `mannequin_pose_set` (더하기, 이름 바꾸기,
 * 지우기, 좌우 뒤집기, 반대쪽으로 복사, 불러오기), `mannequin_cuts` (동작만) and `pixel_undo`. The document is edited
 * where the person edits it (its draft, `actLibraryDocAs`): one call is one undo step on the person's undo line, and
 * `pixel_undo` takes back only this run's last step. A call checks `baseHash`, the `before` of every value it
 * changes, and every range (`libraryDocProblem`, the screen's rule), and changes all or nothing. Inputs are objects
 * (Codex drops tools with tuple schemas).
 */
import { z } from 'zod'
import { openLibrary, type Library } from '../library'
import { actLibraryDocAs, openLibraryDoc } from '../mannequinLibrary'
import { blankImage, type Rgba } from '../png'
import { bodyPlanFor, type BodyPlanRef } from '../../shared/bodyPlan'
import { numberText, poseValueProblem, type MannequinPose } from '../../shared/mannequin'
import type { MannequinDocKind, MannequinDocView } from '../../shared/mannequinLibrary'
import {
  CUT_LIMIT, EASES, EASE_WORDS, copyToOtherSide, cutPose, flipPose, libraryDocProblem, motionLength, msProblem, newCutId, previewFit,
  type Ease, type MannequinLibraryDoc, type MotionDoc, type PoseEntry, type PoseSetDoc
} from '../../shared/mannequinMotion'
import { cutRgba, sheetFrame } from '../../shared/mannequinSheet'
import { assertLive, author, baseHashArg, defineTool, png, reasonArg, requireEdit, save, type AiTool, type ToolContext, type ToolImage, type ToolOutput } from './toolBase'
import { valueNames } from './mannequinTools'
import { onPlanOf, withCurls } from '../../shared/bodyMotion'
import { stageAsset } from '../stages/character'
import { poseContext } from '../stages/motionPose'
import { strikingHand } from '../../shared/heldArm'
import { basisOf, defaultValues, templateMotion, templatesFor, templateValues } from '../../shared/motionTemplates'
import { characterPreview, currentPose, movementNotes, poseBody, stagePose } from './motionPoseRun'
import { sideBySide } from './view'

const SIDE_VIEW = { azimuth: 270, elevation: 0 }

interface Opened {
  lib: Library
  kind: MannequinDocKind
  id: string
  view: MannequinDocView
}

async function openDoc(ctx: ToolContext): Promise<Opened> {
  assertLive(ctx)
  const doc = ctx.key.mannequinDoc
  if (!doc) throw new Error('이 열쇠는 자세 모음이나 동작에 묶여 있지 않습니다')
  const lib = await openLibrary(ctx.key.libraryRoot)
  return { lib, kind: doc.kind, id: doc.id, view: doc.poseRun ? currentPose(doc.poseRun) : await openLibraryDoc(lib, doc.kind, doc.id) }
}

function checkBase(view: MannequinDocView, baseHash: string): void {
  if (view.hash !== baseHash) throw new Error('그사이 문서가 바뀌었습니다. mannequin_read로 다시 읽어 주세요')
}

const poseText = (pose: MannequinPose): string => Object.entries(pose).filter(([, v]) => v !== 0).map(([k, v]) => `${k}=${numberText(v)}`).join(' ') || '모두 0'

/** The template's own body in each pose, side by side on one shared canvas, joints and floor drawn. */
function posesPicture(template: BodyPlanRef, poses: MannequinPose[], view = SIDE_VIEW): Rgba {
  if (poses.length === 0) return blankImage(1, 1)
  const frame = sheetFrame(previewFit(template, view), poses, null)
  return sideBySide(poses.map((pose) => ({ width: frame.width, height: frame.height, data: cutRgba(frame.fit, pose, frame.width, frame.height, true) })), 2)
}

function docPoses(doc: MannequinLibraryDoc): MannequinPose[] {
  return doc.kind === 'poses' ? doc.poses.map((p) => p.pose) : doc.cuts.map((_, i) => cutPose(doc, i))
}

function describeDoc(view: MannequinDocView): string[] {
  const doc = view.document
  const template = bodyPlanFor(doc)
  const head = `${doc.kind === 'poses' ? '자세 모음' : '모형 동작'} 「${doc.name}」(${view.id}) · 틀 ${template.label}(${template.id}) · 문서 해시(baseHash): ${view.hash} · 확정 판 ${view.version === null ? '없음' : `v${view.version}`}`
  if (doc.kind === 'poses') {
    return [head, `자세 ${doc.poses.length}개(그림은 왼쪽부터 이 순서):`,
      ...doc.poses.map((p) => `- 자세 id=${p.id} 「${p.name}」${p.note ? ` 메모 「${p.note}」` : ''} · 값: ${poseText(p.pose)}`)]
  }
  return [head, `컷 ${doc.cuts.length}개(${CUT_LIMIT.min}–${CUT_LIMIT.max}) · 전체 ${motionLength(doc.cuts)}ms · 반복 ${doc.loop ? '켬' : '끔'} · 첫 컷은 늘 키입니다. 그림은 왼쪽부터 컷 순서:`,
    ...doc.cuts.map((c, i) => {
      const key = doc.keys[c.id]
      const what = key ? `키(보간 ${key.ease} ${EASE_WORDS[key.ease]}${key.note ? `, ${key.note}` : ''}) 값: ${poseText(key.pose)}` : `계산 컷(앞뒤 키에서 시간으로 계산) 지금 값: ${poseText(cutPose(doc, i))}`
      return `- 컷 ${i + 1} id=${c.id}${c.label ? ` 「${c.label}」` : ''} ${c.ms}ms · ${what}`
    })]
}

/** Saves one edit of the document (one undo step) and answers with every pose or cut before and after. */
async function saveDoc(ctx: ToolContext, opened: Opened, args: { baseHash: string; reason: string }, edited: MannequinLibraryDoc, what: string[]): Promise<ToolOutput> {
  requireEdit(ctx)
  checkBase(opened.view, args.baseHash)
  const body = ctx.key.mannequinDoc?.poseRun?.body
  const next = body && edited.kind === 'motion' ? withCurls(edited, body) : edited
  const problem = libraryDocProblem(next)
  if (problem) throw new Error(`아무것도 바꾸지 않았습니다: ${problem}`)
  const before = opened.view.document
  const run = ctx.key.mannequinDoc?.poseRun
  const saved = run && next.kind === 'motion' ? stagePose(run, args.baseHash, next, args.reason) : await save(ctx, () => actLibraryDocAs(opened.lib, opened.kind, opened.id, author(ctx.key),
    { type: 'edit', hash: args.baseHash, reason: args.reason, document: next }, () => assertLive(ctx)))
  if (saved.hash === args.baseHash) return { text: `바뀐 것이 없습니다. 문서 해시 그대로: ${args.baseHash}`, images: [] }
  const images: ToolImage[] = [
    { label: '바꾸기 전(왼쪽부터 자세나 컷 순서)', png: png(posesPicture(before, docPoses(before))) },
    { label: '바꾼 뒤', png: png(posesPicture(next, docPoses(saved.document))) }
  ]
  return {
    text: [`고쳤습니다: ${what.join(', ')}`, `이유 「${args.reason}」 · 되돌리려면 pixel_undo`, `새 문서 해시(다음 편집의 baseHash): ${saved.hash}`].join('\n'),
    images
  }
}

const number = z.number().finite()
const numberEdit = z.object({ before: number.nullable(), after: number }).strict()
const poseArg = z.string().optional().describe('자세 모음에서 고칠 자세의 id(mannequin_read의 id=)')
const cutArg = z.string().optional().describe('동작에서 고칠 컷의 id(mannequin_read의 id=)')
const viewArg = z.object({ azimuth: number, elevation: number }).strict().optional().describe('보는 방향. 비우면 옆모습(방위각 270°)')

/** The pose a pose or cut argument names: a pose of the set, or a key cut of the motion (a computed cut only to look at). */
function pick(doc: MannequinLibraryDoc, args: { pose?: string; cut?: string }, forEdit: boolean): { pose: MannequinPose; label: string; put: (pose: MannequinPose) => MannequinLibraryDoc } {
  if (doc.kind === 'poses') {
    if (args.cut !== undefined) throw new Error('자세 모음에서는 cut 대신 pose(자세 id)를 적습니다')
    const entry = doc.poses.find((p) => p.id === args.pose)
    if (!entry) throw new Error(`없는 자세 id입니다: ${String(args.pose)}. 있는 자세: ${doc.poses.map((p) => p.id).join(', ') || '없음'}`)
    return { pose: entry.pose, label: `자세 「${entry.name}」`, put: (pose) => ({ ...doc, poses: doc.poses.map((p) => (p.id === entry.id ? { ...p, pose } : p)) }) }
  }
  if (args.pose !== undefined) throw new Error('동작에서는 pose 대신 cut(컷 id)을 적습니다')
  const i = doc.cuts.findIndex((c) => c.id === args.cut)
  if (i < 0) throw new Error(`없는 컷 id입니다: ${String(args.cut)}. 있는 컷: ${doc.cuts.map((c) => c.id).join(', ')}`)
  const key = doc.keys[doc.cuts[i].id]
  if (!key && forEdit) throw new Error(`컷 ${i + 1}은 계산 컷입니다. mannequin_cuts의 key로 키로 만든 뒤 고칩니다`)
  return { pose: key?.pose ?? cutPose(doc, i), label: `컷 ${i + 1}`, put: (pose) => ({ ...doc, keys: { ...doc.keys, [doc.cuts[i].id]: { ...key, pose } } }) }
}

const readTool = defineTool({
  name: 'mannequin_read',
  title: '자세 모음이나 동작 읽기',
  description:
    '이 실행의 자세 모음이나 모형 동작을 읽습니다: 자세(또는 컷)마다 id, 이름, 값, 동작이면 컷 시간과 키, 보간, 반복, 그리고 값 이름과 범위. ' +
    '틀의 몸을 옆모습으로 그린 그림을 왼쪽부터 순서대로 줍니다. 고치기 전에 여기서 baseHash와 지금 값(before)을 읽습니다.',
  readOnly: true,
  input: { view: viewArg },
  async run(ctx, args) {
    const { view } = await openDoc(ctx)
    const doc = view.document
    const run = ctx.key.mannequinDoc?.poseRun
    if (run && doc.kind === 'motion') {
      const result = await characterPreview(ctx.key.libraryRoot, run, doc, false)
      return { ...result, text: [...describeDoc(view), ...valueNames(bodyPlanFor(poseBody(run, doc))), result.text].join('\n') }
    }
    return {
      text: [...describeDoc(view), ...valueNames(bodyPlanFor(doc))].join('\n'),
      images: [{ label: doc.kind === 'poses' ? '자세들(왼쪽부터)' : '컷들(왼쪽부터)', png: png(posesPicture(doc, docPoses(doc), args.view)) }]
    }
  }
})

const poseTool = defineTool({
  name: 'mannequin_pose',
  title: '자세나 키 컷 값 고치기',
  description:
    '자세 모음의 자세 하나(pose) 또는 동작의 키 컷 하나(cut)의 각도와 위치를 이름으로 고칩니다. 예: {"pose": "p2", "values": {"arm_l_up.raise": {"before": 0, "after": 30}}}. ' +
    'before는 mannequin_read가 준 지금 값(적지 않은 값은 0)입니다. 범위 밖 값이나 맞지 않는 before가 하나라도 있으면 아무것도 바꾸지 않습니다. 계산 컷은 먼저 mannequin_cuts로 키로 만듭니다.',
  readOnly: false,
  input: { baseHash: baseHashArg, pose: poseArg, cut: cutArg, values: z.record(z.string(), numberEdit).describe('값 이름 → { before, after }'), reason: reasonArg },
  async run(ctx, args) {
    const opened = await openDoc(ctx)
    const doc = opened.view.document
    const target = pick(doc, args, true)
    const template = bodyPlanFor(poseBody(ctx.key.mannequinDoc?.poseRun, doc))
    const entries = Object.entries(args.values)
    if (entries.length === 0) throw new Error('고칠 값을 하나 이상 적어 주세요')
    const refused = entries.flatMap(([key, e]) => {
      const problem = poseValueProblem(template, key, e.after)
      return problem ? [`${key} ${numberText(e.after)} → ${problem}`] : []
    })
    if (refused.length) throw new Error(`범위 밖이거나 없는 값이라 아무것도 바꾸지 않았습니다: ${refused.join(' / ')}`)
    const wrong = entries.filter(([key, e]) => (e.before ?? 0) !== (target.pose[key] ?? 0)).map(([key]) => `${key}: 지금 ${numberText(target.pose[key] ?? 0)}`)
    if (wrong.length) throw new Error(`값이 그사이 바뀌어 아무것도 바꾸지 않았습니다: ${wrong.join(', ')}`)
    const pose: MannequinPose = { ...target.pose }
    for (const [key, e] of entries) {
      if (e.after === 0) delete pose[key]
      else pose[key] = e.after
    }
    return saveDoc(ctx, opened, args, target.put(pose), entries.map(([k, e]) => `${target.label} ${k} ${numberText(e.before ?? 0)} → ${numberText(e.after)}`))
  }
})

const poseSetAction = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add'), name: z.string().trim().min(1), note: z.string().optional(), from: z.string().optional().describe('이 자세 id의 값을 복사해 시작. 비우면 모두 0') }).strict()
    .describe('자세 모음에 새 자세 더하기'),
  z.object({ op: z.literal('rename'), pose: z.string(), before: z.string(), after: z.string().trim().min(1) }).strict().describe('자세 이름 바꾸기(before는 지금 이름)'),
  z.object({ op: z.literal('remove'), pose: z.string(), before: z.string().describe('지우는 자세의 지금 이름') }).strict().describe('자세 지우기'),
  z.object({ op: z.literal('flip'), pose: z.string().optional(), cut: z.string().optional() }).strict().describe('자세나 키 컷을 좌우로 뒤집기'),
  z.object({ op: z.literal('mirror'), pose: z.string().optional(), cut: z.string().optional(), part: z.string().describe('값을 복사할 쪽 부위 id(예: arm_l_up)') }).strict()
    .describe('한쪽 부위의 값을 반대쪽 같은 부위에 복사'),
  z.object({ op: z.literal('load'), cut: z.string(), set: z.string().describe('같은 라이브러리의 같은 틀 자세 모음 id'), pose: z.string() }).strict()
    .describe('동작의 컷에 자세 모음의 자세를 불러와 키로 만들기')
])

const poseSetTool = defineTool({
  name: 'mannequin_pose_set',
  title: '자세 모음 다루기',
  description:
    '자세 모음에서 자세 더하기(add), 이름 바꾸기(rename), 지우기(remove), 좌우 뒤집기(flip), 반대쪽으로 복사(mirror)를, 동작에서 키 컷의 flip, mirror와 ' +
    '자세 모음의 자세 불러오기(load)를 합니다. actions를 차례로 적용하고, 하나라도 안 되면 아무것도 바꾸지 않습니다. 한 번 부르면 되돌리기 한 번입니다.',
  readOnly: false,
  input: { baseHash: baseHashArg, actions: z.array(poseSetAction).min(1), reason: reasonArg },
  async run(ctx, args) {
    const opened = await openDoc(ctx)
    let doc = opened.view.document
    const what: string[] = []
    for (const [n, action] of args.actions.entries()) {
      const at = `actions[${n}] ${action.op}`
      try {
        if (action.op === 'flip' || action.op === 'mirror') {
          const target = pick(doc, action, true)
          const next = action.op === 'flip' ? flipPose(doc, target.pose) : copyToOtherSide(doc, target.pose, action.part)
          if (!next) throw new Error(`${action.op === 'mirror' ? action.part : ''}는 반대쪽이 없는 부위입니다`)
          doc = target.put(next)
          what.push(`${target.label} ${action.op === 'flip' ? '좌우 뒤집기' : `${action.part} 값을 반대쪽에 복사`}`)
        } else if (action.op === 'load') {
          if (doc.kind !== 'motion') throw new Error('불러오기는 동작에서 합니다')
          const i = doc.cuts.findIndex((c) => c.id === action.cut)
          if (i < 0) throw new Error(`없는 컷 id입니다: ${action.cut}`)
          const set = (await openLibraryDoc(opened.lib, 'poses', action.set)).document as PoseSetDoc
          if (set.template !== doc.template) throw new Error(`자세 모음 ${action.set}은 틀이 다릅니다`)
          const entry = set.poses.find((p) => p.id === action.pose)
          if (!entry) throw new Error(`자세 모음 ${action.set}에 없는 자세 id입니다: ${action.pose}`)
          const cut = doc.cuts[i]
          doc = { ...doc, keys: { ...doc.keys, [cut.id]: { pose: { ...entry.pose }, ease: doc.keys[cut.id]?.ease ?? 'step', note: `자세: ${entry.name}` } } }
          what.push(`컷 ${i + 1}에 자세 「${entry.name}」 불러오기`)
        } else {
          if (doc.kind !== 'poses') throw new Error('add, rename, remove는 자세 모음에서 합니다')
          const poses = doc.poses
          if (action.op === 'add') {
            const from = action.from === undefined ? null : poses.find((p) => p.id === action.from)
            if (action.from !== undefined && !from) throw new Error(`없는 자세 id입니다: ${action.from}`)
            let k = poses.length + 1
            while (poses.some((p) => p.id === `p${k}`)) k++
            const added: PoseEntry = { id: `p${k}`, name: action.name, note: action.note ?? '', pose: from ? { ...from.pose } : {} }
            doc = { ...doc, poses: [...poses, added] }
            what.push(`자세 「${action.name}」 더하기(id ${added.id})`)
          } else {
            const entry = poses.find((p) => p.id === action.pose)
            if (!entry) throw new Error(`없는 자세 id입니다: ${action.pose}`)
            if (entry.name !== action.before) throw new Error(`자세 ${action.pose}의 지금 이름은 「${entry.name}」입니다`)
            doc = action.op === 'rename'
              ? { ...doc, poses: poses.map((p) => (p.id === entry.id ? { ...p, name: action.after } : p)) }
              : { ...doc, poses: poses.filter((p) => p.id !== entry.id) }
            what.push(action.op === 'rename' ? `자세 「${entry.name}」 이름을 「${action.after}」로` : `자세 「${entry.name}」 지우기`)
          }
        }
      } catch (error) {
        throw new Error(`아무것도 바꾸지 않았습니다. ${at}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return saveDoc(ctx, opened, args, doc, what)
  }
})

const easeArg = z.enum(EASES as [Ease, ...Ease[]])

const cutAction = z.discriminatedUnion('op', [
  z.object({ op: z.literal('support'), cut: z.string(), before: z.array(z.string()).nullable(), after: z.array(z.string()) }).strict().describe('캐릭터용 사본의 디딤발 id 목록. 자동 판정이면 before는 null'),
  z.object({ op: z.literal('add'), after: z.string().optional().describe('이 컷 id 뒤에. 비우면 맨 뒤'), ms: z.number().int(), label: z.string().optional() }).strict().describe('컷 더하기(계산 컷으로)'),
  z.object({ op: z.literal('remove'), cut: z.string() }).strict().describe('컷 지우기'),
  z.object({ op: z.literal('move'), cut: z.string(), to: z.number().int().min(1).describe('옮긴 뒤 몇 번째(1부터)') }).strict().describe('컷 순서 바꾸기'),
  z.object({ op: z.literal('ms'), cut: z.string(), before: z.number(), after: z.number().int() }).strict().describe('컷 시간(ms) 바꾸기'),
  z.object({ op: z.literal('label'), cut: z.string(), before: z.string(), after: z.string() }).strict().describe('컷 이름 바꾸기'),
  z.object({ op: z.literal('key'), cut: z.string() }).strict().describe('계산 컷을 지금 계산된 자세 그대로 키로 만들기'),
  z.object({ op: z.literal('unkey'), cut: z.string() }).strict().describe('키를 풀어 계산 컷으로(첫 컷은 안 됨)'),
  z.object({ op: z.literal('ease'), cut: z.string(), before: easeArg, after: easeArg }).strict().describe('키에서 다음 키까지의 보간(step 바로 바뀜, linear 고르게, smooth 부드럽게)'),
  z.object({ op: z.literal('loop'), before: z.boolean(), after: z.boolean() }).strict().describe('반복 켜고 끄기')
])

function cutIndex(doc: MotionDoc, id: string): number {
  const i = doc.cuts.findIndex((c) => c.id === id)
  if (i < 0) throw new Error(`없는 컷 id입니다: ${id}. 있는 컷: ${doc.cuts.map((c) => c.id).join(', ')}`)
  return i
}

const cutsTool = defineTool({
  name: 'mannequin_cuts',
  title: '동작 컷 다루기',
  description:
    '모형 동작의 컷을 더하고(add), 지우고(remove), 순서를 바꾸고(move), 시간(ms), 이름(label), 키로 만들기(key), 키 풀기(unkey), 보간(ease), 반복(loop)을 고칩니다. ' +
    `컷은 ${CUT_LIMIT.min}–${CUT_LIMIT.max}개, 시간은 정수 ms이고 첫 컷은 늘 키입니다. actions를 차례로 적용하고, 범위 밖이거나 before가 지금 값과 다른 것이 하나라도 있으면 아무것도 바꾸지 않습니다.`,
  readOnly: false,
  input: { baseHash: baseHashArg, actions: z.array(cutAction).min(1), reason: reasonArg },
  async run(ctx, args) {
    const opened = await openDoc(ctx)
    if (opened.view.document.kind !== 'motion') throw new Error('mannequin_cuts는 모형 동작에서만 씁니다')
    let doc: MotionDoc = opened.view.document
    const what: string[] = []
    for (const [n, action] of args.actions.entries()) {
      try {
        if (action.op === 'loop') {
          if (action.before !== doc.loop) throw new Error(`반복은 지금 ${doc.loop ? '켬' : '끔'}입니다`)
          doc = { ...doc, loop: action.after }
          what.push(`반복 ${action.after ? '켬' : '끔'}`)
          continue
        }
        if (action.op === 'add') {
          const problem = msProblem(action.ms)
          if (problem) throw new Error(problem)
          if (doc.cuts.length >= CUT_LIMIT.max) throw new Error(`컷은 ${CUT_LIMIT.max}개까지입니다`)
          const at = action.after === undefined ? doc.cuts.length - 1 : cutIndex(doc, action.after)
          const added = { id: newCutId(doc.cuts), label: action.label ?? '', ms: action.ms }
          doc = { ...doc, cuts: [...doc.cuts.slice(0, at + 1), added, ...doc.cuts.slice(at + 1)] }
          what.push(`컷 ${at + 2} 더하기(id ${added.id}, ${action.ms}ms)`)
          continue
        }
        const i = cutIndex(doc, action.cut)
        const cut = doc.cuts[i]
        if (action.op === 'remove') {
          if (doc.cuts.length <= CUT_LIMIT.min) throw new Error('컷이 하나뿐입니다')
          const cuts = doc.cuts.filter((c) => c.id !== cut.id)
          const keys = Object.fromEntries(Object.entries(doc.keys).filter(([k]) => k !== cut.id))
          // As on the screen: the new first cut keeps the pose it had, as a key.
          if (i === 0 && !keys[cuts[0].id]) keys[cuts[0].id] = { pose: cutPose(doc, 1), ease: doc.keys[cut.id]?.ease ?? 'step' }
          doc = { ...doc, cuts, keys, hit: doc.hit?.cutId === cut.id ? null : doc.hit }
          what.push(`컷 ${i + 1} 지우기`)
        } else if (action.op === 'move') {
          if (action.to > doc.cuts.length) throw new Error(`컷은 ${doc.cuts.length}번째까지 있습니다`)
          const cuts = doc.cuts.filter((c) => c.id !== cut.id)
          cuts.splice(action.to - 1, 0, cut)
          doc = { ...doc, cuts }
          what.push(`컷 ${i + 1}을 ${action.to}번째로`)
        } else if (action.op === 'support') {
          if (!ctx.key.mannequinDoc?.poseRun) throw new Error('디딤발 지정은 캐릭터용 사본만 가능합니다.')
          if (JSON.stringify(cut.support ?? null) !== JSON.stringify(action.before)) throw new Error('디딤발이 바뀌었습니다.')
          doc = { ...doc, cuts: doc.cuts.map(c => c.id === cut.id ? { ...c, support: action.after } : c) }
          what.push(`컷 ${i + 1} 디딤발 ${action.after.join(', ')}`)
        } else if (action.op === 'ms') {
          if (action.before !== cut.ms) throw new Error(`컷 ${i + 1}의 지금 시간은 ${cut.ms}ms입니다`)
          const problem = msProblem(action.after)
          if (problem) throw new Error(problem)
          doc = { ...doc, cuts: doc.cuts.map((c) => (c.id === cut.id ? { ...c, ms: action.after } : c)) }
          what.push(`컷 ${i + 1} ${cut.ms}ms → ${action.after}ms`)
        } else if (action.op === 'label') {
          if (action.before !== cut.label) throw new Error(`컷 ${i + 1}의 지금 이름은 「${cut.label}」입니다`)
          doc = { ...doc, cuts: doc.cuts.map((c) => (c.id === cut.id ? { ...c, label: action.after.trim() } : c)) }
          what.push(`컷 ${i + 1} 이름 「${action.after.trim()}」`)
        } else if (action.op === 'key') {
          if (doc.keys[cut.id]) throw new Error(`컷 ${i + 1}은 이미 키입니다`)
          doc = { ...doc, keys: { ...doc.keys, [cut.id]: { pose: cutPose(doc, i), ease: 'step' } } }
          what.push(`컷 ${i + 1}을 키로`)
        } else if (action.op === 'unkey') {
          if (!doc.keys[cut.id]) throw new Error(`컷 ${i + 1}은 키가 아닙니다`)
          if (i === 0) throw new Error('첫 컷은 키입니다')
          doc = { ...doc, keys: Object.fromEntries(Object.entries(doc.keys).filter(([k]) => k !== cut.id)) }
          what.push(`컷 ${i + 1} 키 풀기`)
        } else {
          const key = doc.keys[cut.id]
          if (!key) throw new Error(`컷 ${i + 1}은 키가 아니라 보간이 없습니다`)
          if (key.ease !== action.before) throw new Error(`컷 ${i + 1}의 지금 보간은 ${key.ease}입니다`)
          doc = { ...doc, keys: { ...doc.keys, [cut.id]: { ...key, ease: action.after } } }
          what.push(`컷 ${i + 1} 보간 ${EASE_WORDS[action.after]}`)
        }
      } catch (error) {
        throw new Error(`아무것도 바꾸지 않았습니다. actions[${n}] ${action.op}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    return saveDoc(ctx, opened, args, doc, what)
  }
})

const previewTool = defineTool({
  name: 'mannequin_preview',
  title: '자세 보기',
  description: '자세 모음의 자세(pose)나 동작의 컷(cut, 계산 컷도 됨)에 values를 얹은 자세를 고른 방향에서 그려 줍니다. 문서는 바뀌지 않습니다.',
  readOnly: true,
  input: { check: z.boolean().optional().describe('true면 그림 대신 움직임 검사를 글로 받습니다. 캐릭터의 동작 사본에서 자세를 다 맞춘 뒤 한 번만'), draft: z.boolean().optional(), amount: number.min(0).max(1).optional(), pose: poseArg, cut: cutArg, values: z.record(z.string(), number).optional().describe('얹을 값 이름 → 값'), view: viewArg },
  async run(ctx, args) {
    const { view } = await openDoc(ctx)
    const doc = view.document
    const run = ctx.key.mannequinDoc?.poseRun
    if (run && doc.kind === 'motion' && args.check) return { text: movementNotes(run), images: [] }
    if (run && doc.kind === 'motion' && !args.cut && !args.values) return characterPreview(ctx.key.libraryRoot, run, doc, !!args.draft, args.amount)
    const target = pick(doc, args, false)
    const template = bodyPlanFor(doc)
    const refused = Object.entries(args.values ?? {}).flatMap(([key, value]) => {
      const problem = poseValueProblem(template, key, value)
      return problem ? [`${key} ${numberText(value)} → ${problem}`] : []
    })
    if (refused.length) throw new Error(`범위 밖이거나 없는 값입니다: ${refused.join(' / ')}`)
    const shown = { ...target.pose, ...(args.values ?? {}) }
    if (run && doc.kind === 'motion') return characterPreview(ctx.key.libraryRoot, run, target.put(shown) as MotionDoc, !!args.draft, args.amount)
    return { text: `${target.label} · 얹은 값 ${Object.keys(args.values ?? {}).length}개 · 값: ${poseText(shown)}`, images: [{ label: target.label, png: png(posesPicture(doc, [shown], args.view)) }] }
  }
})

const undoTool = defineTool({
  name: 'pixel_undo',
  title: '되돌리기',
  description: '이 실행이 이 문서에 한 가장 최근 편집 하나를 되돌립니다. 가장 최근 편집이 사람이나 다른 실행의 것이면 되돌리지 않습니다.',
  readOnly: false,
  input: { baseHash: baseHashArg },
  async run(ctx, args) {
    requireEdit(ctx)
    const opened = await openDoc(ctx)
    checkBase(opened.view, args.baseHash)
    const reason = opened.view.undoReason
    if (reason === null) throw new Error('되돌릴 편집이 없습니다')
    const run = ctx.key.mannequinDoc?.poseRun
    const undone = run ? stagePose(run, args.baseHash) : await save(ctx, () => actLibraryDocAs(opened.lib, opened.kind, opened.id, author(ctx.key), { type: 'undo', hash: args.baseHash }, () => assertLive(ctx)))
    return {
      text: [`되돌렸습니다: 「${reason}」`, `새 문서 해시(다음 편집의 baseHash): ${undone.hash}`].join('\n'),
      images: [{ label: '되돌린 뒤', png: png(posesPicture(undone.document, docPoses(undone.document))) }]
    }
  }
})

/** The library 모형 tools; `mannequin_cuts` only on a motion. */
const templateTool = defineTool({
  name: 'motion_template', title: '동작 틀', readOnly: false,
  description: '비워 두면 동작 틀과 시간표를 읽습니다. template, values, baseHash, reason을 주면 사본을 다시 만듭니다.',
  input: { template: z.string().optional(), values: z.record(z.string(), number).optional(), baseHash: baseHashArg.optional(), reason: reasonArg.optional() },
  async run(ctx, args) {
    const opened = await openDoc(ctx)
    const run = ctx.key.mannequinDoc!.poseRun!
    const asset = await stageAsset({ root: ctx.key.libraryRoot, assetId: run.assetId })
    const { fit, weapon, held } = await poseContext(asset, opened.id)
    const { document } = opened.view
    const from = document.kind === 'motion' ? document.from : undefined
    // The attack this copy already is keeps its arm.
    const basisFor = (id: string) => basisOf(fit, from?.template === id ? from.basis.hand : strikingHand(held))
    const templates = templatesFor(fit)
    if (!args.template) {
      const list = templates.map(t => {
        const doc = templateMotion(t, defaultValues(t, weapon), basisFor(t.id))
        return { id: t.id, name: t.name, values: templateValues(t, weapon), cuts: doc.cuts, keys: Object.keys(doc.keys), loop: doc.loop, hit: doc.hit }
      })
      return { text: JSON.stringify(list), images: [] }
    }
    const t = templates.find(t => t.id === args.template)
    if (!t || !args.baseHash || !args.reason) throw new Error('이 몸의 틀 id와 baseHash, reason이 필요합니다.')
    const values = { ...defaultValues(t, weapon), ...args.values }
    for (const [id, value] of Object.entries(values)) {
      const def = templateValues(t, weapon).find(d => d.id === id)
      if (!def || value < def.min || value > def.max || def.choices && !def.choices.includes(value)) throw new Error(`${id} 범위 밖 · ${def ? def.choices ?? [def.min, def.max] : '없는 값'}`)
    }
    const next = templateMotion(t, values, basisFor(t.id), true)
    return saveDoc(ctx, opened, { baseHash: args.baseHash, reason: args.reason }, { ...onPlanOf(next, fit), name: opened.view.document.name }, [t.name])
  }
})

export function mannequinLibraryTools(kind: MannequinDocKind, character = false): AiTool[] {
  return [readTool, ...(character ? [templateTool] : []), poseTool, poseSetTool, ...(kind === 'motion' ? [cutsTool] : []), previewTool, undoTool]
}
