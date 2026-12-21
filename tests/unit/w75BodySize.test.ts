import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { actBodyPlan, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { assetCheckSettings, createCharacter } from '../../src/core/stages'
import { withBodySize } from '../../src/core/stages/character'
import { convertCharacterDesign, promptSize } from '../../src/core/stages/runs'
import { BODY_EXAMPLES, bodyPlan, readBodyPlan } from '../../src/shared/bodyPlan'
import { bodySizeLine, bodySizeSummary } from '../../src/shared/bodySize'
import { NO_PROFILE_DEFAULTS, type StageDefaults } from '../../src/shared/stages'
import { designSizeWords } from '../../src/renderer/stage/tasks/DesignTask'
import { choiceGameSize, typedTimes } from '../../src/renderer/library/NewAssetScreen'
import { bodyPlanConfirmWhy, bodyPlanLocks, GameSizeField, gameSizeTypedWhy } from '../../src/renderer/library/BodyPlanEditor'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'
import { openAsset } from '../../src/core/asset'
import { writeExportBundle } from '../../src/core/exportBundle'
import { importPicture } from '../../src/core/importPicture'
import { StageStore } from '../../src/core/stage'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

// W75 size (W75real-07): 누운 몸(물개)은 사람 키 48칸이 아니라 몸길이를 사람 키의 배수로 맞춘다. 사람형, 네발, 몸 틀
// 없는 캐릭터와 이미 만든 캐릭터는 그대로다.

const pythonPath = process.env.AIXEL_TEST_PYTHON
const example = (id: string) => BODY_EXAMPLES.find((e) => e.id === id)!
const base: StageDefaults = NO_PROFILE_DEFAULTS

describe('몸 틀의 게임 크기', () => {
  it('예시와 기본 몸 틀은 잴 곳과 사람 키의 배수를 가진다', () => {
    const sizes = Object.fromEntries(['seal', 'whale', 'dragon', 'gorilla'].map((id) => [id, (example(id).plan as { gameSize?: unknown }).gameSize ?? null]))
    expect(sizes).toEqual({
      seal: { measure: 'length', times: 1 }, whale: { measure: 'length', times: 4 }, dragon: { measure: 'length', times: 2 }, gorilla: null
    })
    expect(bodyPlan('fish', 1)?.gameSize).toEqual({ measure: 'length', times: 0.5 })
    expect(bodyPlan('vehicle', 1)?.gameSize).toEqual({ measure: 'length', times: 1.5 })
    expect(bodyPlan('humanoid', 1)?.gameSize).toBeUndefined()
    expect(bodyPlan('quadruped', 1)?.gameSize).toBeUndefined()
  })

  it('잘못 적은 게임 크기는 읽지 않는다', () => {
    const plan = { ...example('seal').plan, id: 'x', version: 1 }
    expect(() => readBodyPlan({ ...plan, gameSize: { measure: 'width', times: 1 } }, 't')).toThrow('잴 곳은 키나 몸길이입니다')
    expect(() => readBodyPlan({ ...plan, gameSize: { measure: 'length', times: 20 } }, 't')).toThrow('사람 키의 배수는 0.1–8입니다')
  })

  it('새 에셋 화면의 한 줄', () => {
    expect(bodySizeLine('물개', { measure: 'length', times: 1 }, 48)).toBe('몸 틀 물개 · 몸길이를 사람 키의 1배(48칸)로 맞춥니다')
    expect(bodySizeLine('고래', { measure: 'length', times: 4 }, 48)).toBe('몸 틀 고래 · 몸길이를 사람 키의 4배(192칸)로 맞춥니다')
    // W75real2-10: the folded 「더 정하기」 line says the same measure, not 「키는 게임 기준 48px」.
    expect(bodySizeSummary({ measure: 'length', times: 1 }, 48)).toBe('몸길이는 사람 키의 1배(48px)')
    expect(bodySizeSummary({ measure: 'height', times: 2 }, 48)).toBe('키는 사람 키의 2배(96px)')
    expect(choiceGameSize({ example: example('seal'), bodyPlan: undefined })).toEqual({ label: '물개', size: { measure: 'length', times: 1 } })
    expect(choiceGameSize({ example: undefined, bodyPlan: { id: 'quadruped', version: 1 } })).toBeNull()
    expect(choiceGameSize({ example: undefined, bodyPlan: { id: 'fish', version: 1 } })).toEqual({ label: '물고기', size: { measure: 'length', times: 0.5 } })
    expect(typedTimes('', 'length')).toBeNull()
    expect(typedTimes('1.5', 'length')).toBe(1.5)
    expect(typedTimes('9', 'length')).toEqual({ why: '사람 키의 배수는 0.1–8입니다.' })
  })
})

describe('캐릭터를 만들 때 크기를 담는다', () => {
  it('게임 크기가 없는 몸 틀이나 몸 틀 없음은 그대로', () => {
    expect(withBodySize(base, null)).toBe(base)
    expect(withBodySize(base, bodyPlan('humanoid', 1))).toBe(base)
    expect(withBodySize(base, bodyPlan('quadruped', 1))).toBe(base)
    expect(() => withBodySize(base, bodyPlan('quadruped', 1), 0.5)).toThrow('「이 캐릭터만 키 따로 정하기」')
  })

  it('몸길이로 재는 몸은 사람 키를 그대로 두고 몸길이 칸을 담는다', () => {
    const fish = withBodySize(base, bodyPlan('fish', 1))
    expect(fish.characterHeight).toBe(base.characterHeight)
    expect(fish.canvas).toEqual(base.canvas)
    expect(fish.bodySize).toEqual({ measure: 'length', times: 0.5, cells: 24, personHeight: 48 })
    expect(withBodySize(base, bodyPlan('fish', 1), 2).bodySize).toEqual({ measure: 'length', times: 2, cells: 96, personHeight: 48 })
  })

  it('물개 예시로 만들면 몸길이 48칸, 사람형과 네발은 전과 같다', async () => {
    const lib = await tempLibrary()
    const make = (over: Record<string, unknown>) => createCharacter(lib.root, { name: 'x', request: 'x', gameId: null, partRig: 'custom', mannequin: true, ...over } as Parameters<typeof createCharacter>[1])
    const seal = await make({ bodyExample: 'seal' })
    expect(seal.defaults.bodySize).toEqual({ measure: 'length', times: 1, cells: 48, personHeight: 48 })
    expect(seal.defaults.characterHeight).toBe(48)
    const whale = await make({ bodyExample: 'whale', sizeTimes: 3 })
    expect(whale.defaults.bodySize).toEqual({ measure: 'length', times: 3, cells: 144, personHeight: 48 })
    const saved = JSON.parse(await readFile(join(whale.asset.dir, 'character-request.json'), 'utf8'))
    expect(saved.defaults.bodySize).toEqual({ measure: 'length', times: 3, cells: 144, personHeight: 48 })
    for (const over of [{ partRig: 'biped' }, { partRig: 'quadruped' }, { partRig: 'biped', mannequin: false }]) {
      const made = await make(over)
      expect(made.defaults.bodySize).toBeUndefined()
      expect(made.defaults.characterHeight).toBe(48)
    }
    await expect(make({ partRig: 'quadruped', sizeTimes: 0.5 })).rejects.toThrow('이 몸 틀은')
    const label = async (assetId: string) => (await assetCheckSettings({ root: lib.root, assetId })).groups.flatMap(({ rows }) => rows).find(({ key }) => key === 'height')?.label
    expect(await label(seal.asset.meta.assetId)).toBe('몸길이')
    expect(await label((await make({ partRig: 'biped' })).asset.meta.assetId)).toBe('캐릭터 키')
  })
})

describe('디자인 요청 글과 고르기 줄', () => {
  it('몸길이로 재는 몸은 몸길이와 옆 비율을 말하고, 다른 몸은 전과 같다', () => {
    const plain = promptSize(base, true, null, true)
    expect(plain.size).toBe('키 48px')
    expect(plain.design).toContain('원본의 가로세로 비율만 1:1에 가깝게 맞춥니다.')
    const seal = promptSize({ ...base, bodySize: { measure: 'length', times: 1, cells: 48, personHeight: 48 } }, true, 2.8, true)
    expect(seal.size).toBe('몸길이 48px(사람 키 48px의 1배)')
    expect(seal.design).toContain('가로:세로 약 2.8:1')
    expect(seal.design).not.toContain('1:1')
    // W75real2-12: 「02 픽셀이…」 made the AI write 「02에…」.
    for (const text of [plain.design, seal.design]) expect(text).not.toMatch(/0[1-9] /)
    expect(seal.design).toContain('픽셀 단계가 몸길이에 맞춰 줄이고 캔버스를 넓힙니다.')
  })

  it('디자인 고르기의 크기 줄', () => {
    const plan = { template: 'seal', templateVersion: 1, label: '물개' }
    expect(designSizeWords({ characterHeight: 48, bodySize: null, bodyPlan: plan }))
      .toEqual({ name: '캐릭터 키', short: '키 48px', line: '48px · 몸 틀 물개에 맞춤' })
    expect(designSizeWords({ characterHeight: 48, bodySize: { measure: 'length', times: 1, cells: 48, personHeight: 48 }, bodyPlan: plan }))
      .toEqual({ name: '몸길이', short: '몸길이 48px', line: '48px · 사람 키 48px의 1배 · 몸 틀 물개 기준' })
  })
})

describe('몸 틀 편집기의 게임 크기', () => {
  it.each(['height', 'length'] as const)('잴 곳이 %s이면 배수의 기준과 값을 표시한다', (measure) => {
    const html = renderToStaticMarkup(createElement(GameSizeField, {
      size: { measure, times: 1.5 }, busy: false, onChange: () => {}, onWhy: () => {}
    }))
    expect(html).toContain(`value="${measure}" selected=""`)
    expect(html).toContain('value="1.5"')
    expect(html).toContain('배 · 게임 설정의 사람 기준 키</span>')
  })

  it('게임 크기를 정하고 지운다', async () => {
    const lib = await tempLibrary()
    const id = await startBodyPlan(lib, { example: 'gorilla' }, '고릴라')
    const start = await openBodyPlan(lib, id)
    expect(start.document.gameSize).toBeUndefined()
    const edit = async (size: { measure: 'height' | 'length'; times: number } | null) =>
      actBodyPlan(lib, id, { type: 'edit', hash: (await openBodyPlan(lib, id)).hash, edit: { type: 'gameSize', size } })
    expect((await edit({ measure: 'height', times: 1.5 })).document.gameSize).toEqual({ measure: 'height', times: 1.5 })
    expect((await edit(null)).document.gameSize).toBeNull()
    await expect(edit({ measure: 'length', times: 0 })).rejects.toThrow('사람 키의 배수')
  })
})

describe.skipIf(!pythonPath)('픽셀 원본을 몸길이에 맞춘다', () => {
  async function pixel(spec: Record<string, unknown>, body = { width: 300, height: 100 }): Promise<{ size: { width: number; height: number }; box: { width: number; height: number }; checks: { id: string; label: string; ok: boolean }[] }> {
    const dir = await tempDir()
    const image = blankImage(body.width + 20, body.height + 20)
    for (let y = 10; y < body.height + 10; y++) for (let x = 10; x < body.width + 10; x++) setPixel(image, x, y, DARK)
    await writeFile(join(dir, 'input.png'), encodePng(image))
    await writeFile(join(dir, 'input.json'), JSON.stringify({
      width: 48, height: 48, characterHeight: 48, palette: [DARK], maxColors: 12, stageId: '02-pixel', fromDesign: true, widen: true, check: false, cells: null, ...spec
    }))
    await promisify(execFile)(pythonPath!, ['-B', join(process.cwd(), 'python/stage.py'), dir])
    const out = decodePng(await readFile(join(dir, 'result.png')))
    let [left, top, right, bottom] = [out.width, out.height, -1, -1]
    for (let y = 0; y < out.height; y++) for (let x = 0; x < out.width; x++) {
      if (!out.data[(y * out.width + x) * 4 + 3]) continue
      left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y)
    }
    const checks = JSON.parse(await readFile(join(dir, 'checks.json'), 'utf8')).checks
    return { size: { width: out.width, height: out.height }, box: { width: right - left + 1, height: bottom - top + 1 }, checks }
  }

  it('몸길이 48칸이면 3:1 몸은 48×16 안팎, 검사 이름은 몸길이', async () => {
    const { box, checks } = await pixel({ bodyLength: 48 })
    expect(Math.abs(box.width - 48)).toBeLessThanOrEqual(2)
    expect(Math.abs(box.height - 16)).toBeLessThanOrEqual(2)
    expect(checks.find(({ id }) => id === 'height')).toMatchObject({ label: '몸길이', ok: true })
  })

  it('몸길이가 없으면 전처럼 키 48칸', async () => {
    const { box, checks } = await pixel({})
    expect(Math.abs(box.height - 48)).toBeLessThanOrEqual(2)
    expect(checks.find(({ id }) => id === 'height')).toMatchObject({ label: '캐릭터 키' })
  })

  it('리뷰 2: 세로로 긴 몸(탑다운에서 아래를 보는 물고기)은 긴 쪽을 몸길이로 잰다', async () => {
    const { box, checks } = await pixel({ bodyLength: 24 }, { width: 100, height: 300 })
    expect(Math.abs(box.height - 24)).toBeLessThanOrEqual(2)
    expect(Math.abs(box.width - 8)).toBeLessThanOrEqual(2)
    expect(checks.find(({ id }) => id === 'height')).toMatchObject({ label: '몸길이', ok: true })
  })

  it('리뷰 3: 긴 몸의 높이가 그림판에 안 들어가면 그림판 높이도 8칸 단위로 늘린다', async () => {
    const { size, box, checks } = await pixel({ width: 64, height: 64, bodyLength: 192 }, { width: 400, height: 200 })
    expect(Math.abs(box.width - 192)).toBeLessThanOrEqual(3)
    expect(Math.abs(box.height - 96)).toBeLessThanOrEqual(3)
    expect(size.height % 8).toBe(0)
    expect(size.height).toBeGreaterThanOrEqual(box.height + 2)
    expect(checks.find(({ id }) => id === 'canvasWidened')).toBeTruthy()
  })
})

