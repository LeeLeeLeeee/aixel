import { expect, it } from 'vitest'
import { materialDensity, materialDensityCheck, materialPatternChecks } from '../../src/core/kinds/materialDensity'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { createKindAsset } from '../../src/core/stages/kinds'
import { prepareDesignRun, prepareStageRun } from '../../src/core/stages/runs'
import { tempDir, tempLibrary } from './helpers'
import { materialThatGetsDenseAt8, spacedDots } from '../materialPatternFixture'
import { runTilePython, tilePySpec } from '../../src/core/kinds/tileRun'
import type { BoxWallSettings } from '../../src/shared/tileKinds'
import boxWallRules from '../../resources/rules/boxWallRules.json'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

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

it.each([8, 64])('%ipx 재질의 드문 1px 점을 밀도와 별도로 알린다', (size) => {
  const dots = spacedDots(size)
  expect(materialDensity([dots]).ratio).toBeLessThan(0.5)
  expect(materialPatternChecks([dots], size).map(({ ok }) => ok)).toEqual([true, false])
})

it('64px 재질의 2px 격자를 알리고 16px 격자와 드문 점 하나를 통과시킨다', () => {
  expect(materialPatternChecks([checks(64, 2)], 64).map(({ ok }) => ok)).toEqual([true, false])
  expect(materialPatternChecks([checks(64, 16)], 64).map(({ ok }) => ok)).toEqual([true, true])
  const accent = checks(64, 64)
  setPixel(accent, 32, 32, '#423830')
  expect(materialPatternChecks([accent], 64).map(({ ok }) => ok)).toEqual([true, true])
})

it.each(['top-down', 'quarter'] as const)('%s 벽은 축소된 변형별 띠를 검사한다', async (view) => {
  const source = materialThatGetsDenseAt8()
  expect(materialPatternChecks([source], 64).map(({ ok }) => ok)).toEqual([true, true])
  const wall: BoxWallSettings = {
    shape: 'box', view, tileSize: 8, variants: 2, material: { source: 'asset', assetId: 'stone' }, floor: null, actor: null
  }
  const output = await runTilePython(await tempDir(), {
    mode: 'box-material-pattern', sourceHash: 'stone', spec: tilePySpec({ kind: 'wall', wall }, []),
    args: { boxMaterialTileSize: source.width }
  }, { 'box-material.png': encodePng(source) }, { resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON })
  const windows = output.result.tiles?.map(({ file }) => decodePng(output.pictures.get(file)!)) ?? []
  expect(windows).toHaveLength(view === 'quarter' ? 2 : 4)
  expect(windows.map(({ width, height }) => [width, height]))
    .toEqual(windows.map(() => [8, view === 'quarter' ? Math.floor(8 * boxWallRules.quarter.highHeight) : 8]))
  expect(materialDensity(windows).ratio).toBe(1)
  expect(materialPatternChecks(windows, wall.tileSize).some(({ ok }) => !ok)).toBe(true)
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
    task: { kind: 'stage', design: { count: 1 } }, seenDraftHash: null }, { pythonPath: process.env.AIXEL_TEST_PYTHON })
  const { prompt } = await prepareDesignRun(prepared, await tempDir())
  expect(prompt).toContain('큰 색 덩어리로 단순한 반복 무늬')
  expect(prompt).toContain(`가로와 세로 모두 논리 픽셀 ${motifSize}px 이상`)
})
