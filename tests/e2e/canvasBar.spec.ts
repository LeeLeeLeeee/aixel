import { gameZoom } from '../../src/renderer/common/pictureZoom'
import { expect, test, type Page } from '@playwright/test'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { StageStore } from '../../src/core/stage'
import { hashJson } from '../../src/core/hash'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { appendDesignCandidates, confirmStage, createCharacter, openStage as readStage, pickCandidate } from '../../src/core/stages'
import { addDesignRender, versionRef } from '../../src/core/stages/state'
import { sceneSettingsHash } from '../../src/core/methods/scene/document'
import { importScene } from '../../src/core/methods/scene/import'
import type { PictureSet } from '../../src/shared/assetInputs'
import { SCENE_STAGES, type SceneDocument } from '../../src/shared/scene'
import { motionStageId } from '../../src/core/stages/motions'
import { tallCopy } from './w81AssetFixture'
import { lnFixture, onboarding } from './w74LnFixture'
import { expectMotion, openStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python', 'onboarding')

test.skip(!process.env.AIXEL_TEST_PYTHON || !existsSync(onboarding), '온보딩 사본과 시험용 Python 필요')
test.setTimeout(120_000)

const tools = (page: Page) => page.getByRole('toolbar', { name: '그림 도구' })
const doc = (page: Page) => page.getByRole('group', { name: '판', exact: true })
const version = (page: Page) => tools(page).getByRole('button', { name: /^판 ·/ })
const shot = async (page: Page, name: string): Promise<void> => {
  if (process.env.W100_B4_SHOTS) await page.screenshot({ path: join(process.env.W100_B4_SHOTS, name + '.png') })
}

const toggle = async (page: Page, name: string): Promise<void> => {
  const button = tools(page).getByRole('button', { name, exact: true })
  const before = await button.getAttribute('aria-pressed')
  expect(before).toMatch(/^(true|false)$/)
  await button.click()
  await expect(button).toHaveAttribute('aria-pressed', before === 'true' ? 'false' : 'true')
}

test('B4 동작의 기준 그림 비교, 단축키와 한 미리 보기 창', async () => {
  const { fixture, assetId, open } = await tallCopy('B4 동작', { keepMotions: true })
  try {
    const asset = await openAsset(fixture.library, assetId)
    const name = Object.keys(asset.meta.motions)[0]
    expect(name).toBeTruthy()
    await open(async (page) => {
      await page.setViewportSize({ width: 1280, height: 760 })
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      if (!(await tools(page).isVisible())) await openStage(page, name)
      await expectMotion(page, name)
      const bar = tools(page)
      await toggle(page, '검토 표시')
      await toggle(page, '검토 표시')
      const target = bar.getByRole('button', { name: /견줄 그림 · 기준 그림 2판/ })
      await expect(target).toBeVisible()
      await target.click()
      await bar.getByRole('button', { name: '기준 그림 2판', exact: true }).click()
      await bar.getByRole('button', { name: '밀어 보기', exact: true }).click()
      await expect(page.locator('[aria-label="그림 견주기"]')).toBeVisible()
      await bar.getByRole('button', { name: '겹쳐 보기', exact: true }).click()
      await expect(bar.getByRole('button', { name: '겹쳐 보기' })).toHaveAttribute('aria-pressed', 'true')
      await toggle(page, '바뀐 칸만')
      await expect(page.locator('.ed-ws-comparison .pic-cell-marks')).toHaveCount(1)
      await toggle(page, '바뀐 칸만')
      await expect(page.locator('.ed-ws-comparison .pic-cell-marks')).toHaveCount(0)
      await shot(page, 'motion-overlay')
      await page.keyboard.press('c')
      await expect(bar.getByRole('button', { name: '끔', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.press('c')
      await expect(bar.getByRole('button', { name: '밀어 보기', exact: true })).toHaveAttribute('aria-pressed', 'true')
      const off = bar.getByRole('button', { name: '끔', exact: true })
      await off.click()
      const colourTools = page.getByRole('navigation', { name: '도구', exact: true }).locator('button[aria-haspopup="menu"]').last()
      await colourTools.press('ArrowRight')
      await expect(page.getByRole('menu', { name: '색 도구' })).toBeVisible()
      await page.keyboard.press('c')
      await expect(off).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: '편집', exact: true }).click()
      await page.getByRole('menuitem', { name: /단축키/ }).click()
      const shortcuts = page.getByRole('dialog', { name: '단축키' })
      await expect(shortcuts).toBeVisible()
      await page.keyboard.press('c')
      await shortcuts.getByRole('button', { name: '닫기' }).click()
      await expect(off).toHaveAttribute('aria-pressed', 'true')
      await page.evaluate(() => {
        const input = document.createElement('input')
        input.setAttribute('aria-label', '단축키 시험 입력')
        document.body.append(input)
      })
      const input = page.getByRole('textbox', { name: '단축키 시험 입력' })
      await input.press('c')
      await expect(input).toHaveValue('c')
      await expect(off).toHaveAttribute('aria-pressed', 'true')
      await input.evaluate((el) => el.remove())
      for (const label of ['기준 그림 1판', '다음 컷 2', '시안']) {
        await bar.getByRole('button', { name: /^견줄 그림 ·/ }).click()
        await bar.getByRole('button', { name: label, exact: true }).click()
        await bar.getByRole('button', { name: '밀어 보기', exact: true }).click()
        await expect(page.locator('[aria-label="그림 견주기"]')).toContainText(label)
        await off.click()
      }
      const cuts = page.locator('.wt-cut')
      const pencil = page.getByRole('navigation', { name: '도구', exact: true }).getByRole('button', { name: /연필/ })
      await expect(pencil).toBeEnabled()
      await bar.getByRole('button', { name: /^견줄 그림 ·/ }).click()
      await bar.getByRole('button', { name: '다음 컷 2', exact: true }).click()
      await bar.getByRole('button', { name: '밀어 보기', exact: true }).click()
      await expect(pencil).toBeDisabled()
      await cuts.last().click()
      await expect(cuts.last()).toHaveAttribute('aria-pressed', 'true')
      await expect(off).toHaveAttribute('aria-pressed', 'true')
      await cuts.first().click()
      await expect(cuts.first()).toHaveAttribute('aria-pressed', 'true')
      await expect(off).toHaveAttribute('aria-pressed', 'true')
      await expect(pencil).toBeEnabled()
      await expect(bar.getByRole('button', { name: /^견줄 그림 ·/ })).not.toContainText('다음 컷')
      await version(page).click()
      await doc(page).getByText(/지난 실행/).click()
      await page.keyboard.press('Escape')
      const preview = bar.getByRole('combobox', { name: '미리 보기' })
      const game = page.locator('aside[aria-label="게임 크기"]')
      await game.getByRole('button', { name: '재생', exact: true }).click()
      await game.getByRole('button', { name: '멈춤', exact: true }).click()
      await preview.selectOption('base')
      await expect(page.locator('aside[aria-label="기준 그림"] img')).toBeVisible()
      await expect(game).toHaveCount(0)
      await preview.selectOption('design')
      await expect(page.getByRole('region', { name: '시안 창' })).toBeVisible()
      await expect(page.locator('aside[aria-label="기준 그림"]')).toHaveCount(0)
      await preview.selectOption('game')
      await expect(game).toBeVisible()
      await expect(page.getByRole('region', { name: '시안 창' })).toHaveCount(0)
      await shot(page, 'motion-game')
    })
  } finally {
    await fixture.dispose()
  }
})

test('B4 옛 동작의 게임 크기와 복원 전 작업본·확정 판을 확인한다', async () => {
  const { fixture, assetId, open } = await tallCopy('B4 옛 동작', { keepMotions: true })
  try {
    const asset = await openAsset(fixture.library, assetId)
    const name = Object.keys(asset.meta.motions)[0]
    const store = new StageStore<PixelDocument>(asset, motionStageId(asset.meta.motions[name]))
    const current = await store.readDraft()
    const confirmed = await store.latestVersion() ?? await store.commitVersion('human', current.origin?.inputs)
    const draft = await store.replaceDraft({
      ...current.document,
      width: confirmed.document.width + 1
    }, 'human', current.origin ?? { inputs: confirmed.inputs, startedFrom: null }, current)
    const versions = await store.listVersions()
    const versionBytes = () => Promise.all(versions.map((n) => readFile(join(store.dir, 'versions', `v${n}.json`))))
    const confirmedBefore = await versionBytes()
    await open(async (page) => {
      await page.setViewportSize({ width: 1280, height: 760 })
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      if (!(await tools(page).isVisible())) await openStage(page, name)
      await expectMotion(page, name)
      await tools(page).getByRole('combobox', { name: '미리 보기' }).selectOption('game')
      const game = page.getByRole('complementary', { name: '게임 크기' })
      await expect(game).toContainText('1배')
      // The other picture is as large as in the game window on this monitor.
      const { times, zoom } = gameZoom(await page.evaluate(() => ({ width: screen.availWidth, height: screen.availHeight, ratio: devicePixelRatio })))
      await expect(game).toContainText(`게임 ${times}배`)
      const scales = game.locator('figure img')
      const dimensions = () => scales.evaluateAll((elements: HTMLImageElement[]) => elements.map((img) => {
        const { width, height } = img.getBoundingClientRect()
        return [img.naturalWidth, img.naturalHeight, width, height]
      }))
      const scaled = (width: number, height: number) => [[width, height, width, height], [width, height, width * zoom, height * zoom]]
      await expect.poll(dimensions).toEqual(scaled(draft.document.width, draft.document.height))
      await version(page).click()
      await doc(page).getByRole('button', { name: `${confirmed.version}판`, exact: true }).click()
      const archived = page.locator('img.ed-ws-archived')
      await expect(archived).toBeVisible()
      await expect.poll(dimensions).toEqual(scaled(confirmed.document.width, confirmed.document.height))
      const archiveSrc = (await archived.getAttribute('src'))!
      await expect(scales.first()).toHaveAttribute('src', archiveSrc)
      await expect(scales.last()).toHaveAttribute('src', archiveSrc)
      await shot(page, 'motion-archived-game')
      await version(page).click()
      await doc(page).getByText('안에 남은 기록', { exact: true }).click()
      const records = doc(page).getByRole('table')
      await expect(records).toBeVisible()
      await expect(records).toContainText(`${confirmed.version}판`)
      page.once('dialog', (dialog) => dialog.accept())
      await doc(page).getByRole('button', { name: '이 판으로 새 작업본' }).click()
      await expect(version(page)).toContainText('작업본')
      const restored = await store.readDraft()
      expect(restored.origin?.startedFrom).toMatchObject({ version: confirmed.version, hash: confirmed.documentHash })
      expect(restored.document).toEqual(confirmed.document)
      expect(restored.history).toEqual({ done: [], undone: [] })
      expect(JSON.parse(await readFile(join(store.dir, 'attempts', `${hashJson(draft)}.json`), 'utf8'))).toEqual(draft)
      expect(await store.listVersions()).toEqual(versions)
      expect(await versionBytes()).toEqual(confirmedBefore)
    })
  } finally {
    await fixture.dispose()
  }
})

test('B4 동작 판에서 다른 에셋의 시안 렌더와 카메라 기록을 읽는다', async () => {
  const { fixture, assetId, open } = await tallCopy('B4 렌더 기록', { keepMotions: true })
  try {
    const { library } = fixture
    const source = await importScene(library, {
      file: resolve('tests/fixtures/m9-3d/Kenney-character-a.glb'), name: '3D 원본'
    })
    for (const stageId of [SCENE_STAGES.model, SCENE_STAGES.materials, SCENE_STAGES.camera]) {
      const target = { root: library.root, assetId: source.meta.assetId, stageId }
      await confirmStage(target, (await readStage(target)).draft!.documentHash)
    }
    const camera = await new StageStore<SceneDocument>(source, SCENE_STAGES.camera).readVersion(1)
    const scene = camera.document
    const input = { assetId: source.meta.assetId, stageId: SCENE_STAGES.camera, version: camera.version, hash: camera.documentHash }
    const { width, height } = scene.renderSettings.canvas
    const image = blankImage(width, height)
    for (let y = 20; y < 90; y++) for (let x = 40; x < 80; x++) setPixel(image, x, y, '#0044cc')
    const blob = { hash: (await source.blobs.put(encodePng(image), 'png')).hash, ext: 'png' as const }
    const take = scene.takes[0]
    const pictureSet: PictureSet = {
      schemaVersion: 1, view: scene.camera.view, baseDirection: scene.camera.baseDirection,
      canvas: scene.renderSettings.canvas, anchor: scene.renderSettings.anchor, loop: false,
      directions: scene.camera.directions.map(({ id }) => ({ id, frames: take.frames.map((frame) => ({ ...frame, blob })) }))
    }
    const render: NonNullable<SceneDocument['render']> = {
      takeId: take.id, input, settingsHash: sceneSettingsHash(scene), pictureSet, pictureSetHash: hashJson(pictureSet),
      renderer: { name: 'fixture', version: '1' }, context: { webglRenderer: 'fixture', pixelRatio: 1, antialiasSamples: 0 },
      cuts: scene.camera.directions.map(({ id: direction }) => ({ direction, frame: 0, projection: {
        bounds: { left: 40, top: 20, right: 80, bottom: 90 }, anchor: scene.renderSettings.anchor, depthClipped: false
      } }))
    }
    const store = new StageStore<SceneDocument>(source, SCENE_STAGES.render)
    const origin = { inputs: [input], startedFrom: input }
    const first = await store.createDraft({ ...scene, render }, 'human', origin)
    const rendered = await store.commitVersion('human')
    await store.replaceDraft({ ...scene, render: { ...render, renderer: { name: 'fixture', version: '2' } } }, 'human', origin, first)
    expect((await store.commitVersion('human')).version).toBe(2)

    const asset = await openAsset(library, assetId)
    const design = { root: library.root, assetId, stageId: '01-design' }
    const { baseDirection: direction } = pictureSet
    const seeded = await addDesignRender(design, {
      assetId: source.meta.assetId, stageId: rendered.stageId, version: rendered.version, hash: rendered.documentHash
    }, { design: { direction, frame: 0 }, directions: [{ id: direction, frames: [{ frame: 0, durationMs: 100 }] }], loop: false })
    const picked = await pickCandidate(design, seeded.design!.candidates.at(-1)!.id)
    await confirmStage(design, picked.draft!.documentHash)
    const designVersion = (await new StageStore<PixelDocument>(asset, design.stageId).latestVersion())!
    const name = Object.keys(asset.meta.motions)[0]
    const motion = new StageStore<PixelDocument>(asset, motionStageId(asset.meta.motions[name]))
    const draft = await motion.readDraft()
    const inputs = [...(draft.origin?.inputs ?? []), versionRef(asset, designVersion)]
    await motion.replaceDraft(draft.document, 'human', { ...draft.origin, inputs, startedFrom: draft.origin?.startedFrom ?? null }, draft)
    const archived = await motion.commitVersion('human', inputs)

    await open(async (page) => {
      await page.setViewportSize({ width: 1280, height: 760 })
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      if (!(await tools(page).isVisible())) await openStage(page, name)
      await expectMotion(page, name)
      for (const number of [null, archived.version]) {
        await version(page).click()
        if (number !== null) {
          await doc(page).getByRole('button', { name: `${number}판`, exact: true }).click()
          await expect(version(page)).toContainText(`${number}판`)
          await version(page).click()
        }
        await doc(page).getByText('안에 남은 기록', { exact: true }).click()
        const records = doc(page).getByRole('table')
        const renderedRow = records.getByRole('row', { name: /3D 원본 · 렌더/ })
        await expect(renderedRow).toContainText('1판')
        await expect(renderedRow).toContainText('사람이 확정')
        await expect(renderedRow).not.toContainText('2판')
        await renderedRow.getByText('1판', { exact: true }).click()
        await expect(renderedRow.getByRole('img')).toHaveAttribute('src', `data:image/png;base64,${encodePng(image).toString('base64')}`)
        await expect(records.getByRole('row', { name: /3D 원본 · 조명과 카메라/ })).toContainText('사람이 확정')
        await version(page).click()
        await expect(doc(page)).toHaveCount(0)
      }
    })
  } finally {
    await fixture.dispose()
  }
})

test('B4 옛 손질 그림과 기록을 열고 그 판으로 새 작업본을 만든다', async () => {
  const { fixture, assetId, open } = await tallCopy('B4 옛 판')
  try {
    const asset = await openAsset(fixture.library, assetId)
    const store = new StageStore(asset, '04-touch')
    const previous = await store.readDraft()
    const confirmed = await Promise.all((await store.listVersions()).map((n) => store.readVersion(n)))
    const state = await readCharacterTasks({ root: fixture.library.root, assetId })
    const old = state.tasks.find(({ id }) => id === 'pixel')?.versions.find(({ representative }) => representative.version === 1)?.representative.preview
    expect(old).toBeTruthy()
    await open(async (page) => {
      await page.setViewportSize({ width: 1280, height: 760 })
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openStage(page, /^손질$/)
      await version(page).click()
      await doc(page).getByText('안에 남은 기록', { exact: false }).first().click()
      await doc(page).getByRole('button', { name: '1판', exact: true }).first().click()
      await expect(version(page)).toContainText('1판')
      await expect.poll(() => page.locator('.ws-canvas .task-picture img').evaluateAll((images, expected) => images.some((image) => image.getAttribute('src') === expected), old)).toBe(true)
      await version(page).click()
      await shot(page, 'history')
      await doc(page).getByRole('button', { name: '이 판으로 새 작업본' }).click()
      await page.locator('.ws-next').filter({ hasText: '보관하고 1판에서 다시 시작' }).click()
      await expect.poll(async () => (await store.readDraft()).origin?.startedFrom).toMatchObject({ version: 1 })
      await expect(version(page)).toContainText('작업본')
      expect(JSON.parse(await readFile(join(store.dir, 'attempts', `${hashJson(previous)}.json`), 'utf8'))).toEqual(previous)
      expect(await Promise.all((await store.listVersions()).map((n) => store.readVersion(n)))).toEqual(confirmed)
    })
  } finally {
    await fixture.dispose()
  }
})

test('B4 관절과 부위에서 표시와 검사 미리 보기를 바꾼다', async () => {
  const { fixture, open } = await tallCopy('B4 몸')
  try {
    await open(async (page) => {
      await page.setViewportSize({ width: 1280, height: 760 })
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openStage(page, /^관절$/)
      await toggle(page, '모형')
      await toggle(page, '관절 점')
      await tools(page).getByRole('button', { name: '더 보기' }).click()
      await tools(page).getByRole('combobox', { name: '미리 보기' }).selectOption('rig')
      const overlap = page.locator('aside[aria-label="모형과 손질 그림"] img')
      await expect(overlap).toBeVisible()
      await expect(overlap).toHaveAttribute('src', /^data:image\/png;base64,/)
      await expect.poll(() => overlap.evaluate((img: HTMLImageElement) => img.naturalWidth * img.naturalHeight)).toBeGreaterThan(0)
      await shot(page, 'joints')
      await openStage(page, /^부위$/)
      await toggle(page, '부위 색')
      await toggle(page, '가려진 픽셀')
      await tools(page).getByRole('button', { name: '더 보기' }).click()
      await toggle(page, '부위 경계')
      await toggle(page, '관절 점')
      await tools(page).getByRole('combobox', { name: '미리 보기' }).selectOption('rig')
      await expect(page.locator('aside[aria-label="꺾어 보기"]')).toBeVisible()
      await shot(page, 'parts')
    })
  } finally {
    await fixture.dispose()
  }
})

test('B4 특징 상자 표시를 바꾼다', async () => {
  const { fixture, open } = await tallCopy('B4 특징')
  try {
    await open(async (page) => {
      await page.setViewportSize({ width: 1280, height: 760 })
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openStage(page, /^남길 특징$/)
      await toggle(page, '특징 상자')
      await toggle(page, '특징 상자')
      await shot(page, 'features')
    })
  } finally {
    await fixture.dispose()
  }
})


test('B4 개선 결과가 없는 시안도 보이고, 판을 바꾸기 전에 저장하지 않은 지우개를 확인한다', async () => {
  const f = await lnFixture('B4 시안')
  try {
    const { asset } = await createCharacter(f.library.root, { name: '지우개 시험', request: '작은 캐릭터', gameId: null })
    const target = { root: f.library.root, assetId: asset.meta.assetId, stageId: '01-design' }
    const picture = blankImage(32, 32)
    for (let y = 8; y < 27; y++) for (let x = 11; x < 22; x++) setPixel(picture, x, y, '#0044cc')
    const bytes = encodePng(picture)
    const candidates = await appendDesignCandidates(target, [{ bytes }, { bytes }, { bytes }])
    for (const candidate of candidates.slice(0, 2)) {
      await confirmStage(target, (await pickCandidate(target, candidate.id)).draft!.documentHash)
    }
    await pickCandidate(target, candidates[2].id)
    await f.run(async (page) => {
      await page.getByRole('button', { name: '지우개 시험', exact: true }).click()
      await openStage(page, /^이미지 개선$/)
      const shown = page.locator('.dw-pictures img').first()
      await expect(shown).toHaveAttribute('src', /^data:image\/png;base64,/)
      const original = (await shown.getAttribute('src'))!
      const overlay = tools(page).getByRole('button', { name: '겹쳐 보기', exact: true })
      await expect(overlay).toBeEnabled()
      await overlay.click()
      await expect(shown).toHaveAttribute('src', original)
      await openStage(page, /^시안$/)
      await page.getByRole('button', { name: '지우개', exact: true }).click()
      const canvas = page.getByLabel('시안 3 지우개')
      const box = (await canvas.boundingBox())!
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      const undo = page.getByRole('button', { name: '되돌리기', exact: true })
      await expect(undo).toBeEnabled()
      await version(page).click()
      const old = doc(page).getByRole('button', { name: '디자인 1판', exact: true })
      const [discard] = await Promise.all([
        page.waitForEvent('dialog').then(async (dialog) => {
          const message = dialog.message()
          await dialog.dismiss()
          return message
        }),
        old.click()
      ])
      expect(discard).toBe('붓으로 고친 곳이 남아 있습니다. 버리고 다른 그림을 볼까요?')
      await expect(canvas).toBeVisible()
      await expect(undo).toBeEnabled()
      page.once('dialog', (dialog) => dialog.accept())
      await old.click()
      await expect(canvas).toHaveCount(0)
      await expect(version(page)).toContainText('1판')
    })
  } finally {
    await f.dispose()
  }
})

test('W144 동작 검사를 못 하면 「다시 검사」 위에 까닭이 나오고, 다시 검사하면 사라진다', async () => {
  const { fixture, assetId, open } = await tallCopy('W144 동작 검사', { keepMotions: true })
  try {
    const { library, userData } = fixture
    const name = Object.keys((await openAsset(library, assetId)).meta.motions)[0]
    const settings = join(userData, 'stage-settings.json')
    const saved = await readFile(settings, 'utf8')
    await open(async (page) => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      if (!(await tools(page).isVisible())) await openStage(page, name)
      await expectMotion(page, name)
      await page.locator('.ws-checks-btn').click()
      const list = page.getByRole('dialog', { name: '검사 목록' })
      const again = list.getByRole('button', { name: '다시 검사', exact: true })
      await writeFile(settings, JSON.stringify({ ...JSON.parse(saved), pythonPath: '/nonexistent/python' }))
      await again.click()
      await expect(list.getByText('검사 실패 · 그림 도구(Pillow, NumPy)가 있는 Python이 필요합니다.', { exact: true })).toBeVisible({ timeout: 20_000 })
      await writeFile(settings, saved)
      await again.click()
      await expect.poll(() => page.evaluate(async ({ root, assetId }) => (await window.aixelRuns.assetRuns(root, assetId))[0].state,
        { root: library.root, assetId }), { timeout: 30_000 }).toBe('done')
      await expect(list.getByText(/검사 실패/)).toHaveCount(0)
    })
  } finally {
    await fixture.dispose()
  }
})
