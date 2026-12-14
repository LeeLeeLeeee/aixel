import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary } from '../../src/core/library'

// M32: 처음 쓰는 사람의 Python에 Pillow나 NumPy가 없으면 라이브러리 위 줄에 안내와 설정으로 가는 단추가 나온다.
test('그림 도구가 없는 Python이면 안내를 보이고 설정을 연다', async () => {
  test.setTimeout(90_000)
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m32-python-'))
  try {
    const root = join(temp, 'lib')
    const userData = join(temp, 'user')
    await createLibrary(root, 'Python 안내')
    await mkdir(userData)
    const noPil = join(temp, 'python-no-pil')
    await writeFile(noPil, '#!/bin/sh\necho "ModuleNotFoundError: No module named \'PIL\'" >&2\nexit 1\n', { mode: 0o755 })
    await writeJsonAtomic(join(userData, 'stage-settings.json'), { pythonPath: noPil, agyDraw: false })
    const inherited = Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + userData], env: { ...Object.fromEntries(inherited), AIXEL_LIBRARY: root } })
    try {
      const page = await app.firstWindow()
      const notice = page.getByRole('button', { name: 'Python 도구 필요 · 설정 열기' })
      await expect(notice).toBeVisible({ timeout: 20_000 })
      await expect(notice).toHaveAttribute('title', /그림 도구\(Pillow, NumPy\)가 있는 Python이 필요합니다/)
      await notice.click()
      const settings = page.getByRole('dialog', { name: '설정' })
      await expect(settings).toBeVisible()
      await expect(settings).toContainText('쓸 수 없음 · 그림 도구(Pillow, NumPy)가 있는 Python이 필요합니다')
      const python = process.env.AIXEL_TEST_PYTHON
      if (!python) return
      // A Python with the tools, saved in 설정: the notice goes away once the settings close.
      const path = settings.locator('#python-path')
      await expect(path).toBeVisible()
      await path.fill(python)
      await settings.getByRole('button', { name: '저장' }).click()
      await expect(settings).toContainText('쓸 수 있음', { timeout: 15_000 })
      await expect(path).toBeHidden()
      await settings.locator('summary').filter({ hasText: '자세히' }).click()
      await expect(settings).toContainText('쓸 수 있음')
      await expect(path).toBeVisible()
      await settings.getByRole('button', { name: '닫기' }).click()
      await expect(notice).toHaveCount(0, { timeout: 15_000 })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
