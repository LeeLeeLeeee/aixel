import { _electron as electron, expect, test } from '@playwright/test'
import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { createEffectValues } from '../../src/core/methods/effectValues'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { createCharacter } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { EFFECT_VALUES_STAGE } from '../../src/shared/effects/editor'
import type { EffectFile } from '../../src/shared/effects/types'
import { libraryPaths } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { versionRef } from '../../src/core/stages/state'
import { sendToGame } from '../../src/core/sendToGame'
import { exportStageOf } from '../../src/core/stages/kinds'
import { createMotion, readMotion, recordMotionReview } from '../../src/core/stages/motions'
import { documentHash, StageStore } from '../../src/core/stage'
import { seedTouch } from '../fixtures/rigCharacter'
import { openTaskSend, planAndDraw, toStageScreen } from './stageScreen'
import { lnFixture, tab } from './w74LnFixture'
import { SWING_PLAN, tallCopy, WALK_PLAN_6 } from './w81AssetFixture'
import { openSheetSource, currentStage, expectMotion, openStage } from './w82Tabs'

const gameId = 'w97-tori-test'
const gameName = '토리 시험 게임'

const profile = { schemaVersion: 1, gameId, name: gameName, version: 1, view: 'side', camera: 'side',
  tileSize: { width: 32, height: 32 }, palette: null, style: null, referenceHeight: 64, characters: [], items: [] }

