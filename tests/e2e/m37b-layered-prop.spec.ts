import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { currentStage } from './w82Tabs'
import { writeTestSettings } from './taskFixture'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { createLibrary, listAssetIds } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { savePropTemplateFrom } from '../../src/core/propTemplates'
import { StageStore } from '../../src/core/stage'
import { pixelDocument } from '../../src/core/stages/pictures'
import { openNewAsset, openPart, pickTool } from './newAsset'

// M37b: 새 소품 → 레이어로 만들기 → 템플릿에서 → 폭포. 템플릿이 소품 설정과 바탕 요청을 채우고, 기본 템플릿은 이름만
// 바꾸며, 만든 소품은 04 손질 다음에 레이어 편집 단계가 열립니다. 시안 요청은 PATH의 가짜 codex(fake-cli.mjs)가 받습니다.
// AIXEL_E2E_SHOTS: save screenshots.
const SRC = resolve('tests/fixtures/m2-design')
const DARK = '#14121a'

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.AIXEL_E2E_SHOTS
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`) })
}

test('M37b: 폭포 템플릿으로 레이어 소품을 만들고 바탕 뒤 레이어 편집이 열림', async () => {
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m37b-'))
  const bin = join(temp, 'bin')
  await mkdir(bin)
  await writeFile(join(bin, 'codex'), '#!/bin/sh\nFAKE_PLAN="$(cat "$AIXEL_FAKE_PLAN_FILE")" exec node "$AIXEL_FAKE_CLI" "$@"\n')
  await chmod(join(bin, 'codex'), 0o755)
  const plan = join(temp, 'codex-plan.json')
  await writeFile(plan, JSON.stringify({ designFile: join(SRC, 'cand1.png') }))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    await writeTestSettings(join(temp, 'settings'))
    app = await electron.launch({
      args: ['.', `--user-data-dir=${join(temp, 'settings')}`],
      env: {
        ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}`, CODEX_HOME: join(temp, 'codex-account'),
        AIXEL_FAKE_PLAN_FILE: plan, AIXEL_FAKE_CLI: resolve('tests/fixtures/fake-cli.mjs')
      }
    })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })

    await openNewAsset(page)
    await button('소품').click()
    await expect(button('한 장 그림')).toHaveAttribute('aria-pressed', 'true')
    const templates = page.getByRole('group', { name: '소품 템플릿' })
    await expect(templates.getByRole('button')).toHaveCount(5)
    await button('빈 레이어').click()
    await expect(button('빈 레이어')).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('button', { name: '에셋 만들기' })).toBeDisabled()

    const manage = page.getByRole('group', { name: '템플릿 관리', exact: true })
    await expect(manage).toBeHidden()
    await button('템플릿 관리').click()
    await expect(manage).toBeVisible()
    const preview = page.getByLabel('고른 템플릿의 레이어 (위가 앞)')
    await templates.getByRole('button', { name: /^분수/ }).click()
    await expect(preview).toContainText('물방울')
    await expect(preview).toContainText('받침')
    const strip = page.getByRole('group', { name: '그림 구성' })
    const beforePick = await strip.boundingBox()
    await templates.getByRole('button', { name: /^깃발/ }).click()
    expect(await strip.boundingBox()).toEqual(beforePick)
    await expect(preview).toContainText('깃발 펄럭임')
    await expect(preview).toContainText('깃대')
    await openPart(page, 'prop')
    await expect(page.getByLabel('세로 칸', { exact: true })).toHaveValue('1')

    await templates.getByRole('button', { name: /폭포/ }).click()
    await expect(page.getByLabel('가로 칸', { exact: true })).toHaveValue('2')
    await expect(page.getByLabel('세로 칸', { exact: true })).toHaveValue('3')
    await expect(page.getByLabel('위쪽 여유', { exact: true })).toHaveValue('2')
    await expect(page.locator('#new-request')).not.toHaveValue('')
    // 되돌리면 템플릿이 채운 칸과 요청 글이 함께 앞 템플릿으로 돌아가고, 다시 하면 돌아옵니다.
    const waterfallRequest = await page.locator('#new-request').inputValue()
    await button('되돌리기').click()
    await expect(page.getByLabel('세로 칸', { exact: true })).toHaveValue('1')
    await expect(page.locator('#new-request')).not.toHaveValue(waterfallRequest)
    await button('다시 하기').click()
    await expect(page.getByLabel('세로 칸', { exact: true })).toHaveValue('3')
    await expect(page.locator('#new-request')).toHaveValue(waterfallRequest)
    await button('템플릿 관리').click()
    await expect(preview).toContainText('물안개')
    await expect(preview).toContainText('값 · 더하기')
    await shot(page, 'm37b-1-waterfall')

    // 한 장 그림이나 빈 레이어로 갔다 오면 고른 템플릿이 풀립니다. 눌린 채로 보이면서 만들기가 꺼지지 않습니다.
    const make = page.getByRole('button', { name: '에셋 만들기' })
    const waterfall = templates.getByRole('button', { name: /폭포/ })
    for (const away of ['한 장 그림', '빈 레이어']) {
      await button(away).click()
      await expect(waterfall).toHaveAttribute('aria-pressed', 'false')
      await expect(preview).toHaveCount(0)
      await expect(make).toBeDisabled()
      await waterfall.click()
      await expect(waterfall).toHaveAttribute('aria-pressed', 'true')
      await expect(make).toBeEnabled()
    }

    // 템플릿 관리: 기본은 이름만 바꾸고 지우지 못하며, 되살리기로 돌아옵니다.
    await expect(manage.getByRole('button', { name: '지우기' })).toBeDisabled()
    await page.getByLabel('템플릿 이름', { exact: true }).fill('바위 폭포')
    await manage.getByRole('button', { name: '이름 바꾸기' }).click()
    await expect(templates.getByRole('button', { name: /바위 폭포/ })).toBeVisible()
    await manage.getByRole('button', { name: '기본 템플릿 되살리기' }).click()
    for (const name of [/^폭포/, /^분수/, /^깃발/]) await expect(templates.getByRole('button', { name })).toBeVisible()
    await button('템플릿 관리').click()
    await expect(manage).toBeHidden()
    await shot(page, 'm37b-2-manage')

    await pickTool(page, 'codex')
    const before = new Set(await listAssetIds(lib))
    await page.getByRole('button', { name: '에셋 만들기' }).click()
    await expect(currentStage(page)).toHaveText('시안')
    const made = (await listAssetIds(lib)).filter((id) => !before.has(id))
    expect(made).toHaveLength(1)
    const asset = await openAsset(lib, made[0])
    const request = JSON.parse(await readFile(join(asset.dir, 'kind-request.json'), 'utf8'))
    expect(request.layered).toEqual({ template: 'waterfall' })
    expect(request.settings.prop).toMatchObject({ footprint: { cols: 2, rows: 3 }, heightAllowance: 2, exitFrame: false })
    expect(asset.meta.method).toBe('pixel')

    // 바탕(손질)을 확정하면 레이어 편집이 템플릿 레이어로 열립니다.
    const { width, height } = request.defaults.canvas as { width: number; height: number }
    const image = blankImage(width, height)
    for (let x = 0; x < width; x++) setPixel(image, x, height - 1, DARK)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(width, height, [DARK], await asset.blobs.put(encodePng(image), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    await button('라이브러리').click()
    await button(asset.meta.name).click()
    await expect(currentStage(page)).toHaveText('레이어 편집')
    await expect(page.locator('.ws-tabs .ws-tab-name')).toHaveText(['디자인', '픽셀', '정리', '손질', '레이어 편집', '마무리'])
    const layers = page.getByTestId('layer-editor')
    for (const name of ['반짝이는 줄', '물안개', '물보라', '아래 거품', '물줄기', '바위']) await expect(layers).toContainText(name)
    await shot(page, 'm37b-3-layers-stage')

    await savePropTemplateFrom(lib, { assetId: asset.meta.assetId, name: '내 폭포' })
    await button('라이브러리').click()
    await openNewAsset(page)
    await button('소품').click()
    const own = templates.getByRole('button', { name: /^내 폭포/ })
    await own.click()
    if (!(await manage.isVisible())) await button('템플릿 관리').click()
    const remove = manage.getByRole('button', { name: '지우기' })
    const dismiss = page.waitForEvent('dialog').then(async (dialog) => {
      await dialog.dismiss()
      expect(dialog.message()).toBe('「내 폭포」 소품 템플릿을 지울까요?')
    })
    await Promise.all([dismiss, remove.click()])
    await expect(own).toBeVisible()
    const accept = page.waitForEvent('dialog').then((dialog) => dialog.accept())
    await Promise.all([accept, remove.click()])
    await expect(own).toHaveCount(0)
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})
