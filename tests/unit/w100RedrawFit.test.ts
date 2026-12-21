import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { processPicture } from '../../src/core/stages/picturePixels'
import { neighborTarget } from '../../src/core/stages/redrawFit'
import { walkMask } from '../../src/core/stages/walkChecks'
import { picturePixelsExample, type PictureCut } from '../../src/shared/picturePixels'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

it('보낸 컷과 무효 컷을 건너뛰며 반복일 때만 끝을 잇고 키와 접점을 따로 구한다', () => {
  const refs = [null, null, { height: 48 }, { height: 51, floor: 61 }, { height: 49, floor: 62 }]
  expect(neighborTarget(refs, 0, true)).toEqual({ height: 49, floor: 62 })
  expect(neighborTarget(refs, 0, false)).toEqual({ height: 48 })
  expect(neighborTarget([refs[3], null, refs[4]], 1, false)).toEqual({ height: 50, floor: 62 })
  expect(neighborTarget([null, null], 1, true)).toBeUndefined()
})

it('일부 걷기만 컷별로 맞추고 허용 오차 안의 키와 보정할 수 없는 초안은 유지한다', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'redraw-fit-'))
  try {
    const path = join(folder, 'sheet.png')
    const sizes = [44, 42, 47, 44, 44, 44, 47, 44]
    const floors = [60, 60, 60, 60, 30, undefined, 61, 60]
    const sheet = blankImage(128 * sizes.length, 128)
    const cuts: PictureCut[] = sizes.map((height, index) => {
      for (let y = 112 - height * 2; y < 112; y++) {
        for (let x = 48; x < 80; x++) setPixel(sheet, index * 128 + x, y, '#223344')
      }
      return {
        cell: index + 1, cutId: String(index), grounded: true, poseText: '',
        regions: index === 3 ? [] : [{ id: 'sole', part: 'foot', box: { x: .3, y: .7, width: .4, height: index === 7 ? .1 : .22 } }],
        redrawFit: floors[index] === undefined ? undefined : { height: 49, floor: floors[index] }
      }
    })
    await writeFile(path, encodePng(sheet))
    const input = { ...picturePixelsExample.input, columns: cuts.length, source: { path, hash: 'sheet' },
      previousScale: { step: 2, cellStep: 2 }, cuts }
    const services = { folder, resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON!, picture: async () => path }
    const actions = { locate: async (): Promise<never> => { throw new Error('부위 요청 금지') }, edit: async (): Promise<never> => { throw new Error('손질 요청 금지') } }
    const result = await processPicture(input, services, new AbortController().signal, actions)
    const heights = await Promise.all(result.cuts.map(async c => walkMask(c.cutId, decodePng(await readFile(c.draft!)))?.height))
    expect(heights).toEqual([49, 49, 47, 44, 44, 44, 47, 44])
    expect(result.cuts.slice(0, 7).map(c => c.footY)).toEqual([60, 60, 60, undefined, 62, 62, 62])
    for (const cut of result.cuts.slice(0, 2)) expect(cut.feet?.map(foot => foot.y)).toEqual([60])
    expect(result.cuts.every(c => c.clipped === 0)).toBe(true)
    expect(result.cuts[0].redrawFit?.step).not.toBe(result.cuts[1].redrawFit?.step)
    expect(result.cuts[2].redrawFit?.step).toBe(result.step)
    for (const index of [3, 4, 7]) expect(result.cuts[index].warnings.join()).toContain('보정 보류')
    expect(result.cuts[5].redrawFit).toBeUndefined()
    const drafts = await Promise.all(result.cuts.map(c => readFile(c.draft!)))
    const replay = await processPicture({ ...input, groundY: 55, editCuts: ['0'],
      cuts: cuts.map((c, i) => ({ ...c, redrawFit: result.cuts[i].redrawFit })) }, services, new AbortController().signal, actions)
    for (const [i, bytes] of drafts.entries()) {
      if (!result.cuts[i].redrawFit) continue
      expect(await readFile(replay.cuts[i].draft!)).toEqual(bytes)
      expect(replay.cuts[i].feet).toEqual(result.cuts[i].feet)
    }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
