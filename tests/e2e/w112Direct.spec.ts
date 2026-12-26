import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { libraryPaths } from '../../src/core/library'
import type { AssetOutputChoice } from '../../src/shared/assetInputs'
import { SCENE_IPC } from '../../src/shared/sceneEditor'
import { STAGE_SETUP_IPC } from '../../src/shared/stageSetup'
import { inPanel, openNewAsset, openPart, pickIn, pickMethod } from './newAsset'
import { button, lnFixture } from './w74LnFixture'
import { typeOn, typeValue } from './typeValue'

/** W112: 새 에셋 화면을 그림 위에서 끌어 정합니다. 만들기까지 가지 않으므로 AI 요청은 없습니다. */
async function screen(run: (page: Page, app: ElectronApplication) => Promise<void>, width?: number, camera = 'quarter'): Promise<void> {
  const fixture = await lnFixture('끌어서 정하기')
  try {
    await writeFile(join(libraryPaths.profiles(fixture.library.root), 'quarter.json'), JSON.stringify({
      schemaVersion: 1, gameId: 'quarter', version: 1, view: camera === 'side' ? 'side' : 'top', camera, referenceHeight: 48,
      tileSize: { width: 24, height: 24 }, palette: null, style: null, characters: [], items: []
    }))
    await fixture.run(async (page, app) => {
      page.setDefaultTimeout(5_000)
      await app.evaluate(({ ipcMain }, { channel, outputs }) => {
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, () => ({ ok: true, outputs }))
      }, { channel: STAGE_SETUP_IPC.listAssetOutputs, outputs: OUTPUTS })
      await openNewAsset(page)
      await page.locator('#new-profile').selectOption('quarter')
      await run(page, app)
    }, width)
  } finally {
    await fixture.dispose()
  }
}
const output = (assetId: string, name: string, kind: string, more: Partial<AssetOutputChoice> = {}): AssetOutputChoice => ({
  assetId, name, kind, gameId: 'quarter', view: 'quarter', version: { assetId, stageId: '05-finish', version: 1, hash: assetId },
  output: { shape: 'picture', picture: { hash: assetId, ext: 'png' }, width: 24, height: 24, palette: ['#55606e', '#6d7a8a', '#3c4551'] }, ...more
})
const OUTPUTS = [
  output('stone', '돌바닥', 'material'), output('water', '샘물', 'material'), output('dirt', '흙바닥', 'material', { view: 'top-down' }),
  output('wall-q', '쿼터뷰 돌벽', 'wall', { boxWall: { tileSize: 24, view: 'quarter' } }), output('wall-t', '탑다운 돌벽', 'wall', { boxWall: { tileSize: 24, view: 'top-down' } })
]
const part = (page: Page, id: string) => page.locator(`.new-stage [data-s="${id}"][tabindex="0"]`).first()
async function grab(page: Page, target: Locator, dx: number, dy: number): Promise<void> {
  const box = (await target.boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 })
  await page.mouse.move(x + dx, y + dy, { steps: 4 })
}
const shot = async (page: Page, name: string): Promise<void> => {
  if (!process.env.W154_SHOTS) return
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(process.env.W154_SHOTS, `${name}.png`) })
}
const angles = (page: Page) => page.locator('.new-beside .tag-value').allInnerTexts()

