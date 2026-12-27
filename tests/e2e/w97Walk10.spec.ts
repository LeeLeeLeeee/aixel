import { expect, test } from '@playwright/test'
import { dirname, join, resolve } from 'node:path'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import materialPattern from '../../resources/rules/materialPattern.json'
import { openAsset } from '../../src/core/asset'
import { libraryPaths, listAssetIds } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { quarterMask, quarterParts } from '../../src/core/kinds/quarterTiles'
import { tileClasses } from '../../src/core/kinds/tileReferences'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { openStage as readStage, versionRef } from '../../src/core/stages/state'
import { prepareStageRun, runPixelStage } from '../../src/core/stages/runs'
import { tilePackParts } from '../../src/shared/tilePack'
import { TILESET_MOTION_STAGE, type TilesetSettings } from '../../src/shared/tileKinds'
import type { KindFinish } from '../../src/shared/kinds'
import { spacedDots } from '../materialPatternFixture'
import { inPanel, openNewAsset, openPart, pickIn } from './newAsset'
import { tallCopy } from './w81AssetFixture'
import { currentStage, openStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python', 'onboarding')

test('10. 등불 아이템과 소품, 재질과 타일셋으로 갈라지는 곳', async ({}, testInfo) => {
  test.setTimeout(240_000)
  test.skip(!process.env.AIXEL_TEST_PYTHON, '재질·타일셋 제작에 필요한 Pillow·NumPy가 설치된 시험용 Python이 없습니다.')
  const { fixture, open } = await tallCopy('W97 등불 아이템과 돌바닥')
  try {
    const { root } = fixture.library
    const colors = ['#393146', '#a28372', '#f0b162']
    const light = blankImage(32, 32)
    const stand = blankImage(32, 32)
    const stone = blankImage(16, 16)
    for (let y = 4; y < 31; y++) for (let x = 11; x < 21; x++) {
      if (y < 20 || x > 13 && x < 18 || y > 27) setPixel(light, x, y, colors[y === 4 || y >= 19 || x < 13 || x > 18 ? 0 : 2])
    }
    for (let y = 5; y < 32; y++) for (let x = 11; x < 21; x++) {
      setPixel(stand, x, y, colors[y === 5 || y === 31 || x === 11 || x === 20 ? 0 : 2])
    }
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      setPixel(stone, x, y, colors[y % 8 === 0 || y === 15 || x === 0 || x === 15 || x === (y < 8 ? 8 : 4) ? 0 : 1])
    }
    const game = { schemaVersion: 1, gameId: 'w97-tori', name: '토리의 시험 게임', version: 1, view: 'side', camera: 'side',
      referenceHeight: 32, tileSize: { width: 32, height: 32 }, palette: null, style: null, characters: [], items: [] }
    await writeFile(join(libraryPaths.profiles(root), game.gameId + '.json'), JSON.stringify(game))
    const locate = async (name: string) => {
      for (const id of await listAssetIds(fixture.library)) {
        const asset = await openAsset(fixture.library, id)
        if (asset.meta.name === name) return asset
      }
      throw new Error('만든 에셋 없음 · ' + name)
    }
    const seedTouch = async (name: string, image: typeof light, finish?: KindFinish) => {
      const asset = await locate(name)
      const drawing = pixelDocument(image.width, image.height, colors, await asset.blobs.put(encodePng(image), 'png'))
      const touch = new StageStore<PixelDocument>(asset, '04-touch')
      await touch.createDraft(drawing, 'human')
      const pin = versionRef(asset, await touch.commitVersion('human'))
      if (finish) {
        const store = new StageStore<PixelDocument>(asset, '05-' + finish.kind)
        const document = { ...drawing, finish }
        await store.createDraft(document, 'human', { inputs: [pin], startedFrom: pin })
        const target = { root, assetId: asset.meta.assetId, stageId: '05-' + finish.kind }
        const check = await prepareStageRun({
          target, task: { kind: 'check', question: '마무리 검사' },
          worker: { type: 'app', job: 'script', name: '스크립트' }, seenDraftHash: documentHash(document)
        }, { pythonPath: process.env.AIXEL_TEST_PYTHON })
        const out = join(dirname(fixture.userData), 'check-' + finish.kind)
        await mkdir(out, { recursive: true })
        await runPixelStage(check, out)
        await store.commitVersion('human')
      }
      return asset
    }

    const dense = spacedDots(16, colors[0], colors[1])
    const water = blankImage(16, 16)
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      setPixel(water, x, y, y > 3 && y < 12 && x > 3 && x < 12 ? '#68a8f8' : '#325780')
    }
    const { asset: waterAsset } = await createKindAsset({ root, name: '샘물', request: '흐르는 샘물', gameId: null,
      settings: { kind: 'material', material: { tileSize: 16, view: 'quarter', repeat: 'both', variants: 1 } } })
    const waterDoc = pixelDocument(16, 16, ['#325780', '#68a8f8'], await waterAsset.blobs.put(encodePng(water), 'png'))
    waterDoc.finish = { kind: 'material', route: 'drafts', swatch: null }
    const waterStage = new StageStore<PixelDocument>(waterAsset, '05-material')
    await waterStage.createDraft(waterDoc, 'human')
    await waterStage.commitVersion('human')

    const work = dirname(root)
    // The stand-in Codex draws the pieces named in this file while it is there, and answers as before without it.
    const tilePlan = join(work, 'tile-plan.json')
    const codex = join(work, 'bin', 'codex')
    const answer = (await readFile(codex, 'utf8')).replace('#!/bin/sh\n', '')
    await writeFile(codex, `#!/bin/sh\nif [ -f "${tilePlan}" ]; then FAKE_PLAN="$(cat "${tilePlan}")" exec node "${resolve('tests/fixtures/fake-cli.mjs')}" "$@"; fi\n${answer}`)
    const piece = async (name: string, image: typeof light): Promise<string> => {
      const file = join(work, `${name}.png`)
      await writeFile(file, encodePng(image))
      return file
    }
    // The pieces may only use the colours of the form's game palette (녹슨종탑).
    const stoneInk = ['#45405a', '#8a84a0', '#b7b2c8'], waterInk = ['#2b3a6a', '#4a6aa8']
    const sidePack = async (): Promise<Record<string, string>> => {
      const files: Record<string, string> = { 'layout.json': join(work, 'layout.json') }
      await writeFile(files['layout.json'], JSON.stringify({ layout: 'continuous' }))
      for (const [i, { id, rule }] of tilePackParts('continuous').entries()) {
        const tile = blankImage(16, 16)
        const detail = rule && 'cells' in rule
        for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
          if (detail && (x < 2 || y < 2)) continue
          setPixel(tile, x, y, stoneInk[x < 2 || x > 13 || y < 2 || y > 13 ? 2 : y < 4 + i ? 0 : 1])
        }
        files[`${id}.png`] = await piece(id, tile)
      }
      return files
    }
    const quarterSettings: TilesetSettings = { view: 'quarter', tileSize: 16, layout: 47,
      upper: { source: 'words', description: '돌바닥' }, lower: { source: 'words', description: '샘물' } }
    const quarterPack = async (): Promise<Record<string, string>> => {
      const files: Record<string, string> = {}
      for (const id of quarterParts(quarterSettings)) {
        const tile = blankImage(16, 8)
        const variant = Number(id.match(/^(?:base|lower)-([1-4])$/)?.[1] ?? 1)
        for (const [i, side] of tileClasses(quarterSettings, quarterMask(quarterSettings, id)).entries()) {
          if (!side) continue
          const x = i % 16, y = Math.floor(i / 16)
          const ink = (x - (5 + variant)) ** 2 + (y - 4) ** 2 < 4 ? 1 : 0
          setPixel(tile, x, y, (side === 1 ? stoneInk : waterInk)[ink])
        }
        files[`${id}.png`] = await piece(`quarter-${id}`, tile)
      }
      return files
    }

    await open(async (page, app) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false }) })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const shot = (name: string) => {
        const file = `10-${name}.png`
        const output = process.env.W97_WALK_SHOTS
        return page.screenshot({ path: output ? join(output, file) : testInfo.outputPath(file) })
      }
      const form = page.locator('.new-screen')
      const library = () => button('라이브러리').first().click()
      const make = () => form.getByRole('button', { name: /^에셋 만들기|^재질부터 만들기/ }).click()
      const nameRequest = async (name: string, description: string) => {
        const nameField = form.locator('#new-name')
        await nameField.fill(name)
        await form.locator('#new-request').fill(description)
      }
      const reroute = async (name: string) => {
        await library()
        await button(name).click()
        await expect(page.locator('.ws-tabs').or(page.locator('.stage-title')).first()).toBeVisible()
        if (!(await currentStage(page).textContent({ timeout: 1000 }).catch(() => ''))?.startsWith('마무리')) {
          const stage = page.locator('.strip-box[title="마무리"]')
          if (await stage.isVisible()) await stage.click()
          else await openStage(page, /^마무리/)
        }
      }
      const dragRight = async (name: string) => {
        const handle = button(name)
        await handle.click({ trial: true })
        const box = (await handle.boundingBox())!
        const picture = (await page.locator('.f3-picture').boundingBox())!
        const x = box.x + box.width / 2
        const y = box.y + box.height / 2
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + picture.width * 2 / 32, y, { steps: 6 })
        await page.mouse.up()
      }
      const confirm = async (edit?: { assetId: string; stageId: string }) => {
        if (edit) {
          const target = { root, ...edit }
          await expect.poll(async () => (await readStage(target)).checks?.checks.find(check => check.id === 'finish-run')?.ok).toBe(true)
          if ((await readStage(target)).confirmReason) {
            await button('마무리 설정').click()
            await page.getByLabel('검사 결과를 보고 확정하는 까닭').fill('등불의 기준점과 잡는 점을 확인함')
            await button('마무리 설정').click()
          }
        }
        const action = button(edit ? '2판으로 확정' : '1판으로 확정')
        const checks = edit ? (await readStage({ root, ...edit })).checks?.checks.filter(check => !check.ok && check.level === 'block') : undefined
        await expect(action, JSON.stringify(checks)).toBeEnabled({ timeout: 8_000 })
        await action.click()
      }
      const material = '돌바닥'

      await test.step('「아이템」 → 「손에 듦 (칼, 횃불)」 → 「들 캐릭터」, 작업 화면의 「잡는 점」', async () => {
        await openNewAsset(page)
        await button('아이템').click()
        await pickIn(page, 'item', '32×32px')
        await button('손에 듦 (칼, 횃불)').click()
        await openPart(page, 'holder')
        await page.getByRole('combobox', { name: '들 캐릭터' }).selectOption({ label: '톨' })
        await nameRequest('토리의 등불', '손에 든 따뜻한 등불')
        await expect(page.getByRole('combobox', { name: '들 캐릭터' }).locator('option:checked')).toHaveText('톨')
        await shot('01-item-form')
        await make()
        await expect(form).toHaveCount(0)
        const asset = await seedTouch('토리의 등불', light, { kind: 'item', anchor: { x: 16, y: 30 }, grip: { x: 15, y: 20 } })
        await reroute('토리의 등불')
        await expect(page.getByRole('region', { name: '아이템 속성' })).toBeVisible()
        await shot('01-item-background')
        await button('보기').click()
        await page.getByRole('menuitemradio', { name: '밝음' }).click()
        await expect(page.locator('.f3-picture')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
        await shot('01-item-background')
        await dragRight('잡는 점 끌기')
        await expect(page.locator('.ws-info')).toContainText('잡는 점 17, 20')
        await button('손에 쥔 참고').click()
        await expect(page.getByRole('combobox', { name: /^쥐는 손/ })).toBeVisible()
        await shot('01-item-grip')
        await button('손에 쥔 참고').click()
        await confirm({ assetId: asset.meta.assetId, stageId: '05-item' })
        const finish = new StageStore<PixelDocument>(asset, '05-item')
        await expect.poll(async () => (await finish.latestVersion())?.version).toBe(2)
        expect((await finish.readVersion(2)).document.finish).toMatchObject({ grip: { x: 17, y: 20 } })
      })

      await test.step('「소품」 → 「시점」, 「기준점」, 「충돌 모양」, 「빛 위치」', async () => {
        await library()
        await openNewAsset(page)
        await button('소품').click()
        await openPart(page, 'prop')
        await page.getByLabel('한 칸 px').fill('32')
        await page.getByRole('textbox', { name: '위쪽 여유' }).fill('0')
        await openPart(page, 'view')
        await expect(page.locator('.new-stage-panel [aria-pressed="true"]')).toHaveText(/ · 게임$/)
        await openPart(page, 'light')
        await inPanel(page, '따뜻한 색').click()
        await nameRequest('등불 받침대', '바닥에 놓는 등불 받침대')
        await make()
        await expect(form).toHaveCount(0)
        const asset = await seedTouch('등불 받침대', stand, { kind: 'prop', anchor: { x: 16, y: 30 },
          collision: { x: 10, y: 20, width: 12, height: 10 }, light: { at: { x: 16, y: 16 }, radius: 96, color: '#ffd78a' } })
        await reroute('등불 받침대')
        const props = page.getByRole('region', { name: '소품 속성' })
        await expect(props).toContainText('그림판 크기')
        await expect(page.locator('.f3-picture')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
        await button('보기').click()
        await page.getByRole('menuitemradio', { name: '체크' }).click()
        await dragRight('기준점 끌기')
        const finish = new StageStore<PixelDocument>(asset, '05-prop')
        await expect.poll(async () => (await finish.readDraft()).document.finish).toMatchObject({ anchor: { x: 18, y: 30 } })
        await button('충돌 모양').click()
        await dragRight('충돌 모양 옮기기')
        await expect.poll(async () => (await finish.readDraft()).document.finish).toMatchObject({ collision: { x: 12, y: 20 } })
        await shot('02-prop-collision')
        await button('빛 위치').click()
        await dragRight('빛 위치 끌기')
        await expect(page.locator('.handle-tag')).toHaveText('빛 위치X18Y16')
        await shot('02-prop-light')
        await confirm({ assetId: asset.meta.assetId, stageId: '05-prop' })
        await expect.poll(async () => (await finish.latestVersion())?.version).toBe(2)
        expect((await finish.readVersion(2)).document.finish).toMatchObject({
          anchor: { x: 18, y: 30 }, collision: { x: 12, y: 20 }, light: { at: { x: 18, y: 16 } }
        })
      })

      await test.step('「재질」 → 「한 칸 크기」, 「변형 수」, 작업 화면의 「이음 되돌리기」', async () => {
        await library()
        await openNewAsset(page)
        await button('재질').click()
        await pickIn(page, 'tile', '게임 기본 16px')
        await openPart(page, 'variants')
        await expect(inPanel(page, '1가지')).toHaveAttribute('aria-pressed', 'true')
        await openPart(page, 'view')
        await page.locator('.new-stage-panel').getByRole('button', { name: /^옆모습/ }).click()
        await nameRequest(material, '돌로 만든 반복 바닥')
        await make()
        await expect(form).toHaveCount(0)
        const asset = await seedTouch(material, dense)
        await reroute(material)
        const next = page.locator('.ws-next')
        await expect(next).toHaveText('실행')
        await next.click()
        await expect(page.locator('.ws-state')).toHaveText('결과 확인', { timeout: 40_000 })
        await next.click()
        const repeat = page.getByLabel('재질 3×3 반복')
        await expect(repeat).toBeVisible()
        await expect(button('이음 되돌리기')).toHaveCount(0)
        await shot('03-material-repeat')
        await expect(page.getByText('무늬가 촘촘함', { exact: true })).toBeVisible({ timeout: 2500 })
        await expect(next).toBeEnabled({ timeout: 30_000 })
        await button('굵은 무늬로 다시 요청').click()
        await expect(page.getByLabel('손질할 내용')).toHaveValue(materialPattern.redo.reason)
        await expect(button('전체 다시 요청')).toBeEnabled()
        await expect(page.locator('.ws-state')).toHaveText('작업본')
        await shot('03b-material-redo')
        const store = new StageStore<PixelDocument>(asset, '05-material')
        const { document } = await store.readDraft()
        const cells = [{ x: 8, y: 8 }]
        const prepared = await prepareStageRun({ target: { root, assetId: asset.meta.assetId, stageId: store.stageId },
          worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } },
          task: { kind: 'redo', redo: { kind: 'painted', cells, reason: materialPattern.redo.reason } },
          seenDraftHash: documentHash(document) })
        expect(prepared.scope).toMatchObject({ painted: cells, durations: false })
        expect(prepared.prompt).toContain(materialPattern.redo.reason)
        expect(prepared.prompt).toContain('논리 픽셀 4px 이상')
        await confirm()
        await expect.poll(() => store.latestVersion(), { timeout: 30_000 }).toMatchObject({
          version: 1, document: { width: 16, height: 16, finish: { kind: 'material' } }
        })
        expect((await store.readVersion(1)).document.frames).toHaveLength(1)
      })

      const pickSize = async () => {
        await openPart(page, 'tile')
        await page.locator('.new-stage-panel').getByRole('button', { name: /16px$/ }).click()
      }
      const pickView = async (view: string) => {
        await openPart(page, 'view')
        await page.locator('.new-stage-panel').getByRole('button', { name: new RegExp(`^${view}`) }).click()
      }
      // W180: a tileset over 「빈 곳」, or a quarter view one, is drawn by the AI as one pack of pieces on the game's grid.
      const drawPack = async (files: Record<string, string>) => {
        await writeFile(tilePlan, JSON.stringify({ tilePackFiles: files }))
        await page.getByRole('combobox', { name: '실행할 AI' }).selectOption('codex')
        await button('타일 한 벌 그리기').click()
        await expect(page.getByRole('img', { name: '타일을 칠한 방 조각' })).toBeVisible({ timeout: 30_000 })
        await rm(tilePlan)
      }
      await test.step('「타일셋」 → 「에셋 만들기」 → 「타일 한 벌 그리기」 → 「마무리」', async () => {
        await library()
        await openNewAsset(page)
        await button('타일셋').click()
        await pickSize()
        await pickView('옆모습')
        await pickIn(page, 'lower', '빈 곳')
        await openPart(page, 'upper')
        await page.getByLabel('위 재질', { exact: true }).selectOption({ label: material + ' · 1판' })
        await nameRequest('돌바닥 시험 맵', '돌바닥 경계 배치')
        await make()
        await expect(currentStage(page)).toHaveText('AI 타일')
        await drawPack(await sidePack())
        await shot('04-side-pack')
        await button('마무리에서 확인').click()
        await expect(currentStage(page)).toHaveText('마무리')
        await confirm()
        const mapAsset = await locate('돌바닥 시험 맵')
        const mapStore = new StageStore<PixelDocument>(mapAsset, '05-material')
        await expect.poll(async () => (await mapStore.latestVersion())?.version).toBe(1)
        expect((await mapStore.readVersion(1)).document.finish).toMatchObject({ terrainPack: { pictures: expect.any(Array) } })

        await library()
        await openNewAsset(page)
        await button('타일셋').click()
        await pickSize()
        await pickView('쿼터뷰')
        await pickIn(page, 'lower', '재질')
        await pickIn(page, 'layout', '47장 · 여덟 이웃')
        await openPart(page, 'upper')
        await page.getByLabel('위 재질', { exact: true }).selectOption({ label: material + ' · 1판' })
        await openPart(page, 'lower')
        await page.getByLabel('아래 재질', { exact: true }).selectOption({ label: '샘물 · 1판' })
        await button('흐르는 물').click()
        await nameRequest('돌바닥과 샘물', '돌바닥으로 둘러싼 샘물')
        await make()
        await expect(currentStage(page)).toHaveText('AI 타일')
        await openStage(page, '마무리')
        const picture = page.getByRole('region', { name: '그림', exact: true })
        await expect(picture).toHaveAttribute('data-canvas-background', 'checker')
        await button('보기').click()
        await page.getByRole('menuitemradio', { name: '밝음' }).click()
        await expect(page.locator('.tw-empty')).toContainText('아직 그림이 없습니다')
        await shot('04-tileset-empty')
        await expect.soft(page.locator('.ws-status')).not.toContainText('1×1 · 5배', { timeout: 1_000 })
        await openStage(page, 'AI 타일')
        await drawPack(await quarterPack())
        await shot('04-quarter-pack')
        await button('마무리에서 확인').click()
        await expect(currentStage(page)).toHaveText('마무리')
        await expect(picture).toHaveAttribute('data-canvas-background', 'white')
        await shot('04-sample-room')
        // The way back to drawing single pieces again stays.
        await expect(page.locator('.ws-tab-name').filter({ hasText: 'AI 타일' })).toBeVisible()
        await confirm()
        const tileAsset = await locate('돌바닥과 샘물')
        const store = new StageStore<PixelDocument>(tileAsset, '05-material')
        await expect.poll(async () => (await store.latestVersion())?.version).toBe(1)
        const { finish } = (await store.readVersion(1)).document
        expect(finish?.kind === 'tileset' && finish.tiles).toHaveLength(47)
      })

      await test.step('타일의 움직임, 「AI 타일 만들기」', async () => {
        const settings = page.getByRole('dialog', { name: '작업 값·실행' })
        await button('다음 단계로').click()
        await expect(currentStage(page)).toHaveText('움직임')
        await button('실행').click()
        await expect(page.locator('.ws-state')).toHaveText('결과 확인', { timeout: 30_000 })
        const moving = page.getByRole('img', { name: '움직이는 쿼터뷰 타일' })
        await expect(moving).toBeVisible()
        await button('받기').click()
        await page.locator('.ws-top').getByRole('button', { name: '편집', exact: true }).click()
        await page.getByRole('menuitem', { name: '작업 값·실행' }).click()
        await settings.getByRole('group', { name: '컷 수' }).getByRole('button', { name: '4컷' }).click()
        const duration = settings.getByRole('textbox', { name: '한 바퀴 시간' })
        await duration.fill('600')
        await duration.press('Enter')
        await settings.getByRole('button', { name: '닫기' }).click()
        await expect(page.locator('.wt-ms')).toHaveText(['150ms', '150ms', '150ms', '150ms'])
        await page.locator('.wt-cut').filter({ hasText: /^3컷/ }).click()
        await expect.poll(() => moving.evaluate((element) => getComputedStyle(element).backgroundPositionY)).toBe('66.6667%')
        const tileAsset = await locate('돌바닥과 샘물')
        const motion = new StageStore<PixelDocument>(tileAsset, TILESET_MOTION_STAGE)
        await expect.poll(async () => (await motion.readDraft()).document.finish).toMatchObject({
          kind: 'tileset', motion: { cuts: 4, loopMs: 600 }
        })
        await shot('05-tile-movement')

        await library()
        await openNewAsset(page)
        await button('타일셋').click()
        await pickSize()
        await pickView('옆모습')
        await pickIn(page, 'lower', '빈 곳')
        await page.getByLabel('만들 재질 설명').fill('돌바닥에 얹는 반투명 장식')
        await nameRequest('돌바닥 덮개', '빈 자리가 남는 돌바닥 장식')
        await make()
        await expect(form).toHaveCount(0)
        const coverName = '돌바닥에 얹는 반투명 장식'
        await seedTouch(coverName, stone)
        await reroute(coverName)
        const next = page.locator('.ws-next')
        await next.click()
        await expect(page.locator('.ws-state')).toHaveText('결과 확인', { timeout: 40_000 })
        await next.click()
        await confirm()
        await button('AI 타일 만들기').click()
        await expect(currentStage(page)).toHaveText('AI 타일')
        await drawPack(await sidePack())
        await shot('05-cover-pack')
      })
    })
  } finally {
    await fixture.dispose()
  }
})
