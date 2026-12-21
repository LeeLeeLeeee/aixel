import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary } from '../../src/core/library'
import { appWithRules, prepareTaskFixture } from './taskFixture'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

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
      await expect(settings.getByRole('status')).toContainText('그림 도구(Pillow, NumPy)가 있는 Python이 필요합니다')
      await expect(settings.getByText('픽셀·정리 스크립트 · 비우고 저장하면 자동으로 찾습니다.', { exact: true })).toBeVisible()
      const ai = settings.getByRole('tab', { name: 'AI 실행' })
      const local = settings.getByRole('tab', { name: '그림 처리' })
      await expect(local).toHaveAttribute('aria-selected', 'true')
      await ai.click()
      await expect(settings.getByLabel('Python 파일 위치')).toBeHidden()
      const codex = settings.getByRole('group', { name: 'Codex', exact: true })
      await codex.locator('summary').click()
      await expect(codex.getByText('~/.codex · ~/.codex-* · CODEX_HOME', { exact: true })).toBeVisible()
      const model = codex.getByPlaceholder('CLI 기본 모델')
      await model.fill('test-model')
      await local.click()
      await rm(noPil)
      await expect(settings.getByRole('button', { name: '다시 검사' })).toBeVisible()
      await settings.getByRole('button', { name: '다시 검사' }).click()
      await expect(settings.getByRole('status')).toContainText('Python을 찾지 못했습니다')
      // Declared above: without it the run stops first, or skips this file when told to.
      const python = process.env.AIXEL_TEST_PYTHON!
      // A Python with the tools, saved in 설정: the notice goes away once the settings close.
      const path = settings.getByLabel('Python 파일 위치')
      await expect(path).toBeVisible()
      await path.fill(python)
      await ai.click()
      await expect(model).toHaveValue('test-model')
      await local.click()
      await expect(path).toHaveValue(python)
      await ai.click()
      await expect(model).toHaveValue('test-model')
      await model.fill('')
      await local.click()
      await settings.getByRole('button', { name: '저장' }).click()
      await expect(settings).toContainText('사용 가능', { timeout: 15_000 })
      await ai.click()
      await expect(path).toBeHidden()
      await local.click()
      await expect(settings).toContainText('사용 가능')
      await expect(path).toBeVisible()
      await settings.getByRole('button', { name: '닫기' }).click()
      await expect(notice).toHaveCount(0, { timeout: 15_000 })

      const slowPython = join(temp, 'python-slow-no-pil')
      await writeFile(slowPython, '#!/bin/sh\nsleep 3\necho "Pillow unavailable" >&2\nexit 1\n', { mode: 0o755 })
      await page.getByRole('button', { name: '설정', exact: true }).click()
      await local.click()
      await path.fill(slowPython)
      await settings.getByRole('button', { name: '저장' }).click()
      await expect(settings.getByRole('status')).toHaveText('Python 검사 중')
      await expect(settings.getByRole('status')).toContainText('사용 불가', { timeout: 15_000 })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('Python 자동 탐색 설정의 오류를 설정에서 확인한다', async ({}, testInfo) => {
  const fixture = await prepareTaskFixture('Python 자동 탐색 설정 오류')
  try {
    const cwd = await appWithRules(join(fixture.userData, '..', 'app'), (rules) => writeFile(join(rules, 'pythonDiscovery.json'), '{}'))
    const app = await electron.launch({ ...fixture.launch, cwd })
    try {
      const page = await app.firstWindow()
      await page.getByRole('button', { name: 'Python 도구 필요 · 설정 열기' }).click()
      const settings = page.getByRole('dialog', { name: '설정' })
      await expect(settings.getByRole('status')).toContainText('Python 자동 탐색 설정 파일의 형식이 올바르지 않습니다.')
      await settings.screenshot({ path: testInfo.outputPath('invalid-python-rules.png') })
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})
