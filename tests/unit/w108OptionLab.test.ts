import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLibrary, libraryPaths, openLibrary, withLibraryScope, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createPalette } from '../../src/core/palette'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { createCharacter } from '../../src/core/stages/character'
import { characterPictureInput } from '../../src/core/stages/picturePixels'
import { prepareDesignRun, prepareStageRun } from '../../src/core/stages/runs'
import { createStyleDraft, publishStyleDraft, putStyleImages } from '../../src/core/styles'
import { labPixels, labRequests } from '../../src/main/optionLab'
import { requestOptions, shownOptions } from '../../src/renderer/lab/labOptions'
import { labSentences, type LabPixelSettings, type LabRequestSettings } from '../../src/shared/optionLab'
import type { StyleRef } from '../../src/shared/styles'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const scope = vi.hoisted(() => ({ last: (): string | null => null }))
vi.mock('../../src/shared/bodyPlan', async (original) => {
  const module = await original<typeof import('../../src/shared/bodyPlan')>()
  return { ...module, setBodyPlanScope: (get: () => string | null) => { scope.last = get; module.setBodyPlanScope(get) } }
})

registerBuiltinMethods()
const options = { resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON, agyDraw: true }
const words = '붉은 망토를 두른 기사'
let temp: string
let lib: Library
let styleRef: StyleRef
const now: LabRequestSettings = {
  gameId: 'game', camera: 'profile', pose: 't', range: 'full', face: 'visible', view: 'front', mannequinReference: false,
  styleRef: null, palette: 'profile', goal: 'move', count: 3, tool: 'codex'
}

async function files(dir: string): Promise<Record<string, string>> {
  const names = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
  return Object.fromEntries(await Promise.all(names.map(async ({ parentPath, name }) => {
    const path = join(parentPath, name)
    return [path, (await readFile(path)).toString('base64')] as const
  })))
}

beforeEach(async () => {
  temp = await realpath(await mkdtemp(join(tmpdir(), 'aixel-w108-')))
  lib = await createLibrary(join(temp, 'library'), '시험')
  const picture = blankImage(8, 8)
  setPixel(picture, 3, 3, '#ff0000')
  await mkdir(join(libraryPaths.profiles(lib.root), 'game'), { recursive: true })
  await writeFile(join(libraryPaths.profiles(lib.root), 'game', 'hero.png'), encodePng(picture))
  await writeFile(join(libraryPaths.profiles(lib.root), 'game.json'), JSON.stringify({
    schemaVersion: 1, gameId: 'game', version: 2, view: 'side', camera: 'side', tileSize: { width: 16, height: 16 }, palette: ['#112233', '#ddeeff'],
    style: '어두운 숲', referenceHeight: 40, characters: [{ name: '주인공', file: 'game/hero.png' }], items: []
  }))
  const draft = await createStyleDraft(lib)
  const representativeImages = await putStyleImages(lib, { draftId: draft.draftId }, [{ bytes: encodePng(picture), name: '대표' }])
  const style = await publishStyleDraft(lib, draft.draftId, {
    name: '먹선', description: '굵은 먹선으로 그립니다.', representativeImages, paletteRef: null,
    pixelization: { outline: { mode: 'keep' }, dithering: 'off', edgeMidtones: false }
  }, draft.revision)
  styleRef = { styleId: style.styleId, version: style.version }
})
afterEach(() => rm(temp, { recursive: true, force: true }))

