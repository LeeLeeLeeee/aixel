import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveEffectTemplateFrom } from '../../src/core/effectLayerTemplates'
import { createLibrary, openLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createKindAsset } from '../../src/core/stages/kinds'
import { openNewAsset, openPart, pickMethod } from './newAsset'

// M45: 새 이펙트 → 레이어로 만들기 → 템플릿 관리. 내가 만든 템플릿만 이름과 순서를 바꾸고, 기본 템플릿은 맨 위에 그대로입니다.
// 이름을 바꿔도 적어 둔 캔버스 크기는 그대로입니다.
test('M45: 내가 만든 이펙트 템플릿의 이름과 순서를 바꿈', async () => {
  test.setTimeout(90_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m45-templates-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const { asset } = await createKindAsset({
      root: lib.root, name: '폭발', request: '폭발', gameId: null, layered: { template: 'explosion' },
      settings: { kind: 'effect', effect: { frameWidth: 96, frameHeight: 80, frameCount: 4, durationMs: 100, loop: false } }
    })
    const library = await openLibrary(lib.root)
    await saveEffectTemplateFrom(library, { assetId: asset.meta.assetId, name: '큰 폭발' })
    await saveEffectTemplateFrom(library, { assetId: asset.meta.assetId, name: '작은 폭발' })
    app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'settings')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const names = () => page.getByLabel('이펙트 템플릿').getByRole('button').locator('span')

    await openNewAsset(page)
    await button('이펙트').click()
    await pickMethod(page, '레이어로 만들기', '만드는 법')
    await expect(names()).toHaveText(['마법진', '폭발', '큰 폭발', '작은 폭발'])
    const templateMore = button('템플릿 관리')
    const manage = page.getByRole('group', { name: '템플릿 관리', exact: true })
    await expect(manage).toBeHidden()
    await templateMore.click()
    await expect(manage).toBeVisible()

    // 기본 템플릿은 고르기만 하고 바꾸지 못합니다.
    await page.getByLabel('이펙트 템플릿').getByRole('button', { name: /^폭발/ }).click()
    await expect(manage.getByLabel('템플릿 이름')).toBeDisabled()
    for (const name of ['이름 바꾸기', '지우기', '위로', '아래로']) await expect(manage.getByRole('button', { name, exact: true })).toBeDisabled()
    await expect(page.getByRole('group', { name: '고른 템플릿의 레이어 (위가 앞)' }).getByRole('listitem').first()).toBeVisible()
    await templateMore.click()
    await expect(manage).toBeHidden()

    await openPart(page, 'canvas')
    const canvasWidth = page.getByLabel('캔버스 가로', { exact: true })
    const below = () => Promise.all([templateMore, canvasWidth].map((field) => field.evaluate((el: HTMLElement) => el.offsetTop)))
    const before = await below()
    await page.getByLabel('이펙트 템플릿').getByRole('button', { name: /^작은 폭발/ }).click()
    expect(await below()).toEqual(before)
    await canvasWidth.fill('120')
    await templateMore.click()
    await manage.getByLabel('템플릿 이름').fill('불꽃 폭발')
    await manage.getByRole('button', { name: '이름 바꾸기', exact: true }).click()
    await expect(names()).toHaveText(['마법진', '폭발', '큰 폭발', '불꽃 폭발'])
    await expect(page.getByLabel('고른 템플릿의 레이어 (위가 앞)')).toContainText('불꽃 폭발')
    await openPart(page, 'canvas')
    await expect(canvasWidth).toHaveValue('120')
    await templateMore.click()

    await manage.getByRole('button', { name: '위로', exact: true }).click()
    await expect(names()).toHaveText(['마법진', '폭발', '불꽃 폭발', '큰 폭발'])
    // 내 템플릿의 맨 위라 더 올리지 못합니다.
    await expect(manage.getByRole('button', { name: '위로', exact: true })).toBeDisabled()
    await expect(manage.getByRole('button', { name: '아래로', exact: true })).toBeEnabled()

    const remove = manage.getByRole('button', { name: '지우기', exact: true })
    let prompt = ''
    page.once('dialog', async (dialog) => { prompt = dialog.message(); await dialog.dismiss() })
    await remove.click()
    expect(prompt).toBe('「불꽃 폭발」 이펙트 템플릿을 지울까요?')
    await expect(names()).toHaveText(['마법진', '폭발', '불꽃 폭발', '큰 폭발'])
    page.once('dialog', (dialog) => dialog.accept())
    await remove.click()
    await expect(names()).toHaveText(['마법진', '폭발', '큰 폭발'])
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})
