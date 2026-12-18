import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { listAssetIds } from '../../src/core/library'
import { appendDesignCandidates, createCharacter } from '../../src/core/stages'
import { openNewAsset } from './newAsset'
import { waitForTaskScreen } from './stageScreen'
import { prepareTaskFixture, writeTestSettings } from './taskFixture'
import { backToLibrary, button, lnFixture } from './w74LnFixture'
import { DESIGN_PICTURES } from './w74Tasks'

async function shot(page: Page, name: string): Promise<void> {
  if (process.env.AIXEL_E2E_SHOTS) {
    await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, `w92-${name}.png`) })
  }
}

async function pythonFixture(name: string, hasCandidate: boolean) {
  const fixture = await prepareTaskFixture(name)
  const dir = dirname(fixture.library.root)
  const defaultBin = join(dir, 'bin')
  const pyenv = join(dir, 'pyenv')
  const candidateBin = join(pyenv, 'versions', '3.13.5', 'bin')
  const candidate = join(candidateBin, 'python3')
  const manual = join(dir, 'manual python', 'python3')
  const missing = "#!/bin/sh\nprintf '%s\\n' Pillow NumPy\nexit 1\n"
  await mkdir(defaultBin)
  await mkdir(dirname(manual))
  await mkdir(hasCandidate ? candidateBin : join(pyenv, 'versions'), { recursive: true })
  await writeFile(join(defaultBin, 'python3'), missing, { mode: 0o755 })
  await writeFile(manual, "#!/bin/sh\nprintf '%s\\n' NumPy\nexit 1\n", { mode: 0o755 })
  if (hasCandidate) await writeFile(candidate, "#!/bin/sh\necho 3.13.5\n", { mode: 0o755 })
  const launch = {
    ...fixture.launch,
    env: {
      ...fixture.launch.env, PATH: `${defaultBin}:${process.env.PATH ?? ''}`, PYENV_ROOT: pyenv,
      // The real system installations must not influence this fixture's result.
      PYTHONHOME: join(dir, 'no-system-python')
    }
  }
  return { ...fixture, launch, candidate, manual }
}

test('기본 Python에 모듈이 없으면 pyenv에서 찾아 표시하고, 직접 고른 경로는 다음 시작에도 쓴다', async () => {
  const fixture = await pythonFixture('Python 자동으로 찾음', true)
  try {
    await writeTestSettings(fixture.userData, { pythonPath: 'python3', agyDraw: false })
    const app = await electron.launch(fixture.launch)
    try {
      const page = await app.firstWindow()
      await button(page, '설정').click()
      const settings = page.getByRole('dialog', { name: '설정' })
      const path = settings.getByLabel('Python 파일 위치')
      const status = settings.getByRole('status')
      const saved = async () => JSON.parse(await readFile(join(fixture.userData, 'stage-settings.json'), 'utf8'))
      await expect(path).toHaveValue(fixture.candidate)
      await expect(status).toHaveText('자동으로 찾음 · 3.13.5')
      await shot(page, 'python-자동')
      await settings.getByLabel('그림 요청에 agy 쓰기').check()
      await settings.getByRole('button', { name: '저장', exact: true }).click()
      await expect(settings.getByText('저장됨', { exact: true })).toBeVisible()
      await expect(status).toHaveText('자동으로 찾음 · 3.13.5')
      expect(await saved()).toMatchObject({ pythonPath: 'python3', agyDraw: true })
      await path.fill(fixture.manual)
      await settings.getByRole('button', { name: '저장', exact: true }).click()
      await expect(status).toHaveText('사용 불가 · NumPy 없음')
      expect(await saved()).toMatchObject({ pythonPath: fixture.manual })
    } finally {
      await app.close()
    }

    const reopened = await electron.launch(fixture.launch)
    try {
      const page = await reopened.firstWindow()
      await button(page, 'Python 도구 필요 · 설정 열기').click()
      const settings = page.getByRole('dialog', { name: '설정' })
      await expect(settings.getByLabel('Python 파일 위치')).toHaveValue(fixture.manual)
      await expect(settings.getByRole('status')).toHaveText('사용 불가 · NumPy 없음')
      await shot(page, 'python-직접-입력')
    } finally {
      await reopened.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('자동으로 찾은 Python이 없으면 빠진 모듈과 복사할 설치 명령을 보여 준다', async () => {
  const fixture = await pythonFixture('Python 모듈 없음', false)
  try {
    await writeTestSettings(fixture.userData, { pythonPath: 'python3' })
    const app = await electron.launch(fixture.launch)
    try {
      const page = await app.firstWindow()
      const install = 'python3 -m pip install pillow numpy'
      await button(page, 'Python 도구 필요 · 설정 열기').click()
      const settings = page.getByRole('dialog', { name: '설정' })
      await expect(settings.getByLabel('Python 파일 위치')).toHaveValue('python3')
      await expect(settings.getByRole('status')).toHaveText('사용 불가 · Pillow 없음 · NumPy 없음')
      await expect(settings.getByText(install, { exact: true })).toBeVisible()
      await shot(page, 'python-모듈-없음')
      // Record what the button copies without changing the desktop clipboard.
      await page.evaluate(() => {
        Object.defineProperty(navigator.clipboard, 'writeText', {
          value: async (text: string) => { document.body.dataset.testClipboard = text }
        })
      })
      await settings.getByRole('button', { name: '설치 명령 복사' }).click()
      await expect(settings.getByRole('button', { name: '복사함' })).toBeVisible()
      await expect(page.locator('body')).toHaveAttribute('data-test-clipboard', install)
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('라이브러리 시안에서 시작하면 원본 이름 뒤에 비어 있는 번호를 붙인다', async () => {
  const fixture = await lnFixture('라이브러리 시안 이름')
  try {
    const lib = fixture.library
    const { asset } = await createCharacter(lib.root, { name: '토리', request: '도토리 머리 아이', gameId: null, partRig: 'biped' })
    const bytes = await readFile(join(DESIGN_PICTURES, 'cand1.png'))
    await appendDesignCandidates({ root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }, [{ bytes, tool: 'codex' }])
    await fixture.run(async (page) => {
      await openNewAsset(page)
      await button(page, '사람형 (두발)').click()
      const name = page.locator('#new-name')
      const source = page.locator('#new-design-source')
      await expect(name).toHaveAttribute('placeholder', /「사람형 1」/)
      for (const number of [2, 3]) {
        await source.selectOption({ label: '토리 · 시안 1' })
        await expect(page.getByAltText('시작 그림 · 토리 · 시안 1')).toBeVisible()
        await expect(name).toHaveValue('')
        await expect(name).toHaveAttribute('placeholder', new RegExp(`「토리 ${number}」`))
        await name.scrollIntoViewIfNeeded()
        await shot(page, `시안-토리-${number}`)
        await button(page, /^에셋 만들기/).click()
        await waitForTaskScreen(page, '디자인 고르기')
        const assets = await Promise.all((await listAssetIds(lib)).map((id) => openAsset(lib, id)))
        expect(assets.map(({ meta }) => meta.name)).toContain(`토리 ${number}`)
        await backToLibrary(page)
        await openNewAsset(page)
      }
      expect(await fixture.calls()).toHaveLength(0)
    })
  } finally {
    await fixture.dispose()
  }
})