/** The request the app writes when the asset is made in the library itself. */
async function appRequest(settings: LabRequestSettings, run: string) {
  const { gameId, goal, range, face, view, pose, mannequinReference, styleRef, palette, count, tool } = settings
  const { asset } = await createCharacter(lib.root, {
    name: '기사', request: words, gameId, partRig: 'biped', goal, mannequin: goal === 'move', initialPose: pose, mannequinReference, styleRef,
    composition: { range, face, ...(range === 'full' ? {} : { view }) }, palette: palette === 'profile' ? undefined : palette
  })
  const prepared = await prepareStageRun({
    target: { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }, seenDraftHash: null,
    worker: { type: 'cli', choice: { tool, account: null, model: null, effort: null } }, task: { kind: 'stage', design: { count } }
  }, options)
  const dir = join(temp, run)
  await mkdir(dir)
  const { prompt, images } = await prepareDesignRun(prepared, dir)
  return { prompt: prompt.replaceAll(dir, '<실행 폴더>'), images: await Promise.all(images.map(async (path) => (await readFile(path)).toString('base64'))) }
}

describe('옵션 확인의 요청', () => {
  it('앱이 보내는 글과 그림을 한 글자도 다르지 않게 보이고, 라이브러리는 그대로 둔다', async () => {
    const pair = { now: { ...now, styleRef }, compare: { ...now, styleRef, range: 'upper' as const, face: 'covered' as const, tool: 'claude' as const } }
    const before = await files(lib.root)
    const view = await labRequests(lib.root, words, pair, options)
    expect(await files(lib.root)).toEqual(before)
    for (const side of ['now', 'compare'] as const) {
      const app = await appRequest(pair[side], side)
      expect(view[side].prompt).toBe(app.prompt)
      expect(view[side].images.map(({ url }) => url.split(',')[1])).toEqual(app.images)
    }
    expect(view.now).toMatchObject({ tool: 'codex', model: null, effort: 'medium' })
    expect(view.now.images.map(({ name }) => name)).toContain('주인공')
  })

  it('옵션마다 따로 바꿔 전달되는지 가린다', async () => {
    const palette = await createPalette(lib, '밤')
    const view = await labRequests(lib.root, words, {
      now, compare: { ...now, styleRef, camera: 'quarter', palette: { paletteId: palette.paletteId, version: 1 }, goal: 'stand', view: 'side' }
    }, options)
    const effects = Object.fromEntries(view.effects.map(({ key, ...effect }) => [key, effect]))
    expect(effects.styleRef.sentences).toBeGreaterThan(0)
    expect(effects.styleRef.images).toBe(true)
    expect(effects.camera.sentences).toBeGreaterThan(0)
    for (const key of ['palette', 'goal', 'view']) expect(effects[key]).toEqual({ sentences: 0, images: false, run: false })
    expect(view.compare.prompt).toContain('굵은 먹선으로 그립니다.')
  })

  it('임시 라이브러리를 마지막에 연 라이브러리로 남기지 않는다', async () => {
    await withLibraryScope(lib.root, () => openLibrary(lib.root))
    expect(scope.last()).toBe(lib.root)
    const pair = { now, compare: { ...now, pose: 'down' as const } }
    await withLibraryScope(lib.root, () => labRequests(lib.root, words, pair, options))
    expect(scope.last()).toBe(lib.root)
  })
})

