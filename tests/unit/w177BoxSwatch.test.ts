import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createPalette } from '../../src/core/palette'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { prepareStageRun } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { prepareDesignRun, readDesignOutputs } from '../../src/core/stages/runs'
import { requirePrereqs } from '../testPrereqs'
import { tempDir, tempLibrary } from './helpers'

requirePrereqs('python')

it('벽 시안 하나에 칸 크기의 변형을 담고 팔레트, 알파와 공통 가장자리를 확인한다', async () => {
  const lib = await tempLibrary()
  const colors = ['#595652', '#75828a', '#4b692f']
  const palette = await createPalette(lib, '돌', colors)
  const { asset } = await createKindAsset({ root: lib.root, name: '돌벽', request: '회색 돌벽', gameId: null, palette,
    settings: { kind: 'wall', wall: { view: 'quarter', shape: 'box', tileSize: 16, variants: 3, actor: null, floor: null,
      material: { source: 'words', description: '회색 돌에 약간의 이끼' } } } })
  const prepared = await prepareStageRun({
    target: { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' },
    worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: 'high' } },
    task: { kind: 'stage', design: { count: 1 } }, seenDraftHash: null
  }, { pythonPath: process.env.AIXEL_TEST_PYTHON })
  const folder = await tempDir()
  const job = await prepareDesignRun(prepared, folder)
  expect(job).toMatchObject({ direct: true })
  expect(JSON.parse(await readFile(join(folder, 'box-swatch.json'), 'utf8'))).toMatchObject({ size: 16, variants: 3 })
  await mkdir(join(folder, 'out'), { recursive: true })
  const file = join(folder, 'out', 'candidate-1.png')
  const save = async (image: ReturnType<typeof blankImage>) => writeFile(file, encodePng(image))

  await save(blankImage(16, 16))
  await expect(readDesignOutputs(prepared, folder)).rejects.toThrow('48×16')

  const strip = blankImage(48, 16)
  for (let y = 0; y < strip.height; y++) for (let x = 0; x < strip.width; x++) {
    setPixel(strip, x, y, colors[y > 3 && y < 12 ? 1 : 0])
  }
  setPixel(strip, 23, 8, colors[2])
  await save(strip)
  expect(await readDesignOutputs(prepared, folder)).toHaveLength(1)

  setPixel(strip, 16, 0, colors[1])
  await save(strip)
  await expect(readDesignOutputs(prepared, folder)).rejects.toThrow('가장자리 두 줄')
  setPixel(strip, 16, 0, colors[0])

  setPixel(strip, 23, 8, '#ff0000')
  await save(strip)
  await expect(readDesignOutputs(prepared, folder)).rejects.toThrow('팔레트')
  setPixel(strip, 23, 8, colors[2])
  strip.data[(8 * strip.width + 23) * 4 + 3] = 128
  await save(strip)
  await expect(readDesignOutputs(prepared, folder)).rejects.toThrow('반투명')
})
