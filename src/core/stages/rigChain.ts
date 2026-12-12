// W60l (audit-w60k 상 1): 「뒤 단계 이어서 다시 만들기」. After a new 손질 version, the 모형, 관절 and 부위 of a part
// character are brought onto it in one go: 모형 starts again from the new 손질 with its fit carried over and is
// confirmed, 관절 and 부위 are run by the app's script and taken in, 관절 is confirmed. Only 부위 is left for the person
// to look at and confirm. A stage the person changed by hand (관절 points, 무기, 부위 cells) stops the chain once and asks.
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { PixelDocument } from '../methods/pixel/document'
import { StageStore, documentHash, type DraftFile } from '../stage'
import { hashJson } from '../hash'
import { writeJsonAtomic } from '../fsx'
import { inputKey } from '../kinds/tileRegistry'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { missingRequestedWeapon, type RigChainChoice, type RigChainRequest, type RigChainResult, type RigChainStage } from '../../shared/rigChain'
import { wordJosa } from '../../shared/korean'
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

/**
 * 관절 skeletons the chain kept for the person (「그대로 두고 이어 가기」), by `skeletonKey`, in the stage folder. Taking
 * a draft in empties its edit history, so this is how a kept skeleton is still known as the person's the next time
 * (and when the script failed after the draft was replaced).
 */
const KEPT_FILE = 'chain-kept.json'
const skeletonKey = (doc: PixelDocument): string | null => {
  const skeleton = rigLayer(doc)?.skeleton
  return skeleton ? hashJson(skeleton) : null
}

async function keptSkeletons(stage: StageStore<PixelDocument>): Promise<string[]> {
  try {
    const raw = JSON.parse(await readFile(join(stage.dir, KEPT_FILE), 'utf8')) as { skeletons?: unknown }
    return Array.isArray(raw.skeletons) ? raw.skeletons.filter((key): key is string => typeof key === 'string') : []
  } catch {
    return []
  }
}

async function markKept(stage: StageStore<PixelDocument>, doc: PixelDocument): Promise<void> {
  const key = skeletonKey(doc)
  const kept = await keptSkeletons(stage)
  if (key && !kept.includes(key)) await writeJsonAtomic(join(stage.dir, KEPT_FILE), { skeletons: [...kept, key] })
}

/**
 * The person's work the chain would lose: a human edit in the draft's history, confirmed or not (리뷰 1), 부위 cell
 * moves, or a 관절 skeleton kept for the person before, in the draft or the newest version (리뷰 2, 3).
 */
async function handEdits(stage: StageStore<PixelDocument>): Promise<boolean> {
  if (!(await stage.hasDraft())) return false
  const draft = await stage.readDraft()
  if (stage.stageId === PARTS && (rigLayer(draft.document)?.moves?.length ?? 0) > 0) return true
  for (const id of draft.history.done) if ((await stage.readEdit(id)).author === 'human') return true
  if (stage.stageId !== JOINTS) return false
  const kept = await keptSkeletons(stage)
  const latest = await stage.latestVersion()
  return [draft.document, latest?.document].some((doc) => {
    const key = doc && skeletonKey(doc)
    return !!key && kept.includes(key)
  })
}

const QUESTIONS: Record<Exclude<RigChainStage, typeof MANNEQUIN_STAGE>, { text: string; keep: string; fresh: string | null }> = {
  '05-joints': {
    text: '관절 단계에서 관절 점이나 무기를 손으로 고쳤습니다. 고친 관절을 새 그림에 그대로 두고 이어 갈지, 모형에서 새로 잡을지 골라 주세요.',
    keep: '고친 관절 그대로 두고 이어 가기', fresh: '모형에서 새로 잡기'
  },
  '06-parts': {
    text: '부위 단계에서 칸을 손으로 옮겼습니다. 옮긴 칸을 그대로 두고 새 그림으로 다시 자를지, 처음부터 새로 자를지 골라 주세요.',
    keep: '옮긴 칸 그대로 두고 이어 가기', fresh: '처음부터 새로 자르기'
  }
}

