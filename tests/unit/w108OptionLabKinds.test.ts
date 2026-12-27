import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createLibrary, libraryPaths, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createCharacter } from '../../src/core/stages/character'
import { createKindAsset } from '../../src/core/stages/kinds'
import { prepareDesignRun, prepareStageRun } from '../../src/core/stages/runs'
import { labKinds } from '../../src/main/optionLabKinds'
import { kindEffectWords, LAB_KINDS, type LabCommon, type LabKindLibrary } from '../../src/renderer/lab/labKinds'
import type { AssetOutputChoice } from '../../src/shared/assetInputs'
import { confirmedMaterial } from '../fixtures/confirmedMaterial'
import { labDifferences, type LabKindSettings, type LabKindView } from '../../src/shared/optionLab'
import { NO_PROFILE_DEFAULTS, type StageDefaults } from '../../src/shared/stages'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

registerBuiltinMethods()
const options = { resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON, agyDraw: true }
const common: LabCommon = { gameId: 'game', styleRef: null, palette: 'profile', count: 3, tool: 'codex' }
const PROFILE = { gameId: 'game', version: 1, view: 'top', camera: 'top-down', tileSize: { width: 16, height: 16 } } as const
let temp: string
let lib: Library
let outputs: AssetOutputChoice[]

async function files(dir: string): Promise<string[]> {
  const names = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
  return (await Promise.all(names.map(async ({ parentPath, name }) => `${join(parentPath, name)} ${(await readFile(join(parentPath, name))).toString('base64')}`))).sort()
}

beforeEach(async () => {
  temp = await realpath(await mkdtemp(join(tmpdir(), 'aixel-w108-kinds-')))
  lib = await createLibrary(join(temp, 'library'), '시험')
  await writeFile(join(libraryPaths.profiles(lib.root), 'game.json'), JSON.stringify({
    schemaVersion: 1, ...PROFILE, palette: ['#14121a', '#8a5a36', '#c0602e', '#dde3ec'], style: '어두운 숲', referenceHeight: 48, characters: [], items: []
  }))
  outputs = []
})
afterEach(() => rm(temp, { recursive: true, force: true }))

async function material(name: string, color: string, joint = color): Promise<AssetOutputChoice> {
  const { assetId, version } = await confirmedMaterial(lib.root, name, 'upper', 16, color, joint)
  const row = { assetId, name, kind: 'material', version, view: 'top-down', output: { shape: 'picture', width: 16, height: 16, palette: [...new Set([color, joint])] } }
  return row as unknown as AssetOutputChoice
}

const library = (): LabKindLibrary => ({
  profiles: [{ ...NO_PROFILE_DEFAULTS, ...PROFILE } as unknown as StageDefaults], styles: [], palettes: [], tools: ['codex', 'claude'], outputs
})

/** What the tab does with a form: the same reading, swaps and words. */
async function open(kind: string, now: object, compare: object, words?: string) {
  const entry = LAB_KINDS.find((lab) => lab.kind === kind)!
  return entry.open(library(), common).with(async (spec) => {
    const sides = { now: { ...spec.first, ...now }, compare: { ...spec.first, ...compare } }
    const make = (settings: typeof spec.first) => spec.make(settings, words ?? spec.words)
    const swap = (side: typeof spec.first, from: typeof spec.first, key: keyof typeof spec.first) => {
      const { sent, why } = make(spec.change(side, key, from[key]))
      return why ? null : sent
    }
    const swaps = labDifferences(sides).map((key) => ({ key: String(key), now: swap(sides.now, sides.compare, key), compare: swap(sides.compare, sides.now, key) }))
    const made = { now: make(sides.now), compare: make(sides.compare) }
    expect([made.now.why, made.compare.why]).toEqual([null, null])
    const pair = { now: made.now.sent, compare: made.compare.sent }
    const view = await labKinds(lib.root, { kind: 'example', id: 'side-knight' }, pair, swaps, options, new AbortController().signal)
    const text = (key: string): string => kindEffectWords(view.effects.find((effect) => effect.key === key)!, spec.used[key as keyof typeof spec.used]).text
    return { view, pair, made, text }
  })
}

