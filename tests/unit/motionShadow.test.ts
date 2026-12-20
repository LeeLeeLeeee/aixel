import { describe, expect, it } from 'vitest'
import rules from '../../resources/rules/motionPolish.json'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { initialFit } from '../../src/core/methods/pixel/mannequin'
import { decodePng, blankImage, pixelAt } from '../../src/core/png'
import { motionShadow } from '../../src/core/stages/motionLayers'
import { pixelDocument } from '../../src/core/stages/pictures'
import type { MannequinFit } from '../../src/shared/mannequin'
import { floorExtent, posedModel } from '../../src/shared/mannequinModel'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

/** A 모형 standing at the bottom middle of a 96×96 canvas, seen from `azimuth` at 30° (a quarter view). */
const fitOf = (template: 'humanoid' | 'quadruped', azimuth: number, body: Record<string, number> = {}): MannequinFit =>
  ({ ...initialFit({ template, templateVersion: 1 }, { azimuth, elevation: 30 }, blankImage(96, 96)), body, scale: 40, ground: { x: 48, y: 80 } })

/** The made shadow's width and height in cells. */
async function shadowBox(fit: MannequinFit) {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '시험', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  const layer = await motionShadow(asset, pixelDocument(96, 96, [DARK, RED]), fit)
  const image = decodePng(await asset.blobs.get(layer.cels.f1.image))
  const xs: number[] = [], ys: number[] = []
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) if (pixelAt(image, x, y)) { xs.push(x); ys.push(y) }
  return xs.length ? { width: Math.max(...xs) - Math.min(...xs) + 1, height: Math.max(...ys) - Math.min(...ys) + 1 } : { width: 0, height: 0 }
}

describe('바닥 그림자 크기는 자세를 잡은 모형의 바닥 범위를 따른다', () => {
  it.each([
    ['기본 체형 사람형', fitOf('humanoid', 0)],
    ['네발', fitOf('quadruped', 90)],
    ['어깨를 넓힌 사람형', fitOf('humanoid', 0, { shoulder: 0.45 })]
  ])('%s: 그림자가 비지 않고 가로는 모형 폭, 세로는 깊이에 고도각 사인을 곱한 값이다', async (_, fit) => {
    const { across, along } = floorExtent(posedModel(fit), fit.view)
    const box = await shadowBox(fit)
    const ratio = rules.shadowFootprintRatio * fit.scale
    expect(box.width).toBeGreaterThan(2)
    expect(Math.abs(box.width - across * ratio)).toBeLessThanOrEqual(2)
    expect(Math.abs(box.height - Math.max(2 * rules.minShadowRadius, along * ratio * Math.sin(Math.PI / 6)))).toBeLessThanOrEqual(2)
  })

  it('어깨를 넓히면 그림자도 넓어지고, 네발은 옆에서 보면 몸길이만큼 길다', async () => {
    expect((await shadowBox(fitOf('humanoid', 0, { shoulder: 0.45 }))).width).toBeGreaterThan((await shadowBox(fitOf('humanoid', 0))).width)
    expect((await shadowBox(fitOf('quadruped', 90))).width).toBeGreaterThan((await shadowBox(fitOf('quadruped', 0))).width)
  })
})
