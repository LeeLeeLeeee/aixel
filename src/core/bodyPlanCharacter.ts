/**
 * M11f (design v4 2-8): a character's 모형 and its body plan. A newer confirmed version is offered on the 모형 stage
 * (「몸 틀 v2가 있음」) and taken only when the person asks (「새 판 받기」); 「이 캐릭터용 몸 틀 만들기」 copies the
 * plan into the library as the character's own and moves the 모형 onto it. Either way only the 모형 draft changes, in one
 * undo step; the character's `meta.bodyPlan` names the confirmed 모형's plan and moves when the 모형 is confirmed.
 */
import { assetBodyPlan, bodyPlan, bodyPlanName, isBuiltInBodyPlan, latestBodyPlan } from '../shared/bodyPlan'
import { bodyValueProblem, jointShiftProblem, MANNEQUIN_STAGE, poseValueProblem, type MannequinFit } from '../shared/mannequin'
import type { MannequinPlanView } from '../shared/mannequinEditor'
import type { AssetHandle } from './asset'
import { rm } from 'node:fs/promises'
import { actBodyPlan, loadLibraryBodyPlans, openBodyPlan, startBodyPlan } from './bodyPlanLibrary'
import { planDir, readVersion } from './bodyPlanStore'
import type { PixelDocument } from './methods/pixel/document'
import { mannequinLayer } from './methods/pixel/mannequin'
import { documentHash, StageStore } from './stage'
import { hashJson } from './hash'
import { openAsset, saveAssetMeta } from './asset'
import type { Library } from './library'
import { partsFit, partsSourceProblem, readPartsSource } from './partsToBody'
import { stageContext } from './stages/character'
import { ensureTouch } from './stages/state'

/** What the 모형 editor says about the plan, and the plan document the window reads the model with. */
export async function planView(asset: AssetHandle, fit: MannequinFit): Promise<MannequinPlanView> {
  const latest = latestBodyPlan(fit.template)
  const newer = latest && latest.version > fit.templateVersion ? latest.version : null
  // M13e: a 두발 or 네발 makes its own plan from 06 while that button is on; when it is off (05 jointed from the 모형,
  // or no 06 yet) this button is the way, so the two never both point at the other.
  const builtInRig = asset.meta.partRig === 'biped' || asset.meta.partRig === 'quadruped'
  const fromParts = builtInRig ? (await partsSourceProblem(asset)) === null : !asset.meta.bodyPlan
  const copyWhy = fromParts
    ? '두발, 네발 캐릭터는 부위 단계 카드의 「부위로 몸 틀 초안 만들기」로 이 캐릭터 그림에 맞춘 몸 틀을 만듭니다(꼬리, 무기 같은 부위 포함)'
    : null
  const document = isBuiltInBodyPlan(fit.template) ? null : await readVersion(asset.lib, fit.template, fit.templateVersion).catch(() => null)
  const newerDocument = newer && !isBuiltInBodyPlan(fit.template) ? await readVersion(asset.lib, fit.template, newer).catch(() => null) : null
  return { name: bodyPlanName(fit), id: fit.template, version: fit.templateVersion, newer, copyWhy, documents: [document, newerDocument].filter((d) => d !== null) }
}

/** The fit on another plan version: values the new version does not have, or holds out of range, are left out. */
function fitOn(fit: MannequinFit, id: string, version: number): MannequinFit {
  const plan = bodyPlan(id, version)
  if (!plan) throw new Error(`이 앱에 없는 몸 틀 ${id} v${version}입니다`)
  const keep = <T>(values: Record<string, T>, problem: (key: string, value: T) => string | null): Record<string, T> =>
    Object.fromEntries(Object.entries(values).filter(([key, value]) => problem(key, value) === null))
  return {
    ...fit, template: id, templateVersion: version,
    body: keep(fit.body, (key, value) => bodyValueProblem(plan, key, value)),
    joints: keep(fit.joints, (key, value) => jointShiftProblem(plan, key, value)),
    rest: keep(fit.rest, (key, value) => poseValueProblem(plan, key, value))
  }
}

async function moveFit(stage: StageStore<PixelDocument>, hash: string, id: string, version: number, reason: string): Promise<void> {
  const draft = await stage.readDraft()
  if (documentHash(draft.document) !== hash) throw new Error('그사이 작업본이 바뀌었습니다. 다시 읽고 고쳐 주세요.')
  const found = mannequinLayer(draft.document)
  if (!found) throw new Error('이 작업본에는 모형이 없습니다.')
  const after = fitOn(found.layer.mannequin, id, version)
  // Only the draft changes here (one undo step); `meta.bodyPlan` follows when the 모형 is confirmed (confirmStage).
  await stage.applyEdit({ author: 'human', reason, baseHash: hash, changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: after as never }] })
}