/** The request the app writes when the asset is made in the library itself. */
async function appRequest(sent: LabKindSettings, run: string) {
  const { request, gameId, settings, assetInputs, styleRef, palette, count, tool } = sent
  const { asset } = await createKindAsset({ root: lib.root, name: '이름', request, gameId, settings, assetInputs, styleRef, palette: palette === 'profile' ? undefined : palette })
  const prepared = await prepareStageRun({
    target: { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }, seenDraftHash: null,
    worker: { type: 'cli', choice: { tool, account: null, model: null, effort: null } }, task: { kind: 'stage', design: { count } }
  }, options)
  const dir = join(temp, run)
  await mkdir(dir)
  const { prompt, images } = await prepareDesignRun(prepared, dir)
  return { prompt: prompt.replaceAll(dir, '<실행 폴더>'), images: await Promise.all(images.map(async (path) => (await readFile(path)).toString('base64'))) }
}

async function expectAppRequests({ view, pair }: { view: LabKindView; pair: { now: LabKindSettings; compare: LabKindSettings } }) {
  for (const side of ['now', 'compare'] as const) {
    const app = await appRequest(pair[side], side)
    expect(view[side].request?.prompt).toBe(app.prompt)
    expect(view[side].request?.images.map(({ url }) => url.split(',')[1])).toEqual(app.images)
  }
}

