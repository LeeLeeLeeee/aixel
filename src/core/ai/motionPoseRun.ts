import { holdsPoses, type BodyPlanRef } from '../../shared/bodyPlan'
import type { MannequinFit } from '../../shared/mannequin'
import { poseDirectionFit } from '../../shared/motionPose'
import type { MannequinDocView } from '../../shared/mannequinLibrary'
import { reverseTurn, turnMismatch } from '../../shared/bodyTurn'
import { cutPose, FLOOR_TOLERANCE, type MotionDoc } from '../../shared/mannequinMotion'
import { motionGround } from '../../shared/bodyMotion'
import { cutRgba, sheetFrame } from '../../shared/mannequinSheet'
import { projectMotion } from '../../shared/motionPoseChecks'
import { smoothFlip } from '../../shared/flipPath'
import type { PoseSize } from '../../shared/motionPlan'
import { checkPhysics, type Feel, type PhysicsCheck } from '../../shared/motionPhysics'
import { fixPhysics, fixWords, issueWords, physicsIssues } from '../../shared/physicsFix'
import { hashJson } from '../hash'
import { decodePng } from '../png'
import { stageAsset } from '../stages/character'
import { poseContext, previewDirections } from '../stages/motionPose'
import { flipNotes, readSketch, sideSheet } from '../stages/motionSketch'
import { png, type ToolImage, type ToolOutput } from './toolBase'
import { enlarge, sideBySide } from './view'

/** Only the completed run writes to the library, as a single undo step. */
export interface PoseRun {
  assetId: string
  resourceRoot: string
  pythonPath?: string
  base: MannequinDocView
  edits: MannequinDocView[]
  /** W228: the sketch the poses are read from. Its cuts, times and turn were settled by the person. */
  sketch?: string
  /** W232: the character's 모형. It may curl where the version the motion was made on does not. */
  body?: MannequinFit
  /** W233: the lengths the poses are drawn with, and how strictly the movement is checked. */
  size?: PoseSize
  feel?: Feel
  /** W233: the movement was told to the AI. It is told once. */
  told?: true
}

/** The body whose values the run may write: the motion's own, or the 모형's when it is the same body. */
export const poseBody = (run: PoseRun | undefined, doc: BodyPlanRef): BodyPlanRef => run?.body && holdsPoses(doc, run.body) ? run.body : doc

export const currentPose = (run: PoseRun) => run.edits.at(-1) ?? run.base

/** A cut the person fixed whose words, key or pose would change. */
function changedHeldCut(before: MotionDoc, after: MotionDoc): string | null {
  for (const [i, cut] of before.cuts.entries()) {
    if (!cut.held) continue
    const same = (doc: MotionDoc) => hashJson([doc.cuts[i], doc.keys[cut.id], cutPose(doc, i)])
    if (!after.cuts[i] || same(before) !== same(after)) return cut.id
  }
  return null
}

/** A part moved off its joint: the picture's own proportions would stretch the body, and it changes size between cuts. */
function movedPart(before: MotionDoc, after: MotionDoc): string | null {
  for (const [id, { pose }] of Object.entries(after.keys)) {
    const key = Object.keys(pose).find((name) => /\.[xyz]$/.test(name) && !name.startsWith('root.') && pose[name] !== (before.keys[id]?.pose[name] ?? 0))
    if (key) return `${id} ${key}`
  }
  return null
}

function sketchReadProblem(before: MotionDoc, after: MotionDoc): string | null {
  // The words are not settled: they were written before the poses, and the drawing AI follows them (W231).
  const settled = (doc: MotionDoc) => hashJson([doc.cuts.map(({ id, ms, air }) => [id, ms, air]), Object.keys(doc.keys).sort(), doc.loop, doc.turn, doc.travel])
  if (settled(before) !== settled(after)) return '시안의 컷 수, 순서, 시간, 사이 컷과 도는 방향은 사람이 정했습니다. 키 컷의 자세와 컷 이름만 고쳐 주세요.'
  const moved = movedPart(before, after)
  if (moved) return `${moved}: 부위 위치는 옮기지 않습니다. 몸 비율은 캐릭터의 것이니 각도와 root 값만 고쳐 주세요.`
  const floating = after.cuts.find((cut) => cut.support?.length && ((after.keys[cut.id]?.pose['root.y'] ?? 0) > FLOOR_TOLERANCE || cut.air))
  return floating ? `${floating.id}은 뜬 컷이라 디딤발을 넣지 않습니다.` : null
}

