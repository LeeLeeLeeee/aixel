import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths } from '../../src/core/library'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { appendDesignCandidates, createCharacter, openStage, pickCandidate } from '../../src/core/stages'
import { listLibraryDesigns, readLibraryDesign } from '../../src/core/stages/libraryDesigns'
import { remakeWithCurrentProfile } from '../../src/core/stages/remakeCharacter'
import { addErasedCandidate, readCandidates } from '../../src/core/stages/state'
import { openAsset } from '../../src/core/asset'
import { openLibrary } from '../../src/core/library'
import type { Library } from '../../src/core/library'
import { RED, tempLibrary } from './helpers'

function picture(color: string): Uint8Array {
  const image = blankImage(40, 48)
  for (let y = 8; y < 44; y++) for (let x = 12; x < 28; x++) setPixel(image, x, y, color)
  return encodePng(image)
}

async function profile(lib: Library, version: number, referenceHeight: number): Promise<void> {
  await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'g.json'), {
    schemaVersion: 1, gameId: 'g', version, view: 'side', camera: 'side', tileSize: null, palette: null,
    style: null, referenceHeight, characters: [], items: []
  })
}

describe('W90 토리 ③ 라이브러리 시안에서 시작', () => {
  it('확정 안 한 시안을 해시와 함께 복사해 새 에셋을 시작하고, 바뀐 시안은 거절한다', async () => {
    const lib = await tempLibrary()
    const { asset: old } = await createCharacter(lib.root, { name: '토리', request: '도토리 머리 캐릭터', gameId: null })
    const design = { root: lib.root, assetId: old.meta.assetId, stageId: '01-design' }
    await appendDesignCandidates(design, [{ bytes: picture(RED), tool: 'codex' }, { bytes: picture('#336699'), tool: 'codex' }])

    const listed = (await listLibraryDesigns(lib.root)).find(({ assetId }) => assetId === old.meta.assetId)
    expect(listed?.candidates.map(({ number }) => number)).toEqual([1, 2])
    expect(listed?.profileVersion).toBeNull()
    const second = listed!.candidates[1]
    const pick = { assetId: old.meta.assetId, candidateId: second.candidateId, blob: second.blob }

    const { asset } = await createCharacter(lib.root, { name: '새 토리', request: '', gameId: null, startingDesign: pick })
    const [copied] = await readCandidates(asset)
    expect(copied.blob).toBe(second.blob)
    expect(copied.note).toBe('「토리」 시안 2')
    expect(await asset.blobs.has({ hash: copied.blob, ext: 'png' })).toBe(true)

    await expect(readLibraryDesign(lib.root, { ...pick, blob: listed!.candidates[0].blob })).rejects.toThrow('그사이 바뀌었거나')
    await expect(createCharacter(lib.root, { name: '둘 다', request: '', gameId: null, startingDesign: pick, startingPng: picture(RED) }))
      .rejects.toThrow('하나만')
    // The source 시안 stay as they were.
    expect((await readCandidates(old)).length).toBe(2)
  })
})

describe('W90 토리 ② 지금 기준으로 새로 만들기', () => {
  it('바뀐 프로필로 새 캐릭터를 만들고 옛 에셋의 고른 시안을 골라 둔다', async () => {
    const lib = await tempLibrary()
    await profile(lib, 4, 48)
    const { asset: old } = await createCharacter(lib.root, { name: '토리', request: '도토리 머리 캐릭터', gameId: 'g' })
    const design = { root: lib.root, assetId: old.meta.assetId, stageId: '01-design' }
    const [, picked] = await appendDesignCandidates(design, [{ bytes: picture(RED), tool: 'codex' }, { bytes: picture('#336699'), tool: 'codex' }])

    await expect(remakeWithCurrentProfile(lib.root, old.meta.assetId)).rejects.toThrow('프로필이 바뀐 에셋이 아닙니다')
    await profile(lib, 5, 40)
    await expect(remakeWithCurrentProfile(lib.root, old.meta.assetId)).rejects.toThrow('고른 시안이 없습니다')
    await pickCandidate(design, picked.id)

    const made = await remakeWithCurrentProfile(lib.root, old.meta.assetId)
    expect(made.note).toContain('5판 기준')
    const asset = await openAsset(await openLibrary(lib.root), made.assetId)
    expect(asset.meta.profile).toEqual({ gameId: 'g', version: 5 })
    expect(asset.meta.name).toBe('토리')
    const view = await openStage({ root: lib.root, assetId: made.assetId, stageId: '01-design' })
    const chosen = view.design?.candidates.find(({ id }) => id === view.design?.pickedId)
    expect(chosen?.blob).toBe(picked.blob)
    // The old asset keeps its profile, 시안 and pick.
    const again = await openAsset(await openLibrary(lib.root), old.meta.assetId)
    expect(again.meta.profile).toEqual({ gameId: 'g', version: 4 })
    expect((await new StageStore(again, '01-design').readDraft()).origin?.candidateId).toBe(picked.id)
  })
})

describe('W90 토리 ① 시안 지우개', () => {
  it('지운 칸만 완전히 투명하게 한 새 시안을 원본 옆에 더한다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '토리', request: '도토리', gameId: null })
    const design = { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }
    const image = blankImage(40, 48)
    for (let y = 8; y < 40; y++) for (let x = 12; x < 28; x++) setPixel(image, x, y, RED)
    // A half-transparent floor shadow under the feet.
    for (let x = 8; x < 32; x++) image.data[(44 * 40 + x) * 4 + 3] = 128
    const [source] = await appendDesignCandidates(design, [{ bytes: encodePng(image), tool: 'codex' }])
    const erased = new Uint8Array(40 * 48)
    for (let x = 0; x < 40; x++) erased[44 * 40 + x] = 1

    await expect(addErasedCandidate(design, source.id, 'other', erased)).rejects.toThrow('그사이 바뀌었습니다')
    await expect(addErasedCandidate(design, source.id, source.blob, new Uint8Array(10))).rejects.toThrow('크기가 시안과 다릅니다')
    await expect(addErasedCandidate(design, source.id, source.blob, new Uint8Array(40 * 48))).rejects.toThrow('지운 칸이 없습니다')
    const view = await addErasedCandidate(design, source.id, source.blob, erased)

    const [kept, added] = view.design!.candidates
    expect(kept.blob).toBe(source.blob)
    expect(added).toMatchObject({ number: 2, tool: 'human', fromCandidate: source.id, note: '시안 1에서 지움', width: 40, height: 48 })
    const out = decodePng(await asset.blobs.get({ hash: added.blob, ext: 'png' }))
    expect(pixelAt(out, 20, 44)).toBeNull()
    expect(pixelAt(out, 20, 20)).toBe(RED)
    expect(Buffer.from(out.data.subarray(0, 44 * 40 * 4)).equals(Buffer.from(image.data.subarray(0, 44 * 40 * 4)))).toBe(true)
  })
})
