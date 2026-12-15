// U1 동작 흐름: 고른 컷이 편집기에 열리고, 편집기 경로의 「라이브러리」는 라이브러리로, 모형이 없으면 경고 옆 버튼이
// 손질 단계 화면(「모형 단계 더하기」)으로 보낸다. 몸 틀이 없는 직접 구성 리그는 부위 단계(「부위로 몸 틀 초안 만들기」)로
// 보낸다. 동작 고르기의 체크 상자는 제 글자 바로 앞에 있다.
// AIXEL_E2E_SHOTS: 완료 기준 장면을 1440×900으로 찍는다.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { writeClassicSettings } from './taskFixture'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary, openLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createMotion, readMotion } from '../../src/core/stages/motions'
import { quarterBiped } from '../fixtures/quarterBiped'

const pythonPath = process.env.AIXEL_TEST_PYTHON
const shots = process.env.AIXEL_E2E_SHOTS
const DARK = '#14121a'
const RED = '#c0602e'
const LIGHT = '#f0c09a'

const shot = async (page: Page, name: string): Promise<void> => {
  if (shots) await page.screenshot({ path: join(shots, `u1-${name}.png`) })
}

/** A 6×6 two-part biped rig (body and one arm). */
function rigJson(): RigFolderJson {
  return {
    version: 1, char: 'test', body: 'biped', canvas: [6, 6], ground_y: 5, height: 6,
    bones: [
      { name: 'root', parent: null, pivot: [2, 4], radius: 2, part: 'torso' },
      { name: 'neck', parent: 'root', pivot: [2, 1], radius: 1, part: 'torso' },
      { name: 'arm_near_up', parent: 'neck', pivot: [2, 2], radius: 1, part: 'arm_near_up' }
    ],
    ik: {},
    slots: [
      { name: 'torso', bone: 'root', part: 'torso', bones: ['root', 'neck'] },
      { name: 'arm_near_up', bone: 'arm_near_up', part: 'arm_near_up', bones: ['arm_near_up'] }
    ],
    tips: { neck: [2, 0] }, rest: null, thickness: { arm_near_up: 1 }, edits: [],
    symbols: { '.': null, '1': DARK, '2': RED, '3': LIGHT }, base: 'base.png'
  }
}

const PARTS = {
  torso: { at: [1, 0] as [number, number], rows: ['22', '11', '11', '11', '11', '1.'] },
  arm_near_up: { at: [2, 2] as [number, number], rows: ['3', '3'] }
}

