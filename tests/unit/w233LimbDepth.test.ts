import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { blankImage, decodePng, encodePng, paste, setPixel } from '../../src/core/png'
import type { DirectJob } from '../../src/core/stages/directDraw'
import { correctLimbDepth, limbDepthFailed } from '../../src/core/stages/directPartLayers'
import { limbMaterialMaps, limbMaterialReferences } from '../../src/core/stages/limbMaterials'
import { limbDepthPairs, limbPairName } from '../../src/core/stages/poseSheet'
import { posedModel } from '../../src/shared/mannequinModel'
import { previewFit } from '../../src/shared/mannequinMotion'

function depth(template: 'humanoid' | 'quadruped', azimuth: number) {
  const fit = previewFit({ template, templateVersion: template === 'humanoid' ? 2 : 1 }, { azimuth, elevation: 0 })
  return limbDepthPairs(fit, posedModel(fit))
}

it('reverses matched arms and legs when looking from the other side', () => {
  const right = depth('humanoid', 270)
  const left = depth('humanoid', 90)
  expect(right).toEqual(expect.arrayContaining([
    expect.objectContaining({ near: 'foot_r', far: 'foot_l', leg: true }),
    expect.objectContaining({ near: 'hand_r', far: 'hand_l', leg: false })
  ]))
  expect(left.map(({ near, far }) => [far, near]).sort()).toEqual(right.map(({ near, far }) => [near, far]).sort())
})

it('compares the four legs of a quadruped in their own foreleg and hindleg pairs', () => {
  const pairs = depth('quadruped', 270)
  expect(new Set(pairs.map(({ chain }) => chain)).size).toBe(2)
  expect(new Set(pairs.flatMap(({ near, far }) => [near.slice(0, 4), far.slice(0, 4)]))).toEqual(new Set(['fl_l', 'fl_r', 'hl_l', 'hl_r']))
  expect(pairs.every(({ near, far, leg }) => leg && near.slice(0, 2) === far.slice(0, 2))).toBe(true)
})

it('names the pairs of a body with more than one pair of legs, front to back, and leaves a person unnamed', () => {
  const standing = (template: 'humanoid' | 'quadruped') => posedModel(previewFit({ template, templateVersion: template === 'humanoid' ? 2 : 1 }, { azimuth: 270, elevation: 0 }), {})
  const person = standing('humanoid')
  expect(['leg_r_up', 'arm_r_up'].map((id) => limbPairName(person, id))).toEqual([undefined, undefined])
  const animal = standing('quadruped')
  expect(['fl_r_up', 'fl_l_up', 'hl_r_thigh'].map((id) => limbPairName(animal, id))).toEqual(['앞쪽 두 다리', '앞쪽 두 다리', '뒤쪽 두 다리'])
  // A third pair between them, and a wing.
  const { template } = animal
  const extra = (id: string, side: 'l' | 'r') => ({ ...template.parts.find((part) => part.id === 'fl_l_up')!, id, side })
  const beast = { ...animal, template: { ...template, contacts: [...template.contacts, 'ml_l', 'ml_r'],
    parts: [...template.parts, extra('ml_l', 'l'), extra('ml_r', 'r'), extra('wing_l', 'l'), extra('wing_r', 'r')],
    chainKinds: [{ kind: 'wing' as const, name: 'wing_r', parts: ['wing_r'], web: [] }] },
    world: new Map([...animal.world, ['ml_l', animal.world.get('spine')!], ['ml_r', animal.world.get('spine')!]]) }
  expect(['fl_r_up', 'ml_r', 'hl_r_thigh', 'wing_r'].map((id) => limbPairName(beast, id))).toEqual(['앞쪽 두 다리', '앞에서 2번째 두 다리', '뒤쪽 두 다리', '두 날개'])
})

it.each([0, 180])('omits side shading for straight front or back (%i°)', (azimuth) => {
  expect(depth('humanoid', azimuth)).toEqual([])
  expect(depth('quadruped', azimuth)).toEqual([])
})