describe('옵션 확인의 종류별 탭', () => {
  it('아이템: 앱의 요청 그대로 보이고, 크기와 손에 들기는 뒤 단계에서만 바뀐다', async () => {
    const { asset } = await createCharacter(lib.root, { name: '기사', request: '기사', gameId: 'game', partRig: 'biped', goal: 'stand' })
    outputs = [{ assetId: asset.meta.assetId, name: '기사', kind: 'character', version: null, output: null }]
    const before = await files(lib.root)
    const [size, held, holder] = await Promise.all([
      open('item', {}, { itemSize: 16, tool: 'claude' }), open('item', {}, { held: false }), open('item', {}, { madeFor: asset.meta.assetId })
    ])
    expect(await files(lib.root)).toEqual(before)
    expect(size.view.compare.canvas).toEqual({ width: 16, height: 16 })
    expect(size.view.compare.pictures).toEqual([])
    expect(size.text('itemSize')).toMatch(/^시안 AI에 전달되지 않음.*캔버스 바뀜/)
    expect(size.text('tool')).toContain('실행할 AI 바뀜')
    expect(held.view.now.later?.stage).toBe('마무리')
    expect(held.view.now.later?.prompt).not.toContain(temp)
    expect(held.view.compare.later).toBeNull()
    expect(held.view.changed).toBeNull()
    expect(held.text('held')).toMatch(/^시안 AI에 전달되지 않음 · 마무리 AI의 요청 글/)
    expect(holder.view.compare.stages.at(-1)).toBe('자세')
    expect(holder.view.compare.later?.prompt).toContain('들 캐릭터: 기사')
    expect(holder.text('madeFor')).toContain('단계 바뀜')
    await expectAppRequests(size)
  }, 60_000)

  it('소품: 빛과 문틀은 게임에 보내는 값만, 칸 수는 비율까지 바꾼다', async () => {
    const [light, cells, frame, range, tile] = await Promise.all([
      open('prop', {}, { light: 'warm' }), open('prop', {}, { cols: '2' }),
      open('prop', { heightAllowance: '0' }, { heightAllowance: '0', exitFrame: true, exitSide: 'up', exitState: 'open', exitSet: 'root_gate' }),
      open('prop', {}, { lightRange: 'large' }), open('prop', {}, { tileSize: '32' })
    ])
    expect(JSON.parse(light.view.compare.values!)).toMatchObject({ light: { color: '#ffc773', radius: 96 } })
    expect(light.text('light')).toBe('시안 AI에 전달되지 않음 · 그림 40칸 바뀜 · 게임에 보내는 값 바뀜')
    expect(cells.text('cols')).toMatch(/^요청 글 \d+문장 바뀜.*캔버스 바뀜/)
    expect(JSON.parse(frame.view.compare.values!)).toMatchObject({ exitFrame: true, exitSide: 'up', exitState: 'open', exitSet: 'root_gate' })
    expect(range.text('lightRange')).toBe('AI에 전달되지 않음 · 빛을 낼 때 게임에 보냅니다.')
    expect(tile.view.compare.canvas).toEqual({ width: 32, height: 64 })
    expect(tile.text('tileSize')).toMatch(/^시안 AI에 전달되지 않음 · 캔버스 바뀜/)
    await expectAppRequests(cells)
  }, 60_000)

  it('소품: 문틀은 새 에셋처럼 1×1칸에서만 켜고 탑다운에서만 눕힌다', () => {
    LAB_KINDS.find(({ kind }) => kind === 'prop')!.open(library(), common).with((spec) => {
      const change = (settings: object, key: string, value: unknown) => spec.change({ ...spec.first, ...settings }, key as never, value as never)
      expect(change({}, 'exitFrame', true)).toMatchObject({ exitFrame: true, heightAllowance: '0' })
      expect(change({ exitFrame: true, exitFloor: true, exitSide: 'side-right' }, 'cols', '2')).toMatchObject({ exitFrame: false, exitFloor: false })
      expect(change({ exitFrame: true, exitFloor: true, exitSide: 'side-right' }, 'view', 'side')).toMatchObject({ exitFrame: true, exitFloor: false, exitSide: '' })
    })
  })

  it('타일셋: 말로 설명하면 앱의 요청을, 재질을 고르면 앱이 합친 섬을 보인다', async () => {
    const [grass, water, snow] = [await material('풀', '#5f7a45'), await material('물', '#2a5a7a'), await material('눈', '#dde3ec')]
    const before = await files(lib.root)
    const [layout, words, motion, joined, cover, start] = await Promise.all([
      open('tileset', {}, { layout: 47 }), open('tileset', {}, { upper: '이끼 낀 돌바닥' }), open('tileset', {}, { motion: true }),
      open('tileset', { upperAsset: grass, lowerAsset: water }, { upperAsset: snow, lowerAsset: water }),
      open('tileset', {}, { lowerMode: 'empty' }), open('tileset', { lowerAsset: water }, { upperAsset: grass, lowerAsset: water })
    ])
    expect(await files(lib.root)).toEqual(before)
    expect(layout.text('layout')).toMatch(/AI에 전달되지 않음 · 재질을 확정한 뒤 타일셋에 적용합니다\./)
    expect(layout.view.compare.canvas).toEqual({ width: 16, height: 16 })
    expect(words.text('upper')).toMatch(/^요청 글 \d+문장 바뀜/)
    expect(motion.text('motion')).toMatch(/AI에 전달되지 않음 · 재질을 확정한 뒤 타일셋에 적용합니다\./)
    expect(motion.view.compare.canvas).toEqual({ width: 16, height: 16 })
    expect(joined.view.now.request).toBeNull()
    expect(joined.view.now.pictures[0]).toMatchObject({ name: '앱이 만든 첫 시안', width: 208, height: 208 })
    expect(joined.text('upperAsset')).toMatch(/그림 \d+칸 바뀜/)
    expect(cover.made.compare.note).toContain('AI 타일을 만들 수 있습니다')
    expect(cover.view.compare.canvas).toEqual({ width: 16, height: 16 })
    expect(start.text('upperAsset')).toContain('AI에 요청하는지가 바뀜')
    await expectAppRequests(words)
  }, 60_000)

  it('벽 세트: 말로 설명하면 앱의 요청을, 재질을 고르면 합성한 벽과 견본 방을 보인다', async () => {
    const [stone, brick, floor] = [await material('돌', '#8a5a36', '#14121a'), await material('벽돌', '#c0602e', '#14121a'), await material('바닥', '#dde3ec')]
    const quarter = { gameId: null }
    const [shape, variants, made, room, pieces] = await Promise.all([
      open('wall', {}, { shape: 'front' }), open('wall', quarter, { ...quarter, wallVariants: 2 }),
      open('wall', { wallAsset: stone }, { wallAsset: brick }), open('wall', { wallAsset: stone }, { wallAsset: stone, floor: floor.assetId }),
      open('wall', { ...quarter, shape: 'front' }, { ...quarter, shape: 'front', walls: 10 })
    ])
    expect(shape.text('shape')).toMatch(/^요청 글 \d+문장 바뀜/)
    expect(variants.text('wallVariants')).toMatch(/^요청 글 \d+문장 바뀜.*캔버스 바뀜/)
    expect(variants.view.compare.request?.prompt).toContain(`using at most ${NO_PROFILE_DEFAULTS.maxColors} colors across each candidate`)
    expect(made.view.now.pictures.map(({ name }) => name)).toEqual(['벽 조각', '견본 방'])
    expect(made.text('wallAsset')).toMatch(/그림 \d+칸 바뀜/)
    expect(room.view.changed?.cells).toBe(0)
    expect(room.text('floor')).toBe('시안 AI에 전달되지 않음 · 앱이 만든 그림 바뀜')
    expect(pieces.text('walls')).toMatch(/^요청 글 \d+문장 바뀜/)
    await expectAppRequests(shape)
  }, 60_000)

  it('벽 세트: 옆모습 게임이면 게임 없이 시작한다', () => {
    const side = { ...library(), profiles: [{ ...library().profiles[0], view: 'side', camera: 'side' } as StageDefaults] }
    LAB_KINDS.find(({ kind }) => kind === 'wall')!.open(side, common).with((spec) => {
      expect(spec.first.gameId).toBeNull()
      expect(spec.make({ ...spec.first, gameId: 'game' }, spec.words).why).toBe('벽 세트에는 옆모습이 없습니다.')
    })
  })

  it('이펙트: 한 번 재생의 컷 시간은 AI가 제안하고 반복할 때는 설정한 시간을 쓴다', async () => {
    const [frames, time, size, one] = await Promise.all([
      open('effect', {}, { frameCount: '4' }), open('effect', {}, { durationMs: '50', loop: true }),
      open('effect', {}, { frameWidth: '64' }), open('effect', {}, { frameCount: '1' })
    ])
    expect(frames.text('frameCount')).toMatch(/^시안 AI에 전달되지 않음 · 프레임 AI의 요청 글 \d+문장 바뀜/)
    expect(frames.view.compare.later?.prompt).toContain('4번 컷:')
    expect(frames.view.compare.later?.prompt).not.toContain('5번 컷:')
    expect(frames.view.compare.later?.prompt).not.toContain('100ms')
    expect(frames.view.compare.later?.prompt).toContain('첫 컷 시간도 자유롭게')
    expect(time.view.compare.later?.prompt).toContain('전체 6컷, 300ms')
    expect(time.text('durationMs')).toMatch(/^시안 AI에 전달되지 않음 · 프레임 AI의 요청 글 \d+문장 바뀜/)
    // 한 번 나오는 이펙트의 시안은 첫 순간만 그리므로, 재생은 시안 요청도 바꾼다.
    expect(time.text('loop')).toMatch(/^요청 글 \d+문장 바뀜 · 프레임 AI의 요청 글 \d+문장 바뀜/)
    expect(size.text('frameWidth')).toMatch(/^요청 글 1문장 바뀜.*캔버스 바뀜/)
    expect(one.view.compare.later).toBeNull()
    await expectAppRequests(size)
  }, 60_000)
})
