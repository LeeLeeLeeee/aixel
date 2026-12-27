import { configurationRoot } from '../asset'
/**
 * W55b 「AI 초안 받기」, the stage side: the run is a side run on the character's 모형 (like 06's 몸 틀 초안) that reads
 * its prompt and answers a JSON object. Taking it checks the answer (`parseMotionDraft`) and saves a confirmed library
 * motion; 동작 고르기 then shows it as a card and builds it like any 내 동작. The run makes no AI draft of the stage.
 */
import { join } from 'node:path'
import { motionFit } from '../../shared/bodyMotion'
import { characterViewpoint, MANNEQUIN_STAGE, type MannequinFit } from '../../shared/mannequin'
import { motionDraftAskProblem, motionDraftPrompt, parseMotionDraft, type MotionDraftAsk } from '../../shared/motionDraft'
import { basisOf } from '../../shared/motionTemplates'
import type { HeldArmChoice } from '../../shared/heldArm'
import type { MotionDraftRecord } from '../../shared/motions'
import type { AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { actLibraryDoc, addLibraryMotion, libraryVersions, openLibraryDoc, readLibraryVersion } from '../mannequinLibrary'
import type { PixelDocument } from '../methods/pixel/document'
import { mannequinLayer } from '../methods/pixel/mannequin'
import { weaponBoneOf } from '../methods/pixel/modelPose'
import { StageStore, type InputRef } from '../stage'
import { directionDefaults, PARTS } from './character'
import { heldArmOf, modelHeldArm } from './heldArm'
import { characterModel } from './modelOffer'
import { rigLayer } from './rigStages'
import { graphLock, versionRef } from './state'
import { curlingNow } from './taskInputs'

export const MOTION_DRAFT_NO_MODEL = '모형을 먼저 확정하면 AI 초안을 쓸 수 있습니다'

const draftsPath = (asset: AssetHandle): string => join(configurationRoot(asset), 'motion-drafts.json')

/** The drafts this character asked for and the library motions they were saved as, oldest first. */
export async function readMotionDrafts(asset: AssetHandle): Promise<MotionDraftRecord[]> {
  return await exists(draftsPath(asset)) ? await readJson(draftsPath(asset)) as MotionDraftRecord[] : []
}

/**
 * The 모형 the draft is written on (the one the 06 was jointed from, else the newest confirmed) and its version, the held arm and
 * whether the 06 has a weapon part (W56b).
 */
export async function draftBody(asset: AssetHandle): Promise<{ fit: MannequinFit; model: InputRef; held: HeldArmChoice | null; weapon: boolean }> {
  const parts = await new StageStore<PixelDocument>(asset, PARTS).latestVersion()
  const model = parts ? await characterModel(asset, parts).catch(() => null) : null
  const version = await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion()
  const fit = model?.fit ?? (version && mannequinLayer(version.document)?.layer.mannequin)
  const ref = model?.ref ?? (version && versionRef(asset, version))
  if (!fit || !ref) throw new Error(MOTION_DRAFT_NO_MODEL)
  const layer = parts ? rigLayer(parts.document) : undefined
  const weapon = !!layer?.skeleton && weaponBoneOf(layer.skeleton, layer.parts) !== null
  return { fit: motionFit(await curlingNow(asset, fit), asset.meta.initialPose), model: ref, held: layer ? await heldArmOf(asset, layer) : await modelHeldArm(asset), weapon }
}

/** The run's prompt; refused with the reason when the ask or the character is not ready. */
export async function motionDraftRunPrompt(asset: AssetHandle, ask: MotionDraftAsk): Promise<string> {
  const problem = motionDraftAskProblem(ask)
  if (problem) throw new Error(problem)
  const { fit, held, weapon } = await draftBody(asset)
  return motionDraftPrompt(fit, ask, held, basisOf(fit), weapon)
}

/**
 * The answer taken: checked, then saved as a confirmed library motion made for this character. Asking again for a
 * draft this character made (`libraryId`) saves its next 판 instead of another motion, so asking three times leaves one
 * card. Returns the record and what the app changed in the answer.
 */
export async function saveMotionDraft(asset: AssetHandle, ask: MotionDraftAsk, answer: string, runId: string): Promise<{ record: MotionDraftRecord; notices: string[]; note: string | null }> {
  const { fit } = await draftBody(asset)
  const { doc, notices, note } = parseMotionDraft(answer, { template: fit.template, templateVersion: fit.templateVersion }, ask)
  return graphLock(asset, async () => {
    const drafts = await readMotionDrafts(asset)
    const again = ask.libraryId && drafts.some((d) => d.libraryId === ask.libraryId) && (await libraryVersions(asset.lib, 'motion', ask.libraryId)).length
      ? ask.libraryId : null
    let libraryId: string
    let version: number
    if (again) {
      // Same library name as before (it may be 「공격 2」 there); the character's motion is named when it is built.
      const before = await readLibraryVersion(asset.lib, 'motion', again, (await libraryVersions(asset.lib, 'motion', again)).at(-1)!)
      const opened = await openLibraryDoc(asset.lib, 'motion', again)
      const edited = await actLibraryDoc(asset.lib, 'motion', again, { type: 'edit', hash: opened.hash, reason: 'AI 초안 다시 받음', document: { ...doc, name: before.name } })
      await actLibraryDoc(asset.lib, 'motion', again, { type: 'confirm', hash: edited.hash })
      libraryId = again
      version = (await libraryVersions(asset.lib, 'motion', again)).at(-1)!
    } else {
      const saved = await addLibraryMotion(asset.lib, 'ai-draft', doc, true, [characterViewpoint(await directionDefaults(asset), asset.meta).camera], asset.meta.name)
      libraryId = saved.id
      version = saved.version!
    }
    const record: MotionDraftRecord = { runId, libraryId, version, name: doc.name, at: new Date().toISOString() }
    await writeJsonAtomic(draftsPath(asset), [...drafts, record])
    return { record, notices, note }
  })
}
