import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { applyDepthShade, depthShade } from '../../src/core/methods/pixel/depthShade'
import { posedModel } from '../../src/shared/mannequinModel'
import type { MannequinFit, MannequinPose } from '../../src/shared/mannequin'
import { sha256 } from '../../src/core/hash'
import { parsePixelDocument, type PixelDocument } from '../../src/core/methods/pixel/document'
import { BODY_KINDS, PREVIEW_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { StageStore } from '../../src/core/stage'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { motionAllowed, motionLayerDraft, motionParts, motionRigReference } from '../../src/core/stages/motionLayers'
import { pixelDocument } from '../../src/core/stages/pictures'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'
import { blankImage, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { motionResultChecks, type MotionTargets } from '../../src/core/stages/motionResultChecks'

interface Sample extends MotionTargets {
  pose?: MannequinPose
  name: string
  palette: string[]
  layers: Record<string, number[]>
  pelvis: number[]
}

const { fit, samples }: { fit: MannequinFit; samples: Sample[] } = JSON.parse(gunzipSync(readFileSync('tests/fixtures/motion-polish/cuts.json.gz')).toString())

function measure(sample: Sample) {
  // Each run stores the first cell, length and palette index.
  const image = (runs: number[]) => {
    const result = blankImage(64, 64)
    for (let i = 0; i < runs.length; i += 3) {
      for (let j = runs[i]; j < runs[i] + runs[i + 1]; j++) setPixel(result, j % 64, Math.floor(j / 64), sample.palette[runs[i + 2]])
    }
    return result
  }
  const parts = Object.entries(sample.layers).map(([id, runs]) => ({ id, bone: id, image: image(runs) }))
  return { name: sample.name, ...motionResultChecks(parts, sample, image(sample.pelvis), sample.palette) }
}

describe('다듬은 부위 층과 합성 결과', () => {
  it('5차 50컷의 5검사와 옆면에서 가린 손과 밑창을 구분한다', () => {
    const results = samples.filter(s => /^(front|side)\//.test(s.name)).map(measure)
    expect(results).toHaveLength(50)
    expect(results.filter(r => Object.values(r.checks).some(Boolean)).map(r => [r.name, r.checks])).toEqual([])
    const { visible, hands, feet } = results.find(r => r.name === 'side/attack/2')!.summary
    expect([...hands, ...feet].filter(id => !visible[id])).toEqual(['hand_r'])
    const raised = results.filter(r => /^side\/(jump|attack)\//.test(r.name) && r.visibleSoles.length)
    expect(raised).toHaveLength(11)
    expect(raised.flatMap(r => r.visibleSoles).every(s => [1, 2].includes(s.difference))).toBe(true)
  })

  it('7차 24컷의 접점 30개 중 17개가 가리고 se 6번에 빈칸 두 개가 있다', () => {
    const results = samples.filter(s => /^(s|n|se)\//.test(s.name)).map(measure)
    expect(results).toHaveLength(24)
    expect(results.flatMap(r => r.summary.support)).toHaveLength(30)
    expect(results.flatMap(r => r.hiddenContacts)).toHaveLength(17)
    expect(results.find(r => r.name === 'se/walk/6')!.checks.빈칸).toBe(2)
  })

  it('알파 128부터 세고, 가린 층의 색과 디딤도 검사한다', () => {
    const base = blankImage(5, 5)
    setPixel(base, 1, 1, DARK)
    const moved = blankImage(5, 5)
    setPixel(moved, 2, 1, DARK)
    const shoe = blankImage(5, 5)
    setPixel(shoe, 2, 3, RED)
    setPixel(shoe, 2, 4, RED)
    shoe.data[(3 * 5 + 2) * 4 + 3] = 128
    shoe.data[(4 * 5 + 2) * 4 + 3] = 127
    const cover = blankImage(5, 5)
    setPixel(cover, 2, 3, DARK)
    const parts = [{ id: 'p', bone: 'pelvis', image: moved }, { id: 's', bone: 'shoe', image: shoe }, { id: 'c', bone: 'coat', image: cover }]
    const target = { feet: { shoe: { x: 2, y: 4 } }, support: ['shoe'] }
    expect(motionResultChecks(parts, target, base, [DARK])).toMatchObject({ checks: { 빈칸: 0, 중심: 1, 바닥: 1, 디딤: 1, '골반 투영': 0 }, foreign: 2 })
  })

  it('부위에서 떼어 낸 레이어는 어디에 놓아도 원래 부위와 함께 잰다', () => {
    const draw = (cells: [number, number][]) => {
      const image = blankImage(6, 6)
      for (const [x, y] of cells) setPixel(image, x, y, DARK)
      return image
    }
    const [hips, shoe] = [draw([[1, 1], [2, 1], [3, 1]]), draw([[2, 4], [2, 5], [3, 5], [4, 5]])]
    const target = { feet: { shoe: { x: 3, y: 5 } }, support: ['shoe'] }
    const whole = [{ id: 'p', bone: 'pelvis', image: hips }, { id: 's', bone: 'shoe', image: shoe }]
    const split = [{ id: 'p', bone: 'pelvis', image: draw([[1, 1]]) }, { id: 's', bone: 'shoe', image: draw([[3, 5], [4, 5]]) },
      { id: 'a', partOf: 'p', bone: 'pelvis', image: draw([[2, 1], [3, 1]]) }, { id: 'b', partOf: 's', bone: 'shoe', image: draw([[2, 4], [2, 5]]) }]
    const checked = motionResultChecks(whole, target, hips, [DARK])
    expect(checked.checks).toEqual({ 빈칸: 0, 중심: 0, 바닥: 0, 디딤: 0, '골반 투영': 0 })
    expect(motionResultChecks(split, target, hips, [DARK])).toEqual(checked)
    expect(motionResultChecks([...split].reverse(), target, hips, [DARK])).toEqual(checked)
  })

  it('옛 자동 그림자 층은 저장된 채로 남고, 합성에서는 빠지며 부위 층의 바닥 행은 유지한다', async () => {
    const lib = await tempLibrary()
    const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '시험', palette: [DARK, RED] })
    const asset = await openAsset(lib, assetId)
    const body = blankImage(64, 64)
    setPixel(body, 32, 30, RED)
    const doc = pixelDocument(64, 64, [DARK, RED], await asset.blobs.put(encodePng(body), 'png'))
    const expected = sha256(encodePng(body))
    const shade = blankImage(64, 64)
    setPixel(shade, 32, 57, DARK)
    const legacy = { kind: 'fx' as const, id: 'fx.그림자', name: 'fx.바꾼 이름', visible: true,
      cels: { f1: { image: await asset.blobs.put(encodePng(shade), 'png'), x: 0, y: 0, z: 0 } } }
    doc.layers.unshift(legacy)
    doc.layers.push(motionRigReference({ id: 'rig', name: '부위', kind: 'rig-part', visible: true, parts: [], shapes: [], frames: { f1: [] },
      skeleton: { body: 'biped', groundY: 57, height: 54, bones: [], ik: {}, tips: {}, rest: null } }))
    const stage = new StageStore<PixelDocument>(asset, '09-motion-test')
    await stage.createDraft(doc, 'human')
    const saved = parsePixelDocument((await stage.readDraft()).document)
    expect(saved.layers.find(l => l.kind === 'rig-part')).toMatchObject({ visible: false, skeleton: { groundY: 57 }, frames: {} })
    expect(saved.layers[0]).toEqual(legacy)
    const hash = async (kinds: typeof BODY_KINDS) => sha256(encodePng(await renderFrame(saved, asset, 'f1', kinds)))
    expect(await hash(PREVIEW_KINDS)).toBe(expected)
    expect(await hash(BODY_KINDS)).toBe(expected)
  })
})

it('중간에 빈 부위와 효과가 있어도 저장한 컷은 미리보기 순서로 그린다', async () => {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '시험', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  const doc = pixelDocument(64, 64, [DARK, RED])
  const pivot = { x: 10, y: 9 }
  const parts = ['hand', 'empty', 'fx', 'arm', 'torso'].map(id => ({
    id, name: id, parent: null, anchor: pivot, pivot, role: id === 'fx' ? 'fx' as const : undefined
  }))
  const part = (id: string, z: number, color: string, ...xs: number[]) => {
    const image = blankImage(2, 1)
    for (const x of xs) setPixel(image, x, 0, color)
    return { partId: id, bone: id, ...pivot, z, image, shapeId: id, swap: {} }
  }
  const places = [part('arm', -3, DARK, 0), part('hand', 1, RED, 0, 1), part('fx', 0, RED, 1), part('torso', -2, DARK, 1)]
  const { raw } = await motionLayerDraft(asset, doc, {
    kind: 'rig-part', id: 'rig', name: '부위', visible: true, shapes: [], frames: {}, parts
  }, new Map([['f1', places]]))
  expect(raw.layers.map(layer => layer.id)).not.toContain('fx.그림자')
  const preview = blankImage(64, 64)
  setPixel(preview, 10, 9, RED)
  setPixel(preview, 11, 9, DARK)
  expect(await renderFrame(raw, asset, 'f1', BODY_KINDS)).toEqual(preview)
})

it('저장한 합성에서 지정 칸만 앞으로 그리고, 가린 층을 숨기거나 옮기면 원래 손을 보인다', async () => {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '시험', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  const doc = pixelDocument(64, 64, [DARK, RED])
  const pivot = { x: 10, y: 9 }
  const parts = ['hand', 'arm'].map(id => ({ id, name: id, parent: null, anchor: pivot, pivot }))
  const part = (id: string, color: string, z: number) => {
    const image = blankImage(2, 1)
    for (const x of [0, 1]) setPixel(image, x, 0, color)
    return { partId: id, bone: id, ...pivot, z, image, shapeId: id, swap: {} }
  }
  const hand = { ...part('hand', RED, -1), overdraw: [{ layerId: 'arm', cells: [pivot] }] }
  const { raw, info } = await motionLayerDraft(asset, doc, {
    kind: 'rig-part', id: 'rig', name: '부위', visible: true, shapes: [], frames: {}, parts
  }, new Map([['f1', [hand, part('arm', DARK, 0)]]]))
  const stage = new StageStore<PixelDocument>(asset, '09-motion-test')
  await stage.createDraft(raw, 'human')
  const saved = parsePixelDocument((await stage.readDraft()).document)
  const read = (image: ReturnType<typeof blankImage>) => [pixelAt(image, 10, 9), pixelAt(image, 11, 9)]
  const composite = async () => read(await renderFrame(saved, asset, 'f1', BODY_KINDS))
  const rawHand = (await motionParts(asset, saved, 'f1', info)).find(p => p.id === 'hand')!
  expect(read(rawHand.image)).toEqual([RED, RED])
  expect(await composite()).toEqual([RED, DARK])
  const arm = saved.layers.find(layer => layer.id === 'arm')
  if (arm?.kind !== 'pixel') throw Error('팔 레이어 없음')
  arm.visible = false
  expect(await composite()).toEqual([RED, RED])
  arm.visible = true
  arm.cels.f1.x += 2
  expect(await composite()).toEqual([RED, RED])
})

it('몸통에 묶인 골반을 찾고 컷마다 가린 층과 그 부위의 색을 보존한다', async () => {
  const lib = await tempLibrary()
  const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '시험', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  const doc = pixelDocument(64, 64, [DARK, RED])
  doc.frames.push({ id: 'f2', durationMs: 100 })
  const part = (id: string, color: string, z: number) => {
    const image = blankImage(2, 1)
    setPixel(image, 1, 0, color)
    return { partId: id, bone: id, x: 10, y: 9, z, image, shapeId: id, swap: {} }
  }
  const pivot = { x: 11, y: 9 }
  const torso = part('torso', DARK, 0)
  const { raw, info } = await motionLayerDraft(asset, doc, {
    kind: 'rig-part', id: 'rig', name: '부위', visible: true, shapes: [], frames: {},
    parts: [{ id: 'torso', name: '몸통', parent: null, anchor: pivot, pivot, bones: ['pelvis'] },
      { id: 'bag', name: '가방', parent: 'torso', anchor: pivot, pivot, role: 'equip' }]
  }, new Map([['f1', [torso, part('bag', RED, 0)]], ['f2', [part('bag', RED, -2), torso]]]))
  const allowed = motionAllowed(doc, new Map([['torso', new Set([DARK])], ['bag', new Set([RED])]]))
  expect(allowed).toEqual({ torso: [DARK], bag: [RED] })
  expect(info.torso.center).toBe(true)
  const first = await motionParts(asset, raw, 'f1', info)
  const second = await motionParts(asset, raw, 'f2', info)
  expect(first.map(p => p.id)).toEqual(['torso', 'bag'])
  expect(second.map(p => p.id)).toEqual(['bag', 'torso'])
  expect(first[0].image).toEqual(second[1].image)
  const result = motionResultChecks(second, { feet: {}, support: [] }, first[0].image, doc.palette)
  expect(result.checks.중심).toBe(0)
  expect(result.hiddenProps).toEqual(['bag'])
})

it('5차 정면 걷기 3번과 7번의 뒷다리가 서로 바뀐다', () => {
  for (const [n, side] of [[3, 'r'], [7, 'l']] as const) {
    const sample = samples.find(s => s.name === 'front/walk/' + n)!
    const rear = depthShade(fit, posedModel(fit, sample.pose, 'none'))
    expect([...rear].filter(id => id.startsWith('foot_'))).toEqual(['foot_' + side])
    const legs = blankImage(2, 1)
    for (const x of [0, 1]) setPixel(legs, x, 0, RED)
    const darkRed = '#853919'
    applyDepthShade(legs, rear, ['leg_l_up', 'leg_r_up'], new Map(), [], () => [darkRed, RED])
    expect([pixelAt(legs, 0, 0), pixelAt(legs, 1, 0)]).toEqual(side === 'r' ? [RED, darkRed] : [darkRed, RED])
  }
})
