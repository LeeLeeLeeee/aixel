import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'

test('빈 값 이펙트에 층을 추가하고 값을 저장한 뒤 되돌린다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-values-'))
  const name = '첫 충격파'
  try {
    const lib = await createLibrary(join(temp, 'lib'), '값 이펙트 시험')
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${join(temp, 'user')}`],
      env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '이펙트', exact: true }).click()
      await page.getByRole('button', { name: '값으로 만들기', exact: true }).click()
      await page.getByRole('textbox', { name: '이름', exact: true }).fill(name)
      await page.getByRole('button', { name: '값 이펙트 만들기', exact: true }).click()
      await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
      await expect(page.getByText('아직 층이 없습니다.', { exact: false })).toBeVisible()
      const save = page.getByRole('button', { name: '판으로 저장' })
      await expect(save).toBeDisabled()
      await page.getByRole('button', { name: '층 더하기' }).click()
      const width = page.getByRole('spinbutton', { name: '끝 크기 px' })
      await expect(width).toHaveValue('14')
      await width.fill('22')
      await width.press('Enter')
      await expect(width).toHaveValue('22')
      await save.click()
      await expect(page.getByText('값 이펙트 · 판 1', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: '되돌리기', exact: true }).click()
      await expect(width).toHaveValue('14')
      await expect(page.getByText('값 이펙트 · 판 1 · 고친 것 있음')).toBeVisible()
      await page.getByRole('button', { name: '다시 하기', exact: true }).click()
      await expect(width).toHaveValue('22')
      await expect(save).toBeDisabled()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