it('copies reference boot colors after the swap and skips occluded scraps', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'aixel-limb-depth-'))
  const out = join(folder, 'out')
  try {
    await mkdir(join(out, 'layers'), { recursive: true })
    const newImage = () => blankImage(8, 8)
    const rect = (x: number, width: number, height: number, shade: string) => {
      const image = newImage()
      for (let row = 0; row < height; row++) for (let col = x; col < x + width; col++) setPixel(image, col, row, shade)
      return image
    }
    const near = rect(0, 2, 5, '#313b61')
    const far = rect(3, 2, 5, '#ed995a')
    const cloth = rect(4, 1, 5, '#424242')
    const compose = (a: typeof near, b: typeof far) => {
      const flat = newImage()
      for (const layer of [b, a, cloth]) paste(flat, layer, 0, 0)
      return flat
    }
    const fixed = new Map<string, Buffer>()
    for (const [number, distant] of [[1, rect(3, 3, 5, '#ed995a')], [2, far]] as const) {
      for (const [name, image] of [['1-far', distant], ['2-near', near], ['10-cloth', cloth]] as const) {
        const file = `layers/${number}-${name}.png`
        await writeFile(join(out, file), encodePng(image))
        if (number === 2 || name === '10-cloth') fixed.set(file, encodePng(image))
      }
      const file = `cut-${number}.png`
      await writeFile(join(out, file), encodePng(compose(near, distant)))
      if (number === 2) fixed.set(file, encodePng(compose(near, distant)))
    }
    await writeFile(join(out, 'hands.json'), '{}')
    fixed.set('hands.json', Buffer.from('{}'))
    const edges = { left: 0, right: 7, top: 0, bottom: 7 }
    const depthPairs = [{ near: 'near', far: 'far', leg: true, boot: true, chain: 'near' }]
    const ramps = [['#313b61', '#708ebc'], ['#a54b24', '#ed995a']]
    const palette = ['#070707', '#424242', ...ramps.flat()]
    const limbReferences = limbMaterialReferences([
      { id: 'near', image: rect(0, 2, 5, '#ed995a'), swapped: true },
      { id: 'far', image: rect(3, 3, 5, '#313b61'), swapped: true }
    ], depthPairs, palette, ramps)
    const job: DirectJob = { base: newImage(), head: null, palette, limbReferences, poseZoom: 2,
      cuts: [1, 2].map((number) => ({ number, cutId: String(number), area: { aim: edges, limit: edges, headTop: null },
        depthPairs })) }
    const reports = await correctLimbDepth(folder, job)
    expect(reports).toEqual([expect.objectContaining({ number: 1, changed: true, boot: { near: '#ed995a', far: '#313b61', step: 1 } })])
    expect(reports.some(limbDepthFailed)).toBe(false)
    const bright = rect(0, 2, 5, '#ed995a')
    const dim = rect(3, 3, 5, '#313b61')
    for (const [file, expected] of [['layers/1-1-far.png', dim], ['layers/1-2-near.png', bright], ['cut-1.png', compose(bright, dim)]] as const) {
      expect(decodePng(await readFile(join(out, file)))).toEqual(expected)
    }
    for (const [file, bytes] of fixed) expect(await readFile(join(out, file))).toEqual(bytes)
    expect(await correctLimbDepth(folder, job)).toEqual([expect.objectContaining({ number: 1, changed: false })])
  } finally { await rm(folder, { recursive: true, force: true }) }
})


it('leaves the near boot alone, limits the far change to fill and highlights, and flags unsupported colors', () => {
  const [edge, shadow, fill, streak, unknown] = ['#140a08', '#492014', '#8a3f22', '#cc7446', '#c198ef']
  const image = blankImage(6, 1)
  const pixels = [edge, shadow, fill, fill, fill, streak]
  pixels.forEach((color, x) => setPixel(image, x, 0, color))
  const [reference] = limbMaterialReferences([{ id: 'a', image }, { id: 'b', image }], [
    { near: 'a', far: 'b', chain: 'a', leg: true, boot: true }
  ], [edge, shadow, fill, streak, unknown], [[shadow, fill, streak]])
  const near = new Map([[edge, 2], [shadow, 2], [fill, 8], [streak, 2]])
  const far = new Map([[edge, 2], [shadow, 8], [fill, 2], [streak, 2], [unknown, 1]])
  const result = limbMaterialMaps(reference, near, far)
  expect(result).toEqual({ light: {}, dark: { [fill]: shadow, [streak]: shadow }, unsupported: [unknown], unmatched: [],
    boot: { near: fill, far: shadow, step: 1 } })
  const issue = { ...result, near: 'a', far: 'b', label: '발', number: 1, changed: true }
  expect(limbDepthFailed(issue)).toBe(true)
  expect(limbDepthFailed({ ...issue, unsupported: [], boot: { near: fill, far: fill, step: 0 } })).toBe(true)
  expect(limbDepthFailed({ ...issue, unsupported: [] })).toBe(false)
})