describe('옵션 확인의 픽셀 그림', () => {
  const base: LabPixelSettings = {
    size: { width: 64, height: 64, characterHeight: 48 }, draftMethod: 'area', palette: null, outline: { mode: 'keep' }, dithering: 'off',
    edgeMidtones: false, mix: 'off', mixWidth: 2, finishOutline: false, shade: false, antialias: false
  }
  const picture = { kind: 'example', id: 'side-knight' } as const
  const make = (compare: Partial<LabPixelSettings>) => labPixels(lib.root, picture, { now: base, compare: { ...base, ...compare } }, options, new AbortController().signal)

  it('바뀐 칸을 세고, 화풍 값은 손질 요청 글만 바꾼다', async () => {
    const before = await files(lib.root)
    const [finish, style, size, width, shade] = await Promise.all([
      make({ draftMethod: 'dominant', finishOutline: { neighbors: 8, color: 'auto' } }), make({ outline: { mode: 'none' }, dithering: 'on' }),
      make({ size: { width: 48, height: 48, characterHeight: 40 } }), make({ mixWidth: 4 }),
      make({ mix: 'check', shade: { light: 'top-left' } })
    ])
    const [draft, outline] = finish.effects
    expect(draft).toMatchObject({ key: 'draftMethod', sentences: 0 })
    expect(draft.cells).toBeGreaterThan(0)
    expect(outline.cells).toBeGreaterThan(0)
    expect(shade.compare.finished).toBeGreaterThan(0)
    expect(shade.compare.mixed).toBeGreaterThan(0)
    const [a, b] = [finish.now, finish.compare].map(({ url }) => decodePng(Buffer.from(url.split(',')[1], 'base64')))
    const different = Array.from({ length: 64 * 64 }, (_, i) => i).filter((i) => !a.data.subarray(4 * i, 4 * i + 4).every((v, c) => v === b.data[4 * i + c]))
    expect(finish.changed?.cells).toBe(different.length)
    expect(style.changed?.cells).toBe(0)
    expect(style.effects.map(({ cells, sentences }) => [cells, sentences > 0])).toEqual([[0, true], [0, true]])
    expect(size.changed).toBeNull()
    expect(size.effects[0]).toMatchObject({ key: 'size', cells: null })
    expect(size.compare).toMatchObject({ width: 48, height: 48 })
    expect(width.effects).toEqual([{ key: 'mixWidth', cells: 0, sentences: 0 }])
    expect(await files(lib.root)).toEqual(before)
  }, 60_000)

  it('픽셀화와 같은 입력을 만든다', () => {
    expect(characterPictureInput({
      size: { width: 64, height: 72, characterHeight: 48 }, source: { path: '/a.png', hash: 'h' }, style: undefined, draftMethod: 'area', palette: { maxColors: 32 }, features: []
    })).toEqual({
      width: 64, height: 72, characterHeight: 48, kind: 'character', source: { path: '/a.png', hash: 'h' }, groundY: 70, style: undefined, draftMethod: 'area',
      rows: 1, columns: 1, loop: false, palette: { maxColors: 32 }, features: [], cuts: [{ cutId: 'f1', cell: 1, grounded: true, poseText: '' }]
    })
  })
})

it('바뀐 문장만 표시하고, 이으면 원래 글이 된다', () => {
  const [a, b] = ['첫 줄입니다. 팔을 벌립니다.\n끝 줄입니다.', '첫 줄입니다. 팔을 내립니다.\n끝 줄입니다.\n새 줄']
  const marked = labSentences(a, b)
  expect(marked.now.map(({ text }) => text).join('')).toBe(a)
  expect(marked.compare.map(({ text }) => text).join('')).toBe(b)
  expect(marked.now.filter(({ changed }) => changed).map(({ text }) => text.trim())).toEqual(['팔을 벌립니다.'])
  expect(marked.compare.filter(({ changed }) => changed).map(({ text }) => text.trim())).toEqual(['팔을 내립니다.', '새 줄'])
})

it('새 에셋이 숨기는 옵션은 두 설정 모두 숨길 때만 뺀다', () => {
  const options = requestOptions({ profiles: [], styles: [], palettes: [], tools: ['codex'] })
  const hidden = (a: Partial<LabRequestSettings>, b: Partial<LabRequestSettings>): string[] => {
    const shown = shownOptions(options, { now: { ...now, ...a }, compare: { ...now, ...b } })
    return options.filter((option) => !shown.includes(option)).map(({ key }) => key)
  }
  expect(hidden({}, {})).toEqual(['view'])
  expect(hidden({}, { range: 'upper' })).toEqual([])
  expect(hidden({ range: 'face' }, { range: 'upper' })).toEqual(['pose', 'mannequinReference', 'goal'])
  expect(hidden({ mannequinReference: true }, { mannequinReference: true })).toEqual(['view', 'pose'])
})