test('캐릭터의 손을 끌면 팔 각도가 바뀌고, Esc는 끌기를 버리고, 되돌리기 한 번에 돌아온다', async () => {
  await screen(async (page) => {
    await openPart(page, 'pose')
    const hand = page.getByRole('slider', { name: '왼팔 끝 끌기' }), other = page.getByRole('slider', { name: '오른팔 끝 끌기' })
    // 고른 팔의 각도만 보인다.
    await other.focus()
    await expect(page.getByRole('group', { name: '오른팔 각도' })).toBeVisible()
    await expect(page.getByRole('group', { name: '왼팔 각도' })).toHaveCount(0)
    await hand.focus()
    await expect(page.getByRole('group', { name: '왼팔 각도' })).toBeVisible()
    const before = await angles(page)
    expect(before).toHaveLength(4)
    await grab(page, hand, -30, 90)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    expect(await angles(page)).toEqual(before)
    await grab(page, hand, -30, 90)
    await page.mouse.up()
    await expect.poll(() => angles(page)).not.toEqual(before)
    await button(page, '되돌리기').click()
    await expect.poll(() => angles(page)).toEqual(before)
    await button(page, '다시 하기').click()
    await expect.poll(() => angles(page)).not.toEqual(before)
    // 손잡이에서 Enter를 누르면 첫 각도부터 적고, 숫자를 눌러도 적는다.
    await typeOn(page, hand, 30)
    await expect(button(page, '왼팔 위팔 앞으로 들기 직접 적기')).toHaveText('30°')
    await typeValue(page, '왼팔 아래팔 굽히기', 45)
    await expect(button(page, '왼팔 아래팔 굽히기 직접 적기')).toHaveText('45°')
    await expect(page.getByRole('group', { name: '왼팔 각도' })).toBeVisible()
  })
})

