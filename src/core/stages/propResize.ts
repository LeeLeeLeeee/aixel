// W61c (audit-w60k 상 5): 「그림판 크기 바꾸기」 on a prop's 손질. The confirmed 손질 is put on the new canvas, standing
// where it stood, and confirmed as the next 손질 version; `kind-request.json` takes the new size and remembers the move;
// 마무리 starts again from it with its points moved by the same amount (chooseUpstream, 흠 14).
import { PROP_FINISH_STAGE, type KindFinish } from '../../shared/kinds'
import { propCanvasPlan, type PropCanvasResult, type PropCanvasSide, type PropCanvasSize } from '../../shared/propCanvas'
import type { StageTarget } from '../../shared/stages'
import { writeJsonAtomic } from '../fsx'
import { join } from 'node:path'
import { refuseHeld } from '../migrationHold'
import { cutCells, propCanvasWhy, resizedDocument } from '../kinds/propCanvas'
import type { KindRequestFile } from '../kinds/registry'
import { documentHash } from '../stage'
import { TOUCH, stageContext } from './character'
import { readKindRequest } from './kinds'
import { chooseUpstream, graphLock, readDraft, store, versionRef } from './state'

/**
 * Puts the confirmed 손질 (the one the person saw, `seenHash`) on the canvas of `size`. Painted cells that would be cut
 * away are counted and asked about first (`allowCut` answers yes).
 */
export async function resizePropCanvas(target: Omit<StageTarget, 'stageId'>, size: PropCanvasSize, side: PropCanvasSide,
  seenHash: string, allowCut: boolean): Promise<PropCanvasResult> {
  const ctx = await stageContext({ ...target, stageId: TOUCH })
  const made = await graphLock(ctx.asset, async (): Promise<PropCanvasResult> => {
    await refuseHeld(ctx.asset.dir, 'edit')
    const request = await readKindRequest(ctx.asset)
    if (request?.settings.kind !== 'prop' || request.layered) throw new Error('한 장 그림 소품의 손질에서만 그림판 크기를 바꿀 수 있습니다.')
    const latest = await store(ctx).latestVersion()
    const draft = await readDraft(ctx)
    const why = propCanvasWhy(latest, draft ? documentHash(draft.document) : null)
    if (why || !latest) throw new Error(why ?? '')
    if (latest.documentHash !== seenHash) throw new Error('화면을 연 뒤 손질이 바뀌었습니다. 다시 열어 주세요.')
    const { prop } = request.settings
    if (prop.exitFrame && (size.cols !== 1 || size.rows !== 1)) throw new Error('문틀 소품은 바닥 1×1칸 그대로 두고 위쪽 여유만 바꿀 수 있습니다.')
    const plan = propCanvasPlan(prop, size, side)
    if (typeof plan === 'string') throw new Error(plan)
    if (plan.to.width === plan.from.width && plan.to.height === plan.from.height) throw new Error('그림판 크기가 지금과 같습니다. 칸 수를 바꿔 주세요.')
    const cut = await cutCells(latest.document, ctx.asset.blobs, plan.to, plan.shift)
    if (cut > 0 && !allowCut) return { kind: 'ask', cut, to: plan.to }
    const document = await resizedDocument(latest.document, ctx.asset.blobs, plan.to, plan.shift)
    const placed = await store(ctx).replaceDraft(document, 'human', { inputs: latest.inputs, startedFrom: versionRef(ctx.asset, latest) }, draft)
    const version = await store(ctx).commitVersion('human', latest.inputs, documentHash(placed.document))
    const next: KindRequestFile = {
      ...request,
      settings: { kind: 'prop', prop: plan.settings },
      defaults: { ...request.defaults, canvas: plan.to, characterHeight: plan.to.height - 1 },
      canvasChanges: [...request.canvasChanges ?? [], { touchVersion: version.version, from: plan.from, to: plan.to, shift: plan.shift }]
    }
    await writeJsonAtomic(join(ctx.asset.dir, 'kind-request.json'), next)
    return { kind: 'done', touchVersion: version.version, to: plan.to, finish: 'none' }
  })
  if (made.kind !== 'done') return made
  // 마무리, when it was ever started, goes on from the new 손질 with its points moved (or needs its run again).
  const finishTarget: StageTarget = { ...target, stageId: PROP_FINISH_STAGE }
  const finishCtx = await stageContext(finishTarget)
  if (!(await store(finishCtx).latestVersion()) && !(await readDraft(finishCtx))) return made
  const restarted = await chooseUpstream(finishTarget, TOUCH, 'restart').catch(() => null)
  const finish: KindFinish | null | undefined = restarted && (await readDraft(finishCtx))?.document.finish
  return { ...made, finish: finish ? 'moved' : 'again' }
}
