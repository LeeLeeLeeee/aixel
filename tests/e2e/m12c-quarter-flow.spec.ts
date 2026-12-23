import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { cp, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { initialFit, mannequinChanges, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter, JOINTS, PARTS, TOUCH } from '../../src/core/stages/character'
import { exportStageOf } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { MANNEQUIN_STAGE, numberText, type MannequinFit } from '../../src/shared/mannequin'
import { toStageScreen, toTaskScreen, waitForTaskScreen } from './stageScreen'
import { prepareTaskFixture, writeTestSettings } from './taskFixture'

/** A figure standing on x 26..37 holding a book out to its right: the feet are under x 32, the painted box's middle is 39. */
async function bookHolder(lib: Library, name = '책 든 사람'): Promise<string> {
  const image = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
  for (let y = 24; y < 36; y++) for (let x = 38; x < 52; x++) setPixel(image, x, y, '#14121a')
  const { asset } = await createCharacter(lib.root, { name, request: '책을 든 사람', gameId: 'q' })
  const store = new StageStore<PixelDocument>(asset, '04-touch')
  await store.createDraft(pixelDocument(64, 64, ['#c0602e', '#14121a'], await asset.blobs.put(encodePng(image), 'png')), 'human', { inputs: [], startedFrom: null })
  await store.commitVersion('human')
  return asset.meta.assetId
}

async function savedFit(lib: Library, assetId: string): Promise<MannequinFit> {
  const store = new StageStore<PixelDocument>(await openAsset(lib, assetId), MANNEQUIN_STAGE)
  return mannequinLayer((await store.readDraft()).document)!.layer.mannequin
}

test('M12c 부위 리그 없는 쿼터뷰 캐릭터: 몸 구조 고르기, 04에 맞추기, 각도 고르기, 모형 확정, 부위 리그 더하기', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m12c-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
  }
  try {
    const lib = await createLibrary(join(temp, 'lib'), 'M12c 시험')
    // AIXEL_E2E_M12C_HERO: an asset folder of a library copy (a migrated character without a part rig), copied in.
    const source = process.env.AIXEL_E2E_M12C_HERO
    let assetId: string
    if (source) {
      await cp(join(dirname(dirname(source)), 'profiles'), join(lib.root, 'profiles'), { recursive: true })
      await cp(source, join(lib.root, 'assets', basename(source)), { recursive: true })
      assetId = basename(source)
    } else {
      await writeJsonAtomic(join(lib.root, 'profiles', 'q.json'), {
        schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
        palette: null, style: null, characters: [], items: []
      })
      assetId = await bookHolder(lib)
    }
    const name = (await openAsset(lib, assetId)).meta.name

    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (label: string) => page.getByRole('button', { name: label, exact: true })

      // 몸 구조 고르기: the 04 of a character without a part rig asks for the 모형's body.
      await button(name).click()
      await toStageScreen(page, '손질')
      const body = page.getByLabel('모형 몸 틀')
      await expect(body).toBeEnabled()
      await expect(body).toHaveValue(/^humanoid@/)
      await expect(button('부위 리그 더하기')).toHaveCount(0)
      // The 직접 구성 rig asks first, since it takes the 모형 button away (M12d 리뷰 중간 1); backing out keeps both.
      await button('몸 틀 없이 부위 리그 더하기').click()
      await expect(page.getByText('「모형 단계 더하기」가 사라지고 되돌릴 수 없습니다', { exact: false })).toBeVisible()
      await shot(page, 'm12c-01a-custom-rig-ask')
      await button('그만두기').click()
      expect((await openAsset(lib, assetId)).meta.partRig).toBeUndefined()
      await expect(button('몸 틀 없이 부위 리그 더하기')).toBeVisible()
      await shot(page, 'm12c-01-body-choice')
      await button('모형 단계 더하기').click()
      await expect(page.locator('.strip-box[title="모형"]')).toBeVisible()
      await expect(page.locator('.strip-box[title="관절"]')).toHaveCount(0)
      const added = (await openAsset(lib, assetId)).meta
      expect(added.partRig).toBeUndefined()
      expect(added.bodyPlan?.id).toBe('humanoid')
      expect(await exportStageOf(await openAsset(lib, assetId))).toBe('04-touch')

      // 04에 맞추기 and the height angle, without a direction set.
      await page.locator('.strip-box[title="모형"]').click()
      await button('모형 맞추기').click()
      await expect(page.locator('h1')).toHaveText('모형 맞추기')
      await button('몸 전체').click()
      const angles = page.locator('summary', { hasText: '손질 그림을 보는 방향' })
      await angles.click()
      await expect(page.locator('.mq-elevation:visible')).toHaveCount(4)
      await expect(page.getByText('방향 그림 가이드와 부위에 적용')).toBeVisible()
      await expect(page.getByRole('button', { name: /30° · 지금/ })).toBeDisabled()
      const first = await savedFit(lib, assetId)
      expect(first.view.elevation).toBe(30)
      // Under the feet (x 32), not the painted box's middle (39).
      if (!source) expect(Math.abs(first.ground.x - 32)).toBeLessThan(2)
      await shot(page, 'm12c-02-model-angles')

      // A hand-moved ground stays where it is when another angle is picked. M15a: the ground is the white cross on the
      // large overlay, dragged 2 cells left (it stops on half cells); the drag is one edit.
      const zoom = Number((await page.locator('.mq-handles canvas.mq-guide').getAttribute('aria-label'))!.match(/(\d+)배/)![1])
      const pullBy = async (name: string, dx: number, dy: number): Promise<void> => {
        const box = (await page.getByRole('button', { name, exact: true }).boundingBox())!
        const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + dx, y + dy, { steps: 5 })
        await page.mouse.up()
      }
      const moved = first.ground.x - 2
      await pullBy('바닥 기준점', -2 * zoom, 0)
      await expect.poll(async () => (await savedFit(lib, assetId)).ground.x).toBe(moved)
      expect((await savedFit(lib, assetId)).ground.y).toBe(first.ground.y)
      await expect(page.locator('.mq-history')).toContainText('바닥 기준점')
      // The ↕ over the head: pulled up, the model grows about its ground point; 되돌리기 takes the drag back at once.
      await pullBy('크기', 0, -4 * zoom)
      await expect.poll(async () => (await savedFit(lib, assetId)).scale).toBeGreaterThan(first.scale)
      expect((await savedFit(lib, assetId)).ground.x).toBe(moved)
      await shot(page, 'm12c-02b-model-handles')
      await button('되돌리기').click()
      await expect.poll(async () => (await savedFit(lib, assetId)).scale).toBe(first.scale)
      // Turning the wheel over the overlay is one edit for the whole turn.
      const overlay = (await page.locator('.mq-handles').boundingBox())!
      await page.mouse.move(overlay.x + overlay.width / 2, overlay.y + overlay.height / 2)
      for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -100)
      await expect.poll(async () => (await savedFit(lib, assetId)).scale).toBeGreaterThan(first.scale)
      await button('되돌리기').click()
      await expect.poll(async () => (await savedFit(lib, assetId)).scale).toBe(first.scale)
      expect((await savedFit(lib, assetId)).ground.x).toBe(moved)
      // Pointing at a 체형 chip right after a wheel turn only previews it: the wheel's scale is saved, the chip is not.
      await page.mouse.move(overlay.x + overlay.width / 2, overlay.y + overlay.height / 2)
      await page.mouse.wheel(0, -100)
      const bodySection = page.locator('summary', { hasText: '체형' })
      await bodySection.click()
      await page.getByRole('group', { name: '머리 높이' }).getByRole('button').first().hover()
      await expect.poll(async () => (await savedFit(lib, assetId)).scale).toBeGreaterThan(first.scale)
      expect((await savedFit(lib, assetId)).body).toEqual(first.body)
      await button('되돌리기').click()
      await expect.poll(async () => (await savedFit(lib, assetId)).scale).toBe(first.scale)
      // U6: a focused handle moves with the arrow keys; a run of keys is one edit, saved once the keys rest.
      await button('크기').focus()
      for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowUp')
      await expect.poll(async () => (await savedFit(lib, assetId)).scale).toBeGreaterThan(first.scale)
      await button('되돌리기').click()
      await expect.poll(async () => (await savedFit(lib, assetId)).scale).toBe(first.scale)
      await button('바닥 기준점').focus()
      // Left half a cell, then right 5 with Shift: the two keys are one edit.
      await page.keyboard.press('ArrowLeft')
      await page.keyboard.press('Shift+ArrowRight')
      await expect.poll(async () => (await savedFit(lib, assetId)).ground.x).toBe(moved + 4.5)
      await button('되돌리기').click()
      await expect.poll(async () => (await savedFit(lib, assetId)).ground.x).toBe(moved)
      // Advance past the keyboard save timer without waiting in real time.
      await page.clock.install()
      const toolState = page.locator('.mq-tool-state')
      // U6 리뷰 1: a held key is one edit saved after the keyup, and the handle keeps the focus through the save.
      await button('크기').focus()
      await page.keyboard.down('ArrowUp')
      await page.clock.runFor(700)
      await expect(toolState).toHaveText('미리 보기 · Esc로 취소')
      expect((await savedFit(lib, assetId)).scale).toBe(first.scale)
      await page.keyboard.up('ArrowUp')
      await expect.poll(async () => (await savedFit(lib, assetId)).scale).toBeGreaterThan(first.scale)
      await expect(button('되돌리기')).toBeEnabled()
      await expect(button('크기')).toBeFocused()
      await shot(page, 'm12c-02c-key-saved-focus')
      await page.keyboard.press('ControlOrMeta+z')
      await expect.poll(async () => (await savedFit(lib, assetId)).scale).toBe(first.scale)
      // 리뷰 2: Esc throws the unsaved key value away; nothing is saved later.
      await button('크기').focus()
      await page.keyboard.press('ArrowUp')
      await page.keyboard.press('Escape')
      await page.clock.runFor(700)
      await expect(toolState).toHaveText('작업본')
      expect((await savedFit(lib, assetId)).scale).toBe(first.scale)
      // 리뷰 4: 되돌리기 before the save drops only the unsaved value; the saved ground move stays.
      await button('바닥 기준점').focus()
      await page.keyboard.press('ArrowRight')
      await expect.poll(async () => (await savedFit(lib, assetId)).ground.x).toBe(moved + 0.5)
      await expect(button('되돌리기')).toBeEnabled()
      await button('크기').focus()
      await page.keyboard.press('ArrowUp')
      await page.keyboard.press('ControlOrMeta+z')
      await page.clock.runFor(700)
      await expect(toolState).toHaveText('작업본')
      expect((await savedFit(lib, assetId)).scale).toBe(first.scale)
      expect((await savedFit(lib, assetId)).ground.x).toBe(moved + 0.5)
      await button('되돌리기').click()
      await expect.poll(async () => (await savedFit(lib, assetId)).ground.x).toBe(moved)
      // With the head above the picture the ↕ waits at the top edge; a small pull up grows the model a little, never shrinks it.
      await pullBy('바닥 기준점', 0, -(first.ground.y - 4) * zoom)
      await expect.poll(async () => (await savedFit(lib, assetId)).ground.y).toBeLessThan(5)
      await pullBy('크기', 0, -1 * zoom)
      await expect.poll(async () => (await savedFit(lib, assetId)).scale).toBeGreaterThan(first.scale)
      expect((await savedFit(lib, assetId)).scale).toBeLessThan(first.scale * 1.1)
      await button('되돌리기').click()
      await expect.poll(async () => (await savedFit(lib, assetId)).scale).toBe(first.scale)
      await button('되돌리기').click()
      await expect.poll(async () => (await savedFit(lib, assetId)).ground.y).toBe(first.ground.y)
      expect((await savedFit(lib, assetId)).ground.x).toBe(moved)
      await bodySection.click()
      await page.locator('.mq-elevation', { hasText: '40°' }).click()
      await expect.poll(async () => (await savedFit(lib, assetId)).view.elevation).toBe(40)
      expect((await savedFit(lib, assetId)).ground.x).toBe(moved)

      // 리뷰 3: leaving right after an arrow key saves the value first.
      await button('바닥 기준점').focus()
      await page.keyboard.press('ArrowRight')
      await button('단계 화면으로').click()
      await expect(page.locator('.stage-title h1')).toHaveText('모형')
      await expect.poll(async () => (await savedFit(lib, assetId)).ground.x).toBe(moved + 0.5)
      await button('모형 맞추기').click()
      await expect(page.locator('h1')).toHaveText('모형 맞추기')

      await button('몸 전체').click()

      // M18c: when that save is refused (the draft changed elsewhere meanwhile), the editor stays and says what was not saved.
      await button('바닥 기준점').focus()
      await page.keyboard.down('ArrowRight')
      const other = new StageStore<PixelDocument>(await openAsset(lib, assetId), MANNEQUIN_STAGE)
      const otherDraft = await other.readDraft()
      const otherFit = mannequinLayer(otherDraft.document)!.layer.mannequin
      await other.applyEdit({ author: 'human', reason: '다른 곳에서 크기 변경', baseHash: documentHash(otherDraft.document),
        changes: mannequinChanges(otherDraft.document, [{ path: ['scale'], before: otherFit.scale, after: otherFit.scale + 1 }]) })
      await button('단계 화면으로').click()
      await expect(page.getByText('저장하지 못함', { exact: false })).toBeVisible()
      await shot(page, 'm18c-leave-refused')
      await page.keyboard.up('ArrowRight')
      await expect(page.locator('h1')).toHaveText('모형 맞추기')
      await expect(page.getByText(`저장하지 못함 · 바닥 기준점 ${numberText(moved + 1)}, `, { exact: false })).toBeVisible()
      await expect(page.getByText('그사이 작업본이 바뀌었습니다', { exact: false })).toBeVisible()
      // The editor reads the changed draft: the other size stays, the ground point is the saved one.
      await expect(page.locator('.mq-read').filter({ hasText: '크기' }).locator('output')).toHaveText(`몸 높이 1 = ${numberText(otherFit.scale + 1)}픽셀`)
      expect((await savedFit(lib, assetId)).ground.x).toBe(moved + 0.5)

      // 04에 맞추기 puts it back under the feet; then the 30° the game's tiles are drawn at. M50: the view is 40° now, and
      // the 자리 맞춤 searches the place across for that view, so it lands within two cells of the first draft's.
      await button('손질 그림에 맞추기').click()
      await expect.poll(async () => Math.abs((await savedFit(lib, assetId)).ground.x - first.ground.x)).toBeLessThan(2)
      await angles.click()
      await page.locator('.mq-elevation', { hasText: '30°' }).click()
      await page.getByRole('heading', { name: '모형 맞추기' }).hover()
      await expect.poll(async () => (await savedFit(lib, assetId)).view.elevation).toBe(30)
      await expect(button('판 확정')).toBeEnabled({ timeout: 10_000 })
      await button('판 확정').click()
      await expect(button('부위 만들기 열기')).toBeVisible({ timeout: 10_000 })
      await shot(page, 'm12c-03-model-confirmed')

      // 900px: no sideways scroll, the angle choices and 판 확정 stay on screen.
      await page.setViewportSize({ width: 900, height: 900 })
      expect(await page.evaluate(() => {
        const root = (globalThis as unknown as { document: { documentElement: { scrollWidth: number; clientWidth: number } } }).document.documentElement
        return root.scrollWidth <= root.clientWidth
      })).toBe(true)
      await expect(button('판 확정')).toBeInViewport()
      await shot(page, 'm12c-04-model-900')
      await page.setViewportSize({ width: 1440, height: 900 })

      // 부위 리그 더하기: 05 and 06 join; the bundle still goes out from 04 until 06 is confirmed.
      expect((await button('부위 만들기 열기').boundingBox())!.height).toBeGreaterThanOrEqual(36)
      await button('부위 만들기 열기').click()
      await expect(page.locator('.stage-title h1')).toHaveText('모형')
      await button('부위 리그 더하기').click()
      await expect(page.locator('.strip-box[title="관절"]')).toBeVisible()
      await expect(page.locator('.strip-box[title="부위"]')).toBeVisible()
      await expect(button('부위 리그 더하기')).toHaveCount(0)
      const rigged = await openAsset(lib, assetId)
      expect(rigged.meta).toMatchObject({ partRig: 'biped', partRigAdded: true, mannequin: true })
      expect(await exportStageOf(rigged)).toBe('04-touch')
      await shot(page, 'm12c-05-part-rig-added')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('W74 E04a · 옛 모형을 편집기와 단계 화면에서 각각 단독 확정한다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('모형 단독 확정')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = fixture.library
    await writeJsonAtomic(join(lib.root, 'profiles', 'q.json'), {
      schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
      palette: null, style: null, characters: [], items: []
    })
    const editorName = '편집기 책 든 사람'
    const stageName = '단계 책 든 사람'
    const editorId = await bookHolder(lib, editorName)
    const stageId = await bookHolder(lib, stageName)

    await writeTestSettings(fixture.userData)
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    for (const [name, assetId] of [[editorName, editorId], [stageName, stageId]]) {
      await button(name).click()
      await toStageScreen(page, '손질')
      await button('모형 단계 더하기').click()
      await toStageScreen(page, '모형')
      await button('모형 맞추기').click()
      await expect(page.getByRole('heading', { level: 1, name: '모형 맞추기' })).toBeVisible()
      const asset = await openAsset(lib, assetId)
      const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
      expect(await model.listVersions()).toEqual([])
      const before = (await savedFit(lib, assetId)).scale
      await button('몸 전체').click()
      await button('크기').focus()
      await page.keyboard.press('ArrowUp')
      await expect.poll(async () => (await savedFit(lib, assetId)).scale).toBeGreaterThan(before)
      const edited = documentHash((await model.readDraft()).document)

      const confirm = button(name === editorName ? '판 확정' : '1판으로 확정')
      if (name === stageName) await button('단계 화면으로').click()
      await expect(confirm).toBeEnabled()
      expect((await confirm.boundingBox())!.height).toBeGreaterThanOrEqual(36)
      await confirm.click()
      await expect.poll(() => model.listVersions()).toEqual([1])
      expect((await model.readVersion(1)).documentHash).toBe(edited)
      expect((await openAsset(lib, assetId)).meta.partRig).toBeUndefined()
      expect(await new StageStore(asset, JOINTS).listVersions()).toEqual([])
      expect(await new StageStore(asset, PARTS).listVersions()).toEqual([])
      if (name === editorName) {
        await expect(button('부위 만들기 열기')).toBeVisible()
        await button('부위 만들기 열기').click()
      }
      await expect(button('부위 리그 더하기')).toBeEnabled()
      if (name === editorName) await button('라이브러리').first().click()
    }
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

async function poseModelForTol(lib: Library, onboarding: boolean) {
  const asset = onboarding
    ? await openAsset(lib, '00723f12-9a8b-412b-bc1b-18983ca3c78c')
    : (await createCharacter(lib.root, {
      name: '톨', request: '사람', gameId: null, partRig: 'biped', mannequin: true
    })).asset
  const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  const touch = new StageStore<PixelDocument>(asset, TOUCH)
  if (!onboarding) {
    const image = blankImage(64, 64)
    for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
    const document = pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(image), 'png'))
    await touch.createDraft(document, 'human')
    const ref = versionRef(asset, await touch.commitVersion('human'))
    const fit = initialFit('humanoid', { azimuth: 270, elevation: 0 }, image)
    await model.createDraft({ ...document, layers: [...document.layers, {
      id: 'model', name: '모형', kind: 'rig-part', visible: true, parts: [], shapes: [], frames: {}, mannequin: fit
    }] }, 'human', { inputs: [ref], startedFrom: ref })
    const modelRef = versionRef(asset, await model.commitVersion('human'))
    // W132: a 모형 is confirmed with its 관절 and 부위 only on a character that has 부위 already.
    const parts = new StageStore<PixelDocument>(asset, PARTS)
    await parts.createDraft(document, 'human', { inputs: [ref, modelRef], startedFrom: modelRef })
    await parts.commitVersion('human')
  }
  const ref = versionRef(asset, (await touch.latestVersion())!)
  const confirmed = (await model.latestVersion())!
  const { layer } = mannequinLayer(confirmed.document)!
  const adjusted = { ...confirmed.document, layers: confirmed.document.layers.map((item) =>
    item.id === layer.id ? { ...layer, mannequin: { ...layer.mannequin, scale: layer.mannequin.scale + 1 } } : item) }
  await model.replaceDraft(adjusted, 'human', {
    inputs: [ref], startedFrom: ref, pose: { touch: ref, drafts: [] }
  }, await model.readDraft())
  return asset
}

