import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { createStyleDraft, publishStyleDraft } from '../../src/core/styles'

async function contents(dir: string): Promise<string[]> {
  const entries = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
  return (await Promise.all(entries.map(async ({ parentPath, name }) => `${join(parentPath, name)} ${(await readFile(join(parentPath, name))).toString('base64')}`))).sort()
}

test('설정에서 옵션 확인을 열어 두 설정의 요청과 픽셀 그림을 견준다', async () => {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'aixel-w108-e2e-')))
  try {
    const lib = await createLibrary(join(temp, 'library'), '옵션 시험')
    await mkdir(libraryPaths.profiles(lib.root), { recursive: true })
    await writeFile(join(libraryPaths.profiles(lib.root), 'game.json'), JSON.stringify({
      schemaVersion: 1, gameId: 'game', name: '숲의 기사', version: 1, view: 'side', camera: 'side', tileSize: { width: 16, height: 16 },
      palette: ['#14121a', '#c0602e'], style: '어두운 숲', referenceHeight: 48, characters: [], items: []
    }))
    const draft = await createStyleDraft(lib)
    await publishStyleDraft(lib, draft.draftId, {
      name: '먹선', description: '굵은 먹선으로 그립니다.', representativeImages: [], paletteRef: null,
      pixelization: { outline: { mode: 'keep' }, dithering: 'off', edgeMidtones: false }
    }, draft.revision)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'electron')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
      await expect(page.locator('.lib-new')).toBeVisible()
      const before = await contents(lib.root)
      await page.getByRole('button', { name: '설정', exact: true }).click()
      await page.getByRole('button', { name: '옵션 확인' }).click()
      const why = page.getByRole('region', { name: '까닭' }).filter({ visible: true })

      await expect(why.getByRole('listitem')).toHaveText([/초기 자세.*앞뒤로 조금 벌리기 → 팔 내리기.*문장 바뀜/])
      await expect(page.getByLabel('지금 설정의 요청 글')).toContainText('붉은 망토를 두른 기사')
      await expect(page.getByLabel('견줄 설정의 요청 글').locator('mark')).not.toHaveCount(0)
      await expect(page.getByLabel('견줄 설정의 요청 글').locator('mark').first()).toBeInViewport()
      await expect(why.getByRole('listitem').first()).toBeInViewport()
      await page.getByLabel('팔레트 · 견줄 설정').filter({ visible: true }).selectOption({ label: '고르지 않음' })
      await expect(why.getByRole('listitem').filter({ hasText: '팔레트' })).toContainText('AI에 전달되지 않음')
      await page.getByLabel('화풍 · 견줄 설정').selectOption({ label: '먹선 1판' })
      await expect(page.getByLabel('견줄 설정의 요청 글').locator('mark').filter({ hasText: '굵은 먹선으로 그립니다.' })).toBeVisible()
      await page.screenshot({ path: test.info().outputPath('request.png') })
      await page.getByRole('button', { name: '두 설정 같게' }).filter({ visible: true }).click()
      await expect(why).toContainText('두 설정이 같습니다.')

      await page.getByRole('tab', { name: '픽셀화' }).click()
      await expect(why.getByRole('listitem')).toHaveText([/초안 방식.*\d+칸 바뀜/], { timeout: 30_000 })
      await page.getByLabel('그늘색 · 견줄 설정').selectOption({ label: '빛 왼쪽 위' })
      await expect(why.getByRole('listitem').filter({ hasText: '그늘색' })).toContainText(/\d+칸 바뀜/, { timeout: 30_000 })
      await page.screenshot({ path: test.info().outputPath('pixels.png') })
      await page.getByLabel('디더링 · 견줄 설정').selectOption({ label: '씀' })
      await expect(why.getByRole('listitem').filter({ hasText: '디더링' })).toContainText('그림 계산에는 안 쓰임', { timeout: 30_000 })
      await expect(page.getByLabel('견줄 설정의 손질 요청 글').locator('mark')).not.toHaveCount(0)
      await page.getByLabel('키 · 견줄 설정').fill('63')
      await expect(page.getByRole('status').filter({ hasText: '최대 62px' })).toBeVisible()

      expect(await contents(lib.root)).toEqual(before)
      await page.getByRole('button', { name: '라이브러리', exact: true }).click()
      await expect(page.locator('.lib-new')).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
