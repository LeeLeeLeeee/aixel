import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { exists } from '../../src/core/fsx'
import { hashJson } from '../../src/core/hash'
import { documentHash, StageStore, type InputRef } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { commitTaskVersions, recoverTaskCommit, type TaskStageDraft } from '../../src/core/stages/taskCommit'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { PIXEL_CHARACTER_BASE } from '../../src/shared/stages'
import { tempLibrary } from './helpers'

const [DESIGN, PIXEL, CLEAN, TOUCH] = PIXEL_CHARACTER_BASE

async function fixture() {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '정령', request: '작은 정령', gameId: null })
  const stage = (id: string) => new StageStore<PixelDocument>(asset, id)
  const image = pixelDocument(8, 8, ['#000000'])
  await stage(DESIGN).createDraft(image, 'human')
  const design = await stage(DESIGN).commitVersion('human')
  const designRef = { assetId: asset.meta.assetId, stageId: DESIGN, version: design.version, hash: design.documentHash }
  await stage(PIXEL).createDraft(image, 'tool:stage', { inputs: [designRef], startedFrom: designRef })
  const entries = async (source = designRef, final = image): Promise<TaskStageDraft[]> => {
    const draft = await stage(PIXEL).readDraft()
    return [
      { stageId: PIXEL, draft, inputs: () => [source] },
      { stageId: CLEAN, draft, inputs: (prior: readonly InputRef[]) => prior.slice(-1) },
      { stageId: TOUCH, draft: { ...draft, document: final }, inputs: (prior: readonly InputRef[]) => prior.slice(-1) }
    ]
  }
  const versions = () => Promise.all([PIXEL, CLEAN, TOUCH].map((id) => stage(id).listVersions()))
  return { asset, stage, designRef, entries, versions, image, journal: join(asset.dir, '.pending-commit.json') }
}