test('시점을 끌어 바꾸면 게임 시점과 다르다고 알리고, 게임 시점으로 돌아간다', async () => {
  await screen(async (page) => {
    const view = page.locator('.new-stage [data-s="view"][aria-label^="시점 "]').last()
    await expect(view).toHaveAttribute('aria-label', '시점 쿼터뷰')
    await grab(page, view, 160, 0)
    await page.mouse.up()
    const panel = page.locator('.new-stage-panel')
    await expect(panel).toContainText('게임 시점과 다름')
    await expect(panel.getByRole('button', { name: '탑다운', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await panel.getByRole('button', { name: '게임 시점으로', exact: true }).click()
    await expect(panel).not.toContainText('게임 시점과 다름')
    await expect(panel.getByRole('button', { name: '쿼터뷰 · 게임', exact: true })).toHaveAttribute('aria-pressed', 'true')
  })
})

test('아이템은 모서리로 크기를, 놓는 곳으로 손에 들기를 정한다', async () => {
  await screen(async (page) => {
    await button(page, '아이템').click()
    const item = page.locator('.new-stage [data-s="item"]')
    await expect(item).toHaveAttribute('aria-label', '아이템 32×32px, 손에 듦')
    await openPart(page, 'item')
    const corner = page.getByRole('slider', { name: '크기 오른쪽 위 모서리' })
    await grab(page, corner, 110, -110)
    await page.mouse.up()
    await expect(item).toHaveAttribute('aria-label', '아이템 64×64px, 손에 듦')
    // 놓은 뒤 64칸 전체가 무대 안으로 들어옵니다.
    await expect.poll(async () => (await corner.boundingBox())!.y - (await page.locator('.new-stage').boundingBox())!.y).toBeGreaterThan(40)
    await shot(page, 'w154-item-64')
    await grab(page, corner, -300, 300)
    await page.mouse.up()
    await expect(item).toHaveAttribute('aria-label', '아이템 8×8px, 손에 듦')
    await shot(page, 'w154-item-8')
    await inPanel(page, '48×48px').click()
    await expect(item).toHaveAttribute('aria-label', '아이템 48×48px, 손에 듦')
    await corner.focus()
    await page.keyboard.press('ArrowLeft')
    await expect(item).toHaveAttribute('aria-label', '아이템 32×32px, 손에 듦')
    await grab(page, item, 230, 160)
    await page.mouse.up()
    await expect(item).toHaveAttribute('aria-label', '아이템 32×32px, 들지 않음')
    await button(page, '되돌리기').click()
    await expect(item).toHaveAttribute('aria-label', '아이템 32×32px, 손에 듦')
  })
})

test('소품은 바닥 모서리로 칸을, 전구로 빛을, 작은 방의 벽으로 출구 문틀을 정한다', async () => {
  await screen(async (page) => {
    await button(page, '소품').click()
    const prop = page.locator('.new-stage [data-s="prop"]')
    await expect(prop).toHaveAttribute('aria-label', '소품 바닥 1×1칸, 위로 1칸')
    const exit = page.locator('.new-stage [data-s="exit"]'), room = (await page.locator('.new-room').boundingBox())!, door = (await exit.boundingBox())!
    await grab(page, exit, room.x + room.width / 2 - door.x - door.width / 2, room.y - door.y - door.height / 2)
    await page.mouse.up()
    await expect(exit).toHaveAttribute('aria-label', '출구 문틀 위')
    await expect(page.getByLabel('문틀 상태')).toHaveValue('closed')
    await page.getByRole('group', { name: '문의 상태 고르기' }).getByRole('button', { name: '잠김' }).click()
    await expect(page.getByLabel('문틀 상태')).toHaveValue('locked')

    // 1×1칸을 벗어나면 문틀이 풀리고, 되돌리기 한 번에 둘 다 돌아옵니다.
    await openPart(page, 'prop')
    await grab(page, page.getByRole('slider', { name: '가로 칸 끌기' }), 120, 60)
    await page.mouse.up()
    await expect(prop).not.toHaveAttribute('aria-label', /바닥 1×1칸/)
    await expect(exit).toHaveAttribute('aria-label', '출구 문틀 아님')
    await button(page, '되돌리기').click()
    await expect(prop).toHaveAttribute('aria-label', '소품 바닥 1×1칸, 위로 1칸')
    await expect(exit).toHaveAttribute('aria-label', '출구 문틀 위')

    const light = page.locator('.new-stage [data-s="light"]')
    await light.focus()
    await page.keyboard.press('ArrowRight')
    await expect(light).toHaveAttribute('aria-label', '빛 좁게')
  })
})

test('이펙트는 모서리로 캔버스를, 띠의 끝으로 컷 수를, 자로 한 컷 시간을 정한다', async () => {
  await screen(async (page) => {
    await button(page, '이펙트').click()
    const canvas = page.locator('.new-stage [data-s="canvas"]'), film = page.locator('.new-stage [data-s="film"]'), time = page.locator('.new-stage [data-s="time"]')
    await expect(canvas).toHaveAttribute('aria-label', '캔버스 32×32px')
    await openPart(page, 'canvas')
    const edge = page.getByRole('slider', { name: '캔버스 오른쪽 끌기' })
    await grab(page, edge, 70, 0)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(canvas).toHaveAttribute('aria-label', '캔버스 32×32px')
    await grab(page, edge, 70, 0)
    await page.mouse.up()
    await expect(canvas).toHaveAttribute('aria-label', '캔버스 48×32px')

    await openPart(page, 'film')
    await grab(page, page.getByRole('slider', { name: '컷 수 끌기' }), 120, 0)
    await page.mouse.up()
    await expect(film).toHaveAttribute('aria-label', '컷 8개')
    await expect(page.getByLabel('컷 수', { exact: true })).toHaveValue('8')
    await openPart(page, 'time')
    await page.getByRole('slider', { name: '한 컷 시간 끌기' }).focus()
    await page.keyboard.press('Shift+ArrowRight')
    await expect(time).toHaveAttribute('aria-label', '한 컷 200ms')
    for (const [part, label] of [[time, '한 컷 100ms'], [film, '컷 6개'], [canvas, '캔버스 32×32px']] as const) {
      await button(page, '되돌리기').click()
      await expect(part).toHaveAttribute('aria-label', label)
    }

    // 만드는 법을 바꿔도 이 에셋의 시점은 그대로입니다.
    await openPart(page, 'view')
    await inPanel(page, '옆모습').click()
    await pickMethod(page, '값으로 만들기', '만드는 법')
    await expect(page.locator('.new-stage [data-s="view"][tabindex="0"]')).toHaveAttribute('aria-label', '시점 옆모습')
  })
})

test('2D 그림 이펙트는 한 컷에서 시작해 한 변 512까지, 게임이 읽는 컷 수까지 끈다', async () => {
  await screen(async (page) => {
    await button(page, '이펙트').click()
    const canvas = page.locator('.new-stage [data-s="canvas"]'), film = page.locator('.new-stage [data-s="film"]')
    await expect(film).toHaveAttribute('aria-label', '컷 6개')
    await pickMethod(page, '2D 그림')
    await expect(film).toHaveAttribute('aria-label', '컷 1개')
    await openPart(page, 'film')
    const cuts = page.getByRole('slider', { name: '컷 수 끌기' })
    await grab(page, cuts, 420, 0)
    await page.mouse.up()
    await expect(film).toHaveAttribute('aria-label', '컷 8개')
    await openPart(page, 'canvas')
    await page.getByLabel('가로', { exact: true }).fill('512')
    await expect(canvas).toHaveAttribute('aria-label', '캔버스 512×32px')
    await page.getByLabel('세로', { exact: true }).fill('512')
    await expect(canvas).toHaveAttribute('aria-label', '캔버스 512×512px')
    await shot(page, 'w154-paint-effect-512')
    await openPart(page, 'film')
    await page.getByPlaceholder('무엇을 그릴지', { exact: false }).fill('커지는 불덩이')
    await page.getByLabel('컷 수', { exact: true }).fill('40')
    await expect(page.getByText('가로 512px 이펙트는 32컷까지 보낼 수 있습니다.', { exact: false }).first()).toBeVisible()
    await expect(button(page, '그림 방식')).toContainText('2D 그림')
    await cuts.press('ArrowRight')
    await expect(film).toHaveAttribute('aria-label', '컷 32개')
    await pickMethod(page, '픽셀')
    await expect(page.getByText('컷 가로와 세로는 8부터 256칸까지로 적어 주세요.').first()).toBeVisible()
  })
})

test('재질은 모서리로 한 칸 크기를, 견본의 끝으로 반복 방향을, 띠의 끝으로 변형 수를 정한다', async () => {
  await screen(async (page) => {
    await button(page, '재질').click()
    await expect(part(page, 'tile')).toHaveAttribute('aria-label', '한 칸 24×24px')
    await openPart(page, 'tile')
    const corner = page.getByRole('slider', { name: '한 칸 크기 끌기' })
    await grab(page, corner, 0, 60)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(part(page, 'tile')).toHaveAttribute('aria-label', '한 칸 24×24px')
    await corner.focus()
    await page.keyboard.press('ArrowRight')
    await expect(part(page, 'tile')).toHaveAttribute('aria-label', '한 칸 32×32px')
    await grab(page, corner, 0, -400)
    await page.mouse.up()
    await expect(part(page, 'tile')).toHaveAttribute('aria-label', '한 칸 8×8px')
    for (const label of ['한 칸 32×32px', '한 칸 24×24px']) {
      await button(page, '되돌리기').click()
      await expect(part(page, 'tile')).toHaveAttribute('aria-label', label)
    }

    await openPart(page, 'repeat')
    await grab(page, page.getByRole('slider', { name: '가로로 잇기' }), -80, -40)
    await page.mouse.up()
    await expect(part(page, 'repeat')).toHaveAttribute('aria-label', '반복 방향 세로')
    await openPart(page, 'variants')
    await grab(page, page.getByRole('slider', { name: '변형 수 끌기' }), 92, 0)
    await page.mouse.up()
    await expect(part(page, 'variants')).toHaveAttribute('aria-label', '변형 3장')
    await grab(page, page.getByRole('slider', { name: '변형 수 끌기' }), 200, 0)
    await page.mouse.up()
    await expect(part(page, 'variants')).toHaveAttribute('aria-label', '변형 5장')
    await shot(page, 'w154-material-5')
  })
})

test('타일셋은 재질을 끌어다 놓고, 조각 판의 모서리로 16장과 47장을 정한다', async () => {
  await screen(async (page) => {
    await button(page, '타일셋').click()
    const pieces = page.getByRole('group', { name: '끌어 놓을 재질' })
    await pieces.getByRole('button', { name: '돌바닥' }).dragTo(page.getByLabel('위 재질 설명'))
    await expect(part(page, 'upper')).toHaveAttribute('aria-label', '위쪽 돌바닥')
    await expect(page.getByLabel('위 재질 설명')).toHaveCount(0)
    await pieces.getByRole('button', { name: '샘물' }).click()
    await expect(part(page, 'lower')).toHaveAttribute('aria-label', '아래쪽 샘물')
    await expect(page.locator('.new-bar-go')).toBeEnabled()
    await openPart(page, 'layout')
    await grab(page, page.getByRole('slider', { name: '타일 구성 끌기' }), 72, 72)
    await page.mouse.up()
    await expect(part(page, 'layout')).toHaveAttribute('aria-label', '타일 구성 47장')
    // 빈 곳은 늘 16장이고 AI 타일로 그리므로 조각 판이 없습니다.
    await pieces.getByRole('button', { name: '빈 곳' }).click()
    await expect(part(page, 'lower')).toHaveAttribute('aria-label', '아래쪽 빈 곳')
    await expect(part(page, 'layout')).toHaveCount(0)
    await button(page, '되돌리기').click()
    await expect(part(page, 'layout')).toHaveAttribute('aria-label', '타일 구성 47장')
  })
})

test('벽 세트는 벽에 재질을 놓고, 윗선으로 높이를 정한다', async () => {
  await screen(async (page) => {
    await button(page, '벽 세트').click()
    await page.getByRole('group', { name: '끌어 놓을 것' }).getByRole('button', { name: '돌바닥' }).dragTo(page.locator('.new-stage [data-zone="wall"] .new-ground').last(), { targetPosition: { x: 30, y: 60 } })
    await expect(part(page, 'wall')).toHaveAttribute('aria-label', '벽 돌바닥')
    await pickIn(page, 'wall', '기존 조각')
    const top = page.getByRole('slider', { name: '벽 높이 끌기' })
    const height = page.locator('.new-stage-panel').getByRole('group', { name: '높이 (칸)' }).locator('[aria-pressed="true"]')
    const before = Number((await height.textContent())!.replace('칸', ''))
    await grab(page, top, 0, before > 2 ? 300 : -300)
    await page.mouse.up()
    await expect(height).toHaveText(before > 2 ? '1칸' : '4칸')
    await button(page, '되돌리기').click()
    await expect(height).toHaveText(`${before}칸`)
  })
})

test('벽 세트의 바닥은 탑다운 재질만 받고, 못 받는 재질은 흐리게 까닭과 함께 보인다', async () => {
  await screen(async (page) => {
    await button(page, '벽 세트').click()
    const piece = (name: string) => page.getByRole('group', { name: '끌어 놓을 것' }).getByRole('button', { name, exact: true })
    // 귀퉁이의 「한 칸」도 바닥입니다.
    const floor = page.locator('.new-stage [data-zone="floor"] .new-cell-middle'), why = page.locator('.new-stage-note')
    // 쿼터뷰 재질도 벽에는 놓을 수 있으므로 처음에는 흐리지 않습니다.
    await expect(piece('돌바닥')).not.toHaveAttribute('aria-disabled')
    await expect(why).toBeEmpty()
    await piece('돌바닥').dragTo(floor)
    await expect(why).toHaveText('바닥은 탑다운 재질만 받습니다.')
    await expect(part(page, 'floor')).toHaveAttribute('aria-label', '바닥 고르지 않음')

    await openPart(page, 'floor')
    await expect(piece('돌바닥')).toHaveAttribute('aria-disabled', 'true')
    await expect(piece('돌바닥')).toHaveAttribute('title', '바닥은 탑다운 재질만 받습니다.')
    await expect(piece('흙바닥')).not.toHaveAttribute('aria-disabled')
    await expect(why).toHaveText('바닥은 탑다운 재질만 받습니다.')
    await piece('돌바닥').click({ force: true })
    await expect(part(page, 'floor')).toHaveAttribute('aria-label', '바닥 고르지 않음')
    await piece('흙바닥').dragTo(floor)
    await expect(part(page, 'floor')).toHaveAttribute('aria-label', '바닥 흙바닥')
    // 바닥을 고른 채로도 벽에는 끌어 놓을 수 있습니다.
    await piece('돌바닥').dragTo(page.locator('.new-stage [data-zone="wall"] .new-ground').last(), { targetPosition: { x: 30, y: 60 } })
    await expect(part(page, 'wall')).toHaveAttribute('aria-label', '벽 돌바닥')
    await openPart(page, 'wall')
    await expect(why).toBeEmpty()
    await expect(piece('돌바닥')).not.toHaveAttribute('aria-disabled')
  })
})

test('문틀 벌은 고른 시점의 벽 세트만 보이고, 띠의 끝으로 잠김까지 만든다', async () => {
  await screen(async (page) => {
    await button(page, '문틀 벌').click()
    const pieces = page.getByRole('group', { name: '끌어 놓을 것' })
    await expect(pieces.getByRole('button', { name: '탑다운 돌벽' })).toHaveCount(0)
    await pieces.getByRole('button', { name: '쿼터뷰 돌벽' }).click()
    await pieces.getByRole('button', { name: '돌바닥' }).click()
    await expect(part(page, 'wall')).toHaveAttribute('aria-label', '벽 세트 쿼터뷰 돌벽')
    await openPart(page, 'states')
    await grab(page, page.getByRole('slider', { name: '잠김까지 끌기' }), 60, 0)
    await page.mouse.up()
    await expect(page.getByLabel('잠김도 만들기')).toBeChecked()
    // 시점을 바꾸면 그 시점의 벽만 남고, 되돌리면 벽도 돌아옵니다.
    await pickIn(page, 'view', '탑다운')
    await expect(part(page, 'wall')).toHaveAttribute('aria-label', '벽 세트 고르기')
    await expect(pieces.getByRole('button', { name: '쿼터뷰 돌벽' })).toHaveCount(0)
    await expect(pieces.getByRole('button', { name: '탑다운 돌벽' })).toBeVisible()
    await button(page, '되돌리기').click()
    await expect(part(page, 'wall')).toHaveAttribute('aria-label', '벽 세트 쿼터뷰 돌벽')
  })
})

test('옆모습 게임에서도 벽 세트와 문틀 벌의 시점을 골라 만든다', async () => {
  await screen(async (page) => {
    for (const kind of ['벽 세트', '문틀 벌']) {
      await button(page, kind).click()
      await expect(page.locator('#new-asset-why')).toHaveText(/에는 옆모습이 없습니다\.$/)
      const views = page.getByRole('group', { name: '시점 고르기' })
      const warning = page.locator('.new-screen').getByText(/새 방의 기본 설정과 맞지 않을 수 있습니다/)
      await expect(warning).toHaveCount(0)
      await expect(views.getByRole('button')).toHaveText(['쿼터뷰', '탑다운'])
      await views.getByRole('button', { name: '탑다운' }).click()
      await expect(part(page, 'view')).toContainText('게임 시점과 다름')
      await expect(warning).toContainText(`시점은 게임이 옆모습, 이 ${kind}`)
      await expect(page.locator('#new-asset-why')).not.toHaveText(/에는 옆모습이 없습니다\.$/)
      await button(page, '되돌리기').click()
      await expect(views).toBeVisible()
    }
  }, undefined, 'side')
})

test('3D는 고리의 점으로 기준 방향을 정하고, 게임과 다른 시점으로도 들여온다', async () => {
  await screen(async (page, app) => {
    await app.evaluate(({ ipcMain }, { choose, bring }) => {
      for (const channel of [choose, bring]) ipcMain.removeHandler(channel)
      ipcMain.handle(choose, () => '/tmp/여우.glb')
      ipcMain.handle(bring, (_event, input) => { Object.assign(globalThis, { brought: input }); return { ok: false, error: '기록만 합니다' } })
    }, { choose: SCENE_IPC.chooseGlb, bring: SCENE_IPC.importGlb })
    await pickMethod(page, '3D')
    await button(page, 'GLB 파일 고르기').click()
    await expect(part(page, 'base')).toHaveAttribute('aria-label', '지금 기준 방향 남동')
    const to = (await page.getByRole('button', { name: '기준 방향 남서' }).boundingBox())!, grip = page.getByRole('slider', { name: '기준 방향 끌기' }), from = (await grip.boundingBox())!
    await grab(page, grip, to.x + to.width / 2 - from.x - from.width / 2, 0)
    await page.mouse.up()
    await expect(part(page, 'base')).toHaveAttribute('aria-label', '지금 기준 방향 남서')
    const bring = async (): Promise<unknown> => {
      await button(page, 'GLB 가져오기').click()
      await expect(page.locator('#new-asset-error')).toBeVisible()
      return app.evaluate(() => (globalThis as unknown as { brought: unknown }).brought)
    }
    expect(await bring()).toMatchObject({ profileId: 'quarter', view: null, baseDirection: 'sw' })
    await pickIn(page, 'view', '탑다운')
    expect(await bring()).toMatchObject({ profileId: 'quarter', view: 'top-down', baseDirection: 'e' })
  })
})

test('3D와 그림 세트는 창에 끌어 놓은 파일의 경로를 받고, 3D는 GLB만 받는다', async () => {
  const files = await mkdtemp(join(tmpdir(), 'aixel-drop-'))
  try {
    for (const name of ['여우.glb', '여우.png']) await writeFile(join(files, name), name)
    await screen(async (page) => {
      const drop = async (name: string): Promise<void> => {
        await page.evaluate(() => { const input = document.createElement('input'); input.type = 'file'; input.id = 'drop-file'; document.body.append(input) })
        await page.locator('#drop-file').setInputFiles(join(files, name))
        await page.evaluate(() => {
          const input = document.querySelector<HTMLInputElement>('#drop-file')!, dataTransfer = new DataTransfer()
          dataTransfer.items.add(input.files![0])
          input.remove()
          document.querySelector('.new-stage')!.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
        })
      }
      await pickMethod(page, '3D')
      await drop('여우.png')
      await expect(page.getByText('GLB 파일이 아닙니다.')).toBeVisible()
      await expect(button(page, 'GLB 가져오기')).toBeDisabled()
      await drop('여우.glb')
      await expect(page.getByText('GLB 파일이 아닙니다.')).toHaveCount(0)
      await expect(page.getByText('여우.glb', { exact: true }).first()).toBeVisible()
      await expect(button(page, 'GLB 가져오기')).toBeEnabled()
      await pickMethod(page, '내 그림 가져오기')
      await drop('여우.png')
      await expect(page.getByText('여우.png', { exact: true }).first()).toBeVisible()
    })
  } finally {
    await rm(files, { recursive: true, force: true })
  }
})

test('요청 글은 그림의 되돌리기로 지워지지 않는다', async () => {
  await screen(async (page) => {
    await openPart(page, 'frame')
    await page.locator('.new-stage-panel').getByRole('button', { name: '상반신', exact: true }).click()
    await page.locator('#new-request').fill('횃불을 든 고블린')
    await button(page, '되돌리기').click()
    await expect(page.locator('.new-stage [data-s="frame"]')).toHaveAttribute('aria-label', '그릴 범위 전신')
    await expect(page.locator('#new-request')).toHaveValue('횃불을 든 고블린')
  })
})

test('가장 작은 창(1280×760)에서도 넘치지 않고 만들기 단추가 보인다', async () => {
  await screen(async (page) => {
    await page.setViewportSize({ width: 1280, height: 760 })
    for (const [kind, part] of [['캐릭터', 'pose'], ['아이템', 'item'], ['소품', 'exit'], ['이펙트', 'film'], ['재질', 'tile'], ['타일셋', 'upper'], ['벽 세트', 'wall'], ['문틀 벌', 'states']] as const) {
      await button(page, kind).click()
      await openPart(page, part)
      const over = await page.evaluate(() => Array.from(document.querySelectorAll('html, .new-screen, .new-ask, .new-stage'))
        .filter((one) => one.scrollWidth > one.clientWidth + 1 || one.scrollHeight > one.clientHeight + 1).map((one) => one.className))
      expect(over).toEqual([])
      const go = (await page.locator('.new-bar-go').boundingBox())!, stage = (await page.locator('.new-stage').boundingBox())!
      expect(go.y + go.height).toBeLessThanOrEqual(760)
      expect(stage.height).toBeGreaterThan(420)
    }
  }, 1280)
})