/** 「새 판 받기」: the 모형 draft moves to the plan's newest confirmed version. */
export async function takeNewerPlan(stage: StageStore<PixelDocument>, hash: string): Promise<void> {
  if (stage.stageId !== MANNEQUIN_STAGE) throw new Error('몸 틀 새 판은 모형 단계에서 받습니다.')
  const found = mannequinLayer((await stage.readDraft()).document)
  if (!found) throw new Error('이 작업본에는 모형이 없습니다.')
  const fit = found.layer.mannequin
  const latest = latestBodyPlan(fit.template)
  if (!latest || latest.version <= fit.templateVersion) throw new Error(`${bodyPlanName(fit)}보다 새 판이 없습니다.`)
  await moveFit(stage, hash, fit.template, latest.version, `몸 틀 새 판 받기: ${bodyPlanName(fit)} → v${latest.version}`)
}

/**
 * 「이 캐릭터용 몸 틀 만들기」: a library plan copied from the one the 모형 reads, confirmed as its v1 (the same body),
 * and the 모형 moved onto it. Returns the new plan's id (the person edits it in the library, then takes v2 here).
 */
export async function copyPlanForCharacter(stage: StageStore<PixelDocument>, hash: string): Promise<string> {
  const asset = stage.asset
  const draft = await stage.readDraft()
  // An old window's draft is refused before anything is made, so a retry does not leave plans nobody reads.
  if (documentHash(draft.document) !== hash) throw new Error('그사이 작업본이 바뀌었습니다. 다시 읽고 고쳐 주세요.')
  const found = mannequinLayer(draft.document)
  if (!found) throw new Error('이 작업본에는 모형이 없습니다.')
  const why = (await planView(asset, found.layer.mannequin)).copyWhy
  if (why) throw new Error(why)
  const fit = found.layer.mannequin
  const id = await startBodyPlan(asset.lib, { plan: { id: fit.template, version: fit.templateVersion } }, `${asset.meta.name} 몸`)
  try {
    const view = await openBodyPlan(asset.lib, id)
    await actBodyPlan(asset.lib, id, { type: 'confirm', hash: view.hash })
    await moveFit(stage, hash, id, 1, `이 캐릭터용 몸 틀 만들기: ${bodyPlanName(fit)} → ${id} v1`)
  } catch (error) {
    // The draft changed in between (or the copy failed): the copy goes, as if the button was never pressed.
    await rm(planDir(asset.lib, id), { recursive: true, force: true })
    await loadLibraryBodyPlans(asset.lib)
    throw error
  }
  return id
}

/**
 * M12d 「확정하고 캐릭터에 쓰기」 (design-m12d 1-4): the plan drafted from a character's 06 is confirmed (unless that
 * draft is confirmed already), the character names it and gets the 모형 stage, and the 모형 draft takes the fit worked
 * out again from the confirmed plan, 06 and 04 (made, or changed in one undo step). 05 and 06 stay as they are.
 */
export async function usePlanForCharacter(lib: Library, id: string): Promise<string> {
  let view = await openBodyPlan(lib, id)
  if (!view.forAsset) throw new Error('이 몸 틀은 캐릭터의 부위 단계에서 시작하지 않았습니다. 라이브러리에서 확정해 주세요')
  const asset = await openAsset(lib, view.forAsset.assetId)
  const problem = await partsSourceProblem(asset)
  if (problem) throw new Error(problem)
  if (!view.confirmWhy) view = await actBodyPlan(lib, id, { type: 'confirm', hash: view.hash })
  const version = view.version!
  const plan = bodyPlan(id, version)
  if (!plan) throw new Error(`몸 틀 ${id} v${version}을 읽지 못했습니다`)
  const fit = partsFit(plan, await readPartsSource(asset))
  // 리뷰 중간 1: the 모형 draft changes in one undo step and the character names the plan when its 모형 is confirmed
  // (`confirmStage`), as 「새 판 받기」 does; only a body with no plan yet (직접 구성) names it now, to have a 모형 at all.
  if (!assetBodyPlan(asset.meta)) asset.meta.bodyPlan = { id, version }
  asset.meta.mannequin = true
  await saveAssetMeta(asset)
  const ctx = await stageContext({ root: lib.root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE })
  await ensureTouch(ctx)
  const stage = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  const draft = await stage.readDraft()
  const found = mannequinLayer(draft.document)
  if (!found) throw new Error('모형 작업본에 모형이 없습니다')
  if (hashJson(found.layer.mannequin) !== hashJson(fit)) await stage.applyEdit({
    author: 'human', reason: `부위로 지은 몸 틀: ${bodyPlanName(fit)}`, baseHash: documentHash(draft.document),
    changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }]
  })
  return `몸 틀 v${version}을 확정하고 ${asset.meta.name} 모형 작업본을 만들었습니다. 모형 단계에서 손질 그림 위 겹침을 확인하고 확정하면 캐릭터가 이 몸 틀을 씁니다`
}
