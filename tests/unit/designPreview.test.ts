import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { appendDesignCandidates, createCharacter, pickCandidate } from '../../src/core/stages'
import { readCharacterSpec, writeCharacterSpec } from '../../src/core/stages/character'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { confirmDesignTask, previewDesign } from '../../src/core/stages/designPreview'
import { prepareStageRun, probePixelGrid, runPixelStage } from '../../src/core/stages/runs'
import { unpickCandidate } from '../../src/core/stages/state'
import { PIXEL_CHARACTER_BASE } from '../../src/shared/stages'
import { tempDir, tempLibrary } from './helpers'

const [DESIGN, PIXEL] = PIXEL_CHARACTER_BASE
const options = { pythonPath: process.env.AIXEL_TEST_PYTHON! }

async function fixture() {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '정령', request: '작은 정령', gameId: null })
  const target = { root: lib.root, assetId: asset.meta.assetId }
  const design = { ...target, stageId: DESIGN }
  const art = blankImage(64, 80)
  for (let y = 12; y < 72; y++) {
    for (let x = 18; x < 46; x++) setPixel(art, x, y, x < 25 ? '#321645' : '#a6614c')
  }
  const [candidate] = await appendDesignCandidates(design, [{ bytes: encodePng(art) }])
  return { asset, target, design, candidate, pixel: { ...target, stageId: PIXEL }, task: { ...target, taskId: 'design' as const } }
}

async function files(dir: string) {
  const names = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
  return Promise.all(names.map(async (entry) => {
    const path = join(entry.parentPath, entry.name)
    return [path, (await stat(path)).mtimeMs, await readFile(path, 'utf8')]
  }))
}

describe('고른 시안 픽셀 변환', () => {
  it('확정 전 격자와 미리보기를 계산하고 같은 결과를 픽셀 작업본으로 넘긴다', async () => {
    const { asset, target, design, candidate, pixel, task } = await fixture()
    await pickCandidate(design, candidate.id)
    const before = await files(asset.dir)
    const request = { candidateId: candidate.id }
    await expect(probePixelGrid(pixel, request, options)).resolves.toMatchObject({ source: { width: 64, height: 80 } })
    const result = await previewDesign(design, request, options)
    expect(result).toMatchObject({ sourceSize: { width: 64, height: 80 }, usedColors: 1 })
    expect(await files(asset.dir)).toEqual(before)
    const confirmHash = (await readCharacterTasks(target)).tasks[0].confirmHash!
    await confirmDesignTask(task, { previewKey: result.previewKey, confirmHash }, options, () => {})
    const view = await readCharacterTasks(target)
    expect(view.stages[0].versions).toHaveLength(1)
    expect(view.stages[1].versions).toHaveLength(0)
    expect(view.stages[1].draft?.documentHash).toBe(result.checks?.documentHash)
    const cells = (url: string) => decodePng(Buffer.from(url.split(',')[1], 'base64')).data
    expect(cells(view.stages[1].draft!.preview!)).toEqual(cells(result.preview))
    const legacy = await prepareStageRun({
      target: pixel, task: { kind: 'stage' }, worker: { type: 'app', job: 'script', name: '픽셀' },
      seenDraftHash: view.stages[1].draft?.documentHash ?? null
    }, options)
    const rerun = await runPixelStage(legacy, await tempDir())
    expect(rerun.checks).toEqual(result.checks?.checks)
    expect(rerun.document.palette).toHaveLength(result.paletteSize)
  })

  it('선택 취소나 변환 설정 변경 뒤에 이전 결과를 거부하고 인계를 재개한다', async () => {
    const { asset, target, design, candidate, task } = await fixture()
    await pickCandidate(design, candidate.id)
    const old = await previewDesign(design, { candidateId: candidate.id }, options)
    const confirmHash = (await readCharacterTasks(target)).tasks[0].confirmHash!
    await unpickCandidate(design, candidate.id)
    await expect(confirmDesignTask(task, { previewKey: old.previewKey, confirmHash }, options, () => {})).rejects.toThrow('시안')
    await pickCandidate(design, candidate.id)
    const again = (await readCharacterTasks(target)).tasks[0].confirmHash!
    const spec = await readCharacterSpec(asset)
    await writeCharacterSpec(asset, { ...spec, defaults: { ...spec.defaults, characterHeight: 38 } })
    await expect(confirmDesignTask(task, { previewKey: old.previewKey, confirmHash: again }, options, () => {})).rejects.toThrow('설정')
    const result = await previewDesign(design, { candidateId: candidate.id }, options)
    expect(result.previewKey).not.toBe(old.previewKey)
    let attempts = 0
    await expect(confirmDesignTask(task, { previewKey: result.previewKey, confirmHash: again }, options, () => {
      if (++attempts > 1) throw new Error('기록 중단')
    })).resolves.toContain('인계')
    const stopped = await readCharacterTasks(target)
    expect(stopped.tasks[0].confirmHash).toBe(again)
    await confirmDesignTask(task, { confirmHash: again }, options, () => {})
    const resumed = await readCharacterTasks(target)
    expect(resumed.stages[0].versions).toHaveLength(1)
    expect(resumed.stages[1].draft?.documentHash).toBe(result.checks?.documentHash)
  })
})
