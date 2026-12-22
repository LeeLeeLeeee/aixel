import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { writeTestSettings } from './taskFixture'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { createLibrary, listAssetIds } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { openNewAsset, openPart, pickMethod } from './newAsset'
import { toStageScreen } from './stageScreen'

// M38 E2: 새 이펙트 → 레이어로 만들기 → 템플릿에서 → 마법진. 만들면 바로 레이어 편집(캐릭터 무대)으로 가고, 목록에는
// 옮길 수 없는 캐릭터 줄이 앞 레이어와 뒤 레이어 사이에 있습니다. 정한 시간을 바꾸면 실제 시간 글과 반복 막대가 바뀌고,
// 레이어를 고르거나 값을 바꿔도 무대와 오른쪽 칸 자리는 그대로입니다. AIXEL_E2E_SHOTS: save screenshots.
async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.AIXEL_E2E_SHOTS
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`) })
}

const box = async (locator: Locator) => {
  const b = await locator.boundingBox()
  if (!b) throw new Error('보이지 않습니다')
  return b
}

test('M38 E2: 마법진 템플릿으로 레이어 이펙트를 만들고 캐릭터 무대 위에서 고침', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m38-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    await writeTestSettings(join(temp, 'settings'))
    app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'settings')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })

    await openNewAsset(page)
    await button('이펙트').click()
    await pickMethod(page, '레이어로 만들기', '만드는 법')
    const templates = page.getByLabel('이펙트 템플릿')
    await expect(templates.getByRole('button')).toHaveCount(2)
    const make = page.getByRole('button', { name: '레이어 이펙트 만들기' })
    await expect(make).toBeDisabled()
    await templates.getByRole('button', { name: /^마법진/ }).click()
    await openPart(page, 'canvas')
    await expect(page.getByLabel('캔버스 가로', { exact: true })).toHaveValue('80')
    await expect(page.getByLabel('캔버스 세로', { exact: true })).toHaveValue('40')
    await button('템플릿 관리').click()
    await expect(page.getByLabel('고른 템플릿의 레이어 (위가 앞)')).toContainText('뒤')
    await shot(page, 'm38-1-new')

    const before = new Set(await listAssetIds(lib))
    await make.click()
    await expect(page.locator('.ws-tab').first()).toBeVisible()
    await toStageScreen(page)
    await expect(page.locator('.stage-title h1')).toHaveText('레이어 편집')
    await expect(page.locator('.strip-box')).toHaveText([/레이어 편집/])
    const made = (await listAssetIds(lib)).filter((id) => !before.has(id))
    expect(made).toHaveLength(1)
    const asset = await openAsset(lib, made[0])
    const request = JSON.parse(await readFile(join(asset.dir, 'kind-request.json'), 'utf8'))
    expect(request.layered).toEqual({ template: 'magic-circle' })
    expect(request.settings.effect).toMatchObject({ frameWidth: 80, frameHeight: 40 })

    // 목록: 빛 가루(앞) · 캐릭터 · 돌아가는 띠, 룬(뒤).
    const rows = page.locator('.layer-rows > li')
    await expect(rows).toHaveCount(4)
    await expect.poll(() => rows.evaluateAll((items) => items.map((item) => item.getAttribute('data-testid')))).toEqual(
      ['layer-row-rise', 'layer-row-character', 'layer-row-band', 'layer-row-rune'])
    await expect(page.getByTestId('layer-row-rune')).toContainText('뒤 · 그림 없음')
    await expect(page.getByTestId('effect-cast-note')).toContainText('1000ms')
    await expect(page.getByLabel('기준점 x')).toHaveValue('40')
    // 레이어 이펙트의 픽셀 판은 보내지 않는 빈 판이라 픽셀 편집기로 가는 버튼이 없습니다(M38 aixel 리뷰 막힘 1).
    await expect(page.getByRole('button', { name: '직접 고치기' })).toHaveCount(0)
    await shot(page, 'm38-2-editor')

    const stage = page.getByLabel('이펙트 무대')
    const side = page.getByLabel('고른 레이어')
    const stageBox = await box(stage)
    const sideBox = await box(side)

    // 빛 가루: 정한 시간 3000 → 2000. 실제 시간 글과 반복 막대 줄 길이가 바뀝니다.
    await page.getByTestId('layer-row-rise').getByRole('button').first().click()
    // W74 e2eA: 얼마나 트나, 정한 시간, 따라가기, 앞뒤는 이펙트 레이어의 「게임에서」 탭에 있습니다.
    await page.getByRole('tab', { name: '게임에서' }).click()
    const world = button('시작한 자리에 남음')
    const anchor = button('붙는 곳을 따라감')
    await expect(world).toHaveAttribute('aria-pressed', 'true')
    await expect(world.locator('span')).toBeVisible()
    await expect(anchor.locator('span')).toBeHidden()
    await anchor.click()
    await expect(anchor).toHaveAttribute('aria-pressed', 'true')
    await expect(anchor.locator('span')).toBeVisible()
    await expect(world.locator('span')).toBeHidden()
    await world.click()
    await expect(world).toHaveAttribute('aria-pressed', 'true')
    const actual = page.getByTestId('effect-actual')
    await expect(actual).toContainText('실제')
    const firstText = await actual.textContent()
    const barEnd = async () => page.getByTestId('repeat-rise').locator('.repeat-seg').evaluateAll((segs) =>
      Math.max(...segs.map((seg) => seg.getBoundingClientRect().right)))
    const longBar = await barEnd()
    const lasts = page.getByLabel('정한 시간')
    await lasts.fill('2000')
    await lasts.press('Enter')
    await expect(actual).not.toHaveText(firstText ?? '')
    const riseState = page.getByTestId('layer-row-rise').locator('.layer-state')
    await expect(riseState).toHaveText('앞 · 2400ms')
    await expect(riseState).toHaveAttribute('title', /앞 · 2초 · 실제 2400ms/)
    expect(await barEnd()).toBeLessThan(longBar)

    // 룬을 ↑ 두 번: 띠 위로, 그다음 캐릭터 줄을 넘어 앞으로.
    await page.getByTestId('layer-row-rune').getByRole('button').first().click()
    await button('위로').click()
    await expect(rows.nth(2)).toHaveAttribute('data-testid', 'layer-row-rune')
    await button('위로').click()
    await expect.poll(() => rows.evaluateAll((items) => items.map((item) => item.getAttribute('data-testid')))).toEqual(
      ['layer-row-rise', 'layer-row-rune', 'layer-row-character', 'layer-row-band'])
    await expect(page.getByTestId('layer-row-rune')).toContainText('앞 ·')
    // [캐릭터 뒤]로 되돌리면 캐릭터 줄 바로 아래.
    await side.getByRole('button', { name: '캐릭터 뒤' }).click()
    await expect(rows.nth(2)).toHaveAttribute('data-testid', 'layer-row-rune')

    // 기준점 x 40 → 36: 레이어는 그대로.
    const anchorX = page.getByLabel('기준점 x')
    await anchorX.fill('36')
    await anchorX.press('Enter')
    await expect(anchorX).toHaveValue('36')

    // 되돌리기로 기준점이 돌아옵니다.
    await page.getByRole('button', { name: /^되돌리기 · / }).click()
    await expect(anchorX).toHaveValue('40')

    // 고르고 고쳐도 무대와 오른쪽 칸 자리와 크기가 그대로입니다.
    expect(await box(stage)).toEqual(stageBox)
    expect(await box(side)).toEqual(sideBox)
    await shot(page, 'm38-3-edited')

    // 템플릿으로 저장: 내 이펙트 템플릿으로 들어갑니다.
    await button('템플릿으로 저장').click()
    await page.getByLabel('템플릿 이름').fill('내 마법진')
    await button('저장').click()
    await expect(page.locator('.layer-template-note')).toContainText('레이어·캔버스·기준점 저장 · 그림 제외')
    await expect.poll(() => page.evaluate(async (root) => {
      const reply = await window.aixelEffectTemplates.list(root)
      return reply.ok ? reply.value.find((template) => template.name === '내 마법진') : null
    }, lib.root)).toMatchObject({ canvas: { width: 80, height: 40 }, anchor: { x: 40 }, from: { assetId: asset.meta.assetId } })

    for (const id of ['rise', 'rune', 'band']) {
      const row = page.getByTestId(`layer-row-${id}`)
      await row.locator('.layer-pick').click()
      await button('지우기').click()
      await expect(row).toHaveCount(0)
    }
    const list = page.getByRole('region', { name: '레이어', exact: true })
    await expect(list.getByText('레이어 없음', { exact: true })).toBeVisible()
    const add = list.getByRole('button', { name: '레이어 추가', exact: true })
    expect((await box(add)).height).toBeGreaterThanOrEqual(36)
    await add.click()
    await list.getByRole('button', { name: '컷 그림', exact: true }).click()
    await expect(rows).toHaveCount(2)
    await expect(side).toContainText('새 컷 그림')
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})
