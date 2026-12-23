import { _electron as electron, expect, test } from '@playwright/test'
import { appWithRules, writeTestSettings } from './taskFixture'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEffectSet, newPhaseEffect } from '../../src/core/effectSets'
import { writeJsonAtomic } from '../../src/core/fsx'
import { gameExportDir } from '../../src/core/gameExport'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createEffectValues } from '../../src/core/methods/effectValues'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { sendEffect } from '../../src/core/sendEffects'
import { documentHash, StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { EFFECT_VALUES_STAGE } from '../../src/shared/effects/editor'
import { EFFECT_FINISH_STAGE, EFFECT_FRAMES_STAGE } from '../../src/shared/kinds'
import { newEffectLayer, TEMPLATES } from '../../src/shared/effects/params'
import type { EffectFile } from '../../src/shared/effects/types'

for (const brokenPythonRules of [false, true]) test(`검사 기준 게임을 바꾸고 반복 몸통을 보낸다${brokenPythonRules ? ' · Python 규칙 오류' : ''}`, async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = brokenPythonRules ? undefined : process.env.AIXEL_M33D_FIXTURE_DIR
  const temp = await mkdtemp(join(fixture ?? tmpdir(), 'aixel-effect-'))
  const name = '광맥 불씨'
  const setName = '광맥 불덩이'
  try {
    const lib = await createLibrary(join(temp, 'lib'), '이펙트 보내기 시험')
    const setId = await createEffectSet(lib, { template: 'fireball', name: setName })
    await newPhaseEffect(lib, setId, 'end', 'builtin-ring')
    const layer = newEffectLayer('body', { ...TEMPLATES.orb, params: {
      ...TEMPLATES.orb.params, color: '#3a7bd5', core: '#8fd3ff', radius: 5, pulse: 80, pulseMs: 100
    } })
    layer.follow = 'anchor'
    const asset = await createEffectValues(lib, { name, document: { version: 2, id: 'effect-test', name, description: '', layers: [layer] } })
    const stage = new StageStore<EffectFile>(asset, EFFECT_VALUES_STAGE)
    await stage.commitVersion('human')
    const profile = {
      schemaVersion: 1, gameId: 'ember-miner', version: 1, view: 'side', tileSize: { width: 16, height: 16 },
      palette: ['#0b0a0c', '#3a7bd5', '#8fd3ff'], style: null, referenceHeight: 44, characters: [], items: []
    }
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'ember-miner.json'), { ...profile, folderName: '잉걸 광산' })
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'different.json'), { ...profile, gameId: 'different', palette: ['#000000', '#ffffff'] })
    const userData = join(temp, 'user')
    await mkdir(userData)
    if (!brokenPythonRules) await writeTestSettings(userData)
    const cwd = brokenPythonRules ? await appWithRules(join(temp, 'app'), (rules) => writeFile(join(rules, 'pythonDiscovery.json'), '{}')) : undefined
    const app = await electron.launch({ cwd, args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const pixelName = '불꽃 여러 컷'
      const pixel = await (async () => {
        const { asset: pixel } = await createKindAsset({
          root: lib.root, name: pixelName, request: '불꽃', gameId: null,
          settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 2, durationMs: 80, loop: false } }
        })
        const stage = new StageStore<PixelDocument>(pixel, EFFECT_FINISH_STAGE)
        const image = blankImage(16, 16)
        setPixel(image, 8, 8, '#3a7bd5')
        setPixel(image, 8, 9, '#8fd3ff')
        const document: PixelDocument = {
          schemaVersion: PIXEL_SCHEMA_VERSION, width: 16, height: 16, palette: ['#3a7bd5', '#8fd3ff'],
          frames: [{ id: 'spark', durationMs: 80 }, { id: 'spark2', durationMs: 120 }], tags: [],
          finish: { kind: 'effect', loop: false, anchor: { x: 8, y: 8 } },
          layers: [{ kind: 'pixel', id: 'spark', name: '불꽃', visible: true, cels: {
            spark: { image: await pixel.blobs.put(encodePng(image), 'png'), x: 0, y: 0, z: 0 },
            spark2: { image: await pixel.blobs.put(encodePng(image), 'png'), x: 1, y: 0, z: 0 }
          } }]
        }
        const frames = new StageStore<PixelDocument>(pixel, EFFECT_FRAMES_STAGE)
        await frames.createDraft(document, 'human')
        const saved = await frames.commitVersion('human')
        const input = { assetId: pixel.meta.assetId, stageId: EFFECT_FRAMES_STAGE, version: saved.version, hash: saved.documentHash }
        await stage.createDraft(document, 'human', { inputs: [input], startedFrom: input })
        await stage.commitVersion('human')
        return pixel
      })()
      if (brokenPythonRules) {
        const entry = { assetId: pixel.meta.assetId, version: 1 }
        expect(await page.evaluate(({ root, entry }) => window.aixelExport.sendEffect(root, entry, null), { root: lib.root, entry }))
          .toEqual({ state: 'sent', exportVersion: 1 })
      }
      await page.getByRole('button', { name, exact: true }).click()
      const send = page.getByRole('button', { name: '게임에 보내기', exact: true }).first()
      await send.click()
      const dialog = page.getByRole('dialog', { name: `게임에 보내기 · ${name}` })
      await expect(dialog.getByText('보낼 예정')).toBeVisible()
      const game = dialog.getByLabel('받는 게임')
      await expect(game.locator('option[value="ember-miner"]')).toHaveText('잉걸 광산')
      await expect(game.locator('option[value="different"]')).toHaveText('이름 없는 게임 · differ')
      await game.selectOption('different')
      // M42: colours outside the game's palette move to its nearest colours when sent, said as 알림, not blocked.
      await expect(dialog.getByText(/보낼 때 색을 게임 팔레트의 가장 가까운 색으로 바꿈 \(#3a7bd5 → /)).toBeVisible()
      await expect(dialog.getByText(/팔레트 밖 색/)).toHaveCount(0)
      await expect(dialog.getByRole('button', { name: '게임에 보내기', exact: true })).toBeEnabled()
      // Keep 판 1 pinned in the dialog while another caller publishes 판 2.
      const { document: before } = await stage.readDraft()
      const after = { ...before, description: '투사체 몸통' }
      const change = { type: 'effect-values', before, after }
      await stage.applyEdit({ author: 'human', reason: '설명 추가', baseHash: documentHash(before), changes: [change] })
      await stage.commitVersion('human')
      expect(await sendEffect(lib, { assetId: asset.meta.assetId, version: 2 }, 'ember-miner')).toEqual({ state: 'sent', exportVersion: 1 })
      await game.selectOption('ember-miner')
      await expect(dialog.getByText('이펙트 층의 값')).toBeVisible()
      const oldVersion = dialog.getByText('주의 · 현재 보낸 2판보다 이전 판', { exact: true })
      await expect(oldVersion).toBeVisible()
      await expect(dialog.getByRole('button', { name: '게임에 보내기', exact: true })).toBeEnabled()
      if (fixture) await page.screenshot({ path: join(fixture, 'aixel-send.png') })
      await dialog.getByRole('button', { name: '게임에 보내기', exact: true }).click()
      await expect(dialog.getByRole('button', { name: '보냄', exact: true })).toBeVisible()
      await expect(oldVersion).toBeHidden()
      const bundle = gameExportDir(lib.root, asset.meta.assetId, 'ember-miner')
      expect(JSON.parse(await readFile(join(bundle, 'effect.json'), 'utf8'))).toMatchObject({ version: 2, layers: [layer] })
      await dialog.getByRole('button', { name: '닫기' }).click()
      await send.click()
      await expect(dialog.getByText(`${name} 2판`, { exact: true })).toBeVisible()
      await game.selectOption('ember-miner')
      await expect(dialog.getByRole('button', { name: '게임에 보내기', exact: true })).toBeEnabled()
      await dialog.getByRole('button', { name: '게임에 보내기', exact: true }).click()
      await expect(dialog.getByRole('button', { name: '보냄', exact: true })).toBeVisible()
      expect(JSON.parse(await readFile(join(bundle, 'export.json'), 'utf8'))).toMatchObject({ exportVersion: 3 })
      await dialog.getByRole('button', { name: '닫기' }).click()
      await send.click()
      await expect(dialog.getByRole('status')).toHaveText('보낼 새 판 없음')
      await expect(dialog.getByRole('button', { name: '게임에 보내기', exact: true })).toBeDisabled()
      await expect(dialog.getByRole('button', { name: '보관함에서 보기' })).toBeEnabled()
      await expect(dialog.getByText('game-workbench · 「aixel에서 가져오기」')).toBeVisible()
      await dialog.getByRole('button', { name: '닫기' }).click()
      await page.getByRole('button', { name: '라이브러리' }).click()
      await page.getByRole('button', { name: pixelName, exact: true }).click()
      await page.getByRole('button', { name: /^마무리/ }).click()
      await page.getByRole('button', { name: '게임에 보내기', exact: true }).first().click()
      const pixelDialog = page.getByRole('dialog', { name: `게임에 보내기 · ${pixelName}` })
      const receiver = pixelDialog.getByLabel('받는 게임')
      await receiver.selectOption('')
      const pixelSend = pixelDialog.getByRole('button', { name: '게임에 보내기', exact: true })
      if (!brokenPythonRules) {
        await pixelSend.click()
        await expect(pixelDialog.getByRole('button', { name: '보냄', exact: true })).toBeVisible()
      }
      const originals = libraryPaths.export(lib.root, pixel.meta.assetId)
      const originalFrames = await readFile(join(originals, 'sheet.png'))
      await receiver.selectOption('ember-miner')
      await expect(pixelDialog.getByText(/그림 시트.*2장/)).toBeVisible()
      await pixelSend.click()
      await expect(pixelDialog.getByRole('button', { name: '보냄', exact: true })).toBeVisible()
      const sentFrames = gameExportDir(lib.root, pixel.meta.assetId, 'ember-miner')
      expect(await readFile(join(originals, 'sheet.png'))).toEqual(originalFrames)
      expect(JSON.parse(await readFile(join(sentFrames, 'export.json'), 'utf8'))).toMatchObject({
        targetProfile: { gameId: 'ember-miner', version: 1 }
      })
      if (fixture) await page.screenshot({ path: join(fixture, 'aixel-frames-send.png') })
      await pixelDialog.getByRole('button', { name: '닫기' }).click()
      await page.getByRole('button', { name: '라이브러리' }).click()
      const setRow = page.getByRole('row').filter({ hasText: '스킬 그림 묶음' })
      await setRow.getByRole('button', { name: setName, exact: true }).click()
      await page.getByRole('button', { name: '게임에 보내기', exact: true }).click()
      const setDialog = page.getByRole('dialog', { name: `게임에 보내기 · ${setName}` })
      await setDialog.getByLabel('받는 게임').selectOption('')
      await expect(setDialog.getByRole('status')).toHaveText('보낼 수 있음 · 4개')
      const setSend = setDialog.getByRole('button', { name: '게임에 보내기', exact: true })
      await expect(setSend).toBeEnabled()
      await expect(setSend).toHaveCSS('height', '36px')
      const sendSize = await setSend.boundingBox()
      await setSend.click()
      const sent = setDialog.getByRole('button', { name: '보냄', exact: true })
      await expect(sent).toBeDisabled()
      await expect(setDialog.getByRole('status')).toHaveText('보냄')
      const sentSize = await sent.boundingBox()
      expect(sentSize?.width).toBe(sendSize?.width)
      expect(sentSize?.height).toBe(sendSize?.height)
      await expect(setDialog.getByRole('button', { name: '보관함에서 보기' })).toBeEnabled()
      await expect(setDialog).toContainText('「aixel에서 가져오기」')
      const setBundle = libraryPaths.export(lib.root, setId)
      const set = JSON.parse(await readFile(join(setBundle, 'set.json'), 'utf8'))
      expect(Object.keys(set.phases)).toEqual(['cast', 'travel', 'hit', 'end'])
      expect(Object.values(set.phases).every(Boolean)).toBe(true)
      const original = await readFile(join(setBundle, 'export.json'))
      await setDialog.getByLabel('받는 게임').selectOption('ember-miner')
      await expect(setSend).toBeEnabled()
      await setSend.click()
      await expect(sent).toBeVisible()
      const received = gameExportDir(lib.root, setId, 'ember-miner')
      expect(JSON.parse(await readFile(join(received, 'export.json'), 'utf8'))).toMatchObject({
        targetProfile: { gameId: 'ember-miner', version: 1 }
      })
      expect(await readFile(join(setBundle, 'export.json'))).toEqual(original)
      if (fixture) await page.screenshot({ path: join(fixture, 'aixel-set-send.png') })
      if (fixture) await writeFile(join(fixture, 'fixture.json'), JSON.stringify({ library: lib.root, name, assetId: asset.meta.assetId, setName, setId }))
    } finally {
      await app.close()
    }
  } finally {
    if (!fixture) await rm(temp, { recursive: true, force: true })
  }
})
