import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { blankImage, decodePng, encodePng, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { processPicture } from '../../src/core/stages/picturePixels'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { createCharacter, DESIGN } from '../../src/core/stages/character'
import { pinnedMotionFeatures } from '../../src/core/stages/designRedraw'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { parseRegionAnswer, pixelizationPrompt } from '../../src/main/picturePixels'
import { picturePixelsExample, type PicturePixelsInput } from '../../src/shared/picturePixels'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const box = (x: number, y: number, width: number, height: number) => ({ x: x / 64, y: y / 64, width: width / 64, height: height / 64 })
const rect = (x: number, y: number, w: number, h: number) => [[x, y], [x+w, y], [x+w, y+h], [x, y+h]].map((p) => p.map((n) => n / 64))
const feature = (name: string, sample: ReturnType<typeof box>, outline: number[][], mode = 'tone') =>
  ({ id: name, part: 'feature', name, visibility: 'visible', sample, outline, mode })
const dot = feature('한 점', box(20, 9, 1, 1), rect(32, 16, 1, 1), 'detail')
const coat = feature('겉옷', box(21, 20, 2, 2), rect(24, 24, 12, 8))
const shoe = feature('신발', box(22, 50, 2, 2), rect(24, 51, 12, 4))
const point = 16 * 64 + 32
const colors = ['#000000', '#ffffff', '#7c3412', '#aa5124', '#264380', '#37569d']

async function render(regions: unknown[], { fix, paint, features }: {
  fix?: boolean
  paint?: (sheet: Rgba) => void
  features?: PicturePixelsInput['features']
} = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'motion-features-'))
  try {
    const source = blankImage(64, 64)
    const sheet = blankImage(64, 64)
    for (let y = 8; y < 56; y++) for (let x = 20; x < 44; x++) {
      setPixel(source, x, y, y >= 50 ? colors[0] : colors[2 + (y % 2)])
      setPixel(sheet, x, y, y >= 50 || x === 20 ? colors[0] : colors[4 + (y % 2)])
    }
    setPixel(source, 20, 9, colors[1])
    paint?.(sheet)
    const path = join(folder, 'source.png')
    const picture = join(folder, 'picture.png')
    await writeFile(path, encodePng(source))
    await writeFile(picture, encodePng(sheet))
    const cuts = [{ cutId: 'a', cell: 1, poseText: '눈 감고 돌아서기', grounded: true }]
    const input = { ...picturePixelsExample.input, features, aiReference: { path, scale: 1 }, source: { path, hash: 'base' }, palette: { colors }, groundY: 55, columns: 1, cuts }
    const services = { folder, resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON!, picture: async () => picture }
    const parts = [{ id: 'face', part: 'face', box: box(26, 12, 12, 8), outline: rect(27, 13, 10, 6) },
      { id: 'foot', part: 'foot', box: box(23, 50, 14, 6) }]
    let allowed: number[] = []
    let differences: unknown = null
    const result = await processPicture(input, services, new AbortController().signal, {
      locate: async () => parseRegionAnswer(JSON.stringify([{ cutId: 'a', regions: [...parts, ...regions] }]), cuts),
      edit: async (_, draft, _palette, _images, cells, missing) => {
        allowed = cells
        differences = missing
        const edit = { ...draft, data: draft.data.slice() }
        if (fix) setPixel(edit, 32, 16, colors[1])
        return edit
      }
    })
    const cut = result.cuts[0]
    return { cut, allowed, differences, image: decodePng(await readFile(cut.result!)), sheet }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

it('기록이 없는 한 점도 P1에 전달하고 손질 뒤에도 없으면 검사 글에 남긴다', async () => {
  const missing = await render([dot])
  expect(missing.differences).toMatchObject([{ name: dot.name, colors: [colors[1]], cells: expect.arrayContaining([point]) }])
  expect(missing.cut.warnings.join()).toContain(dot.name)
  const fixed = await render([dot], { fix: true })
  expect(fixed.cut.changed).toBe(1)
  expect(fixed.cut.warnings.join()).not.toContain(dot.name)
})

it('등록된 다른 색으로 그린 옷 안쪽만 밝기 순서대로 맞추고 검은 신발·외곽선·투명도를 보존한다', async () => {
  const { image, sheet, cut } = await render([coat, shoe])
  for (let y = 24; y < 32; y++) for (let x = 24; x < 36; x++) setPixel(sheet, x, y, colors[2 + (y % 2)])
  expect(image.data).toEqual(sheet.data)
  expect(pixelAt(image, 28, 54)).toBe(colors[0])
  expect(cut.warnings).toEqual([])
})

it('감은 눈과 돌아서서 가려진 특징은 복원하지 않고 불확실한 특징만 알린다', async () => {
  const { cut, differences, image, sheet } = await render(['눈빛', '앞 장식', '소매'].map((name, i) =>
    ({ name, id: name, part: 'feature', visibility: i === 2 ? 'uncertain' : 'hidden' })))
  expect(image.data).toEqual(sheet.data)
  expect(differences).toEqual([])
  expect(cut.warnings.join()).toContain('소매')
  expect(cut.warnings.join()).not.toMatch(/눈빛|앞 장식/)
})

it('특징 대응은 손질 허용 칸과 접지를 바꾸지 않는다', async () => {
  const plain = await render([])
  expect(plain.cut.warnings.join()).toContain('대조할 특징')
  const withFeatures = await render([dot, shoe])
  expect(withFeatures.allowed).toContain(point)
  expect(withFeatures.allowed).toEqual(plain.allowed)
  expect(withFeatures.cut.footY).toBe(55)
  expect(withFeatures.cut.y).toEqual(plain.cut.y)
})

it('섞인 표본이나 중복 대응은 칠하지 않는다', async () => {
  const { image, sheet, cut } = await render([coat, { ...coat, id: 'other' }, { ...shoe, sample: box(20, 9, 2, 2) }])
  expect(image.data).toEqual(sheet.data)
  expect(cut.warnings.join()).toContain(coat.name)
  expect(cut.warnings.join()).toContain(shoe.name)
})

it.each([[colors[0], 2], [colors[4], 1]] as const)('재질로 잘못 짚은 내부 선(%s)은 불투명해도 칠하지 않는다', async (line, width) => {
  const { image, sheet, cut } = await render([{ ...coat, outline: rect(30, 24, width, 8) }], {
    paint: (image) => {
      for (let y = 23; y < 33; y++) {
        for (let x = 29; x <= 30 + width; x++) setPixel(image, x, y, x >= 30 && x < 30 + width ? line : colors[5])
      }
    }
  })
  expect(pixelAt(image, 30, 28)).toBe(line)
  expect(image.data).toEqual(sheet.data)
  expect(cut.warnings.join()).toContain(`미확인 · ${coat.name}`)
})

it('가림 응답과 보임 응답이 겹치는 ID만 보류한다', async () => {
  const hidden = { id: coat.id, name: coat.name, part: 'feature', visibility: 'hidden' }
  const { image, sheet, cut, differences } = await render([hidden, coat, dot])
  expect(pixelAt(image, 30, 28)).toBe(pixelAt(sheet, 30, 28))
  expect(cut.warnings.join()).toContain(`미확인 · ${coat.name}`)
  expect(differences).toMatchObject([{ name: dot.name, cells: [point] }])
})

it('일부 등록 특징만 가림으로 응답하면 빠진 ID는 P1과 컷 검사에 미확인으로 남긴다', async () => {
  const features = [coat, shoe].map(({ id, name }) => ({ id, name, note: '' }))
  const { cut, differences } = await render([{ ...features[0], part: 'feature', visibility: 'hidden' }], { features })
  expect(differences).toMatchObject([{ name: shoe.name, status: 'unverified', cells: [] }])
  expect(cut.warnings.join()).toContain(`미확인 · ${shoe.name}`)
  expect(cut.warnings.join()).not.toContain(coat.name)
})

it('빠진 점과 같은 색이 주변에 있어도 여러 칸에 걸친 대응은 미확인으로 남긴다', async () => {
  const { cut, differences, image, sheet } = await render([{ ...dot, outline: rect(31, 15, 3, 3) }], {
    paint: (image) => setPixel(image, 31, 15, colors[1])
  })
  expect(differences).toMatchObject([{ name: dot.name, status: 'unverified', cells: [] }])
  expect(cut.warnings.join()).toContain(`미확인 · ${dot.name}`)
  expect(image.data).toEqual(sheet.data)
})

it('고정한 디자인 판과 후보가 일치할 때만 특징 글을 쓰고 시안 표본은 가져오지 않는다', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'motion-reference-'))
  try {
    registerBuiltinMethods()
    const library = await createLibrary(join(folder, 'lib'), 'motion')
    const { asset } = await createCharacter(library.root, { name: '시험', request: '서 있는 사람', gameId: null })
    const stage = new StageStore<PixelDocument>(asset, DESIGN)
    const candidateId = 'picked'
    await stage.createDraft(pixelDocument(64, 64, colors), 'human', { inputs: [], startedFrom: null, candidateId })
    const version = await stage.commitVersion('human')
    const inputs = [versionRef(asset, version)]
    const text = { id: 'a', name: '겉옷', note: '두 가지 명암' }
    const received = { runId: 'selected', result: { hash: 'pixel' } }
    const candidates = { [candidateId]: { features: [{ ...text, box: coat.sample, sample: coat.sample }], pixelization: { received } } }
    async function save(n: number, id: string, hash = 'pixel') {
      const versions = { [n]: { candidateId: id, runId: received.runId, fitted: { hash } } }
      await writeFile(join(asset.dir, 'design-redraw.json'), JSON.stringify({ schemaVersion: 1, candidates, versions }))
    }
    expect(await pinnedMotionFeatures(asset, inputs)).toEqual([])
    await save(version.version + 1, candidateId)
    expect(await pinnedMotionFeatures(asset, inputs)).toEqual([])
    await save(version.version, 'other')
    expect(await pinnedMotionFeatures(asset, inputs)).toEqual([])
    await save(version.version, candidateId, 'other')
    expect(await pinnedMotionFeatures(asset, inputs)).toEqual([])
    await save(version.version, candidateId)
    expect(await pinnedMotionFeatures(asset, [{ ...inputs[0], hash: 'stale' }, ...inputs])).toEqual([])
    const features = await pinnedMotionFeatures(asset, inputs)
    expect(features).toEqual([text])
    const { prompt } = await pixelizationPrompt(process.cwd(), { width: 64, height: 64, characterHeight: 48 }, colors, undefined, features, true)
    expect(prompt).toContain(text.note)
    expect(prompt).toContain('differences')
    expect(prompt).not.toContain('시안')
    candidates[candidateId].features[0].note = '확정한 뒤 바꾼 설명'
    Object.assign(candidates[candidateId], { pixelization: { previous: received, received: null } })
    await save(version.version, candidateId)
    expect(await pinnedMotionFeatures(asset, inputs)).toEqual([])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('표본과 윤곽은 확정본과 각 컷의 범위 안에서만 받는다', () => {
  for (const bad of [{ ...dot, sample: box(64, 0, 1, 1) }, { ...coat, outline: rect(63, 1, 3, 3) }, { ...dot, visibility: null }]) {
    expect(() => parseRegionAnswer(JSON.stringify([{ cutId: 'a', regions: [bad] }]), [{ cutId: 'a' }])).toThrow('영역')
  }
})

it.each(['absent', 'covered'] as const)('얼굴 설정 %s에서는 눈을 손질하라는 글을 빼고 설정을 전달한다', async (face) => {
  const size = { width: 64, height: 64, characterHeight: 48 }
  for (const { target, motion } of [
    { target: size, motion: false },
    { target: { width: size.width, height: size.height, kind: 'character' as const }, motion: false },
    { target: size, motion: true }
  ]) {
    const range = 'kind' in target ? 'face' : 'full'
    const { prompt } = await pixelizationPrompt(process.cwd(), target, colors, undefined, [], motion, { range, face })
    expect(prompt).toContain(face === 'covered'
      ? '눈, 코, 입을 드러내지 않습니다.'
      : '눈, 코, 입과 얼굴 무늬를 그리지 않습니다.')
    expect(prompt).not.toMatch(/시안에서 보이는 눈은|시선과 표정이 읽히면/)
  }
})