/** W232: the poses of a sketch with the turning cuts kept in line, unless that would change a cut the person fixed. */
function inLine(run: PoseRun, document: MotionDoc, middlesOf?: (doc: MotionDoc) => number[]): MotionDoc {
  if (!run.sketch || !run.body) return document
  const smooth = smoothFlip(run.body, document, middlesOf)
  return changedHeldCut(document, smooth) ? document : smooth
}

/** What the run leaves. The person's turn comes before the AI's: a motion that turns the other way is turned back when that is enough. */
export function finishedPose(run: PoseRun, middlesOf?: (doc: MotionDoc) => number[]): { document: MotionDoc; notice?: string } | null {
  const document = run.edits.at(-1)?.document
  if (document?.kind !== 'motion') return null
  if (!turnMismatch(document)) return { document: inLine(run, document, middlesOf) }
  const reversed = reverseTurn(document)
  if (turnMismatch(reversed) || changedHeldCut(document, reversed)) return { document }
  return { document: inLine(run, reversed, middlesOf), notice: 'AI가 반대쪽으로 돌려서 고른 방향으로 바꿨습니다.' }
}

/**
 * W233: a finished pose with what the app can work out put right: heights, times, turns and places. The cuts the person
 * fixed stay, and so does everything when a cut between two keys that they fixed would move along.
 */
export function movingRight(run: PoseRun, document: MotionDoc): { document: MotionDoc; notices: string[] } {
  if (!run.body) return { document, notices: [] }
  const fixed = fixPhysics(run.body, document, run)
  if (fixed === document || changedHeldCut(document, fixed)) return { document, notices: [] }
  return { document: fixed, notices: [`움직임에 맞춰 앱이 고침 · ${fixWords(document, fixed).join(' · ')}`] }
}

/** W233: what is wrong with how the poses move once the app has put right what it can. Told once, for the AI to change the poses. */
export function movementNotes(run: PoseRun): string {
  if (!run.body) return '움직임 검사를 할 모형이 없습니다.'
  if (run.told) return '움직임 검사는 이미 한 번 알려 드렸습니다. 남은 것은 앱이 사람에게 알리니 그대로 끝내세요.'
  run.told = true
  const { document } = movingRight(run, currentPose(run).document as MotionDoc)
  const result = checkPhysics(run.body, document, run)
  const advice = result.advice.filter(({ cut }) => !document.cuts[cut].held)
  const issues = physicsIssues(result).filter(({ cut }) => !document.cuts[cut].held)
  if (!issues.length && !advice.length) return '움직임 검사 · 자세를 바꿀 컷이 없습니다.'
  const named = (cut: number, to?: number): string => to === undefined ? document.cuts[cut].id : `${document.cuts[cut].id}→${document.cuts[to].id}`
  return ['움직임 검사(한 번만 알려 드립니다). 높이, 시간, 앞뒤 위치는 앱이 맞추니 아래 컷의 관절 각도만 고치세요.',
    ...advice.map(({ cut, to, text }) => `- ${named(cut, to)} ${text}${to === undefined ? '' : ' 컷 수가 고정되어 있으면 사이 컷이 필요한 곳을 인계하세요.'}`),
    ...issues.map((issue) => `- ${named(issue.cut, issue.to)} ${issueWords(issue, run.body!.scale)}${HINTS[issue.check] ? `. ${HINTS[issue.check]}` : ''}`)].join('\n')
}

