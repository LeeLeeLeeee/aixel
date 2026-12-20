import { fitFacing } from '../../shared/mannequin'
import type { MannequinDocView } from '../../shared/mannequinLibrary'
import { cutPose, type MotionDoc } from '../../shared/mannequinMotion'
import { motionGround } from '../../shared/bodyMotion'
import { cutRgba, sheetFrame } from '../../shared/mannequinSheet'
import { projectMotion } from '../../shared/motionPoseChecks'
import { hashJson } from '../hash'
import { decodePng } from '../png'
import { stageAsset } from '../stages/character'
import { poseContext, previewDirections } from '../stages/motionPose'
import { png, type ToolImage, type ToolOutput } from './toolBase'
import { enlarge, sideBySide } from './view'

/** Only the completed run writes to the library, as a single undo step. */
export interface PoseRun {
  assetId: string
  resourceRoot: string
  pythonPath?: string
  base: MannequinDocView
  edits: MannequinDocView[]
}

export const currentPose = (run: PoseRun) => run.edits.at(-1) ?? run.base

export function stagePose(run: PoseRun, hash: string, document?: MotionDoc, reason?: string) {
  const view = currentPose(run)
  if (hash !== view.hash) throw new Error('문서가 바뀌었습니다. 다시 읽어 주세요.')
  if (!document) {
    if (!run.edits.pop()) throw new Error('이번 실행에서 고친 컷이 없습니다.')
    return currentPose(run)
  }
  const before = view.document as MotionDoc
  for (const [i, cut] of before.cuts.entries()) {
    if (!cut.held) continue
    const same = (doc: MotionDoc) => hashJson([doc.cuts[i], doc.keys[cut.id], cutPose(doc, i)])
    if (!document.cuts[i] || same(before) !== same(document)) throw new Error(`${cut.id}은 사람이 고친 컷입니다. 잠금을 풀기 전에는 고칠 수 없습니다.`)
  }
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
  for (const d of directions) {
    if (d.flip) continue
    const fit = fitFacing(session.fit, directions[0].dir, d.dir)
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
