import { expect, test, type Locator, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { libraryPaths } from '../../src/core/library'
import { BODY_EXAMPLES } from '../../src/shared/bodyPlan'
import { openNewAsset, openPart } from './newAsset'
import { lnFixture } from './w74LnFixture'

/** W154 D2: 게임 화면 틀 안에서 역할을 고르고 머리와 무기 끝을 끕니다. 만들기까지 가지 않으므로 AI 요청은 없습니다. */
async function screen(screenHeight: number | undefined, run: (page: Page) => Promise<void>): Promise<void> {
  const fixture = await lnFixture('역할별 키')
  try {
    await writeFile(join(libraryPaths.profiles(fixture.library.root), 'side.json'), JSON.stringify({
      schemaVersion: 1, gameId: 'side', version: 1, view: 'side', camera: 'side', referenceHeight: 48, screenHeight,
      tileSize: { width: 16, height: 16 }, palette: null, style: null, characters: [], items: []
    }))
    // 키로 재는 날개 몸. 용 예시에서 몸길이 배수만 뺐습니다.
    const { gameSize: _length, ...wings } = BODY_EXAMPLES.find(({ id }) => id === 'dragon')!.plan
    const versions = join(fixture.library.root, 'mannequin', 'bodies', 'bat', 'versions')
    await mkdir(versions, { recursive: true })
    await writeFile(join(versions, 'v1.json'), JSON.stringify({ document: { ...wings, id: 'bat', version: 1, label: '박쥐' } }))
    await fixture.run(async (page) => {
      page.setDefaultTimeout(5_000)
      await openNewAsset(page)
      await page.locator('#new-profile').selectOption('side')
      await run(page)
    })
  } finally {
    await fixture.dispose()
  }
}
const stage = (page: Page) => page.locator('.new-stage')
const head = (page: Page) => stage(page).getByRole('slider', { name: '캐릭터 머리 끌기' })
const tip = (page: Page) => stage(page).getByRole('slider', { name: '팔·무기 끝 끌기' })
const role = (page: Page, name: string) => stage(page).getByRole('group', { name: '역할에 맞는 키' }).getByRole('button', { name })
const field = (page: Page, name: string) => page.locator('#new-size').getByLabel(name)
async function type(page: Page, name: string, value: string): Promise<void> {
  await field(page, name).fill(value)
  await expect(field(page, name)).toHaveValue(value)
}
async function drag(page: Page, target: Locator, dy: number): Promise<void> {
  const box = (await target.boundingBox())!, x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y + dy / 2, { steps: 4 })
  await page.mouse.move(x, y + dy, { steps: 4 })
}
const shot = async (page: Page, name: string): Promise<void> => {
  if (!process.env.W154_SHOTS) return
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(process.env.W154_SHOTS, `${name}.png`) })
}

test('게임 화면 틀에서 역할을 고르면 키와 캔버스가 정해지고, 머리를 끌면 함께 바뀐다', async () => {
  await screen(270, async (page) => {
    await shot(page, 'd2-before-select')
    await openPart(page, 'size')
    await expect(stage(page)).toContainText('게임 화면 높이 270px')
    await shot(page, 'd2-default')
    await role(page, '보스').click()
    await expect(field(page, '캐릭터 키 (px)')).toHaveValue('135')
    await expect(role(page, '보스')).toHaveAttribute('aria-pressed', 'true')
    await expect(stage(page)).toContainText('키 135px · 화면의 50%')
    await expect(stage(page)).not.toContainText('잘릴 수 있음')
    await shot(page, 'd2-boss')
    await role(page, '큰 적').click()
    await expect(field(page, '캐릭터 키 (px)')).toHaveValue('68')
    await role(page, '주인공').click()
    await expect(field(page, '캐릭터 키 (px)')).toHaveValue('32')
    await shot(page, 'd2-hero')
    await role(page, '보스').click()
    await drag(page, head(page), -30)
    await shot(page, 'd2-drag-head')
    await page.mouse.up()
    expect(Number(await field(page, '캐릭터 키 (px)').inputValue())).toBeGreaterThan(140)
    await expect(stage(page)).not.toContainText('잘릴 수 있음')
  })
})