test('U1: 고른 컷 3이 편집기에 열리고, 경로 「라이브러리」와 모형 없을 때 길이 맞다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-u1-flow-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const png = join(temp, 'base.png')
    const sample = blankImage(6, 6)
    setPixel(sample, 2, 2, LIGHT)
    await writeFile(png, encodePng(sample))
    const { assetId } = await importPicture(lib, png, { name: '생쥐', palette: [DARK, RED, LIGHT] })
    const meta = join(lib.root, 'assets', assetId, 'meta.json')
    await writeFile(meta, JSON.stringify({ ...JSON.parse(await readFile(meta, 'utf8')), partRig: 'biped' }))
    const asset = await openAsset(lib, assetId)
    const { layer } = await readRigFolder({ rig: rigJson(), parts: PARTS }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
    const doc: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: 6, height: 6, palette: [DARK, RED, LIGHT], frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer] }
    const base = new StageStore<PixelDocument>(asset, '06-parts')
    await base.createDraft(doc, 'tool:test')
    await base.commitVersion('human')
    // A three-cut walk: the same pose in each cut, the cuts told apart by their time.
    if (layer.kind !== 'rig-part') throw new Error('no rig layer')
    const walk: PixelDocument = {
      ...doc,
      frames: [{ id: 'c1', durationMs: 110 }, { id: 'c2', durationMs: 120 }, { id: 'c3', durationMs: 130 }],
      layers: [{ ...layer, frames: { c1: layer.frames.f1, c2: layer.frames.f1, c3: layer.frames.f1 } }]
    }
    const { stageId } = await createMotion({ root: lib.root, assetId }, { name: '걷기', description: '걷습니다.', frameCount: 3, loop: true })
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), stageId)
    const { source } = await readMotion(stage)
    await stage.createDraft(walk, 'tool:test', { inputs: [source], startedFrom: source })

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeClassicSettings(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(8000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '생쥐', exact: true }).click()
      await page.getByRole('button', { name: /부위/ }).first().click()
      await page.getByRole('button', { name: '동작', exact: true }).click()
      await page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: /걷기/ }).first().click()

      // 1: cut 3 picked on the motion screen opens in the editor.
      await page.getByRole('button', { name: '컷 3 보기' }).click()
      await shot(page, '1-motion-cut3')
      await page.getByRole('button', { name: '편집기에서 손질', exact: true }).click()
      await expect(page.locator('.ed-title')).toBeVisible()
      await expect(page.locator('.ed-cut-chip')).toContainText('컷 3 · ')
      await expect(page.locator('.ed-cut-chip')).toContainText('130ms')
      await shot(page, '1-editor-cut3')

      // 2: Return to the motion, then use the path's 「라이브러리」 to go to the library.
      await page.getByRole('button', { name: '동작으로 돌아가기', exact: true }).click()
      await expect(page.getByRole('heading', { name: /걷기/ }).first()).toBeVisible()
      await expect(page.getByRole('button', { name: '컷 3 보기' })).toBeVisible()
      await page.getByRole('button', { name: '편집기에서 손질', exact: true }).click()
      await expect(page.locator('.ed-title')).toBeVisible()
      await page.locator('.ed-crumb-link').click()
      await expect(page.getByRole('heading', { name: '시험 라이브러리' })).toBeVisible()
      await shot(page, '2-library')

      // 3: no 모형 yet: the warning's button opens the 손질 stage, whose top row has 「모형 단계 더하기」.
      await page.getByRole('button', { name: '생쥐', exact: true }).click()
      await page.getByRole('button', { name: /부위/ }).first().click()
      await page.getByRole('button', { name: '동작', exact: true }).click()
      await expect(page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: '동작 더 만들기' })).toHaveAttribute('aria-expanded', 'true')
      const offer = page.getByRole('form', { name: '내 동작에서' })
      await expect(offer.getByRole('button', { name: '이 캐릭터에 만들기' })).toBeDisabled()
      // No picker without a 모형, so 「동작 직접 설계하기」 stays open.
      await expect(page.getByRole('form', { name: '동작 직접 설계하기' }).getByRole('button', { name: '계획 작성' })).toBeVisible()
      await shot(page, '3-no-model')
      await offer.getByRole('button', { name: '모형 단계 더하기로 가기' }).click()
      await expect(page.getByRole('button', { name: '모형 단계 더하기' })).toBeVisible()
      await shot(page, '3-touch-add-model')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('U1: 몸 틀이 없는 직접 구성 리그는 「내 동작에서」가 부위 단계로 보낸다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-u1-custom-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const png = join(temp, 'base.png')
    const sample = blankImage(6, 6)
    setPixel(sample, 2, 2, LIGHT)
    await writeFile(png, encodePng(sample))
    const { assetId } = await importPicture(lib, png, { name: '게', palette: [DARK, RED, LIGHT] })
    const meta = join(lib.root, 'assets', assetId, 'meta.json')
    await writeFile(meta, JSON.stringify({ ...JSON.parse(await readFile(meta, 'utf8')), partRig: 'custom' }))
    const asset = await openAsset(lib, assetId)
    const { layer } = await readRigFolder({ rig: rigJson(), parts: PARTS }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
    const doc: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: 6, height: 6, palette: [DARK, RED, LIGHT], frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer] }
    const base = new StageStore<PixelDocument>(asset, '06-parts')
    await base.createDraft(doc, 'tool:test')
    await base.commitVersion('human')

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeClassicSettings(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(8000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '게', exact: true }).click()
      await page.getByRole('button', { name: /부위/ }).first().click()
      await page.getByRole('button', { name: '동작', exact: true }).click()
      const offer = page.getByRole('form', { name: '내 동작에서' })
      const makeForCharacter = offer.getByRole('button', { name: '이 캐릭터에 만들기' })
      await expect(makeForCharacter).toBeDisabled()
      await expect(makeForCharacter).toHaveAccessibleDescription(
        '모형에 쓸 몸 틀 없음 · 「부위로 몸 틀 초안 만들기」 → 「확정하고 캐릭터에 쓰기」 → 모형 확정')
      await expect(offer.getByRole('button', { name: '모형 단계 더하기로 가기' })).toHaveCount(0)
      await shot(page, '4-no-body')
      await offer.getByRole('button', { name: '부위 단계 열기' }).click()
      const make = page.getByRole('region', { name: '부위로 몸 틀' }).getByRole('button', { name: '부위로 몸 틀 초안 만들기' })
      await expect(make).toBeVisible()
      await make.scrollIntoViewIfNeeded()
      await shot(page, '4-parts-body')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('U1: 동작 고르기의 체크 상자는 제 글자 앞에, 「이 캐릭터에 만들기」는 주황 버튼, 직접 설계는 접혀 있다', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  test.setTimeout(300_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-u1-pick-'))
  try {
    const created = await createLibrary(join(temp, 'lib'), '시험')
    await quarterBiped(created, pythonPath!)
    const lib = await openLibrary(created.root)
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath, agyDraw: false }))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(15000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      const picker = page.getByRole('region', { name: '기본 동작으로 만들기' })
      await expect(picker).toBeVisible()
      // The box is on its words' line, just before them.
      const place = await picker.getByRole('checkbox', { name: '자동 정리 안 함' }).evaluate((input) => {
        const label = input.closest('label')!
        const text = Array.from(label.childNodes).find((node) => node.nodeType === 3 && node.textContent!.trim())!
        const range = input.ownerDocument.createRange()
        range.selectNodeContents(text)
        const t = range.getBoundingClientRect()
        const b = input.getBoundingClientRect()
        return { gap: t.left - b.right, dy: Math.abs((t.top + t.bottom) / 2 - (b.top + b.bottom) / 2) }
      })
      expect(place.gap).toBeGreaterThanOrEqual(0)
      expect(place.gap).toBeLessThan(16)
      expect(place.dy).toBeLessThan(6)
      const build = picker.getByRole('button', { name: '이 캐릭터에 만들기' })
      expect(await build.evaluate((node) => node.ownerDocument.defaultView!.getComputedStyle(node).backgroundColor)).toBe('rgb(251, 121, 77)')
      const own = page.locator('details.motion-fold')
      await expect(own).toContainText('동작 직접 설계하기')
      await expect(page.getByRole('button', { name: 'AI 초안 받기' })).toBeHidden()
      await shot(page, '3-picker')
      await own.locator('summary').click()
      // W55b: with a 모형 the words become an AI 초안; the empty plan stays as the small second way.
      await expect(page.getByRole('button', { name: 'AI 초안 받기' })).toBeVisible()
      await expect(page.getByRole('button', { name: '빈 계획으로 직접 쓰기' })).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
