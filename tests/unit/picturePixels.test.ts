import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseRegionAnswer } from '../../src/main/picturePixels'
import { parseStyleFeatures } from '../../src/core/stages/stylePrompts'
import { picturePixelsExample, type PictureRegion } from '../../src/shared/picturePixels'
import { expect, it } from 'vitest'
import { resultChecks } from '../../src/core/stages/plannedMotion'
import { blankImage, encodePng, pixelAt } from '../../src/core/png'
import { mergePictureEdit, parsePictureRegions, processPicture } from '../../src/core/stages/picturePixels'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

it('keeps only registered recolors inside opaque face or hand cells', () => {
  const draft = blankImage(6, 1)
  for (let i = 0; i < 5; i++) draft.data[4 * i + 3] = 255
  const edit = blankImage(6, 1)
  edit.data.fill(255)
  edit.data[7] = 0
  edit.data[11] = 125
  edit.data[12] = 1
  const { image, changed, reverted } = mergePictureEdit(draft, edit, [0, 1, 2, 3, 5], ['#000000', '#ffffff'])
  expect([changed, reverted]).toEqual([1, 5])
  expect(pixelAt(image, 0, 0)).toBe('#ffffff')
  expect(image.data.slice(4)).toEqual(draft.data.slice(4))
  expect(pixelAt(draft, 0, 0)).toBe('#000000')
})

it('rejects invalid boxes and unrecognized parts', () => {
  const face = { id: 'a', part: 'face', box: { x: 0.1, y: 0, width: 0.2, height: 0.3 } }
  expect(parsePictureRegions([face, null, { ...face, part: 'coat' }, { ...face, box: { ...face.box, width: 1 } }])).toEqual([face])
})