const HINTS: Partial<Record<PhysicsCheck, string>> = {
  crouch: '뛰기 전에 무릎과 엉덩이를 더 굽혀 몸을 낮춥니다', landing: '내려올 때 무릎과 엉덩이를 더 굽혀 받습니다',
  balance: '몸통을 기울이거나 발을 옮겨 몸 한가운데를 디딘 발 위에 둡니다', stretch: '디딘 두 발이 앞뒤 컷과 같은 자리에 오게 다리 각도를 맞춥니다',
  slip: '디딘 발이 앞뒤 컷과 같은 자리에 오게 다리 각도를 맞춥니다', jerk: '앞뒤 컷과 너무 다른 관절을 줄입니다', seam: '마지막 컷이 첫 컷으로 이어지게 합니다'
}

export function stagePose(run: PoseRun, hash: string, document?: MotionDoc, reason?: string) {
  const view = currentPose(run)
  if (hash !== view.hash) throw new Error('문서가 바뀌었습니다. 다시 읽어 주세요.')
  if (!document) {
    if (!run.edits.pop()) throw new Error('이번 실행에서 고친 컷이 없습니다.')
    return currentPose(run)
  }
  const before = view.document as MotionDoc
  const held = changedHeldCut(before, document)
  if (held) throw new Error(`${held}은 사람이 고친 컷입니다. 잠금을 풀기 전에는 고칠 수 없습니다.`)
  const sketched = run.sketch && sketchReadProblem(before, document)
  if (sketched) throw new Error(sketched)
  const next = { ...view, hash: hashJson(document), document, undoReason: reason ?? null }
  if (next.hash !== hash) run.edits.push(next)
  return next
}

export async function characterPreview(root: string, run: PoseRun, doc: MotionDoc, draft: boolean, amount?: number): Promise<ToolOutput> {
  const asset = await stageAsset({ root, assetId: run.assetId })
  const session = await poseContext(asset, run.base.id)
  if (amount !== undefined) session.directions.forEach(d => { d.amount = amount })
  const directions = draft ? await previewDirections(asset, session, doc, run) : session.directions
  const images: ToolImage[] = []
  const text: string[] = []
  if (run.sketch) {
    images.push({ label: '시안과 같은 배치의 옆모습 모형', png: png(sideSheet(session.fit, doc)) })
    const turned = turnMismatch(doc)
    if (turned) text.push(`${turned}. 사람이 고른 방향이 먼저입니다`)
    text.push(...flipNotes(session.fit, doc, (await readSketch(asset, run.sketch))?.sketch.cuts ?? []))
    doc.cuts.forEach((cut, i) => { if (cut.air && !((cutPose(doc, i)['root.y'] ?? 0) > FLOOR_TOLERANCE)) text.push(`${cut.id} 뜬 컷인데 root.y가 0입니다`) })
  }
  for (const d of directions) {
    if (d.flip) continue
    const fit = poseDirectionFit(session, d)
    const frames = projectMotion(fit, doc, d.amount)
    const ground = motionGround(doc)
    const box = sheetFrame(fit, frames.map(f => f.pose), null, ground)
    const model = sideBySide(frames.map(f => ({ width: box.width, height: box.height,
      data: cutRgba(box.fit, f.pose, box.width, box.height, true, ground, f.model) })), 2)
    images.push({ label: `${d.dir} 모형`, png: png(model) })
    text.push(`${d.dir} 과장 ${d.amount} · ${d.error ?? (d.ready ? '초안' : '부위 판 없음')}`)
    frames.forEach((f, i) => text.push(`${doc.cuts[i].id} 디딤${doc.cuts[i].support ? '' : '(자동)'} ${f.support.join(',') || '없음'} ${doc.cuts[i].held ? '사람 잠금' : ''} ${(d.warnings?.[i] ?? f.warnings).join(' ')}`))
    if (!draft || !d.pictures) continue
    const strip = sideBySide(d.pictures.map(p => decodePng(Buffer.from(p.split(',')[1], 'base64'))), 1)
    for (const scale of [1, 4]) images.push({ label: `${d.dir} 초안 ${scale}배`, png: png(scale === 1 ? strip : enlarge(strip, scale)) })
  }
  return { images, text: text.join('\n') }
}
