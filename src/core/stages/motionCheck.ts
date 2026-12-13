/**
 * W71 3-2: the one way into a rig motion's cut check. A motion made by turning parts is checked as before
 * (`inspectRigMotion`). A drawn motion's rig layer is hidden (a reference), so that check would see an empty body:
 * its cuts go to `inspectDrawn` instead.
 */
import type { MotionPicture, RigMotionIssue } from '../../shared/motions'
import type { PixelDocument } from '../methods/pixel/document'
import { findRigLayer } from '../methods/pixel/rigChanges'
import type { SkippedCheck } from './state'
import { DRAWN_LAYER_ID, type DrawnRecord } from './drawnCuts'
import { inspectRigMotion, type RigMotionBuild } from './rigMotion'

type Options = Parameters<typeof inspectRigMotion>[2]
type Result = { failures: RigMotionIssue[]; skipped: SkippedCheck[] }

export interface MotionCheckInput extends RigMotionBuild {
  picture: MotionPicture | undefined
  /** A drawn motion's `drawn.json`: what fitting each cut noticed shows as a notice. */
  record?: DrawnRecord
}

/** The pose pictures alone: the rig layer shown, the 「그린 컷」 layer and the references left out. */
export function poseDocument(document: PixelDocument): PixelDocument {
  const layers: PixelDocument['layers'] = document.layers.flatMap((layer): PixelDocument['layers'] =>
    layer.kind === 'rig-part' ? [{ ...layer, visible: true }] : layer.id === DRAWN_LAYER_ID || layer.kind === 'reference' ? [] : [layer])
  return { ...document, layers }
}

/**
 * Until 묶음 B's drawn check is joined here: the plan's rules on the pose pictures, as notices only (a pose a person
 * nudged must not stop confirming a cut whose picture is fine, 3-2 「동작 계획」).
 */
async function inspectDrawn(input: MotionCheckInput, folder: string, options: Options, confirmed?: PixelDocument | null): Promise<Result> {
  if (!findRigLayer(input.document)) throw new Error('자세 그림을 지은 리그 레이어가 없습니다.')
  const { failures, skipped } = await inspectRigMotion({ ...input, document: poseDocument(input.document) }, folder, options, confirmed && poseDocument(confirmed))
  return {
    failures: failures.flatMap((issue): RigMotionIssue[] => 'check' in issue && issue.check === 'plan' ? [{ ...issue, notice: true }] : []),
    skipped: skipped.filter(({ id }) => !id.startsWith('drawn.'))
  }
}

/** What fitting the AI's pictures noticed, per cut (3-2 알림: 크기 다름, 칸 넘침, 자세와 어긋남). */
function fitNotices(document: PixelDocument, record: DrawnRecord | undefined): RigMotionIssue[] {
  if (!record) return []
  return document.frames.flatMap(({ id }, i) => (record.cuts[id]?.notes ?? []).map((note) => ({
    text: `${i + 1}번: ${note}`, frameId: id, check: 'drawn' as const, rule: 'fit', notice: true
  })))
}

export async function checkMotionCuts(input: MotionCheckInput, folder: string, options: Options, confirmed?: PixelDocument | null): Promise<Result> {
  if (input.picture !== 'drawn') return inspectRigMotion(input, folder, options, confirmed)
  const result = await inspectDrawn(input, folder, options, confirmed)
  return { ...result, failures: [...result.failures, ...fitNotices(input.document, input.record)] }
}