test('직접 적은 캔버스가 좁으면 만들기 전에 알리고, 넓히기로 맞춘다', async () => {
  await screen(360, async (page) => {
    await openPart(page, 'size')
    await role(page, '보스').click()
    await type(page, '캐릭터 키 (px)', '264')
    await type(page, '캔버스 가로 (px)', '480')
    await type(page, '캔버스 세로 (px)', '288')
    await expect(page.locator('#new-size .hint-warn')).toHaveText(/^팔이나 무기를 뻗으면 위로 \d+칸 잘릴 수 있음$/)
    await shot(page, 'd2-264-288')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(stage(page)).toContainText('잘릴 수 있음')
    await openPart(page, 'size')
    await page.getByRole('button', { name: '잘리지 않게 캔버스 넓히기' }).click()
    await expect(page.locator('#new-size .hint-warn')).toHaveCount(0)
    await expect(field(page, '캐릭터 키 (px)')).toHaveValue('264')
  })
})

test('팔을 든 처음 자세에서도 머리끝이 키이고, 얼굴이 안 보이면 그림 키를 따로 보인다', async () => {
  await screen(270, async (page) => {
    await openPart(page, 'pose')
    await drag(page, stage(page).getByRole('slider', { name: '오른팔 끝 끌기' }), -320)
    await page.mouse.up()
    await openPart(page, 'size')
    await role(page, '보스').click()
    await expect(stage(page)).toContainText('키 135px · 화면의 50%')
    await expect(stage(page)).not.toContainText('잘릴 수 있음')
    await shot(page, 'd2-arm-up')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await stage(page).getByRole('button', { name: /^얼굴 / }).click()
    await stage(page).getByLabel('가려짐', { exact: true }).click()
    await openPart(page, 'size')
    await expect(stage(page)).toContainText(/몸 1[0-2]\dpx · 그림 키 135px/)
    await shot(page, 'd2-arm-up-hidden')
  })
})

test('창 끝을 끌면 몸 키는 그대로이고 캔버스만 넓어진다', async () => {
  await screen(270, async (page) => {
    await openPart(page, 'size')
    await role(page, '주인공').click()
    await type(page, '캐릭터 키 (px)', '42')
    const before = Number(await tip(page).getAttribute('aria-valuetext').then((text) => text!.replace('px', '')))
    await drag(page, tip(page), -40)
    await page.mouse.up()
    await expect.poll(async () => Number((await tip(page).getAttribute('aria-valuetext'))!.replace('px', ''))).toBeGreaterThan(before + 5)
    await expect(field(page, '캐릭터 키 (px)')).toHaveValue('42')
    await expect(stage(page)).toContainText('키 42px')
    await expect(stage(page)).not.toContainText('잘릴 수 있음')
    await shot(page, 'd2-spear')
  })
})

test('날개 몸의 좁은 캔버스를 알리고, 화면 높이가 없는 게임은 전처럼 자를 끈다', async () => {
  await screen(undefined, async (page) => {
    await openPart(page, 'size')
    await expect(stage(page)).not.toContainText('게임 화면 높이')
    await expect(head(page)).toHaveCount(0)
    await drag(page, stage(page).getByRole('slider', { name: '캐릭터 키 끌기' }), 60)
    await page.mouse.up()
    expect(Number(await field(page, '캐릭터 키 (px)').inputValue())).toBeLessThan(48)
    await expect(field(page, '캔버스 가로 (px)')).toHaveValue('')
    await page.getByRole('group', { name: '몸 틀 모양' }).getByRole('button', { name: '더 보기' }).click()
    await page.getByRole('group', { name: '몸 틀 선택' }).getByRole('button', { name: /^박쥐/ }).click()
    await openPart(page, 'size')
    await type(page, '캐릭터 키 (px)', '20')
    await type(page, '캔버스 가로 (px)', '32')
    await type(page, '캔버스 세로 (px)', '24')
    await expect(page.locator('#new-size .hint-warn').first()).toHaveText(/잘릴 수 있음/)
    await shot(page, 'd2-wings-32x24')
  })
})