test('9. aixel에서 확인하고 게임에 보내기', async ({}, testInfo) => {
  test.setTimeout(240_000)
  const { fixture, assetId, open, setPlan } = await tallCopy('W97 게임에 보내기')
  try {
    await writeFile(join(libraryPaths.profiles(fixture.library.root), gameId + '.json'), JSON.stringify(profile))
    const { asset: lamp } = await createKindAsset({ root: fixture.library.root, name: '등불', request: '손에 드는 등불', gameId,
      settings: { kind: 'item', item: { size: 32, held: false, madeFor: null } } })
    const image = blankImage(32, 32)
    for (let y = 6; y < 30; y++) for (let x = 12; x < 20; x++) setPixel(image, x, y, y < 15 ? '#f0b162' : '#393146')
    const lampPicture = pixelDocument(32, 32, ['#f0b162', '#393146'], await lamp.blobs.put(encodePng(image), 'png'))
    const lampTouch = new StageStore<PixelDocument>(lamp, '04-touch')
    await lampTouch.createDraft(lampPicture, 'human')
    const pin = versionRef(lamp, await lampTouch.commitVersion('human'))
    const lampFinish = new StageStore<PixelDocument>(lamp, '05-item')
    await lampFinish.createDraft({ ...lampPicture, finish: { kind: 'item', grip: null, anchor: { x: 16, y: 30 } } },
      'human', { inputs: [pin], startedFrom: pin })
    await lampFinish.commitVersion('human')
    const spark = await createEffectValues(fixture.library, { name: '등불 불꽃', startShape: 'sparks' })
    await new StageStore<EffectFile>(spark, EFFECT_VALUES_STAGE).commitVersion('human')
    let asset = await openAsset(fixture.library, assetId)
    await writeFile(join(asset.dir, 'meta.json'), JSON.stringify({ ...asset.meta, profile: { gameId, version: 1 } }))

    await open(async (page, app) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false }) })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const next = page.locator('.ws-next')
      const box = page.getByRole('dialog', { name: '확인 칸' })
      const shot = (name: string, target = page) => {
        const file = `09-${name}.png`
        const output = process.env.W97_WALK_SHOTS
        return target.screenshot({ path: output ? join(output, file) : testInfo.outputPath(file) })
      }
      const showSend = () => openStage(page, /^보내기/)
      const send = () => box.getByRole('button', { name: '보내기', exact: true }).click()
      await button('톨').first().click()

      await test.step('「보내기」 → 「게임에 보내기」 → 「받는 곳」, 「보낼 판」, 「동작」, 「방향」', async () => {
        await showSend()
        await expect(box).toContainText('동작 없음 · 자세만')
        await expect(box).toContainText('aixel 보관함 → ' + gameName)
        await expect(box.getByText('받는 곳', { exact: true })).toBeVisible()
        await expect(box.getByText('보낼 판', { exact: true })).toBeVisible()
        await expect(box.locator('dt')).toHaveText(['받는 곳', '보낼 판', '동작', '방향'])
        await expect(box).toContainText('옆모습 1장 · 게임에서 왼쪽을 볼 때 좌우 반전')
        await shot('01-pose-only')
        await box.getByRole('button', { name: '자세히', exact: true }).click()
        await expect(page.getByRole('heading', { name: '게임에 보내기' })).toBeVisible()
        await expect(page.getByRole('table', { name: '보낼 판' })).toBeVisible()
        await button('작업으로 돌아가기').click()
        await expect(box).toHaveCount(0)
        await button('＋ 동작').click()
        for (const motion of ['걷기', '등불 휘두르기']) {
          if (motion !== '걷기') {
            await page.locator('.ws-crumb-menu').first().click()
            await page.getByRole('menuitemcheckbox', { name: '새 동작 · 공격', exact: true }).click()
            await openSheetSource(page)
            await page.getByRole('textbox', { name: '만들 동작 이름' }).fill(motion)
          }
          // W99 k4: 계획 요청 → 계획 그대로 그림 만들기 → 받기.
          await setPlan(motion === '걷기' ? WALK_PLAN_6 : SWING_PLAN)
          await planAndDraw(page, motion)
          await expectMotion(page, motion, 90_000)
          await next.click()
          await expect(next).toHaveText(motion + ' 확정', { timeout: 60_000 })
          if (motion === '걷기') {
            await showSend()
            await expect(box.locator('.wa-side-head')).toContainText('기준 그림만 보냄')
            await expect(box).toContainText('걷기 제외')
            await shot('01-excluded')
            await box.getByRole('button', { name: '닫기' }).click()
            await button('라이브러리').click()
            await expect(page.getByText('걷기 확정 전', { exact: true })).toBeVisible()
            await shot('01-library-todo')
            await button('톨').first().click()
            await expectMotion(page, motion)
            await expect(next).toHaveText(motion + ' 확정')
          }
          await next.click()
          await expect(next).toHaveText('게임에 보내기')
        }
        await next.click()
        await expect(box).toContainText('걷기 1판 · 6컷')
        await expect(box).toContainText('등불 휘두르기 1판 · 4컷')
        await expect(box).toContainText('옆모습 1장 · 게임에서 왼쪽을 볼 때 좌우 반전')
        await shot('01-motions')
        await box.getByRole('button', { name: '닫기' }).click()
      })

      await test.step('「옛 기준 동작과 함께 보내기」 → 「동작 먼저 고치기」 또는 「그대로 보내기」', async () => {
        await button('라이브러리').click()
        asset = await openAsset(fixture.library, assetId)
        await new StageStore<PixelDocument>(asset, '06-parts').commitVersion('human')
        await page.reload()
        await tab(page, '내보내기').click()
        const batch = page.locator('.export-card')
        await batch.getByRole('button', { name: /^안 보낸 판 \d+개 보내기$/ }).click()
        const fix = batch.getByRole('button', { name: '동작 먼저 고치기', exact: true })
        await expect.soft(batch).toContainText('걷기', { timeout: 2_000 })
        await expect.soft(batch).toContainText('등불 휘두르기', { timeout: 2_000 })
        await expect.soft(batch.getByRole('button', { name: '그대로 보내기', exact: true })).toBeEnabled({ timeout: 2_000 })
        await expect.soft(fix).toBeEnabled({ timeout: 2_000 })
        await shot('02-batch-old-motions')
        if (await fix.isVisible()) {
          await fix.click()
          await expect(next).toHaveText('새 기준 고르기')
          expect(existsSync(join(fixture.bundleDir(assetId), 'export.json'))).toBe(false)
          await button('라이브러리').click()
        } else {
          await batch.getByRole('button', { name: '취소', exact: true }).click()
        }
        await tab(page, /^에셋/).click()
        await button('톨').first().click()
        await showSend()
        await send()
        const old = page.getByRole('group', { name: '옛 기준 동작과 함께 보내기' })
        await expect(box).toHaveCount(0)
        await expect(old).toBeVisible()
        const warning = page.getByRole('region', { name: '옛 기준 동작', exact: true })
        await expect(warning).toContainText('걷기')
        await expect(warning).toContainText('등불 휘두르기')
        await shot('02-old-motions')
        await old.getByRole('button', { name: '동작 먼저 고치기' }).click()
        await expect(box).toHaveCount(0)
        await expect(next).toHaveText('새 기준 고르기')
        await showSend()
        await send()
        await expect(old.getByRole('button', { name: '그대로 보내기' })).toBeEnabled()
      })

      await test.step('「게임에 보내기」', async () => {
        await button('그대로 보내기').click()
        const archive = page.getByRole('region', { name: 'aixel 보관함', exact: true })
        await expect(archive).toContainText('1번째 묶음')
        await expect(archive).toContainText('「aixel에서 가져오기」')
        await shot('03-sent')
        const bundle = JSON.parse(await readFile(join(fixture.bundleDir(assetId), 'export.json'), 'utf8'))
        expect(bundle.motions['걷기'].cutIds).toHaveLength(6)
        expect(bundle.motions['등불 휘두르기'].cutIds).toHaveLength(4)
        await button('라이브러리').first().click()
        await button('등불').click()
        const legacy = page.locator('.strip-box[title="마무리"]')
        await expect(page.locator('.ws-tabs').or(legacy).first()).toBeVisible()
        if (await legacy.isVisible()) await legacy.click()
        else if (!(await currentStage(page).textContent())?.startsWith('마무리')) await openStage(page, /^마무리/)
        await button('게임에 보내기').click()
        await expect.poll(async () => {
          const path = join(fixture.bundleDir(lamp.meta.assetId), 'export.json')
          return JSON.parse(await readFile(path, 'utf8').catch(() => '{}')).kind
        }).toBe('item')
        await shot('03-item-sent')

        await button('라이브러리').first().click()
        await button('등불 불꽃').click()
        await button('게임에 보내기').click()
        const effectSend = page.getByRole('dialog', { name: '게임에 보내기 · 등불 불꽃' })
        await effectSend.getByLabel('검사 기준 게임').selectOption(gameId)
        await effectSend.getByRole('button', { name: '게임에 보내기', exact: true }).click()
        await expect(effectSend.getByRole('button', { name: '보냄', exact: true })).toBeVisible()
        const effectBundle = JSON.parse(await readFile(join(fixture.bundleDir(spark.meta.assetId), 'export.json'), 'utf8'))
        expect(effectBundle.kind).toBe('effect')
        await shot('03-effect-sent')
        await effectSend.getByRole('button', { name: '닫기', exact: true }).click()
      })

      await test.step('일괄 확인에서 그대로 보내면 옛 기준 동작도 보관함에 남음', async () => {
        await button('라이브러리').first().click()
        asset = await openAsset(fixture.library, assetId)
        await new StageStore<PixelDocument>(asset, '06-parts').commitVersion('human')
        await page.reload()
        await tab(page, '내보내기').click()
        const batch = page.locator('.export-card')
        await batch.getByRole('button', { name: /^안 보낸 판 \d+개 보내기$/ }).click()
        await batch.getByRole('button', { name: '그대로 보내기', exact: true }).click()
        await expect(batch).toContainText('이전 기준으로 확정한 동작 포함')
        const bundle = JSON.parse(await readFile(join(fixture.bundleDir(assetId), 'export.json'), 'utf8'))
        expect(bundle.motions['걷기'].cutIds).toHaveLength(6)
        expect(bundle.motions['등불 휘두르기'].cutIds).toHaveLength(4)
      })

      await test.step('확정한 걷기를 고친 뒤 목록에서 확인하고, 할 일에서 3번 컷 다시 요청 열기', async () => {
        asset = await openAsset(fixture.library, assetId)
        const walk = new StageStore<PixelDocument>(asset, 'motion-' + asset.meta.motions['걷기'])
        const before = (await walk.readDraft()).document
        const duration = before.frames[2].durationMs
        await walk.saveEdit({ author: 'human', baseHash: documentHash(before),
          changes: [{ type: 'value', path: ['frames', 2, 'durationMs'], before: duration, after: duration + 20 }] })
        const draft = (await walk.readDraft()).document
        await recordMotionReview(walk, documentHash(draft), (await readMotion(walk)).source,
          'codex', '1번째 보기 · 확인\n- 3번 컷 · 시험 컷 지적 (작은 문제)', [])
        await page.reload()
        await tab(page, /^에셋/).click()
        const row = page.getByRole('row').filter({ has: button('톨') })
        await expect.soft(row.getByRole('cell', { name: /걷기 확정 전/ })).toBeVisible({ timeout: 5_000 })
        await shot('04-library-pending-walk')
        await button('톨').first().click()
        await openStage(page, /^손질$/)
        await toStageScreen(page)
        const todos = page.getByRole('region', { name: '할 일', exact: true })
        const finding = todos.locator('.todo-group').filter({ hasText: '시험 컷 지적' })
        await expect(finding).toBeAttached()
        const other = finding.locator('xpath=ancestor::details[contains(@class, "todo-other") and not(@open)]/summary')
        if (await other.count()) await other.click()
        const fold = finding.locator(':scope > details > summary')
        if (await fold.count()) await fold.click()
        await finding.getByRole('button', { name: '편집기에서 컷을 확인한 뒤 다시 검토', exact: true }).click()
        await expect(page.locator('.wt-cut').nth(2)).toHaveAttribute('aria-pressed', 'true')
        await button('편집').click()
        const retry = page.getByRole('menuitem', { name: '고른 컷만 다시 요청', exact: true })
        await expect.soft(retry).toBeEnabled({ timeout: 2_000 })
        if (await retry.isEnabled()) {
          await retry.click()
          await expect(page.getByRole('combobox', { name: '범위', exact: true }).locator('option:checked')).toHaveText(/컷 3$/)
          await shot('05-todo-cut-redo')
        } else {
          await page.keyboard.press('Escape')
        }
      })
    })
  } finally {
    await fixture.dispose()
  }
})