it.each([false, true])('손질할 부위를 찾지 못해도 캐릭터의 불투명한 모든 칸을 보낸다 (손질 실패: %s)', async (fail) => {
  const folder = await mkdtemp(join(tmpdir(), 'picture-character-'))
  try {
    const picture = blankImage(64, 64)
    for (let y = 8; y < 56; y++) {
      for (let x = 20; x < 44; x++) picture.data.set([34, 51, 68, 255], 4 * (y * 64 + x))
    }
    const path = join(folder, 'picture.png')
    await writeFile(path, encodePng(picture))
    const input = {
      ...picturePixelsExample.input, kind: 'character' as const, columns: 1, loop: false,
      source: { path, hash: 'picture' }, palette: { colors: ['#223344', '#ffffff'] },
      cuts: [{ cell: 1, cutId: '1', grounded: false, poseText: '' }]
    }
    const services = { folder, resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON!, picture: async () => path }
    let request: { allowed: number[]; opaque: number[] } | undefined
    const { cuts: [cut] } = await processPicture(input, services, new AbortController().signal, {
      locate: async () => new Map(),
      edit: async (_, draft, _palette, _images, allowed) => {
        const opaque = Array.from({ length: draft.width * draft.height }, (_, i) => i)
          .filter((i) => draft.data[4 * i + 3] === 255)
        request = { allowed, opaque }
        if (fail) throw new Error('도구 응답 없음')
        const edited = { ...draft, data: draft.data.slice() }
        edited.data.set([255, 255, 255, 255], 4 * opaque[0])
        edited.data.set([1, 2, 3, 255], 4 * opaque[1])
        edited.data[4 * opaque[2] + 3] = 0
        edited.data.set([255, 255, 255, 255], 0)
        return edited
      }
    })
    expect(request?.opaque.length).toBeGreaterThan(0)
    expect(request?.allowed).toEqual(request?.opaque)
    expect(cut.warnings.join()).not.toContain('손질할 얼굴·손')
    if (fail) {
      expect(cut.result).toBe(cut.draft)
      expect(cut.warnings).toContain('AI 손질을 받지 못해 앱 초안을 남겼습니다. 도구 응답 없음')
      const actions = {
        locate: async () => { throw new Error('부위 찾기 실패') },
        edit: async () => { throw new Error('손질을 시작하면 안 됩니다.') }
      }
      const signal = new AbortController().signal
      await expect(processPicture(input, services, signal, actions)).rejects.toThrow('부위 찾기 실패')
      await expect(processPicture(input, {
        ...services, picture: async () => { throw new Error('큰 그림 실패') }
      }, signal, actions)).rejects.toThrow('큰 그림 실패')
    } else {
      expect(cut).toMatchObject({ changed: 1, reverted: 3 })
    }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('keeps the original color sample distinct from the whole feature', () => {
  const size = { width: 80, height: 60 }
  const feature = { name: '소매', note: '', box: { x: 5, y: 10, width: 30, height: 15 } }
  const sample = { x: 15, y: 12, width: 2, height: 2, erase: [{ x: 15, y: 12, width: 1, height: 1 }] }
  expect(parseStyleFeatures([{ ...feature, sample }], size)[0]).toMatchObject({ ...feature, sample })
  expect(() => parseStyleFeatures([{ ...feature, sample: { ...sample, x: 79 } }], size)).toThrow('위치')
})

it('passes neighboring drafts in loop order and skips unlocated cuts', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'picture-pixels-'))
  try {
    const sheet = blankImage(192, 64)
    for (let cell = 0; cell < 3; cell++) {
      for (let y = 8; y < 56; y++) {
        for (let x = 20; x < 44; x++) sheet.data[4 * (y * 192 + cell * 64 + x) + 3] = 255
      }
    }
    const path = join(folder, 'sheet.png')
    await writeFile(path, encodePng(sheet))
    const input = {
      ...picturePixelsExample.input, columns: 3, source: { path, hash: 'sheet' },
      cuts: [3, 1, 2].map((cell) => ({ cell, cutId: String(cell), grounded: false, poseText: '' }))
    }
    const services = { folder, resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON!, picture: async () => path }
    const region: PictureRegion = { part: 'hand', id: 'a', outline: [[.4, .3], [.6, .3], [.6, .5], [.4, .5]], box: { x: .35, y: .2, width: .3, height: .4 } }
    const controller = new AbortController()
    const result = await processPicture(input, services, controller.signal, {
      locate: async () => new Map([['3', [region]]]),
      edit: async (cut, image, _, images, allowed) => {
        expect(cut.cutId).toBe('3')
        expect(images).toEqual([path, join(folder, 'draft-2.png'), join(folder, 'draft-1.png')])
        expect(allowed).toContain(22 * 64 + 32)
        const changed = { ...image, data: image.data.slice() }
        // One hand pixel and two other opaque pixels inside the same box (sleeve, grip).
        for (const y of [16, 22, 35]) changed.data.set([236, 203, 170, 255], 4 * (y * 64 + 32))
        return changed
      }
    })
    expect(result.cuts[0]).toMatchObject({ changed: 1, reverted: 2 })
    expect(result.cuts.map((c) => c.cell)).toEqual([3, 1, 2])
    expect(result.cuts[0].result).toBe(join(folder, 'result-3.png'))
    expect(result.cuts[1].result).toBe(result.cuts[1].draft)
    expect(result.cuts[1].warnings.join()).toContain('얼굴·손')
    const partial = await processPicture(input, services, controller.signal, {
      locate: async () => new Map(input.cuts.map(({ cutId }) => [cutId, [region]])),
      edit: async (cut, image) => {
        if (cut.cell === 1) throw new Error('시간 초과')
        return image
      }
    })
    expect(partial.cuts.map((cut) => cut.drawn)).toEqual([true, false, true])
    expect(partial.cuts[1].result).toBeUndefined()
    expect(partial.cuts[1].draft).toBeDefined()
    expect(partial.cuts[1].warnings.join()).toContain('시간 초과')
    expect(partial.cuts[2].result).toBe(join(folder, 'result-2.png'))
    await expect(processPicture(input, services, controller.signal, {
      locate: async () => new Map(input.cuts.map(({ cutId }) => [cutId, [region]])),
      edit: async () => { throw new Error('시간 초과') }
    })).rejects.toThrow('시간 초과')
    const editing = new AbortController()
    await expect(processPicture(input, services, editing.signal, {
      locate: async () => new Map([['3', [region]]]),
      edit: async () => { editing.abort(new Error('cancel')); throw new Error('timeout') }
    })).rejects.toThrow('cancel')
    await expect(processPicture(input, services, controller.signal, {
      locate: async () => { controller.abort(new Error('stop')); return new Map() },
      edit: async () => { throw new Error('unexpected edit') }
    })).rejects.toThrow('stop')
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('distinguishes an empty region response from malformed JSON or invalid cuts and regions', () => {
  const parse = (text: string) => parseRegionAnswer(text, [{ cutId: 'a' }])
  expect(parse('[]').size).toBe(0)
  expect(parse('[{"cutId":"a","regions":[]}]').get('a')).toEqual([])
  for (const text of ['malformed', '{}', '[{}]', '[{"cutId":"b","regions":[{"id":"hand","part":"hand","box":{"x":0,"y":0,"width":0.1,"height":0.1}}]}]', '[{"cutId":"a","regions":[{}]}]']) {
    expect(() => parse(text)).toThrow(/JSON|부위/)
  }
})

it('5컷 시트에서 남는 여섯째 칸을 AI가 비워 답해도 나머지 컷을 받는다', () => {
  const cuts = ['c1', 'c2', 'c3', 'c4', 'c5'].map((cutId) => ({ cutId }))
  const hand = { id: 'hand', part: 'hand', box: { x: 0, y: 0, width: 0.1, height: 0.1 } }
  const answer = [...cuts.map(({ cutId }) => ({ cutId, regions: [hand] })), { cutId: 'c6', regions: [] }]
  const regions = parseRegionAnswer(JSON.stringify(answer), cuts)
  expect([...regions.keys()]).toEqual(cuts.map(({ cutId }) => cutId))
  expect(regions.get('c5')).toHaveLength(1)
})

it('빈 컷을 채울 때 발보다 아래로 내려온 꼬리를 바닥에 맞추지 않는다', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'picture-feet-'))
  try {
    const sheet = blankImage(64, 64)
    for (let y = 8; y <= 55; y++) {
      for (let x = 20; x < 44; x++) sheet.data[4 * (y * 64 + x) + 3] = 255
    }
    for (let y = 56; y <= 58; y++) sheet.data[4 * (y * 64 + 43) + 3] = 255
    const path = join(folder, 'sheet.png')
    await writeFile(path, encodePng(sheet))
    const foot: PictureRegion = { part: 'foot', id: 'foot', box: { x: 20 / 64, y: 50 / 64, width: 12 / 64, height: 6 / 64 } }
    const input = {
      ...picturePixelsExample.input, columns: 1, groundY: 60, source: { path, hash: 'sheet' }, editCuts: ['a'],
      cuts: [{ cell: 1, cutId: 'a', grounded: true, poseText: '', regions: [foot] }]
    }
    const services = { folder, resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON!, picture: async () => path }
    const result = await processPicture(input, services, new AbortController().signal, {
      locate: async () => { throw new Error('저장한 부위를 써야 합니다.') }, edit: async (_, image) => image
    })
    expect(result.cuts[0]).toMatchObject({ footY: 60, belowFloor: 3, clipped: 0 })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it.each([
  { name: 'reports a missing unlisted accent as a notice only', left: [31, 32], right: [], rows: [28, 29, 30] },
  { name: 'does not use the right eye to satisfy the missing left eye', left: [30, 31], right: [33, 34], rows: [28, 29] }
])('$name', async ({ left, right, rows }) => {
  const folder = await mkdtemp(join(tmpdir(), 'picture-accent-'))
  try {
    const ink = [34, 51, 68, 255]
    const white = [255, 255, 255, 255]
    const reference = blankImage(64, 64)
    for (let y = 8; y < 56; y++) {
      for (let x = 20; x < 44; x++) reference.data.set(ink, 4 * (y * 64 + x))
    }
    for (const y of rows) {
      for (const x of [...left, ...right]) reference.data.set(white, 4 * (y * 64 + x))
    }
    const source = join(folder, 'reference.png')
    await writeFile(source, encodePng(reference))
    const region: PictureRegion = { part: 'face', id: 'face', box: { x: .4, y: .4, width: .2, height: .2 }, outline: [[.4, .4], [.6, .4], [.6, .6], [.4, .6]] }
    const input = {
      ...picturePixelsExample.input, columns: 1, source: { path: source, hash: 'reference' },
      palette: { colors: ['#223344', '#ffffff'] },
      cuts: [{ cell: 1, cutId: '1', grounded: false, poseText: '', regions: [region] }]
    }
    const run = (remove: boolean) => processPicture(input,
      { folder, resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON!, picture: async () => source },
      new AbortController().signal, {
        locate: async () => new Map(),
        edit: async (_cut, image, _colors, _images, allowed, differences) => {
          expect(differences).toEqual([])
          expect(allowed).toContain(28 * 64 + 31)
          const edited = { ...image, data: image.data.slice() }
          if (remove) {
            for (const y of rows) {
              for (const x of left) edited.data.set(ink, 4 * (y * 64 + x))
            }
          }
          return edited
        }
      })
    const warnings = (result: Awaited<ReturnType<typeof run>>) => resultChecks(result.cuts[0])
      .filter(({ text }) => text.includes('작은 특징'))
    expect(warnings(await run(false))).toEqual([])
    expect(warnings(await run(true))).toEqual([expect.objectContaining({ level: 'note' })])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

it('옆 컷과 이어진 컷은 잘린 수 대신 까닭을 막힘으로 알린다', () => {
  const cut = { cutId: 'c1', cell: 1, drawn: false, clipped: 12, touches: true, sizeOff: false, changed: 0, reverted: 0, warnings: [] }
  expect(resultChecks({ ...cut, joined: true }).map(({ level, text }) => [level, text.split(' · ')[0]]))
    .toEqual([['block', '누락'], ['block', '옆 컷과 그림이 이어져 나누지 못함'], ['note', '칸 경계 닿음']])
  expect(resultChecks(cut).map(({ text }) => text)).toContain('잘림 12칸')
})

it('넘친 컷은 몇 칸인지와 할 수 있는 일을 말하고, 옆으로만 넘치면 넓힐 값을 준다', () => {
  const cut = { cutId: 'c1', cell: 1, drawn: true, clipped: 141, touches: false, sizeOff: false, changed: 0, reverted: 0, warnings: [] }
  const wide = '잘림 · 캔버스보다 가로 6칸 넘침 · 「캔버스 넓히기」를 누르거나 이 컷을 다시 그려 주세요'
  expect(resultChecks({ ...cut, over: [6, 0] }, 10)).toEqual([{ cutId: 'c1', level: 'block', text: wide, wide: 10 }])
  expect(resultChecks({ ...cut, over: [6, 15] }, 10)).toEqual([{ cutId: 'c1', level: 'block',
    text: '잘림 · 캔버스보다 가로 6칸, 세로 15칸 넘침 · 무기나 몸이 캔버스 안에 들어오게 다시 그려 주세요' }])
  expect(resultChecks({ ...cut, clipped: 0, pulled: -4 }, 4)).toEqual([{ cutId: 'c1', level: 'note', text: '캔버스에 맞추려고 옆으로 4칸 옮김 · 재생하면 몸이 밀려 보임', wide: 4 }])
  expect(resultChecks({ ...cut, clipped: 0, pulled: 2 }, 2)).toEqual([])
})
