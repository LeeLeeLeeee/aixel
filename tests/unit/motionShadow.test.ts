import { describe, expect, it } from 'vitest'
import rules from '../../resources/rules/motionPolish.json'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { initialFit } from '../../src/core/methods/pixel/mannequin'
import { decodePng, blankImage, pixelAt } from '../../src/core/png'
import { motionShadow, shadowEllipse } from '../../src/core/stages/motionLayers'
import { pixelDocument } from '../../src/core/stages/pictures'
import type { MannequinFit } from '../../src/shared/mannequin'
import { floorExtent, posedModel } from '../../src/shared/mannequinModel'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

/** A 모형 standing at the bottom middle of a 96×96 canvas, seen from `azimuth` at 30° (a quarter view). */
const fitOf = (template: 'humanoid' | 'quadruped', azimuth: number, body: Record<string, number> = {}): MannequinFit =>
  ({ ...initialFit({ template, templateVersion: 1 }, { azimuth, elevation: 30 }, blankImage(96, 96)), body, scale: 40, ground: { x: 48, y: 80 } })

/** The made shadow's box in cells, and its widest and bottom rows (null without one). */
async function shadowBox(fit: MannequinFit, size = 96) {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '시험', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  const layer = await motionShadow(asset, pixelDocument(size, size, [DARK, RED]), fit)
  if (!layer.cels.f1) return null
  const image = decodePng(await asset.blobs.get(layer.cels.f1.image))
  const xs: number[] = [], ys: number[] = []
  const rows = new Map<number, number>()
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) if (pixelAt(image, x, y)) { xs.push(x); ys.push(y); rows.set(y, (rows.get(y) ?? 0) + 1) }
  if (!xs.length) return { width: 0, height: 0, bottom: 0, widest: 0, bottomWidth: 0 }
  const bottom = Math.max(...ys)
  return { width: Math.max(...xs) - Math.min(...xs) + 1, height: bottom - Math.min(...ys) + 1, bottom, widest: Math.max(...rows.values()), bottomWidth: rows.get(bottom)! }
}

describe('바닥 그림자 크기는 자세를 잡은 모형의 바닥 범위를 따른다', () => {
  it.each([
    ['기본 체형 사람형', fitOf('humanoid', 0)],
    ['네발', fitOf('quadruped', 90)],
    ['어깨를 넓힌 사람형', fitOf('humanoid', 0, { shoulder: 0.45 })]
  ])('%s: 그림자가 비지 않고 가로는 모형 폭, 세로는 깊이에 고도각 사인을 곱한 값이다', async (_, fit) => {
    const { across, along } = floorExtent(posedModel(fit), fit.view)
    const box = (await shadowBox(fit))!
    const ratio = rules.shadowFootprintRatio * fit.scale
    expect(box.width).toBeGreaterThan(2)
    expect(Math.abs(box.width - across * ratio)).toBeLessThanOrEqual(2)
    expect(Math.abs(box.height - Math.max(2 * rules.minShadowRadius, along * ratio * Math.sin(Math.PI / 6)))).toBeLessThanOrEqual(2)
  })

  it('어깨를 넓히면 그림자도 넓어지고, 네발은 옆에서 보면 몸길이만큼 길다', async () => {
    expect((await shadowBox(fitOf('humanoid', 0, { shoulder: 0.45 })))!.width).toBeGreaterThan((await shadowBox(fitOf('humanoid', 0)))!.width)
    expect((await shadowBox(fitOf('quadruped', 90)))!.width).toBeGreaterThan((await shadowBox(fitOf('quadruped', 0)))!.width)
  })
})

describe('바닥 그림자는 그림판 안에 온전히 들어간다', () => {
  // 9차 시험(pixeldraw9): 64×64 쿼터뷰 사람형, 발이 그림판 아래 끝 가까이(바닥 점 y 60.798) 있다.
  const ninth: MannequinFit = {
    ...initialFit({ template: 'humanoid', templateVersion: 1 }, { azimuth: 135, elevation: 30 }, blankImage(64, 64)),
    body: { head: 0.26, shoulder: 0.29, torso: 0.32, leg: 0.34, arm: 0.25, limb: 0.077 }, scale: 59, ground: { x: 31.091, y: 60.798 }
  }

  it('9차 64×64 쿼터 사람형: 아래가 모자라면 비율을 지킨 채 줄여 타원 끝이 그림판 안에 있고 맨 아래 줄이 평평하지 않다', async () => {
    const { across, along } = floorExtent(posedModel(ninth), ninth.view)
    const ratio = rules.shadowFootprintRatio * ninth.scale
    const full = { rx: across * ratio / 2, ry: along * ratio / 2 * Math.sin(Math.PI / 6) }
    // The full-size ellipse runs below the 64th row: this is the flat bottom 9차 saw.
    expect(ninth.ground.y + full.ry).toBeGreaterThan(64)
    const ellipse = shadowEllipse(ninth, 64, 64)
    if ('problem' in ellipse) throw new Error(ellipse.problem)
    expect(ninth.ground.y + ellipse.ry).toBeLessThanOrEqual(64)
    expect(ellipse.rx / ellipse.ry).toBeCloseTo(full.rx / full.ry, 6)
    expect(ellipse.ry / full.ry).toBeGreaterThanOrEqual(rules.minShadowScale)
    const box = (await shadowBox(ninth, 64))!
    expect(box.bottom).toBeLessThanOrEqual(63)
    // 9차 cut the ellipse: its bottom row was 25 of 28 cells wide. Whole, the bottom row narrows to its tip.
    expect(box.bottomWidth).toBeLessThan(box.widest * 0.7)
    expect(Math.abs(box.width - 2 * ellipse.rx)).toBeLessThanOrEqual(2)
  })

  it('반으로 줄여도 못 넣거나 바닥 점이 그림판 밖이면 그림자를 만들지 않고 까닭을 준다', async () => {
    const edge = { ...ninth, ground: { x: 31.091, y: 63.8 } }
    expect(shadowEllipse(edge, 64, 64)).toEqual({ problem: '그림판 아래 끝까지 0.2칸이라 그림자가 들어가지 않음' })
    expect(await shadowBox(edge, 64)).toBeNull()
    expect(shadowEllipse({ ...ninth, ground: { x: -1, y: 40 } }, 64, 64)).toEqual({ problem: '모형 바닥 점이 그림판 밖' })
    // A shadow with room to spare keeps its size.
    const roomy = { ...ninth, ground: { x: 32, y: 40 } }
    const { across } = floorExtent(posedModel(roomy), roomy.view)
    const ellipse = shadowEllipse(roomy, 64, 64)
    expect('rx' in ellipse && ellipse.rx).toBeCloseTo(across * rules.shadowFootprintRatio * roomy.scale / 2, 6)
  })
})