describe('일 단위 판 저장과 복구', () => {
  it('실제 입력을 연결하고 손질만 바뀌면 손질 번호만 늘린다', async () => {
    const { asset, stage, entries, versions, image, designRef } = await fixture()
    await commitTaskVersions(asset, entries)
    expect(await versions()).toEqual([[1], [1], [1]])
    expect((await stage(TOUCH).latestVersion())?.inputs[0].stageId).toBe(CLEAN)
    expect((await stage(CLEAN).latestVersion())?.inputs[0].stageId).toBe(PIXEL)
    expect((await stage(PIXEL).latestVersion())?.inputs).toEqual([designRef])
    const edited = { ...image, palette: ['#000001'] }
    await commitTaskVersions(asset, () => entries(designRef, edited))
    expect(await versions()).toEqual([[1], [1], [1, 2]])
    expect((await stage(TOUCH).latestVersion())?.documentHash).toBe(documentHash(edited))
    const sameImage = await stage(DESIGN).commitVersion('human')
    await commitTaskVersions(asset, () => entries({ ...designRef, version: sameImage.version }, edited))
    expect(await versions()).toEqual([[1, 2], [1, 2], [1, 2, 3]])
  })

  it.each(['prepared', 'verified', 'journal', PIXEL, CLEAN])('%s 직후 오류는 이번 판만 회수한다', async (stop) => {
    const { asset, stage, designRef, entries, versions, image, journal } = await fixture()
    await commitTaskVersions(asset, entries)
    const oldDraft = hashJson(await stage(PIXEL).readDraft())
    const next = await stage(DESIGN).commitVersion('human')
    await expect(commitTaskVersions(asset, () => entries({ ...designRef, version: next.version }, image), {
      checkpoint: async (point, file) => {
        if (stop === point || (point === 'published' && file?.includes('/' + stop + '/'))) throw new Error('쓰기 실패')
      }
    })).rejects.toThrow('쓰기 실패')
    expect(await versions()).toEqual([[1], [1], [1]])
    expect(await exists(journal)).toBe(false)
    expect(hashJson(await stage(PIXEL).readDraft())).toBe(oldDraft)
  })

  it('검증 전 바뀐 임시 파일을 공개하지 않는다', async () => {
    const { asset, stage, entries, versions, journal } = await fixture()
    await expect(commitTaskVersions(asset, entries, { checkpoint: async (point) => {
      if (point === 'prepared') await writeFile(join(stage(PIXEL).dir, 'versions', '.tmp-v1.json'), '{}')
    } })).rejects.toThrow('검증')
    expect(await versions()).toEqual([[], [], []])
    expect(await exists(journal)).toBe(false)
  })

  it('끝 판이 공개된 뒤 실패해도 세 판을 보존한다', async () => {
    const { asset, entries, versions, journal } = await fixture()
    const result = await commitTaskVersions(asset, entries, { checkpoint: async (point, file) => {
      if (point === 'published' && file?.includes('/' + TOUCH + '/')) throw new Error('정리 실패')
    } })
    expect(result.message).toContain('저장')
    expect(await versions()).toEqual([[1], [1], [1]])
    await recoverTaskCommit(asset)
    expect(await exists(journal)).toBe(false)
    await expect(commitTaskVersions(asset, entries)).rejects.toThrow('이미 확정')
  })

  it.each([[CLEAN, [[], [], []]], [TOUCH, [[1], [1], [1]]]] as const)(
    '%s 공개 직후 강제 종료한 뒤 앱의 첫 조회가 복구한다', async (stop, expected) => {
      const { asset, stage, versions, journal, image } = await fixture()
      const hand = await stage(TOUCH).createDraft(image, 'human')
      const child = `
            import { createServer } from 'vite'
            const server = await createServer({ configFile: false, server: { middlewareMode: true, ws: false } })
            const { registerBuiltinMethods } = await server.ssrLoadModule('/src/core/methods/index.ts')
            const { stageAsset } = await server.ssrLoadModule('/src/core/stages/character.ts')
            const { StageStore } = await server.ssrLoadModule('/src/core/stage.ts')
            const { commitTaskVersions } = await server.ssrLoadModule('/src/core/stages/taskCommit.ts')
            registerBuiltinMethods()
            const [root, assetId, stop, pixel, clean, touch] = process.argv.slice(1)
            const asset = await stageAsset({ root, assetId })
            const draft = await new StageStore(asset, pixel).readDraft()
            const hand = await new StageStore(asset, touch).readDraft()
            await commitTaskVersions(asset, async () => [
              { stageId: pixel, draft, inputs: () => draft.origin.inputs },
              { stageId: clean, draft, inputs: (refs) => refs.slice(-1) },
              { stageId: touch, draft: hand, inputs: (refs) => refs.slice(-1),
                align: { draft: hand, origin: (refs) => ({ inputs: refs.slice(-2, -1), startedFrom: refs.at(-2) }) } }
            ], { checkpoint: async (point, file) => {
              if (point === 'published' && file.includes('/' + stop + '/')) process.kill(process.pid, 'SIGKILL')
            } })
            await server.close()
      `
      try {
        await promisify(execFile)(process.execPath, ['--input-type=module', '-e', child,
          asset.lib.root, asset.meta.assetId, stop, PIXEL, CLEAN, TOUCH])
        throw new Error('판 공개 중 자식 프로세스가 계속 실행됐습니다.')
      } catch (error) {
        if (!(error instanceof Error) || !('signal' in error) || error.signal !== 'SIGKILL') throw error
      }
      expect(await exists(journal)).toBe(true)
      const { summarizeAssets } = await import('../../src/core/summary')
      expect((await summarizeAssets(asset.lib))[0].problem).toBeNull()
      expect(await versions()).toEqual(expected)
      if (stop === CLEAN) expect(await stage(TOUCH).readDraft()).toEqual(hand)
      else expect((await stage(TOUCH).readDraft()).origin?.inputs).toEqual([
        expect.objectContaining({ stageId: CLEAN, version: 1 })
      ])
      expect(await exists(journal)).toBe(false)
    }, 15_000
  )

  it('두 창이 같은 작업을 확정하면 한 번만 공개한다', async () => {
    const { asset, entries, versions } = await fixture()
    const results = await Promise.allSettled([commitTaskVersions(asset, entries), commitTaskVersions(asset, entries)])
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1)
    expect(await versions()).toEqual([[1], [1], [1]])
  })

  it('중단된 공개를 복구할 때 해시가 달라진 파일을 보존한다', async () => {
    const { asset, stage, designRef, journal } = await fixture()
    const pixel = await stage(PIXEL).commitVersion('human')
    const path = 'stages/' + PIXEL + '/versions/v1.json'
    const end = 'stages/' + TOUCH + '/versions/v1.json'
    const saved = join(asset.dir, path)
    const raw = await readFile(saved, 'utf8')
    await writeFile(journal, JSON.stringify({ schemaVersion: 1, files: [{ path, hash: hashJson(pixel) }, { path: end, hash: hashJson(designRef) }], end }))
    await writeFile(saved, JSON.stringify({ ...pixel, candidateCount: 9 }))
    await expect(recoverTaskCommit(asset)).rejects.toThrow('충돌')
    expect(await exists(saved)).toBe(true)
    expect(await exists(journal)).toBe(true)
    await writeFile(saved, raw)
    await recoverTaskCommit(asset)
    expect(await exists(saved)).toBe(false)
    expect(await exists(journal)).toBe(false)
  })
})
