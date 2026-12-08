import { describe, expect, it } from 'vitest'
import { aiDraftStageId, compareRig, createAiDraft, openAiDraft, previewDataUrl, readAiBase, takeRun } from '../../src/core/aiDraft'
import { KeyRing } from '../../src/core/ai/keys'
import { callTool, toolsFor, type ToolContext } from '../../src/core/ai/tools'
import { mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter, openStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { PIXEL_CHARACTER_BASE } from '../../src/shared/stages'
import { tempLibrary } from './helpers'

const TOUCH = PIXEL_CHARACTER_BASE[3]
const runId = 'r1'

/** A mannequin character with a confirmed 04 box, its 모형 draft, and an AI copy of that draft with a run key. */
async function setup() {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '모형 도구', request: '사람', gameId: null, partRig: 'biped', mannequin: true })
  const image = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
  const touch = new StageStore<PixelDocument>(asset, TOUCH)
  await touch.createDraft(pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(image), 'png')), 'human', { inputs: [], startedFrom: null })
  await touch.commitVersion('human')
  await openStage({ root: lib.root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE })
  const stage = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  await createAiDraft(asset, MANNEQUIN_STAGE, runId, (await stage.readDraft()).document)
  const ai = openAiDraft(asset, MANNEQUIN_STAGE, runId)
  const keys = new KeyRing()
  const key = keys.issue({ runId, libraryRoot: lib.root, assets: [asset.meta.assetId], stageId: MANNEQUIN_STAGE, aiDraft: aiDraftStageId(MANNEQUIN_STAGE, runId), permission: 'edit' })
  const ctx: ToolContext = { key, isLive: () => keys.isLive(key.token) }
  return { lib, asset, stage, ai, keys, ctx }
}

const rest = async (store: StageStore<PixelDocument>) => mannequinLayer((await store.readDraft()).document)!.layer.mannequin.rest
const hashOf = async (store: StageStore<PixelDocument>) => documentHash((await store.readDraft()).document)

describe('모형 AI 도구 (M10c)', () => {
  it('모형 단계 열쇠에는 모형 도구와 읽기, 되돌리기만 준다', async () => {
    const { ctx } = await setup()
    const names = toolsFor(ctx.key).map((t) => t.name).sort()
    expect(names).toEqual(['mannequin_pose', 'mannequin_preview', 'mannequin_read', 'mannequin_set_body', 'pixel_preview', 'pixel_read', 'pixel_undo'])
    const keys = new KeyRing()
    const other = keys.issue({ ...ctx.key, stageId: TOUCH, aiDraft: undefined })
    expect(toolsFor(other).some((t) => t.name.startsWith('mannequin_'))).toBe(false)
  })

  it('읽기는 해시, 값 이름과 범위, 그림 두 장을 준다', async () => {
    const { ctx, ai } = await setup()
    const out = await callTool(ctx, 'mannequin_read', {})
    expect(out.text).toContain(`문서 해시(baseHash): ${await hashOf(ai)}`)
    expect(out.text).toContain('arm_l_up.raise')
    expect(out.images).toHaveLength(2)
  })

  it('범위 밖 값과 없는 이름은 이름과 범위를 적어 아무것도 바꾸지 않는다', async () => {
    const { ctx, ai } = await setup()
    const base = await hashOf(ai)
    const call = callTool(ctx, 'mannequin_pose', {
      baseHash: base, reason: '팔 들기',
      values: { 'arm_l_up.raise': { before: 0, after: 30 }, 'leg_l_lo.bend': { before: 0, after: 999 }, 'tail.wag': { before: 0, after: 1 } }
    })
    await expect(call).rejects.toThrow(/범위 밖이거나 없는 값이라 아무것도 바꾸지 않았습니다: leg_l_lo\.bend 999 → .*tail\.wag/)
    expect(await hashOf(ai)).toBe(base)
    expect((await ai.readDraft()).history.done).toEqual([])
  })

  it('before가 지금 값과 다르면 거절한다', async () => {
    const { ctx, ai } = await setup()
    const base = await hashOf(ai)
    await expect(callTool(ctx, 'mannequin_pose', { baseHash: base, reason: '팔', values: { 'arm_l_up.raise': { before: 10, after: 30 } } })).rejects.toThrow()
    expect(await hashOf(ai)).toBe(base)
  })

  it('이름으로 자세를 고치고, 되돌리고, 받아들이면 사람 편집과 같은 되돌리기 줄에 선다', async () => {
    const { ctx, ai, stage, asset } = await setup()
    const out = await callTool(ctx, 'mannequin_pose', { baseHash: await hashOf(ai), reason: '팔 들기', values: { 'arm_l_up.raise': { before: 0, after: 30 } } })
    expect(out.text).toContain('arm_l_up.raise 0 → 30')
    // Design 8-1: the before and after guide at 1x and 4x.
    expect(out.images.map(({ label }) => label)).toEqual(['×1 전후', '×4 전후'])
    expect((await rest(ai))['arm_l_up.raise']).toBe(30)
    await callTool(ctx, 'pixel_undo', { baseHash: await hashOf(ai) })
    expect((await rest(ai))['arm_l_up.raise']).toBeUndefined()
    await callTool(ctx, 'mannequin_pose', { baseHash: await hashOf(ai), reason: '다리 굽힘', values: { 'leg_l_lo.bend': { before: null, after: 20 } } })

    // The person takes the run: one value change on the stage draft, then edits the model themselves.
    const before = await stage.readDraft()
    const base = await readAiBase(asset, MANNEQUIN_STAGE, runId)
    const aiDoc = (await ai.readDraft()).document
    expect(compareRig(base, aiDoc, before.document).summary).toBe('모형(기준 자세)이 바뀜')
    // The slider shows the guide over the picture, so the two sides differ where the shin moved.
    expect(await previewDataUrl(aiDoc, { blobs: asset.blobs })).not.toBe(await previewDataUrl(base, { blobs: asset.blobs }))
    const taken = await takeRun({
      stage, base, ai: aiDoc, ctx: { blobs: asset.blobs },
      runId, draftHash: documentHash(before.document), picks: [], reason: '받아들임'
    })
    expect(taken.rig).toBe(true)
    expect((await rest(stage))['leg_l_lo.bend']).toBe(20)
    const now = await stage.readDraft()
    const found = mannequinLayer(now.document)!
    const mine = { ...found.layer.mannequin, rest: { ...found.layer.mannequin.rest, 'arm_r_up.raise': -15 } }
    await stage.saveEdit({ author: 'human', reason: '손으로', baseHash: documentHash(now.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: mine as never }] })
    // Undo walks back the person's edit, then the run's, to the draft before.
    await stage.undo()
    expect((await rest(stage))['arm_r_up.raise']).toBeUndefined()
    expect((await rest(stage))['leg_l_lo.bend']).toBe(20)
    await stage.undo()
    expect(await hashOf(stage)).toBe(documentHash(before.document))
  })
})
