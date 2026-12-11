import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'

// M3 screens: 게임에 보내기 from 04 and from the library, the version sent shown on both, the game profile in the
// new-asset request, and a library profile that moved on since the asset was made. No AI run is started.
// AIXEL_E2E_SHOTS: save screenshots.
async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.AIXEL_E2E_SHOTS
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`) })
}

const DARK = '#14121a'
const RED = '#c0602e'

async function picture(dir: string, name: string): Promise<string> {
  const image = blankImage(64, 64)
  for (let y = 16; y < 64 - 1; y++) for (let x = 20; x < 44; x++) setPixel(image, x, y, x === 20 || x === 43 ? DARK : RED)
  const path = join(dir, `${name}.png`)
  await writeFile(path, encodePng(image))
  return path
}

const row = (page: Page, name: string) => page.locator('tr.asset-row', { hasText: name })

test('M3: send to the game from 04 and the library, profile picked and changed', async () => {
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m3-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const profile = {
      schemaVersion: 1, gameId: 'game-1', version: 1, view: 'side', tileSize: { width: 16, height: 16 }, palette: [DARK, RED], style: null,
      referenceHeight: 44, characters: [], items: []
    }
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'game-1.json'), profile)
    // 고블린 was made with game-1 v1; the game changed the tile size in v2.
    await createCharacter(lib.root, { name: '고블린', request: '횃불을 든 고블린', gameId: 'game-1' })
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'game-1.json'), { ...profile, version: 2, tileSize: { width: 24, height: 24 } })
    // 기사: a picture at 04, confirmed in the app. 바위: confirmed already, never sent.
    const knight = await importPicture(lib, await picture(temp, 'knight'), { name: '기사', palette: [DARK, RED] })
    const rock = await importPicture(lib, await picture(temp, 'rock'), { name: '바위', palette: [DARK, RED] })
    await new StageStore(await openAsset(lib, rock.assetId), '04-touch').commitVersion('human')

    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })

    // 새 에셋 요청: the profile list names the version, and the hint says it is copied and watched.
    await expect(page.locator('#new-profile option').first()).toHaveText('game-1 v2 · 팔레트 2색 · 캐릭터 키 44칸')
    await expect(page.locator('.lib-side')).toContainText('기본 캔버스는 64×64칸, 캐릭터 키는 44칸입니다.')
    await expect(page.locator('.lib-side')).toContainText('프로필(v2)은 에셋 안에 복사해 두고, 라이브러리의 게임 규칙이 바뀌면 에셋 화면에 알립니다.')
    await expect(row(page, '고블린')).toContainText('게임 프로필 game-1이 v1에서 v2로 바뀜 · 이 에셋은 v1 기준')
    await expect(row(page, '기사')).toContainText('프로필 없음')
    await expect(row(page, '기사')).toContainText('아직 안 보냄')
    await page.getByRole('tab', { name: '내보내기', exact: true }).click()
    const exportCard = page.locator('.export-card')
    await expect(exportCard).toContainText('안 보낸 판1개')
    await expect(exportCard.getByRole('button', { name: '안 보낸 판 1개 보내기' })).toBeEnabled()
    await page.getByRole('tab', { name: /^에셋/ }).click()
    await shot(page, '1a-library-unsent')

    // 04: confirm, then send. The button becomes 보냄 and the header and the version say which bundle it became.
    await row(page, '기사').getByRole('button', { name: '기사' }).click()
    await expect(page.locator('.stage-title h1')).toHaveText('손질')
    await expect(page.locator('.asset-line')).toContainText('내보내기: 아직 안 보냄')
    await page.getByRole('button', { name: 'v1로 확정' }).click()
    const send = page.getByRole('button', { name: '게임에 보내기' })
    await expect(send).toBeEnabled({ timeout: 15_000 })
    await expect(page.locator('.todo-next')).toContainText('v1을 게임에 보냅니다. 에셋 전체를 내보내기 폴더에 씁니다.')
    await shot(page, '2-1d-send-ready')
    await send.click()
    await expect(page.getByRole('button', { name: '보냄', exact: true })).toBeDisabled({ timeout: 15_000 })
    await expect(page.locator('.todo-next')).toContainText('v1을 게임에 보냈습니다 (1번째 보냄). 내보내기 폴더에 썼습니다.')
    await expect(page.locator('.stage-message')).toContainText('v1을 게임에 보냈습니다 (1번째 보냄).')
    await expect(page.locator('.asset-line')).toContainText('내보내기: 1번째 보냄')
    await expect(page.locator('button.ver-card', { hasText: 'v1' })).toContainText('게임에 보냄')
    await shot(page, '2-1e-exported')
    const bundle = JSON.parse(await readFile(join(libraryPaths.export(lib.root, knight.assetId), 'export.json'), 'utf8')) as { exportVersion: number; name: string }
    expect(bundle).toMatchObject({ exportVersion: 1, name: '기사' })

    // 라이브러리: the row says what went out; the other confirmed asset goes out from the side card.
    await page.getByRole('button', { name: '라이브러리' }).click()
    await expect(row(page, '기사')).toContainText('1번째 보냄')
    await expect(row(page, '기사')).toContainText('방금 보냄')
    await page.getByRole('tab', { name: '내보내기', exact: true }).click()
    await exportCard.getByRole('button', { name: '안 보낸 판 1개 보내기' }).click()
    await expect(exportCard).toContainText('1개를 게임에 보냈습니다.', { timeout: 15_000 })
    await expect(exportCard.getByRole('button', { name: '안 보낸 판 없음' })).toBeDisabled()
    await expect(exportCard).toContainText('게임에 보낸 것에셋 2개')
    await page.getByRole('tab', { name: /^에셋/ }).click()
    await expect(row(page, '바위')).toContainText('1번째 보냄')
    await page.getByRole('tab', { name: '내보내기', exact: true }).click()
    await exportCard.locator('summary').click()
    await expect(exportCard).toContainText(`${lib.root}/exports`)
    await shot(page, '1a-library-exported')

    // The asset made with the old profile says so on its own screen too.
    await page.getByRole('tab', { name: /^에셋/ }).click()
    await row(page, '고블린').getByRole('button', { name: '고블린' }).click()
    await expect(page.locator('.stage-title h1')).toHaveText('디자인')
    await expect(page.locator('.asset-line .hint-warn')).toHaveText('게임 프로필 game-1이 v1에서 v2로 바뀜 · 이 에셋은 v1 기준')
    await shot(page, '2-0p-profile-changed')
    // The export state sits at the right end of the line even with the warning before it.
    const line = await page.locator('.asset-line').boundingBox()
    const exportText = await page.locator('.asset-line .asset-export').boundingBox()
    expect(line && exportText && Math.abs(line.x + line.width - 24 - (exportText.x + exportText.width))).toBeLessThan(2)

    // The game restores its original rules and adds a reference; coming back reads the profile again.
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'game-1.json'), { ...profile, version: 3, characters: [{ name: '견본', file: 'sample.png' }] })
    await page.evaluate(() => (globalThis as unknown as EventTarget).dispatchEvent(new Event('focus')))
    await expect(page.locator('.asset-line .hint-warn')).toHaveCount(0)

    // The request screen showed v3; the game writes v4 before 만들기. Nothing is made and the list shows v4.
    await page.getByRole('button', { name: '라이브러리' }).click()
    await expect(page.locator('#new-profile option').first()).toHaveText('game-1 v3 · 팔레트 2색 · 캐릭터 키 44칸')
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'game-1.json'), { ...profile, version: 4 })
    await page.locator('#new-request').fill('방패를 든 고블린')
    await page.getByRole('button', { name: '에셋 만들기', exact: true }).click()
    await expect(page.locator('.lib-side')).toContainText('게임 프로필 game-1이 화면에 보인 v3에서 v4로 바뀌어 만들지 않았습니다')
    await expect(page.locator('#new-profile option').first()).toHaveText('game-1 v4 · 팔레트 2색 · 캐릭터 키 44칸')
    await expect(page.locator('tr.asset-row')).toHaveCount(3)

    // Changing only the effect lets the same confirmed picture be sent as a new bundle.
    await row(page, '기사').getByRole('button', { name: '기사' }).click()
    const effect = page.locator('.asset-finish')
    await effect.locator('summary').click()
    await effect.getByRole('checkbox', { name: '외곽선', exact: true }).check()
    await expect(effect).toContainText('보낼 때 외곽선 설정이 지난번에 보낸 것과 다릅니다')
    const resend = page.getByRole('button', { name: '게임에 보내기' })
    await expect(resend).toBeEnabled()
    await resend.click()
    await expect(page.getByRole('button', { name: '보냄', exact: true })).toBeDisabled({ timeout: 15_000 })
    await expect(page.locator('.stage-message')).toContainText('v1을 게임에 보냈습니다 (2번째 보냄).')
    await expect(page.locator('.asset-export')).toContainText('2번째 보냄')
    await expect(effect).not.toContainText('보낼 때 외곽선 설정이 지난번에 보낸 것과 다릅니다')
    const resent = JSON.parse(await readFile(join(libraryPaths.export(lib.root, knight.assetId), 'export.json'), 'utf8')) as { exportVersion: number; finish: unknown }
    expect(resent).toMatchObject({ exportVersion: 2, finish: { outline: { neighbors: 4, color: 'auto' } } })
    await app.close()
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
