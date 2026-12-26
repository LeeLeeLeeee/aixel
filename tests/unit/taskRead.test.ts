import { readdir, readFile, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { hashJson } from '../../src/core/hash'
import { blankImage, encodePng } from '../../src/core/png'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { appendDesignCandidates, confirmStage, createCharacter, pickCandidate } from '../../src/core/stages'
import { readCharacterTasks, restoreVersionAsDraft } from '../../src/core/stages/characterTasks'
import { listStagesReadOnly, unpickCandidate, versionRef } from '../../src/core/stages/state'
import { pixelDocument } from '../../src/core/stages/pictures'
import { PIXEL_CHARACTER_BASE } from '../../src/shared/stages'
import { tempLibrary } from './helpers'

const [DESIGN, PIXEL, CLEAN, TOUCH] = PIXEL_CHARACTER_BASE

function paintedPng(width: number, height: number) {
  const image = blankImage(width, height)
  image.data.set([12, 34, 56, 255], 4 * (width + 1))
  return encodePng(image)
}

async function fixture() {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '정령', request: '작은 정령', gameId: null })
  const target = { root: lib.root, assetId: asset.meta.assetId }
  const candidates = await appendDesignCandidates({ ...target, stageId: DESIGN }, [
    { bytes: paintedPng(8, 9) }, { bytes: paintedPng(9, 9) }
  ])
  const stage = (stageId: string) => new StageStore<PixelDocument>(asset, stageId)
  return { asset, target, candidates, stage }
}

async function files(dir: string) {
  const names = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
  return Promise.all(names.map(async (entry) => {
    const path = join(entry.parentPath, entry.name)
    return [path, (await stat(path)).mtimeMs, await readFile(path, 'utf8')]
  }))
}

describe('캐릭터 일 읽기와 복원', () => {
  it('일 조회와 단계 목록은 파일을 바꾸지 않는다', async () => {
    const { asset, target } = await fixture()
    const before = await files(asset.dir)
    expect((await readCharacterTasks(target)).tasks.map(({ id }) => id)).toEqual(['design', 'pixel'])
    expect((await listStagesReadOnly(target)).stages).toHaveLength(5)
    expect(await files(asset.dir)).toEqual(before)
  })

  it('현재 시안만 선택 취소하고 후보와 판을 보존한다', async () => {
    const { target, candidates, stage } = await fixture()
    const design = { ...target, stageId: DESIGN }
    const picked = await pickCandidate(design, candidates[0].id)
    await expect(unpickCandidate(design, candidates[1].id)).rejects.toThrow('시안')
    expect((await unpickCandidate(design, candidates[0].id)).design?.pickedId).toBeNull()
    expect(await stage(DESIGN).hasDraft()).toBe(false)
    await confirmStage(design, (await pickCandidate(design, candidates[0].id)).draft!.documentHash)
    await pickCandidate(design, candidates[1].id)
    const view = await unpickCandidate(design, candidates[1].id)
    expect(view.design?.pickedId).toBe(candidates[0].id)
    expect(view.design?.candidates).toHaveLength(2)
    expect(view.versions).toHaveLength(1)
    expect(picked.draft).toBeTruthy()
  })

  it('실제 안쪽 판을 찾아 복원하고 기존 손질을 보관한다', async () => {
    const { asset, target, stage } = await fixture()
    const doc = pixelDocument(8, 8, ['#0c2238'], await asset.blobs.put(paintedPng(8, 8), 'png'))
    await stage(PIXEL).createDraft(doc, 'human')
    const pixel = versionRef(asset, await stage(PIXEL).commitVersion('human'))
    await stage(CLEAN).createDraft(doc, 'human', { startedFrom: pixel, inputs: [pixel] })
    const clean = versionRef(asset, await stage(CLEAN).commitVersion('human'))
    await stage(TOUCH).createDraft(doc, 'human', { startedFrom: clean, inputs: [clean] })
    await stage(TOUCH).commitVersion('human')
    await stage(CLEAN).commitVersion('human')
    const saved = (await readCharacterTasks(target)).tasks[1].versions[0]
    expect(saved.inputs).toEqual([pixel, clean])
    expect(saved.stale).toBe(true)
    const old = await stage(TOUCH).readDraft()
    await restoreVersionAsDraft({ ...target, taskId: 'pixel' }, { version: 1, draftHash: hashJson(old) })
    expect((await stage(TOUCH).readDraft()).origin).toMatchObject({ inputs: [clean], startedFrom: { stageId: TOUCH, version: 1 } })
    expect(await readdir(join(stage(TOUCH).dir, 'attempts'))).toHaveLength(1)
    expect(await stage(TOUCH).listVersions()).toEqual([1])
    await unlink(join(stage(CLEAN).dir, 'versions', 'v1.json'))
    expect((await readCharacterTasks(target)).tasks[1].versions[0].problems).toHaveLength(1)
    await expect(restoreVersionAsDraft({ ...target, taskId: 'pixel' }, { version: 1, draftHash: null })).rejects.toThrow('판')
  })
})
