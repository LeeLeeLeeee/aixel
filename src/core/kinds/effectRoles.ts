import { EFFECT_ROLE_LABELS, EFFECT_ROLES, effectRoles, ROLE_RULE_LIMITS, type EffectRole, type RoleRules } from '../../shared/effectRoles'
import { effectAnchor, EFFECT_FINISH_STAGE, EFFECT_FRAMES_STAGE, PROP_LAYERS_STAGE } from '../../shared/kinds'
import type { LayerCut, LayeredDoc, LoopLayer } from '../../shared/layered/types'
import { layeredProblems } from '../../shared/layered/validate'
import { openAsset } from '../asset'
import { effectSourceViewpoint } from '../effectAssets'
import { openLibrary } from '../library'
import type { PixelDocument } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { blankImage, encodePng, type Rgba } from '../png'
import { documentHash, StageStore } from '../stage'
import { createKindAsset, readKindRequest } from '../stages/kinds'

export interface RoleLayersChoice {
  name: string
  rules: RoleRules
  /** 레이어로 옮길 역할. */
  roles: EffectRole[]
  /** 화면에서 본 프레임 작업본. */
  draftHash: string
}

/**
 * W231: 컷 그림 이펙트의 프레임 작업본을 역할별 레이어로 나눈 새 레이어 이펙트(확정 전 초안). 픽셀과 자리, 컷 시간은 그대로
 * 옮기고 원래 이펙트는 바꾸지 않습니다.
 */
export async function effectRoleLayers({ root, assetId }: { root: string; assetId: string }, choice: RoleLayersChoice): Promise<{ assetId: string; stageId: string }> {
  const { rules } = choice
  for (const [key, { min, max }] of Object.entries(ROLE_RULE_LIMITS) as [keyof RoleRules, { min: number; max: number }][]) {
    if (!Number.isInteger(rules[key]) || rules[key] < min || rules[key] > max) throw new Error('나누는 기준값을 확인해 주세요.')
  }
  const lib = await openLibrary(root)
  const source = await openAsset(lib, assetId)
  const request = await readKindRequest(source)
  if (request?.settings.kind !== 'effect' || request.layered) throw new Error('컷 그림 이펙트만 역할별 레이어로 나눕니다.')
  const { palette } = request
  const { document } = await new StageStore<PixelDocument>(source, EFFECT_FRAMES_STAGE).readDraft()
  if (documentHash(document) !== choice.draftHash) throw new Error('화면을 연 뒤 작업본이 바뀌었습니다. 다시 열어 주세요.')

  const { width, height } = document
  const cuts = await Promise.all(document.frames.map(async ({ id, durationMs }) => {
    const image = await renderFrame(document, source, id, PREVIEW_KINDS, true)
    return { durationMs, image, roles: effectRoles(image, rules) }
  }))
  const wanted = EFFECT_ROLES.filter((role) => choice.roles.includes(role) && cuts.some(({ roles }) => roles.includes(EFFECT_ROLES.indexOf(role))))
  if (!wanted.length) throw new Error('옮길 그림이 없습니다. 기준값이나 고른 역할을 바꿔 주세요.')

  const finishStage = new StageStore<PixelDocument>(source, EFFECT_FINISH_STAGE)
  const finish = (await finishStage.hasDraft() ? await finishStage.readDraft() : await finishStage.latestVersion())?.document.finish
  const { anchor, loop } = finish?.kind === 'effect' ? finish
    : { anchor: effectAnchor(width, height, request.settings.effect.placement, source.meta.viewpoint), loop: request.settings.effect.loop }

  const { asset } = await createKindAsset({
    root, name: choice.name, request: request.request, gameId: source.meta.profile?.gameId ?? null, palette: palette?.paletteId === undefined ? undefined : palette,
    viewpoint: await effectSourceViewpoint(source), layered: { template: 'empty' },
    settings: { kind: 'effect', effect: { ...request.settings.effect, frameWidth: width, frameHeight: height } }
  })
  const layers = await Promise.all(wanted.map(async (role): Promise<LoopLayer> => ({
    id: role, name: EFFECT_ROLE_LABELS[role], blend: 'normal', x: 0, y: 0, phaseMs: 0, speed: 1, prompt: '',
    play: { lasts: loop ? 'cast' : 'once', delayMs: 0, follow: 'anchor', behind: role === 'smoke' },
    body: { kind: 'frames', width, height, cuts: await Promise.all(cuts.map(async ({ image, roles, durationMs }): Promise<LayerCut> => {
      const { hash } = await asset.blobs.put(encodePng(only(image, roles, EFFECT_ROLES.indexOf(role))), 'png')
      return { image: { hash, ext: 'png' }, durationMs }
    })) }
  })))
  const layered: LayeredDoc = { version: 1, canvas: { width, height }, layers, anchor }
  const problems = layeredProblems(layered, { kind: 'effect' })
  if (problems.length) throw new Error(problems.join(' '))
  const stage = new StageStore<PixelDocument>(asset, PROP_LAYERS_STAGE)
  const draft = await stage.readDraft()
  await stage.replaceDraft({ ...draft.document, palette: document.palette, layered }, 'human', draft.origin ?? { inputs: [], startedFrom: null }, draft)
  return { assetId: asset.meta.assetId, stageId: PROP_LAYERS_STAGE }
}

function only(image: Rgba, roles: Int8Array, role: number): Rgba {
  const out = blankImage(image.width, image.height)
  roles.forEach((at, i) => { if (at === role) out.data.set(image.data.subarray(i * 4, i * 4 + 4), i * 4) })
  return out
}
