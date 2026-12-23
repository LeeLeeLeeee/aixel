import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { blankImage, encodePng, type Rgba } from '../../src/core/png'
import { processPicture } from '../../src/core/stages/picturePixels'
import { inspectPixelization, validatePixelization } from '../../src/core/stages/pixelization'
import { sha256 } from '../../src/core/hash'
import type { PicturePixelsInput, PictureRegion } from '../../src/shared/picturePixels'

const palette = ['#c83c32', '#2850dc']

/** 100×400 몸 옆에 머리보다 40px 높은 창을 세운 그림. */
function spearman(): Rgba {
  const image = blankImage(300, 500)
  const fill = (x0: number, x1: number, y0: number, y1: number, color: number[]) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) image.data.set([...color, 255], 4 * (y * 300 + x))
  }
  fill(60, 160, 60, 460, [200, 60, 50])
  fill(180, 200, 20, 460, [40, 80, 220])
  fill(150, 190, 250, 270, [200, 60, 50])
  return image
}
const face: PictureRegion = { id: 'face', part: 'face', box: { x: 80 / 300, y: 80 / 500, width: 50 / 300, height: 40 / 500 } }

it('머리보다 높은 무기가 있어도 몸을 키에 맞추고, 손질한 결과도 받는다', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'w160-'))
  try {
    const bytes = encodePng(spearman()), path = join(folder, 'large.png')
    await writeFile(path, bytes)
    const size = { width: 64, height: 64, characterHeight: 40 }
    const input: PicturePixelsInput = {
      ...size, kind: 'character', source: { path, hash: sha256(bytes) }, groundY: size.height - 2, draftMethod: 'area', rows: 1, columns: 1, loop: false,
      palette: { colors: palette }, features: [], cuts: [{ cutId: 'f1', cell: 1, grounded: true, poseText: '' }]
    }
    let edited: Rgba | null = null
    const output = await processPicture(input, { folder, resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON!, picture: async () => path }, new AbortController().signal, {
      locate: async () => new Map([['f1', [face]]]),
      edit: async (_cut, draft) => (edited = draft)
    })
    const [cut] = output.cuts
    expect(cut.warnings).toEqual([])
    expect(cut.fit?.result.height).toBe(44)
    expect(inspectPixelization(edited!, palette).actual).toBe(44)
    expect(() => validatePixelization(edited!, size, palette)).toThrow('키는 40칸이어야 합니다.')
    expect(validatePixelization(edited!, size, palette, false, cut.fit?.result.height)).toMatchObject({ height: 44 })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
