// W60l (audit-w60k 상 1): 「뒤 단계 이어서 다시 만들기」. After a new 손질 version, the 모형, 관절 and 부위 of a part
// character are brought onto it in one go: 모형 starts again from the new 손질 with its fit carried over and is
// confirmed, 관절 and 부위 are run by the app's script and taken in, 관절 is confirmed. Only 부위 is left for the person
// to look at and confirm. A stage the person changed by hand (관절 points, 무기, 부위 cells) stops the chain once and asks.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { PixelDocument } from '../methods/pixel/document'
import { StageStore, documentHash, type DraftFile } from '../stage'
import { inputKey } from '../kinds/tileRegistry'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import type { RigChainChoice, RigChainRequest, RigChainResult, RigChainStage } from '../../shared/rigChain'
import type { StageTarget, StageView } from '../../shared/stages'
import type { RunStartRequest } from '../../shared/runs'
import { JOINTS, PARTS, TOUCH, stageAsset, stageContext } from './character'
import { stageGraph } from './kinds'
import { rigLayer } from './rigStages'
import { acceptPixelStage, prepareStageRun, runPixelStage, withFittedModel, type PrepareStageOptions } from './runs'
import { chooseUpstream, confirmStage, newestInputs, openStage, readPinned, store } from './state'

const script = (name: string): RunStartRequest['worker'] => ({ type: 'app', job: 'script', name })

/** The stage's newest confirmed version was made from older inputs than the newest ones (or there is none yet). */
async function behind(target: StageTarget): Promise<boolean> {
  const ctx = await stageContext(target)
  const latest = await store(ctx).latestVersion()
  if (!latest) return true
  const newest = await newestInputs(ctx)
  return newest.some((input) => !latest.inputs.some((used) => inputKey(used) === inputKey(input) && used.version >= input.version))
}

/** The draft the newest version was confirmed from, when the person edited it by hand (its edit history has a human edit). */
async function handEdits(stage: StageStore<PixelDocument>): Promise<boolean> {
  if (!(await stage.hasDraft())) return false
  const draft = await stage.readDraft()
  const latest = await stage.latestVersion()
  if (!latest || latest.documentHash !== documentHash(draft.document)) return false
  if (stage.stageId === PARTS && (rigLayer(draft.document)?.moves?.length ?? 0) > 0) return true
  for (const id of draft.history.done) if ((await stage.readEdit(id)).author === 'human') return true
  return false
}

const QUESTIONS: Record<Exclude<RigChainStage, typeof MANNEQUIN_STAGE>, { text: string; keep: string; fresh: string }> = {
  '05-joints': {
    text: '관절 단계에서 관절 점이나 무기를 손으로 고쳤습니다. 고친 관절을 새 그림에 그대로 두고 이어 갈지, 모형에서 새로 잡을지 골라 주세요.',
    keep: '고친 관절 그대로 두고 이어 가기', fresh: '모형에서 새로 잡기'
  },
  '06-parts': {
    text: '부위 단계에서 칸을 손으로 옮겼습니다. 옮긴 칸을 그대로 두고 새 그림으로 다시 자를지, 처음부터 새로 자를지 골라 주세요.',
    keep: '옮긴 칸 그대로 두고 이어 가기', fresh: '처음부터 새로 자르기'
  }
}

/** What stops the chain on a stage that cannot be confirmed as it is: its own reason, in the stage's words. */
function stopWhy(view: StageView): string | null {
  return view.confirmReason?.text ?? view.confirmWhy
}

