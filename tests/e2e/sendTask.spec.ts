import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, setPixel } from '../../src/core/png'
import { sendToGame } from '../../src/core/sendToGame'
import { createCharacter } from '../../src/core/stages'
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