/** 관절 of a character without a 모형 (리뷰 4): the script cannot make them again (it would start from one torso bone). */
const NO_MODEL_QUESTION = {
  text: '이 캐릭터는 모형이 없어서 관절을 새로 잡으면 몸통 뼈 하나에서 다시 시작합니다. 지금 관절을 새 그림에 그대로 두고 이어 갈지 골라 주세요. 관절을 직접 맞추려면 관절 단계를 여세요.',
  keep: '지금 관절 그대로 두고 이어 가기', fresh: null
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
async function chainRig(target: StageTarget, choice: RigChainChoice | undefined, withoutWeapon: boolean, options: PrepareStageOptions): Promise<RigChainResult | null> {
  const id = target.stageId as typeof JOINTS | typeof PARTS
  const ctx = await stageContext(target)
  const stage = store(ctx)
  const newest = await newestInputs(ctx)
  // Without a 모형 the script has nothing to make 관절 from again: they are only ever kept (and asked first).
  const noModel = id === JOINTS && !newest.some(({ stageId }) => stageId === MANNEQUIN_STAGE)
  const edited = noModel || await handEdits(stage)
  if (edited && !choice) return { kind: 'ask', stageId: id, ...(noModel ? NO_MODEL_QUESTION : QUESTIONS[id]) }
  if (edited && (choice === 'keep' || noModel)) {
    const draft = await stage.readDraft()
    const inputs = id === JOINTS && !noModel ? await withFittedModel(ctx, newest) : newest
    const oldRig = rigLayer(draft.document)
    if (!oldRig) throw new Error('손으로 고친 리그를 찾을 수 없습니다')
    const picture = id === JOINTS ? (await readPinned(ctx.asset, inputs[0])).document : null
    const document: PixelDocument = picture ? { ...picture, layers: [...picture.layers, structuredClone(oldRig)] } : draft.document
    const kept = await stage.replaceDraft(document, 'human', { inputs, startedFrom: inputs[0] }, draft)
    // Marked before the script runs: a failed run leaves this draft, and trying again keeps it again (리뷰 3).
    if (id === JOINTS) await markKept(stage, kept.document)
    await runScript(target, { kind: 'stage' }, documentHash(kept.document), options)
  } else {
    await runScript(target, { kind: 'redo', redo: { kind: 'restart', reason: null } }, null, options)
  }
  if (id === PARTS) return null
  const view = await openStage(target)
  // 끝 확인 1: the request's weapon is not in the new picture: asked here, where the hand-edit question is.
  const weapon = missingRequestedWeapon(view)
  if (weapon && !withoutWeapon && view.draft) {
    return {
      kind: 'ask', stageId: id, keep: '무기 없이 이어 가기', fresh: null, weapon: { name: weapon, draftHash: view.draft.documentHash },
      text: `요청 글에는 ${weapon}${wordJosa(weapon, '이', '가')} 있지만 새 그림의 손에서 찾지 못했습니다. 「무기 더하기」로 손 끝에 무기 뼈를 만들고 관절 단계에서 두 점을 맞추거나, 무기 없이 관절을 확정하고 이어 갈 수 있습니다.`
    }
  }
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
    const stopped = stageId === MANNEQUIN_STAGE ? await chainModel(target) : await chainRig(target, request.choices?.[stageId], !!request.withoutWeapon, options)
    if (stopped) return made.length && stopped.kind === 'stopped' ? { ...stopped, message: `${made.join(', ')}. ${stopped.message}` } : stopped
    if (stageId !== PARTS) {
      const version = (await new StageStore<PixelDocument>(await stageAsset(target), stageId).latestVersion())!.version
      made.push(`${stageId === MANNEQUIN_STAGE ? '모형' : '관절'} ${version}판을 확정했습니다`)
    }
  }
  return { kind: 'done', stageId: PARTS, message: `${[...made, '부위 작업본을 새로 만들었습니다'].join(', ')}. 부위를 보고 확정해 주세요.` }
}
