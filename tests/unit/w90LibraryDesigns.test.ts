import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths } from '../../src/core/library'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { appendDesignCandidates, createCharacter, openStage, pickCandidate } from '../../src/core/stages'
import { listLibraryDesigns, readLibraryDesign } from '../../src/core/stages/libraryDesigns'
import { remakeWithCurrentProfile } from '../../src/core/stages/remakeCharacter'
import { readCandidates } from '../../src/core/stages/state'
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
