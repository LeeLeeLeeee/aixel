import { expect, it } from 'vitest'
import { materialDensity, materialDensityCheck } from '../../src/core/kinds/materialDensity'
import { blankImage, setPixel } from '../../src/core/png'
import { createKindAsset } from '../../src/core/stages/kinds'
import { prepareDesignRun, prepareStageRun } from '../../src/core/stages/runs'
import { tempDir, tempLibrary } from './helpers'

function checks(size: number, cluster: number) {
  const image = blankImage(size, size)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    setPixel(image, x, y, (Math.floor(x / cluster) + Math.floor(y / cluster)) % 2 ? '#423830' : '#896a4d')
  }
  return image
}

it.each([16, 32, 64])('%ipx 재질에서 1px 잔무늬를 알리고 두꺼운 무늬를 통과시킨다', (size) => {
  const dense = checks(size, 1)
  const coarse = checks(size, size / 4)
  expect(materialDensity([coarse]).ratio).toBeCloseTo(3 / (size - 1))
  expect(materialDensityCheck([checks(size, 2)])).toMatchObject({ ok: true, level: 'notice' })
  expect(materialDensity([coarse, dense])).toEqual({ ratio: 1, index: 1 })
  expect(materialDensityCheck([coarse, dense])).toMatchObject({ ok: false, level: 'notice', amount: '100.0%' })
})

it('정확히 50%를 통과시키고 알파와 변형 사이 경계를 세지 않는다', () => {
  const stripe = checks(2, 2)
  setPixel(stripe, 1, 0, '#423830')
  setPixel(stripe, 1, 1, '#423830')
  expect(materialDensityCheck([stripe])).toMatchObject({ ok: true, amount: '50.0%' })
  const colored = checks(2, 2)
  colored.data[3] = 0
  expect(materialDensity([colored, blankImage(2, 2)]).ratio).toBe(0)
})

it.each([[16, 4], [32, 8], [64, 16]])('시안 요청의 덩어리 크기를 %ipx 한 칸에서 계산한다', async (tileSize, motifSize) => {
  const { root } = await tempLibrary()
  const { asset } = await createKindAsset({ root, name: '재질 시험', request: '반복 무늬', gameId: null,
    settings: { kind: 'material', material: { tileSize, view: 'top-down', repeat: 'both', variants: 1 } } })
  const prepared = await prepareStageRun({ target: { root, assetId: asset.meta.assetId, stageId: '01-design' },
    worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } },
    task: { kind: 'stage', design: { count: 1 } }, seenDraftHash: null })
  const { prompt } = await prepareDesignRun(prepared, await tempDir())
  expect(prompt).toContain('큰 색 덩어리로 단순한 반복 무늬')
  expect(prompt).toContain(`가로와 세로 모두 논리 픽셀 ${motifSize}px 이상`)
})
