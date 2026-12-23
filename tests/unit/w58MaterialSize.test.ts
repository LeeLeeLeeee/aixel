import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { appendDesignCandidates, confirmStage, pickCandidate, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

it('옛 재질의 큰 시안은 보존하고 픽셀 단계에서 새로 그리는 길을 알린다', async () => {
  const { root } = await tempLibrary()
  const { asset } = await createKindAsset({ root, name: '벽돌', request: '벽돌', gameId: null,
    settings: { kind: 'material', material: { tileSize: 16, view: 'side', repeat: 'both', variants: 1 } } })
  const metaPath = join(asset.dir, 'meta.json')
  const meta = JSON.parse(await readFile(metaPath, 'utf8'))
  delete meta.nativeTiles
  await writeFile(metaPath, JSON.stringify(meta))
  const design = { root, assetId: asset.meta.assetId, stageId: '01-design' }
  const image = blankImage(96, 96)
  setPixel(image, 1, 1, '#363b44')
  const bytes = encodePng(image)
  const [candidate] = await appendDesignCandidates(design, [{ bytes, tool: 'codex' }])
  await confirmStage(design, (await pickCandidate(design, candidate.id)).draft!.documentHash)
  const prepared = await prepareStageRun({ target: { ...design, stageId: '02-pixel' },
    worker: { type: 'app', job: 'script', name: '픽셀 변환' },
    task: { kind: 'stage' }, seenDraftHash: null
  }, { pythonPath: process.env.AIXEL_TEST_PYTHON })
  await expect(runPixelStage(prepared, await tempDir())).rejects.toThrow('디자인에서 한 칸 격자로 다시 그려 주세요.')
  expect(await asset.blobs.get({ hash: candidate.blob, ext: 'png' })).toEqual(bytes)

  const direct = blankImage(16, 16)
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    setPixel(direct, x, y, ['#363b44', '#82737b', '#b19d89'][Math.floor(Math.min(x, 15 - x) / 3)])
  }
  const directBytes = encodePng(direct)
  const [redrawn] = await appendDesignCandidates(design, [{ bytes: directBytes, tool: 'codex', directMaterial: true }])
  await confirmStage(design, (await pickCandidate(design, redrawn.id)).draft!.documentHash)
  const next = await prepareStageRun({ target: { ...design, stageId: '02-pixel' },
    worker: { type: 'app', job: 'script', name: '픽셀 확인' },
    task: { kind: 'stage' }, seenDraftHash: null
  }, { pythonPath: process.env.AIXEL_TEST_PYTHON })
  const result = await runPixelStage(next, await tempDir())
  expect(result.document).toMatchObject({ width: 16, height: 16 })
  expect(result.document.layers.find(({ id }) => id === 'direct-material')).toBeDefined()
})
