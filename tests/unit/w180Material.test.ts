import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { renderFrame } from '../../src/core/methods/pixel/render'
import { crop } from '../../src/core/methods/paint/runPixels'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { acceptPixelStage, appendDesignCandidates, confirmStage, openStage, pickCandidate, prepareDesignRun, prepareStageRun, readDesignOutputs, runPixelStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import type { RunStartRequest } from '../../src/shared/runs'
import { requirePrereqs } from '../testPrereqs'
import { tempDir, tempLibrary } from './helpers'

requirePrereqs('python')
const pythonPath = process.env.AIXEL_TEST_PYTHON
const script = { type: 'app', job: 'script', name: '픽셀 변환' } satisfies RunStartRequest['worker']
const codex = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } } satisfies RunStartRequest['worker']

it('직접 그린 재질은 섞이는 두 축을 검사하고 비슷한 변형도 픽셀 그대로 확정한다', async () => {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({
    root: lib.root, name: '돌바닥', request: '돌바닥', gameId: null,
    settings: { kind: 'material', material: { tileSize: 16, view: 'side', repeat: 'horizontal', variants: 3 } }
  })
  const target = (stageId: string) => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  const design = target('01-design')
  const prepared = await prepareStageRun({ target: design, seenDraftHash: null, worker: codex,
    task: { kind: 'stage', design: { count: 1 } } }, { pythonPath })
  const dir = await tempDir()
  const run = await prepareDesignRun(prepared, dir)
  expect(run.direct).toBe(true)
  expect(run.prompt).toContain('three readable groups of pixels')
  expect(run.prompt).toContain('visibly darker than the shadow planes')
  expect(run.prompt).toContain('belongs to at most one variant')
  const strip = blankImage(48, 16)
  const colors = ['#484848', '#494949', '#4a4a4a']
  for (let y = 0; y < 16; y++) for (let x = 0; x < 48; x++) {
    const local = x % 16
    const edge = local < 2 || local >= 14 || y < 2 || y >= 14
    setPixel(strip, x, y, colors[edge ? 0 : (local + y * 2) % 3])
  }
  const file = join(dir, 'out', 'candidate-1.png')
  // Each cell still wraps into itself. Its border only clashes with the other cells.
  const mismatched = decodePng(encodePng(strip))
  for (let i = 0; i < 16; i++) {
    for (const edge of [0, 15]) {
      setPixel(mismatched, 16 + edge, i, '#eeeeee')
      setPixel(mismatched, 16 + i, edge, '#eeeeee')
    }
  }
  await writeFile(file, encodePng(mismatched))
  await expect(readDesignOutputs(prepared, dir)).rejects.toThrow(/가로·세로 이음새/)
  setPixel(strip, 24, 8, colors[0])
  setPixel(strip, 40, 8, colors[1])
  await writeFile(file, encodePng(strip))
  const [candidate] = await appendDesignCandidates(design, await readDesignOutputs(prepared, dir))
  await confirmStage(design, (await pickCandidate(design, candidate.id)).draft!.documentHash)
  for (const stageId of ['02-pixel', '03-clean', '04-touch', '05-material']) {
    const where = target(stageId)
    const opened = await openStage(where)
    if (stageId !== '04-touch') {
      const step = await prepareStageRun({ target: where, seenDraftHash: opened.draft?.documentHash ?? null,
        worker: script, task: { kind: 'stage' } }, { pythonPath })
      await acceptPixelStage(step, await runPixelStage(step, await tempDir()), stageId)
    }
    const view = await openStage(where)
    if (stageId === '05-material') {
      expect(view.checks?.checks.find(({ id }) => id === 'variants')).toMatchObject({ ok: false, level: 'notice' })
      expect(view.checks?.checks.find(({ id }) => id === 'materialTexture')).toMatchObject({ ok: false, level: 'notice' })
    }
    await confirmStage(where, view.draft!.documentHash)
  }
  const document = (await new StageStore<PixelDocument>(asset, '05-material').latestVersion())!.document
  expect(document.frames).toHaveLength(3)
  for (const [i, frame] of document.frames.entries()) {
    const expected = crop(strip, { x: i * 16, y: 0, width: 16, height: 16 })
    expect((await renderFrame(document, { blobs: asset.blobs }, frame.id, ['pixel'])).data).toEqual(expected.data)
  }
})
