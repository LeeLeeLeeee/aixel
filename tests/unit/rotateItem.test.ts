import { expect, it } from 'vitest'
import { shiftedGrip, rotateItemPoses } from '../../src/core/kinds/rotateItem'
import { framePng } from '../../src/core/kinds/run'
import { blankImage, decodePng, parseHex, setPixel } from '../../src/core/png'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { WEAPON_POSES } from '../../src/shared/kinds'
import { tempLibrary } from './helpers'

it('moves grips along each weapon axis, keeping the tip and snapping to painted cells', () => {
  const frame = blankImage(32, 32)
  const tip = { x: 15, y: 15 }
  for (const [dx, dy, angle] of [[1, 0, 180], [0, 1, 90], [-1, 0, 0], [0, -1, -90]]) {
    const at = (d: number) => ({ x: tip.x + d * dx, y: tip.y + d * dy })
    const target = at(10)
    setPixel(frame, target.x, target.y, '#ffaa00')
    const cell = { frameId: 'cut', grip: at(5), tip }
    expect(shiftedGrip(frame, cell, angle, 10.6)).toEqual(target)
    expect(cell.grip).toEqual(at(5))
    expect(shiftedGrip(frame, { ...cell, tip: null }, angle, 10)).toEqual(cell.grip)
  }
})

const line = '#302010'
const fill = '#ffcc50'

function poseDraft(width: number, height: number) {
  const draft = pixelDocument(width, height, [fill, line])
  draft.frames = WEAPON_POSES.map((id) => ({ id, durationMs: 100 }))
  const points = (frameId: string) => ({ frameId, grip: null, tip: null })
  draft.finish = { kind: 'poses', poses: {
    held: points('held'), raised: points('raised'), swing_a: points('swing_a'), swing_b: points('swing_b')
  } }
  return draft
}

it('restores lost outline cells without recoloring the rotation or moving its points', async () => {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({ root: lib.root, name: '아이템', request: '아이템', gameId: null,
    settings: { kind: 'item', item: { size: 32, held: true, madeFor: null } } })
  const source = blankImage(32, 32)
  const grip = { x: 7, y: 7 }
  const top = (x: number) => 5 + Math.round((x - 5) * 0.3)
  for (let x = 5; x <= 22; x++) {
    for (let y = top(x); y < top(x) + 3; y++) {
      const border = x === 5 || x === 22 || y === top(x) || y === top(x) + 2
      setPixel(source, x, y, border ? line : fill)
    }
  }
  const noOutline = { ...asset, meta: { ...asset.meta, outline: false } }
  const before = await rotateItemPoses(noOutline, source, grip, poseDraft(32, 32))
  const after = await rotateItemPoses(asset, source, grip, poseDraft(32, 32))
  expect(after.document.finish).toEqual(before.document.finish)
  expect(after.checks).toEqual([])
  let added = 0
  for (const pose of WEAPON_POSES) {
    const original = decodePng(await framePng(asset, before.document, pose))
    const restored = decodePng(await framePng(asset, after.document, pose))
    for (let i = 0; i < original.data.length; i += 4) {
      if (original.data[i + 3] !== 0) expect(restored.data.slice(i, i + 4)).toEqual(original.data.slice(i, i + 4))
      else if (restored.data[i + 3] !== 0) {
        expect([...restored.data.slice(i, i + 4)]).toEqual([...parseHex(line), 255])
        added++
      }
    }
  }
  expect(added).toBeGreaterThan(0)

  // Leave a bare fill edge even though the palette still has the outline color.
  for (let x = 5; x <= 22; x++) {
    for (let y = top(x); y < top(x) + 3; y++) setPixel(source, x, y, fill)
  }
  const open = await rotateItemPoses(asset, source, grip, poseDraft(32, 32))
  const openBaseline = await rotateItemPoses(noOutline, source, grip, poseDraft(32, 32))
  expect(open.document).toEqual(openBaseline.document)
})

it('reports restored outline cells that would fall outside the canvas', async () => {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({ root: lib.root, name: '아이템', request: '아이템', gameId: null,
    settings: { kind: 'item', item: { size: 32, held: true, madeFor: null } } })
  const source = blankImage(16, 16)
  const shape = ['..###.', '..##+#', '#.#.##', '##+#+#', '#++##.', '###.##']
  for (const [y, row] of shape.entries()) {
    for (const [x, color] of [...row].entries()) {
      if (color !== '.') setPixel(source, x + 4, y + 4, color === '#' ? line : fill)
    }
  }
  const { document, checks } = await rotateItemPoses(asset, source, { x: 7, y: 7 }, poseDraft(7, 7))
  expect(checks.map(({ id, frameId, cellCount }) => ({ id, frameId, cellCount }))).toEqual([
    { id: 'rotatedOutlineClipped', frameId: 'swing_a', cellCount: 1 },
    { id: 'rotatedOutlineClipped', frameId: 'swing_b', cellCount: 1 }
  ])
  for (const pose of WEAPON_POSES) {
    expect(decodePng(await framePng(asset, document, pose))).toMatchObject({ width: 7, height: 7 })
  }
})

it('돌린 무기가 그림판을 넘으면 줄이지 않고 그림판을 키우라고 알린다', async () => {
  const lib = await tempLibrary()
  const { asset } = await createKindAsset({ root: lib.root, name: '칼', request: '칼', gameId: null,
    settings: { kind: 'item', item: { size: 32, held: true, madeFor: null } } })
  const diagonal = (from: number, to: number) => {
    const source = blankImage(32, 32)
    for (let x = from; x <= to; x++) for (let i = 0; i < 4; i++) setPixel(source, x, Math.max(from, 31 - x - i), fill)
    return source
  }
  await expect(rotateItemPoses(asset, diagonal(1, 30), { x: 7, y: 24 }, poseDraft(32, 32))).rejects.toThrow(/32×32px 그림판에 들어가지 않습니다\. 픽셀화에서 그림판을 48×48px로 넓혀 주세요/)
  const { checks } = await rotateItemPoses(asset, diagonal(5, 26), { x: 9, y: 22 }, poseDraft(32, 32))
  expect(checks).toEqual([])
})