// Set AIXEL_E2E_TOL_LIBRARY to run the same test with an isolated copy of the onboarding Tol.
test('W74 E04b · 자세 확인 모형의 공동 확정 사유와 기존 판을 보존한다', async () => {
  registerBuiltinMethods()
  const source = process.env.AIXEL_E2E_TOL_LIBRARY
  const fixture = await prepareTaskFixture('톨 자세 확인', source)
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const asset = await poseModelForTol(fixture.library, !!source)
    const stages = [MANNEQUIN_STAGE, JOINTS, PARTS].map((id) => new StageStore<PixelDocument>(asset, id))
    const confirmed = () => Promise.all(stages.map(async (stage) =>
      Promise.all((await stage.listVersions()).map(async (n) => [n, (await stage.readVersion(n)).documentHash]))))
    const before = await confirmed()
    expect(before[0].length).toBeGreaterThan(0)
    const draftHash = documentHash((await stages[0].readDraft()).document)
    expect(draftHash).not.toBe(before[0].at(-1)?.[1])

    await writeTestSettings(fixture.userData)
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
    const why = '자세 확인 일에서 모형, 관절, 부위를 함께 확정합니다.'
    await button(asset.meta.name).click()
    await toTaskScreen(page, '자세 확인')
    await toStageScreen(page, '모형')
    await expect(page.getByText(why, { exact: true })).toBeVisible()
    await expect(button(/^\d+판으로 확정$/)).toHaveCount(0)
    await button('모형 맞추기').click()
    await expect(page.getByText(why, { exact: true })).toBeVisible()
    await expect(button('판 확정')).toBeDisabled()
    const goToPose = button('자세 확인으로 가기')
    await expect(goToPose).toBeEnabled()
    expect((await goToPose.boundingBox())!.height).toBeGreaterThanOrEqual(36)
    await goToPose.click()
    await waitForTaskScreen(page, '자세 확인')

    await button('모형 다시 맞추기').click()
    const back = button('자세 확인으로 돌아가기')
    await expect(back).toBeVisible()
    expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(36)
    await expect(button('판 확정')).toHaveCount(0)
    await back.click()
    await waitForTaskScreen(page, '자세 확인')
    expect(await confirmed()).toEqual(before)
    expect(documentHash((await stages[0].readDraft()).document)).toBe(draftHash)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