async function runScript(target: StageTarget, task: RunStartRequest['task'], seen: string | null, options: PrepareStageOptions): Promise<void> {
  const prepared = await prepareStageRun({ target, worker: script(target.stageId === JOINTS ? '관절' : '부위'), task, seenDraftHash: seen }, options)
  const dir = await mkdtemp(join(tmpdir(), 'aixel-chain-'))
  try {
    await acceptPixelStage(prepared, await runPixelStage(prepared, dir, { pythonPath: options.pythonPath }), `chain-${randomUUID()}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** 모형: start again from the newest 손질 (the fit goes on, chooseUpstream), then confirm when its checks let it. */
async function chainModel(target: StageTarget): Promise<RigChainResult | null> {
  const stage = new StageStore<PixelDocument>(await stageAsset(target), MANNEQUIN_STAGE)
  const touch = (await newestInputs(await stageContext(target))).find(({ stageId }) => stageId === TOUCH)
  const draft: DraftFile<PixelDocument> | null = await stage.hasDraft() ? await stage.readDraft() : null
  const onNewest = !!touch && draft?.origin?.inputs.some((input) => input.stageId === TOUCH && input.version === touch.version)
  if (!onNewest) await chooseUpstream(target, TOUCH, 'restart')
  const view = await openStage(target)
  const why = stopWhy(view)
  if (why || !view.draft) return { kind: 'stopped', stageId: MANNEQUIN_STAGE, message: `모형 단계에서 멈췄습니다. ${why ?? '확정할 작업본이 없습니다.'}` }
  await confirmStage(target, view.draft.documentHash)
  return null
}

/**
 * 관절 or 부위 on the newest inputs. `keep`: the hand-edited rig goes on (관절: its skeleton on the new 손질 picture;
 * 부위: its moved cells, cut again from the new 관절); otherwise the script starts again from the inputs.
 */
async function chainRig(target: StageTarget, choice: RigChainChoice | undefined, options: PrepareStageOptions): Promise<RigChainResult | null> {
  const id = target.stageId as typeof JOINTS | typeof PARTS
  const ctx = await stageContext(target)
  const stage = store(ctx)
  const edited = await handEdits(stage)
  if (edited && !choice) return { kind: 'ask', stageId: id, ...QUESTIONS[id] }
  if (edited && choice === 'keep') {
    const draft = await stage.readDraft()
    const newest = await newestInputs(ctx)
    const inputs = id === JOINTS ? await withFittedModel(ctx, newest) : newest
    const oldRig = rigLayer(draft.document)
    if (!oldRig) throw new Error('손으로 고친 리그를 찾을 수 없습니다')
    const picture = id === JOINTS ? (await readPinned(ctx.asset, inputs[0])).document : null
    const document: PixelDocument = picture ? { ...picture, layers: [...picture.layers, structuredClone(oldRig)] } : draft.document
    const kept = await stage.replaceDraft(document, 'human', { inputs, startedFrom: inputs[0] }, draft)
    await runScript(target, { kind: 'stage' }, documentHash(kept.document), options)
  } else {
    await runScript(target, { kind: 'redo', redo: { kind: 'restart', reason: null } }, null, options)
  }
  if (id === PARTS) return null
  const view = await openStage(target)
  const why = stopWhy(view)
  if (why || !view.draft) return { kind: 'stopped', stageId: id, message: `관절 단계에서 멈췄습니다. 작업본은 새로 만들었습니다. ${why ?? '확정할 작업본이 없습니다.'}` }
  await confirmStage(target, view.draft.documentHash)
  return null
}

/** Which of 모형, 관절, 부위 the chain would make again now (empty: nothing behind 손질). */
export async function rigChainBehind(root: string, assetId: string): Promise<RigChainStage[]> {
  const asset = await stageAsset({ root, assetId })
  if (!asset.meta.partRig) return []
  const ids = new Set((await stageGraph(asset)).stages.map(({ id }) => id))
  const touch = await new StageStore<PixelDocument>(asset, TOUCH).latestVersion()
  if (!touch) return []
  const order: RigChainStage[] = [MANNEQUIN_STAGE, JOINTS, PARTS]
  const behindIds: RigChainStage[] = []
  for (const stageId of order) {
    if (!ids.has(stageId)) continue
    // A stage after one that is behind is behind too: it will be made from that stage's new version.
    if (behindIds.length || await behind({ root, assetId, stageId })) behindIds.push(stageId)
  }
  // Nothing confirmed after 손질 yet is the first making, not a chain.
  const anyConfirmed = await Promise.all(order.filter((id) => ids.has(id)).map((stageId) => new StageStore<PixelDocument>(asset, stageId).latestVersion()))
  return anyConfirmed.some(Boolean) ? behindIds : []
}

export async function runRigChain(request: RigChainRequest, options: PrepareStageOptions = {}): Promise<RigChainResult> {
  const { root, assetId } = request
  const behindIds = await rigChainBehind(root, assetId)
  if (!behindIds.length) return { kind: 'done', stageId: PARTS, message: '뒤 단계가 이미 새 손질 판으로 만들어져 있습니다.' }
  const made: string[] = []
  for (const stageId of behindIds) {
    const target = { root, assetId, stageId }
    const stopped = stageId === MANNEQUIN_STAGE ? await chainModel(target) : await chainRig(target, request.choices?.[stageId], options)
    if (stopped) return made.length && stopped.kind === 'stopped' ? { ...stopped, message: `${made.join(', ')}. ${stopped.message}` } : stopped
    if (stageId !== PARTS) {
      const version = (await new StageStore<PixelDocument>(await stageAsset(target), stageId).latestVersion())!.version
      made.push(`${stageId === MANNEQUIN_STAGE ? '모형' : '관절'} ${version}판을 확정했습니다`)
    }
  }
  return { kind: 'done', stageId: PARTS, message: `${[...made, '부위 작업본을 새로 만들었습니다'].join(', ')}. 부위를 보고 확정해 주세요.` }
}
