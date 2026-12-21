import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths, listAssetIds, openLibrary } from '../../src/core/library'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { appendDesignCandidates, createCharacter, pickCandidate } from '../../src/core/stages'
import { remakeWithCurrentProfile } from '../../src/core/stages/remakeCharacter'
import { uniquePrefix } from '../../src/renderer/library/InputFields'
import { RED, tempLibrary } from './helpers'

const failPick = vi.hoisted(() => ({ on: false, beforeCreate: null as (() => Promise<void>) | null, beforePublish: null as (() => Promise<void>) | null }))
vi.mock('../../src/core/stages/state', async (original) => {
  const real = await original<typeof import('../../src/core/stages/state')>()
  return {
    ...real,
    readCandidates: async (...args: Parameters<typeof real.readCandidates>) => {
      await failPick.beforeCreate?.()
      return real.readCandidates(...args)
    },
    pickStartingCandidate: async (...args: Parameters<typeof real.pickStartingCandidate>) => {
      await failPick.beforePublish?.()
      if (failPick.on) throw new Error('시안 고르기 실패')
      return real.pickStartingCandidate(...args)
    }
  }
})

function picture(): Uint8Array {
  const image = blankImage(40, 48)
  for (let y = 8; y < 44; y++) for (let x = 12; x < 28; x++) setPixel(image, x, y, RED)
  return encodePng(image)
}

async function profile(root: string, version: number, referenceHeight: number): Promise<void> {
  await writeJsonAtomic(join(libraryPaths.profiles(root), 'g.json'), {
    schemaVersion: 1, gameId: 'g', version, view: 'side', camera: 'side', tileSize: null, palette: null,
    style: null, referenceHeight, characters: [], items: []
  })
}

describe('W90 토리 리뷰', () => {
  it.each(['beforeCreate', 'beforePublish'] as const)('%s 단계에서 프로필이 다시 바뀌면 확인했던 판과 다른 에셋을 남기지 않는다', async (when) => {
    const lib = await tempLibrary()
    await profile(lib.root, 4, 48)
    const { asset: old } = await createCharacter(lib.root, { name: '토리', request: '도토리', gameId: 'g' })
    const design = { root: lib.root, assetId: old.meta.assetId, stageId: '01-design' }
    const [picked] = await appendDesignCandidates(design, [{ bytes: picture(), tool: 'codex' }])
    await pickCandidate(design, picked.id)
    await profile(lib.root, 5, 40)

    failPick[when] = () => profile(lib.root, 6, 36)
    try {
      await expect(remakeWithCurrentProfile(lib.root, old.meta.assetId)).rejects.toThrow(/5판에서 6판/)
      expect(await listAssetIds(lib)).toEqual([old.meta.assetId])
    } finally {
      failPick[when] = null
    }
  })

  it('지금 기준으로 새로 만들기가 시안을 고르다 실패하면 반쯤 만든 에셋을 남기지 않고, 다시 하면 하나만 생긴다', async () => {
    const lib = await tempLibrary()
    await profile(lib.root, 4, 48)
    const { asset: old } = await createCharacter(lib.root, { name: '토리', request: '도토리', gameId: 'g' })
    const design = { root: lib.root, assetId: old.meta.assetId, stageId: '01-design' }
    const [picked] = await appendDesignCandidates(design, [{ bytes: picture(), tool: 'codex' }])
    await pickCandidate(design, picked.id)
    await profile(lib.root, 5, 40)

    failPick.on = true
    await expect(remakeWithCurrentProfile(lib.root, old.meta.assetId)).rejects.toThrow('시안 고르기 실패')
    expect(await listAssetIds(await openLibrary(lib.root))).toEqual([old.meta.assetId])

    failPick.on = false
    const made = await remakeWithCurrentProfile(lib.root, old.meta.assetId)
    expect((await listAssetIds(await openLibrary(lib.root))).sort()).toEqual([old.meta.assetId, made.assetId].sort())
  })

  it('이름과 판이 같은 에셋은 서로 겹치지 않는 ID 앞부분으로 구별한다', () => {
    const ids = ['abcd1234-x', 'abcd5678-y', 'ef001234-z']
    expect(uniquePrefix('abcd1234-x', ids)).toBe('abcd1')
    expect(uniquePrefix('abcd5678-y', ids)).toBe('abcd5')
    expect(uniquePrefix('ef001234-z', ids)).toBe('ef00')
    expect(uniquePrefix('abcd', ['abcd', 'abcdef'])).toBe('abcd')
  })
})
