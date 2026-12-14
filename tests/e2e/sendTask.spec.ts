import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveAssetMeta } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { motionStageId, settingsPath, type MotionSettings } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { setAssetFinish, versionRef } from '../../src/core/stages/state'
import { FINISH_OFF, FINISH_STEP_ON } from '../../src/shared/finish'
import { DIRECTIONS_STAGE, withFlips } from '../../src/shared/rig'
import { seedTouch } from '../fixtures/rigCharacter'

test('W74: 일 줄에서 보낼 묶음을 비교하고 aixel 보관함에 내보낸다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-send-task-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '보내기 시험')
    const { asset } = await createCharacter(lib.root, { name: '기사', request: '작은 기사', gameId: null })
    const image = blankImage(64, 64)
    for (let y = 16; y < 48; y++) {
      for (let x = 20; x < 44; x++) setPixel(image, x, y, '#c0602e')
    }
    await seedTouch(asset, image, ['#14121a', '#c0602e'])
    await seedPixel(asset)
    await sendToGame(lib, asset.meta.assetId, 1)

    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('기사').click()
      await expect(page.locator('.asset-line .asset-finish')).toHaveCount(0)
      await page.locator('.task-strip').getByRole('button', { name: /^게임에 보내기/ }).click()
      await expect(page.getByRole('heading', { name: '게임에 보내기', exact: true })).toBeVisible()
      const plan = page.getByRole('table', { name: '보낼 판' })
      await expect(plan.getByRole('rowheader', { name: '기준 그림' })).toBeVisible()
      await button('기준 그림 비교 보기').click()
      await expect(button('기준 그림 비교 보기')).toHaveAttribute('aria-pressed', 'true')
      const compare = page.getByRole('region', { name: '보낼 그림 비교' })
      await expect(compare).toContainText('지난 1번째 묶음 · 1판')
      await expect(compare).toContainText('이번 묶음 · 1판')
      await expect(compare.locator('.pic-tag-left')).toContainText('지난 1번째 묶음 · 1판 · 기준 그림')
      await expect(compare.locator('.pic-tag-right')).toContainText('이번 묶음 · 1판 · 기준 그림')
      await expect(compare.getByRole('group', { name: '비교 방식' })).toHaveCSS('height', '36px')
      await compare.getByText('더 보기', { exact: true }).click()
      const side = compare.getByRole('group', { name: '나란히 보기 방식' })
      await expect(side.getByRole('button', { name: '나란히 · 끔', exact: true })).toHaveCSS('height', '36px')
      await side.getByRole('button', { name: '나란히 · 끔', exact: true }).click()
      await expect(compare.locator('.pic-tag-left').filter({ hasText: '지난 1번째 묶음' })).toHaveCSS('white-space', 'normal')
      await button('밀어 보기 · 끔').click()
      await expect(button('밀어 보기 · 켬')).toBeVisible()
      await button('겹쳐 보기 · 끔').click()
      await expect(compare.getByRole('slider', { name: '위 그림' })).toBeVisible()
      const send = button('묶음 전체 보내기')
      await expect(send).toBeDisabled()
      await expect(page.getByRole('region', { name: '보낼 수 없는 까닭' })).toContainText('같은 판과 설정으로 이미')

      const more = page.locator('.send-more')
      await more.getByText('더 보기', { exact: true }).click()
      await expect(more.getByRole('heading', { name: '지난 묶음', exact: true })).toBeVisible()
      await more.getByRole('checkbox', { name: '외곽선', exact: true }).check()
      await expect(plan).toContainText(/바뀐 칸 [1-9][\d,]*개/)
      await expect(send).toBeEnabled()
      await send.click()
      await expect(page.getByRole('region', { name: 'aixel 보관함에 내보내기' })).toContainText('2번째 묶음')
      await expect(page.getByRole('region', { name: '게임에서 가져오기' })).toContainText('「aixel에서 가져오기」')
      const bundle = join(libraryPaths.export(lib.root, asset.meta.assetId), 'export.json')
      expect(JSON.parse(await readFile(bundle, 'utf8'))).toMatchObject({ name: '기사', exportVersion: 2 })
      await button('기사').click()
      await expect(page.locator('.task-strip')).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

/** B7: a 픽셀 판 too, so the character has its tasks (since fix1 one with only 손질 is a 과도기 character on the stage screens). */
async function seedPixel(asset: Parameters<typeof seedTouch>[0]) {
  const touched = await new StageStore<PixelDocument>(asset, '04-touch').readVersion(1)
  const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
  await pixel.createDraft(touched.document, 'human', { inputs: [], startedFrom: null })
  await pixel.commitVersion('human')
}

async function failNextRename(app: ElectronApplication, target: string) {
  await app.evaluate(async (_electron, path) => {
    const fs = process.getBuiltinModule('node:fs/promises')
    const { basename, dirname, join } = process.getBuiltinModule('node:path')
    const realPath = join(await fs.realpath(dirname(path)), basename(path))
    const rename = fs.rename
    fs.rename = async function failOnce(from, to) {
      if (to !== path && to !== realPath) return rename(from, to)
      fs.rename = rename
      throw new Error('보내기 화면 시험에서 파일 쓰기 중단')
    }
  }, target)
}

test('W74: 옛 기준 확인을 취소하고, 바뀐 판을 확인한 뒤 실패한 묶음을 실제로 다시 보낸다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-send-retry-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '다시 보내기 시험')
    const { asset } = await createCharacter(lib.root, { name: '기사', request: '작은 기사', gameId: null })
    const image = blankImage(16, 16)
    setPixel(image, 7, 7, '#c0602e')
    await seedTouch(asset, image)
    await seedPixel(asset)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const base = await touch.readVersion(1)
    const oldSource = versionRef(asset, base)
    const id = randomUUID()
    asset.meta.motions['걷기'] = id
    await saveAssetMeta(asset)
    const walk = new StageStore<PixelDocument>(asset, motionStageId(id))
    const settings: MotionSettings = {
      request: { name: '걷기', description: '', frameCount: 1, loop: true }, source: oldSource, plan: { kind: 'draw', rows: [] }
    }
    await walk.createDraft(base.document, 'human', { inputs: [oldSource], startedFrom: null })
    await writeJsonAtomic(settingsPath(walk), settings)
    await walk.commitVersion('human')
    await sendToGame(lib, asset.meta.assetId, 1)
    await writeJsonAtomic(join(asset.dir, 'stages', motionStageId(randomUUID()), 'exported', 'v1.json'), { exportVersion: 1 })

    setPixel(image, 8, 7, '#c0602e')
    const changed = pixelDocument(image.width, image.height, ['#c0602e'], await asset.blobs.put(encodePng(image), 'png'))
    await touch.replaceDraft(changed, 'human', { inputs: [], startedFrom: null }, await touch.readDraft())
    const next = await touch.commitVersion('human')
    const directions = new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE)
    await directions.createDraft({ ...next.document, directions: withFlips({ set: 'quarter', base: 'se', drawn: { ne: 'f1' }, flip: {} }) },
      'human', { inputs: [versionRef(asset, next)], startedFrom: null })
    await directions.commitVersion('human')
    const bundle = join(libraryPaths.export(lib.root, asset.meta.assetId), 'export.json')
    const readBundle = async () => JSON.parse(await readFile(bundle, 'utf8'))

    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const openSend = () => page.locator('.task-strip').getByRole('button', { name: /^게임에 보내기/ }).click()
      const warning = page.getByRole('group', { name: '옛 기준 동작과 함께 보내기' })
      const plan = page.getByRole('table', { name: '보낼 판' })
      const archive = page.getByRole('region', { name: 'aixel 보관함에 내보내기' })
      await button('기사').click()
      await openSend()
      await expect(plan.getByRole('row', { name: /^걷기/ })).toContainText('최신 아님')
      await button('묶음 전체 보내기').click()
      await expect(warning).toBeVisible()
      await button('동작 먼저 고치기').click()
      await expect(page.getByRole('heading', { name: '게임에 보내기', exact: true })).toHaveCount(0)
      expect(await readBundle()).toMatchObject({ exportVersion: 1 })
      await button('기사').click()
      await openSend()
      await button('묶음 전체 보내기').click()
      await setAssetFinish({ root: lib.root, assetId: asset.meta.assetId }, { ...FINISH_OFF, outline: FINISH_STEP_ON.outline })
      await button('그대로 보내기').click()
      await expect(page.getByText('보낼 내용이 바뀌었습니다', { exact: true })).toBeVisible()
      await expect(page.getByText(/보내려던 사이 보낼 판/)).toBeVisible()
      await expect(button('묶음 전체 보내기')).toBeEnabled()
      await expect(button('묶음 전체 다시 보내기')).toHaveCount(0)
      expect(await readBundle()).toMatchObject({ exportVersion: 1 })

      await button('묶음 전체 보내기').click()
      await expect(warning).toBeVisible()
      await failNextRename(app, libraryPaths.export(lib.root, asset.meta.assetId))
      await button('그대로 보내기').click()
      await expect(button('묶음 전체 다시 보내기')).toBeEnabled()
      await expect(archive).toContainText('1번째 묶음')
      expect(await readBundle()).toMatchObject({ exportVersion: 1 })

      const walkMark = join(walk.dir, 'exported', 'v1.json')
      await failNextRename(app, walkMark)
      await button('묶음 전체 다시 보내기').click()
      await expect(warning).toBeVisible()
      await button('그대로 보내기').click()
      await expect(archive).toContainText('2번째 묶음')
      expect(await app.evaluate(() => process.getBuiltinModule('node:fs/promises').rename.name)).not.toBe('failOnce')
      expect(await readBundle()).toMatchObject({ exportVersion: 2, motions: { 걷기: { motionId: id } } })
      for (const mark of [join(touch.dir, 'exported', 'v2.json'), join(directions.dir, 'exported', 'v1.json'), walkMark]) {
        expect(JSON.parse(await readFile(mark, 'utf8'))).toMatchObject({ exportVersion: 2 })
      }
      await expect(page.getByText('2번째 묶음이 보관함에 있습니다', { exact: true })).toBeVisible()
      const more = page.locator('.send-more')
      await more.getByText('더 보기', { exact: true }).click()
      await expect(more.getByRole('listitem').filter({ hasText: '2번째 묶음' })).toContainText('걷기 1판')
      await expect(more.getByRole('listitem').filter({ hasText: '1번째 묶음' })).toContainText('이름을 확인할 수 없는 항목 1판')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