test('9. game-workbench에서 톨 선택해 받기', async ({}, testInfo) => {
  test.setTimeout(120_000)
  const workbenchRoot = process.env.W97_WORKBENCH ?? join(process.cwd(), '..', '..', '..', 'game-workbench')
  const workbenchApp = join(workbenchRoot, 'app')
  const project = join(workbenchRoot, 'examples', 'sprite-lab', 'project.godot')
  test.skip(!existsSync(project), `game-workbench 시험 프로젝트 견본이 없습니다: ${project}. W97_WORKBENCH로 저장소 경로를 지정할 수 있습니다.`)
  test.skip(!existsSync(join(workbenchApp, 'out', 'main', 'index.js')), `가져오기에 필요한 game-workbench 앱 빌드가 없습니다: ${workbenchApp}`)
  const { fixture, assetId } = await tallCopy('W97 게임에서 받기')
  const temp = dirname(fixture.userData)
  try {
    const game = join(temp, 'game')
    const workbench = join(temp, 'workbench')
    await mkdir(join(game, '.workbench'), { recursive: true })
    await cp(project, join(game, 'project.godot'))
    await writeFile(join(game, '.workbench', 'settings.json'), JSON.stringify({ characterDir: 'assets/characters', palette: null, aixelLibrary: fixture.library.root }))
    await mkdir(workbench)
    await writeFile(join(workbench, 'config.json'), JSON.stringify({
      games: [{ id: gameId, name: gameName, path: game, godotPath: null, aixelLibrary: fixture.library.root, aixelProfileAuto: false }],
      godotPath: null, last: { gameId, tab: 'assets', item: null }
    }))
    await writeFile(join(libraryPaths.profiles(fixture.library.root), gameId + '.json'), JSON.stringify(profile))
    const original = await openAsset(fixture.library, assetId)
    await writeFile(join(original.dir, 'meta.json'), JSON.stringify({ ...original.meta, profile: { gameId, version: 1 } }))
    const asset = await openAsset(fixture.library, assetId)
    const pose = (await new StageStore<PixelDocument>(asset, '04-touch').latestVersion())!.document
    const frame = pose.frames[0]
    for (const [name, count] of [['걷기', 6], ['등불 휘두르기', 4]] as const) {
      const { stageId } = await createMotion({ root: fixture.library.root, assetId }, {
        name, description: name, frameCount: count, loop: name === '걷기'
      })
      const motion = new StageStore<PixelDocument>(asset, stageId)
      const source = (await readMotion(motion)).source
      const frames = Array.from({ length: count }, (_, i) => ({ ...frame, id: `f${i + 1}` }))
      await motion.createDraft({
        ...pose, frames,
        layers: pose.layers.map(layer => 'cels' in layer
          ? { ...layer, cels: Object.fromEntries(frames.map(cut => [cut.id, layer.cels[frame.id]])) }
          : layer)
      }, 'human', { inputs: [source], startedFrom: source })
      await motion.commitVersion('human')
    }
    const exportStage = new StageStore(asset, await exportStageOf(asset))
    await sendToGame(fixture.library, assetId, (await exportStage.latestVersion())!.version, { exportGameId: gameId })

    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + workbench], cwd: workbenchApp,
      env: { ...process.env, WB_USER_DATA: workbench, QUIET_WINDOW: '1' }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('main', { name: '에셋 목록' }).getByRole('button', { name: /^aixel에서 가져오기/ }).click()
      const list = page.locator('.ai-list')
      const row = list.getByRole('button', { name: /^톨(?:\s|$)/ })
      await expect(list).toContainText('톨', { timeout: 10_000 })
      await row.click({ timeout: 15_000 })
      await expect(row).toHaveAttribute('aria-current', 'true')
      await page.getByRole('button', { name: '가져오기', exact: true }).first().click()
      const registered = 'aixel_' + BigInt('0x' + assetId.replaceAll('-', '')).toString(32).padStart(26, '0')
      await expect.poll(async () => {
        const data = await readFile(join(game, 'assets', 'characters', registered, 'asset.json'), 'utf8').catch(() => null)
        if (!data) return null
        const { motions } = JSON.parse(data)
        return [motions['걷기']?.frameCount, motions['등불 휘두르기']?.frameCount]
      }).toEqual([6, 4])
      const file = '09-03-received.png'
      const output = process.env.W97_WALK_SHOTS
      await page.screenshot({ path: output ? join(output, file) : testInfo.outputPath(file) })
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('9-1. 몸 틀 없이 보내기에서 손질로 돌아가기', async ({}, testInfo) => {
  const fixture = await lnFixture('W99 몸 틀 없이 보내기')
  try {
    const { root } = fixture.library
    const { asset } = await createCharacter(root, { gameId: null, name: '그림만 만든 캐릭터', request: '그림만 보냅니다.' })
    const picture = blankImage(32, 32)
    for (let y = 6; y < 30; y++) for (let x = 12; x < 20; x++) setPixel(picture, x, y, '#c0602e')
    await seedTouch(asset, picture)
    const touch = await new StageStore<PixelDocument>(asset, '04-touch').readVersion(1)
    const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
    await pixel.createDraft(touch.document, 'human')
    await pixel.commitVersion('human')
    const output = process.env.W97_WALK_SHOTS
    await fixture.run(async (page) => {
      await page.getByRole('button', { name: '그림만 만든 캐릭터', exact: true }).click()
      await openTaskSend(page)
      const back = page.getByRole('button', { name: '작업으로 돌아가기', exact: true })
      await expect(back).toBeEnabled()
      await page.screenshot({ path: output ? join(output, '09-bodyless-send.png') : testInfo.outputPath('09-bodyless-send.png') })
      await back.click()
      await expect(currentStage(page)).toHaveText('손질')
      await expect(page.locator('[data-workspace-touch]')).toBeVisible()
      await expect(page.getByRole('button', { name: '라이브러리', exact: true })).toBeVisible()
    }, 1280)
    await test.step('몸 틀 없는 동작 계획에서 단계 지도로 손질 열기', async () => {
      const app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env,
        AIXEL_OPEN: JSON.stringify({ library: root, assetId: asset.meta.assetId, screen: 'motions' }) } })
      try {
        const page = await app.firstWindow()
        await page.setViewportSize({ width: 1280, height: 900 })
        const state = page.locator('.ws-state')
        await expect(state).toHaveText('모형을 먼저 확정하면 AI 초안을 쓸 수 있습니다')
        await page.locator('.ws-crumb-menu').first().click()
        await page.getByRole('menu', { name: '동작' }).getByRole('menuitem', { name: '시트 그림으로 만들기', exact: true }).click()
        await expect(state).toHaveText('모형 없이 AI 계획으로 · 걷기')
        await expect(page.getByRole('button', { name: '라이브러리', exact: true })).toBeEnabled()
        const filename = '09-bodyless-motion-map.png'
        await page.screenshot({ path: output ? join(output, filename) : testInfo.outputPath(filename) })
        await openStage(page, /^손질$/)
        await expect(currentStage(page)).toHaveText('손질')
        await expect(page.locator('[data-workspace-touch]')).toBeVisible()
      } finally {
        await app.close()
      }
    })
  } finally {
    await fixture.dispose()
  }
})
