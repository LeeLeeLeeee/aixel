import { openAsset, type AssetHandle } from '../asset'
import { assetProfileState, openLibrary } from '../library'
import type { PixelDocument } from '../methods/pixel/document'
import { StageStore } from '../stage'
import { readCandidates } from './state'
import { createCharacter, DESIGN, readCharacterSpec } from './character'
import { assetViewpoint } from '../../shared/mannequin'
import { directionCameraWhy } from '../../shared/rig'
import { startBodyOf } from '../../shared/bodyPlan'

/**
 * W90 토리 ②: 「지금 기준으로 새로 만들기」. A new character from the old one's request and body, on the game profile as it
 * is now, starting from the old one's picked 시안 (or the 시안 of its newest confirmed design), picked so the features can be reviewed before 픽셀화.
 * The old asset and what was sent to a game stay as they are.
 */
export async function remakeWithCurrentProfile(root: string, assetId: string): Promise<{ assetId: string; note: string }> {
  const lib = await openLibrary(root)
  const old = await openAsset(lib, assetId)
  if (old.meta.kind !== 'character' || old.meta.method !== 'pixel') throw new Error('픽셀 캐릭터만 지금 기준으로 새로 만들 수 있습니다.')
  const profile = await assetProfileState(old)
  if (profile.state !== 'changed') throw new Error('게임 프로필이 바뀐 에셋이 아닙니다.')
  const candidate = await oldPicked(old)
  if (!candidate) throw new Error('옛 에셋에 고른 시안이 없습니다. 시안을 골라 둔 뒤 다시 눌러 주세요.')
  const spec = await readCharacterSpec(old)
  const body = startBodyOf(old.meta)
  const viewpoint = assetViewpoint({ view: spec.defaults.view, camera: spec.defaults.camera ?? spec.profile?.camera }, old.meta)
  const directionProblem = body.directionSet && directionCameraWhy({ view: spec.defaults.view, camera: viewpoint }, body.directionSet)
  const made = await createCharacter(root, {
    name: old.meta.name,
    request: spec.request,
    viewpoint,
    composition: old.meta.composition,
    gameId: profile.gameId, profileVersion: profile.to,
    ...(spec.defaults.personSize ? { size: { characterHeight: spec.defaults.characterHeight, ...spec.defaults.canvas } } : {}),
    ...(spec.palette?.paletteId !== undefined ? { palette: { paletteId: spec.palette.paletteId, version: spec.palette.version } } : {}),
    ...(spec.styleRef ? { styleRef: spec.styleRef } : {}),
    ...(body.bodyPlan ? { bodyPlan: body.bodyPlan } : body.partRig ? { partRig: body.partRig } : {}),
    ...(body.directionSet && !directionProblem ? { directionSet: body.directionSet } : {}),
    ...(body.mannequin ? { mannequin: true } : {}),
    ...(spec.mannequinReference ? { mannequinReference: true } : {}),
    startingDesign: { assetId, candidateId: candidate.id, blob: candidate.blob },
    // Picked while the new asset is still hidden: a failure leaves no half-made asset, and a retry makes no twin.
    pickStart: true
  }, old.meta.directionSet)
  const reset = directionProblem ? ` 기존 방향 세트는 빼고 만들었습니다. ${directionProblem}.` : ''
  return { assetId: made.asset.meta.assetId, note: `「${old.meta.name}」 시안 ${candidate.number}에서 ${profile.to}판 기준 새 에셋을 만들었습니다.${reset} 새 기준으로 픽셀화하기 전에 남길 특징을 확인하세요.` }
}

async function oldPicked(asset: AssetHandle) {
  const candidates = await readCandidates(asset)
  const stage = new StageStore<PixelDocument>(asset, DESIGN)
  const picked = await stage.hasDraft() ? (await stage.readDraft()).origin?.candidateId : undefined
  const confirmed = (await stage.latestVersion())?.candidateId
  return candidates.find(({ id }) => id === picked) ?? candidates.find(({ id }) => id === confirmed) ?? null
}