describe('리뷰 고침', () => {
  it('리뷰 4: 이 캐릭터만 정한 키가 아니라 게임의 사람 키를 배수의 기준으로 쓴다', async () => {
    const lib = await tempLibrary()
    const { defaults } = await createCharacter(lib.root, {
      name: 'x', request: 'x', gameId: null, partRig: 'custom', bodyPlan: { id: 'fish', version: 1 }, mannequin: true, size: { characterHeight: 24 }, sizeTimes: 0.5
    })
    expect(defaults.characterHeight).toBe(24)
    expect(defaults.bodySize).toEqual({ measure: 'length', times: 0.5, cells: 24, personHeight: 48 })
    expect(promptSize(defaults, false, null, true).size).toBe('몸길이 24px(사람 키 48px의 0.5배)')
    expect(designSizeWords({ characterHeight: 24, bodySize: defaults.bodySize, bodyPlan: null }).line).toBe('24px · 사람 키 48px의 0.5배 기준')
  })

  it('두 번째 리뷰 5: 범위 밖 배수면 확정하는 단추 셋이 모두 잠긴다', () => {
    const why = '사람 키의 배수는 0.1–8입니다.'
    const locked = bodyPlanLocks(null, why, false)
    expect(locked.confirm).toBe(bodyPlanConfirmWhy(null, why))
    expect(locked.useOnCharacter).toBe(bodyPlanConfirmWhy(null, why))
    expect(locked.newCharacter).toBe(bodyPlanConfirmWhy(null, why))
    expect(bodyPlanLocks(null, null, false)).toEqual({ confirm: null, useOnCharacter: null, newCharacter: null })
    // An already confirmed draft opens a new character; a draft that cannot be confirmed for another reason cannot.
    expect(bodyPlanLocks('바뀐 것이 없습니다', null, true)).toEqual({ confirm: '바뀐 것이 없습니다', useOnCharacter: null, newCharacter: null })
    expect(bodyPlanLocks('검사 문제', null, false).newCharacter).toBe('검사 문제')
  })

  it('리뷰 7: 범위 밖 배수를 적어 두면 「판 확정」을 잠그고 까닭을 말한다', () => {
    const size = { measure: 'length' as const, times: 1 }
    expect(gameSizeTypedWhy('9', size)).toContain('0.1–8')
    expect(gameSizeTypedWhy('', size)).toContain('0.1–8')
    expect(gameSizeTypedWhy('1.5', size)).toBeNull()
    expect(gameSizeTypedWhy('9', null)).toBeNull()
    expect(bodyPlanConfirmWhy(null, '사람 키의 배수는 0.1–8입니다.')).toContain('사람 키의 배수는 0.1–8입니다.')
    expect(bodyPlanConfirmWhy('바뀐 것이 없습니다', null)).toBe('바뀐 것이 없습니다')
    expect(bodyPlanConfirmWhy(null, null)).toBeNull()
  })

  it('리뷰 1: 게임으로 보내는 묶음에 잰 곳과 배수를 담는다(없는 캐릭터는 그대로)', async () => {
    const lib = await tempLibrary()
    const send = async (bodySize: unknown) => {
      const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '물개', palette: [DARK, RED] })
      const asset = await openAsset(lib, assetId)
      if (bodySize) await writeFile(join(asset.dir, 'character-request.json'), JSON.stringify({ request: '물개', profile: null, references: [], defaults: { ...base, bodySize } }))
      await new StageStore(asset, '04-touch').commitVersion('human')
      return (await writeExportBundle(lib, assetId)).exportJson
    }
    expect((await send({ measure: 'length', times: 1, cells: 48, personHeight: 48 })).bodySize).toEqual({ measure: 'length', times: 1, cells: 48, personHeight: 48 })
    expect(await send(null)).not.toHaveProperty('bodySize')
  })

  it('두 번째 리뷰 1: 그림판 높이를 늘린 긴 몸 결과를 앱이 받아들인다', async () => {
    const dir = await tempDir()
    const image = blankImage(420, 220)
    for (let y = 10; y < 210; y++) for (let x = 10; x < 410; x++) setPixel(image, x, y, DARK)
    const settings = {
      stageId: '02-pixel', width: 64, height: 64, characterHeight: 48, bodyLength: 192, maxColors: 12, palette: [DARK],
      widen: true, outline: 'darkest', check: false, fromDesign: true, fromScene: false, skip: []
    } as unknown as Parameters<typeof convertCharacterDesign>[1]
    const out = await convertCharacterDesign(encodePng(image), settings, dir, process.cwd(), pythonPath!, {})
    expect(out.image.height).toBeGreaterThan(64)
    expect(out.image.height % 8).toBe(0)
  })
})
