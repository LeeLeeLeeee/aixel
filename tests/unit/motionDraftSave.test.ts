import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { libraryVersions, listMannequinLibrary, readLibraryVersion, setMotionViewpoints } from '../../src/core/mannequinLibrary'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter, openStage } from '../../src/core/stages'
import { MOTION_DRAFT_NO_MODEL, motionDraftRunPrompt, readMotionDrafts, saveMotionDraft } from '../../src/core/stages/motionDraft'
import { pixelDocument } from '../../src/core/stages/pictures'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import type { MotionDraftAsk } from '../../src/shared/motionDraft'
import { PIXEL_CHARACTER_BASE } from '../../src/shared/stages'
import { DARK, RED, tempLibrary } from './helpers'

const ask: MotionDraftAsk = { name: '공격', request: '오른팔을 들었다가 내려 벤다', cuts: 3, loop: false }
const reply = (top: number): string => JSON.stringify({
  cuts: [
    { label: '준비', ms: 120, pose: { 'arm_r_up.raise': 20 } },
    { label: '들어 올림', ms: 150, pose: { 'arm_r_up.raise': top } },
    { label: '내려 벰', ms: 90, pose: { 'arm_r_up.raise': 40 } }
  ],
  hit: { cut: 3, chain: 'arm_r' }
})

async function character() {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '기사', request: '검을 든 기사', gameId: null, viewpoint: 'side', partRig: 'biped', mannequin: true })
  const image = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, x === 26 ? DARK : RED)
  const touch = new StageStore<PixelDocument>(asset, PIXEL_CHARACTER_BASE[3])
  await touch.createDraft(pixelDocument(64, 64, [RED, DARK], await asset.blobs.put(encodePng(image), 'png')), 'human', { inputs: [], startedFrom: null })
  await touch.commitVersion('human')
  return { lib, asset, target: { root: lib.root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE } }
}

describe('W55b AI 초안 저장', () => {
  it('모형을 확정하기 전에는 실행을 막고, 확정한 뒤 받은 초안은 라이브러리에 저장하며, 다시 받으면 같은 동작의 다음 판이 된다', async () => {
    const { lib, asset, target } = await character()
    await openStage(target)
    await expect(motionDraftRunPrompt(asset, ask)).rejects.toThrow(MOTION_DRAFT_NO_MODEL)
    await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).commitVersion('human')
    const live = await openAsset(lib, asset.meta.assetId)
    expect(await motionDraftRunPrompt(live, ask)).toContain('요청한 동작: 「공격」')

    const first = await saveMotionDraft(live, ask, reply(150), 'run-1')
    expect(first.record).toMatchObject({ runId: 'run-1', version: 1, name: '공격' })
    const views = async () => (await listMannequinLibrary(lib)).find(item => item.id === first.record.libraryId)?.viewpoints
    expect(await views()).toEqual(['side'])
    await setMotionViewpoints(lib, first.record.libraryId, ['quarter', 'top-down'])
    const saved = await readLibraryVersion(lib, 'motion', first.record.libraryId, 1)
    expect(saved).toMatchObject({ name: '공격', hit: { cutId: 'c3', chain: 'arm_r' } })

    // A bad answer saves nothing.
    await expect(saveMotionDraft(live, { ...ask, cuts: 4 }, reply(150), 'run-2')).rejects.toThrow('4컷이어야')
    expect(await readMotionDrafts(live)).toHaveLength(1)

    const again = await saveMotionDraft(live, { ...ask, libraryId: first.record.libraryId }, reply(170), 'run-3')
    expect(await views()).toEqual(['quarter', 'top-down'])
    expect(again.record).toMatchObject({ libraryId: first.record.libraryId, version: 2, name: '공격' })
    expect(await libraryVersions(lib, 'motion', first.record.libraryId)).toEqual([1, 2])
    expect((await readLibraryVersion(lib, 'motion', first.record.libraryId, 2)).name).toBe('공격')
    expect((await readMotionDrafts(live)).map((d) => d.runId)).toEqual(['run-1', 'run-3'])

    // A new ask with the same name next to it: the library numbers its copy, the record keeps the asked name.
    const other = await saveMotionDraft(live, ask, reply(120), 'run-4')
    expect(other.record.libraryId).not.toBe(first.record.libraryId)
    expect((await readLibraryVersion(lib, 'motion', other.record.libraryId, 1)).name).toBe('공격 2')
    expect(other.record.name).toBe('공격')
  })
})
